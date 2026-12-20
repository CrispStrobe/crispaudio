# Audio workstation roadmap

Accepted 19 October 2026. Work proceeds in the order below. This is the remaining
product scope, not a claim that the features or platform checks are complete.
Use [WORK_HANDOFF.md](WORK_HANDOFF.md) for the current source checkpoint and
[DAW_GAP_ANALYSIS.md](DAW_GAP_ANALYSIS.md) for the comparison with other editors.

CrispAudio owns recording, audio editing/restoration, mixing, delivery, sound
for video and procedural DSP/music-theory sound beds (no model weights).
Composition, instruments and sequencing belong to CometBeat. ASR/TTS creation
belongs to CrisperWeaver; future permissive model-based audio generation is
gated in CrispASR. Imported audio and timed transcripts remain editable. Preserve the compact interface: direct controls for common jobs;
context/desktop menus and collapsed sections for advanced settings; equivalent
reachable touch actions and accessible numeric entry.

**13 December 2026 processor-staging checkpoint:** filters and restoration capture
their request before yielding. Filters avoid overwriting a full dry copy and clean
up partial graph construction; restoration copies retained input cooperatively
before starting a worker and settles malformed/error/cancelled replies exactly
once. [Paired measurements](SOURCE_REPLAY_MEASUREMENTS.md#filter-and-restoration-staging--13-december-2026)
retain exact audio and ownership while recording mixed memory/timing observations.
Ordinary processing and saved-replay admission stay unchanged. Next: whole-window
validation/transfer attribution, longer-session reference release and actual Mac
helper/Tauri IPC/Wry qualification.

**13 December 2026 plug-in input checkpoint:** source previews, waveform snapshots
and saved-effect replay stage the codec's owned Float32 WAV without a Blob
snapshot/readback. Retained PCM is copied cooperatively into independent worker
inputs, with cancellation before any native transaction. The
[paired measurements](SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-input-checkpoint--13-december-2026)
check exact audio and ownership while keeping sampled working sets separate from
explicit allocation changes. Existing admission stays unchanged. Next: validation/
filter costs, longer-session reference release and actual Mac helper/Wry acceptance.

**13 December 2026 plug-in return checkpoint:** source previews, waveform snapshots
and saved-effect replay reuse private encoded/decoded output buffers when their
ownership permits it. Other layouts keep independent copies; whole-window finite
validation precedes dry-gap restoration. The
[paired sustained measurements](SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-return-checkpoint--13-december-2026)
retain exact PCM and mixed working-set/timing observations. All admission formulas
remain unchanged. Continue input encode/validation/filter measurements and actual
Mac helper/Wry acceptance before larger histories.

**13 December 2026 hosted sustained checkpoint:** the
[completed PR #98 source-replay measurement job](SOURCE_REPLAY_MEASUREMENTS.md#hosted-sustained-checkpoint--13-december-2026)
passes ten replays per near-limit workload, the ordinary 16-profile matrix and
24 cancellations; all nine CI jobs passed before merge `5e9dbd2`.
[Archived evidence](evidence/source-replay-sustained/summary.json)
preserves cycle-level memory, PCM hashes, temporary ownership and CPU attribution.
Baseline/current production sources are identical; their differences are repeat
observations. Short quiet intervals and separate forced-GC samples do not establish
long-session memory behavior or native acceptance. Keep the existing admission;
investigate remaining validation/copy costs and working-set trends, then actual
Mac helpers/Tauri IPC and Wry before expanding the profile.

**13 December 2026 owned-PCM checkpoint:** saved-effect replay reuses transferred
utility buffers, fills filter input directly and restores dry masks in fresh helper
outputs. Retained originals and ordinary nonmutating utility APIs stay intact.
[Measurements](SOURCE_REPLAY_MEASUREMENTS.md#owned-pcm-checkpoint--13-december-2026)
compare two baseline/candidate near-limit runs and all admitted profiles, including
audio hashes and cancellation. The existing admission formulas remain unchanged.
The hosted checkpoint above extends the repeated replay/release measurements;
remaining validation/copy and transfer costs need investigation, while
actual Mac helper/Wry measurements and any larger-history admission remain separate.
[Current handoff](WORK_HANDOFF.md#owned-pcm-during-replay--13-december-2026-checkpoint).

**13 December 2026 responsiveness checkpoint:** basic and channel utilities in
saved-effect replay use disposable cancellable workers. Complete-window validation
and masking yield in bounded chunks while preserving exact PCM and owned originals.
[The measurement matrix](SOURCE_REPLAY_MEASUREMENTS.md) compares one-second and
30-second eight-operation histories at both admitted rates/channel counts, with
sampled Linux Chromium working sets, heartbeat delays, repeatability, cancellation
and release. The existing admission limits remain. Use actual Mac helper and Wry
measurements before expanding the profile or claiming device-specific limits.
[Recorded evidence](evidence/source-replay/summary.json) passes all 16 profiles
and 24 cancellations with complete process coverage. The local comparison shows
improved utility cancellation scheduling alongside higher repeated working sets
and slower throughput. The owned-PCM checkpoint above removes duplicate scratch;
keep measured sustained and platform qualification ahead of increased admission.
[Current handoff](WORK_HANDOFF.md#replay-responsiveness-and-memory--13-december-2026-checkpoint).

**13 December 2026 processor checkpoint:** [saved-effect replay](SOURCE_EDITING.md#edit-an-effect-within-a-mixed-history)
also admits built-in chains, filters, de-hum, spectral attenuation and short-peak
declipping. Validate saved settings before helpers start; preserve joined filter
selections, restoration context and each crop. Cancelled or failed stages cannot
publish partial history. Apply keeps other recipes, originals, siblings and one
Undo/Redo through portable reopen. The existing eight-operation, 30-second,
mono/stereo 44.1/48-kHz profile remains. Larger histories need measured memory and
responsiveness; additional Native admission and real-device acceptance stay open.
[Current handoff](WORK_HANDOFF.md#built-in-processors-in-ordered-replay--13-december-2026-checkpoint).

**12 December 2026 source checkpoint:** [ordinary external-effect previews](SOURCE_EDITING.md#rendered-external-effect-preview)
now stage the exact decoded visible clip through owned temporary files. They share
a queue with waveform snapshots and saved-effect replay, retain the native helper's
mono/stereo integer 8–192-kHz and 120-second scope, and verify exact rate/frame/channel
returns before decode. Temporary inputs and helper outputs are cleaned on completion,
failure or cancellation. The 256 MiB file limit is not a peak-memory measurement.
Real Mac helpers, Wry permissions and physical/signed/mobile checks remain separate.
The following day's checkpoint above adds current-format chain/filter/restoration
replay. Measured larger-history memory/responsiveness remains open. No legacy
migration is planned. [Preview handoff](WORK_HANDOFF.md#owned-ordinary-effect-previews--12-december-2026-checkpoint).

Source progress **0.13.68** makes ordinary Source Editor Apply transactional:
protect derived audio before one publication, roll back unpublished failures and
stale/closed operations, preserve originals/siblings/Undo. The December checkpoint
adds the ordinary preview input stage; real-window helper ownership remains open.

Source progress **0.13.67** adds bounded ordered replay for verified mixed source
histories: saved external effects plus basic audio/channel tools, explicit effect
selection, per-operation windows and one owned replacement/Undo. Initial limits are
eight operations, a 30-second first window and 44.1/48-kHz mono/stereo within the PCM
budget. Unverified/retimed and chain/restoration histories stay gated. Ordinary
source-preview staging follows in the December checkpoint; deliberate admission
expansions and the remaining workstation/platform phases stay open. Per the user’s 19 October decision, legacy
format compatibility and migration are not required: nobody depends on older
development projects. Original media and active session/Undo assets stay protected.

Source progress **0.13.66** captures complete window coordinates for new source
operation histories and validates retained PCM on save/reopen/recovery. Later trims
preserve earlier full windows. This is mixed-replay groundwork; processor replay,
selection and qualification remain open, and insufficient legacy histories stay
gated. [Contract](SOURCE_EDIT_JOURNALS.md), [current handoff](WORK_HANDOFF.md).

Source progress **0.13.65** adds editable masks for the saved single-effect slice:
exact/disjoint sample ranges, all/individual channels and saved/clip/full-window
presets. Full-window original rendering, outside dry PCM, one Undo/Redo and portable
reopen remain the contract. Mixed replay still needs explicit operation-window
provenance; Native recall/admission and the rest of the workstation roadmap remain
open. See the current handoff for scoped acceptance criteria.

Source checkpoint **0.13.64** adds a first saved-effect recall slice: a single
plug-in operation reprocesses the retained original full window, with Rendered
preview, trimmed history, one Undo/Redo and owned file publication. Mixed journals,
new range/channel editing and retimed clips remain gated until replay and coordinate
mapping are defined. Other native admission expansions remain separate. Continue
from the current handoff; this does not complete the workstation roadmap.

Source checkpoint **0.13.63** adds automatic bounded native FX waveform snapshots
without restarting the running graph. These are fresh source-rate renders, separate
from instantaneous 48-kHz output, analysis and Apply. Next independent source work
is original-based recipe recall; format/channel/range expansion still needs its
own evidence. See the current handoff for ordered acceptance criteria.

## 1. Native runtime acceptance

Source .58 qualifies real-Wry snapshot IPC/events; .59 qualifies actual commands
with native worker/DSP through MockRuntime. These are separate results. Full Wry
playback/product integration and physical checks remain open; independent source
editing work can continue meanwhile.

- Qualify actual Wry/WebKit raw snapshot IPC, argument rejection, cross-window
  ownership, window destruction and app exit using an isolated debug executable.
  Keep the installed app and the recording preview sessions intact.
- Qualify combined real command ownership and production DSP with an explicit
  test-only null sink and hardware tripwires. Existing mock IPC and UI/Rust bridge
  runs remain separate evidence until this combined path is tested.
- Finish physical N5: listening, capture/placement, device changes/disconnect,
  helper loss, sleep/resume, sustained load, actual interfaces and platform builds.
  Built-in compatible recording works; that does not qualify every native path.

Acceptance: no stale owner can publish/use a snapshot; close waits for admitted
workers, releases resources and reports faults. Separate software, WebKit,
signed/sandboxed and physical evidence. Keep Rendered default and Native opt-in
until the relevant admission paths are qualified. Physical checks do not block
independent software work; do not repeat an unanswered recording question.

## 2. Complete source-effect editing

- Whole mono/stereo 48 kHz audition is admitted in 0.13.60; one contiguous
  selection follows in 0.13.61, and 44.1 kHz in 0.13.62. Broaden further rate/
  multiple-range/channel cases, with state, latency, first-pass, loop and Apply parity
  tests before enabling each case. Keep arbitrary unsupported formats rejected.
- Add bounded effect-aware native waveform snapshots with stale-generation
  rejection. Distinguish source/processed snapshots from instantaneous monitor
  output and track/bus/master scope. Preserve responsive sliders/playback.
- Current-format ordered replay now includes built-in chains, filters and
  restoration, with saved parameters, full earlier windows and later crops checked
  in the existing bounded profile. Qualify larger histories with measured memory
  and responsiveness before admission; the Linux Chromium matrix now measures the
  existing upper bound. Additional processors and platforms need their own checks.
- Broaden useful effect chains and live parameters; reduce unnecessary restarts.

Acceptance: position-preserving Original/Processed comparison, monitor gain excluded
from Apply, correct restored state and effect tails, retained originals, one Undo,
reopen/Redo, bounded memory and cancellation. Include desktop and narrow/touch UX.

## 3. Large recordings and sessions

- Measure current decode/resident memory, waveform generation, seek preparation,
  edit time, dropout behavior and project reopen on representative sessions.
  Define explicit memory/seek budgets before redesigning the engine.
- Implement disk-backed/paged PCM access and bounded read-ahead rather than
  loading every source into GUI memory. Own cancellation and file access per job.
- Build multiresolution waveform caches with source/content identity, invalidation,
  bounded disk use, missing/corrupt cache recovery and background prioritization.
- Extend native snapshots and freeze beyond current bounds only with streaming
  ownership and measured guarantees. Preserve sample positions and FX history.

Acceptance: long-source fixture plus multitrack audio/video session; published
memory/seek results, deterministic output/edits, responsive cancellation and reopen.
Keep generated fixtures temporary and bounded; no large committed media or second
build/toolchain cache. Sparse/synthetic measurements are not listening evidence.

## 4. Monitoring, routing and plug-ins

- App-local output selection; explicit input-channel maps; independent headphone/
  backing mixes; lower input monitoring delay with reported buffer/plug-in latency.
- Listen before/after fader, dim/mono and feedback-safe cue routing. Preserve dry
  takes; make wet-capture choices explicit and latency-correct.
- Custom Mac plug-in windows, state/preset roundtrip, missing/crashed plug-in
  recovery and broader commercial plug-in qualification.
- Broader live automation and reliable compensation across supported clips,
  tracks, sends, buses, sidechains and changing plug-in latency. Existing routing,
  compensation and automation are partial foundations, not missing wholesale.

Acceptance: rendered/live agreement, no double delay/processing, window/helper
cleanup, owned devices, independent cue levels and dry capture surviving cue faults.
Use software fixtures first; external hardware and each platform need separate checks.

## 5. Session efficiency and delivery

The [timeline interchange roadmap](TIMELINE_INTERCHANGE.md) extends this phase
with IX-00–12. [Delivery](DELIVERY.md#final-cut-pro-7-xml) reviews OTIO,
xmeml and [modern FCPXML](DELIVERY.md#modern-final-cut-pro-xml), relinks
selected media and adds tracks in one Undo step. The
[independent checks](TIMELINE_INTERCHANGE.md#verification-matrix) cover
basic xmeml dissolves, Premiere source ticks, FCPXML connected lanes and
sample-level timing. [IX-09a](DELIVERY.md#editable-audio-levels) adds
reviewed gains, fades and OTIO track envelopes.
[IX-09b](DELIVERY.md#aaf-levels-and-fades) adds native AAF clip and track
gain with independent and combined faders. Eighteen Chromium stereo
renders cover both XML, both OTIO and both processed AAF profiles at three rates.
Compare real editor returns against the generated
slate and stereo reference.
[IX-09c](DELIVERY.md#constant-speed-otio-audio) adds reversible constant
speed for individual OTIO audio cuts. Check pitch and trim in the target
editor. Picture retiming and ramps remain open.
[IX-08b/e](DELIVERY.md#single-file-otioz-audio) exchanges audio-only
OTIOZ packages up to 64 MiB. Review each complete recording before
export and import. The default includes rendered speed changes. Verified
originals with editable speed are optional. Packed and loose OTIO mixes
matched sample for sample in both schemas at three sample rates.

[CMX 3600](DELIVERY.md#cmx-3600-picture-edls) adds explicit EDL frame
rates, reel mapping and a single picture lane. Selected nested FCPXML
containers flatten to cuts. [Synchronized clips and camera switches](DELIVERY.md#synchronized-clips-and-camera-angles)
retain the selected recordings and report the visible source hierarchy
before Apply. A [hierarchy return](DELIVERY.md#returning-the-original-final-cut-hierarchy)
preserves shared compounds and switchable angles for matching edits.
Verify continuous recorder audio across switches in the
source editor. [Linked PCM AAF](DELIVERY.md#linked-pcm-aaf)
supports whole-file links and [native handle consolidation](DELIVERY.md#trimmed-aaf-packages)
with preview, cancellation and verified publication. [Embedded PCM](DELIVERY.md#embedded-pcm-and-split-mono)
adds portable AAFs, extraction to numbered WAVs, stereo selection and
split mono. Both trimmed modes preserve sample-based file origins.
[Streaming AAF](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions) admits
8 GiB of aggregate PCM with standard WAV limits per recording. Link the
verified extracted WAVs for editing. [Selective AAF delivery](DELIVERY.md#render-affected-audio-for-aaf)
keeps a second editable composition with full source handles.
[Collect originals](DELIVERY.md#portable-edit-packages) shares complete
media across linked AAF, OTIO and FCPXML, checks SHA-256 and recreates
the edits after relocation without duplicating the media.
[Independent AAF checks](AAF_LIBRARY_EVALUATION.md) cover three binary
implementations. Delivery also includes [ALE logging](DELIVERY.md#avid-ale-media-logs)
and [Premiere cut review](DELIVERY.md#review-premiere-cuts) with optional
recursive expansion of eligible child timelines. Render references remain
available for nests and stills. [Selective XML and loose OTIO](DELIVERY.md#render-affected-audio-for-xml-and-loose-otio)
share full recordings between separate processed and editable timelines.
Keep real DAW and editor returns, desktop picker and relocation checks,
OMF 2, native keyframes and pan mapping open.

- Searchable local file/region browser with cancellable audition; portable session
  templates; project snapshots/version comparison and useful navigation.
- Reference-aware asset cleanup covering saved, unsaved, recovery and Undo/Redo
  ownership. Never infer unused from current project, file age or location alone.
- Extend existing bounded freeze/thaw to linked/grouped/ducked and bus workflows,
  streaming renders and frozen-package remapping. Keep sources/racks/tails intact.
- True-peak limiting, dither/noise-shaping choices and systematic resampling/
  stretch-quality checks; predictable region/stem delivery using existing exports.
- Define CometBeat stem/timing/marker roundtrips; keep word-preserving transcript
  export changes in CrisperWeaver when that is the missing side of the contract.

Acceptance: complete audio-only, recording/comping and video jobs through save,
linked/portable reopen, missing-media recovery and inspection of exported files.
No duplicate processing, lost originals, unsafe cleanup or mislabeled metering.

## 6. Restoration and recorded-audio timing

- Automatic click detection, conservative spectral healing/inpainting and hum
  drift tracking, with varied real recordings and audible A/B evaluation.
- Transient/warp markers, tempo maps and grouped timing edits for recorded audio.
  Define phase-coherent multichannel behavior before exposing group operations.

Acceptance: quantify improvement AND damage to wanted audio; keep cancellable
preview, retained originals and one-Undo Apply. Timing changes preserve deliberate
links to video, markers/transcripts and phase relationships. No new composition
or speech-generation environment is implied.

Every checkpoint updates its evidence, handoff and release status. Main-source CI
success does not mean an installed app, TestFlight build or Store release is current.
