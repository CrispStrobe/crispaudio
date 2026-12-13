# Saved-effect replay: memory and responsiveness

This checkpoint measures the existing eight-operation, 30-second,
44.1/48-kHz mono/stereo profile. It does not increase admission or change the
source-editing math. No native plug-in, Wry, physical-device, signed-build or
mobile qualification is implied.

## Filter and restoration staging — 13 December 2026

Filter requests now capture channel views, normalized selections and complete
settings before cooperative work yields. Changing a caller's controls or channel
array cannot alter the admitted render. Every node created during legacy-filter,
chain or offline-source construction is covered by failure cleanup; cancellation
still waits for an active `startRendering` call to settle before disconnecting.

Output assembly validates the complete joined render, copies only dry complements
and unselected channels, and scatters selected samples once into independent
planes. The previous path copied every dry sample before overwriting selected
ones. A full-window stereo/48-kHz/30-second pass avoids **11,520,000 bytes of
redundant dry sample writes**. It still allocates independent output planes;
this is not an allocation reduction or a browser-memory limit.

Restoration retains its ordinary 32 MiB window, up-to-eight-channel, 8–192-kHz
scope. It captures request containers and copies PCM with the existing
65,536-frame/eight-millisecond checkpoint before creating a worker. Cancellation
during copying creates no worker and transfers no retained backing. Once started,
the worker settles once on success, explicit processor error, abort, malformed
reply or message decoding error. The previous null-reply path could terminate the
worker and throw from its handler without settling the returned promise. Complete
independent result planes and report fields are checked; the existing full-window
replay finite scan remains in place. No DSP or admission formulas change.

