import type {AudioSource, TimelineProject} from '../../types/audio';
import {writeOtio} from '../cutInterchange';
import {videoClips} from '../videoEditing';
import type {CutTimeline, CutTrack} from './model';
import {prepareAudioFiles} from './otioz';
import {openFcpxml} from './readFcpxml';
import {OTIO_MAX_BYTES, readOtio} from './readOtio';
import {openXmeml} from './readXmeml';
import {folderAudio, saveFolder} from './selectiveFolder';
import {planSelective, selectiveXmlRate} from './selectiveOtioz';
import {writeFcpxml} from './writeFcpxml';
import {writeXmeml} from './writeXmeml';

type Destination = 'fcpxml' | 'xmeml' | 'Clip.1' | 'Clip.2';
const xmlRoot = 'file:///__CrispAudio_Package__/';
const epsilon = 1e-9;

// Use the fader once, after any printed voice. This is safe on independent
// lanes because the planner has already printed non-linear strips, buses,
// automated faders and unrepresentable products as a whole.
function foldFader(track: CutTrack): CutTrack {
  if (!track.mix) return track;
  const {volume, automation} = track.mix;
  if (automation.length) throw new Error('otio.invalidLevels');
  return {...track, mix: undefined, clips: track.clips.map(c => {
    const gain = volume * (c.audio?.gain ?? 1);
    return {...c, audio: {fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear',
      fadeOutCurve: 'linear', ...c.audio, gain}};
  })};
}

// Reopen both edits before asking for full-recording consent. File IDs and
// physical lanes can change (notably exploded stereo). Compare the actual
// windows by locator and source clock, including repeated uses of one WAV.
function checkReturn(expected: CutTimeline, actual: CutTimeline, wet: boolean) {
  const grid = () => { throw new Error('otio.portableGrid'); };
  function windows(cuts: CutTimeline) {
    const media = new Map(cuts.media.map(m => [m.key, m]));
    return cuts.tracks.flatMap(t => {
      if (!t.enabled || t.kind !== 'Audio' || (wet && t.mix)) grid();
      return t.clips.map(c => {
        const m = media.get(c.mediaKey)!;
        return {url: m.url, rate: m.sampleRate, channels: m.channels, origin: m.sourceStart ?? 0,
          start: c.startTime, duration: c.duration, offset: c.sourceOffset,
          gain: c.audio?.gain ?? 1, fadeIn: c.audio?.fadeInDuration ?? 0, fadeOut: c.audio?.fadeOutDuration ?? 0};
      });
    }).sort((a, b) => a.url!.localeCompare(b.url!) || a.origin - b.origin || a.start - b.start ||
      a.offset - b.offset || a.duration - b.duration || a.gain - b.gain || a.fadeIn - b.fadeIn || a.fadeOut - b.fadeOut);
  }
  const before = windows(expected), after = windows(actual);
  if (before.length !== after.length || Math.abs(expected.globalStart - actual.globalStart) > epsilon ||
      actual.duration + epsilon < expected.duration) grid();
  for (const [i, a] of before.entries()) {
    const b = after[i];
    if (a.url !== b.url || a.rate !== b.rate || a.channels !== b.channels ||
        Math.abs(a.origin - b.origin) > epsilon || Math.abs(a.start - b.start) > epsilon ||
        Math.abs(a.offset - b.offset) > epsilon || Math.abs(a.duration - b.duration) > epsilon ||
        (wet && (Math.abs(a.gain - b.gain) > 1e-12 || Math.abs(a.fadeIn - b.fadeIn) > epsilon ||
          Math.abs(a.fadeOut - b.fadeOut) > epsilon))) grid();
  }
}

