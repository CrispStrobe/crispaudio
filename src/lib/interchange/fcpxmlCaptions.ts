import type {CutCaption, CutTimeline} from './model';
import {validCaptionRole} from '../captionRole';
import {xmemlRate} from './xmemlTime';
import {children} from './xmlPreflight';

// Plain text on one picture-clock lane. Test both endpoints independently.
// Subtracting a trim at a long source timecode can introduce a few ulps.
export function captionFrame(time: number, fps: number) {
  const aligned = Math.round(time * fps) / fps;
  return Math.abs(aligned - time) <= 1e-9 ? aligned : NaN;
}

// A missing selection must not silently import or discard the first language.
// Strip all other texts before passing the resolved edit to the project.
export function selectCaptions(cuts: CutTimeline, choice: boolean | number): CutTimeline {
  if (choice === false) {
    return {...cuts, captionTracks: undefined, captions: undefined, captionRole: undefined};
  }
  if (choice === true && !cuts.captionTracks) return cuts;
  const track = typeof choice === 'number' && Number.isInteger(choice) && choice >= 0
    ? cuts.captionTracks?.[choice] : undefined;
  if (!track || !track.cues.length) throw new Error('otio.chooseCaptionRole');
  return {...cuts, captionTracks: undefined, captions: track.cues, captionRole: track.role || undefined};
}

export function validCaptions(cuts: CutTimeline) {
  if (cuts.captionTracks || (cuts.captionRole !== undefined && !validCaptionRole(cuts.captionRole))) return false;
  const cues = cuts.captions;
  if (!cues?.length) return true;
  let fps: number;
  try { fps = xmemlRate(cuts.frameRate ?? NaN).fps; }
  catch { return false; }
  if (!Number.isFinite(cuts.duration) ||
      !cuts.tracks.some(t => t.kind === 'Video' && t.clips.length) || cues.length > 10000) return false;
  let previous = 0;
  for (const cue of cues) {
    const start = captionFrame(cue.start, fps), end = captionFrame(cue.end, fps);
    if (!(start >= previous && end > start && end <= cuts.duration + 1e-9) ||
        typeof cue.text !== 'string' || cue.text.length > 4000 || !cue.text.trim()) return false;
    previous = end;
  }
  return true;
}

// Do not concatenate separate position blocks, style definitions, notes or
// animation parameters into the spoken text. Preserve authored whitespace.
export function captionText(el: Element): CutCaption['text'] | undefined {
  const blocks = children(el, 'text');
  if (blocks.length !== 1 || children(el).some(c => !['text', 'text-style-def', 'note'].includes(c.tagName)))
    return;
  const block = blocks[0];
  if (block.getAttribute('display-style') === 'roll-up' || block.hasAttribute('roll-up-height') ||
      children(block).some(c => c.tagName !== 'text-style' || c.firstElementChild)) return;
  const text = block.textContent;
  if (text && text.length <= 4000 && text.trim()) return text;
}