The [evidence summary](evidence/source-processor-staging/summary.json) retains the
[baseline sustained recording](evidence/source-processor-staging/baseline-sustained.json),
[candidate sustained recording](evidence/source-processor-staging/candidate-sustained.json)
and [candidate matrix](evidence/source-processor-staging/candidate-matrix.json).
The pair uses Linux Chromium **158.0.8127.0**, matching machine/harness identities
and clean production trees at `2265f5e` and locally measured `92c285c`. The entire
measured candidate tree matches published
[`334fb45`](https://github.com/CrispStrobe/crispaudio/commit/334fb453241264192be2cc812e91b24a7f09abc6).
Commit metadata differs; the raw reports retain their original identities.
Only local executable paths are redacted, with original and archived checksums.

Each near-limit workload completes ten successful passes per revision: an initial
pair and four additional two-pass cycles in one page. Input/output PCM hashes
match exactly across the fresh pair and every cycle releases all owned helper
files and transactions. The four successive cycles are not four independent runs.
At 48-kHz stereo with eight operations and a 30-second first window:

| Observation | Utilities baseline → candidate | Processors baseline → candidate |
| --- | ---: | ---: |
| Ordinary second-replay peak PSS | 453.3 → 446.5 MiB | 433.4 → 441.2 MiB |
| Ordinary second-replay maximum heartbeat | 166.6 → 219.6 ms | 139.5 → 44.7 ms |
| Peak PSS across eight extra replay passes | 508.9 → 512.2 MiB | 581.4 → 556.9 MiB |
| Maximum heartbeat across extra passes | 243.8 → 191.2 ms | 442.6 → 198.3 ms |
| Ending PSS after fourth unforced quiet interval | 454.1 → 457.6 MiB | 466.0 → 512.9 MiB |

These observations remain mixed. Processor repeat and sustained heartbeat maxima
are lower, alongside higher processor repeat PSS and final quiet memory; utility
repeat heartbeat is higher. They do not establish a general memory, speed or
responsiveness improvement. Maximum sampling gaps are **408.8 / 130.5 ms** in
the paired baseline/candidate reports. Sampled peaks can miss short allocations;
short quiet intervals and the separate final forced-GC diagnostic do not establish
long-session leak behavior or a wall-clock cancellation bound.

The full candidate matrix passes **16 profiles, 32 replays and 24 actual AbortError
cancellations**, with complete six-process coverage across **120 phases**. All
16 outputs match the previous
[input-buffer matrix](evidence/source-plugin-input/candidate-matrix.json) on the
same Chromium and harness; that older recording is a PCM reference, separate from
the fresh performance pair. The candidate sustained outputs also match its own
matrix. The matrix observes **467.3 MiB peak PSS / 670.2 MiB summed RSS**, a
**137.5 ms** maximum sampling gap and a **319.5 ms** maximum replay heartbeat.
Across all three reports, **234 phases** have complete sampled process coverage.

The [processor browser exercise](evidence/source-processor-staging/processor-replay.json)
passes all four rate/channel combinations with zero reference/repeat/helper-input
error, one Apply/Undo/Redo, portable reopen and retained originals/siblings. An
unsuitable declipping replay reports `restoration.noPeaks`; failed or cancelled
histories remain unpublished. The active offline graph settles before discard,
and the active restoration worker terminates. Four retained Apply files are
publications, separate from the zero remaining temporary files and transactions.

The [ordinary Source Editor exercise](evidence/source-processor-staging/restoration-ui.json)
also passes de-hum, spectral attenuation and declipping with exact dry/unselected
PCM, linked reopen, one Undo, retained originals and monitor headroom. The fixture
now models the current owned Apply transactions: four protected publications and
one late-write rollback leave earlier published files intact. It separately proves
cancellation at a held copy checkpoint with no worker, and real module-worker
input transfer/message delivery followed by the actual Cancel control, termination
and no returned report. This does not identify a particular interrupted DSP
instruction. The stale-success case receives a successful result from the held
worker and keeps the newer Normalize preview. German controls at 390 px, mouse/
touch band selection and no horizontal overflow also pass.

That UI fixture uses an isolated Vite development server and unchanged app imports.
Its Playwright bridge carries exact file bytes as base64 instead of expanding a WAV
into individual JSON number nodes; the production binary Tauri arguments are
unchanged. This is functional UI/worker evidence, separate from performance and
actual native transport. The summary records the final script checksum and runtime.

Locally, **130 focused tests across eight files**, full ESLint and the production
TypeScript/Vite build pass. The 55 new regressions cover request snapshots,
actual transfer detachment, independent/aliased/shared input layouts, exact PCM,
malformed replies, partial graph construction and cancellation during output
assembly. Independent production/ownership review found no blocker. Hosted CI
provides the complete frontend/native/interchange gates and fresh paired recordings.
Continue whole-window validation and transfer attribution, longer-session release
and actual Mac helper/Tauri IPC/Wry qualification before increasing admission.

## Owned plug-in input checkpoint — 13 December 2026

Source previews, waveform snapshots and saved-effect replay now send the codec's
owned Float32 WAV allocation directly to helper staging. The previous path wrapped
those bytes in a Blob and immediately read the complete Blob into another buffer.
The new source-only encoder returns the worker's exact `ArrayBuffer`; staging
constructs only a `Uint8Array` view. Generic Blob persistence and delivery APIs keep
their existing behavior.

Retained source planes still need independent worker inputs. Copy them in
65,536-frame chunks using the existing eight-millisecond cooperative checkpoint,
capturing the channel references and lengths before yielding. Partial views,
aliased channels and shared backing each receive independent transfer buffers.
Cancellation during copying submits no codec job; a cancelled or failed encode
opens no native transaction and releases the shared preview queue. The worker
retains the existing float encoding and finite-sample checks. Its returned bytes
must be an ordinary buffer with the exact expected length.

A complete 30-second stereo window at 48 kHz occupies **11,520,056 bytes** as this
Float32 WAV. Removing its Blob snapshot/readback avoids a complete intermediate
byte representation and the explicit readback allocation. Browser storage sharing,
collection and allocator behavior remain separate from this code-level change.
All ordinary preview, waveform, replay and file admission formulas are unchanged.

The [input-buffer summary](evidence/source-plugin-input/summary.json) retains the
[baseline sustained report](evidence/source-plugin-input/baseline-sustained.json),
[candidate sustained report](evidence/source-plugin-input/candidate-sustained.json)
and [candidate matrix](evidence/source-plugin-input/candidate-matrix.json), including
original and archived checksums. The pair uses Linux Chromium **158.0.8127.0**,
matching machine/harness identities and clean production trees at `5ae3daa` and
the locally measured `b5fe6ac`. The entire candidate tree matches published
[`7669970`](https://github.com/CrispStrobe/crispaudio/commit/76699704777f03068a92b48c2c668bf064731a76).
Only local browser executable paths are redacted; the reports retain their original
source identities. The summary records the verified published tree equivalence.

Each of the two near-limit workloads performs ten successful passes per revision:
an initial pair followed by four additional two-pass cycles in the same page.
All input/output hashes match, and every cycle releases its helper files and
transactions. This is one paired recording per revision; the four cycles are
successive observations, not independent runs. At 48-kHz stereo with eight
operations and a 30-second first window:

| Observation | Utilities baseline → candidate | Processors baseline → candidate |
| --- | ---: | ---: |
| Ordinary second-replay peak PSS | 451.8 → 443.8 MiB | 428.1 → 445.0 MiB |
| Ordinary second-replay maximum heartbeat | 82.7 → 228.7 ms | 47.8 → 685.1 ms |
| Peak PSS across eight extra replay passes | 522.3 → 532.8 MiB | 570.5 → 571.0 MiB |
| Maximum heartbeat across extra passes | 155.0 → 218.4 ms | 118.4 → 153.0 ms |
| Ending PSS after fourth unforced quiet interval | 452.5 → 498.6 MiB | 512.7 → 454.8 MiB |

The observations are mixed: the candidate has a lower utility ordinary-repeat
peak and lower final processor quiet memory, alongside higher repeat/sustained
working sets elsewhere and higher heartbeat maxima in both workloads. The
**685.1 ms** ordinary processor interval is retained in the report. These results
do not establish a general memory, speed or responsiveness improvement. The
checkpoint's eight-millisecond work interval is not a wall-clock latency guarantee.
Maximum sampling gaps are **201.7 / 181.0 ms** in the paired baseline/candidate
reports. Sampled peaks can miss short allocations; natural release and the final
forced-GC diagnostic do not establish long-session leak behavior.

The separate candidate matrix passes **16 profiles, 32 replay executions and 24
actual AbortError cancellations**, with complete six-process coverage across all
**120 phases**. All 16 outputs match the previous
[return-buffer matrix](evidence/source-plugin-return/candidate-matrix.json), whose
baseline production, harness and Chromium match; that older report serves as a
PCM reference, separate from the fresh performance comparison. The new sustained
candidate outputs also match its own matrix. The matrix observes **456.8 MiB peak
PSS / 660.4 MiB summed RSS**, a **310.2 ms** maximum sampling gap and a **257.0 ms**
maximum replay heartbeat. Together the three reports cover **234 phases** with
complete process coverage and no remaining temporary ownership.

The [processor exercise](evidence/source-plugin-input/processor-replay.json) passes
all four rate/channel combinations with zero reference error, one Apply/Undo/Redo,
portable reopen, unchanged originals/siblings and failure/cancellation cleanup.
The [Source Editor exercise](evidence/source-plugin-input/plugin-staging.json)
passes five ordinary-preview cases from 8 through 192 kHz, including exact inputs,
masked Apply, one Undo/Redo and late-close rejection. Expected retained Apply files
are publications, separate from temporary helper ownership.

Locally, **146 focused tests across seven files**, ESLint and the production
TypeScript/Vite build pass. New regressions cover real buffer detachment, arbitrary
source views, float headroom/signed zero, malformed replies, cancellation and queue
recovery; independent ownership review found no blocker. Hosted CI remains the
full-suite gate and supplies fresh paired measurements plus separate CPU profiles.
Continue validation/filter attribution and longer-session release checks; actual
Mac helpers/Tauri IPC, Wry and physical/signed/mobile qualification remain separate.

## Owned plug-in return checkpoint — 13 December 2026

The shared source plug-in pass now avoids two complete-window copies in the
ordinary buffer layout. WAV header inspection and `decodeAudioData` use the owned
file-read buffer directly; the decoder consumes that buffer only after the actual
file clock has been checked. Partial or shared encoded backing receives one
independent snapshot before inspection. The pass also returns the private decoded
channel planes instead of allocating dry copies and overwriting them with wet PCM.

Decoded planes are reused only when their backing is complete, ordinary, distinct
and separate from every dry input. Other layouts receive independent copies.
Validate every sample in every channel before restoring dry prefixes/suffixes, so
invalid samples outside the selected interval cannot disappear under a mask.
Validation, fallback copies and dry restoration use the existing 65,536-frame,
eight-millisecond cooperative checkpoint. That interval remains a work budget,
not a wall-clock responsiveness guarantee.

For a complete 30-second stereo window at 48 kHz, the removed decoded-plane copy
is **11,520,000 bytes**. The eliminated encoded-byte copy is the helper WAV's actual
size, which depends on its PCM format and headers. These are explicit allocation
savings in the common layout, not predictions of sampled browser memory. Ordinary
previews, waveform snapshots and saved-effect replay retain all existing admission
formulas and limits. Helper ownership, cancellation cleanup and Apply are unchanged.

The [return-buffer summary](evidence/source-plugin-return/summary.json) retains a
fresh [baseline sustained recording](evidence/source-plugin-return/baseline-sustained.json)
and [candidate recording](evidence/source-plugin-return/candidate-sustained.json),
plus the [candidate matrix](evidence/source-plugin-return/candidate-matrix.json).
The fresh pair uses Linux Chromium **158.0.8127.0**, identical harness/fixture content
and clean production sources at `8e7f90f` and `eda28ca`. The baseline production
content is also identical to PR #98's merged `5e9dbd2`. Only the local executable
path is redacted in archived measurement reports. The complete locally measured
candidate tree is identical to published
[`ca53aac`](https://github.com/CrispStrobe/crispaudio/commit/ca53aac6a0db165e2a3a56350b942c77900ca420);
the summary records the verified tree SHA and preserves the original measurement
identity.

Each near-limit workload runs ten successful passes per revision, with identical
retained-input and output-channel hashes and no owned helper files/transactions
remaining. This is **one paired recording per revision**; its four sequential
cycles are not independent repetitions. The following observations cover 48-kHz
stereo, eight operations and a 30-second first window:

| Observation | Utilities baseline → candidate | Processors baseline → candidate |
| --- | ---: | ---: |
| Ordinary second-replay peak PSS | 392.0 → 408.5 MiB | 401.5 → 431.2 MiB |
| Peak PSS across eight extra replay passes | 532.2 → 525.7 MiB | 579.2 → 554.0 MiB |
| Maximum heartbeat interval across extra passes | 229.3 → 266.5 ms | 226.4 → 202.0 ms |
| Ending PSS after fourth unforced quiet interval | 473.0 → 457.5 MiB | 468.6 → 490.4 MiB |

The extra-pass sampled peaks are lower, while both ordinary-repeat peaks, the
utility heartbeat maximum and the processor's final quiet working set are higher.
Browser collection and machine load affect these totals. The largest observed
sampling gaps in the baseline/candidate sustained reports are **305.5 / 272.3 ms**,
so these measurements cannot establish transient allocation ceilings. Keep the
verified removal of explicit copies separate from a general memory, speed or
responsiveness claim. Forced GC remains a final diagnostic, separate from natural
release; this short protocol does not determine long-session leak behavior.

The candidate matrix passes **16 profiles, 32 successful replay executions and
24 actual AbortError cancellations**, with complete six-process coverage across
all **120 phases**. All output hashes match the
[previous owned-PCM matrix](evidence/source-replay-owned/candidate-matrix.json),
whose production content matches the fresh baseline and whose Chromium version
and PCM fixture are identical. That older report uses the earlier ordinary
measurement harness: it is an audio reference here, not a paired timing or memory
comparison. The two fresh sustained candidate outputs also match the current
ordinary matrix at identical production, harness and browser identities.
The separate matrix observes **479.7 MiB peak PSS / 682.8 MiB summed RSS**, a
**229.2 ms** maximum sampling gap and a **331.3 ms** maximum replay heartbeat
interval. All temporary helper files and transactions are released.

The [processor exercise](evidence/source-plugin-return/processor-replay.json)
passes real Web Audio and worker processing at both admitted rates/channel counts,
with zero reference error, one Apply/Undo/Redo, portable reopen, original/sibling
preservation and downstream failure/cancellation cleanup. The
[Source Editor staging exercise](evidence/source-plugin-return/plugin-staging.json)
passes five ordinary-preview cases from 8 through 192 kHz, with exact inputs,
masked Apply, one Undo/Redo and discarded late-close results. These are normal
multiprocess Chromium functional checks with synthetic external helper/Tauri IPC;
their retained Apply files are expected publications, separate from temporary
ownership. They do not measure real Mac helper/Wry behavior.

Locally, **96 tests across five focused Vitest files**, ESLint and the production
TypeScript/Vite build pass. Parallel full-suite attempts hit timing-sensitive
timeouts under shared-host load; all three affected suites pass sequentially.
The complete hosted suite remains the separate merge gate. Independent ownership
review covers actual encoded-buffer detachment, fallback layouts, complete finite
validation, dry masks and cancellation cleanup.

## Sustained replay and release qualification

The measurement harness supports an opt-in `--sustained-cycles 1..10` mode.
After the ordinary two replays and cancellation checks, it drops fixture and
prepared-output references, then rebuilds the identical fixture in the same page
and runs two saved-effect replays per cycle. It samples setup, each replay,
reference release and a 500 ms quiet interval without requesting GC. A single
forced-GC diagnostic follows the final quiet phase. The normal matrix and its
original release/GC sequence are unchanged when the option is omitted.

CI requests four additional cycles for both 48 kHz stereo / 30-second workloads
(ten successful replay passes per workload in the sustained run). The PR base
and candidate use the same harness; their separate sustained artifacts are
`baseline-sustained.json` and `current-sustained.json`. Every pass must match the
first output PCM hashes and preserve retained input hashes. Each cycle must
render the synthetic external effect twice, perform binary transfers and leave
no owned transactions/helper files. The hosted check also compares the sustained
output hashes with the corresponding ordinary matrix at the same production
and harness content hashes and Chromium version.

To reproduce with the Linux Chromium setup described below:

```sh
node scripts/measure-source-replay.mjs \
  --profile utilities-48000-2-30 --profile processors-48000-2-30 \
  --sustained-cycles 4 --output /tmp/source-replay-sustained.json
```

Per-phase sampled RSS/PSS, heartbeat, natural-release observations and separate
forced-GC observations remain diagnostic, not numerical pass/fail thresholds.
Compare like-for-like cycles within a browser/environment; an upward sampled
trend alone does not establish a leak, nor does a drop prove its absence.
CPU profiling is run separately for both near-limit workloads, including the
synthetic binary bridge and decode timing. Profiling and sustained mode cannot
be combined. No production DSP or admission changes are made by this harness.
The protocol alone is not a completed memory qualification. The following
checkpoint records the completed hosted run and its limits.

## Hosted sustained checkpoint — 13 December 2026

[PR #98](https://github.com/CrispStrobe/crispaudio/pull/98) adds the sustained
harness without changing production DSP. Its
[source-replay job](https://github.com/CrispStrobe/crispaudio/actions/runs/49101529981/job/151040518934)
passed the ordinary matrix, baseline/current sustained runs, PCM comparison and
separate CPU profiles. All **nine CI jobs** completed successfully, including
frontend, the three Rust platforms, interchange, large native files and Media CLI
integration. The PR merged as
[`5e9dbd2`](https://github.com/CrispStrobe/crispaudio/commit/5e9dbd2fa6314facac8d9f6b30ba3dacc6bb192c).

The [summary](evidence/source-replay-sustained/summary.json) records the source
identities, per-file checksums and artifact origin. It retains the ordinary
[baseline](evidence/source-replay-sustained/baseline.json) and
[current matrix](evidence/source-replay-sustained/current.json), sustained
[baseline](evidence/source-replay-sustained/baseline-sustained.json) and
[current](evidence/source-replay-sustained/current-sustained.json) reports, and
the separate [CPU/timing summary](evidence/source-replay-sustained/profiled.json).
Only the local executable path is redacted; all other report values are unchanged.
Raw CPU profiles remain in the
[original artifact](https://github.com/CrispStrobe/crispaudio/actions/runs/49101529981/artifacts/16670559304).
Its downloaded ZIP matches SHA-256
`235adc84220537d13be12b3fa8ec53747c83be7c2a0cef359d73b3db0ea09cd8`.

The PR head is `d135e0c`; the reports preserve their original comparison of base
`8e7f90f` with tested PR merge `827e02c`, before publication to main.
**Both have identical production content**, fingerprinted
`b1b75dc3b7a817d0159fa11b097366d6628ff6620b48a34e3f71500e86da5f7e`.
All five reports use the same clean harness and Linux Chromium **151.0.7922.34**
on the same hosted machine. Baseline/current differences are repeat observations,
not evidence of an optimization. These hosted numbers are also separate from the
development-host Chromium 158 measurements below.

The current ordinary matrix passes **16 profiles, 32 successful replay executions
and 24 actual AbortError cancellations**. All **120 phases** have complete live
CDP coverage of six successfully read Chromium processes. Its sampled maximum is
**505.4 MiB PSS / 793.6 MiB summed RSS**, with a **23.0 ms** maximum sampling gap
and a **54.5 ms** maximum replay heartbeat interval. These observations are not
memory or scheduling ceilings.

Each sustained workload completes the initial two passes and four additional
two-pass cycles in the same page: **ten successful replay passes per workload**.
Every extra pass matches its ordinary output hashes, and the retained input
hashes remain unchanged. Baseline/current sustained inputs and outputs also match
each other. Every cycle renders the synthetic external effect twice, transfers
binary PCM and leaves **zero owned transactions and helper files**. All 57
phases per sustained report have complete six-process coverage.

The table uses the **current sustained artifact**. Replay maxima cover its eight
extra passes; quiet values are ending PSS after each cycle's reference release and
500 ms unforced quiet interval. Forced GC occurs only after the final quiet phase.

| Observation | Utilities, 48-kHz stereo / 30 s | Processors, 48-kHz stereo / 30 s |
| --- | ---: | ---: |
| Extra-cycle peak sampled PSS | 562.5 MiB | 599.6 MiB |
| Extra-cycle peak summed RSS | 850.7 MiB | 883.3 MiB |
| Extra-cycle maximum replay heartbeat interval | 41.6 ms | 43.0 ms |
| Quiet ending PSS, cycle 1 | 399.9 MiB | 480.0 MiB |
| Quiet ending PSS, cycle 2 | 484.6 MiB | 500.5 MiB |
| Quiet ending PSS, cycle 3 | 490.8 MiB | 479.1 MiB |
| Quiet ending PSS, cycle 4 | 514.7 MiB | 458.6 MiB |
| Separate final forced-GC ending PSS | 400.1 MiB | 399.9 MiB |

Maximum sampling gaps in these two sustained profiles are **29.1 / 25.4 ms**.
The baseline repeat observations, with identical production code, reach
**561.3 / 572.0 MiB** extra-cycle peak PSS and **50.7 / 51.4 ms** maximum replay
heartbeat intervals. Both runs show that dropping fixture references and cleaning
helper files does not immediately return the browser working set to its idle
level. Ten passes and short quiet intervals do not establish long-session memory
behavior, the absence of a leak, or a memory cap. Browser collection, allocation
reuse and sampling affect these observations; no leak conclusion follows from
the utility rise or the later processor decline.

Separate CPU sampling attributes about **55.8 / 55.5 ms** accumulated first-replay
self time to `validateSourceReplayPcm`, and **78.3 ms** to `renderSourceFilter` in
the processor workload. Accumulated self time is not a single UI stall. The
synthetic binary write call returns after **6.4 / 6.1 ms**; `decodeAudioData`
returns within the reported timing resolution, while asynchronous decode settles
after **27.0 / 29.4 ms**. Settled timestamps include waiting and do not establish a
blocking decode pause. Use these profiles to investigate remaining validation,
copy and transfer work, while measuring real Tauri IPC and native helpers
separately.

Keep the eight-operation, 30-second, 44.1/48-kHz mono/stereo profile and existing
allocation formulas. Further memory-trend investigation and actual Mac AU/VST3
helpers, Wry/WebKit, physical-device, signed-build and mobile qualification remain
open before any independently justified profile expansion.

## Owned PCM checkpoint — 13 December 2026

This continues the worker checkpoint below by removing three redundant allocations:

- The utility worker reuses its transferred input planes for output. Ordinary
  source-editor APIs still return copies, and the runner still copies retained
  input before transfer. Shared math preserves normalization, per-range DC/fades
  and stereo operations; both stereo samples are read before any write.
- Filters copy joined selections directly into their Web Audio input buffer in
  bounded chunks. No separate concatenated PCM window survives across rendering.
- Plug-in masks consume the fresh owned helper result and restore only dry gaps
  and unselected channels. Complete finite validation precedes mutation; aliases
  of dry buffers, repeated wet backing, partial views and shared memory are refused.

Each removed full 30-second stereo window at 48 kHz is **11,520,000 bytes** of
explicit allocation. Filter scratch depends on the selected frames and channels.
This accounting is separate from browser working sets. All existing admission
formulas, the eight-operation limit and processing/cancellation rules remain.

The [summary](evidence/source-replay-owned/summary.json) retains two independent
[baseline](evidence/source-replay-owned/baseline.json)
[recordings](evidence/source-replay-owned/baseline-repeat.json), two matching
[candidate](evidence/source-replay-owned/candidate.json)
[recordings](evidence/source-replay-owned/candidate-repeat.json), and the
[full candidate matrix](evidence/source-replay-owned/candidate-matrix.json).
They use Linux Chromium **158.0.8127.0**, the unchanged measurement harness and
clean production at baseline `cb8adda` and local candidate `3b8214e`.
The measured candidate source content is identical to published
[`bb772d7`](https://github.com/CrispStrobe/crispaudio/commit/bb772d7adab466b11aa22710254095802943860a);
the reports preserve the original local measurement identity.
Only the local executable path is redacted in these archived reports; numerical
observations, content hashes and process coverage remain unchanged.

The ranges below contain **two observations per revision**, for eight operations
at 48-kHz stereo over a 30-second first window:

| Observation | Baseline | Owned PCM candidate |
| --- | ---: | ---: |
| Utility repeated-replay peak PSS | 475.7–476.7 MiB | 466.4–479.6 MiB |
| Processor repeated-replay peak PSS | 449.0–540.7 MiB | 410.4–431.5 MiB |
| Utility first replay elapsed | 2.461–2.907 s | 1.623–2.598 s |
| Utility repeat elapsed | 1.963–2.308 s | 1.829–1.968 s |
| Processor first replay elapsed | 2.272–2.547 s | 3.125–4.222 s |
| Processor repeat elapsed | 2.490–2.682 s | 2.272–3.772 s |
| Utility reference-release ending PSS | 372.1–373.5 MiB | 347.5–361.1 MiB |
| Processor reference-release ending PSS | 432.6–442.0 MiB | 415.4–431.5 MiB |

Processor repeated working sets were lower in these recordings. Utility repeated
peak ranges overlap, and the highest candidate observation is above baseline.
Processor first replay was slower; repeat timing also varied. These observations
do not establish a general memory reduction or throughput improvement. The
specific redundant allocations are removed, while browser collection timing and
other retained/transient allocations continue to affect the totals.

The full matrix passes **16 profiles, 32 successful replay executions and 24
actual AbortError cancellations**. Every profile preserves retained originals and
derivatives, repeats identical output and releases all owned transactions/helper
files. All output-channel SHA-256 values match the previous
[full baseline matrix](evidence/source-replay/current-matrix.json), which has the
same baseline production and harness content hashes; the near-limit profiles also
match both fresh baseline runs. All **120 phases** have complete live CDP coverage
of six successfully read Chromium processes.

The matrix observes **467.5 MiB maximum PSS / 671.6 MiB summed RSS**, with a
**197.8 ms** maximum sampling gap. These are sampled values, not ceilings.
The largest first/repeat heartbeat interval is **210.5 ms**. Utility cancellation
request delay is **0–0.2 ms**, with **0.1–1.5 ms** settlement after the request.
Processor timer cancellation takes **6.1–284.7 ms** to settle, retaining the
existing active-OfflineAudioContext obligation. Restoration worker cancellation
settles in **0.1–1.1 ms**. Reference-release ending PSS spans **203.9–401.3 MiB**;
the separate forced-GC diagnostic spans **194.9–306.7 MiB**.

The [processor browser exercise](evidence/source-replay-owned/processor-replay.json)
also passes real Web Audio and worker processing at both rates/channel counts,
with zero reference error, one Apply/Undo/Redo, portable reopen, retained originals
and siblings, rejected downstream declipping failure and cancelled-result cleanup.
All **3,425 frontend tests in 324 files**, ESLint and the production TypeScript/Vite
build pass locally. External plug-in/Tauri IPC remains synthetic. The
[hosted sustained checkpoint](#hosted-sustained-checkpoint--13-december-2026)
extends these repetitions; actual Mac helper/Wry/device qualification remains open.

## Initial worker checkpoint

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

## Initial worker measurements — 13 December 2026

The [summary](evidence/source-replay/summary.json) and raw
[baseline](evidence/source-replay/baseline.json),
[matching candidate](evidence/source-replay/current-comparison.json) and
[full candidate matrix](evidence/source-replay/current-matrix.json) record Linux
Chromium **158.0.8127.0** on this development host. All reports use the same
corrected harness content hash. The production tree is clean in both candidates;
the separately fingerprinted measurement changes were still uncommitted at the
time of collection. Hosted Chromium measurements remain separate observations.

Both maximum-size baseline comparisons produce identical per-channel PCM hashes.
The full matrix passes **16 profiles, 32 successful replay executions and 24
cancellation exercises**, with unchanged retained inputs, identical repeated
outputs, and no remaining owned transactions or helper files. All **120 measured
phases** include six successfully read Chromium processes and complete start/end
CDP coverage.

The matching 48-kHz stereo, 30-second comparison observes:

| Observation | Baseline | Candidate |
| --- | ---: | ---: |
| Utility cancellation callback delay after its deadline | 101.1 ms | 1.5 ms |
| Utility settlement after the actual cancellation request | 0.2 ms | 5.7 ms |
| Utility first/repeat maximum heartbeat interval | 279.4 / 265.1 ms | 186.0 / 187.8 ms |
| Processor first/repeat maximum heartbeat interval | 206.6 / 135.6 ms | 83.5 / 111.1 ms |
| Utility first/repeat elapsed time | 2.169 / 1.495 s | 2.937 / 2.426 s |
| Processor first/repeat elapsed time | 2.768 / 2.459 s | 3.078 / 3.769 s |
| Utility repeated-replay peak PSS | 405.5 MiB | 474.5 MiB |
| Processor repeated-replay peak PSS | 434.4 MiB | 531.3 MiB |

The improvement is being able to deliver cancellation while utilities are
running. Replay throughput is slower and repeated-replay memory is higher in
this comparison. These individual observations do not establish a general
rendering speedup or a memory reduction.

Across the separate full matrix, utility cancellation request delays are
**0.1–1.1 ms**, with **0.1–2.7 ms** to settle after the request. Restoration
cancellation after worker submission settles in **0.1–0.9 ms**. General processor
timer cancellation can take **241.3 ms** after the request because an active
OfflineAudioContext may need to finish. The largest replay heartbeat interval
remains **226.5 ms**, so chunking does not guarantee an eight-millisecond UI delay.

The matrix's largest sampled working set is **533.2 MiB PSS / 743.0 MiB summed
RSS**. Sampling is nominally every ten milliseconds, but the largest actual
interval is **151.6 ms**. These are sampled peaks, not upper bounds. After reference
release, ending PSS ranges from **204.5 to 419.9 MiB**; the separate forced-GC
diagnostic ends at **194.5 to 302.4 MiB**. Successful file cleanup does not imply
immediate browser memory reclamation or establish long-session memory behavior.

All **3,387 frontend tests in 323 files**, TypeScript, ESLint and the production
build pass locally. Hosted CI additionally runs the full matrix with the PR base,
native checks and interchange regressions. Use each run's own browser, machine
and source/harness hashes when interpreting its artifact.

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

For a separate diagnostic capture, select one profile and add `--profile-cpu`.
This writes a Chrome CPU profile alongside the JSON report and records the
synthetic transfer and `decodeAudioData` timestamps. Profiling adds overhead;
compare its results separately from the normal matrix. Production and harness
content hashes are recorded independently so an instrumented working tree can be
identified exactly even before its commit is published.

## What is measured

The memory sampler runs in a separate Node worker and discovers Chromium
descendants from Linux process parent IDs on each sample, including processes
created during processing. It reads `smaps_rollup` approximately every ten
milliseconds and records actual sampling gaps. Phase boundaries verify sampled
process IDs against the browser's live CDP process list, including its renderer;
an incomplete process set cannot qualify a memory result. Summed resident set
size (RSS) counts shared pages more than once; proportional set size (PSS)
apportions those pages. Verified browser totals exclude Node, Vite and the
synthetic helper. Sampled peaks can miss allocations between samples.

The browser records the gaps between ten-millisecond heartbeat callbacks, with
percentiles, maximum gap and counts above 50 milliseconds. Cancellation reports
the delay before the scheduled request can run and the time from the actual
request until replay rejects. These are separate costs. Worker startup, copied
inputs, output transfer, codec workers and Web Audio processing remain inside the
observed replay phases. Vite transformations, server caches and sampler overhead
can differ with matrix position; elapsed-time observations do not establish an
end-user speedup.

The external effect is a synthetic gain helper operating on real transaction-owned
float WAV files. Binary local HTTP carries WAV bytes, with a `Blob` request body
for uploads; full sample/byte arrays are not serialized through Playwright
bindings. The production encode, stage, header check, decode, mask and cleanup
paths run unchanged. HTTP is not Tauri IPC and the gain helper does not establish
any AU/VST3 memory, latency or listening result.

The 256 MiB admission formula estimates explicit PCM allocations. Retained
originals/derivatives, garbage collection, browser machinery, Web Audio internals
and real plug-ins remain separate. Released references need not reduce RSS
immediately, and forced garbage collection is diagnostic evidence rather than
normal application behavior.

### Measurement corrections

An initial typed-array HTTP request body caused a roughly one-second stall in
the synthetic upload. [Diagnostic captures](evidence/source-replay/transport-diagnostic.json)
located the delay in `fetch`, rather than
production audio decoding. Switching the fixture upload to a binary `Blob`
preserved the audio hashes and removed most of that transport stall. The final
observations use the corrected bridge; earlier upload timings are superseded.

The first local sampler also depended on Linux task `children` files that this
container does not expose. It silently counted only the browser parent and
omitted the renderer. Those local RSS/PSS figures are invalid as browser totals.
The recorded checkpoint uses parent-ID discovery and explicit live-process
coverage checks instead. Neither correction changes the production source math.

## Remaining qualification

Record the same profile on actual Mac helpers and Wry/WebKit, then qualify
broader histories separately. Measure sustained replay/release beyond the current ten-pass protocol
and investigate remaining encode/decode/transfer pauses and browser working sets
within the current profile before admitting more history. Long-file streaming, larger operation counts,
other rates/channels and Native recall remain outside this checkpoint. Keep the
current bounds until platform-specific working-set and interaction measurements
justify changing them.
