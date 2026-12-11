"""Check the twelve built-in streaming processors against Chromium Web Audio.

Use the same Playwright and Vite setup as verify-streaming-mixdown.py.
The fixture exercises short synthetic stereo clips and their decays.
"""
import os
from pathlib import Path
import runpy

from playwright.sync_api import sync_playwright

vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']

COMPARE = """
async ([rate, automated]) => {
  const {TimelineEngine} = await import('/src/audio/engine/TimelineEngine.ts');
  const {prepareEffects} = await import('/src/lib/streamingEffects.ts');
  const configs = {
    lowpass: {freq: 2400}, highpass: {freq: 350}, lowshelf: {gain: 6},
    highshelf: {gain: 6}, peaking: {gain: 6}, compressor: {},
    reverb: {size: .05, mix: .5}, chorus: {}, ringmod: {}, bitcrush: {}, distortion: {},
    delay: {time: .125, feedback: 0, mix: .4}, echo: {time: .125, feedback: .4, mix: .4},
  };
  const length = Math.floor(rate * .6), results = [];
  const buffer = new AudioBuffer({numberOfChannels: 2, length, sampleRate: rate});
  for (let c = 0; c < 2; c++) {
    const samples = buffer.getChannelData(c);
    for (let i = 0; i < rate * .45; i++) samples[i] = .15 * Math.sin(2 * Math.PI * (c ? 2377 : 443) * i / rate);
  }
  const source = {buffer, sampleRate: rate};
  for (const [name, params] of Object.entries(configs)) {
    const type = name === 'echo' ? 'delay' : name;
    const effect = {type, enabled: true, params};
    if (automated) {
      if (!['reverb', 'chorus', 'ringmod', 'bitcrush', 'distortion', 'delay'].includes(name)) continue;
      const automation = {mix: [
        {time: 0, value: .1}, {time: .1, value: .9, curve: 'step'}, {time: .3, value: .5},
      ]};
      if (type === 'delay') {
        automation.feedback = [{time: 0, value: 0}, {time: .3, value: .35}];
        automation.time = [{time: 0, value: .05}, {time: .3, value: .06}];
      }
      if (type === 'ringmod') automation.freq = [{time: 0, value: 500}, {time: .3, value: 125}];
      if (type === 'chorus') {
        automation.rate = [{time: 0, value: 1}, {time: .3, value: 3}];
        automation.depth = [{time: 0, value: .25}, {time: .3, value: .75}];
      }
      effect.automation = automation;
    }
    const effects = [effect];
    const clip = {duration: length / rate, startTime: 0, sourceOffset: 0, gain: 1, effects,
      fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
    const planes = [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()];
    const reference = await TimelineEngine.renderClipWaveform(source, clip);
    const rack = prepareEffects(effects, rate, false).create();
    for (let i = 0; i < length; i += 7777) rack.process(planes[0], planes[1], i, Math.min(length, i + 7777), i);
    let error = 0, energy = 0, peak = 0;
    for (let c = 0; c < 2; c++) {
      const expected = reference.getChannelData(c);
      for (let i = 0; i < length; i++) {
        const difference = Math.abs(expected[i] - planes[c][i]);
        peak = Math.max(peak, difference);
        error += difference ** 2;
        energy += expected[i] ** 2;
      }
    }
    results.push({rate, name, automated, peak, relativeRms: Math.sqrt(error / energy)});
  }
  return results;
}
"""


def run():
    with vite() as url, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
        try:
            page = browser.new_page()
            page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
            page.goto(url)
            # A moving fractional delay is especially sensitive to rounding
            # in Web Audio's parameter ramps. Check and report it separately.
            for automated, count, peak, rms in [(False, 13, 5e-5, 1e-4), (True, 6, 5e-4, 1e-3)]:
                profile = []
                for rate in (44100, 48000, 96000):
                    results = page.evaluate(COMPARE, [rate, automated])
                    assert len(results) == count
                    for result in results:
                        print(result)
                        assert result['peak'] < peak and result['relativeRms'] < rms, result
                    profile.extend(results)
                print('Automated' if automated else 'Static', len(profile), 'checks, peak',
                      max(row['peak'] for row in profile), 'relative RMS', max(row['relativeRms'] for row in profile))
        finally:
            browser.close()


if __name__ == '__main__':
    run()
