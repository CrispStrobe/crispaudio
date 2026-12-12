"""Exercise the built editor plus real Web Audio scheduling across page boundaries.

Run after npm run build with Playwright Chromium. --minutes 240 also scans and
seeks in a sparse RF64 recording larger than 4 GiB. No user files are needed.
"""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import Error as PlaywrightError, sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('verify-pcm-regions.py')))
vite = runpy.run_path(str(Path(__file__).with_name('verify-level-renders.py')))['vite']

# Check every frame against an independent resident graph. This includes
# a stateful delay across block seams, overlapping tracks and an early seek.
COMPARE = r"""async (mode = false) => {
  const mixed = mode === 'mixed';
  const {TimelineEngine} = await import('/src/audio/engine/TimelineEngine.ts');
  const {fileAudioSource} = await import('/src/lib/timelineSource.ts');
  const {inspectPcmWav} = await import('/src/lib/pcmWav.ts');
  const {pcmRegions} = await import('/src/lib/pcmRegions.ts');
  const {encodeAudioBufferToWav} = await import('/src/audio/utils/audioBufferUtils.ts');
  const rate = 48000, start = 0.25, end = 5, count = (end - start) * rate;
  // A silent sink gives headless Linux a real-time clock independent of the
  // virtual speaker device. Suspend before setup to include the first quantum.
  const ctx = new AudioContext({sampleRate: rate, sinkId: {type: 'none'}});
  await ctx.suspend();
  const module = URL.createObjectURL(new Blob([`
    registerProcessor('capture', class extends AudioWorkletProcessor {
      constructor(options) {
        super();
        this.origin = options.processorOptions.origin;
        this.count = options.processorOptions.count;
        this.pcm = [new Float32Array(this.count), new Float32Array(this.count)];
        this.copied = 0;
        this.stale = 0;
        this.late = false;
      }
      process([input, counter], [[output]]) {
        const width = output.length, at = currentFrame - this.origin;
        if (!this.copied && at + width <= 0 && !counter[0]?.[0]) return true;
        // Chromium occasionally repeats the previous currentFrame near
        // a graph update. Accept a single late timestamp only if the
        // independent counter advances exactly and the next timestamp recovers.
        const late = this.copied > 0 && at === this.copied - width;
        const n = Math.min(width, this.count - this.copied);
        if (at !== this.copied && (!late || this.late || this.copied + n === this.count)) {
          this.port.postMessage({error: 'Clock discontinuity at ' + at + ', expected ' + this.copied});
          return false;
        }
        this.late = late;
        if (late) this.stale++;
        for (let i = 0; i < n; i++) {
          if (counter[0]?.[i] * 1048576 !== this.copied + i + 1) {
            this.port.postMessage({error: 'Reference sample discontinuity at ' + (this.copied + i)});
            return false;
          }
        }
        // Include silent quanta so the comparison cannot skip missing audio.
        for (let ch = 0; ch < 2; ch++) {
          if (input[ch]) this.pcm[ch].set(input[ch].subarray(0, n), this.copied);
        }
        this.copied += n;
        if (this.copied < this.count) return true;
        this.port.postMessage({pcm: this.pcm, stale: this.stale}, this.pcm.map(plane => plane.buffer));
        return false;
      }
    });
  `], {type:'text/javascript'}));
  try {
    await ctx.audioWorklet.addModule(module);
    const output = ctx.createGain();
    const resident = new Map(), streaming = new Map(), tracks = [];
    for (let k = 0; k < 4; k++) {
      const id = String(k), buffer = ctx.createBuffer(2, 6 * rate, rate);
      const hz = mixed ? [44100, 96000, 192000, rate][k] : rate;
      const take = mixed ? ctx.createBuffer(2, 6 * hz, hz) : buffer;
      const trim = mixed && k !== 3 ? .387 / hz : 0;
      for (const ch of [0,1]) {
        const data = buffer.getChannelData(ch);
        if (mixed) {
          // An independent analytic reference has the exact fractional trim
          // already applied. Only the linked input contains the alias probe.
          const tone = t => .3 * Math.sin(2 * Math.PI * (ch ? 13313 : 1291 + 349 * k) * t);
          const input = take.getChannelData(ch);
          for (let i = 0; i < data.length; i++) data[i] = tone(i / rate + trim);
          for (let i = 0; i < input.length; i++) {
            input[i] = tone(i / hz) + (hz > rate ? .3 * Math.sin(2 * Math.PI * 27511 * i / hz) : 0);
          }
        } else {
          for (let i = 0; i < data.length; i++) data[i] = ((i * (7 + k + ch) % 173) - 86) / 256;
        }
      }
      const file = new File([encodeAudioBufferToWav(take, 32, true)], id + '.wav');
      const regions = pcmRegions(await inspectPcmWav(file, new AbortController().signal));
      const source = {id, name:id, buffer, sampleRate:rate, duration:6, channels:2};
      resident.set(id, source);
      streaming.set(id, k === 3 ? source : {...fileAudioSource(file.name, regions, {}), id});
      const at = k * .125;
      tracks.push({id, muted:k === 2, solo:false, volume:.6, pan:(k - 1) * .25,
        automation:[{time:0,value:.2},{time:3,value:1},{time:5,value:.65}],
        panAutomation:k ? undefined : [{time:0,value:-.4},{time:4,value:.25}],
        fadeInDuration:.5, fadeOutDuration:.25, segments:[{
          id:'c'+id, trackId:id, sourceId:id, startTime:at, duration:5-at,
          sourceOffset:.5+trim, gain:.75, fadeInDuration:1.5, fadeOutDuration:2,
          fadeInCurve:'scurve', fadeOutCurve:'exponential',
          effects:k ? [] : [{type:'delay', enabled:true, params:{time:.125,feedback:.3,mix:.4}}],
        }]});
    }
    const project = {id:'p', name:'linked', tracks, sampleRate:rate, duration:5, masterVolume:.8, masterEffects:[]};
    const engine = new TimelineEngine(ctx, output);
    engine.setSources(streaming);
    let fault;
    const failure = new Promise((_, reject) => { fault = reject; });
    await engine.playStreaming(project, start, end, fault);
    const origin = engine.playbackAnchor().frame;
    const capture = new AudioWorkletNode(ctx, 'capture', {numberOfInputs:2, channelCount:2, channelCountMode:'explicit',
      processorOptions:{origin, count}});
    capture.connect(ctx.destination);
    output.connect(capture);
    // An uninterrupted, exactly representable frame counter bypasses
    // the mixer on port 1. It cannot enter the audio under test on port 0.
    const clock = ctx.createBufferSource();
    clock.buffer = ctx.createBuffer(2, count, rate);
    const frames = clock.buffer.getChannelData(0);
    for (let i = 0; i < count; i++) frames[i] = (i + 1) / 1048576;
    if (mode === true) frames[rate] = frames[rate - 1];
    clock.connect(capture, 0, 1);
    clock.start(origin / rate);
    const received = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Incomplete audio at ' + ctx.currentTime)), 15000);
      capture.onprocessorerror = () => reject(Error('Capture processor failed'));
      capture.port.onmessage = ({data}) => {
        clearTimeout(timeout);
        if (data.error) reject(Error(data.error));
        else resolve(data);
      };
    });
    await ctx.resume();
    const {pcm: actual, stale} = await Promise.race([received, failure]);
    const copied = actual[0].length;
    engine.stop();
    const offline = new OfflineAudioContext(2, origin + count, rate);
    const reference = new TimelineEngine(offline);
    reference.setSources(resident);
    const clean = structuredClone(project);
    for (const track of clean.tracks) track.segments[0].sourceOffset = .5;
    reference.play(clean, start, end, origin / rate);
    const result = await offline.startRendering();
    let peak = 0, worst = 0, amplitude = 0;
    for (const ch of [0,1]) {
      const expected = result.getChannelData(ch);
      for (let i = 0; i < count; i++) {
        const delta = Math.abs(expected[i + origin] - actual[ch][i]);
        if (!Number.isFinite(delta)) throw Error('Non-finite audio');
        if (delta > peak) { peak = delta; worst = i; }
        amplitude = Math.max(amplitude, Math.abs(actual[ch][i]));
      }
    }
    return {peak, worst, amplitude, copied, stale};
  } finally {
    URL.revokeObjectURL(module);
    await ctx.close();
  }
}"""


