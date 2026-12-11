/** All intervals are half-open in seconds, independent of the sequence timecode. */
export type CutKind = 'Audio' | 'Video';
export interface CutMedia {
  key: string;
  kind: CutKind;
  name: string;
  url?: string;
}
export interface CutItem {
  name: string;
  mediaKey: string;
  startTime: number;
  sourceOffset: number;
  duration: number;
  linkGroup?: string;
}
export interface CutTrack {
  kind: CutKind;
  name: string;
  enabled: boolean;
  clips: CutItem[];
}
export interface CutTimeline {
  name: string;
  /** OTIO order, bottom picture track first. */
  tracks: CutTrack[];
  media: CutMedia[];
  markers: {name: string; start: number; duration: number}[];
  duration: number;
  globalStart: number;
  frameRate?: number;
  warnings: string[];
}
