import type {AudioSegment, AudioSource, TimelineProject, VideoClip} from '../../types/audio';
import {pictureTrackId, pictureTracks, validPictureTracks} from '../pictureComposition';
import {timelineDuration} from '../timelineView';
import {videoClips, videoSources} from '../videoEditing';
import {applyCuts} from './applyCuts';
import {mediaUrl} from './projectCuts';
import {openFcpxml} from './readFcpxml';

type SavedHierarchy = NonNullable<TimelineProject['fcpxmlHierarchy']>;

// Never trust a saved string as export data. Opening a project may not turn
// its metadata into a library, arbitrary resources, or hidden media paths.
export function readSavedHierarchy(saved: SavedHierarchy) {
  const invalid = () => new Error('Invalid Final Cut hierarchy');
  if (saved?.version !== 1 || typeof saved.template !== 'string' ||
      Object.keys(saved).some(k => !['version', 'template', 'sourceIds'].includes(k)) ||
      !Array.isArray(saved.sourceIds) || saved.sourceIds.length > 512 ||
      saved.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 512)) throw invalid();
  const document = openFcpxml(saved.template);
  const cuts = document.read(0);
  const graph = cuts.fcpxmlHierarchy;
  if (!graph || graph.template !== saved.template || cuts.media.length !== saved.sourceIds.length) throw invalid();
  return {document, cuts, assets: graph.assets};
}

// UUIDs are allocated afresh on Apply. Compare the actual link relationships,
// source identities and ordered tracks, independently of those generated IDs.
function edit(project: TimelineProject) {
  const links = new Map<string, number>();
  function clip(c: AudioSegment | VideoClip) {
    const id = c.linkGroup, clock = c.sourceClock;
    if (id && !links.has(id)) links.set(id, links.size);
    return [c.sourceId ?? 'legacy-video', c.name, c.startTime, c.duration, c.sourceOffset,
      id && links.get(id), c.retime, c.dissolveAlignment,
      clock && [clock.sourceId, clock.sourceStart, clock.sourceRate, clock.sourceDropFrame,
        clock.width, clock.height, clock.sampleRate, clock.reel]];
  }
  const video = project.video;
  const clips = videoClips(video);
  return JSON.stringify([
    project.frameRate, project.sequenceStartSeconds ?? 0, !!project.sequenceDropFrame,
    timelineDuration(project), video?.width, video?.height, project.masterVolume ?? 1, project.tracks.some(t => t.solo),
    project.markers?.map(m => [m.name, m.time]) ?? [],
    project.sections?.map(m => [m.name, m.start, m.end]) ?? [],
    project.tracks.filter(t => t.segments.length).map(t => [
      t.name, t.muted, t.volume, t.pan, t.automation ?? [], t.panAutomation ?? [], t.output ?? 'master',
      t.fadeInDuration ?? 0, t.fadeOutDuration ?? 0,
      t.segments.map(c => [clip(c), c.gain, c.fadeInDuration, c.fadeOutDuration, c.fadeInCurve, c.fadeOutCurve]),
    ]),
    pictureTracks(video).reverse().map(t => [
      t.name, t.visible, clips.filter(c => pictureTrackId(c) === t.id).map(c => [
        clip(c), c.fadeIn, c.fadeOut, c.transition, c.transitionDuration, c.transform, c.composition, c.colorCorrection,
      ]),
    ]),
  ]);
}

