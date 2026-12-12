import type {AudioSource, TimelineProject} from '../../types/audio';
import {aafWarnings, toAaf, type AafLevels} from './aaf';
import type {CutTimeline, CutTrack} from './model';
import {prepareAudioFiles} from './otioz';
import {planSelective} from './selectiveOtioz';
import {folderAudio, saveFolder} from './selectiveFolder';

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
  const warnings = aafWarnings({...wet, tracks: [...wet.tracks, ...dry.tracks]}, language, mode, true);
  if (wet.tracks.length + dry.tracks.length > plan.project.tracks.length) warnings.push(language === 'de'
    ? 'Überlappende Clips und unterschiedliche Abtastraten oder Kanalzahlen liegen auf getrennten Spuren. Prüfe die Pegelautomation.'
    : 'Overlapping clips and different sample rates or channel counts use separate tracks. Check the gain automation.');
  return {edit, originals, handles, renders, history, ...folderAudio(audio, history), warnings, speed: rendered};
}

export type SelectiveAaf = ReturnType<typeof reviewSelectiveAaf>;

export function saveSelectiveAaf(output: string, review: SelectiveAaf, signal: AbortSignal,
  publishing: () => void, progress: (fraction: number) => void) {
  const {edit, originals, history} = review;
  return saveFolder('begin_selective_aaf', {edit, originals, history, output}, review, signal, publishing, progress);
}
