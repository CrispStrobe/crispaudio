import type {SourceClock, TimelineProject} from '../../types/audio';
import {supportsDropFrame} from './xmemlTime';
import {isAlignment} from './dissolves';

const ntscLabels = new Map([[23.976, 24000/1001], [29.97, 30000/1001], [59.94, 60000/1001]]);

const otioPictureRates = new Set([24, 25, 30, 50, 60, ...ntscLabels.values()]);

export function isOtioPictureRate(fps: number) {
  return otioPictureRates.has(fps);
}

export function frameRateLabel(fps: number) {
  for (const [label, exact] of ntscLabels) if (Math.abs(fps - exact) < 1e-9) return label;
  return fps;
}

/** A rounded menu label must not become the timeline's frame step. */
export function withFrameRate(project: TimelineProject, value: number): TimelineProject {
  const frameRate = ntscLabels.get(value) ?? value;
  const next = {...project, frameRate};
  if (!supportsDropFrame(frameRate)) delete next.sequenceDropFrame;
  return next;
}

function validClock(clock?: SourceClock) {
  if (clock === undefined) return true;
  return !!clock && typeof clock.sourceId === 'string' && clock.sourceId.length > 0 &&
    (clock.sourceRate === undefined || (Number.isFinite(clock.sourceRate) && clock.sourceRate >= 1 && clock.sourceRate <= 120)) &&
    (clock.sourceStart === undefined || (Number.isFinite(clock.sourceStart) && Math.abs(clock.sourceStart) <= 7 * 86400)) &&
    (clock.sourceDropFrame === undefined || clock.sourceDropFrame === false ||
      (clock.sourceDropFrame === true && supportsDropFrame(clock.sourceRate))) &&
    [clock.sampleRate, clock.width, clock.height].every(n => n === undefined || (Number.isSafeInteger(n) && n > 0)) &&
    (clock.reel === undefined || (typeof clock.reel === 'string' && clock.reel.length <= 512 && !clock.reel.includes('\0')));
}

export function validExchangeClocks(project: TimelineProject) {
  return (project.sequenceDropFrame === undefined || project.sequenceDropFrame === false ||
      (project.sequenceDropFrame === true && supportsDropFrame(project.frameRate))) &&
    project.tracks.every(track => (track.segments ?? []).every(clip => validClock(clip.sourceClock) &&
      (clip.dissolveAlignment === undefined || isAlignment(clip.dissolveAlignment)))) &&
    (project.video?.clips ?? []).every(clip => validClock(clip.sourceClock) &&
      (clip.dissolveAlignment === undefined || isAlignment(clip.dissolveAlignment)) &&
      (clip.name === undefined || typeof clip.name === 'string'));
}
