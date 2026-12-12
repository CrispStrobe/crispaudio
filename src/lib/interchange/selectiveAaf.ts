import {invoke} from '@tauri-apps/api/core';
import type {AudioSource, TimelineProject} from '../../types/audio';
import {nativeOutputLimit} from '../nativeOutputLimit';
import {mixBlock} from '../streamingMixer';
import type {StreamingPcm} from '../wavExport';
import {aafWarnings, toAaf, type AafLevels} from './aaf';
import type {CutTimeline, CutTrack} from './model';
import {prepareAudioFiles} from './otioz';
import type {PageDigests} from './otiozLinked';
import {planSelective} from './selectiveOtioz';

type Write = (file: number, offset: number, block: ArrayBuffer) => Promise<void>;

// A clip print runs at the project rate. Its unaffected neighbour may use
// another clock. Give each layout a separate lane with the same envelope,
// then let toAaf check every sample position without rounding the edit.
function composition(cuts: CutTimeline, printed: boolean, floor: number) {
  const media = new Map(cuts.media.map(m => [m.key, m]));
  const tracks: CutTrack[] = [];
  let duration = floor;
  for (const track of cuts.tracks) {
    if (track.enabled !== printed) continue;
    const lanes = new Map<string, CutTrack['clips']>();
    for (const clip of track.clips) {
      const m = media.get(clip.mediaKey)!;
      const key = m.sampleRate + '/' + m.channels;
      if (!lanes.has(key)) lanes.set(key, []);
      lanes.get(key)!.push(clip);
      duration = Math.max(duration, clip.startTime + clip.duration);
    }
    for (const [key, clips] of lanes) {
      const name = lanes.size === 1 ? track.name : track.name + ' · ' + key;
      tracks.push({...track, enabled: true, clips, name});
    }
  }
  return {...cuts, tracks, duration};
}

// Integer PCM is required by the linked AAF profile. Never clip a float
// recording or a processor tail to make it fit. Reject the whole stage.
async function writeWav(pcm: AudioBuffer | StreamingPcm, size: number, file: number, signal: AbortSignal, write: Write) {
  const {numberOfChannels: channels, length, sampleRate} = pcm;
  const stride = channels * 4;
  if (size !== 44 + length * stride || (channels !== 1 && channels !== 2)) throw new Error('otio.aafRenderSource');
  const buffers = Array.from({length: channels}, () => new Float32Array(Math.min(mixBlock, length)));
  let offset = 0;
  for (let first = 0; first < length; first += mixBlock) {
    signal.throwIfAborted();
    const n = Math.min(mixBlock, length - first);
    const planes = buffers.map(b => b.subarray(0, n));
    if ('fill' in pcm) {
      await pcm.fill(first, planes, signal);
      signal.throwIfAborted();
    } else {
      planes.forEach((plane, c) => {
        if (pcm.copyFromChannel) return pcm.copyFromChannel(plane, c, first);
        const data = pcm.getChannelData(c);
        if (data.length !== length) throw new Error('otio.aafRenderSource');
        plane.set(data.subarray(first, first + n));
      });
    }
    let pos = first ? 0 : 44;
    const block = new ArrayBuffer(pos + n * stride);
    const view = new DataView(block);
    if (!first) {
      const bytes = new Uint8Array(block), encoder = new TextEncoder();
      bytes.set(encoder.encode('RIFF'));
      view.setUint32(4, size - 8, true);
      bytes.set(encoder.encode('WAVEfmt '), 8);
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, channels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * stride, true);
      view.setUint16(32, stride, true);
      view.setUint16(34, 32, true);
      bytes.set(encoder.encode('data'), 36);
      view.setUint32(40, size - 44, true);
    }
    for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) {
      const sample = planes[c][i];
      if (!(sample >= -1 && sample <= 1)) throw new Error('otio.aafRenderPeak');
      view.setInt32(pos, sample === 1 ? 0x7fffffff : Math.round(sample * 0x80000000), true);
      pos += 4;
    }
    await write(file, offset, block);
    signal.throwIfAborted();
    offset += pos;
  }
  if (offset !== size) throw new Error('otio.aafRenderSource');
}

