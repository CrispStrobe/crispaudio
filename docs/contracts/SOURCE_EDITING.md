# Source editor, restoration and saved effects — implementation contracts

Binding rules for Source Editor audition/utilities/restoration, saved-effect recall/masks, operation journals, Apply ownership. Read before changing that code.
Moved verbatim from CLAUDE.md on 2026-11-23; version numbers mark when each
contract was introduced. User-facing guides live in the other docs/ files.

## Source audition (0.13.28)

`SourceAudition` replaces equal-size source buffers at the concatenated selection
clock, crossfading for 10 ms. Every fading voice is explicitly anchored and reramped
on rapid switches; do not rely on cancelAndHoldAtTime alone for static gain (actual
Chrome PCM caught a dip). At most eight fading voices plus the active voice remain.
SourceEditor lazily caches its audition buffer; opening/redrawing does not duplicate
PCM. Original/Preview, normalization-target updates, Reset and loop toggles keep
playing. Range/channel edits, source replacement, recording, timeline playback,
Apply and close stop/release audition. RAF moves an overlay cursor without repainting
the full waveform; mapping uses the normalized joined ranges. Native source helpers
still render offline; only completed preview results replace the playing buffer.
No new true live native FX graph or loudness matching. Browser qualification:
`scripts/test-source-audition.mjs`; existing source-editor regression uses explicit
Original/Preview choices and muted Chrome. No new physical listening acceptance.

## Source utilities and click repair (0.13.29)

`sourceRepair.ts` supplies static polarity inversion, stereo swap/dual-mono/copy and
manual cubic gap interpolation. Keep channels/sample length and untouched samples
identical. Stereo tools require two channels and channel=-1; invert/repair respect
the selected channel(s). Every repair gap is <= floor(sampleRate*.001) samples with
two clean samples either side and between gaps; validate the whole request before
copying/processing. Slopes are limited and output clamped to clean anchor levels.
No invented spectral/declipping/click-detection claims. Repair quality evidence is
synthetic, not physical/varied-material acceptance. Utility previews share existing
source Apply/retained-original/Undo logic, and replace the current draft. The compact
section has one dropdown, wand, (i), and conditional repair-focus icon. SourceEditor
now draws connected samples and dots when zoomed closely (old zero-length min/max
lines vanished). Browser regression `scripts/test-source-repair.mjs` uses real temp
float WAV files through a fixture Tauri bridge; this is not a new production storage
implementation or physical listening test.

Repair-mode audition adds 100 ms each side and merges listening windows; repair
and saved operation ranges remain exact. The buffer cache keys context mode, and
entering/leaving repair mode stops audition before changing its window length.
Original/Preview then use identical context buffers, preserving their audition clock.

## Source restoration (0.13.30)

`sourceRestoration.ts` provides pure offline DSP; `runSourceRestoration` validates
budgets before copying/transferring PCM to one dedicated module worker per request.
Terminate on completion/error/abort. Limits: 32 MiB window, 8 channels, 8–192 kHz,
30 s selected and 120 s accumulated de-hum context. De-hum uses forward/backward
RBJ notches with 2 s source padding and 5 ms internal transitions. Spectral mode
uses 2048-point Hann STFT/OLA, normalized window weights, two-bin soft band edges
and internal transitions, writing only selected samples. Declip uses unclamped
cubic reconstruction of same-polarity flat hard-clipped runs of 2 samples to 2 ms with two clean
neighbours, rejects unsuitable estimates/long plateaus, and reports repaired/skipped
counts. Do not market this as full spectral healing or a universal declipper.

`SourceRestoration` has compact controls, advanced de-hum settings collapsed,
worker cancellation/stale source/selection/settings/record/project guards, and a
prepare-again indicator. SpectrogramDisplay optionally drags a frequency band;
numeric bounds remain the precise/touch/keyboard alternative. SourceEditor shares
a preview generation guard with native source helpers: only the newest requested
preview can install. Range/channel edits and Reset invalidate pending previews.

