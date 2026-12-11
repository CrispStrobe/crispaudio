import {frozenTrackChangeAllowed} from '../lib/trackFreeze';
import {retainedClipAutomation} from '../lib/nativeAutomationEdits';
import {replaceNativeEffects} from '../lib/nativeEffects';
import {pictureTrackId} from '../lib/pictureComposition';
import {routingOrder,removeRoutingTrack} from '../lib/audioRouting';
import {copyEffectEnvelope,pasteEffectEnvelope,type EffectEnvelope,effectClipboardKey,type EffectClipboardKey,type EffectParameter} from '../lib/effectEnvelope';
import {hasEffectAutomation} from '../lib/effectAutomation';
import {copyGainEnvelope,pasteGainEnvelope,copyPanEnvelope,pastePanEnvelope,type GainEnvelope} from '../lib/gainEnvelope';
import i18n from 'i18next';
import { moveClips, trimClips, linkedIds, splitClips, removeClips,projectSelection } from '../lib/projectEdits';
// ---------------------------------------------------------------------------
// CrispAudio — projectStore
// Zustand store with temporal (undo/redo) middleware for timeline state.
// ---------------------------------------------------------------------------

import { timelineDuration } from '../lib/timelineView';
import { videoTimelineDuration, videoClips,clipSource } from '../lib/videoEditing';
import { create } from 'zustand';
import { temporal } from 'zundo';
import { createHistoryGesture } from './historyGesture';
import type {
  TimelineProject,
  TimelineTrack,
  AudioSegment,
  AudioSource,
  TimelineSelection,
  ClipboardState,
  EffectConfig,
  FadeCurve,
} from '../types/audio';

// ── Helpers ──────────────────────────────────────────────────────────────────

function uuid(): string {
  return crypto.randomUUID();
}

function defaultProject(): TimelineProject {
  return {
    id: uuid(),
    name: 'Untitled Project',
    sampleRate: 44100,
    tracks: [],
    masterEffects: [],
    duration: 0,
  };
}

function computeProjectDuration(tracks: TimelineTrack[]): number {
  let max = 0;
  for (const track of tracks) {
    for (const seg of track.segments) {
      const end = seg.startTime + seg.duration;
      if (end > max) max = end;
    }
  }
  return max;
}

// ── State shape ───────────────────────────────────────────────────────────────

interface ProjectState {
  project: TimelineProject;
  sources: Map<string, AudioSource>;
  selection: TimelineSelection | null;
  clipboard: ClipboardState;
  effectClipboards: Record<EffectClipboardKey,EffectEnvelope|null>;
  copyEffectAutomation: (trackId:string,index:number,parameter:EffectParameter) => boolean;
  pasteEffectAutomation: (trackId:string,index:number,parameter:EffectParameter,time:number,duration:number) => boolean;
  panClipboard: GainEnvelope | null;
  copyPanAutomation: (trackId:string) => boolean;
  pastePanAutomation: (trackId:string,time:number,duration:number) => boolean;
  gainClipboard: GainEnvelope | null;
  copyGainAutomation: (trackId:string) => boolean;
  pasteGainAutomation: (trackId:string,time:number,duration:number) => boolean;
  playheadPosition: number;
  isPlaying: boolean;
  trackHeight: number;
  zoomLevel: number; // pixels per second
  scrollOffset: number; // horizontal scroll in seconds
  snapEnabled: boolean;
  loopEnabled: boolean;
  selectionMode: 'clips' | 'range';
  rangePlayback: boolean;
  setSelectionMode: (mode: 'clips' | 'range') => void;
  setEditRange: (start: number, end: number) => void;
  clearEditRange: () => void;
  playEditRange: () => void;

  // Track actions
  addTrack: (name?: string) => void;
  removeTrack: (trackId: string) => void;
  reorderTrack: (trackId: string, newIndex: number) => void;
  updateTrack: (trackId: string, patch: Partial<Pick<TimelineTrack, 'waveformMode' | 'recordArmed' | 'recordingInput' | 'takes' | 'compVersions' | 'compRegions' | 'compBaseSegments' | 'ducking' | 'output' | 'sends' | 'rippleEnabled' | 'locked' | 'name' | 'muted' | 'solo' | 'volume' | 'pan' | 'fadeInDuration' | 'fadeOutDuration' | 'fadeInCurve' | 'fadeOutCurve' | 'automation' | 'panAutomation' | 'effects'>>) => void;