export function reviewSelectivePortable(project: TimelineProject, sources: Map<string, AudioSource>,
  destination: Destination, language: 'en' | 'de', signal: AbortSignal) {
  signal.throwIfAborted();
  if (videoClips(project.video).length || project.video?.graphics?.some(t => t.clips.length) ||
      project.video?.captions?.cues.length) throw new Error('otio.portableAudio');
  const format = destination === 'Clip.1' || destination === 'Clip.2' ? 'otio' : destination;
  const extension = format === 'xmeml' ? 'xml' : format;
  const plan = planSelective(project, sources, language, format);
  const {cuts, audio, paths, rendered} = prepareAudioFiles(plan.project, sources, language, false, 'portable', plan);
  const waves = Array.from(audio.values(), ({wave}) => ({...wave}));
  // Lane numbers refer to the logical Timeline edit, before xmeml splits
  // stereo channels. Keep the original fader value even when gain is zero.
  const foldedFaders = cuts.tracks.filter(t => t.enabled).flatMap((t, index) =>
    t.mix ? [{lane: index + 1, volume: t.mix.volume}] : []);
  const renders = {...plan.history(paths), ...(foldedFaders.length && {foldedFaders})};
  const history = JSON.stringify(renders);
  const delivery = folderAudio(audio, history);
  const warnings = new Set(cuts.warnings);
  const de = language === 'de';
  if (foldedFaders.length) warnings.add(de
    ? 'Timeline enthält die festen Spurpegel als Teil der editierbaren Clip-Pegel.'
    : 'Timeline folds static track faders into editable clip gains.');
  if (renders.items.some(r => r.paddingFrames)) warnings.add(de
    ? 'Stille verlängert ausklingende Effekte bis zum nächsten Bild. processing.json nennt die zusätzlichen Samples.'
    : 'Silence extends effect tails to the next frame. See processing.json for the padding sample counts.');

  function composition(wet: boolean): CutTimeline {
    const tracks = cuts.tracks.filter(t => t.enabled === wet).map(t =>
      wet && format !== 'otio' ? foldFader(t) : {...t, enabled: true});
    const used = new Set(tracks.flatMap(t => t.clips.map(c => c.mediaKey)));
    const media = cuts.media.filter(m => used.has(m.key)).map(m =>
      format === 'otio' ? m : {...m, url: xmlRoot + m.url});
    let duration = Math.max(project.minimumDuration ?? 0, project.duration);
    for (const t of tracks) for (const c of t.clips) duration = Math.max(duration, c.startTime + c.duration);
    if (format === 'xmeml') {
      const fps = selectiveXmlRate(cuts.frameRate!);
      // Never round away a sample or let a receiver without Premiere ticks
      // slip a trim. Extend the canvas, never the underlying dry recording.
      const grid = (time: number, rate: number) => Math.abs(Math.round(time * rate) / rate - time) <= epsilon;
      const rates = new Map(media.map(m => [m.key, selectiveXmlRate(m.sourceRate ?? fps)]));
      if (!grid(cuts.globalStart, fps) || media.some(m => !grid(m.sourceStart ?? 0, rates.get(m.key)!)) ||
          tracks.some(t => t.clips.some(c => !grid(c.startTime, fps) || !grid(c.startTime + c.duration, fps) ||
            !grid(c.sourceOffset, rates.get(c.mediaKey)!) || !grid(c.duration, rates.get(c.mediaKey)!))))
        throw new Error('otio.portableGrid');
      if (!grid(duration, fps)) duration = Math.ceil(duration * fps) / fps;
    }
    return {...cuts, name: wet ? cuts.name : cuts.name + ' · Originals', tracks, media, duration, warnings: []};
  }

  function serialize(edit: CutTimeline, wet: boolean) {
    const note = (values: string[]) => {
      for (const message of values) warnings.add((wet ? 'Timeline' : 'Originals') + ' · ' + message);
    };
    if (destination === 'Clip.1' || destination === 'Clip.2') {
      const result = writeOtio(edit, destination, language);
      note(result.warnings);
      const text = JSON.stringify(result.document);
      if (new TextEncoder().encode(text).length > OTIO_MAX_BYTES) throw new Error('otio.large');
      checkReturn(edit, readOtio(text, language), wet);
      return text;
    }
    const [write, open] = destination === 'fcpxml' ? [writeFcpxml, openFcpxml] : [writeXmeml, openXmeml];
    const result = write(edit, language);
    note(result.warnings);
    checkReturn(edit, open(result.text, language).read(0), wet);
    return result.text;
  }

  const wet = composition(true), dry = composition(false);
  const timeline = serialize(wet, true), originals = serialize(dry, false);
  const byKey = new Map(cuts.media.map(m => [m.key, m]));
  const handles = dry.tracks.flatMap((track, i) => track.clips.map(c => {
    const m = byKey.get(c.mediaKey)!, rate = m.sampleRate!;
    const head = Math.round(c.sourceOffset * rate), end = Math.round((c.sourceOffset + c.duration) * rate);
    return {track: i + 1, name: c.name, file: m.url!, rate, head, duration: end - head,
      tail: Math.round(m.duration! * rate) - end};
  }));
  return {name: cuts.name, format, extension, timeline, originals, history, waves, renders, handles, ...delivery,
    tracks: wet.tracks.length, originalTracks: dry.tracks.length, markers: wet.markers.length,
    clips: wet.tracks.reduce((n, t) => n + t.clips.length, 0), warnings: [...warnings], speed: rendered} as const;
}

export type SelectivePortable = ReturnType<typeof reviewSelectivePortable>;

export function saveSelectivePortable(output: string, review: SelectivePortable, signal: AbortSignal,
  publishing: () => void, progress: (fraction: number) => void) {
  const {format, timeline, originals, history, waves} = review;
  return saveFolder('begin_selective_portable', {format, timeline, originals, history, waves, output},
    review, signal, publishing, progress);
}
