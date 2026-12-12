import type {AudioSource, AudioSegment, EffectConfig, GainPoint, TimelineProject, TimelineTrack} from '../../types/audio';
import {prepareStreamingClip, prepareStreamingMixer} from '../streamingMixer';
import {streamingMixPlan} from '../streamingMixdown';
import type {StreamingPcm} from '../wavExport';
import {projectXmlGain} from './xmlGain';
import {xmemlRate} from './xmemlTime';
import {reviewOtioz} from './otioz';
import {renderInputs, type PageDigests} from './otiozLinked';
import {aafRenderFade, printClip, printTrack, trackNeedsRender, selectiveBlock, type SelectiveTarget} from './processingReview';

// The description is inert data, deliberately independent of project IDs,
// embedded plug-in state, source journals, paths, labels and editorial groups.
function points(values?: GainPoint[]) {
  return values?.map(({time, value, curve}) => ({time, value, curve: curve === 'step' ? 'step' : 'linear'}));
}
const parameters = ['mix', 'time', 'feedback', 'depth', 'rate', 'freq', 'q', 'gain', 'size', 'decay',
  'threshold', 'knee', 'ratio', 'attack', 'release', 'bits', 'drive'];
function rack(effects?: EffectConfig[]) {
  return effects?.filter(f => f.enabled).map(({type, params, automation}) => ({
    type, params: Object.fromEntries(parameters.filter(k => k in params).map(k => [k, params[k]])),
    automation: automation && Object.fromEntries(Object.entries(automation).filter(([k]) => parameters.includes(k))
      .map(([k, lane]) => [k, points(lane)])),
  }));
}

function fades(item: AudioSegment | TimelineTrack) {
  return {fadeInDuration: item.fadeInDuration, fadeOutDuration: item.fadeOutDuration,
    fadeInCurve: item.fadeInCurve, fadeOutCurve: item.fadeOutCurve};
}

/** All tracks connected by a send, output or side chain form one
 * component. The master sum is linear and connects none of them. */
function components(tracks: TimelineTrack[]) {
  const edges = new Map(tracks.map(t => [t.id, new Set<string>()]));
  for (const t of tracks) {
    for (const other of [t.output, t.ducking?.source, ...(t.sends ?? []).map(s => s.target)]) {
      if (other === undefined || other === 'master') continue;
      edges.get(t.id)!.add(other);
      edges.get(other)!.add(t.id);
    }
  }
  const groups = new Map<string, TimelineTrack[]>();
  for (const t of tracks) {
    if (!groups.has(t.id)) {
      const group: TimelineTrack[] = [];
      const queue = new Set([t.id]);
      for (const current of queue) {
        groups.set(current, group);
        for (const next of edges.get(current)!) queue.add(next);
      }
    }
    groups.get(t.id)!.push(t);
  }
  return [...new Set(groups.values())];
}

type Voice = ReturnType<typeof prepareStreamingClip>;
type Mode = 'clip' | 'track' | 'group';

export function selectiveXmlRate(rate: number) {
  try { return xmemlRate(rate).fps; }
  catch { throw new Error('otio.portableGrid'); }
}

// xmeml has integer sequence frames. Extend only the end of a printed
// effect tail and only with silence. The processing record separates the
// real PCM extent from the alignment samples. Never pad the dry recording.
function padTail(voice: Voice, fps: number, rate: number) {
  const end = (voice.start + voice.length) / rate;
  const next = Math.ceil((end - 1e-9) * fps) / fps;
  const padding = Math.round(next * rate) - voice.start - voice.length;
  if (padding < 0 || padding > rate || Math.abs(Math.round(next * rate) / rate - next) > 1e-9)
    throw new Error('otio.portableGrid');
  return padding;
}

function extend(pcm: StreamingPcm, padding: number): StreamingPcm {
  if (!padding) return pcm;
  return {...pcm, length: pcm.length + padding, async fill(first, planes, signal) {
    signal.throwIfAborted();
    const n = Math.max(0, Math.min(planes[0].length, pcm.length - first));
    if (n) await pcm.fill(first, planes.map(p => p.subarray(0, n)), signal);
    for (const plane of planes) plane.fill(0, n);
  }};
}

