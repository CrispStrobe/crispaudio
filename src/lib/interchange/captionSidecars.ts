import {writeSubtitles} from '../subtitles';
import {validCaptions} from './fcpxmlCaptions';
import type {CutTimeline} from './model';

/** Export only the cues in the reviewed flat FCPXML. Both files start on
 * the record clock at zero, independent of source and sequence timecode. */
export function captionSidecar(cuts: CutTimeline, format: 'srt' | 'vtt'): string {
  if (!cuts.captions?.length || !cuts.frameRate || cuts.duration > 7 * 86400 ||
      (format !== 'srt' && format !== 'vtt') || !validCaptions(cuts)) throw new Error('otio.captionSidecarInvalid');
  return writeSubtitles(cuts.captions, format, cuts.frameRate, 8 * 1024 * 1024);
}