  // Segment actions
  addSegment: (trackId: string, segment: AudioSegment) => void;
  removeSegment: (segmentId: string) => void;
  moveSegment: (segmentId: string, newStartTime: number, newTrackId?: string) => void;
  trimSegment: (segmentId: string, side: 'left' | 'right', newDuration: number, newOffset?: number) => void;
  splitSegment: (segmentId: string, splitTime: number) => void;
  setSegmentFade: (segmentId: string, side: 'in' | 'out', duration: number, curve?: FadeCurve) => void;
  setNativeEffects: (scope:string,effects:import('../types/audio').NativeEffect[]) => void;
  setSegmentEffects: (segmentId: string, effects: EffectConfig[]) => void;
  setSegmentGain: (segmentId: string, gain: number) => void;
  setSegmentName: (segmentId: string, name: string) => void;
  setSegmentColor: (segmentId: string, color: string) => void;

  // Source management
  addSource: (source: AudioSource) => void;
  removeSource: (sourceId: string) => void;
  /**
   * Register an audio source and place a segment for it on the timeline in one
   * atomic update. Creates a track if none exists / no valid target is given.
   */
  importAudioSource: (source: AudioSource, startTime?: number, trackId?: string | {newTrack: string}) => void;

  /** Replace a segment's audio source with a new one (non-destructive). */
  replaceSegmentSource: (segmentId: string, newSource: AudioSource) => void;

  // Selection
  setSelection: (selection: TimelineSelection | null) => void;
  selectSegment: (segmentId: string, addToSelection?: boolean) => void;

  // Clipboard
  cut: () => void;
  copy: () => void;
  paste: (atTime?: number) => void;
  deleteSelected: () => void;