Source-edit operations retain numeric `parameters` alongside their derived PCM.
Clip ceiling is stored in dBFS but shown as percent of full scale to allow exact
50%/100% entry. Monitoring is a separate GainNode and dB control shared by A/B;
sourceAuditionHeadroom and preview peak checks lower hot monitoring, never saved
PCM. The monitor is released on stop, natural end, source/record/timeline changes,
errors and unmount; gain changes do not rebuild the source buffer. Auto headroom
is sample-peak based, not true-peak limiting or automatic loudness matching.

`scripts/test-source-restoration.mjs` exercises real workers, synthetic quality,
temporary float WAV fixture-bridge persistence, reopen/render, Undo/Redo, headroom,
manual A/B gain and cancellation. One worker dispatch is delayed ONLY by the test
fixture to deterministically prove newer Normalize supersedes an older request.
Other processing/cancel tests use real worker timing. Codec workers are persistent
by design; termination assertions filter restoration workers. No physical listening
or actual native plug-in DSP qualification is added. See docs/RESTORATION.md.

Integer-PCM full-scale plateaus are accepted within a small ceiling tolerance;
non-flat ordinary peaks and isolated single-sample candidates are skipped.

## Restoration qualification (0.13.31)

`node scripts/qualify-source-restoration.mjs` runs nonstationary synthetic DSP
fixtures without audio hardware or network media. It owns an isolated temporary
Vite cache; do not share optimizer caches with a running app dev server. Spectral
restoration uses a log1p frequency axis including DC; rendering, overlays and
pointers share frequencyAxis helpers. Other spectrograms retain linear defaults.
Keep real-recording/listening and native-input/cue qualification separate.

## Saved source-effect recipes (0.13.64)

Use `sourcePluginRecallPlan` and `commitSourcePluginRecall` for explicit saved-FX
editing. Render the complete retained original processing window before trimming;
keep the edited clip's source offset inside the full derived buffer. Replace the
saved operation instead of appending it to processed PCM. Other clips and original
assets must retain their references. A fresh source-rate pass need not reproduce
legacy file-rate or real-time/loop history byte for byte.

Mixed operation journals and retimed cases stay gated until their coordinate
windows and replay are implemented. Do not silently omit previous edits. Use the
owned source helper pass and conversion transaction for staging/protect/publication;
retain files if publication may already have begun. Snapshot memory and Native
admission remain separate from the Rendered recall slice. See the current handoff
for acceptance evidence and the next scoped work.

Before recalled Render/audition, stop and await the arrangement's native close
barrier through TimelineEngineContext. Recheck cancellation/ownership after that
await before stopping a source owner, so a late acknowledgement cannot stop the
replacement editor's audition.

## Saved-effect masks (0.13.65)

`prepareSourcePluginRecall` validates/copies the edited channel/ranges into its
prepared result. Apply persists that exact mask together with the recipe, rather
than consulting current UI state. Removing an old range restores dry original PCM.
All helper input remains the full original processing window; never crop a pass to
the new mask and lose effect history. Numeric drafts clear prepared audio. Keep
advanced mask controls collapsed and sample coordinates explicit. Mixed journal
replay remains gated until per-operation windows/crops/rates have safe provenance.

## Source operation coordinates (0.13.66)

Ordinary SourceEditor Apply calls `appendSourceEdit` BEFORE encoding/persisting PCM.
New complete histories carry journal v1 decoded sampleRate/channels and per-operation
original-source `window.start/frames`; ranges remain local to their own window.
Crop only between operations and never rewrite earlier windows. Offset is the last
window's exact sample origin in seconds. `validateSourceJournalAudio` runs through
the shared project/recovery validation path, including comp/frozen originals.
Reversible retime validates the retained pre-retime derivative; later destructive
retime processing and truncation drop completeness. Do not infer legacy provenance.
The marker establishes coordinates, not processor validity, historical DSP rate,
byte parity or mixed replay admission. See docs/SOURCE_EDIT_JOURNALS.md.

