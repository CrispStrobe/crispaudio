import {flushSync} from 'react-dom';
import {timelineCommands} from '../../lib/timelineCommandCatalog';
import {projectSelection,linkedIds} from '../../lib/projectEdits';
import {trimToPlayhead} from '../../lib/trimEdits';
import {visibleTrackRows} from '../../lib/trackFolders';
import {ClipTrimHandles} from './ClipTrimHandles';
import { gainAt } from '../../lib/mixAutomation';
// ---------------------------------------------------------------------------
// CrispAudio — TimelineCanvas
// Canvas-based waveform renderer and interaction handler.
// This is the core of the timeline editor.
// ---------------------------------------------------------------------------

import React, {
  useRef,
  useEffect,
  useCallback,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { AudioSegment, TimelineTrack, AudioSource } from '../../types/audio';
import { useProjectStore } from '../../stores/projectStore';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore } from '../../stores/uiStore';
import { useTimeline } from '../../hooks/useTimeline';
import { sourceDisplayGain, waveformBounds } from '../../lib/waveformView';
import type {PcmDetail} from '../../lib/pcmDetail';
import { useClipWaveforms } from '../../hooks/useClipWaveforms';
import { haptic } from '../../lib/native';
import { useTimelineCanvasInvalidation } from './useTimelineCanvasInvalidation';
import {TrimSourceFeedback} from './TrimSourceFeedback';
import { PlayheadHandle } from './PlayheadHandle';

// ── Constants ─────────────────────────────────────────────────────────────────

function getTrackColors() {
  const isLight = document.documentElement.classList.contains('light');
  return {
    even: isLight ? '#e2e8f0' : '#1e293b',
    odd: isLight ? '#dce5f0' : '#172032',
  };
}
const WAVEFORM_LINE_WIDTH = 1;
const SELECTION_COLOR = 'rgba(99, 102, 241, 0.18)';
const SNAP_GRID_COLOR = 'rgba(99, 102, 241, 0.08)';

// Touch long-press → context menu (fingers have no right-click).
const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOL = 10; // px of movement that reclassifies it as a drag

// Segment swatch fallback colors (cycled by track index)
const SEGMENT_PALETTE = [
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#10b981', // emerald
  '#f59e0b', // amber
  '#ef4444', // red
  '#06b6d4', // cyan
  '#f97316', // orange
  '#ec4899', // pink
];

function segmentColor(seg: AudioSegment, trackIndex: number): string {
  return seg.color || SEGMENT_PALETTE[trackIndex % SEGMENT_PALETTE.length];
}

// ── Context menu state ────────────────────────────────────────────────────────

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  segmentId: string | null;
  time: number;
}

// ── Component ─────────────────────────────────────────────────────────────────

interface TimelineCanvasProps {
  /** Total width of the canvas area in CSS px (excluding track header). */
  width: number;
  touchArrange?: boolean;
  waveformMode?: 'normalized' | 'level';
  /** Called when the canvas height changes (for parent layout). */
  onHeightChange?: (height: number) => void;
}