  // Transport
  setPlayheadPosition: (time: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setLoopEnabled: (enabled: boolean) => void;

  // View
  setTrackHeight: (height: number) => void;
  setVideoRange: (start: number, end: number) => void;
  setZoomLevel: (level: number) => void;
  setScrollOffset: (offset: number) => void;
  setSnapEnabled: (enabled: boolean) => void;

  // Persistence
  /** Replace the entire project + sources (e.g. after loading a project file). */
  loadProjectState: (project: TimelineProject, sources: Map<string, AudioSource>) => void;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function findSegmentById(
  tracks: TimelineTrack[],
  segmentId: string,
): { track: TimelineTrack; segment: AudioSegment } | null {
  for (const track of tracks) {
    const segment = track.segments.find((s) => s.id === segmentId);
    if (segment) return { track, segment };
  }
  return null;
}

function patchSegment(
  tracks: TimelineTrack[],
  segmentId: string,
  patch: Partial<AudioSegment>,
): TimelineTrack[] {
  return tracks.map((track) => ({
    ...track,
    segments: track.segments.map((seg) =>
      seg.id === segmentId ? { ...seg, ...patch } : seg,
    ),
  }));
}

// ── Store ─────────────────────────────────────────────────────────────────────

export const projectHistoryGesture = createHistoryGesture();

export const useProjectStore = create<ProjectState>()(
  temporal(
    (rawSet, get, api) => {
      // Protect every commit, including inspector/direct-set and linked AV edits.
      // Temporal undo/redo intentionally restores complete historical snapshots.
      const protect = (target: typeof rawSet): typeof rawSet => ((partial, replace) => {
        const before = get();
        const next = typeof partial === 'function' ? partial(before) : partial;
        if (before && (!next.project || next.project.id === before.project.id)) {
          const blocked = before.project.tracks.find(track => {
            if (!track.locked&&!track.freeze) return false;
            const after = next.project?.tracks.find(t => t.id === track.id) ?? (!next.project ? track : undefined);
            if (!after) return true;
            if(track.freeze){if(next.project&&next.project.sampleRate!==before.project.sampleRate||!frozenTrackChangeAllowed(track,after))return true;return !!next.sources&&[...track.segments,...track.freeze.original.segments].some(clip=>before.sources.get(clip.sourceId)!==next.sources?.get(clip.sourceId));}
            if (JSON.stringify(track.automation) !== JSON.stringify(after.automation) || JSON.stringify(track.panAutomation) !== JSON.stringify(after.panAutomation)) return true;
            if ([...(track.effects??[]),...(after.effects??[])].some(hasEffectAutomation)&&JSON.stringify(track.effects)!==JSON.stringify(after.effects))return true;
            if (['nativeEffects','output','sends','ducking','takes','compVersions','compRegions','compBaseSegments'].some(key=>JSON.stringify(track[key as keyof TimelineTrack])!==JSON.stringify(after[key as keyof TimelineTrack])))return true;
            if (JSON.stringify(track.segments) !== JSON.stringify(after.segments)) return true;
            return !!next.sources && track.segments.some(clip => before.sources.get(clip.sourceId) !== next.sources?.get(clip.sourceId));
          });
          const picture = before.project.video;
          const changedPicture = picture?.locked && next.project && (
            !next.project.video || picture.path !== next.project.video.path ||
            JSON.stringify(picture.clips) !== JSON.stringify(next.project.video.clips) ||
            JSON.stringify(picture.sources) !== JSON.stringify(next.project.video.sources)||JSON.stringify(picture.graphics)!==JSON.stringify(next.project.video.graphics)||JSON.stringify(picture.captions)!==JSON.stringify(next.project.video.captions));
          const changedLayer=picture?.tracks?.find(track=>track.locked&&next.project&&(
            !next.project.video?.tracks?.some(t=>t.id===track.id)||
            JSON.stringify(videoClips(picture).filter(c=>pictureTrackId(c)===track.id))!==JSON.stringify(videoClips(next.project.video).filter(c=>pictureTrackId(c)===track.id))||
            videoClips(picture).filter(c=>pictureTrackId(c)===track.id).some(c=>JSON.stringify(clipSource(picture,c))!==JSON.stringify(clipSource(next.project?.video,c)))));
          const changedGraphic=picture?.graphics?.some(track=>track.locked&&next.project&&JSON.stringify(track.clips)!==JSON.stringify(next.project.video?.graphics?.find(t=>t.id===track.id)?.clips));
          const changedCaptions=picture?.captions?.locked&&next.project&&(JSON.stringify(picture.captions.cues)!==JSON.stringify(next.project.video?.captions?.cues)||JSON.stringify(picture.captions.style)!==JSON.stringify(next.project.video?.captions?.style));
          if (blocked || changedPicture||changedLayer||changedGraphic||changedCaptions) {
            if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('crispaudio-edit-error', {detail:i18n.t('ranges.lockedNotice',{name:blocked?.name ?? i18n.t('video.track')})}));
            return;
          }
        }
        if (replace) target(next as ProjectState, true); else target(next, false);
      }) as typeof rawSet;
      const set = protect(rawSet);
      api.setState = protect(api.setState);
      return ({
      project: defaultProject(),
      sources: new Map(),
      selection: null,
      clipboard: { operation: null, segments: [], sourceIds: [] },
      effectClipboards: {mix:null,feedback:null,time:null,ringmodMix:null,bitcrushMix:null,distortionMix:null,chorusMix:null,reverbMix:null,chorusDepth:null,chorusRate:null,ringmodFreq:null},
      copyEffectAutomation: (trackId,index,parameter) => {
        const state=get(),range=state.project.editRange;
        try {const envelope=copyEffectEnvelope(state.project,trackId,index,parameter,range?.start,range?.end);set({effectClipboards:{...state.effectClipboards,[effectClipboardKey(envelope.effectType,parameter)]:envelope}});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      pasteEffectAutomation: (trackId,index,parameter,time,duration) => {
        const state=get(),envelope=state.effectClipboards[effectClipboardKey(state.project.tracks.find(t=>t.id===trackId)?.effects?.[index]?.type,parameter)];if(!envelope)return false;
        try {const project=pasteEffectEnvelope(state.project,trackId,index,parameter,envelope,time,duration);if(project!==state.project)set({project});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      gainClipboard: null,
      copyGainAutomation: (trackId) => {
        const state=get(),range=state.project.editRange;
        try {set({gainClipboard:copyGainEnvelope(state.project,trackId,range?.start,range?.end)});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      pasteGainAutomation: (trackId,time,duration) => {
        const state=get();if(!state.gainClipboard)return false;
        try {const project=pasteGainEnvelope(state.project,trackId,state.gainClipboard,time,duration);if(project!==state.project)set({project});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      panClipboard: null,
      copyPanAutomation: (trackId) => {
        const state=get(),range=state.project.editRange;
        try {set({panClipboard:copyPanEnvelope(state.project,trackId,range?.start,range?.end)});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      pastePanAutomation: (trackId,time,duration) => {
        const state=get();if(!state.panClipboard)return false;
        try {const project=pastePanEnvelope(state.project,trackId,state.panClipboard,time,duration);if(project!==state.project)set({project});return true;}
        catch(error){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:i18n.t(String(error instanceof Error?error.message:error))}));return false;}
      },
      playheadPosition: 0,
      isPlaying: false,
      trackHeight: 80,
      zoomLevel: 100, // 100 pixels per second default
      scrollOffset: 0,
      snapEnabled: true,
      loopEnabled: false,
      selectionMode: 'clips',
      rangePlayback: false,
      setSelectionMode: mode => set({selectionMode:mode}),
      setEditRange: (start,end) => set(state => {
        const duration = timelineDuration(state.project);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > duration) return state;
        return {project:{...state.project,editRange:{start,end}}};
      }),
      clearEditRange: () => set(state => ({project:{...state.project,editRange:undefined},rangePlayback:false})),
      playEditRange: () => {
        const state=get(),range=state.project.editRange;
        if(range && range.end>range.start && range.end<=timelineDuration(state.project))set({playheadPosition:range.start,rangePlayback:true,isPlaying:true});
      },

      // ── Tracks ──────────────────────────────────────────────────────────────

      addTrack: (name) => {
        set((state) => {
          const track: TimelineTrack = {
            id: uuid(),
            name: name ?? `Track ${state.project.tracks.length + 1}`,
            segments: [],
            muted: false,
            solo: false,
            volume: 1,
            pan: 0,
          };
          return {
            project: {
              ...state.project,
              tracks: [...state.project.tracks, track],
            },
          };
        });
      },

      removeTrack: (trackId) => {
        set((state) => {
          const tracks = removeRoutingTrack(state.project.tracks,trackId);
          return {
            project: {
              ...state.project,
              tracks,
              trackFolders:state.project.trackFolders?.map(f=>({...f,trackIds:f.trackIds.filter(id=>id!==trackId)})).filter(f=>f.trackIds.length),
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      reorderTrack: (trackId, newIndex) => {
        set((state) => {
          const tracks = [...state.project.tracks];
          const oldIndex = tracks.findIndex((t) => t.id === trackId);
          if (oldIndex === -1) return state;
          const clampedIndex = Math.max(0, Math.min(tracks.length - 1, newIndex));
          if (oldIndex === clampedIndex) return state;
          const [moved] = tracks.splice(oldIndex, 1);
          tracks.splice(clampedIndex, 0, moved);
          return {
            project: { ...state.project, tracks },
          };
        });
      },

      updateTrack: (trackId, patch) => {
        set((state) => {
          const track = state.project.tracks.find((t) => t.id === trackId);
          if (!track || (Object.keys(patch) as Array<keyof typeof patch>).every(
            (key) => Object.is(track[key], patch[key]),
          )) return state;
          const tracks=state.project.tracks.map(t=>t.id===trackId?{...t,...patch}:t);
          routingOrder(tracks);
          return {project:{...state.project,tracks}};
        });
      },

      // ── Segments ─────────────────────────────────────────────────────────────

      addSegment: (trackId, segment) => {
        set((state) => {
          if(state.project.tracks.find(t=>t.id===trackId)?.kind==='bus')throw new Error('routing.busClips');
          const tracks = state.project.tracks.map((track) =>
            track.id === trackId
              ? { ...track, segments: [...track.segments, segment] }
              : track,
          );
          return {
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      removeSegment: (segmentId) => {
        set((state) => {
          const clip=findSegmentById(state.project.tracks,segmentId)?.segment;
          if(clip?.editGroup&&state.project.groupEditingEnabled!==false)return {project:removeClips(state.project,[segmentId]),selection:null};
          const tracks = state.project.tracks.map((track) => ({
            ...track,
            segments: track.segments.filter((s) => s.id !== segmentId),
          }));
          return {
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      moveSegment: (segmentId, newStartTime, newTrackId) => {
        set((state) => {
          const found = findSegmentById(state.project.tracks, segmentId);
          if (!found) return state;
          if(newTrackId&&state.project.tracks.find(t=>t.id===newTrackId)?.kind==='bus')throw new Error('routing.busClips');

          if (found.segment.linkGroup||(found.segment.editGroup&&state.project.groupEditingEnabled!==false)) {
            const project=moveClips(state.project,[segmentId],Math.max(0,newStartTime)-found.segment.startTime,true);
            if(newTrackId && newTrackId!==found.track.id){
              const moved=project.tracks.flatMap(t=>t.segments).find(c=>c.id===segmentId)!;
              project.tracks=project.tracks.map(t=>({...t,segments:t.segments.filter(c=>c.id!==segmentId).concat(t.id===newTrackId?[{...moved,trackId:newTrackId}]:[])}));
            }
            return {project};
          }
          const targetTrackId = newTrackId ?? found.track.id;
          const clampedStart = Math.max(0, newStartTime);
          if (targetTrackId === found.track.id && clampedStart === found.segment.startTime) return state;

          let tracks = state.project.tracks.map((track) => ({
            ...track,
            segments: track.segments.filter((s) => s.id !== segmentId),
          }));

          const updatedSegment: AudioSegment = retainedClipAutomation(found.segment,{
            ...found.segment,
            startTime: clampedStart,
            trackId: targetTrackId,
          });

          tracks = tracks.map((track) =>
            track.id === targetTrackId
              ? { ...track, segments: [...track.segments, updatedSegment] }
              : track,
          );

          return {
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      trimSegment: (segmentId, side, newDuration, newOffset) => {
        set((state) => {
          const found = findSegmentById(state.project.tracks, segmentId);
          if (!found) return state;

          if(found.segment.linkGroup||(found.segment.editGroup&&state.project.groupEditingEnabled!==false))return {project:trimClips(state.project,[segmentId],side,side==='left'?found.segment.duration-newDuration:newDuration-found.segment.duration,state.sources,true)};
          const { segment } = found;
          let patch: Partial<AudioSegment>;

          if (side === 'left') {
            // Trim from left: startTime shifts forward, sourceOffset increases
            const delta = segment.duration - newDuration;
            patch = {
              startTime: Math.max(0, segment.startTime + delta),
              duration: Math.max(0.01, newDuration),
              sourceOffset: newOffset ?? Math.max(0, segment.sourceOffset + delta),
            };
          } else {
            // Trim from right: just shorten duration
            patch = {
              duration: Math.max(0.01, newDuration),
              sourceOffset: newOffset ?? segment.sourceOffset,
            };
          }

          if ((Object.keys(patch) as Array<keyof AudioSegment>).every(
            (key) => Object.is(segment[key], patch[key]),
          )) return state;
          const tracks = patchSegment(state.project.tracks, segmentId, patch);
          return {
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      splitSegment: (segmentId, splitTime) => {
        set((state) => {
          const found = findSegmentById(state.project.tracks, segmentId);
          if (!found) return state;

          if(found.segment.linkGroup||(found.segment.editGroup&&state.project.groupEditingEnabled!==false))return {project:splitClips(state.project,[segmentId],splitTime)};
          const { track, segment } = found;
          const localSplit = splitTime - segment.startTime;
          if (localSplit <= 0 || localSplit >= segment.duration) return state;

          const left: AudioSegment = {
            ...segment,
            id: uuid(),
            duration: localSplit,
            fadeOutDuration: 0,
          };

          const right: AudioSegment = {
            ...segment,
            id: uuid(),
            startTime: segment.startTime + localSplit,
            duration: segment.duration - localSplit,
            sourceOffset: segment.sourceOffset + localSplit,
            fadeInDuration: 0,
          };

          const tracks = state.project.tracks.map((t) =>
            t.id === track.id
              ? {
                  ...t,
                  segments: t.segments
                    .filter((s) => s.id !== segmentId)
                    .concat([left, right]),
                }
              : t,
          );

          return {
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      setSegmentFade: (segmentId, side, duration, curve) => {
        const patch: Partial<AudioSegment> =
          side === 'in'
            ? {
                fadeInDuration: Math.max(0, duration),
                ...(curve ? { fadeInCurve: curve } : {}),
              }
            : {
                fadeOutDuration: Math.max(0, duration),
                ...(curve ? { fadeOutCurve: curve } : {}),
              };
        set((state) => {
          const found = findSegmentById(state.project.tracks, segmentId);
          if (!found || (Object.keys(patch) as Array<keyof AudioSegment>).every(
            (key) => Object.is(found.segment[key], patch[key]),
          )) return state;
          return {
            project: {
              ...state.project,
              tracks: patchSegment(state.project.tracks, segmentId, patch),
            },
          };
        });
      },

      setNativeEffects: (scope,effects) => {set(state=>({project:replaceNativeEffects(state.project,scope,effects)}));},
      setSegmentEffects: (segmentId, effects) => {
        set((state) => ({
          project: {
            ...state.project,
            tracks: patchSegment(state.project.tracks, segmentId, { effects }),
          },
        }));
      },

      setSegmentGain: (segmentId, gain) => {
        set((state) => ({
          project: {
            ...state.project,
            tracks: patchSegment(state.project.tracks, segmentId, {
              gain: Math.max(0, Math.min(4, gain)),
            }),
          },
        }));
      },

      setSegmentName: (segmentId, name) => {
        set((state) => ({
          project: {
            ...state.project,
            tracks: patchSegment(state.project.tracks, segmentId, { name }),
          },
        }));
      },

      setSegmentColor: (segmentId, color) => {
        set((state) => ({
          project: {
            ...state.project,
            tracks: patchSegment(state.project.tracks, segmentId, { color }),
          },
        }));
      },

      // ── Sources ───────────────────────────────────────────────────────────────

      addSource: (source) => {
        set((state) => {
          const sources = new Map(state.sources);
          sources.set(source.id, source);
          return { sources };
        });
      },

      removeSource: (sourceId) => {
        set((state) => {
          const sources = new Map(state.sources);
          sources.delete(sourceId);
          return { sources };
        });
      },

      loadProjectState: (project, sources) => {
        rawSet({
          project: {
            ...project,
            duration: Math.max(project.minimumDuration ?? 0, videoTimelineDuration(project.video), computeProjectDuration(project.tracks)),
          },
          sources,
          selection: null,
          clipboard: { operation: null, segments: [], sourceIds: [] },
          rangePlayback: false,
          selectionMode: 'clips',
          playheadPosition: 0,
          isPlaying: false,
        });
      },

      importAudioSource: (source, startTime = 0, trackId) => {
        set((state) => {
          const sources = new Map(state.sources);
          sources.set(source.id, source);

          let tracks = state.project.tracks;
          const create = typeof trackId === 'object';
          let targetId = create ? undefined : trackId;

          // An explicit new track and its clip share a single undo step.
          if (!targetId || !tracks.some((t) => t.id === targetId&&t.kind!=='bus')) {
            if (!create && tracks.some(t=>t.kind!=='bus')) {
              targetId = tracks.find(t=>t.kind!=='bus')!.id;
            } else {
              const newTrack: TimelineTrack = {
                id: uuid(),
                name: create ? trackId.newTrack : 'Track 1',
                segments: [],
                muted: false,
                solo: false,
                volume: 1,
                pan: 0,
              };
              tracks = [...tracks, newTrack];
              targetId = newTrack.id;
            }
          }

          const segment: AudioSegment = {
            id: uuid(),
            trackId: targetId,
            sourceId: source.id,
            startTime: Math.max(0, startTime),
            duration: source.duration,
            sourceOffset: 0,
            fadeInDuration: 0,
            fadeOutDuration: 0,
            fadeInCurve: 'linear',
            fadeOutCurve: 'linear',
            effects: [],
            gain: 1,
            color: '#3b82f6',
            name: source.name,
          };

          tracks = tracks.map((t) =>
            t.id === targetId
              ? { ...t, segments: [...t.segments, segment] }
              : t,
          );

          return {
            sources,
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      replaceSegmentSource: (segmentId, newSource) => {
        set((state) => {
          const sources = new Map(state.sources);
          sources.set(newSource.id, newSource);

          const tracks = state.project.tracks.map((track) => ({
            ...track,
            segments: track.segments.map((seg) =>
              seg.id === segmentId
                ? { ...seg, sourceId: newSource.id, duration: newSource.duration, sourceOffset: 0 }
                : seg,
            ),
          }));

          return {
            sources,
            project: {
              ...state.project,
              tracks,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(state.project.video), computeProjectDuration(tracks)),
            },
          };
        });
      },

      // ── Selection ─────────────────────────────────────────────────────────────

      setSelection: (selection) => set({ selection }),

      selectSegment: (segmentId, addToSelection = false) => {
        set((state) => {
          const found = findSegmentById(state.project.tracks, segmentId);
          if (!found) return { selection: null };

          const { segment } = found;
          if(segment.editGroup&&state.project.groupEditingEnabled!==false){const group=linkedIds(state.project,[segmentId]),ids=addToSelection&&state.selection?(state.selection.segmentIds.includes(segmentId)?state.selection.segmentIds.filter(id=>!group.includes(id)):[...state.selection.segmentIds,...group]):group;return {selection:projectSelection(state.project,ids)};}

          if (addToSelection && state.selection) {
            const ids = state.selection.segmentIds.includes(segmentId)
              ? state.selection.segmentIds.filter((id) => id !== segmentId)
              : [...state.selection.segmentIds, segmentId];

            // Recompute time range across all selected segments
            let minStart = Infinity;
            let maxEnd = -Infinity;
            for (const id of ids) {
              const f = findSegmentById(state.project.tracks, id);
              if (f) {
                minStart = Math.min(minStart, f.segment.startTime);
                maxEnd = Math.max(maxEnd, f.segment.startTime + f.segment.duration);
              }
            }

            return {
              selection:
                ids.length === 0
                  ? null
                  : {
                      startTime: minStart,
                      endTime: maxEnd,
                      segmentIds: ids,
                    },
            };
          }

          return {
            selection: projectSelection(state.project,[segmentId]),
          };
        });
      },

      // ── Clipboard ─────────────────────────────────────────────────────────────

      cut: () => {
        const { selection, project } = get();
        if (!selection || selection.segmentIds.length === 0) return;

        const segments: AudioSegment[] = [];
        const sourceIds = new Set<string>();

        for (const id of linkedIds(project,selection.segmentIds)) {
          const found = findSegmentById(project.tracks, id);
          if (found) {
            segments.push(found.segment);
            sourceIds.add(found.segment.sourceId);
          }
        }

        const expanded=linkedIds(project,selection.segmentIds);
        set((state) => {
          return {
            clipboard: {
              operation: 'cut',
              videos:videoClips(project.video).filter(c=>expanded.includes(c.id)),
              segments,
              sourceIds: Array.from(sourceIds),
            },
            selection: null,
            project: removeClips(state.project,expanded),
          };
        });
      },

      copy: () => {
        const { selection, project } = get();
        if (!selection || selection.segmentIds.length === 0) return;

        const segments: AudioSegment[] = [];
        const sourceIds = new Set<string>();

        for (const id of linkedIds(project,selection.segmentIds)) {
          const found = findSegmentById(project.tracks, id);
          if (found) {
            segments.push(found.segment);
            sourceIds.add(found.segment.sourceId);
          }
        }

        set({
          clipboard: {
            operation: 'copy',
            videos:videoClips(project.video).filter(c=>linkedIds(project,selection.segmentIds).includes(c.id)),
            segments,
            sourceIds: Array.from(sourceIds),
          },
        });
      },

      paste: (atTime) => {
        const { clipboard, playheadPosition } = get();
        if (!clipboard.segments.length&&!clipboard.videos?.length) return;

        const pasteTime = atTime ?? playheadPosition;
        const minStart = Math.min(...[...clipboard.segments,...(clipboard.videos??[])].map((s) => s.startTime));
        const offset = pasteTime - minStart;

        set((state) => {
          const groups=new Map<string,string>();
          const groupFor=(group?:string)=>{if(!group)return undefined;if(!groups.has(group))groups.set(group,uuid());return groups.get(group);};
          const editGroups=new Map<string,string>();
          const editGroupFor=(group?:{id:string;name:string})=>{if(!group)return undefined;if(!editGroups.has(group.id))editGroups.set(group.id,uuid());return {...group,id:editGroups.get(group.id)!};};
          const videos=(clipboard.videos??[]).map(clip=>({...clip,id:uuid(),editGroup:editGroupFor(clip.editGroup),linkGroup:groupFor(clip.linkGroup),startTime:Math.max(0,clip.startTime+offset)}));
          const video=state.project.video&&videos.length?{...state.project.video,clips:[...videoClips(state.project.video),...videos],inPoint:undefined,outPoint:undefined}:state.project.video;
          // Group pasted segments by their original trackId; place on same track
          const newSegmentsByTrack = new Map<string, AudioSegment[]>();
          for (const seg of clipboard.segments) {
            const newSeg: AudioSegment = retainedClipAutomation(seg,{
              ...seg,
              id: uuid(),
              linkGroup:groupFor(seg.linkGroup),
              editGroup:editGroupFor(seg.editGroup),
              startTime: Math.max(0, seg.startTime + offset),
            });
            const list = newSegmentsByTrack.get(seg.trackId) ?? [];
            list.push(newSeg);
            newSegmentsByTrack.set(seg.trackId, list);
          }

          const tracks = state.project.tracks.map((track) => {
            const extra = newSegmentsByTrack.get(track.id);
            if (!extra) return track;
            return { ...track, segments: [...track.segments, ...extra] };
          });

          // Select the newly pasted segments
          const newIds = Array.from(newSegmentsByTrack.values())
            .flat()
            .map((s) => s.id);
          newIds.push(...videos.map(c=>c.id));
          const pastedSegments = [...Array.from(newSegmentsByTrack.values()).flat(),...videos];
          const minT = Math.min(...pastedSegments.map((s) => s.startTime));
          const maxT = Math.max(
            ...pastedSegments.map((s) => s.startTime + s.duration),
          );

          return {
            project: {
              ...state.project,
              tracks,video,
              duration: Math.max(state.project.minimumDuration ?? 0, videoTimelineDuration(video), computeProjectDuration(tracks)),
            },
            selection: {
              startTime: minT,
              endTime: maxT,
              segmentIds: newIds,
            },
          };
        });
      },

      deleteSelected: () => {
        const state=get();if(!state.selection?.segmentIds.length)return;
        set({project:removeClips(state.project,state.selection.segmentIds),selection:null});
      },

      // ── Transport ─────────────────────────────────────────────────────────────

      setPlayheadPosition: (time) =>
        set({ playheadPosition: Math.max(0, time) }),

      setIsPlaying: (playing) => set({ isPlaying: playing, ...(!playing ? {rangePlayback:false}: {}) }),

      setLoopEnabled: (enabled) => set({ loopEnabled: enabled }),

      // ── View ──────────────────────────────────────────────────────────────────

      setTrackHeight: (height) => set({ trackHeight: Math.max(24, Math.min(640, height)) }),
      setVideoRange: (start, end) => set((state) => {
        const video = state.project.video;
        if (!video || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > timelineDuration(state.project) || end <= start) return state;
        return { project: { ...state.project, video: { ...video, inPoint: start, outPoint: end } } };
      }),

      setZoomLevel: (level) =>
        set({ zoomLevel: Math.max(0.005, Math.min(2000, level)) }),

      setScrollOffset: (offset) =>
        set({ scrollOffset: Math.max(0, offset) }),

      setSnapEnabled: (enabled) => set({ snapEnabled: enabled }),
    });},
    // Temporal options: only track project mutations (not playhead/view state)
    {
      partialize: (state) => ({
        project: state.project,
      }),
      equality: (past, current) => past.project === current.project,
      handleSet: projectHistoryGesture.handleSet,
      limit: 100,
    },
  ),
);

// Convenience export for undo/redo
export const useTimelineHistory = () => useProjectStore.temporal.getState();
