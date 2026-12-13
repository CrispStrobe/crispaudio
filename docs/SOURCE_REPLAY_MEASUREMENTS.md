# Saved-effect replay: memory and responsiveness

This checkpoint measures the existing eight-operation, 30-second,
44.1/48-kHz mono/stereo profile. It does not increase admission or change the
source-editing math. No native plug-in, Wry, physical-device, signed-build or
mobile qualification is implied.

## Production change

Normalization, silence, DC removal, fades and channel utilities previously ran
synchronously inside ordered replay. Each complete stage, and the final result,
also scanned all samples on the UI thread. The new path runs the same utility
functions in disposable workers, transfers fresh owned input copies, and
terminates the worker on cancellation or failure. Original source buffers remain
attached and unchanged. Complete, distinct output planes are required before a
worker reply can advance the history.

Main-thread finite-sample validation and dry/wet masking now process at most
65,536 frames per chunk, checking cancellation between chunks and yielding when
the cooperative eight-millisecond work interval has elapsed. This interval is
not a wall-clock latency guarantee. Validation still covers the entire saved
window, including unselected audio and samples outside a later crop. Final
preparation uses that completed validation instead of rescanning synchronously.
The requested effect recipe is snapshotted before asynchronous work.

Filters retain their existing chunked copies and Web Audio graph. An active
OfflineAudioContext finishes before cancellation discards its result. Restoration
retains its own worker. Native helper ownership continues to wait for helper and
file cleanup; cancelling a utility does not change those obligations. Apply,
source offsets, other recipes, siblings, originals and one Undo/Redo retain the
existing contract.

## Reproduce the measurements

Use Linux with Node dependencies installed and Playwright's Chromium available:

```bash
export CRISPAUDIO_PLAYWRIGHT_MODULE="$(python3 -c 'from pathlib import Path; import playwright; print(Path(playwright.__file__).parent / "driver/package/index.mjs")')"
node scripts/measure-source-replay.mjs --output /tmp/source-replay-current.json
```

The harness launches a fresh browser for each of 16 profiles: utility-heavy or
chain/filter/restoration histories, 44.1 or 48 kHz, mono or stereo, and one or
30 seconds. All histories contain eight operations and successive sample-aligned
crops. Every profile measures initial admission, first replay, repeat replay,
timer cancellation, reference release and separately forced garbage collection.
Processor profiles also cancel after work is submitted to a restoration worker;
this can interrupt module startup before sustained DSP begins. SHA-256
checks require identical repeated output and unchanged retained inputs; temporary
transactions and helper files must be empty after each completed phase.

To compare an earlier checkout using exactly the same fixture and harness:

```bash
node scripts/measure-source-replay.mjs --root /path/to/baseline-checkout \
  --profile utilities-48000-2-30 --profile processors-48000-2-30 \
  --output /tmp/source-replay-baseline.json
```

The baseline needs its own matching installed Node dependencies. CI performs this
recording against the pull request's base revision, then runs the full current
matrix. The `source-replay-measurements` artifact contains both JSON reports for
comparison. Check their matching-profile hashes when a change should preserve
audio; intentional DSP changes need their own reference checks.
Timing and memory values are observations; correctness, cancellation and ownership
are asserted without machine-dependent timing thresholds.

## What is measured

The memory sampler runs in a separate Node worker and discovers the Chromium
process tree on each sample, including children created during processing. It
reads Linux `smaps_rollup` approximately every ten milliseconds and records actual
sampling gaps. Summed resident set size (RSS) counts shared pages more than once;
proportional set size (PSS) apportions those pages. Both include the complete
browser process tree and exclude Node, Vite and the synthetic helper. Sampled
peaks can miss allocations between samples.

The browser records the gaps between ten-millisecond heartbeat callbacks, with
percentiles, maximum gap and counts above 50 milliseconds. Cancellation reports
the delay before the scheduled request can run and the time from the actual
request until replay rejects. These are separate costs. Worker startup, copied
inputs, output transfer, codec workers and Web Audio processing remain inside the
observed replay phases. Vite transformations, server caches and sampler overhead
can differ with matrix position; elapsed-time observations do not establish an
end-user speedup.

The external effect is a synthetic gain helper operating on real transaction-owned
float WAV files. Binary local HTTP carries WAV bytes; full sample/byte arrays are
not serialized through Playwright bindings. The production encode, stage, header
check, decode, mask and cleanup paths run unchanged. HTTP is not Tauri IPC and the
gain helper does not establish any AU/VST3 memory, latency or listening result.

The 256 MiB admission formula estimates explicit PCM allocations. Retained
originals/derivatives, garbage collection, browser machinery, Web Audio internals
and real plug-ins remain separate. Released references need not reduce RSS
immediately, and forced garbage collection is diagnostic evidence rather than
normal application behavior.

## Remaining qualification

Record the same profile on actual Mac helpers and Wry/WebKit, then qualify
broader histories separately. Long-file streaming, larger operation counts,
other rates/channels and Native recall remain outside this checkpoint. Keep the
current bounds until platform-specific working-set and interaction measurements
justify changing them.