## Ordered saved-effect replay (0.13.67)

`sourcePluginRecallPlan` admits verified mixed journals only for explicitly known
processors, <=8 operations/30-second first window, decoded 44.1/48-kHz mono/stereo
and the PCM estimate. `SourcePluginRecallRender` processes the first original window
fully, crops preceding output into the next window and restores each saved plug-in
base. Replace only the chosen recipe/mask; never skip unsupported operations or
seed another edit from processed output/transient helper state.

`plan.frames/input/selectionVisible` describe the selected effect's processing
window; `outputFrames/displayInput/visible` describe the final derivative. Range
controls use the former; waveform/audition/owned Apply use the latter. Mixed
waveforms show all output channels, because later utilities can move an earlier
single-channel effect. Map mask overlays by original sample origins. Keep the
root epoch state/ref sticky across operation switches, plus close/join-before-helper
ownership ordering. Basic/channel utilities use disposable workers with owned
copied inputs. Whole-window validation and dry-gap masking yield in bounded chunks;
cancellation terminates utility workers and discards late results. The marker
alone does not admit chains/restoration, arbitrary settings, legacy journals or
larger windows. Per the user's 19 October 2026 decision, legacy compatibility and
migration are not required: nobody depends on old development projects. Do not add
legacy migration or compatibility-only UI/tests. Target the current format, preserve
original media and active session/Undo assets, and reject unverifiable histories.
Next is ordinary source plug-in owned staging/publication. See the current handoff
and source editing guide.

## Ordinary source Apply ownership (0.13.68)

`SourceEditCommit.ts` owns ordinary draft publication: validate/copy PCM and capture
journal, encode/begin/write, protect, fresh check, one synchronous project/sources
publication, finish. Set publicationStarted BEFORE calling the store; subscribers
can throw after mutation. Unpublished owned files roll back; uncertain published
files stay retained for Undo/unsaved projects. No await between final check and
publication. SourceEditor subscribes to project/source-map/playback/recording during
Apply and latches abort through transient round trips; unmount aborts and duplicate
Apply is blocked. Keep subscriptions until finally. Preserve ordinary format support;
this is separate from recalled-effect admission. The following December checkpoint
adds ordinary external-effect input staging; real-window helper ownership remains
separate acceptance.

## Ordinary external-effect preview ownership — 12 December 2026

`SourcePluginEffects` passes the decoded visible clip window to
`SourcePluginPreview.ts`. Use the decoded sample clock, rounded visible start/length
and the editor's EOF clamp. Validate source rate/channel metadata against its
AudioBuffer. Never substitute a retained original file, cache its path as preview
input or publish temporary input with `persist_recording`.

`SourcePluginPass.ts` owns one serialized queue shared by ordinary previews,
saved-effect replay and automatic waveform snapshots, including across editor
replacement. Each caller retains its own admission policy. Ordinary previews keep
the native helper's mono/stereo, integer 8–192-kHz and <=120-second visible-window
scope; do not impose waveform/recall rate, PCM-budget or live-rack state/parameter
packet limits. The staging transaction has a 256 MiB file bound; the largest
admitted Float32 input WAV is 184,320,056 bytes. This is not a peak-memory bound.

After competing playback has closed, encode the complete decoded visible window
into an owned Float32 WAV. Invoke the helper at offset zero for its exact frame
count, from the restored base state and a copied parameter set. Apply channel/range
masks only after that full-window pass. Reported helper rate/frame count, the actual
WAV rate/frame/channel fields and decoded dimensions must agree with the input.
Check the header before `decodeAudioData`, which would otherwise resample a wrong
rate. Reject changed dimensions, nonfinite output or invalid latency; never repair
them by resampling, padding or truncation. Post-render state never seeds another pass.

