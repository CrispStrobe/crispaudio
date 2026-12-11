// Browser-only test entry loaded by verify-level-renders.py. No live devices.
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {applyCuts, matchCutMedia} from '../src/lib/interchange/applyCuts.ts';
import {cutInterchange} from '../src/lib/cutInterchange.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {openFcpxml} from '../src/lib/interchange/readFcpxml.ts';
import {openXmeml} from '../src/lib/interchange/readXmeml.ts';
import {writeFcpxml} from '../src/lib/interchange/writeFcpxml.ts';
import {writeXmeml} from '../src/lib/interchange/writeXmeml.ts';
import {projectCuts} from '../src/lib/interchange/projectCuts.ts';

export async function exchange({project, wav, name}) {
  const ctx = new OfflineAudioContext(2, 1, project.sampleRate);
  const input = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
  const buffer = await ctx.decodeAudioData(input.buffer);
  const sources = new Map([['src', {
    id:'src', name, filePath:'/CrispAudio-Levels/' + name, buffer,
    duration:buffer.duration, sampleRate:buffer.sampleRate, channels:buffer.numberOfChannels,
  }]]);
  const engine = new TimelineEngine(ctx);
  engine.setSources(sources);
  const clean = {...project, tracks:[], duration:0, minimumDuration:0};
  const results = {};
  for (const target of ['fcpxml', 'xmeml', 'Clip.1', 'Clip.2']) {
    let text, cuts, warnings;
    if (target === 'fcpxml') {
      ({text, warnings} = writeFcpxml(projectCuts(project, sources)));
      cuts = openFcpxml(text).read(0);
    } else if (target === 'xmeml') {
      ({text, warnings} = writeXmeml(projectCuts(project, sources, 'en', 'xmeml')));
      cuts = openXmeml(text).read(0);
    } else {
      const otio = cutInterchange(project, sources, target);
      warnings = otio.warnings;
      text = JSON.stringify(otio.document, null, 2);
      cuts = readOtio(text);
    }
    const restored = applyCuts(cuts, clean, sources, matchCutMedia(cuts, clean, sources));
    const rendered = await engine.renderMixRange(restored, 0, 2);
    const pcm = [];
    for (const ch of [0, 1]) {
      const bytes = new Uint8Array(rendered.getChannelData(ch).buffer);
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      pcm.push(btoa(raw));
    }
    results[target] = {text, warnings, pcm};
  }
  return results;
}
