import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {restoreAutosaveAudio, useAutosave} from '../../../src/hooks/useAutosave';
import {cacheRecovery, loadRecovery} from '../../../src/lib/recovery';
import {useProjectStore} from '../../../src/stores/projectStore';
import {recallFixture} from '../../fixtures/sourcePluginRecall';

vi.mock('../../../src/lib/recovery', () => ({cacheRecovery: vi.fn(), loadRecovery: vi.fn()}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', {});
  localStorage.clear();
  useProjectStore.setState(recallFixture().state);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
  useProjectStore.setState(useProjectStore.getInitialState());
});

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(30000); });

it('publishes the latest edit made during an unresolved recovery write exactly once', async () => {
  let done!: () => void;
  vi.mocked(cacheRecovery).mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve; }));
  renderHook(() => useAutosave());
  await tick();
  useProjectStore.getState().setSegmentGain('clip', .4);
  await tick();
  useProjectStore.getState().setSegmentGain('clip', .8);
  await tick();
  expect(cacheRecovery).toHaveBeenCalledTimes(1);
  done();
  await Promise.resolve();
  await tick();
  expect(cacheRecovery).toHaveBeenCalledTimes(2);
  expect(vi.mocked(cacheRecovery).mock.calls[1][0]).toBe(useProjectStore.getState().project);
});

it('retries a failed IndexedDB save on the next tick, even with unchanged local layout', async () => {
  vi.mocked(cacheRecovery).mockRejectedValueOnce(new Error('Quota exceeded'));
  renderHook(() => useAutosave());
  await tick();
  await tick();
  await tick();
  expect(cacheRecovery).toHaveBeenCalledTimes(2);
});

it('does not replace the active project when cancelled during restoration', async () => {
  const before = useProjectStore.getState().project;
  const token = new AbortController();
  vi.mocked(loadRecovery).mockResolvedValue(recallFixture().state);
  const restore = restoreAutosaveAudio({} as BaseAudioContext, token.signal);
  token.abort();
  await expect(restore).rejects.toMatchObject({name: 'AbortError'});
  expect(useProjectStore.getState().project).toBe(before);
});