Keep ownership until the helper and cleanup settle. Roll back owned input on every
exit and remove known helper output, including a late successful reply after abort.
Never collect retained original, project/Undo or unknown files. Ordinary preview
input is not protected/published; `SourceEditCommit` separately owns Apply.

Subscribe throughout a pass to project/source-map/playback/recording transitions;
abort remains latched even if state returns to its former identity before an await
completes. Parameter/selection changes, disabled state, unmount and explicit Cancel
also prevent stale publication. The parent playback barrier receives the pass's
signal and current-generation check; recheck after each await before stopping a
replacement owner or allocating PCM. Keep existing original, sibling, mask and
one-Undo semantics. Actual Mac helper/Wry/device/signed/mobile checks stay separate
from simulated browser/IPC qualification.

## Built-in processors in ordered replay — 13 December 2026

Admit current-format `chain`, `filter`, `dehum`, `spectral` and `declip` operations
within the existing mixed-history limits. Validate every operation before running
any helper: exact known payload keys, finite saved values, valid version-1 chain
stages and the active processor's normal range/context limits. Do not synthesize
missing settings or silently ignore conflicting recipes. Restoration stores seven
numeric UI settings; apply semantic limits to the active kind, since inactive
settings can legitimately be outside another kind's valid range.

Use the ordinary `renderSourceFilter` path for filters and chains. It joins selected
ranges, starts a fresh zero-lookahead graph and scatters once into a copy of the
saved window. Full-window filtering followed by a mask is a different operation
and must not replace this behavior. Preserve chain order and stage bypass states.
Use `runSourceRestoration` on the full saved window so de-hum's two-second context,
spectral overlap and declipping neighbours remain available before a later crop.
Keep output dimensions and all unselected samples/channels intact.

Check cancellation and exact finite PCM after every stage. A restoration worker is
terminated on abort; an already rendering OfflineAudioContext must settle before
its nodes can be disconnected, and its cancelled result must never reach the next
processor or publication. Propagate `restoration.noPeaks` for the whole replay if
an upstream edit removes suitable clipping plateaus. Do not skip the declipper,
change its saved threshold or publish a partial history.

Keep eight operations, a 30-second first window, 44.1/48-kHz mono/stereo and the
256 MiB PCM estimate. The estimate covers explicit sequential PCM/spectral scratch
allocations; it does not measure total process memory, retained source buffers,
garbage-collector retention or graph/plug-in internals. Larger windows/history
counts and Native recall require separate qualification. The existing final
protect-before-publication transaction remains the only Apply/Undo publication.

## Owned PCM during replay — 13 December 2026

Keep the ordinary `processSource` and `processSourceUtility` APIs nonmutating.
Only the disposable replay worker uses the owned variants, after requiring complete,
distinct transferred `ArrayBuffer` planes. The caller still copies retained input
before transfer. Reuse those worker planes for the result; read both stereo samples
before any cross-channel write, compute normalization statistics before mutation,
and preserve per-range DC/fade math. Validate the entire result before returning it.
Failure can discard owned worker input but must never detach or change an original.

`maskOwnedSourceReplayPcm` consumes the fresh helper output. Reject aliases of any
dry channel, repeated wet backing, partial/offset views and shared memory before
writing. Validate all wet PCM before restoring dry gaps or unselected channels;
invalid helper samples cannot be hidden by masking or a later crop. Canonicalize
valid overlapping ranges and copy only their dry complement in bounded chunks.
Cancellation may leave only disposable wet planes partially written; reject them.
Never consume a retained preview, source or shared result as owned wet input.

Filters fill Web Audio's input directly from the joined selections in bounded
chunks, without retaining a separate concatenated PCM window during rendering.
Keep the existing selection, output-copy, cancellation and graph-settlement rules.
All replay admission and allocation formulas remain conservative and unchanged.
Fewer explicit copies do not establish a total-memory ceiling or qualify larger
histories, real helper/Wry behavior or physical devices.

