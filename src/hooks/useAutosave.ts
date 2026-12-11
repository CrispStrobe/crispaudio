import i18n from 'i18next';
import {validProjectNativeEffects} from '../lib/nativeEffects';
import {validMixVersions} from '../lib/mixVersions';
import { cacheRecovery, loadRecovery } from '../lib/recovery';
// ---------------------------------------------------------------------------
// Keep layout in localStorage. Publish audio and its matching arrangement
// separately in IndexedDB, retaining the previous snapshot on failure.
// ---------------------------------------------------------------------------

import { useEffect, useRef } from 'react';
import { useProjectStore } from '../stores/projectStore';
import { serializeProject, deserializeProject, projectSourceIds } from '../lib/projectFile';

const AUTOSAVE_KEY = 'crispaudio-autosave';
const AUTOSAVE_INTERVAL_MS = 30_000; // 30 seconds
// Clearing the shared slot invalidates successful saves in mounted hooks.
let clearGeneration = 0;

interface AutosaveData {
  savedAt: string;
  project: ReturnType<typeof useProjectStore.getState>['project'];
  linked?: string;
  needsRelink?: boolean;
}

export function useAutosave() {
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    // Project edits replace this immutable object; transport/view edits do not.
    // Keep success tracking local so remounts always attempt their first save.
    let lastSavedProject: AutosaveData['project'] | undefined;
    let lastSavedGeneration = clearGeneration;
    let caching = false;
    let queued: ReturnType<typeof useProjectStore.getState> | undefined;
    // While one recording is encoding, retain only the latest pending tick.
    // An edit captured during a long save must still reach IndexedDB, even
    // if the next interval sees an unchanged layout in localStorage.
    const publish = async () => {
      if (caching) return;
      caching = true;
      try {
        while (queued && lastSavedGeneration === clearGeneration) {
          const {project, sources} = queued;
          queued = undefined;
          try {
            await cacheRecovery(project, sources);
          } catch (error) {
            if (lastSavedProject === project) lastSavedProject = undefined;
            window.dispatchEvent(new CustomEvent('crispaudio-recovery-error', {detail: String(error)}));
          }
        }
      } finally {
        caching = false;
      }
    };
    const save = () => {
      const state = useProjectStore.getState();
      const {project} = state;
      if (project === lastSavedProject && lastSavedGeneration === clearGeneration) return;
      // Only save if there are tracks with segments (non-empty project)
      const hasContent = project.tracks.some((t) => t.segments.length > 0)||!!project.video;
      if (!hasContent) return;

      const data: AutosaveData = {
        savedAt: new Date().toISOString(),
        project,
      };
      const used = projectSourceIds(project);
      if ([...used].some(id => state.sources.get(id)?.regions)) {
        data.needsRelink = true;
      } else if ('__TAURI_INTERNALS__' in window) {
        const sources = new Map([...state.sources].filter(([id]) => used.has(id)));
        if (sources.size === used.size && [...sources.values()].every((source) => source.filePath)) {
          data.linked = serializeProject(project, sources, 'linked');
        }
      }
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data));
        lastSavedProject = project;
        lastSavedGeneration = clearGeneration;
        if (typeof indexedDB !== 'undefined') {
          queued = state;
          void publish();
        }
      } catch {
        // localStorage full or unavailable — silently ignore
      }
    };

    timerRef.current = setInterval(save, AUTOSAVE_INTERVAL_MS);

    // Also save on beforeunload
    const handleUnload = () => save();
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      queued = undefined;
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, []);
}

/** Check if there's an autosaved project and return its metadata. */
export function getAutosaveInfo(): { savedAt: string } | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    const data: AutosaveData = JSON.parse(raw);
    return { savedAt: data.savedAt };
  } catch {
    return null;
  }
}

/** Restore the autosaved project structure (without audio buffers). */
export function restoreAutosave(): boolean {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return false;
    const data: AutosaveData = JSON.parse(raw);
    if(data.needsRelink||!validProjectNativeEffects(data.project)||!validMixVersions(data.project)||data.project.tracks.some(t=>t.freeze))return false;
    useProjectStore.getState().loadProjectState(data.project, new Map());
    return true;
  } catch {
    return false;
  }
}

/** Clear the autosave slot. */
export function clearAutosave(): void {
  localStorage.removeItem(AUTOSAVE_KEY);
  clearGeneration += 1;
}

/** Interview autosaves contain linked media references, never PCM in localStorage. */
export function hasRecoverableAutosave(): boolean {
  try { return !!JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || '{}').linked||localStorage.getItem('crispaudio-recovery-ready')==='1'; }
  catch { return false; }
}

export async function restoreAutosaveAudio(ctx: BaseAudioContext, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const data: AutosaveData = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || '{}');
  const current = useProjectStore.getState();
  const restored = data.linked
    ? await deserializeProject(data.linked, ctx, undefined, undefined, signal)
    : await loadRecovery(ctx, signal);
  signal?.throwIfAborted();
  const state = useProjectStore.getState();
  if (state.project !== current.project || state.sources !== current.sources) {
    throw new Error(i18n.t('usability.importProjectChanged'));
  }
  state.loadProjectState(restored.project, new Map([...state.sources, ...restored.sources]));
}