def editor(browser, url, path, minutes):
    seconds = minutes * 60
    header = support['fixture'](path, seconds)
    # A discontinuity at the seek point rings when the device clock differs
    # from the WAV rate. Use a band-limited marker with a known centre value
    # and a steep slope to catch a one-frame slip on either clock.
    rate = support['RATE']
    with path.open('r+b') as out:
        out.seek(header + ((seconds - 4) * rate - 1024) * 8)
        for i in range(-1024, 1024):
            out.write(struct.pack('<ff', -125 / 256 + .2 * math.sin(math.tau * 1997 * i / rate), 0))
    page = browser.new_page(locale='en-US', viewport={'width': 1320, 'height': 920})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script("""localStorage.setItem('i18nextLng','en');
      window.blocks = []; window.reads = [];
      const slice = File.prototype.slice, start = AudioBufferSourceNode.prototype.start;
      File.prototype.slice = function(a,b,...args) {
        reads.push([a,b]);
        return slice.call(this,a,b,...args);
      };
      AudioBufferSourceNode.prototype.start = function(at,...args) {
        const b = this.buffer;
        if (b && b.length > 1) blocks.push([at, b.length, b.sampleRate, b.getChannelData(0)[0]]);
        return start.call(this,at,...args);
      };""")
    page.goto(url)

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    button('Import Audio').click()
    with page.expect_file_chooser() as picker:
        button('Browse WAV or RF64').click()
    picker.value.set_files(path)
    button('Link entire recording to timeline').click()
    header = page.locator('[data-track-header][data-track-index="0"]')
    header.wait_for(timeout=180000)
    slider = page.get_by_role('slider', name='Seek in project')
    assert float(slider.get_attribute('max')) == seconds
    assert page.evaluate('Math.max(...reads.map(([a,b])=>b-a))') <= 1048576
    with page.expect_download() as download:
        button('Save project').click()
    project = json.loads(download.value.path().read_text())
    assert project['version'] == 6 and len(project['sources']) == 1
    source = project['sources'][0]
    assert source['pcmLink']['frames'] == seconds * 48000 and 'wav' not in source and 'path' not in source
    button('Undo').click()
    header.wait_for(state='hidden')
    button('Redo').click()
    header.wait_for()
    page.evaluate('reads.length = blocks.length = 0')
    button('Play').click()
    page.wait_for_function('blocks.length >= 3')
    # Use the native range setter so React observes the change while the
    # animation loop is updating the playhead.
    slider.evaluate("""(el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', {bubbles: true}));
    }""", seconds - 4)
    page.wait_for_function('blocks.some(b => Math.abs(b[3] + 125/256) < 1e-6)')
    page.wait_for_function('blocks.length >= 7')
    button('Pause').click()
    blocks = page.evaluate('blocks')
    assert all(n <= rate for _, n, rate, _ in blocks)
    reads = page.evaluate('reads')
    assert max(b-a for a,b in reads) <= 1048576
    assert sum(b-a for a,b in reads) <= 8 * 1048576, reads
    assert max(b for _, b in reads) == path.stat().st_size
    assert not errors, errors
    print('PASS linked editor, save, undo, redo, seek and refill', minutes, 'minutes,',
          len(blocks), 'blocks,', sum(b-a for a,b in reads), 'playback bytes', flush=True)
    page.close()


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--minutes', type=int, choices=[10, 30, 60, 120, 240], default=10)
    args = parser.parse_args()
    with TemporaryDirectory() as temp, sync_playwright() as pw, ThreadingHTTPServer(
        ('127.0.0.1', 0), partial(support['Quiet'], directory=str(support['DIST']))
    ) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),
                                     args=['--autoplay-policy=no-user-gesture-required'])
        try:
            editor(browser, f'http://127.0.0.1:{server.server_port}/', Path(temp) / 'Interview.wav', args.minutes)
            with vite() as url:
                page = browser.new_page()
                page.route(url, lambda route: route.fulfill(content_type='text/html', body='<!doctype html>'))
                page.goto(url)
                for mode in ('aligned', 'mixed'):
                    result = page.evaluate(COMPARE, mode)
                    print('Real-time Web Audio vs resident', mode, result, flush=True)
                    assert result['copied'] == 228000 and result['amplitude'] > .05 and result['peak'] < 1e-5, result
                try:
                    page.evaluate(COMPARE, True)
                except PlaywrightError as error:
                    if 'Reference sample discontinuity at 48000' not in str(error):
                        raise
                    print('PASS detected repeated reference sample at 48000', flush=True)
                else:
                    raise AssertionError('Repeated reference sample went undetected')
                page.close()
        finally:
            browser.close()
            server.shutdown()


if __name__ == '__main__':
    run()