## Owned plug-in return buffers — 13 December 2026

After the owned helper file has passed its WAV header and clock checks,
`SourcePluginPass` may transfer its complete ordinary `ArrayBuffer` directly to
`decodeAudioData`. The read response is private to that pass and is not read again
after decode begins. Copy partial views and shared backing into an exact independent
buffer; never detach unrelated bytes.

The decoded `AudioBuffer` is private to the pass and is never played or shared.
Reuse its planes only when each has complete, distinct ordinary backing that does
not alias any dry channel. Other layouts keep the previous behavior through owned
copies; do not make a particular browser's backing layout an admission requirement.
Validate the shape and every decoded sample before any dry-gap restoration, including
all channels and samples outside the selected interval. Return independent complete
planes, preserve dry inputs, and restore only the dry prefix/suffix in bounded chunks.
Validation, fallback copies and masking use the existing cooperative checkpoint;
cancellation discards disposable output while retaining helper/file ownership until
cleanup settles. Apply and all preview, snapshot and replay limits stay unchanged.

## Owned plug-in input bytes — 13 December 2026

`encodeSourceChannelsWavBytes` copies retained PCM into independent ordinary
buffers, using the existing 65,536-frame/eight-millisecond cooperative checkpoint.
Capture the channel views and their lengths before yielding. Always copy retained
planes, including complete views, aliased channels and shared backing; never
transfer their buffers. Source samples remain immutable during the pass. Copying
shared backing does not promise an atomic snapshot of concurrent external writes.

The existing codec worker retains finite-sample validation and Float32 WAV math.
After encoding, recheck cancellation and require an ordinary `ArrayBuffer` with
the exact encoded length. Return that owned allocation directly. `SourcePluginPass`
checks its file budget before beginning a transaction and passes a `Uint8Array`
view to staging without a Blob snapshot or readback. Encoding failures or cancelled
copies must release the serialized queue without opening a native transaction.
Keep the existing ownership and cleanup rules once a transaction begins.

Blob-based source persistence and delivery APIs keep their existing behavior.
No admission formulas, source-history semantics or Apply/Undo publication change.
Removing explicit byte representations does not establish a browser memory limit
or qualify actual helper/Tauri IPC, Wry or larger histories.

## Filter and restoration staging — 13 December 2026

Capture source channel views and request settings before the first cooperative
yield. Filters retain their normalized joined ranges and a copied chain; restoration
retains copied ranges/settings and independently copies every retained PCM plane
before transfer. Caller array or control replacements must not change a request
already being prepared. Source samples remain immutable during the pass; copying
shared backing does not promise an atomic snapshot of concurrent external writes.

Restoration input copies use the existing 65,536-frame/eight-millisecond checkpoint
before constructing a worker. Cancellation during staging creates no worker and
never detaches retained input. Once constructed, the worker settles exactly once,
clears all handlers and terminates on success, explicit processor error, malformed
reply, message decoding error or abort. Preserve `restoration.noPeaks`; do not turn
failure into a successful partial result. Validate the returned dimensions and
report fields. The replay caller still scans the complete saved window, including
samples outside restoration's selected/context ranges, before another operation.

Filters validate the entire joined render before assembling independent output
planes. Copy only dry complements on selected channels and all unselected channels,
then scatter each rendered sample once. Preserve canonical join order, exact dry
samples, signed zero, finite headroom and current graph math. Do not return or mutate
retained source buffers. Graph construction failure disconnects every node already
created, including the offline source; cancellation during an active render still
waits for `startRendering` to settle before disconnecting its nodes.

Keep ordinary processor and saved-replay admission formulas unchanged. Fewer dry
sample writes and cooperative copying do not establish lower browser working sets,
a wall-clock cancellation bound, actual helper/Wry acceptance or larger histories.