export function planSelective(project: TimelineProject, sources: Map<string, AudioSource>,
  language: 'en' | 'de', format: SelectiveTarget = 'otioz', xmlGain: 'render' | 'editable' = 'render') {
  const separate = format !== 'otioz';
  const needsRender = (c: AudioSegment) => printClip(c, format);
  const block = selectiveBlock(project);
  if (block) throw new Error(block);
  // Validate the complete topology, insert state and post-insert layouts
  // before separating it into smaller graphs.
  prepareStreamingMixer(project, sources);
  const rate = project.sampleRate;
  const number = new Map(project.tracks.map((t, i) => [t.id, i + 1]));
  const originals: TimelineTrack[] = [], tracks: TimelineTrack[] = [];
  const generated = new Map<string, Voice & {name: string; duration: number; sampleRate: number; padding: number}>();
  const jobs: {id: string; mode: Mode; tracks: TimelineTrack[]}[] = [];
  function add(mode: Mode, prepare: (inputs: Map<string, AudioSource>) => Voice, input: TimelineTrack[], clip: AudioSegment) {
    const voice = prepare(sources);
    const padding = format === 'xmeml' && voice.tailFrames
      ? padTail(voice, selectiveXmlRate(project.frameRate ?? 25), rate) : 0;
    const length = voice.length + padding;
    const id = crypto.randomUUID(), name = 'Render ' + (jobs.length + 1), duration = length / rate;
    generated.set(id, {...voice, name, duration, length, padding, sampleRate: rate,
      open: (digests?: PageDigests) => extend(digests ? prepare(renderInputs(sources, digests)).open() : voice.open(), padding)});
    jobs.push({id, mode, tracks: input});
    // Each derivative already owns gain, clip fades and any audible tail.
    // A standalone voice still flows through the original editable track mix.
    return {
      id, name: mode === 'clip' ? clip.name : name, color: clip.color, trackId: clip.trackId, sourceId: id,
      sourceOffset: 0, startTime: voice.start / rate, duration, linkGroup: mode === 'clip' ? clip.linkGroup : undefined,
      effects: [], gain: 1, fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear',
    } satisfies AudioSegment;
  }
  function retain(t: TimelineTrack, segments: AudioSegment[]) {
    if (separate) return; // Folder exports carry a complete dry edit below.
    const id = crypto.randomUUID();
    originals.push({id, name: (language === 'de' ? 'Original (stumm) ' : 'Original (muted) ') + number.get(t.id),
      segments: segments.map(c => ({...c, trackId: id, linkGroup: undefined, effects: []})),
      volume: t.volume, automation: t.automation, muted: true, solo: false, pan: 0});
  }
  // Only opt in on independent strips. Check the exact voice extent,
  // including a printed insert's tail and any xmeml alignment silence.
  const gainAutomation: {track: number; volume: number; points: ReturnType<typeof points>;
    keyframes: number; physicalKeys: number; splits: number}[] = [];
  const gainFallback: number[] = [];
  let remaining = 20000, remainingSplits = 2000;
  function canKey(t: TimelineTrack) {
    if (!t.automation?.length || trackNeedsRender(t) || (format !== 'fcpxml' && format !== 'xmeml')) return false;
    const fps = format === 'xmeml' ? selectiveXmlRate(project.frameRate ?? 25) : 0;
    const mix = {volume: t.volume, automation: t.automation};
    let keyframes = 0, physicalKeys = 0, splits = 0;
    for (const c of t.segments) {
      const voice = needsRender(c) ? prepareStreamingClip(c, sources, rate) : undefined;
      const padding = voice?.tailFrames && fps ? padTail(voice, fps, rate) : 0;
      const source = !voice && c.sourceClock?.sourceId === c.sourceId ? c.sourceClock : undefined;
      if (!voice && format === 'fcpxml' && (source?.sourceStart ?? 0) + c.sourceOffset + c.duration > 7 * 86400) return false;
      const clock = source?.sourceRate;
      const keys = projectXmlGain(format, mix, voice ? voice.start / rate : c.startTime,
        voice ? (voice.length + padding) / rate : c.duration, voice ? 1 : c.gain,
        rate, fps, fps && clock ? selectiveXmlRate(clock) : fps);
      // A split multiplies every physical link in the group. Keep the
      // linked original cuts intact and print the automated track instead.
      if (!keys || (c.linkGroup && keys.length > 1)) return false;
      // A whole picture frame can still fall between two source samples.
      // Never restart a dry recording on a fractional sample at a through edit.
      if (!voice && keys.length > 1) {
        const hz = sources.get(c.sourceId)!.sampleRate;
        for (const part of keys.slice(1)) {
          const offset = c.sourceOffset + (part[0].time - keys[0][0].time);
          if (Math.abs(Math.round(offset * hz) / hz - offset) > 1e-9) return false;
        }
      }
      const n = keys.reduce((sum, part) => sum + part.length, 0);
      const channels = voice?.channels ?? sources.get(c.sourceId)!.channels;
      physicalKeys += n * (format === 'xmeml' ? channels : 1);
      keyframes += n;
      splits += keys.length - 1;
      if (keyframes > remaining || splits > remainingSplits) return false;
    }
    remaining -= keyframes;
    remainingSplits -= splits;
    gainAutomation.push({track: number.get(t.id)!, volume: t.volume, points: points(t.automation), keyframes, physicalKeys, splits});
    return true;
  }
  for (const group of components(project.tracks)) {
    const input = group.filter(t => t.segments.length);
    if (!input.length) continue;
    const t = input[0];
    if (separate && group.length === 1 && t.muted) continue;
    const editable = xmlGain === 'editable' && (format === 'fcpxml' || format === 'xmeml');
    const keyed = editable && group.length === 1 && canKey(t);
    if (group.length > 1 || (!keyed && printTrack(t, format))) {
      if (editable) for (const strip of group) {
        if (strip.automation?.length) gainFallback.push(number.get(strip.id)!);
      }
      if (group.length > 1 && group.some(t => t.muted)) throw new Error('otio.selectiveMuted');
      // Stateful strips can need history from zero. Render through the last
      // local cut and its own tail, never through unrelated later material.
      const duration = Math.max(...input.flatMap(t => t.segments.map(c => c.startTime + c.duration)));
      const strip = {...project, tracks: group.map(t => ({...t, muted: false})), duration};
      const mode = group.length === 1 ? 'track' : 'group';
      const segment = add(mode, inputs => {
        const mix = streamingMixPlan({project: strip, sources: inputs}, true);
        return {length: mix.end, start: 0, channels: 2, tailFrames: mix.tailFrames, open: mix.createPcm};
      }, group, t.segments[0]);
      tracks.push({id: t.id, name: mode === 'track' ? t.name : segment.name, muted: t.muted, pan: 0,
        solo: false, volume: 1, segments: [segment]});
      for (const source of input) retain(source, source.segments);
    } else {
      const affected = t.segments.filter(needsRender);
      if (!affected.length) { tracks.push(t); continue; }
      const segments = t.segments.map(c => !needsRender(c) ? c :
        add('clip', inputs => prepareStreamingClip(c, inputs, rate), [{...t, segments: [c]}], c));
      tracks.push({...t, segments});
      retain(t, affected);
    }
  }
  if (!jobs.length && !gainAutomation.length) throw new Error('otio.selectiveEmpty');
  // Use disabled lanes only during shared media planning. Split them back
  // out into a separate edit before serialization. A reader that ignores mute
  // flags can never accidentally play both the print and its dry inputs.
  if (separate) for (const track of project.tracks) {
    if (track.muted || track.kind === 'bus' || !track.segments.length) continue;
    originals.push({...track, muted: true, segments: track.segments.map(c => {
      if (format !== 'aaf' || !aafRenderFade(c)) return c;
      // Keep the independent opposite edge when one is unsupported. Two
      // overlapping linear ramps are one product. Both live in history.
      const edge = (duration: number, curve: string) =>
        curve === 'linear' && duration <= c.duration + 1e-9 ? duration : 0;
      const a = edge(c.fadeInDuration, c.fadeInCurve), b = edge(c.fadeOutDuration, c.fadeOutCurve);
      const overlap = a + b > c.duration + 1e-9;
      return {...c, fadeInDuration: overlap ? 0 : a, fadeOutDuration: overlap ? 0 : b};
    })});
  }

  function history(files: ReadonlyMap<string, string>) {
    const bus = (id?: string) => !id || id === 'master' ? 'master' : number.get(id);
    function strip(t: TimelineTrack, mode: Mode) {
      const duck = t.ducking;
      return {
        track: number.get(t.id), clips: t.segments.map(c => ({
          file: files.get(c.sourceId), startTime: c.startTime, duration: c.duration, sourceOffset: c.sourceOffset,
          gain: c.gain, ...fades(c), effects: rack(c.effects),
        })),
        ...(mode !== 'clip' && {
          bus: t.kind === 'bus', volume: t.volume, pan: t.pan, automation: points(t.automation),
          panAutomation: points(t.panAutomation), ...fades(t), effects: rack(t.effects), output: bus(t.output),
          sends: t.sends?.map(s => ({target: bus(s.target), gain: s.gain, preFader: s.preFader})),
          ducking: duck && {source: number.get(duck.source), threshold: duck.threshold, ratio: duck.ratio,
            attack: duck.attack, release: duck.release, maximum: duck.maximum},
        }),
      };
    }
    return {version: 1, sampleRate: rate, ...(gainAutomation.length && {gainAutomation}),
      ...(gainFallback.length && {gainFallback}), items: jobs.map(({id, mode, tracks}) => {
      const {start, length, tailFrames, padding} = generated.get(id)!;
      return {file: files.get(id), mode, start, length: length - padding, tailFrames,
        ...(padding ? {paddingFrames: padding} : {}), inputs: tracks.map(t => strip(t, mode))};
    })};
  }
  return {generated, history, format, project: {...project, tracks: [...tracks, ...originals]}};
}

export type SelectivePlan = ReturnType<typeof planSelective>;

/** Plan only. Each WAV opens fresh processor state on publication or retry.
 * Every input also passes the ordinary full-recording review and link check. */
export function reviewSelectiveOtioz(project: TimelineProject, sources: Map<string, AudioSource>,
  schema: 'Clip.1' | 'Clip.2', language: 'en' | 'de', signal: AbortSignal, target: 'browser' | 'desktop' = 'browser') {
  signal.throwIfAborted();
  const plan = planSelective(project, sources, language);
  return reviewOtioz(plan.project, sources, schema, language, false, target, plan);
}
