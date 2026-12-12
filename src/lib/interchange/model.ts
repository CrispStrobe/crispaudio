import type { DissolveAlignment, FadeCurve, GainPoint } from '../../types/audio';
import type { PcmLink } from '../pcmLinks';

/** All intervals are half-open in seconds, independent of the sequence timecode. */
export type CutKind = 'Audio' | 'Video';
export type OtioReverseAnchor = 'first-displayed-frame' | 'range-start';
export interface CutMedia {
  key: string;
  kind: CutKind;
  name: string;
  url?: string;
  /** AAF export review only. This identity grants no access to a file. */
  pcmLink?: PcmLink;
  /** File clock in picture frames per second, independent of the PCM sample rate. */
  sourceRate?: number;
  sourceStart?: number;
  sourceDropFrame?: boolean;
  reel?: string;
  duration?: number;
  sampleRate?: number;
  channels?: number;
  width?: number;
  height?: number;
}
/** Linear amplitude, independent edge durations in seconds. A dissolve owns
 * the facing edges instead. Do not apply that gain ramp a second time. */
export interface CutAudio {
  gain: number;
  fadeInDuration: number;
  fadeOutDuration: number;
  fadeInCurve: FadeCurve;
  fadeOutCurve: FadeCurve;
}
/** Fader and pre-fader gain envelope. Times are absolute on the project timeline. */
export interface CutMix {
  volume: number;
  automation: GainPoint[];
}
/** Source hierarchy for review and report only. Each repeated placement gets
 * its own ID. Clocks describe the part visible through all enclosing edits. */
export interface CutContainer {
  id: number;
  parent?: number;
  kind: 'ref-clip' | 'sync-clip' | 'mc-clip';
  name: string;
  ref?: string;
  startTime: number;
  duration: number;
  sourceStart: number;
  videoAngle?: string;
  audioAngle?: string;
}
export interface CutItem {
  /** XML adapter only. Combined clip level in linear amplitude on the
   * project clock. Readers move these keys to editable lanes before Apply. */
  xmlGain?: GainPoint[];
  /** Timeline duration is unchanged. Nonzero rates mean LinearTimeWarp.
   * Negative rates are picture-only reverse. sourceOffset always names the low end of
   * the ascending source interval. Zero holds one camera frame. */
  speed?: number;
  containerId?: number;
  audio?: CutAudio;
  name: string;
  mediaKey: string;
  startTime: number;
  sourceOffset: number;
  duration: number;
  linkGroup?: string;
  /** Incoming picture dissolve or linear audio crossfade. Both ranges include the handles. */
  dissolve?: {duration: number; alignment: DissolveAlignment};
}
export function sourceSpan(duration: number, speed: number | undefined, rate: number) {
  return speed === 0 ? 1 / rate : duration * Math.abs(speed ?? 1);
}
export interface CutTrack {
  mix?: CutMix;
  kind: CutKind;
  name: string;
  enabled: boolean;
  clips: CutItem[];
}
export interface CutCaption {
  start: number;
  end: number;
  text: string;
}
export interface CutTimeline {
  /** OTIO import review only. How this document anchored reverse source ranges. */
  pictureReverseAnchor?: OtioReverseAnchor;
  /** Flat FCPXML only. One visible, plain text lane on the picture clock. */
  captions?: CutCaption[];
  captionRole?: string;
  /** Review only. Select exactly one or explicitly omit all before Apply/write.
   * An empty role groups cues with no role attribute. */
  captionTracks?: {role: string; cues: CutCaption[]}[];
  /** Restricted return graph. Asset IDs parallel media, including both parts of one A/V source. */
  fcpxmlHierarchy?: {template: string; assets: string[]};
  containers?: CutContainer[];
  name: string;
  /** Background picture track first. */
  tracks: CutTrack[];
  media: CutMedia[];
  markers: {name: string; start: number; duration: number}[];
  duration: number;
  globalStart: number;
  frameRate?: number;
  dropFrame?: boolean;
  sampleRate?: number;
  width?: number;
  height?: number;
  warnings: string[];
}