export const TimelineCanvas: React.FC<TimelineCanvasProps> = ({
  width,
  onHeightChange,
  touchArrange = false,
  waveformMode = 'level',
}) => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const [activeTrimId,setActiveTrimId]=useState<string|null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    segmentId: null,
    time: 0,
  });

  const hasContent = useProjectStore(s=>s.project.tracks.length>0||!!s.project.video);
  const trackHeight = useProjectStore((s) => s.trackHeight);
  const tracks = useProjectStore((s) => visibleTrackRows(s.project));
  const store = useProjectStore(useShallow((s) => ({
    sources: s.sources, selection: s.selection, zoomLevel: s.zoomLevel,
    scrollOffset: s.scrollOffset, snapEnabled: s.snapEnabled,
    setZoomLevel: s.setZoomLevel, setScrollOffset: s.setScrollOffset,
    splitSegment: s.splitSegment, removeSegment: s.removeSegment,
    selectSegment: s.selectSegment, copy: s.copy, cut: s.cut, paste: s.paste,
  })));
  const clipWaveforms = useClipWaveforms(tracks, store.sources, store.scrollOffset, store.scrollOffset + width / store.zoomLevel, store.zoomLevel);
  const {
    trimFeedback,
    cancelDrag,
    hitTest,
    onMouseDown,
    onMouseMove,
    onMouseUp,
    getCursor,
    timeToPixels,
    canvasXToTime,
    canvasYToTrackIndex,
    snapTime,
  } = useTimeline();

  const totalHeight = Math.max(3, tracks.length) * trackHeight;

  useEffect(() => {
    onHeightChange?.(totalHeight);
  }, [totalHeight, onHeightChange]);

  // ── Drawing ───────────────────────────────────────────────────────────────

  const drawWaveform = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      source: AudioSource,
      seg: AudioSegment,
      segLeft: number,
      segRight: number,
      segTop: number,
      segBottom: number,
      baseColor: string,
      displayGain: number,
      processed = false,
      detail?: PcmDetail,
    ) => {
      const { peaks } = source;
      const { max: peakMax } = peaks;
      const peakCount = peakMax.length;

      const segWidth = segRight - segLeft;
      const segHeight = segBottom - segTop;
      const midY = segTop + segHeight / 2;
      const halfHeight = (segHeight - 12) / 2; // 6px padding top/bottom

      if (segWidth < 2 || peakCount === 0) return;

      const bounds = (px: number) => waveformBounds(source,
        (processed ? 0 : seg.sourceOffset) + px / segWidth * seg.duration,
        (processed ? 0 : seg.sourceOffset) + (px + 1) / segWidth * seg.duration, processed, detail);

      // Keep the original segment-local sampling grids, but visit only the
      // viewport plus one neighboring point per edge for stroke/fill continuity.
      // The reverse fill grid is anchored at segRight, which can be fractional.
      const firstPixel = Math.max(0, Math.ceil(-segLeft) - 1);
      const lastPixel = Math.min(Math.floor(segWidth), Math.floor(width - segLeft) + 1);
      const firstReversePixel = Math.max(0, Math.ceil(segRight - width) - 1);
      const lastReversePixel = Math.min(Math.floor(segWidth), Math.floor(segRight) + 1);

      // Draw waveform using min/max peaks
      ctx.save();
      ctx.beginPath();
      // Clip to segment bounds
      ctx.rect(segLeft, segTop, segWidth, segHeight);
      ctx.clip();

      // Waveform fill
      ctx.fillStyle = hexToRgba(baseColor, 0.3);
      ctx.beginPath();

      // Draw upper envelope (max)
      ctx.moveTo(segLeft, midY);
      for (let px = firstPixel; px <= lastPixel; px++) {
        const maxVal = Math.max(-1, Math.min(1, bounds(px)[1] * displayGain));
        const y = midY - maxVal * halfHeight;
        if (px === firstPixel) {
          ctx.moveTo(segLeft + px, y);
        } else {
          ctx.lineTo(segLeft + px, y);
        }
      }

      // Draw lower envelope (min) in reverse
      for (let i = firstReversePixel; i <= lastReversePixel; i++) {
        const px = segWidth - i;
        const minVal = Math.max(-1, Math.min(1, bounds(px)[0] * displayGain));
        const y = midY - minVal * halfHeight; // min is negative
        ctx.lineTo(segLeft + px, y);
      }

      ctx.closePath();
      ctx.fill();

      // Waveform outline stroke (max line)
      ctx.strokeStyle = hexToRgba(baseColor, 0.85);
      ctx.lineWidth = WAVEFORM_LINE_WIDTH;
      ctx.beginPath();
      for (let px = firstPixel; px <= lastPixel; px++) {
        const maxVal = Math.max(-1, Math.min(1, bounds(px)[1] * displayGain));
        const y = midY - maxVal * halfHeight;
        if (px === firstPixel) {
          ctx.moveTo(segLeft + px, y);
        } else {
          ctx.lineTo(segLeft + px, y);
        }
      }
      ctx.stroke();

      // Min line
      ctx.beginPath();
      for (let px = firstPixel; px <= lastPixel; px++) {
        const minVal = Math.max(-1, Math.min(1, bounds(px)[0] * displayGain));
        const y = midY - minVal * halfHeight;
        if (px === firstPixel) {
          ctx.moveTo(segLeft + px, y);
        } else {
          ctx.lineTo(segLeft + px, y);
        }
      }
      ctx.stroke();

      ctx.restore();
    },
    [width],
  );

  const drawFadeOverlay = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      seg: AudioSegment,
      segLeft: number,
      segRight: number,
      segTop: number,
      segBottom: number,
      baseColor: string,
    ) => {
      const segHeight = segBottom - segTop;

      // Fade in
      if (seg.fadeInDuration > 0) {
        const fadeInEndX = segLeft + seg.fadeInDuration * store.zoomLevel;
        const clampedFadeInEnd = Math.min(fadeInEndX, segRight);
        const fadeWidth = clampedFadeInEnd - segLeft;

        if (fadeWidth > 0) {
          const grad = ctx.createLinearGradient(segLeft, 0, clampedFadeInEnd, 0);
          grad.addColorStop(0, hexToRgba(baseColor, 0.6));
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(segLeft, segTop, fadeWidth, segHeight);

          // Curve indicator line
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(segLeft, segBottom);
          drawFadeCurveSegment(ctx, seg.fadeInCurve, segLeft, segTop, clampedFadeInEnd, segBottom, 'in');
          ctx.stroke();
        }
      }

      // Fade out
      if (seg.fadeOutDuration > 0) {
        const fadeOutStartX = segRight - seg.fadeOutDuration * store.zoomLevel;
        const clampedFadeOutStart = Math.max(fadeOutStartX, segLeft);
        const fadeWidth = segRight - clampedFadeOutStart;

        if (fadeWidth > 0) {
          const grad = ctx.createLinearGradient(clampedFadeOutStart, 0, segRight, 0);
          grad.addColorStop(0, 'rgba(0,0,0,0)');
          grad.addColorStop(1, hexToRgba(baseColor, 0.6));
          ctx.fillStyle = grad;
          ctx.fillRect(clampedFadeOutStart, segTop, fadeWidth, segHeight);

          // Curve indicator line
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          drawFadeCurveSegment(ctx, seg.fadeOutCurve, clampedFadeOutStart, segBottom, segRight, segTop, 'out');
          ctx.stroke();
        }
      }
    },
    [store.zoomLevel],
  );

  const drawSegment = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      seg: AudioSegment,
      track: TimelineTrack,
      trackIndex: number,
      isSelected: boolean,
    ) => {
      const segLeft = timeToPixels(seg.startTime);
      const segRight = timeToPixels(seg.startTime + seg.duration);
      const segTop = trackIndex * trackHeight + 4;
      const segBottom = trackIndex * trackHeight + trackHeight - 4;

      // Cull off-screen segments
      const canvasWidth = canvasRef.current?.width ?? 0;
      const dpr = window.devicePixelRatio || 1;
      const cssWidth = canvasWidth / dpr;
      if (segRight < 0 || segLeft > cssWidth) return;

      const baseColor = segmentColor(seg, trackIndex);
      const segHeight = segBottom - segTop;

      // Background
      ctx.fillStyle = hexToRgba(baseColor, isSelected ? 0.4 : 0.25);
      ctx.beginPath();
      roundRect(ctx, segLeft, segTop, segRight - segLeft, segHeight, 3);
      ctx.fill();

      // Border
      ctx.strokeStyle = isSelected
        ? '#fde047'
        : hexToRgba(baseColor, 0.7);
      ctx.lineWidth = isSelected ? 3 : 1;
      ctx.beginPath();
      roundRect(ctx, segLeft, segTop, segRight - segLeft, segHeight, 3);
      ctx.stroke();

      // Color header bar
      ctx.fillStyle = baseColor;
      ctx.beginPath();
      roundRectTop(ctx, segLeft, segTop, segRight - segLeft, 6, 3);
      ctx.fill();

      // Waveform
      const source = store.sources.get(seg.sourceId);
      if (source && segRight - segLeft > 4) {
        const preview = clipWaveforms.get(seg.id);
        const processed = preview?.source;
        // Keep the original normalization reference so FX level changes stay visible.
        const scale = (track.waveformMode ?? waveformMode) === 'normalized'
          ? sourceDisplayGain(source) : track.volume;
        drawWaveform(ctx, processed ?? source, seg, segLeft, segRight, segTop + 6, segBottom,
          baseColor, scale * (processed ? 1 : seg.gain), !!processed, preview?.detail);
        if (preview && preview.state !== 'dry' && segRight - segLeft > 100) {
          ctx.save();
          ctx.font = '10px Inter, sans-serif';
          ctx.textAlign = 'right';
          ctx.fillStyle = preview.state === 'ready' ? '#a7f3d0' : '#fcd34d';
          ctx.fillText(t(`timeline.waveformFx${preview.state === 'ready' ? 'Ready' : preview.state === 'pending' ? 'Pending' : 'Source'}`),
            Math.min(segRight - 6, width - 6), segBottom - 5);
          ctx.restore();
        }
      }

      // Fade overlays
      drawFadeOverlay(ctx, seg, segLeft, segRight, segTop, segBottom, baseColor);

      // Segment name label
      if (segRight - segLeft > 30) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(segLeft + 4, segTop, segRight - segLeft - 8, segHeight);
        ctx.clip();
        ctx.font = '10px Inter, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        const link = source?.regions ? t('pcmRegion.linked') + ' · ' : '';
        ctx.fillText(link + (seg.editGroup?`${seg.editGroup.name} · `:'')+(seg.name || 'Segment'), Math.max(segLeft, 0) + 6, segTop + 16);
        ctx.restore();
      }

      // Selected glow border
      if (isSelected) {
        ctx.shadowColor = baseColor;
        ctx.shadowBlur = 6;
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        roundRect(ctx, segLeft, segTop, segRight - segLeft, segHeight, 3);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      void track;
    },
    [timeToPixels, store.sources, drawWaveform, drawFadeOverlay, waveformMode, trackHeight, clipWaveforms, t, width],
  );

  const editRange=useProjectStore(s=>s.project.editRange);
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cssWidth = width;
    const cssHeight = totalHeight;

    if (
      canvas.width !== Math.round(cssWidth * dpr) ||
      canvas.height !== Math.round(cssHeight * dpr)
    ) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // ── Track backgrounds ─────────────────────────────────────────────────
    for (let i = 0; i < Math.max(tracks.length, 1); i++) {
      const tc = getTrackColors();
      ctx.fillStyle = i % 2 === 0 ? tc.even : tc.odd;
      ctx.fillRect(0, i * trackHeight, cssWidth, trackHeight);

      // Track divider
      ctx.strokeStyle = tc.even; // segment border matches track bg
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, (i + 1) * trackHeight - 0.5);
      ctx.lineTo(cssWidth, (i + 1) * trackHeight - 0.5);
      ctx.stroke();
    }

    // ── Snap grid lines ───────────────────────────────────────────────────
    if (store.snapEnabled && store.zoomLevel > 30) {
      const snapInterval = Math.max(0.1, 100 / store.zoomLevel);
      const gridStart = Math.floor(store.scrollOffset / snapInterval) * snapInterval;
      ctx.strokeStyle = SNAP_GRID_COLOR;
      ctx.lineWidth = 1;
      const timeEnd = store.scrollOffset + cssWidth / store.zoomLevel;
      for (let t = gridStart; t <= timeEnd; t += snapInterval) {
        const x = Math.round(timeToPixels(t)) + 0.5;
        if (x < 0 || x > cssWidth) continue;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, cssHeight);
        ctx.stroke();
      }
    }

    // ── Selection highlight ───────────────────────────────────────────────
    if (store.selection && !store.selection.segmentIds.length && !store.selection.trackIds?.length) {
      const selLeft = timeToPixels(store.selection.startTime);
      const selRight = timeToPixels(store.selection.endTime);
      if (selRight > 0 && selLeft < cssWidth) {
        ctx.fillStyle = SELECTION_COLOR;
        ctx.fillRect(
          Math.max(0, selLeft),
          0,
          Math.min(cssWidth, selRight) - Math.max(0, selLeft),
          cssHeight,
        );
      }
    }

    // ── Segments ──────────────────────────────────────────────────────────
    const selectedIds = new Set(store.selection?.segmentIds ?? []);

    for (let ti = 0; ti < tracks.length; ti++) {
      const track = tracks[ti];
      if(store.selection?.trackIds?.includes(track.id)||track.segments.some(c=>selectedIds.has(c.id))){ctx.fillStyle='rgba(99,102,241,.12)';ctx.fillRect(0,ti*trackHeight,cssWidth,trackHeight);}
      for (const seg of track.segments) {
        drawSegment(ctx, seg, track, ti, selectedIds.has(seg.id));
      }
      if(track.automation?.length){
        const end=store.scrollOffset+cssWidth/store.zoomLevel;
        const points=[{time:store.scrollOffset,value:gainAt(track.automation,store.scrollOffset)},...track.automation.filter(p=>p.time>store.scrollOffset&&p.time<end),{time:end,value:gainAt(track.automation,end)}];
        ctx.save();ctx.strokeStyle='#facc15';ctx.fillStyle='#facc15';ctx.lineWidth=2;ctx.beginPath();
        points.forEach((point,i)=>{const x=(point.time-store.scrollOffset)*store.zoomLevel,y=(ti+1)*trackHeight-8-Math.min(2,point.value)/2*(trackHeight-24);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});ctx.stroke();
        for(const point of points.slice(1,-1)){const x=(point.time-store.scrollOffset)*store.zoomLevel,y=(ti+1)*trackHeight-8-Math.min(2,point.value)/2*(trackHeight-24);ctx.beginPath();ctx.arc(x,y,3,0,2*Math.PI);ctx.fill();}ctx.restore();
      }
    }

    if(editRange){
      const left=timeToPixels(editRange.start),right=timeToPixels(editRange.end);
      ctx.fillStyle='rgba(99,102,241,0.12)';ctx.fillRect(left,0,right-left,cssHeight);
      ctx.strokeStyle='#818cf8';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(left,0);ctx.lineTo(left,cssHeight);ctx.moveTo(right,0);ctx.lineTo(right,cssHeight);ctx.stroke();
    }

  }, [
    width,
    totalHeight,
    tracks,
    store.snapEnabled,
    store.zoomLevel,
    store.scrollOffset,
    store.selection, editRange,
    timeToPixels,
    drawSegment, trackHeight,
  ]);

  useTimelineCanvasInvalidation(draw);

  // ── Mouse wheel zoom ──────────────────────────────────────────────────────

  // ── Mouse move for cursor ─────────────────────────────────────────────────

  const [cursor, setCursor] = useState('default');

  // Pending touch long-press (timer + the down position it must stay near).
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const clearLongPress = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  }, []);

  // Open the segment context menu at a screen position. Shared by right-click
  // (mouse) and long-press (touch). Declared before the pointer handlers so
  // they can reference it.
  const openContextMenuAt = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const cx = clientX - rect.left;
      const cy = clientY - rect.top;
      const time = canvasXToTime(cx);
      const trackIndex = canvasYToTrackIndex(cy);
      const track = tracks[trackIndex];
      let segmentId: string | null = null;

      if (track) {
        for (const seg of track.segments) {
          if (time >= seg.startTime && time <= seg.startTime + seg.duration) {
            segmentId = seg.id;
            setActiveTrimId(seg.id);
            break;
          }
        }
      }

      setContextMenu({ visible: true, x: clientX, y: clientY, segmentId, time });
    },
    [canvasXToTime, canvasYToTrackIndex, tracks],
  );

  const handleMouseMoveWithCursor = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      // A press that travels is a drag/scroll, not a long-press.
      if (longPressRef.current) {
        const dx = Math.abs(e.clientX - longPressRef.current.x);
        const dy = Math.abs(e.clientY - longPressRef.current.y);
        if (dx > LONG_PRESS_MOVE_TOL || dy > LONG_PRESS_MOVE_TOL) clearLongPress();
      }

      if(touchArrange)onMouseMove(e);

      const rect = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      setCursor(touchArrange?getCursor(cx, cy):'pointer');
    },
    [onMouseMove, getCursor, clearLongPress, touchArrange],
  );

  // ── Pointer handlers (unify mouse / touch / pen) ─────────────────────────
  // A PointerEvent carries the same clientX/clientY/shiftKey the drag logic
  // reads, so the existing handlers work unchanged. We capture the pointer so
  // a drag keeps tracking even if the finger/cursor leaves the canvas, and the
  // canvas sets touch-action: none so touch-drags don't scroll the page.
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* setPointerCapture can throw if the pointer is already gone */
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if('segment' in hit)setActiveTrimId(hit.segment.id);
      if (!touchArrange) {
        const state = useProjectStore.getState();
        if ('segment' in hit) state.selectSegment(hit.segment.id, e.shiftKey);
        else { state.setPlayheadPosition(hit.time); state.setSelection(null); }
      } else onMouseDown(e);

      // Touch has no right-click: press-and-hold (without moving) opens the
      // context menu and cancels the tentative drag started above.
      if (e.pointerType === 'touch') {
        const { clientX, clientY } = e;
        const timer = window.setTimeout(() => {
          onMouseUp();
          haptic('medium');
          openContextMenuAt(clientX, clientY);
          longPressRef.current = null;
        }, LONG_PRESS_MS);
        longPressRef.current = { timer, x: clientX, y: clientY };
      }
    },
    [onMouseDown, onMouseUp, openContextMenuAt, touchArrange, hitTest],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      clearLongPress();
      onMouseUp();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* release can throw if capture was never established */
      }
    },
    [onMouseUp, clearLongPress],
  );

  // ── Context menu ──────────────────────────────────────────────────────────

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      openContextMenuAt(e.clientX, e.clientY);
    },
    [openContextMenuAt],
  );

  const closeMenu = useCallback(() =>
    setContextMenu((m) => ({ ...m, visible: false })), []);

  const handleSplit = useCallback(() => {
    if (contextMenu.segmentId) {
      store.splitSegment(contextMenu.segmentId, contextMenu.time);
      haptic('light');
    }
    closeMenu();
  }, [contextMenu, store, closeMenu]);

  const handleDeleteSeg = useCallback(() => {
    if (contextMenu.segmentId) {
      store.removeSegment(contextMenu.segmentId);
    }
    closeMenu();
  }, [contextMenu, store, closeMenu]);

  const handleCopySeg = useCallback(() => {
    if (contextMenu.segmentId) {
      store.selectSegment(contextMenu.segmentId);
      store.copy();
    }
    closeMenu();
  }, [contextMenu, store, closeMenu]);

  const handleCutSeg = useCallback(() => {
    if (contextMenu.segmentId) {
      store.selectSegment(contextMenu.segmentId);
      store.cut();
    }
    closeMenu();
  }, [contextMenu, store, closeMenu]);

  const handleApplyVoiceEffects = useCallback(() => {
    if (contextMenu.segmentId) {
      useUIStore.getState().openVoiceEffects(contextMenu.segmentId);
    }
    closeMenu();
  }, [contextMenu.segmentId, closeMenu]);

  const handlePasteHere = useCallback(() => {
    store.paste(snapTime(contextMenu.time));
    closeMenu();
  }, [contextMenu.time, store, closeMenu, snapTime]);

  // ── Dismiss context menu on outside click ─────────────────────────────────

  useEffect(() => {
    if (!contextMenu.visible) return;
    const dismiss = (e: Event) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-timeline-menu]')) {
        closeMenu();
      }
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [contextMenu.visible, closeMenu]);

  // Focus first menu item when context menu opens
  useEffect(()=>cancelDrag,[touchArrange,cancelDrag]);
  useEffect(() => {
    if (!contextMenu.visible) return;
    // Use rAF so the DOM has rendered the menu items
    requestAnimationFrame(() => {
      const firstItem = ctxMenuRef.current?.querySelector<HTMLButtonElement>(
        'button[role="menuitem"]',
      );
      const menu=ctxMenuRef.current;if(menu){const rect=menu.getBoundingClientRect();menu.style.left=`${Math.max(8,Math.min(contextMenu.x,innerWidth-rect.width-8))}px`;menu.style.top=`${Math.max(8,Math.min(contextMenu.y,innerHeight-rect.height-8))}px`;}firstItem?.focus();
    });
  }, [contextMenu.visible,contextMenu.x,contextMenu.y]);

  // Keyboard navigation for the context menu
  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const menu = ctxMenuRef.current;
      if (!menu) return;

      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'),
      );
      if (items.length === 0) return;

      const active = document.activeElement as HTMLButtonElement;
      const currentIndex = items.indexOf(active);

      switch (e.key) {
        case 'ArrowDown': {
          e.preventDefault();
          const next = (currentIndex + 1) % items.length;
          items[next]?.focus();
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          const prev = (currentIndex - 1 + items.length) % items.length;
          items[prev]?.focus();
          break;
        }
        case 'Home': {
          e.preventDefault();
          items[0]?.focus();
          break;
        }
        case 'End': {
          e.preventDefault();
          items[items.length - 1]?.focus();
          break;
        }
        case 'Escape': {
          e.preventDefault();
          closeMenu();
          break;
        }
        case 'Enter':
        case ' ': {
          e.preventDefault();
          if (currentIndex >= 0) {
            items[currentIndex]?.click();
          }
          break;
        }
        default:
          break;
      }
    },
    [closeMenu],
  );

  return (
    <div ref={containerRef} className="relative" style={{ height: totalHeight }}>
      <canvas
        data-audio-timeline
        data-fx-waveforms={JSON.stringify([...clipWaveforms].map(([id, view]) => [id, view.state, !!view.source]))}
        ref={canvasRef}
        className="block"
        style={{ cursor, width, height: totalHeight, touchAction: touchArrange ? 'none' : 'pan-y' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handleMouseMoveWithCursor}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onContextMenu={handleContextMenu}
      />

      <TrimSourceFeedback feedback={trimFeedback}/>
      {hasContent&&<PlayheadHandle width={width} />}

      {touchArrange&&<ClipTrimHandles tracks={tracks} selection={store.selection} activeSegmentId={activeTrimId} zoom={store.zoomLevel} scroll={store.scrollOffset} width={width} height={trackHeight} onBegin={(e,seg,row,side)=>{e.preventDefault();e.stopPropagation();const canvas=canvasRef.current;if(!canvas)return;e.currentTarget.setPointerCapture(e.pointerId);onMouseDown({clientX:e.clientX,clientY:e.clientY,shiftKey:e.shiftKey,currentTarget:canvas} as React.MouseEvent<HTMLCanvasElement>,{type:side==='left'?'trim-left':'trim-right',segment:seg,trackIndex:row});}} onMove={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId)||!canvasRef.current)return;onMouseMove({clientX:e.clientX,clientY:e.clientY,currentTarget:canvasRef.current} as React.MouseEvent<HTMLCanvasElement>);}} onEnd={e=>{onMouseUp();if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onCancel={cancelDrag}/>}
      {/* Context menu */}
      {contextMenu.visible && (
        <div
          ref={ctxMenuRef}
          data-timeline-menu
          role="menu"
          aria-label="Context menu"
          className="fixed z-50 bg-gray-800 border border-gray-600 rounded shadow-xl py-1 min-w-[160px] max-w-[calc(100vw-16px)] text-sm max-h-[70dvh] overflow-y-auto"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onKeyDown={handleMenuKeyDown}
        >
          {contextMenu.segmentId ? (
            <>
              {['source-editor','clip-settings','place-clips','trim-tools','fades','retime','edit-groups'].map(id=>{const command=Object.values(timelineCommands).flat().find(c=>c.id===id)!;return <button key={id} type="button" role="menuitem" tabIndex={-1} className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700" onClick={()=>{flushSync(()=>{if(contextMenu.segmentId&&!store.selection?.segmentIds.includes(contextMenu.segmentId))store.selectSegment(contextMenu.segmentId);closeMenu();});void import('../../lib/nativeMenu').then(({dispatchNativeMenu})=>dispatchNativeMenu(id));}}>{t(`nativeMenu.${command.label}`,command.label)}</button>;})}<hr className="border-gray-700"/>
              {(['left','right'] as const).map(side=><button key={side} role="menuitem" tabIndex={-1} className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700" onClick={()=>{if(!contextMenu.segmentId||useUIStore.getState().timelineRecording)return;try{const state=useProjectStore.getState(),next=trimToPlayhead(state.project,[contextMenu.segmentId],side,state.playheadPosition,state.sources);useProjectStore.setState({project:next,selection:projectSelection(next,linkedIds(next,[contextMenu.segmentId])),isPlaying:false});}catch(e){window.dispatchEvent(new CustomEvent('crispaudio-edit-error',{detail:t(e instanceof Error?e.message:String(e))}));}closeMenu();}}>{t(side==='left'?'placement.trimStart':'placement.trimEnd')}</button>)}

              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-gray-200"
                onClick={handleSplit}
              >
                {t('timeline.split')}
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-gray-200"
                onClick={handleCopySeg}
              >
                {t('timeline.copy')}
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-gray-200"
                onClick={handleCutSeg}
              >
                {t('timeline.cut')}
              </button>
              <div className="h-px bg-gray-700 my-1" role="separator" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-violet-400"
                onClick={handleApplyVoiceEffects}
              >
                {t('timeline.applyVoiceEffects')}
              </button>
              <div className="h-px bg-gray-700 my-1" role="separator" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-red-400"
                onClick={handleDeleteSeg}
              >
                {t('timeline.delete')}
              </button>
            </>
          ) : (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="w-full min-h-11 text-left px-3 py-1.5 hover:bg-gray-700 focus:bg-gray-700 focus:outline-none text-gray-200"
              onClick={handlePasteHere}
            >
              {t('timeline.paste')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default TimelineCanvas;

// ── Drawing utilities ─────────────────────────────────────────────────────────

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const len = h.length;
  if (len === 3) {
    const r = parseInt(h[0] + h[0], 16);
    const g = parseInt(h[1] + h[1], 16);
    const b = parseInt(h[2] + h[2], 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function roundRectTop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function drawFadeCurveSegment(
  ctx: CanvasRenderingContext2D,
  curve: 'linear' | 'exponential' | 'scurve',
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  direction: 'in' | 'out',
): void {
  const w = x2 - x1;
  const steps = Math.max(4, Math.round(w / 4));

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let gain: number;

    switch (curve) {
      case 'linear':
        gain = direction === 'in' ? t : 1 - t;
        break;
      case 'exponential':
        gain = direction === 'in'
          ? Math.pow(Math.max(0, t), 2)
          : Math.pow(Math.max(0, 1 - t), 2);
        break;
      case 'scurve':
        gain = direction === 'in'
          ? t * t * (3 - 2 * t)
          : 1 - t * t * (3 - 2 * t);
        break;
    }

    const x = x1 + t * w;
    // y1 is bottom (amplitude=1 at end of fade-in, amplitude=0 at start)
    // y2 is top
    const y = y1 + (y2 - y1) * gain;

    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
}
