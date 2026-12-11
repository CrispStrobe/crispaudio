import type { DissolveAlignment } from '../../types/audio';

/** All intervals are half-open in seconds, independent of the sequence timecode. */
export type CutKind = 'Audio' | 'Video';
export interface CutMedia {
  key: string;
  kind: CutKind;
  name: string;
  url?: string;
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
export interface CutItem {
  name: string;
  mediaKey: string;
  startTime: number;
  sourceOffset: number;
  duration: number;
  linkGroup?: string;
  /** Incoming picture dissolve or linear audio crossfade. Both ranges include the handles. */
  dissolve?: {duration: number; alignment: DissolveAlignment};
}
export interface CutTrack {
  kind: CutKind;
  name: string;
  enabled: boolean;
  clips: CutItem[];
}
export interface CutTimeline {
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
