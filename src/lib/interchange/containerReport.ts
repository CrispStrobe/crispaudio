import type {CutContainer, CutMedia, CutTrack} from './model';

/** The source tree is useful during review even though the applied edit
 * contains ordinary tracks. Retain IDs for repeated instances, and list
 * only the leaf cuts that will actually be added (including audio-only). */
export function containerReport(containers: CutContainer[] | undefined, tracks: CutTrack[], media: CutMedia[]) {
  if (!containers?.length) return;
  const clips = tracks.flatMap(track => track.clips.filter(c => c.containerId !== undefined)
    .map(({containerId, name, mediaKey, startTime, duration, sourceOffset}) => ({
      containerId, name, mediaKey, startTime, duration, sourceOffset,
      kind: track.kind, track: track.name, enabled: track.enabled,
    })));
  return {containers, clips, media: media.map(({key, kind, name, sourceStart, sampleRate, channels}) =>
    ({key, kind, name, sourceStart, sampleRate, channels}))};
}
