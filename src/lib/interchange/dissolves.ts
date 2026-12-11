import type { AudioSegment, DissolveAlignment, VideoClip } from '../../types/audio';
import type { CutItem } from './model';

const epsilon = 1e-9;
export function isAlignment(value: unknown): value is DissolveAlignment {
  return value === 'start' || value === 'center' || value === 'end';
}

/** Premiere and the OTIO FCP adapter assign the extra odd frame to the tail. */
export function cutFrameOffset(frames: number, alignment: DissolveAlignment) {
  return alignment === 'start' ? 0 : alignment === 'end' ? frames : Math.floor(frames / 2);
}

/** Require actual handles, one neighbor on either side and an unambiguous
 * clip body between consecutive transitions. Source bounds are checked
 * separately against both the file declaration and the user's relink. */
export function fitsDissolve(left: CutItem | undefined, right: CutItem) {
  const fade = right.dissolve;
  return !!left && !!fade && isAlignment(fade.alignment) && fade.duration > epsilon &&
    Math.abs(left.startTime + left.duration - right.startTime - fade.duration) <= epsilon &&
    fade.duration + (left.dissolve?.duration ?? 0) < left.duration - epsilon &&
    fade.duration < right.duration - epsilon;
}

type NativeClip = AudioSegment | VideoClip;

/** Recompute the overlap after each edit. An imported alignment hint on its
 * own cannot resurrect a deleted transition or change a different curve. */
export function nativeDissolve(left: NativeClip, right: NativeClip): CutItem['dissolve'] {
  const duration = left.startTime + left.duration - right.startTime;
  if (duration <= epsilon || duration >= Math.min(left.duration, right.duration) - epsilon ||
      left.retime || right.retime) return;
  const matches = (length: number) => Math.abs(length - duration) <= epsilon;
  // An independent fade reaching into the overlap changes the reference
  // envelope even when the two facing ramps have matching lengths.
  if ('trackId' in left && 'trackId' in right) {
    if (left.fadeOutCurve !== 'linear' || right.fadeInCurve !== 'linear' ||
        left.fadeInDuration + duration > left.duration + epsilon ||
        right.fadeOutDuration + duration > right.duration + epsilon ||
        !matches(left.fadeOutDuration) || !matches(right.fadeInDuration)) return;
  } else if ('transition' in left && 'transition' in right) {
    if (right.transition !== 'fade' || !matches(right.transitionDuration) ||
        left.fadeOut || right.fadeIn || left.fadeIn + duration > left.duration + epsilon ||
        right.fadeOut + duration > right.duration + epsilon) return;
  } else return;
  return {duration, alignment: right.dissolveAlignment ?? 'center'};
}
