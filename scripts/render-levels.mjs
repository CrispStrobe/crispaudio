// Browser-only test entry loaded by verify-level-renders.py. No live devices.
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {applyCuts, matchCutMedia} from '../src/lib/interchange/applyCuts.ts';
import {cutInterchange} from '../src/lib/cutInterchange.ts';
import {readOtio} from '../src/lib/interchange/readOtio.ts';
import {reviewOtioz} from '../src/lib/interchange/otioz.ts';
import {readOtioz} from '../src/lib/interchange/readOtioz.ts';
import {assembleCutImport} from '../src/lib/interchange/stageMedia.ts';
import {openFcpxml} from '../src/lib/interchange/readFcpxml.ts';
import {openXmeml} from '../src/lib/interchange/readXmeml.ts';
import {writeFcpxml} from '../src/lib/interchange/writeFcpxml.ts';
import {writeXmeml} from '../src/lib/interchange/writeXmeml.ts';
import {aafWarnings, fromAaf, toAaf} from '../src/lib/interchange/aaf.ts';
import {projectCuts} from '../src/lib/interchange/projectCuts.ts';

function base64(bytes) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export async function exchange({project, wav, name, linkedPath}) {
  const ctx = new OfflineAudioContext(2, 1, project.sampleRate);
  const input = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
  const buffer = await ctx.decodeAudioData(input.buffer);
  const sources = new Map([['src', {
    id:'src', name, filePath:linkedPath ?? '/CrispAudio-Levels/' + name, buffer,
    duration:buffer.duration, sampleRate:buffer.sampleRate, channels:buffer.numberOfChannels,
  }]]);
  const clean = {...project, tracks:[], duration:0, minimumDuration:0};
  const results = {};
  const targets = ['fcpxml', 'xmeml', 'Clip.1', 'Clip.2', 'OTIOZ-Clip.1', 'OTIOZ-Clip.2'];
  if (linkedPath) targets.push('aaf', 'combined');
  for (const target of targets) {
    const engine = new TimelineEngine(ctx);
    let text, cuts, warnings, archive, restored;
    if (target.startsWith('OTIOZ-')) {
      const signal = new AbortController().signal;
      const packed = reviewOtioz(project, sources, target.slice(6), 'en');
      const blob = await packed.build(signal);
      archive = base64(new Uint8Array(await blob.arrayBuffer()));
      const unpacked = await readOtioz(blob, 'en', signal);
      const applied = assembleCutImport({...unpacked, project: clean, sources: new Map(), bindings: new Map()}, false);
      restored = applied.project;
      engine.setSources(applied.sources);
      warnings = [...packed.warnings, ...unpacked.cuts.warnings];
    } else if (target === 'aaf' || target === 'combined') {
      const mode = target === 'combined' ? 'combined' : 'separate';
      const inputCuts = projectCuts(project, sources);
      const edit = await window.exchangeAaf(JSON.stringify(toAaf(inputCuts, mode)), target);
      warnings = aafWarnings(inputCuts, 'en', mode);
      cuts = fromAaf(edit, '');
    } else if (target === 'fcpxml') {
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
    if (!restored) {
      engine.setSources(sources);
      restored = applyCuts(cuts, clean, sources, matchCutMedia(cuts, clean, sources));
    }
    const rendered = await engine.renderMixRange(restored, 0, 2);
    const pcm = [];
    for (const ch of [0, 1]) {
      const bytes = new Uint8Array(rendered.getChannelData(ch).buffer);
      pcm.push(base64(bytes));
    }
    results[target] = {text, warnings, pcm, archive};
  }
  return results;
}
