import type {AudioSegment, AudioSource, TimelineProject} from '../../types/audio';
import {readTimelineFrames} from '../../lib/timelineSource';

interface Voice {
  clip: AudioSegment;
  source: AudioSource;
  start: number;
  next: number;
  end: number;
  input?: AudioNode;
}
interface Block {voice: Voice; frame: number; buffer: AudioBuffer}

// In addition to each file's LRU. Includes all primed, scheduled and
// in-flight output buffers across the graph, irrespective of source rate.
const queueBytes = 32 * 1024 * 1024;
const queueNodes = 1024;
const ahead = 3;

/** One queue for the transport. Clip inputs remain connected to their racks
 * between blocks, including while a track is muted. Refill on the audio clock
 * so scrolling, hidden tabs and display frame rates do not drive playback. */
export class TimelineStream {
  private readonly controller = new AbortController();
  private readonly ctx: BaseAudioContext;
  private readonly output: AudioNode;
  private readonly fail: (error: unknown) => void;
  private readonly voices = new Map<AudioSegment, Voice>();
  private readonly active = new Set<AudioBufferSourceNode>();
  private pending: Block[] = [];
  private bytes = 0;
  private origin = 0;
  private wake?: AudioBufferSourceNode;

  constructor(ctx: BaseAudioContext, output: AudioNode, project: TimelineProject,
    sources: Map<string, AudioSource>, from: number, to: number, fail: (error: unknown) => void) {
    this.ctx = ctx;
    this.output = output;
    this.fail = fail;
    const rate = ctx.sampleRate;
    const first = Math.round(from * rate), last = Math.round(to * rate);
    for (const track of project.tracks) for (const clip of track.segments) {
      if (clip.startTime >= to || clip.startTime + clip.duration <= from) continue;
      const source = sources.get(clip.sourceId);
      if (!source) throw new Error('pcmRegion.timelineRead');
      if (!source.regions) continue;
      const start = Math.round(clip.startTime * rate) - first;
      const end = Math.min(last, Math.round((clip.startTime + clip.duration) * rate)) - first;
      const next = Math.max(0, start);
      if (end > next) this.voices.set(clip, {clip, source, start, end, next});
    }
  }

  connect(clip: AudioSegment, input: AudioNode) {
    const voice = this.voices.get(clip);
    if (voice) voice.input = input;
  }

  // Do initial I/O before choosing a common future origin for resident
  // and streamed audio. There is never a separate clock per file or track.
  prime() {
    return this.fill(ahead * this.ctx.sampleRate);
  }

  private async fill(until: number) {
    const {signal} = this.controller;
    const rate = this.ctx.sampleRate;
    for (const voice of this.voices.values()) {
      while (voice.next < Math.min(voice.end, until)) {
        signal.throwIfAborted();
        const frame = voice.next;
        const count = Math.min(voice.end - frame, rate - frame % rate, until - frame);
        this.bytes += count * voice.source.channels * 4;
        if (this.bytes > queueBytes || this.pending.length + this.active.size >= queueNodes) {
          throw new Error('pcmRegion.timelineBudget');
        }
        // Serialize reads so the number of simultaneous decode scratch
        // buffers is independent of the number of tracks.
        const buffer = await readTimelineFrames(voice.source, voice.clip.sourceOffset,
          frame - voice.start, count, rate, signal);
        signal.throwIfAborted();
        this.pending.push({voice, frame, buffer});
        voice.next += count;
      }
    }
  }

  start(origin: number) {
    this.origin = origin;
    this.schedule();
  }

  private schedule() {
    const {ctx, controller} = this;
    controller.signal.throwIfAborted();
    const rate = ctx.sampleRate;
    for (const {voice, frame, buffer} of this.pending) {
      const at = (this.origin + frame) / rate;
      if (!voice.input) throw new Error('pcmRegion.timelineRead');
      if (ctx.currentTime > at) throw new Error('pcmRegion.missed');
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(voice.input);
      this.active.add(node);
      const bytes = buffer.length * buffer.numberOfChannels * 4;
      node.onended = () => {
        node.onended = null;
        node.disconnect();
        if (this.active.delete(node)) this.bytes -= bytes;
      };
      node.start(at);
    }
    this.pending = [];

    let next = Infinity;
    for (const [clip, voice] of this.voices) {
      if (voice.next === voice.end) this.voices.delete(clip);
      else next = Math.min(next, voice.next);
    }
    if (!Number.isFinite(next)) return;
    // Skip silence without decoding the next clip early. Use a one-frame
    // silent pulse as a wakeup, replacing it with a deadline while I/O runs.
    const boundary = Math.floor(next / rate) * rate;
    this.arm(boundary - (ahead - 1) * rate, () => {
      this.arm(next, () => this.fail(new Error('pcmRegion.missed')));
      void this.fill(boundary + rate).then(() => {
        if (controller.signal.aborted) return;
        this.disarm();
        this.schedule();
      }).catch(error => { if (!controller.signal.aborted) this.fail(error); });
    });
  }

  private arm(frame: number, run: () => void) {
    const node = this.ctx.createBufferSource();
    this.wake = node;
    node.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    node.connect(this.output);
    node.onended = () => {
      node.disconnect();
      if (this.wake !== node) return;
      this.wake = undefined;
      try { run(); } catch (error) { this.fail(error); }
    };
    node.start((this.origin + frame) / this.ctx.sampleRate);
  }

  private disarm() {
    const node = this.wake;
    if (!node) return;
    this.wake = undefined;
    node.onended = null;
    try { node.stop(); } catch { /* start may have failed */ }
    node.disconnect();
  }

  stop() {
    this.controller.abort();
    this.disarm();
    for (const node of this.active) {
      node.onended = null;
      try { node.stop(); } catch { /* A failed start may not have scheduled a voice. */ }
      node.disconnect();
    }
    this.active.clear();
    this.pending = [];
    this.voices.clear();
    this.bytes = 0;
  }
}
