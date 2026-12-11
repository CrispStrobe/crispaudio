// Browser bridge for verify-fade-curves.py. Use the production clip graph
// and both OTIOZ profiles. The numerical reference lives in Python.
import {TimelineEngine} from '../src/audio/engine/TimelineEngine.ts';
import {reviewOtioz} from '../src/lib/interchange/otioz.ts';
import {readOtioz} from '../src/lib/interchange/readOtioz.ts';
import {assembleCutImport} from '../src/lib/interchange/stageMedia.ts';

function channel(samples) {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export async function exchange({project, ranges, frames}) {
  const hz = project.sampleRate;
  const context = new OfflineAudioContext(2, 1, hz);
  const buffer = context.createBuffer(2, frames, hz);
  buffer.getChannelData(0).fill(.25);
  buffer.getChannelData(1).fill(-.5);
  const sources = new Map([['src', {
    id: 'src', name: 'Stereo', channels: 2, sampleRate: hz, duration: buffer.duration, buffer,
  }]]);
  async function render(edit, recordings) {
    const engine = new TimelineEngine(context);
    engine.setSources(recordings);
    const results = [];
    for (const [start, end] of ranges) {
      // renderMixRange preserves history by rendering from project zero.
      // Use renderToBuffer to really resume the envelope inside each fade.
      const pcm = start ? await engine.renderToBuffer(edit, start / hz, end / hz)
        : await engine.renderMixRange(edit, 0, edit.duration);
      if (pcm.length < end - start || pcm.numberOfChannels !== 2) throw Error('Truncated stereo render');
      // Web Audio previews round fractional buffer lengths up and pad
      // ranges shorter than 10 ms. Check exactly the requested interval.
      results.push([0, 1].map(ch => channel(pcm.getChannelData(ch).subarray(0, end - start))));
    }
    return results;
  }
  const results = {original: await render(project, sources)};
  const signal = new AbortController().signal;
  for (const schema of ['Clip.1', 'Clip.2']) {
    const packed = reviewOtioz(project, sources, schema, 'en');
    const unpacked = await readOtioz(await packed.build(signal), 'en', signal);
    const empty = {...project, tracks: [], minimumDuration: 0, duration: 0};
    const applied = assembleCutImport({...unpacked, project: empty, sources: new Map(), bindings: new Map()}, false);
    results[schema] = await render(applied.project, applied.sources);
  }
  return results;
}
