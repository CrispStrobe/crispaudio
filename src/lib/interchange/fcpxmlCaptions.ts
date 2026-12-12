import type {CutCaption, CutTimeline} from './model';
import {children} from './xmlPreflight';

// Plain text on one picture-clock lane. Test both endpoints independently.
// Subtracting a trim at a long source timecode can introduce a few ulps.
export function captionFrame(time: number, fps: number) {
  const aligned = Math.round(time * fps) / fps;
  return Math.abs(aligned - time) <= 1e-9 ? aligned : NaN;
}

export function validCaptions(cuts: CutTimeline) {
  const cues = cuts.captions;
  if (!cues?.length) return true;
  const fps = cuts.frameRate;
  if (!fps || !Number.isFinite(fps) || fps < 1 || fps > 120 || !Number.isFinite(cuts.duration) ||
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