export function writeFcpxmlHierarchy(project: TimelineProject, sources: Map<string, AudioSource>,
                                     language: 'en' | 'de' = 'en') {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  const stale = () => new Error(tr(
    'The edit no longer matches the Final Cut hierarchy. Choose flat FCPXML 1.10 and review the omissions.',
    'Der Schnitt passt nicht mehr zur Final-Cut-Struktur. Flaches FCPXML 1.10 wählen und Auslassungen prüfen.'));
  const saved = project.fcpxmlHierarchy;
  if (!saved) throw stale();
  const {document, cuts, assets} = readSavedHierarchy(saved);
  const video = project.video;
  if (video && !validPictureTracks(video)) throw stale();
  const cameras = new Map(videoSources(video).map(source => [source.id, source]));
  if (cameras.size !== videoSources(video).length) throw stale();
  const bindings = new Map<string, string>();
  const paths = new Map<string, string>();
  const assigned = new Map<string, string | undefined>();
  const durations = new Map<string, number>();
  for (const [index, media] of cuts.media.entries()) {
    const id = saved.sourceIds[index], asset = assets[index];
    bindings.set(media.key, id);
    const source = media.kind === 'Audio' ? sources.get(id) : cameras.get(id);
    if (!source || !Number.isFinite(source.duration)) throw stale();
    // Chromium can round a resampled decode down by one project sample.
    // Same-rate relinks must still detect a single missing source frame.
    const tolerance = 'sampleRate' in source && source.sampleRate >= 8000 &&
      media.sampleRate && media.sampleRate !== source.sampleRate ? 1 / source.sampleRate + 1e-9 : 1e-6;
    durations.set(asset, Math.min(durations.get(asset) ?? Infinity, source.duration + tolerance));
    const url = mediaUrl('path' in source ? source.path : source.filePath);
    // An asset has one original. A separate recorder cannot silently replace
    // camera sound, even when the cut timings happen to be identical.
    if (assigned.has(asset) && assigned.get(asset) !== url) throw new Error(tr(
      'The picture and sound of one Final Cut asset use different files. Use flat FCPXML 1.10.',
      'Bild und Ton derselben Final-Cut-Quelle verwenden verschiedene Dateien. Flaches FCPXML 1.10 nutzen.'));
    assigned.set(asset, url);
    if (url && /^file:\/\/\/[^/]/.test(url) && !url.startsWith('file:///__CrispAudio_Offline__/')) paths.set(asset, url);
  }

  // Rebuild from the checked resource graph, then run the actual importer
  // on the finished document. No original path or project ID is restored.
  let output: ReturnType<typeof document.hierarchy>, replay: TimelineProject;
  try {
    output = document.hierarchy(0, project.name || 'CrispAudio', paths);
    for (const [asset, duration] of durations) {
      if (duration < (output.requiredDuration.get(asset) ?? Infinity)) {
        throw stale();
      }
    }
    const returned = openFcpxml(output.text).read(0);
    if (returned.media.length !== assets.length ||
        returned.media.some((m, i) => m.url !== paths.get(assets[i]) ||
          returned.fcpxmlHierarchy?.assets[i] !== assets[i])) throw stale();
    const empty: TimelineProject = {
      id: project.id, name: project.name, sampleRate: project.sampleRate, duration: 0, tracks: [], masterEffects: [],
      video: video && {path: video.path, duration: video.duration, session: video.session, sources: video.sources, clips: []},
    };
    replay = applyCuts(returned, empty, sources, bindings);
  } catch { throw stale(); }
  if (edit(project) !== edit(replay)) throw stale();
  const {text, version, angles, missing} = output;
  const warnings = [tr(
    'Review roles and synchronization in Final Cut. Mixing effects, routing, captions and graphics are omitted.',
    'Rollen und Synchronität in Final Cut prüfen. Mischeffekte, Signalwege, Untertitel und Grafiken entfallen.')];
  if (missing.length) warnings.push(tr(
    'Relink offline assets, including unused angles, in Final Cut.',
    'Offline-Quellen einschließlich ungenutzter Winkel in Final Cut neu verknüpfen.'));
  if (cuts.sampleRate && cuts.sampleRate !== project.sampleRate) warnings.push(tr(
    'Original Final Cut sequence sample rate retained at ', 'Ursprüngliche Final-Cut-Abtastrate beibehalten mit ') +
    cuts.sampleRate + ' Hz.');
  return {
    text, warnings, tracks: cuts.tracks.length, markers: cuts.markers.length,
    clips: cuts.tracks.reduce((n, track) => n + track.clips.length, 0),
    hierarchy: {version, angles, offlineAssets: missing, containers: cuts.containers!},
  };
}