/** The two linked AAFs share media. Neither graph names a source path.
 * Only the native stage can assign destination URLs after verification. */
export function reviewSelectiveAaf(project: TimelineProject, sources: Map<string, AudioSource>,
  mode: AafLevels, language: 'en' | 'de', signal: AbortSignal) {
  signal.throwIfAborted();
  if (mode === 'dry') throw new Error('otio.selectiveEmpty');
  const plan = planSelective(project, sources, language, 'aaf');
  const {cuts, audio, paths, rendered} = prepareAudioFiles(plan.project, sources, language, false, 'aaf', plan);
  const floor = Math.max(project.minimumDuration ?? 0, project.duration);
  const wet = composition(cuts, true, floor), dry = composition(cuts, false, floor);
  const edit = toAaf(wet, mode, 'numbered'), originals = toAaf(dry, mode, 'numbered');
  const handles = originals.tracks.flatMap((track, i) => track.clips.map(clip => {
    const source = originals.sources[clip.source];
    return {track: i + 1, file: source.url, name: clip.name, rate: source.rate, head: clip.offset,
      duration: clip.length, tail: source.frames - clip.offset - clip.length};
  }));
  const renders = plan.history(paths);
  const history = JSON.stringify(renders);
  const files = Array.from(audio.values(), ({file}) => ({...file}));
  const size = files.reduce((total, f) => total + f.size, 0);
  if (files.some(f => f.size - 8 > 0xffffffff) || size > nativeOutputLimit ||
      new TextEncoder().encode(history).length > 8 * 1024 ** 2) throw new Error('otio.aafRenderLimit');
  const warnings = aafWarnings({...wet, tracks: [...wet.tracks, ...dry.tracks]}, language, mode, true);
  if (wet.tracks.length + dry.tracks.length > plan.project.tracks.length) warnings.push(language === 'de'
    ? 'Überlappende Clips und unterschiedliche Abtastraten oder Kanalzahlen liegen auf getrennten Spuren. Prüfe die Pegelautomation.'
    : 'Overlapping clips and different sample rates or channel counts use separate tracks. Check the gain automation.');
  async function stream(signal: AbortSignal, write: Write) {
    signal.throwIfAborted();
    const digests: PageDigests = new Map();
    let id = 0;
    for (const {file, open} of audio.values()) {
      signal.throwIfAborted();
      await writeWav(open(digests), file.size, ++id, signal, write);
    }
  }
  return {edit, originals, handles, renders, history, files, size, stream, warnings, speed: rendered};
}

export type SelectiveAaf = ReturnType<typeof reviewSelectiveAaf>;

/** One acknowledged block in flight. Closing review even during the initial
 * reservation must release the ticket. The final rename decides publication. */
export async function saveSelectiveAaf(output: string, review: SelectiveAaf, signal: AbortSignal,
  publishing: () => void, progress: (fraction: number) => void) {
  signal.throwIfAborted();
  const {edit, originals, history, size} = review;
  const token = await invoke<string>('begin_selective_aaf', {edit, originals, history, output});
  let cancellation: Promise<void> | undefined;
  const cancel = () => cancellation ??= invoke<void>('cancel_selective_aaf', {token}).catch(() => {});
  signal.addEventListener('abort', cancel, {once: true});
  try {
    signal.throwIfAborted();
    let written = 0, last = 0;
    await review.stream(signal, async (file, offset, block) => {
      signal.throwIfAborted();
      const next = written + block.byteLength;
      if (!block.byteLength || block.byteLength > 1024 * 1024 || next > size) throw new Error('otio.aafRenderSource');
      await invoke('write_selective_aaf', block, {headers: {
        'x-token': token, 'x-file': String(file), 'x-offset': String(offset),
      }});
      signal.throwIfAborted();
      written = next;
      if (written === size || (written - last) / size >= .001) {
        progress(written / size);
        last = written;
      }
    });
    signal.throwIfAborted();
    if (written !== size) throw new Error('otio.aafRenderSource');
    publishing();
    signal.throwIfAborted();
    // Native verification rereads every staged WAV. Leave it cancellable
    // until the atomic publish wins, then honour a successful result.
    await invoke('finish_selective_aaf', {token});
  } catch (error) {
    await cancel();
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
