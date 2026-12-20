# Engineering checkpoint and remaining work

### 20 December 2026 · Procedural sound beds for video

- Added `docs/SOUND_BEDS.md`, `src/lib/soundBedsPresets.json`, the TypeScript
  renderer (`src/lib/soundBeds.ts`), the native Rust renderer
  (`media/src/sound_beds.rs`) and the CLI `sound-bed` command.
- 24 curated presets use deterministic seeded DSP and music-theory rules
  (scales/modes, scale-degree chord progressions, arpeggio pools, rhythm
  modes, additive wavetables, delay, feedback reverb, fades and peak
  normalisation). No samples, models, network, NC/OpenRAIL weights or
  third-party runtime are used.
- Timeline → Tools → **Sound Beds…** previews and inserts a generated stereo
  source as a normal undoable track; desktop persists an owned float WAV.
- Validation: `cargo test ... sound_beds` (4 tests), new Vitest sound-bed suite
  (4 tests, 24 presets), `npx tsc --noEmit`. The native CLI rendered a 30 s
  `warm-teal` bed at about −16 LUFS / −5.8 dBFS true peak in ~0.15 s. The TS
  preview and Rust offline renderer share the catalog/music-theory rules but
  are independent oscillator/effect implementations, so parity is behavioural
  rather than bit-exact. Browser/long-run UI blocking and physical listening
  remain separate acceptance items.

### 13 December 2026 · Filter and restoration staging

- Filter and restoration requests capture channel views, selection and settings
  before yielding. Filters validate their complete joined output, copy only dry
  complements and scatter once into independent planes. Partial graph failures
  disconnect every constructed node. An active offline render still settles
  before cancellation can release its graph.
- Restoration now copies retained input cooperatively before constructing its
  worker. Abort, malformed output, message errors and normal replies settle once;
  private output dimensions and report fields are checked. Ordinary restoration
  keeps its existing rate/channel/window scope, and saved replay keeps the full
  post-stage finite scan. Read the
  [staging contract](contracts/SOURCE_EDITING.md#filter-and-restoration-staging--13-december-2026).
- Repeat `scripts/test-source-restoration.mjs` against an isolated Vite app server
  for ordinary restoration changes. The current fixture checks owned Apply and
  late-write rollback, successful stale-result suppression, cancellation before
  worker construction and separate real-worker message delivery/termination,
  exact dry PCM/reopen/Undo and German phone controls. Its base64 file bridge is
  test transport, separate from actual native IPC and performance measurements.
- The [paired browser measurements](SOURCE_REPLAY_MEASUREMENTS.md#filter-and-restoration-staging--13-december-2026)
  preserve exact PCM and temporary ownership, with mixed sampled working sets and
  heartbeat intervals. Keep all admission formulas. Continue whole-window
  validation/transfer profiling and longer-session reference-release checks;
  actual Mac helpers, Tauri IPC, Wry and physical/signed/mobile checks stay separate.

### 13 December 2026 · Owned plug-in input bytes

- Source helpers now stage the exact codec-owned Float32 WAV allocation, without
  wrapping it in a Blob and reading it back. Retained source planes still receive
  independent copies before worker transfer; copying yields at the existing
  cooperative checkpoints. Read the
  [input ownership contract](contracts/SOURCE_EDITING.md#owned-plug-in-input-bytes--13-december-2026)
  before changing channel snapshots, transfers or cancellation.
- The [paired browser comparison](SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-input-checkpoint--13-december-2026)
  checks retained inputs, repeated audio and temporary ownership against `5ae3daa`.
  The existing staging and processor exercises cover masks, Apply/Undo/Redo,
  portable reopen and stale results. Measurements remain synthetic-helper Linux
  Chromium observations, separate from actual Tauri IPC and native plug-in DSP.
- Preserve all current admission formulas. Continue validation/filter profiling
  and longer-session release checks; actual Mac helpers, Wry and physical/signed/
  mobile qualification remain separate. Existing Blob persistence/export APIs
  keep their behavior.

### 13 December 2026 · Owned plug-in return buffers

- The shared source plug-in pass consumes its private WAV read buffer after
  validating the actual file clock and reuses safe decoded channel planes.
  Other buffer layouts receive independent copies. Read the
  [ownership contract](contracts/SOURCE_EDITING.md#owned-plug-in-return-buffers--13-december-2026)
  before changing detachment, aliases, validation or dry-gap restoration.
- [The comparison](SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-return-checkpoint--13-december-2026)
  records unchanged near-limit PCM through ten passes per workload. Removed
  allocations do not predict working-set changes: the candidate utility heartbeat
  maximum and final processor quiet working set are higher in this paired run.
  Retain sampled observations separately from correctness and ownership results.
- Keep all current preview, waveform and replay limits. Continue measuring input
  encode copies, validation/filter work and longer-session release; actual Mac
  helpers/Tauri IPC, Wry and physical acceptance remain separate work.

### 13 December 2026 · Hosted sustained source replay

- [PR #98's hosted source-replay job](SOURCE_REPLAY_MEASUREMENTS.md#hosted-sustained-checkpoint--13-december-2026)
  completes four extra two-pass cycles per 48-kHz stereo / 30-second workload,
  ten successful passes including the initial pair. The ordinary 16-profile
  matrix and all 24 cancellations pass. PCM hashes, retained inputs, six-process
  coverage and zero temporary ownership are verified in the
  [archived reports](evidence/source-replay-sustained/summary.json). All nine CI
  jobs passed before merge `5e9dbd2`.
- Baseline/current production content is identical. Their different timings and
  working sets are repeat observations. Current extra-cycle peak PSS is
  562.5 MiB for utilities and 599.6 MiB for processors; quiet ending PSS remains
  above idle, and forced-GC diagnostics remain separate. This short protocol
  does not establish a leak result, a memory ceiling or native platform acceptance.
- Keep eight operations and 30 seconds. Investigate remaining validation/copy
  work and working-set trends using the separate CPU profiles, then qualify actual
  Mac helpers/Tauri IPC and Wry before any profile expansion. Continue the
  accepted Native and workstation phases with original assets intact.

### 13 December 2026 · Owned PCM during replay

- Saved-effect replay removes duplicate worker results, concatenated filter input
  staging and a separate plug-in mask output. Read the
  [checkpoint](#owned-pcm-during-replay--13-december-2026-checkpoint)
  before changing exclusive PCM ownership, masks or filter copies.
- [Matching measurements](SOURCE_REPLAY_MEASUREMENTS.md#owned-pcm-checkpoint--13-december-2026)
  retain two baseline/candidate runs and the full admitted matrix. PCM hashes,
  process coverage, retained originals and temporary ownership are checked.
  Browser collection timing still affects observed working sets.
- Keep eight operations and 30 seconds. The hosted sustained checkpoint above
  extends the two-pass measurements. Remaining copy/transfer work, actual Mac
  helpers/Wry and separately justified admission remain open.

### 13 December 2026 · Replay responsiveness and memory

- Basic audio and channel utilities now run in disposable workers. Copies and
  complete-window validation yield between bounded chunks; cancelling cannot
  detach retained originals or publish a partial history. Read the
  [checkpoint](#replay-responsiveness-and-memory--13-december-2026-checkpoint)
  before changing worker ownership, admission or the measurement fixtures.
- [The recorded matrix](SOURCE_REPLAY_MEASUREMENTS.md) passes 16 profiles and
  24 cancellations with complete browser/renderer coverage. CI retains raw RSS/PSS, timer-gap,
  repeatability, cancellation and release observations, with a matching PR-base
  comparison. Sampled Linux browser evidence does not establish a total-memory
  ceiling or actual Mac helper/Wry/device performance.
- Keep eight operations and 30 seconds until a separately measured expansion.
  Utility cancellation scheduling improves, but the matching local comparison
  has higher repeated working sets and slower throughput. The subsequent owned-PCM
  checkpoints above remove redundant copies and record the short sustained protocol.
  Continue the accepted Native and workstation phases with original assets intact.

### 13 December 2026 · Built-in processors in saved-effect replay

- **Edit saved effect** now accepts verified current-format chains, filters,
  de-hum, spectral attenuation and short-peak declipping alongside external
  effects and the existing utility operations. Read the
  [checkpoint](#built-in-processors-in-ordered-replay--13-december-2026-checkpoint)
  before changing replay admission or processing order.
- Repeat [the browser exercise](../scripts/test-source-processor-replay.mjs)
  after edits to graph history, worker context, crop coordinates, persistence or
  cancellation. It uses real Web Audio and restoration workers with synthetic
  external-effect IPC. Qualify actual Mac helpers, Wry grants and listening
  separately.
- The following responsiveness checkpoint above measures the existing upper bound.
  Additional processor/Native admission and the accepted workstation phases remain.
  Keep the existing limits until measurements justify a separate expansion.

### 12 December 2026 · Owned ordinary source-effect previews

- Ordinary external-effect previews now stage the decoded visible clip and share
  one queued owner with waveform snapshots and saved-effect replay. The retained
  file's rate/path cannot change the preview input. Read the
  [checkpoint](#owned-ordinary-effect-previews--12-december-2026-checkpoint) before
  changing this path.
- Repeat the [browser staging exercise](../scripts/test-source-plugin-staging.mjs)
  for generated and file-associated audio, trims/masks, held owner close and stale
  helper replies. Check real Mac helpers and Wry file permissions separately.
- The 13 December checkpoint above adds current-format chain/filter/restoration
  replay. Larger-history working sets remain open. Keep physical/signed/mobile
  acceptance separate; legacy migration remains out of scope.

### 12 December 2026 · Reverse speeds and explicit picture interpretation

- IX-09g.8 extends IX-09g.7 to reverse speeds from 0.25× through 4× on
  the eight matching picture clocks.
  Repeat the [reverse exercise](OTIO_PICTURE_SPEED.md#reverse-a-picture-interval)
  with each source editor. Record whether its OTIO source start names the
  first displayed frame or the lowest selected camera frame. An unmarked
  file requires a choice; do not infer it from a successful self round trip.
  Confirm the displayed first and last frames against the source editor.
  At 2× reverse, a selected interval of camera frames 100–115 produces
  115, 113, 111, 109, 107, 105, 103 and 101. Review must show 115 → 101,
  with 16 input and eight output frames. Check repeated frames at 0.25×,
  skipped frames at 4× and the 0.75× and 1.5× alignment rules.
- Trim different aligned amounts from each side, split, save and reopen. Compare
  the silent MP4 with both editable schemas. Keep the separate microphone
  pulse at its original sample. Verify that changing the convention clears
  selected media and render approval, and Cancel or a project change
  discards the pending interpretation.
- The native reverse path checks constant decoded dimensions and admits
  a conservative 256 MiB frame buffer. Repeat the 1080p 32/33-input-frame
  boundary on desktop. At 0.25×, 32 input frames can produce 128 output
  frames; at 4× they produce eight. A faster rate must not admit an input
  interval that exceeds the buffer estimate. This is not a process memory
  measurement. Larger reverse intervals, speeds outside this range, physical
  playback and actual receiving editor interpretation remain open.

### 12 December 2026 · Late camera cuts

- Repeat the [picture checks](OTIO_PICTURE_SPEED.md#repeat-the-synchronization-check).
  On desktop, use a long constant-rate recording with visible frame numbers
  and a separate microphone pulse. Verify the scan count in review. Cancel
  during a late cut, check that the timeline is unchanged and retry.
  Compare the MP4 and both editable OTIO versions after reopening. Record
  the camera format, drive, platform, scan time and receiving editor version.
  The generated slates do not measure performance on production footage.

### 12 December 2026 · OTIO freeze frames

- Repeat the [picture checks](OTIO_PICTURE_SPEED.md#repeat-the-synchronization-check).
  On desktop, import the last camera frame held for eight frames.
  Trim three frames from the left and two from the right. Split on
  the next frame, save and reopen. Compare the default MP4 return and
  both editable OTIO schemas in a receiving editor. Check that both cuts
  still show the last camera frame and the microphone pulse stays put.
  Record the editor version and whether it accepted the hold at EOF.
  In a separate copy, use **Review original timing** on one half and
  confirm it restores exactly one frame. Repeat at 29.97 and 59.94 fps.

### 12 December 2026 · Editable OTIO after reopening

- Import a speed edit and save the project. Restart the desktop app,
  reopen and check both loose schemas with editable speed enabled.
  Split on aligned frames and check both halves against the camera.
  Using disposable fixtures, replace the original or its MP4 with a
  same-size file. Confirm editable review stops and the rendered edit
  remains selectable. Cancel a long check and repeat. Compare native
  desktop path handling on macOS and Windows, including bookmarks.
  The Chromium harness simulates the desktop bridge.

### 12 December 2026 · OMF 2 test files

- Repeat the [OMF 2 checks](OMF_QUALIFICATION.md) when changing the Craft
  revision. Import the linked and embedded files separately in a DAW.
  Check the gap and final one-sample cut, compare each channel with the
  reference WAV and record any timecode padding. Retain an independent
  return for the next reader comparison. Application support remains open.

### 12 December 2026 · OTIO picture speed and subtitle delivery

- Repeat the [slate and microphone test](OTIO_PICTURE_SPEED.md#repeat-the-synchronization-check).
  For IX-09g.3 use all eight rates. At 29.97 and 59.94 fps check all
  five pulse phases and the very last camera frame. Try a 30 fps
  project with a 30000/1001 edit. Confirm that review blocks picture
  rendering, offers audio-only import for mixed edits and allows a
  fresh import after choosing 29.97 fps.
  In a receiving editor, compare the silent MP4 and the camera reference
  for each speed. Inspect the last four held frames at 0.25× and the
  two-sided 1.5× trim. Compare the 48 kHz peaks before and after return.
  Move the camera file and reopen the project. Check the new camera path
  when retiming again and the rendered export after reopening.
- Repeat the subtitle exports in the transcript, caption editor, queue
  and FCPXML review. Compare frame 12 at 24000/1001 fps, a clipped
  range and literal markup. Check that cancelling or closing a pending
  import preserves the existing language and all its cues.

### 12 December 2026 · Multilingual FCPXML review

- Repeat the [role and sidecar checks](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings).
  In Final Cut use two simultaneous language roles, a nonzero sequence
  timecode and a cue crossing a cut. Export each language through a fresh
  project, edit one cue and reopen the XML. Verify language assignment,
  caption placement, line breaks and the last frame at 29.97 DF. Compare
  SRT and WebVTT with sequence-relative playback. Record the editor and OS
  versions and return files. Keep editor acceptance separate from DTD checks.

### 12 December 2026 · Flat FCPXML captions and desktop extraction

- Run the [caption and bundle checks](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings)
  after changes to anchor clocks or XML handling. In Final Cut, open a
  flat export, choose a caption language, edit the text and return the
  XML. Compare the first and last displayed frames of a cue that crosses
  a cut and a one-frame cue at the sequence end. Repeat at 29.97 DF.
- On desktop, request Stop immediately after selecting an extraction
  destination. Check the final status, the new folder and a retry.
  Repeat while closing the review during a large extraction.

### 12 December 2026 · Selective XML and loose OTIO

- Repeat [the paired returns](../scripts/verify-selective-portable.py) after
  changes to render placement, levels or locators. Verify both documents
  and all linked WAVs. The [production test](../scripts/verify-exchange-browser.py)
  needs the exchange, portable and selective examples alongside each other.
- In Final Cut, Premiere and Resolve, open the processed timeline alone.
  Compare PCM against a reference, then open the original cuts separately.
  Check the two uses of one take with distinct clocks, slip handles, fader
  products, crossfades, echo and trailing silence. Move the folder, relink
  and export a return with the editor and OS versions recorded.
- IX-09e.2 has [local reference results](evidence/editable-gain.json).
  Generate the two editable folders with `--examples` and play each
  Timeline alone. Check both sides of sample 24,960, the trimmed stereo
  ramp, the printed overlap and the final 1,680 silent samples. Export
  67,200 stereo frames at 48 kHz and compare with `Reference.wav` using
  [compare-levels.py](../scripts/compare-levels.py). Record actual key
  edits and the returned XML. Keep the rendered default pending IX-03a.
- The [8 GiB extraction](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  and [single RF64 take](../aaf/README.md) passed the [#82 large-file job](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170).
  Repeat both after storage changes and compare the [recorded hashes](evidence/large-aaf-pr82.json).
  After changes to source binding,
  repeat the EN/DE browser re-export and verify rejection of altered PCM.
  On a sandboxed Mac, reselect a renamed original, cancel during the
  fingerprint scan, then retry. Confirm publication after a drive move.

### 12 December 2026 · Large and selective AAF

- Reproduce [IX-06f](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  after changes to CFB layout, RIFF sizes, digests or linked recovery.
  Keep raw-sector, pyaaf2 and Craft comparisons independent. Use `--link`
  to exercise a real WAV selection, Apply and project reopen in Chromium.
- Verify [IX-09d.4](DELIVERY.md#render-affected-audio-for-aaf) with
  [both level modes](../scripts/verify-selective-aaf.py). Play the two
  compositions separately. Compare tails, routing, gain and slip limits
  on receiving systems, then move the folder and relink. Test cancellation
  and free-space failures on removable media. Record editor and OS versions.
- The subsequent selective XML and OTIO work is described above.
  OMF 2, Resolve project inspection and external acceptance remain open.

### 11 December 2026 · Selective OTIOZ and linked archive recovery

- Repeat [selective processing](../scripts/verify-selective-otioz.py)
  after changes to routing, tails, render history or WAV encoding.
  In a receiving editor, listen across overlapping tails. Confirm the
  original tracks stay muted and the unaffected clips retain their
  levels. Check a retimed derivative and repeat with an offline drive.
- Build the PWA and run `python3 scripts/verify-linked-otioz.py --large --editor`
  to check the production picker, save, autosave, reload and recovery.
  Repeat on portable storage with real recordings. Verify refusal of
  changed media, working cancellation and a second save after relink.
- Extend selective renders to other destinations only after mapping how
  they represent muted originals, track gain and editable automation.

### 11 December 2026 · Linked sample-rate conversion

- Repeat the [signal and real-time checks](TIMELINE_INTERCHANGE.md#ix-08f1420--linked-timeline-audio)
  after changing interpolation, source access, scheduling or the mixer.
  On physical devices measure cold and warm priming with four different
  input rates, then seek and listen across abrupt cuts. Check headroom
  and CPU load on slow systems. The four-hour accelerated scheduler
  run still uses aligned sources.

### 11 December 2026 · Effects and large desktop delivery

- Repeat the [linked mix and publication checks](TIMELINE_INTERCHANGE.md#ix-08f1420--linked-timeline-audio)
  after edits to processing or storage. The large Linux job writes more
  than 4 GiB twice, sequentially. Leave room for staging and readback.
- On desktop, link four actual microphone files, edit across a refill,
  route the microphones into buses and try a ducked send. Compare a late
  export range with the corresponding samples of a full mix. Check the
  optional end tail and the original project length separately.
- Try a disk filling during the final sync, a destination created by
  another app, window closure and drive removal. Verify the old file,
  cleanup, retry and platform folder grants. Repeat on a second volume.
- Confirm the packed archive lists the full recordings, including muted
  material. Repeat [linked archive import](TIMELINE_INTERCHANGE.md#ix-08f22--linked-otioz-import)
  from removable storage. Rename the package and relink from one
  selection. Cancel midway and try a changed recording. Check a second
  drive during recovery and playback. Commercial editor returns and
  hardware limits remain open.

### 11 December 2026 · Linked timeline audio and recovery v5

- Start with the [linked playback checks](TIMELINE_INTERCHANGE.md#ix-08f1420--linked-timeline-audio).
  Repeat the real-time comparison after changes to clip scheduling, graph
  ownership, automation or fades. Listen for discontinuities during long
  sessions and check hidden tabs, loops, seeks and unplugged storage.
- Open a project with one linked recording and one independent excerpt.
  Try a renamed copy, a changed middle block and cancellation. Restore
  the same edit through recovery. Keep support for pre-link documents.
- Measure four independent four-hour recordings on actual target systems.
  Record dropouts, memory, device rate, storage type and disk pressure.
  Check free space before real exports beyond 4 GiB. Qualify native
  publication separately from browser writes and generated test sinks.
- The checkpoint above extends effects, routing and native publication.
  Continue background playback and device admission tests.

### 11 December 2026 · Long recordings, waveform cache and recovery v4

- Start with the [duration checks](TIMELINE_INTERCHANGE.md#ix-08f713--file-backed-recordings-and-large-output).
  The 32 MiB insert limit applies to one excerpt. A four-hour RF64 source
  remains on disk during preview. That original profile inserts resident
  excerpts. The linked option above keeps the whole source on disk.
- On macOS test **Import Audio → Browse WAV or RF64**, cancel playback,
  scan a file on a removable drive, eject it and verify failure before
  insertion. Repeat on Linux, Windows and mobile. Measure sustained
  playback and recovery with real recordings and multiple tracks before
  setting device-specific limits.
- Repeat the [autosave and reload check](../scripts/verify-otioz-recovery.py)
  after changes to the editor or worker. Recovery v4 uses shared media
  keys for aliases. Preserve the v1–3 migration and ensure a late error
  keeps the previous snapshot usable.
- Exercise large ZIP64 files with the native queue on a machine with
  sufficient free storage before considering larger production saves.
  IX-08f.19 and .22 above now cover large desktop publication and linked
  input. The 64 MiB limit still applies to browser downloads.

### 11 December 2026 · OTIOZ desktop staging and PCM blocks

- Reproduce [IX-08f](TIMELINE_INTERCHANGE.md#ix-08--portable-and-consolidated-delivery)
  near the 64 MiB cap with the Rust replay and compare both outputs.
  For live desktop acceptance check cancel during transfer, close the
  window, retry, and create a conflicting file while the archive is being
  written. Confirm the conflicting file survives and staging disappears.
- On sandboxed macOS try the startup volume and a removable disk. Check
  the folder grant and the final no-replace rename. Repeat on Linux and
  Windows. The four small Python ZIP64 fixtures cover input compatibility.
  Keep the resident decoding limits in place. Test linked ZIP64 and
  RF64 separately from the resident path.

### 11 December 2026 · Short and overlapping fades

- Run `python3 scripts/verify-fade-curves.py` before changing
  `scheduleEnvelope`. The regression includes a 44.1 kHz placement just
  above sample 1935. Check sample zero of the clip as well as later points.
  A gain node can otherwise let one sample through at unity.
- Check direct starts, adjacent curves and mixed overlaps. Keep the Web
  Audio event intervals disjoint even after floating-point rounding.
  The edit format has not changed. Verify real playback on each desktop.

### 11 December 2026 · OTIOZ audio import and return

- In [Delivery](DELIVERY.md#single-file-otioz-audio) compare ordinary OTIO,
  original audio with speed metadata and a packed edit with rendered WAVs.
  Keep full-source disclosure and approval specific to the current snapshot.
  Check `scripts/verify-otioz.py` with the official reader. Preserve the
  relative media names after moving the archive.
- Use **Import OTIOZ audio** on a fresh destination with a different
  sample rate. Check the edit after Apply, Undo and Redo. Keep filenames
  literal. Different reel clocks can share one WAV. Repeat with an official
  archive and save the destination as a linked or portable project.
- Run `python3 scripts/verify-otioz.py` and the [level comparisons](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings).
  Recheck original speed after changing trim, source or derivative. Ensure
  switching modes clears approval. Test a damaged member before Apply.
- Physical desktop writes, third-party editor playback, larger sessions
  and video packaging remain open.

### 11 December 2026 · OTIO constant-speed audio

- Exercise [both returns](DELIVERY.md#constant-speed-otio-audio). The
  ordinary export references each rendered WAV at normal speed. Verify
  the editable return against the original PCM after saving and reopening.
  Check file clocks at a different project rate. Keep the audio-only speed
  profile separate from picture timing, linked A/V changes and ramps.
- Run [the waveform checks](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings)
  before changing the resampler or the sample-grid tests. Check commercial
  interpretation of source duration and pitch. OTIOZ also supports both returns.
  Physical file-picker acceptance remains open.

### 11 December 2026 · AAF gain and automation

- Start with [AAF levels](DELIVERY.md#aaf-levels-and-fades), the
  [reader matrix](AAF_LIBRARY_EVALUATION.md#editable-gain) and the
  [render commands](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings).
  Keep the fader and envelope separately editable by default. Test combined
  gain with split mono in readers that miss stereo or nested operations.
- Confirm original PCM against the extracted media even on muted cuts.
  Keep the cuts-only path and the offline Python converter covered.
  Real DAW audition, re-export and native picker permissions remain open.

### 11 December 2026 · Final Cut source selections

- See [Delivery](DELIVERY.md#synchronized-clips-and-camera-angles) and
  [the selection matrix](TIMELINE_INTERCHANGE.md#ix-04--modern-final-cut-pro).
  Exercise the shared angle and split picture/sound choices before changing
  traversal. Keep the combined depth and visit budgets. Verify repeated
  use of a compound with independently trimmed sound, nested marker
  identity, incomplete selections, audio-only Apply and Undo.
- On full imports into an empty project, exercise the optional
  [hierarchy return](DELIVERY.md#returning-the-original-final-cut-hierarchy)
  after save, reopen and relink. Verify both the selected placements and
  alternate angles. Keep flat and portable export independent. Test actual
  Final Cut switches before expanding to role overrides, simultaneous
  microphones, effects or propagation of changed cuts into the source graph.

### 11 December 2026 · Editable audio levels

- Start with [the Delivery matrix](DELIVERY.md#editable-audio-levels)
  and the [render exercise](TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings).
  Check both schema variants, dry imports, mixed portable formats and Undo.
  Do not bake gain into original PCM. A zero-gain clip can become audible
  when a mapping is dropped.
- Preserve the source trim guard for edge fades and placement guard for
  absolute gain automation. Confirm unknown metadata versions and losses
  appear in the review. Count gaps and repeated missing references on export.
- Next compare actual FCPXML, xmeml, AAF and OTIO editor returns.

### 11 December 2026 · Portable edits and streaming AAF

- Start with [portable edit packages](DELIVERY.md#portable-edit-packages),
  [streaming evidence](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  and the [reproduction commands](TIMELINE_INTERCHANGE.md#desktop-aaf-ale-and-premiere-inspection).
  Build both exchange examples for the simulated desktop tests.
- IX-08 shares complete media across linked AAF, OTIO and FCPXML.
  Preserve the exact selection check, digest verification, review token
  and no-replace rename. The moved root is immutable apart from a fresh
  subdirectory of edits. Test both directions between Mac and Windows,
  real grants, low space and a disconnected volume. Verify editor playback
  with actual video and sound. Keep private interviews out of fixtures.
- IX-06e introduced streaming. See IX-06f above for the current limits. Preserve the independent
  limits on container size, graph and allocation tables. The regular
  regression exercises streaming. Run the optional former-boundary
  check for future codec changes. Test cancellation during verification,
  split-channel placement, handles and clock labels in a physical DAW.
- See IX-09a above for gain and fades. OMF 2 and vendor returns remain
  open. Retain the separate Premiere expansion checks below.

### 11 December 2026 · Embedded AAF and nested Premiere edits

Start with [embedded PCM and split mono](DELIVERY.md#embedded-pcm-and-split-mono),
[Premiere review](DELIVERY.md#review-premiere-cuts) and the
[verification commands](TIMELINE_INTERCHANGE.md#desktop-aaf-ale-and-premiere-inspection).

- IX-06c uses the native preview token and the same clamped copy windows
  as IX-06d. Keep raw stream bytes separate from RIFF padding. Extraction
  uses a fresh directory, numbered files, then explicit user selection.
  Preserve the linked-only reader and reject mixed graphs. Check the
  [102-case comparison](AAF_LIBRARY_EVALUATION.md) after codec changes.
- IX-07c is opt-in. The original render path and inventory remain usable.
  Recheck both render and expanded expectations against the pinned corpus
  after changes to source intervals, link groups or static track mute.
- Next, test physical desktop grants and a round trip through a DAW.
  Check split panning, one-sample slips, handle limits, clock labels and
  imported media after moving only the AAF. Record the application build
  and settings. The later streaming and portable work is described above.

Earlier delivery checkpoint, 11 December 2026. Start with
[trimmed AAF packages](DELIVERY.md#trimmed-aaf-packages),
[Premiere cut review](DELIVERY.md#review-premiere-cuts) and the
[verification matrix](TIMELINE_INTERCHANGE.md#desktop-aaf-ale-and-premiere-inspection).

- IX-06d previews header-checked WAV or AIFF selections. Only the opaque
  review token reaches Save. The Rust queue admits one outstanding plan
  or export. It serializes cancellation with the final no-replace rename.
  Keep the Python converter as an independent check on sample windows and
  file origins. No Python runs inside the app. Check real desktop file
  grants, long recordings, interrupted writes and moved packages next.
  Test DAW returns separately for whole links and each handle length.
- IX-07b shares the inspector's bounded project graph. Reconstruct only
  after sequence selection, then use the normal relink and Apply path.
  Keep ALE and Premiere inventory reads free of timeline changes. Preserve
  the distinction between ordinary trims and externally rendered nests
  and stills. Keep third-party sample files outside the checkout. Check
  current Premiere exports with linked cameras, separate microphones,
  channel selections and nested edits against actual XML and OTIO returns.

Earlier timeline exchange checkpoint, 11 December 2026. IX-05a adds
[CMX picture EDL review](DELIVERY.md#cmx-3600-picture-edls). IX-06a is a
[separate linked AAF tool](DELIVERY.md#linked-pcm-aaf) through OTIO.
IX-04b flattens a bounded subset of same-rate containers. Use the
[interchange checks](TIMELINE_INTERCHANGE.md#edl-aaf-and-container-checks)
to reproduce the synthetic cases. The next acceptance work is a real
Premiere or Resolve picture return and a linked AAF session in a DAW.
Keep copies of source material private. Test full-file and trimmed
delivery separately and measure how much unused audio is accessible.

Earlier XML checkpoint, 11 December 2026. See the
[IX verification matrix](TIMELINE_INTERCHANGE.md#verification-matrix)
and [Delivery workflow](DELIVERY.md#modern-final-cut-pro-xml). IX-03b/c
add selected dissolves and precise audio trims to FCP 7 XML. IX-04a
adds modern FCPXML documents and bundle manifest selection. The new
[editor return exercise](TIMELINE_INTERCHANGE.md#editor-return-exercise)
is ready for vendor checks. Keep that evidence separate from local results.

Audio engine checkpoint updated 2026-12-13. This is the entry point for a fresh agent.
Current source checkpoint: [owned PCM during replay](#owned-pcm-during-replay--13-december-2026-checkpoint)
after [replay responsiveness and memory](#replay-responsiveness-and-memory--13-december-2026-checkpoint),
[built-in processor replay](#built-in-processors-in-ordered-replay--13-december-2026-checkpoint),
[owned ordinary effect previews](#owned-ordinary-effect-previews--12-december-2026-checkpoint)
and [owned Source Editor Apply, 0.13.68](#owned-source-editor-apply--01368-checkpoint).
[CrispASR audio tools](#crispasr-audio-tools--checkpoint-after-01368) retain their
separate pending lanes. The active product
roadmap is [PLAN.md](../PLAN.md); the broader accepted scope is
[DAW_GAP_ANALYSIS.md](DAW_GAP_ANALYSIS.md). Old milestone notes in those files are
historical records, not a current completion checklist.

## Compatibility scope — 19 October 2026

The user confirmed that nobody has used the app yet: **legacy compatibility and
migration are out of scope**. Do not implement the previously proposed single-effect
migration, reconstruct old histories, or add compatibility-only controls/tests.
Older development projects can be recreated; original media and active session/Undo
assets must remain protected. Existing rejection of unverifiable histories remains
valid. Do not equate format simplification with permission to delete media.
This decision supersedes migration proposals in historical checkpoint notes.

Ordinary Apply publication is implemented in 0.13.68, and the December checkpoints
add **owned ordinary external-effect preview staging**, **current-format ordered
chain/filter/restoration replay** and **cancellable utility replay with measurements
of the existing upper bound**. Qualify larger histories and actual Mac helper/Wry
working sets before broadening admission, then continue the accepted workstation roadmap.
CrispASR audio-tool lanes C1–C10 below remain independent.

## Start here

1. Read the ignored `HANDOVER.local.md` and `CLAUDE.local.md`, if present, for
   machine setup, private fixtures, recovery locations and local evidence files.
   Those files are intentionally absent from a fresh clone; use portable commands
   in [CLAUDE.md](../CLAUDE.md) when no local handover exists.
2. Check `git status`, the current commit and GitHub workflow results. Preserve
   existing user changes, installed sessions and original media. Never commit
   credentials, personal paths, private recordings or signing material.
3. Continue the latest scoped source checkpoint below while physical native checks
   wait. N1–N3 are implemented internally; N4/N5 still require their stated
   platform/device acceptance. Keep architecture changes bounded and reviewable;
   update the evidence and this handoff at each checkpoint.

## What is ready

The installed baseline remains 0.13.33. The December source checkpoint adds owned
ordinary preview staging; source 0.13.68 owns ordinary Apply publication. Source
0.13.67 adds bounded ordered saved-effect replay; see the latest checkpoint below. Source 0.13.66 records source operation windows and validates retained audio; see the latest checkpoint below. Source 0.13.65 adds editable saved-effect masks; source 0.13.64 adds a bounded original-based saved-effect editor; see the latest checkpoint below. Source 0.13.63 adds automatic bounded native FX waveform snapshots; see the latest checkpoint below. Source 0.13.62 adds 44.1-kHz source audition
on the native 48-kHz clock; see the latest checkpoint below. Source 0.13.61 admits one contiguous native
source selection; see the latest checkpoint below. Source 0.13.60 extends opt-in native source
audition to whole mono 48-kHz clips; see the latest checkpoint below. Source 0.13.59 combines actual command
dispatch with real worker/DSP and a null consumer in MockRuntime tests. Source 0.13.58 qualifies snapshot IPC and
window/exit cleanup in actual Wry/WebKit with no audio commands. Source 0.13.57 shares a verified native-helper
build cache between embedded helpers and staged Mac sidecars; see the latest
checkpoint below. Source 0.13.56 tests native commands
through actual Tauri dispatch with a mock runtime; start at the latest checkpoint
below. Source 0.13.55 closes native admission
before teardown and tests the production owner registry; start at the latest
checkpoint below. Source 0.13.54 adds shared opt-in native
source controls; start at the latest checkpoint below. Source 0.13.53 adds isolated browser-to-Rust
null-bridge qualification; see the latest checkpoint below. Source 0.13.52 fixes source plug-in
first-pass state and stale prepared results; see the latest checkpoint below.
Source 0.13.51 adds the shared source-preview
close/join barrier; see the latest checkpoint below. Source 0.13.50 adds hardware-free native
source-worker qualification and enforces 48 kHz audition admission; start at the
latest checkpoint below. Source 0.13.49 fixes AU source-window
fidelity and clears the measured offline parity blocker; start at the latest
checkpoint below. Source 0.13.48 adds the hidden native source-audition adapter.
Source 0.13.47 adds bounded ordered source
effect chains; see the latest checkpoint below. Source 0.13.46 adds automatic bounded
live-filter waveform snapshots; see the latest checkpoint below. Source 0.13.45 adds a bounded continuous
built-in source filter; see the latest checkpoint below. Source 0.13.44 extends Mix A/B to frozen live mixer values, with baked fields
protected, localized package errors and short-render preflight.
Source 0.13.43 adds bounded [reversible track freeze](TRACK_FREEZE.md).
Source 0.13.42 adds optional monitor-only
source A/B loudness matching (see [limits](RESTORATION.md)); no live app was replaced.
The isolated preview remains 0.13.41 and adds the
opt-in native recording preview described below. The established baseline includes timeline/video editing,
recording/takes/comping, compact recording controls and meters, source restoration,
FX-aware segment waveforms within documented limits, native Mac AU/VST3 playback
and a buffered native cue rack. The [README](../README.md) describes user features.
Do not reintroduce ASR/TTS creation or composition/instrument sequencing: these
belong to CrisperWeaver and CometBeat respectively. Imported audio/transcripts stay
editable. Existing MIDI utilities do not imply a MIDI expansion roadmap.

Native recording is now selectable on Mac under **Input → Mode → Native · Preview**
in the 0.13.41 preview. Compatible remains the default. Physical qualification
and the remaining N4 tasks below are still open:

| Foundation | Code entry point | Verified scope |
|---|---|---|
| Dry/cue queues and DSP worker | `media/src/native_input.rs`, `native_input/plugins.rs` | Bounded ingress, independent dry capture, static native inserts and cue fault isolation |
| Mac capture and device inventory | `native_input/macos.rs`, `macos/devices.rs` | Generated callback/clock/lifecycle tests; read-only inventory |
| Durable dry files and recovery | `native_input/recording.rs` | Checkpointed float WAV/index, verified-prefix recovery, retained originals |
| Capture/cue ownership | `native_input/session.rs`, `session/cue.rs` | Watchdogs, helper cleanup and recording-group stream budget |
| Group completion | `native_input/session/group.rs` | Up-front admission, startup rollback, all-capture stop before joins, atomic group manifest |
| Cue scheduling | `native_input/output.rs` | Host-clock mapping, fixed delay, bounded startup and drift/underrun rejection |
| Mac output | `native_input/macos/playback.rs` | Legacy cue or shared mix/backing output, explicit UID, priming/arming, per-lane reports and coherent atomic controls |
| Shared cue/backing mixer | `native_input/mix.rs` | Up to 16 lanes, independent gain/balance/mono, 64-frame ramps, whole-mixer clock binding and separate failure domains |
| Backing worker | `native_input/backing.rs` | Graph history/latency preroll off callback, bounded 16-block queue, partial reads/EOF, cancellation and helper registration |

`Output::start_shared` wires the mixer and backing reader to the Mac queue.
`Session::prepare` and `Group::prepare` now create files/cue racks before capture
opens, retaining recoverable files on abandonment. `session::monitored` now owns group/output/backing readiness, arming, polling and
ordered shutdown. Capture stops before output cleanup and file joins; backing/clock
failures prevent complete publication. Version 2 group manifests now contain validated frame placements. The editor
adapter now converts the complete set into one project transaction from the
recording UI, after every raw WAV has loaded and project identity is rechecked. None of this
establishes physical latency, sustained-load stability or independent-device sync.
See [NATIVE_INPUT.md](NATIVE_INPUT.md) for contracts and evidence links.

## Next implementation sequence

N1–N3 are implemented internally, including the durable output-clock ledger and
aligned interrupted-session recovery. The remaining app integration and hardware
qualification tasks (N4–N5) stay open. Dependencies and completion boundaries are
explicit; the installed baseline does not include these candidate changes.

### N1 — Shared hardware output and backing worker (implemented internally)

`Output::start_shared` consumes up to 16 cue lanes and a primed backing reader.
Graph/plugin rendering and graph preroll run on `backing::Worker`; the callback
only consumes fixed PCM. Latest cue controls travel as coherent atomic snapshots
and ramp over 64 frames. Cue-only errors remain isolated; backing or hardware
clock failures latch whole-output silence. The shared mixer binds all lanes to
the observed hardware clock before its first render. The legacy one-cue entry
point remains supported. This is software integration, not physical qualification
or a shipped latency promise; see N5 before making it the default.

### N2 — Preparation, arming and failure ownership (implemented internally)

`Session::prepare`/`Group::prepare` finish files/cue helpers before capture. Prepared
owners retain unopened writers and close them before joining on Drop.
`session::monitored::Prepared` waits for output-clock/backing readiness, starts the
prepared group, then arms output. Its `Run` owns polling, stop, cancellation and
Drop. Output health inspection leaves cleanup to this owner so every capture can
quiesce before output/backing shutdown and cue/file joins. Finalization failure
aborts all files instead of publishing a complete group. Cue-only failures remain
isolated. Software tests cover readiness, startup rollback, arming, raw/output loss,
shutdown failure and Drop; graph preroll compensates a generated delayed insert.

Sequential physical device opens, queue lead/conversion, real clock accuracy,
round-trip delay, drift correction and deadline/load qualification are not thereby
established. Do not turn the internal constants into shipped latency claims.

### N3 — Timing and atomic project adapter (implemented internally)

`native_input/timing.rs` stamps the complete intent before capture: boot/run scope,
integer timebase, project/record windows, lead-in, loop semantics and explicit
per-input correction. The output snapshot distinguishes its stable clock anchor
from the first frame actually mixed after arming. Placement verifies every raw
block clock and PCM checksum, rejects excessive drift and splits loop passes while
retaining original source offsets. Cue/plugin delay and legacy Web Audio latency
are never applied as recording-position compensation.

Manifest v2 requires validated timing; v1 remains readable as untimed raw audio.
Failed alignment retains originals without publishing a complete aligned group.
Reopen recomputes timing from the checked original files. The frontend adapter
validates the complete group, decoded sources and original project identity, then
uses the existing one-transaction take/comp publisher. Tests cover Undo/Redo and
portable save/reopen. App integration still belongs to N4.

Crash recovery currently guarantees verified raw prefixes, not aligned project
recovery: activation/progress clocks are only finalized at clean stop. Persist a
trusted output-clock ledger during recording before enabling aligned interrupted
session reconciliation. Independent-device correction is not implemented; drift
is rejected. Physical accuracy remains N5.

### N4 — App integration and native recording UX (in progress)

The Mac commands and typed snapshot client now exist. A dedicated control thread
owns queues, group/backing preparation, meters, sparse cue updates and timed stop.
Native playback/recording share an output reservation. Window/snapshot close and
app shutdown cancel/join the owner; raw originals and their directory survive
failure. Routes use explicit CoreAudio UIDs and channel indices; the backend owns
the recording root. The backing worker now uses the frozen timing intent for
silent delay, count-in, preroll and loop passes, retaining graph DSP history and
compensating plug-in latency. Monitor clicks are separate from dry files/exports.

The 0.13.34 preview now connects Record/settings/meters and native-clock playhead
reports. It resolves explicit UIDs separately from browser IDs, keeps separate
native corrections, freezes the backing snapshot, handles pending-start Stop and
teardown, loads all WAVs with retained resampling provenance, then publishes one
editor transaction. Empty projects get a positive frozen graph duration without
changing the editor project. EN/DE layout and generated lifecycle checks pass.

The 0.13.35 preview adds live Monitor mix. Backing/output attenuation and each
prepared cue's level, balance and mono are ephemeral for the recording run. They
do not modify project history or saved takes. Rapid edits are coalesced, native
updates ramp over 64 frames, and initial mute applies before first mixed PCM.
Mute/last-level state survives closing settings; muted faders remain editable.

The 0.13.36 internal recovery backend adds `native_input/recovery.rs` and app
commands `native_recording_discover` / `native_recording_recover`. A plan is synced
before capture; a single latest-value disk worker atomically replaces a checksummed
output checkpoint about once a second, starting after first observed mixed PCM.
The extent is observed hardware progress, strictly smaller than the speculative
queued tail. Slow fsync does not block the recording actor or audio callback.
Recovery copies complete checksummed blocks within that extent to `recovered-v1`,
verifies all input clocks/placements and writes `recovered.json`, never a clean
`completed.json`. Originals remain untouched; all inputs must succeed. Reopen
revalidates PCM/index/timing. Existing derived results are reused, not recopied.
No checkpoint, no valid window, missing input or mismatched run means no aligned
publication. Saved host epochs are interpreted only within their frozen run.
This does not establish physical device accuracy or guarantee a zero-loss tail.

The 0.13.37 Mac preview now provides a collapsed Recovery section in recording
settings, with explicit Find → Review → Import. It filters project IDs, checks
missing/locked/unarmed targets, loads every WAV through the shared native loader,
and performs one guarded editor transaction. Incomplete takes have a distinct name
and retained note. Complete manifests go through `group::load_completed`, never raw
salvage. Metadata-only discovery is not PCM verification. Review does not edit.

`project.nativeRecordingImports` stores bounded portable run IDs in the same
transaction as takes. Undo removes both; save/reopen retains the receipt. New normal
native captures also write receipts. Path fallback considers only currently used
sources, not orphan buffers retained for Redo. Older portable projects without
receipts or source provenance cannot prove whether a historical group was imported;
review existing takes before importing those. No on-disk acknowledgement is written
before project insertion/save, and originals remain available.

The 0.13.38 preview adds owner-scoped recovery jobs, sparse status and a real
cancel signal. Full completed-file verification, raw copy and reused recovery
verification check cancellation between blocks and count actual block checks.
Window/app shutdown joins workers before releasing their reservation. The UI
cancels/discards late work on close, project changes or playback; active disk calls
can delay completion, so do not promise immediate cancellation.

Discovery now retains one owned directory iterator, filtered to the requested
project. Each page scans at most 512 entries/64 candidates; Next replaces the
current page and closes the cursor at EOF, refresh, project/window close. Starting
native recording invalidates the idle cursor. Refresh after archive changes; this
is a bounded live iterator, not a durable snapshot of a mutating directory.

Rate-converted Review is memory-only. The 0.13.40 Import coordinator owns a backend
conversion transaction, stages all WAVs, checks project/cancel/playback, protects
files durably, then publishes takes/receipts once without an intervening await.
Failure before publication aborts all owned conversions; an active write finishes
before cleanup. Successful publication, or a synchronous subscriber throwing after
publication starts, retains files for unsaved state and Undo. Lost finalization is
safe: pending/aborted work is eligible for later bounded collection; retained work
is conservatively protected. Original provenance and linked/portable reopen remain
unchanged. Old unreceipted conversions cannot be collected automatically.

Remaining N4 work:

- Helper-start cancellation now uses the owner's predicate during cue/backing
  readiness (0.13.39), with registered/late-helper kill/reap, worker join and cue
  reservation release. Silent blocked subprocess fixtures and partial-group raw
  reopen cover this software boundary. Active filesystem calls and unregistered
  blocking work can delay shutdown; real device/load behavior remains N5.
- Owned recovery conversion cleanup is implemented in 0.13.40. The backend stages
  new files separately from originals, binds tokens to the owning window, and holds
  filesystem leases against collection. Cancellation/failure before publication
  aborts the whole conversion transaction. Protection is durable before editor/Undo
  publication. Pending or explicitly aborted transactions are collected in bounded
  pages on later imports; live writers and retained files stay protected.
- Keep legacy unreceipted files and uncertain publication outcomes. No path/age
  heuristic can prove they are absent from unsaved, external or Undo projects.
  Reference-aware retained-asset/legacy cleanup belongs to the asset/session track,
  with an explicit reference catalog and review boundary; it does not block N5.
- Keep immediate Record/Stop, persistent GUI meters and a small settings dropdown.
  Advanced routing/inserts remain collapsed; show measured/configured delays
  honestly. Explicit monitor output and independent backing/cue controls are now
  implemented; hardware routing/latency acceptance remains N5. Wet capture must
  retain dry originals.
- Done when desktop/touch tests cover arm/record/stop/cancel, device selection,
  cue fault recovery, compact layout, save/reopen and one-action group Undo.

### N5 — Physical and release qualification

Use [NATIVE_RECORDING_QUALIFICATION.md](NATIVE_RECORDING_QUALIFICATION.md) and
`npm run native:preview -- --launch` on macOS 14+. The .41 isolated preview has its
own bundle/app-data/WebKit identities and no document associations; it does not
replace or import the installed session. Plist/signatures AND embedded runtime
context are verified before a window opens. Only explicit user Record/Play opens
capture/playback; first-use Record releases its temporary browser permission stream
before native input. Do not assume launch or generated tests establish speech or
listening acceptance. Record actual user/device results in the evidence matrix.

- Built-in microphone recording and playback were accepted on the existing app;
  that does not qualify the new native path. Test it separately once N1–N4 work.
- Measure physical round-trip/placement, long/load/background behavior, output
  switching, sleep/wake and hot-plug. External interfaces/webcams, commercial
  plug-ins and physical iOS require those devices/platforms to be available.
- Replay complete audio-only, audio/video and recording/comping sessions; inspect
  saved/exported files, not only previews. Include rate-converted recovery Import,
  linked/portable reopen and audible native playback; verify Undo/Redo retain files.
  Test signed/sandboxed relaunch and access.
- Refresh Apple processing/group/review status before any submission. Main pushes
  run CI; they do not submit to Apple. The recorded submission is 0.13.0/build 14;
  later local versions are not thereby distributed. Release/tag/upload actions
  must follow the release task and its checks.

## Remaining accepted product backlog

After the native recording sequence, continue these bounded tracks in order.
Use the gap inventory for current limitations rather than treating the labels as
feature parity with ocenaudio, Ardour, REAPER or other mature applications.

| Track | Work still required | Acceptance boundary |
|---|---|---|
| Source FX and restoration | Full live source FX; click detection, spectral healing/inpainting and de-hum drift tracking | Retain originals; cancellable preview, one-Undo Apply; quantify signal damage and improvement and listen to varied real recordings |
| Effect-aware waveforms | Native inserts, longer clips, scalable caches and clearly scoped track/bus/master display | Reject stale renders; bounded memory/work; explain preview scope; preserve responsive continuous edits |
| Monitor/routing depth | Arbitrary input maps, independent headphone mixes, PFL/AFL, dim/mono and retained-dry wet capture | Explicit feedback-safe routing and measured delay; fixture tests followed by actual hardware |
| Freeze/render in place | 0.13.43 implements bounded pre-fader audio-track freeze/thaw, manual tail and retained routing/originals. Remaining: clip/bus/ducked/linked/grouped freeze, streaming, frozen-package remapping and physical native parity | See [scope](TRACK_FREEZE.md); retain originals/racks, prevent double processing, release DSP, stale/cancel guards and Undo/reopen |
| Asset/session efficiency | Searchable file/region audition, portable/session templates, versions/tabs and relinking | Portable projects, missing-media recovery and complete-session acceptance; existing local track/FX templates retained |
| Plug-in UX and automation | Custom Mac plug-in windows, wider built-in live controls, fewer restarts, stronger event timing | Helper/window cleanup, saved-state roundtrip, live/export agreement and bounded scheduling |
| Recorded-audio timing | Tempo maps, transient/warp markers and grouped timing edits | Defined phase-coherent multitrack behavior; no composition/sequencer expansion |
| Finishing | True-peak limiter, dither/noise shaping, resampling/stretch quality | Reference/oversampled measurements, export metadata and listening across rates/material |
| Long sessions | Measure memory/seek first; disk paging/streaming and waveform-cache redesign | Publish memory/seek/dropout budgets and test long assets; current 32-million-frame native source limits are not streaming |
| Cross-app exchange | CometBeat stem/timing/marker contract; word-preserving CrisperWeaver export/handoff | Round-trip fixtures with timing/words intact; fixes in the owning app where required |
| Distribution/licensing | Refresh signing/Store state and third-party notices when shipping; revisit exact codec/license changes | Preserve documented distinction between license compliance and country/claim-specific patent assessment; no unsupported worldwide-clearance or country-block claims |

The codec assessment is recorded in [MEDIA_FORMATS_AND_LICENSES.md](MEDIA_FORMATS_AND_LICENSES.md).
No new patent conclusion or distribution restriction is introduced by this checkpoint.

## Verification at the code checkpoint

The 0.13.41 permission/qualification preview passes **2083 frontend tests/216 files**,
25 focused tests/3 files, lint, production frontend build and 24 release checks.
The sandboxed Mac preview bundle passes local helper/signature and embedded identity
checks and was opened separately from the installed .33 app. No recording/tone/play
was initiated by the agent; the built-in mic/meter/speech/playback question is still
awaiting a user result. Do not mark it accepted from launch/generated tests. The
59 app Rust and 334 media test runs below are unchanged-command/source baselines.
While the physical response/devices are unavailable, continue the independent
source FX/restoration sequence rather than repeatedly asking the same check.
See [preview evidence](evidence/native-recording-qualification-preview.json).

The 0.13.40 conversion-transaction checkpoint passes **2076 frontend tests/215 files**,
**59 app Rust tests (one hardware case ignored)**, 22 focused tests/3 files, lint and
21 release checks. It exercises partial group failure,
late-write cancellation, retry, project/playback changes, single Undo/Redo retention,
publication subscriber errors and lost finalization acknowledgements. Native checks
cover real filesystem locks, bounded collector continuation, invalid receipts,
symlinks/unknown contents, window/exit cleanup and retained files across fresh
store instances. See [conversion evidence](evidence/native-recording-conversion-cleanup.json)
for counts and packaging results. Production build, Mac debug bundle and local
ad-hoc sandbox/helper preflight pass.

The 0.13.39 helper-start cancellation preview passes **334 media tests (16 ignored)**
and **52 app Rust tests (one hardware case ignored)**, plus 21 release checks. It adds silent subprocess checks for
blocked cue/backing opens, helper registration racing cancellation and dry ingress
independence. Group cancellation leaves a valid empty raw WAV/index; recovery
correctly refuses to invent a take with no samples. The app regression exercises
both Stop and Cancel during backing preparation and keeps the audio reservation
until the worker has joined. See [startup evidence](evidence/native-recording-startup-cancel.json)
for native and packaging results. Production build, Mac debug bundle and local
ad-hoc sandbox/helper preflight pass. The last full frontend run is the unchanged
0.13.38 frontend recorded below; this increment changes native startup only.

The 0.13.38 recovery jobs preview passes **2068 frontend tests/214 files**
(four workers, 20-second test ceiling), **327 media tests (16 ignored)** and
**51 app Rust tests (one hardware case ignored)**. Focused final recovery/loader/UI
regression passes 25 tests/3 files, including converted linked/portable reopen.
Full lint, production build, 21 release checks and local Mac ad-hoc sandbox/helper
preflight pass. EN1100×800, DE820×650 and DE390×800 generated component reviews cover
busy progress/cancel, Next and ready Import without horizontal overflow. No physical
mic/output, install, simulator or Apple upload. Installed 0.13.33 is preserved.
See [job/pagination evidence](evidence/native-recording-recovery-jobs.json).


The 0.13.37 review/import preview passes **2064 frontend tests/214 files** with
four workers and a 20-second per-test ceiling, **324 media tests (16 ignored)** and
**47 app Rust tests (one hardware case ignored)**. Focused post-budget loader/recovery checks pass 17 tests. Full lint, production build and local Mac ad-hoc sandbox/helper
preflight pass. Generated recovery component review covers EN1100×800, DE820×650
and DE390×800 with no horizontal overflow. This is software/layout evidence only;
no microphone/output or installation was performed. Installed 0.13.33 is preserved.
See [review/import evidence](evidence/native-recording-recovery-ui.json).


The 0.13.36 recovery backend passes **323 media tests (16 ignored)** and
**47 app Rust tests (one hardware case ignored)**. The new cases include a child
process exiting without cleanup, sample-exact two-input recovery and loop placement,
corrupt PCM/torn ledgers, drift-limited prefixes, missing inputs, cancellation,
unchanged originals, repeated recovery/reopen, managed-path/symlink rejection,
bounded discovery and recovery/capture exclusion. Release checks pass 21 tests.
Frontend component sources are unchanged; the prior 2054/212-file result below
belongs to 0.13.35. Production build and local Mac bundle/signing checks pass.
No physical mic/output, simulator, installation or Apple upload. See
[recovery evidence](evidence/native-recording-crash-recovery.json).


The 0.13.35 live mix preview passes **2054 frontend tests across 212 files**,
**314 media tests (16 ignored)** and **46 app Rust tests (one hardware case ignored)**.
Full lint and production build pass. The Mac debug candidate passes local ad-hoc
sandbox/helper signing checks and the release-check suite passes 21 tests.
Generated monitor UI review passes EN1100×800, DE820×650 and DE390×800, including
typed levels and no horizontal overflow. This is component layout, not iOS/native
hardware acceptance. See [live mix evidence](evidence/native-recording-monitor-mix.json).

The raw/cue callback test checks independent levels, exact muted start, ramps,
invalid-update rejection and unchanged raw PCM. No microphone/output device was
opened. Installed 0.13.33 is preserved; candidate 0.13.35 is separate. Aligned crash
recovery and physical qualification remain open. Optional SDK VST3 checks were
explicitly qualified at the earlier timing checkpoint; their prerequisites remain
separate from this increment.

Portable commands (use a configured Rust toolchain):

```sh
cargo test --manifest-path media/Cargo.toml --features native-engine --lib --locked -- --test-threads=2
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked -- --test-threads=2
```

Hardware/optional plug-in fixtures remain separate tests with explicit prerequisites.
Do not rerun audio-producing tests or overwrite user sessions merely to refresh a
handoff. Check live CI instead of inheriting historical green claims.

## Source A/B matching checkpoint — 0.13.42

Optional matching is beside Original/Preview for all source drafts, including
cleanup, restoration and completed native plug-in previews. Cancellable analysis
uses the selected mono/stereo ranges and repair context, with a 0.4–120-second
budget. It attenuates the louder version, shares sample-peak headroom and gives
each crossfading voice its own gain; saved source data and Apply stay independent.
New drafts stop audition until recalculation completes. Silent/sub-gate, short and
multichannel comparisons show Unavailable. No true-peak limiting or universal
perceptual matching claim. Physical listening remains separate.

Next: reversible track freeze with original routing/FX retained, explicit thaw,
one Undo, linked/portable reopen and stale-render cancellation; then full live
source FX and further restoration selection/detection/healing. Preserve the native
qualification preview and user session; follow N5 protocol on a human result.

Validation: **2090 frontend tests / 217 files**, production build, lint and
**24 Python release checks** pass. Muted browser controls and real offline PCM
checks pass, including rapid matched switching and German 390 px layout.
[Sanitized evidence](evidence/source-audition-matching.json). No native rebuild,
installation or physical audio qualification was performed for this frontend change.

## Reversible track freeze checkpoint — 0.13.43

Track right-click/ellipsis and Track Settings open a small tail/Freeze dialog, with
help behind (i). Thaw restores baked fields while preserving current live mixer
values. Frozen content cannot be unlocked, edited, armed, rerouted or have its
sources replaced through direct store commits. Temporal Undo/Redo still restores
complete snapshots. Original sample rate is protected until thaw.

The render includes segments, fades, pre-insert gain automation and saved built-in/
native track racks, before volume/pan/output/sends. Retained freeze metadata is
structurally validated; normal source/retime/MIDI/take/effect validation runs on
both active and restored views at project load. Original source IDs participate
in project reference collection. Corrupt/missing frozen or retained audio fails
reopen. Track packages retain source IDs but frozen-package import is explicitly
blocked until full identifier/routing remapping is implemented.

Next: qualify AU/VST3 freeze with explicit software fixtures and saved-state,
latency, tail and reopen parity; then full live source FX. Further freeze work:
streaming/budgets, clip/bus/ducked tracks, linked/grouped edit semantics and package
remapping. No native-device qualification, automatic cleanup or whole-roadmap
completion is claimed. Preserve running app sessions and the pending N5 check.

Frozen saves use project format 5; legacy formats remain unchanged when no freeze
is present. Native-state metadata in originals still validates, but does not make
an original rack active. Frozen projects bypass the disk-only native-video fast
path (which accepts version 3), keeping the normal app render path. Older-app and
standalone media CLI freeze editing is not supported/qualified.

Autosave collects render and retained original source IDs. Recovery cache version 3
preserves the existing stores while preventing older clients from ignoring frozen
metadata. Layout-only restore refuses frozen sessions; linked or cached audio is
required. Shared validation checks render dimensions and original clip coverage
before freeze publication, save, recovery or thaw.

The generated built-in-effects fixture has exact before/after output equality,
including pre-fader sends, buses and master processing. Linked, portable and
IndexedDB recovery reopen also match exactly in that fixture. This is not arbitrary
plug-in or physical listening evidence. [Checked results](evidence/track-freeze.json).

Additional bounded follow-ups: allow saved Mix A/B restores to change only the
live frozen-track mixer fields while guarding baked fields; localize the frozen
track-package import guard; provide a specific preflight message for sub-10-ms
zero-tail renders. They do not affect the tested independent-track render path.

Validation for 0.13.43: **2100 frontend tests / 219 files**, production build,
final typecheck, lint and **24 Python release checks** pass. Focused freeze/
autosave/project checks pass **57 tests / 7 files**. Muted browser checks cover
built-in PCM parity, linked/portable/IndexedDB reopen, version-2-to-3 cache
migration with retained records and legacy-client rejection, forced autosave,
Undo/Redo, stale/cancel cases and German 390 px layout.
[Sanitized evidence](evidence/track-freeze.json). No native rebuild or physical
listening claim.

## Native freeze follow-up — 0.13.44

Frozen live state guards now live in a small dependency-free module, shared by
store protection and Mix A/B restore. Captured mix values can restore volume, pan,
mute and solo in one Undo without changing baked racks, clip gain or routing.
Package import guidance is localized. Sub-10-ms renders receive a specific
preflight error before allocating/rendering; add a short tail. This completes
the three small follow-ups listed at the preceding checkpoint.

The optional native harness is `scripts/test-native-track-freeze.mjs`, using
`scripts/fixtures/nativeFreezeBridge.mjs`. Supply explicit repo-built AU/VST3
helper paths, an SDK fixture folder, Playwright and Chromium through environment
variables. The bridge calls actual helper binaries, requires offline mode, bounds
packets/deadlines and kills/reaps only its own processes. It replaces Tauri IPC:
this is not native app/WebKit/signing/deadline or physical-device qualification.

Fixtures use saved state with no parameter overrides: SDK ADelay, Apple AUBandpass
and Apple AUPeakLimiter (nonzero reported latency). Compare production-graph wet
output with pre-fader freeze, then linked/portable reopen and thaw. Check sample
placement, post-clip delay tail, retained state and zero remaining helper sessions.
ADelay stores delay as float32 and floors it to samples; expected positions use
that quantization, not ideal double precision.

Next: full live source FX; extend native freeze qualification to mixed insert
chains, parameter automation, fault/cancel injection, more material/rates and
actual Tauri/WebKit. Remaining freeze topology/storage work stays in the backlog.
Do not infer completed N5 recording, physical listening or Store distribution.

The checked 0.13.44 native fixture has **zero sample difference** for all three
plug-ins before/after freeze and linked/portable thaw/reopen. ADelay tail peak is
0.2; AUPeakLimiter reports 96-sample latency and its impulse stays at frame 4090.
All 15 helper processes are reaped; registry is empty after 150 packet exchanges.
[Sanitized results](evidence/native-track-freeze.json). These are 48 kHz generated
fixtures over the test bridge, not native-app or physical acceptance.

A further state-only limiter run uses nondefault attack/release and −3 dB pre-gain.
Reported latency changes from 96 to **192 samples**; the impulse remains at frame
4090 and peak matches the independent −3 dB expectation. Freeze, linked/portable
reopen and thaw again have zero sample difference. Its seven additional helper
sessions close after 54 packet exchanges. See the nondefault run in the evidence.

Validation for 0.13.44: focused **25 tests / 4 files**, production build, lint,
**24 release checks**, native helper fixtures and the muted GUI regression pass.
The broad frontend run had **2101 passes and one 20-second timeout** in Timeline
export caching; rerunning that entire export file alone with the same limit
passed all **11 tests**. This suggests load sensitivity, not a reproduced functional
failure; do not describe the broad run as entirely green. Details are in the
[native freeze evidence](evidence/native-track-freeze.json).


## Continuous source filter — 0.13.45 checkpoint

`SourceFilter.ts` owns the persistent high-pass → low-pass → attenuating level
chain and smooth dry/wet bypass. `SourceLiveFilter.tsx` provides one collapsed
EN/DE section with editable slider numbers. SourceEditor routes its existing
source audition through the graph, updates parameters without replacing voices,
and closes every graph on Stop, end, source replacement, recording, arrangement
playback and unmount. Filter audition excludes click-repair context. Other preview
tools supersede the live filter. Native source controls now say Auto preview and
omit the duplicate numeric field beside each already editable slider.

Prepare stops audition, renders the same static graph, scatters joined selections
back into a source copy and publishes only if source/project/selection/settings,
recording and preview-generation guards still match. Cancel discards late output;
OfflineAudioContext itself is not forcibly terminated. Apply retains original PCM
and numeric recipe metadata in the existing one-Undo source edit path. No format
change. Source-rate rendering and a resampling live context need not be identical;
loops preserve filter history, unlike the first prepared pass. No automatic edge
fade/tail extension. Bounds: 8–192 kHz, mono/stereo selected channels, 120 seconds,
256 MiB estimated copies. Waveform/analysis update after Prepare, not each slider.

Next source tasks, in order:
1. Add versioned/cancellable background snapshots for live-filter waveforms; never
   overwrite a newer setting/selection or publish preview PCM into the project.
   Measure latency, peak memory and UI responsiveness on bounded larger fixtures.
2. Generalize the graph to a small ordered built-in chain with explicit dry/wet,
   latency/tail handling and render parity; keep compact controls and retained
   originals. Test disjoint selections, first/looped passes and resampling rates.
3. Add a persistent native source stream with latency-aligned dry/wet comparison,
   live parameter updates, helper fault/cancel cleanup and offline Apply parity.
   Reuse native graph ownership/contracts; do not rename rendered previews as Live.
4. Continue restoration detection/healing/drift qualification and the scoped freeze
   cases above. Physical N5 and the existing user question remain pending.

No native rebuild, app replacement, physical playback/mic check, tag or Apple
submission is part of this source checkpoint. Both running sessions stay intact.

Validation: **34 focused tests / 6 files**, production build, lint and **24 release
checks** pass. Muted browser qualification checks exact audition/static-render PCM
at 8, 44.1, 48, 96 and 192 kHz, an independent Butterworth response expectation,
live parameter updates with one voice/two persistent filters, smooth bypass,
unchanged excluded samples/channels, cancelled late renders, one-Undo Apply,
linked/portable reopen, graph cleanup and German 390 px layout. The existing
source A/B/matching browser regression also passes. [Sanitized results](evidence/source-live-filter.json).
Full frontend suite was not rerun; the preceding checkpoint's timeout/retry remains
recorded above. These checks do not establish physical listening quality or native
app/WebKit acceptance.


## Live-filter waveform snapshots — 0.13.46 checkpoint

`useSourceFilterWaveform.ts` keeps display-only PCM separate from audition/draft,
analysis, project and Undo. Request identity includes settings, channels/ranges,
channel, rate and project/source-map identity. Results display only for an exact
current request; Original bypass restores source immediately. Pending, unsupported,
over-budget and failed snapshots show labelled source fallback. `LatestPreview`
debounces 150 ms, permits one actual in-flight task and one latest replacement,
and waits for settlement even when Abort cannot stop Web Audio's native DSP.
Prepare pauses the queue and waits before allocating its render. Validation/copy
loops now check cancellation and yield between 64K-sample chunks when an 8 ms
work budget expires. The canvas inputs/selections are memoized so slider/playhead
rerenders do not repeatedly scan unchanged PCM. `drawSourceWaveform.ts` also
draws in cancellable 8 ms work slices to a temporary canvas and publishes only a
complete current frame; snapshot readiness includes drawing completion. This avoids
large redraws blocking the slider/transport while keeping zoom/selection geometry.

Automatic admission uses a **64 MiB allocation estimate** (including source-window
copy and scratch); explicit Prepare keeps the existing 256 MiB / 120-second bounds.
No global/resident-memory ceiling is claimed. Unselected channels/ranges remain
exact. Snapshots use the same static graph as Prepare, with empty initial history;
they do not visualize each loop's accumulated filter history, changing smoothing
transients or resampling differences. Analysis remains source-based until Prepare.
No project format, native logic, installation or Apple submission change.

Next source tasks:
1. Add a bounded ordered built-in source chain with compact controls, explicit
   bypass, latency/tail policy, retained originals and one-Undo Apply. Check DSP
   parity at several rates, disjoint selections and first/looped passes. Persist
   recipe order explicitly; the current single-filter parameter record cannot
   encode an ordered chain.
2. Add persistent native source streams with latency-aligned dry/wet, live
   parameter updates, fault/cancel ownership and offline Apply parity. Native
   source Auto preview remains rendered until those contracts are qualified.
3. Extend waveform qualification to source/window extremes, repeated edits and
   actual Tauri/WebKit on supported platforms. Measure OS resident peak memory
   and sustained responsiveness; allocation estimates exclude browser/native
   overhead. Native graphs cannot be forcibly stopped by Abort.
4. Continue restoration detection/healing/drift and remaining freeze topology/
   automation/fault cases. The existing .41 speech question and physical N5 remain
   pending; preserve both user app sessions and do not repeat hardware actions.

Validation: **40 focused tests / 7 files**, production build, lint (full run plus
final changed-file checks), **24 release checks**, muted live-filter GUI and
source A/B regression checks pass. Automatic and prepared canvas frames match;
Original restores source pixels; excluded PCM, retained originals, one-Undo Apply,
linked/portable reopen, unsupported multichannel fallback and German 390 px layout
pass. Cancelled drawing never publishes a partial/stale frame.

A generated 20-second 48 kHz stereo fixture admits **38,400,000 estimated bytes**,
runs at most one offline graph, and publishes only final settings after a burst.
The checked latest render took about **67 ms**; the full editor update took about
**362 ms**, including debounce. Neither measured phase recorded a browser long
task after warmup. Maximum heartbeat gaps were 13.4 ms for rendering and 61 ms
for the editor check. These are observations from one generated fixture, not
cross-device responsiveness or resident-memory guarantees. Broader sustained,
Tauri/WebKit and OS memory profiling remain open. [Sanitized results](evidence/source-filter-waveform.json).
Full frontend suite was not rerun; the preceding broad timeout/retry remains
recorded at its checkpoint. Both original running app sessions remain intact.


## Ordered source chains — 0.13.47 checkpoint

`sourceChainRecipe.ts` defines a version-1 ordered recipe of 1–6 stages, each with
stable ID, kind, enabled flag and value. Supported kinds are highpass/lowpass
(Butterworth Q), attenuating gain and hard clipper ceiling. IDs are unique and
bounded; kinds, count, version and finite parameter ranges are validated. Topology
keys use structured serialization, so separator-containing IDs cannot collide.
`SourceEdit.operations[].chain` stores the recipe on type `chain`; legacy filter
parameter records remain valid. Save/load and the shared recovery/freeze guard
validate active, comp-base and frozen retained source recipes. Project format is
unchanged because the clip plays derived PCM; older apps need not rerender recipe
metadata. Unsupported chain versions are rejected by current readers.

`SourceChain.ts` builds one static Web Audio graph, retaining bypassed stage
history. Value/bypass changes smooth AudioParams without replacing the voice or
nodes. Structural changes stop source audition in the host; direct graph topology
updates reject before mutation. No seamless graph replacement/state transfer is
claimed. Allocation failure disconnects owned nodes; Stop/recording/source changes
and unmount use existing graph ownership. The clipper uses gain → non-oversampled
identity WaveShaper clamp → reciprocal gain. Reciprocal exponential ramps avoid
boosting below-threshold audio during ceiling edits, including rapid changes. It
is a nonlinear peak cap, not a
lookahead/true-peak limiter. Changing order can change audio. No added lookahead,
appended tails or automatic selection-edge fades. Concatenated ranges and first/
looped-pass differences follow the existing source preview policy.

`SourceChainControls.tsx` adds a compact list, one expanded value at a time, bypass,
up/down/remove icons and an add selector. Arrange converts current filter values;
Add can convert and append in one action. Max six, at least one stage; keyboard and
touch use ordinary buttons, with no drag-only dependency. Existing automatic
64 MiB waveform budget and explicit 256 MiB / 120-second Prepare budget remain.
Display PCM never feeds back into the live chain. Apply retains original audio and
records the whole chain in one Undo step. Saved recipes are audit metadata, not
an automatic active rack on reopen: current audio is already printed. Recall/edit
from a retained base needs explicit design to avoid double processing.

Next, in order:
1. Persistent native source streaming: respect the selected output device and
   existing audio ownership; bound stream/clock lifecycle, align dry/wet latency,
   update parameters without helper rerenders, isolate fault/cancel,
   and verify offline Apply parity. Native source Auto preview is still rendered.
2. Broader built-in chains: EQ/dynamics and time effects need parameter schemas,
   latency/tail policy and real DSP/render tests. Seamless add/remove/reorder needs
   bounded parallel graphs, fades and state-history policy; do not just reconnect
   an active graph. Add presets/recall only with explicit retained-base semantics.
3. Continue repeated-drag/source-window extremes, sustained load, WebKit/iOS and
   OS resident-memory measurements. Keep physical N5, the existing .41 human
   question and remaining freeze/restoration topology/detection work separate.

No native rebuild, hardware action, installed app replacement, tag or Apple upload.
Both user app sessions remain preserved; private machine details stay ignored.

Validation: **53 focused tests / 10 files**, production build, lint (full plus final
changed-file checks), **24 release checks**, the new muted chain GUI/DSP harness
and the legacy filter/waveform browser regression pass.

At 8, 44.1, 48, 96 and 192 kHz, audition/Prepare have **zero sample difference** and
excluded ranges/channels remain exact. Independent gain/clip-order expectations,
per-stage/global bypass and quiet-signal rapid ceiling ramps pass; the latter's
maximum absolute error is about 5.36e-8 against a 1e-7 float tolerance. Automatic/
prepared canvas pixels match. One-Undo Apply, Undo/Redo, recipe order/original
retention, linked/portable embedded-source reopen, unsupported-version rejection,
recording-start node cleanup and German 390 px six-stage layout pass.

The generated 20-second stereo six-stage fixture admits **38,400,000 estimated
bytes** and keeps one offline graph in flight while publishing only newest settings.
The checked latest render took about **160 ms**, full editor update **448 ms**
including debounce; no browser long tasks were observed after warmup. Maximum
heartbeat gaps were about 20.2 ms for rendering and 61.5 ms in the editor. These
are fixture observations, not timing/resident-memory guarantees. No Tauri/WebKit
or physical listening claim. [Sanitized evidence](evidence/source-effect-chain.json).
Full frontend suite was not rerun; historical broad-run timeout/retry remains at
its checkpoint. No native rebuild, installation or Apple upload.


## Native source audition foundation — 0.13.48 checkpoint

Historical status: the measured AU offline parity blocker below is resolved by
0.13.49. Continue at the latest checkpoint; native streaming UI remains hidden.

`NativeSourceAudition.ts` is internal and **not wired into SourceEditor**. It
builds a private full-clip project with one enabled AU/VST3 insert, unity clip/
track gains and no arrangement FX, fades, automation or output limiter. Input is
mono/stereo, 8–192 kHz, at least 2048 output frames and at most 120 seconds, also
subject to a 256 MiB allocation estimate (five stereo float copies at the larger
source/resampled length). Invalid PCM/effect/control values reject before native
ownership. Window PCM and effect state are copied before asynchronous work;
original sources and the editable project are untouched. This is an allocation
estimate, not a resident-memory ceiling or responsiveness qualification.

The first comparison exposed the arrangement's -3 dB center-pan treatment of mono
sources. The adapter now duplicates mono before stereo balance, preserving its
source level. This does **not** establish that a mono plug-in and a dual-mono
stereo instance sound identical: AU bandpass currently demonstrates a difference.

The adapter reuses `NativePlaybackController`, the native output clock, existing
warm dry history/latency compensation and the backend's exclusive playback/input
owner. Default-device resolution follows the selected macOS output. It stops on
output-change events, cancellation, natural end and faults; restarts wait for old
preparation/cleanup. Parameters, bypass and attenuating monitor gain update the
same session; edits during preparation are published when it becomes ready. A
late failed update cannot stop a replacement. `NativePlaybackController.play`
now accepts an optional source/project validity predicate and passes it through
snapshot upload/start. The eventual UI owner must supply Abort/current identity,
poll and stop on recording/arrangement start, source/selection changes and close.
No persistent state capture or Apply behavior is implemented by this adapter.

### Acceptance blocker and next implementation

`scripts/test-native-source-plan.mjs` compares actual repo-built helper renders
(the existing source Prepare path) with the production offline native graph of
the new plan. It uses generated 48 kHz mono/stereo impulses/tones and saved state;
Node pipes replace Tauri IPC. No native output queue, microphone, user bundle or
real-time scheduling is used. Default execution is a **strict gate and currently
fails**. `CRISPAUDIO_NATIVE_SOURCE_CHARACTERIZE=1` emits measurements while keeping
`parityAccepted:false`; a successful characterization run is not parity acceptance.
Private helper/fixture/browser locations belong in ignored handover files.

Measured maximum absolute differences: VST3 ADelay **0** in mono/stereo, stereo
AUBandpass about **1.16e-38**, mono AUBandpass about **0.01110**, and mono/stereo
AUPeakLimiter about **0.14159**. Limiter reports **192 samples** and its compensated
onset is correct; VST3 delay has the independently expected 960-frame delay with
explicit 0.02 parameters. All six static bypass comparisons have **zero error**.
Every fixture session/helper is closed. The limiter amplitude discrepancy remains
unexplained; do not infer a particular cause or loosen the parity threshold.
[Sanitized measurements](evidence/native-source-plan.json).

Continue in this order:
1. Isolate AU source-render vs stream channel layout, format/parameter/state
   initialization and first-pass history. Compare the original-channel helper
   path with the stereo graph before choosing mono semantics. Inspect
   `media/apple/Plugins.swift` (`processPlugin` and `streamPluginBody`). Fix the
   cause or implement a shared stream-based Prepare path with explicit saved-state,
   sample-rate/channel, crop/tail and original-retention behavior. Keep the strict
   gate; extend it to changed parameters, rates and retained-state-only cases.
2. Qualify native-owned real-time source playback with an isolated silent/null
   output harness: first/looped pass, continuous edits, aligned warm dry/wet,
   latency changes, cursor/end, output changes, preparation/stop races and failures.
   Existing timeline qualification does not establish source preview/Apply parity.
3. Wire a compact opt-in source preview control into the **shared Source Editor
   Play/Stop**, with explicit rendered fallback. Preserve selected output, audio
   owner exclusion, lifecycle cancellation, no double processing, and one-Undo
   Apply retaining original/recipe. Initially restrict ranges/channels/topology to
   qualified cases. If a mono insert creates stereo output, define its audition,
   saved-source and channel-selection behavior before enabling it. Preserve monitor
   headroom for hot source/plug-in output. Add UI tests
   for recording, selection/project/source changes, another preview and unmount.
4. Continue broader built-ins, state-aware recipe recall, seamless topology,
   waveform extremes/load/resident-memory, restoration/freeze gaps and physical
   N5 as already scoped. The unanswered .41 speech check stays pending; do not
   repeat it or operate the user's hardware/app sessions.

Validation: **50 focused tests / 3 files**, production build, full lint and
**24 release checks** pass; details are recorded in RELEASE_STATUS. The optional native comparison
**has an open strict parity failure**; characterization records rather than
accepts it. No source UI behavior, native helper code/build, installed bundle,
hardware, tag or Apple submission changed. Both original app sessions are kept.


## AU source-window fidelity — 0.13.49 checkpoint

The 0.13.48 comparison blocker is resolved for its measured fixtures. The old
errors were concentrated at the clip end, rather than a general limiter gain or
mono/stereo plug-in incompatibility. `media/apple/Plugins.swift::processPlugin`
now reads bounded chunks until the **entire requested window** is present. A short
non-EOF `AVAudioFile.read` is valid and must not silently shorten scheduled input.
An incomplete read rejects. Reads never extend beyond the selected source window.

The helper schedules one source buffer with zeroed **reported latency + 4096
frames** of input padding. Keeping input supplied through the final downstream
quantum preserves pending output inside the compensated window. The writer still
emits exactly the requested source-frame count; no output tail or following source
audio is appended. This adds padding and one small read buffer, not a second full
source copy. The helper also connects the AU directly to its explicitly formatted
manual output: an implicit main mixer produced a -3 dB mono level change at
44.1 kHz in the expanded test. Rates are bounded to 8–192 kHz; zero/out-of-bounds,
huge offsets and oversized durations reject before integer conversion/allocation.
The binary stream host, native input/clock code and project format are unchanged.

### Evidence and reproduction

- Compile the **complete media helper**, not only an isolated AU entry point, with
  the recipe in `media/build.rs`, into a separate test directory. Preserve live app
  bundles and their helpers. Use an explicit `CRISPAUDIO_TEST_MEDIA_HELPER` path.
- Run `python3 scripts/test-au-source-window.py`: **52 cases, zero maximum sample
  error**, four invalid ranges rejected cleanly, every source window frame count
  exact and no remaining children. This uses Python standard library only, generated
  float WAV, actual Apple AUBandpass/AUPeakLimiter and binary stream DSP. Cases cover
  mono/stereo, 1/127/128/129/4095/4096/4097/16384 frames, 8/44.1/48/96/192 kHz,
  nonzero offsets with nonzero outside guards, EOF windows, and saved-state-only
  restore. Fixture latency reaches 768 samples at 192 kHz.
- Run the existing `node scripts/test-native-source-plan.mjs` with explicit helper,
  VST3 fixture folder and muted browser setup: **strict gate now passes**. AU/VST3
  mono/stereo comparisons are zero except stereo bandpass denormals around
  1.16e-38; all six static bypass comparisons remain exact. 18 stream sessions /
  102 packets complete, with zero remaining sessions/children. Keep the strict
  threshold; no characterization override is required.
- `scripts/test-source-plugins.mjs` now mutes Chromium and uses the current editable
  parameter number's accessible name (the old duplicate `… value` field no longer
  exists). Actual AU source-editor scan, parameter render, bypass, Apply, saved
  state, original retention and one Undo pass. The initial stale selector timeout
  was a harness issue, corrected before the final run.
- **50 focused frontend tests / 3 files**, production build, full lint, changed
  script lint and **24 release checks** pass. No broad frontend or Cargo app suite
  was rerun. Complete Swift helper compile passes with existing SDK deprecation
  notices. [Sanitized evidence](evidence/au-source-window.json). The prior .48
  failure measurements remain in their historical evidence file.

The temporary isolated AU harness helped diagnose the issue; final evidence uses
all production Swift helper sources and the real command dispatcher. Private
candidate paths/build logs stay in ignored local handover files. Neither active
app bundle was overwritten, re-signed, quit or relaunched. This is a source change,
not an installed update, native source UI activation or Apple submission.

### Continue here

1. Qualify `NativeSourceAudition` against the **native-owned real-time clock** with
   an isolated silent/null-output harness. Verify continuous parameter edits,
   aligned warm dry/wet, latency changes, first/looped history, cursor/end, device
   changes, faults, cancellation and close/replacement races. Offline exactness
   above is necessary groundwork and does not cover these timing contracts.
2. Define sample-rate semantics before UI exposure: `NativeTimelineSnapshot`
   resamples sources to **48 kHz**, whereas helper Prepare processes at source
   rate. The 52 per-rate comparisons use equal-rate render and stream paths; they
   do not compare native-owned 48 kHz audition to original-rate Apply. Adopt a
   common resampling/processing contract or initially restrict streaming to
   48 kHz sources. Do not silently claim parity across those different graphs.
3. Wire a compact opt-in control into shared Source Editor Play/Stop, retaining
   rendered fallback. Initially admit only qualified full-clip/rate/channel cases.
   Abort and join on recording/arrangement/other-preview/selection/project/source/
   close transitions. Define stereo effects on mono sources, monitor headroom,
   state capture, original retention and one-Undo Apply; test UI lifecycle and
   failure messages before enabling the control. Keep native streaming hidden
   until that bounded acceptance is complete.
4. Continue broader built-ins, base-aware recipe recall, seamless topology,
   waveform load/resident-memory and remaining restoration/freeze cases. Physical
   N5 and the unanswered .41 speech check remain separate and pending. Do not
   repeat the hardware question or operate the user's active app sessions.


## Native source null-output qualification — 0.13.50 checkpoint

The production worker, PCM consumer and cursor publisher in
`src-tauri/src/native_audio_clock/live.rs` are shared with a test-only output driver.
The normal `run` entry point still opens its selected hardware AudioQueue with two
buffers. The null driver is not a runtime option or Tauri command; it is reached
only by tests in `live/null_tests.rs`. The standalone
[scripts/native-source-clock](../scripts/native-source-clock/README.md) executable
imports these production modules, replaces device inventory with a panic and
AudioQueue creation with an abort tripwire. It builds current repository helpers
through the media crate and avoids a Tauri app/bundle rebuild. Reuse the existing
Cargo target; standalone build output is ignored.

Null consumption uses a nominal 512-frame / 48 kHz cadence and two synthetic
pending buffers. The real native worker, graph, helper transport and real-time
process/scheduling modes run unchanged. Cursor mapping uses the shared publisher,
including finite end and nonzero loop starts. It does not observe hardware time.
An already-cancelled worker now exits before scheduling/starting an insert; the
new pre-cancel test verifies no stream or output opens and shutdown completes.

**15 native tests pass**, including seven actual-helper cases: exact 16,385-frame
first/last samples through a 192-frame-latency AU (error 0), live parameter/bypass/
monitor changes with one helper, a 96-frame VST3 delay retaining history over six
loops, held worker/cursor and accepted controls during pause, helper-loss/cancel
cleanup, latency-change rejection with latched zero output, and pre-cancelled
preparation. Shared tests cover malformed/reentrant consumer calls, ring wrap,
concurrent publication, dry history, parameter restore and clock/end mapping.
Every owned helper is joined/closed. These are short known fixtures and steady
control windows, not general plug-in, click-free-transition or load guarantees.
[Portable evidence](evidence/native-source-null.json).

`NativeSourceAudition.play` now rejects non-48-kHz sources **before PCM allocation
or upload**. `nativeSourcePlan` remains 8–192 kHz for offline qualification, but
native-owned playback resamples to 48 kHz while existing helper Apply runs at the
source rate. A future common-rate contract may broaden admission. Do not remove
the guard merely because the per-rate offline cases pass. **51 focused frontend
tests / 3 files**, production build, full lint, Rust format checks and **24 release
checks** pass. Full frontend and full Tauri app Cargo suites were not rerun. No
source-editor streaming control or installed app was changed.

Continue in this order:
1. Connect an opt-in native mode to **shared Source Editor Play/Stop** with short
   localized controls/help and rendered fallback. Initially admit 48 kHz full-clip
   cases only; define stereo effects on mono sources before enabling that case.
   Keep waveform/analysis expectations explicit (existing native snapshots are
   rendered), source originals intact, and Apply one Undo step.
2. Join the native owner before recording, arrangement or another preview takes
   over. Cover preparation/close/replacement races, source/project/range/channel
   edits, locks, Apply/Reset, device-change events and unmount in actual UI tests.
   Existing adapter unit tests and the null driver do not test this Tauri/UI wiring.
   Use isolated null-backed IPC/UI tests with queue/device traps; the existing
   muted native Live harness still opens an AudioQueue.
   Ensure first-pass saved state/parameters match Prepare, capture state only under
   a defined quiescence contract, and preserve monitor headroom. Qualify real-time
   vs offline process-mode differences before widening plug-in/rate support.
3. Qualify actual Core Audio timestamps and device UID selection/change/hotplug,
   hardware pause/resume, WebKit, physical latency/listening and sustained load in
   an isolated candidate when appropriate. Null output does not cover these. Keep
   the existing unanswered .41 speech question and physical N5 separate; do not
   operate or rebuild the user's active bundles to obtain these results.
4. Continue broader built-ins, retained-base recipe recall, seamless topology,
   waveform extremes/resident memory and the restoration/freeze cases already
   scoped in this handoff and DAW_GAP_ANALYSIS. Preserve the CometBeat and
   CrisperWeaver product boundaries.

No installed bundle replacement/re-sign/relaunch, hardware action, tag or Apple
upload. Private compiler/fixture locations and process details stay ignored.


## Native source ownership handoff — 0.13.51 checkpoint

`NativeSourceOwner` reserves a source preview before upload and synchronously
revokes an outgoing owner. Its retained promise joins pending preparation and
output cleanup even after the component releases its lease. A stale release
cannot remove the replacement owner. A cleanup error keeps admission closed
rather than opening an overlapping output; reload is required after such an
unrecoverable join failure. The coordinator itself has no device APIs.

`NativeSourceAudition` registers its existing Stop/close implementation with that
owner, checks its lease during preparation and joins old output even when a
replacement request fails validation. Arrangement (native and compatible), native
and compatible recording, input preview/calibration, rendered source audition,
takes and Mix A/B now await the barrier. Existing generation/abort/project checks
suppress cancelled starts after the wait. Native Record waits before inventory
and microphone authorization; the controller also checks before snapshot upload.
This handles an outgoing source owner; it is not a universal audio-owner manager.
Reverse transitions still require the source UI to stop/join the arrangement and
exclude active recording/other previews before reserving a source.

The native source UI remains hidden. Continue with compact shared Play/Stop and
rendered fallback, initially 48 kHz full-clip qualified stereo sources. Define
stereo-effect/mono output and headroom policies, original/preview and live controls,
and first-pass saved-state Prepare/Apply parity before activation. Wire source
project/range/channel/lock/reset/Apply/unmount invalidation and test actual UI
through a null-backed isolated IPC bridge with AudioQueue/device traps. The Rust
null driver tests DSP/core, not Tauri IPC; the old muted live harness opens real
hardware and must not substitute for that bridge. Then qualify Core Audio clocks,
UID routing/hotplug, WebKit and physical/load N5 separately. Broader accepted
restoration, recipe recall, waveform/scale and freeze work remains scoped above.

Validation: **2,175 frontend tests / 230 files** pass (two workers, 20-second
per-test ceiling), including **70 focused tests / 6 files** for ownership,
source audition, recording and transport. Production frontend build, full lint
and **24 release checks** pass. Rust/backend source is unchanged; the 0.13.50
15-test null-driver result remains prior evidence, not a new run. No browser,
Tauri IPC or physical-device qualification was performed for this change.
[Source ownership evidence](evidence/native-source-owner.json).
No native app build/install, audio hardware, tag or Apple upload. Both running
sessions and the pending .41 human question remain unchanged.


## Source plug-in first-pass state — 0.13.52 checkpoint

`SourcePluginEffects` now treats the state returned by effect selection
(`plugin-info`) as the stable starting state. Each render copies the current
parameters and that base before awaiting work. Render-returned state may include
processing history; it no longer seeds another preview or the saved recipe.
The recipe stores the request's base state plus its explicit parameters, reported
latency and identity. Apply still commits the prepared PCM, retains the original
and adds one Undo step. Old recipe metadata remains readable; no format migration
or automatic reprocessing is introduced. Selecting saved settings passes both
state and parameters to `plugin-info` rather than trusting state alone.

A parameter edit aborts the current job and invalidates the old plug-in draft
immediately, so Apply cannot silently commit earlier parameter values. Late
metadata/errors cannot replace newer work. Publication checks cancellation,
parent selection validity, project identity, recording and source-buffer identity.
Disable/unmount cancel pending work; received preview files are removed in finally.
EN/DE help describes Auto preview as repeated rendering. The browser regression
now checks immediate stale-Apply removal, stable request/recipe state and replay
of the saved recipe against applied PCM. It waits for bypass rendering to finish
before inspecting Apply and uses accessible button locators. Initial harness
attempts needed that wait/locator fix and explicit focus with canonical decimal
input; the final AU/VST3 runs enforce the requested values before proceeding.

Validation: **2,188 frontend tests / 231 files** pass (two workers, 20-second
per-test ceiling), including **13 source plug-in component cases**. Production
frontend build, full lint, the changed browser-script lint and **24 release
checks** pass. Backend source is unchanged; Rust suites were not rerun. The actual
AU/VST3 browser checks above are offline helper qualification, not native IPC or
physical audio acceptance.
[First-pass evidence](evidence/source-plugin-first-pass.json). Native streaming UI is still hidden: the remaining
work is shared opt-in Play/Stop, reverse owner joining/exclusion, 48 kHz full-clip
stereo admission, monitor headroom, live/original controls and a null-backed IPC/UI
bridge with queue/device traps. This checkpoint defines rendered first-pass state;
it does not establish plug-in realtime/offline equivalence or state capture from
a running graph. Mono/stereo policy, source/range/channel/lock/reset/Apply/unmount
UI invalidation and real device/WebKit/load/N5 acceptance remain as scoped in .51.
Broader recipe recall from retained originals, source FX, waveform/scale,
restoration and freeze tasks remain accepted and open.

No installed app replacement, native build, physical audio action or Apple upload.


## Native source browser null bridge — 0.13.53 checkpoint

The standalone native-source driver now has an explicit ignored stdin server.
`live/null_bridge.rs` is test-only; it calls the shared production worker/fill/
clock publisher with two synthetic pending blocks and no hardware queue. Normal
app builds have no null mode or command. Queue creation aborts and device inventory
panics in the standalone executable. The server admits one bounded stereo 48 kHz
source, one explicitly trusted master fixture, muted output and no device override.
Production `Snapshots` validates CPS1 uploads; `LiveControl` and real-time AU/VST3
helper processing are unchanged. Command dispatch and fixed owner identity are
test doubles, not the app's Tauri command/window registry.

[scripts/fixtures/nativeSourceBridge.mjs](../scripts/fixtures/nativeSourceBridge.mjs)
uses a bounded JSON-line child-process wire with per-command/shutdown deadlines.
[scripts/test-native-source-bridge.mjs](../scripts/test-native-source-bridge.mjs)
serves a blank browser fixture, imports the real `NativeSourceAudition` and runs
its upload/control/close path. The app's CPS1 binary packet is unchanged; only the
test wire wraps it in a JSON byte array. EOF joins an abandoned active preview and
reports zero sessions, snapshots and bytes. Request/response limits are 2 MiB and
test sources at most ten seconds. Pure server tests reject untrusted/nested native
racks, unsupported/hardware commands and malformed/incomplete uploads. Portable
setup is in the [driver README](../scripts/native-source-clock/README.md).

Validation: **19 standalone Rust tests** pass: seven actual-helper cases, eight
shared pure cases, three new admission/upload cases and the inactive opt-in server
entry. **44 focused frontend tests / 3 files**, production build, full lint, Rust
format checks and **24 release checks** pass. Full frontend and full Tauri app
suites were not rerun; .52's 2,188 frontend tests / 231 files remain prior evidence.
The final browser run opened 13 native sessions, joined every worker/helper and
finished with zero sessions, snapshots and retained PCM bytes, including an active
preview abandoned at EOF. Both AU and VST3 passed live controls/warm bypass/monitor
level, replacement/external handoff, output change, cancellation at held upload
and late-start replies, helper fault and finite end.
[Bridge evidence](evidence/native-source-bridge.json).
This bridge qualifies the frontend adapter with production DSP; it does not yet
qualify the actual Source Editor controls, Tauri commands/window ownership,
WebKit, Core Audio timestamps/routing/hotplug or physical/load N5. No native app
bundle was built or replaced; both active sessions remain preserved.

Continue with shared Source Editor Play/Stop and a compact opt-in native mode,
using this bridge for the actual editor UI tests. Start with full-clip stereo
48 kHz cases. Join/stop the arrangement before source start, exclude recording and
other previews, and retain .51 outgoing-source ownership. Lift selected plug-in
configuration (stable base state plus copied parameters from .52) without feeding
running DSP history into Prepare/Apply. Define monitor-only headroom/limiter policy
and Original/Preview behavior, retain originals and one Undo, and label live native
waveform/analysis limitations. Test pending-start replacement, source/project/
range/channel/lock changes, Reset/Apply, output change and unmount in the actual
editor. Keep rendered fallback and visible failures; do not silently fall back after
a native fault or enable unsupported rate/channel cases. Broader plug-in/process-
mode equivalence, mono output semantics, seamless topology, recipe recall,
waveform/scale, restoration/freeze and the platform/device checks remain open.


## Shared native source controls — 0.13.54 checkpoint

`SourceEditor` now offers **Rendered** (default) and **Native · Preview** after
selecting an external Mac effect. Initial native admission is one whole unretimed
stereo 48 kHz clip, 2048 frames–120 seconds, all channels. Play/Stop is shared;
parameters, warm Original/Preview bypass and editable monitor level update one
running graph. The compact toolbar remains visible while scrolling. Details stay
behind the mode information button; narrow desktop layouts wrap controls.

`useNativeSourcePreview` owns preparation, serialized control/polling, generations
and cancellation. Source start stops Web Audio auditions and joins existing native
arrangement output. A cancellable audition event rejects active input preview,
calibration or recording; input/recording requests cancel pending source starts.
The existing outgoing source lease remains held until close/join finishes.
Source/buffer/project/range/channel/loop/mode/lock changes, recording, arrangement,
output changes, Reset and unmount stop native playback. Faults remain visible;
Rendered recovery is explicit. There is no automatic engine switch after failure.

Native monitor gain initially stays at −12 dB or lower. Its private source plan
enables a −1 dBFS sample-peak limiter, without changing the unprotected adapter
qualification default. It is not true-peak protection. Render preview first joins
native output, then prints a fresh helper pass from the stable .52 base state and
copied parameters. Apply joins before persistence and commits that prepared PCM,
retaining the original and one Undo. Neither monitor control enters audio or recipe.
Native waveform/analysis remain labelled source/prepared snapshots. Auto preview
is disabled in Native. A latency-changing plug-in parameter can stop playback;
loop history and real-time process mode need not equal a fresh offline pass.

Validation: **2,204 frontend tests / 233 files**, **61 focused tests / 5 files**,
full lint, production build and **24 release checks** pass. The actual editor
browser run used real AU/VST3 helpers and production Rust processing, starting and
joining 17 native sessions with zero retained snapshots/bytes. Raw Apply matched
every helper sample; monitor output was separately limited. EN/DE layouts fit
1440/375-pixel desktop Chromium viewports. Microphone access is trapped; every
browser Web Audio context is an offline substitute. The Rust core is unchanged;
.53's 19 native tests remain prior evidence, not a new full app test run.
[UI evidence](evidence/source-native-ui.json) ·
[portable runner setup](../scripts/native-source-clock/README.md#actual-source-editor-controls).
Both running app sessions remain unchanged; no native app bundle, install, release
tag or Apple upload was made.

### Continue in this order

1. **Actual native command/owner acceptance:** extend the isolated qualification
   setup without replacing either running app. Exercise Tauri upload/start/status/
   update/close and window destruction against actual window-bound registries;
   recording-exclusive conflicts must reject cleanly. Test pending upload/start,
   source↔arrangement handoff, input-preview refusal, project/close/shutdown and
   cleanup after helper failure. The null bridge deliberately substitutes dispatch,
   owner identity and time; do not count it as evidence for these app paths.
2. **Physical/platform acceptance:** follow N5 and the recording protocol using
   explicit user actions, preserving the existing pending recording check. Verify
   selected speakers/headphones, default/explicit output changes, disconnects,
   helper/device loss, WebKit resume/lifecycle, measured latency and sustained load.
   Keep Rendered default and Native opt-in until acceptance supports a change.
3. **Broader source semantics:** add generated mono/other-rate/partial-range cases
   only with explicit output mapping, resampling, latency and fresh-state Apply
   parity. Qualify additional trusted plug-ins and real-time/offline mode behavior;
   define tails and seamless topology separately. Do not enable unsupported cases
   merely because the internal offline plan accepts them.
4. **Waveform/recipe/scale:** add bounded native snapshots with cancellation,
   memory admission and honest stale/source labels; retain a separate monitor path.
   Implement actual recipe reprocessing from retained originals, then expand
   resident-memory/long-file handling. Continue restoration material/listening and
   freeze mixed-rack/state/portable-reopen acceptance from their existing scopes.

Composition and ASR/TTS creation stay with CometBeat and CrisperWeaver. Candidate
source is not a new installed build, TestFlight upload or completed DAW roadmap.


## Native teardown admission — 0.13.55 checkpoint

The normal Mac window/exit handlers now call `native_audio_lifecycle`: revoke
snapshot admission first, then close recording and playback owners, then continue
file/helper cleanup. Previously, playback could be admitted after its owner's
close finished but before snapshot revocation. A blocked join also left uploads
open during teardown. Validation-app cleanup now revokes admission before its
existing cancel/shutdown actions too.

`NativePlayback::start_with` contains the production owner/snapshot/range checks,
recording exclusion, locked session publication and worker result handling.
The Tauri command delegates to it with the existing real device-selection and
`live::run` closure. There is no runtime null setting or alternate app command.
`Session::join` explicitly retains its mutex through worker completion, including
concurrent close callers; status/result ownership remains until registry close.

Validation: **8 new focused default-app tests** pass. The complete Mac library
suite with `native-validation` passes **72 tests**, with **8 intentionally ignored**
(one physical output case and seven helper cases reserved for the isolated driver).
Generated CPS1 PCM uses the real snapshot registry; bounded synthetic workers
replace device/DSP preparation. During a blocked join, revoked entries are gone
but the worker retains its 32,768-byte accounting lease; after join bytes are zero.
Tests also cover preparation failure, cross-owner access/cancellation, recording
exclusion, fault/panic ownership, concurrent joins and already-admitted preparation.
Full lint, production frontend build, Rust formatting and **24 release checks**
pass. Frontend logic is unchanged except the About version; .54's 2,204 frontend
and 17-session UI/null-bridge results remain prior evidence, not new runs.
[Teardown evidence](evidence/native-teardown-admission.json).
No app bundle was built/replaced; running sessions and hardware stay untouched.

### Remaining acceptance

1. Invoke the actual Tauri commands through an isolated app/window without
   replacing either running session. Cover binary upload, start/status/update/
   close, cross-window calls, actual destruction/exit events, pending starts and
   native recording-exclusive conflicts. Tests of core methods and cleanup
   coordinators do not establish IPC or event-delivery acceptance.
2. Continue WebKit/device/listening/timing/hotplug/load N5 checks, preserving the
   existing pending recording question and Rendered default. Do not use the old
   muted Live harness as a hardware-free check: it opens a real AudioQueue.
3. Resume broader source rate/channel/range semantics, bounded native waveform
   snapshots, original-based recipe reprocessing, scale, restoration and freeze
   acceptance as scoped in the .54 checkpoint and gap analysis.

No feature admission was broadened; the .54 source UI remains opt-in for whole
stereo 48 kHz clips. CometBeat and CrisperWeaver keep their product boundaries.


## Tauri native command IPC — 0.13.56 checkpoint

Snapshot/playback commands now accept `WebviewWindow<R>` for `R: Runtime`; command
names, argument casing and production behavior stay the same. The ordinary Wry
path still selects the real output and calls `live::run`. A dev-only Tauri test
feature enables MockRuntime. A private `cfg(test)` output factory supplies bounded
synthetic workers only for that runtime; an unconfigured mock fails before device
lookup, with a separate pre-inventory tripwire. The factory/field do not exist in
normal app builds. No runtime null setting or new app command was added.

`commands/native_playback/ipc_tests.rs` creates two mock WebviewWindows and invokes
the actual generated handlers through `tauri::test::get_ipc_response`, with bounded
caller waits. Tauri supplies window labels and managed production state. Raw CPS1
upload passes through the real `Request` argument; JSON bodies, wrong casing and
invalid types follow normal command decoding. Tests cover cross-window snapshot/
session/control isolation, incomplete/non-finite upload rejection, valid controls,
recording leases, fault status and error-close release, delayed close replies and
pending-start retirement via the production cleanup coordinator. Mock workers own
generated PCM until joined; cleanup checks zero retained entries/bytes. The correct
macOS app origin is `tauri://localhost`; the minimal mock context rejects a remote
origin. The mock builder registers this command subset, not the entire shipped
app builder; this does not validate shipped capabilities or full registration.

Validation: **9 new IPC tests** pass with the normal test build, and the same
nine pass with **8 parallel threads**. The full Mac library suite with
`native-validation` passes **81 tests / 8 ignored**. The non-test Mac library
check with validation features also passes, compiling the real Wry/device path
without the test factory. Full lint, production frontend build, Rust formatting
and **24 release checks** pass. The frontend's .54 2,204-test/233-file and browser
17-session results remain prior evidence; those suites were not rerun.
[IPC evidence](evidence/tauri-native-command-ipc.json).

On macOS, from the repo root, reusing its existing Cargo target:

```sh
CARGO_TARGET_DIR="$PWD/src-tauri/target" cargo test \
  --manifest-path src-tauri/Cargo.toml --locked --lib \
  commands::native_playback::ipc_tests -- --test-threads=1
```

No trusted plug-in fixtures are required: these IPC workers never render audio.
The test factory is used **only by MockRuntime**; even a test-build Wry command
still uses real output. Do not confuse it with a hardware-free Wry runtime mode.

### Continue in this order

1. **Real runtime/event acceptance:** qualify Wry/WebKit binary IPC and actual
   native-window destruction/exit using a separate isolated setup, preserving both
   running apps. Tauri MockRuntime does not deliver OS window events; the test
   explicitly calls the production teardown coordinator. It does not qualify
   WebKit resume, native event delivery or shipped capabilities.
2. **Combined DSP/command acceptance:** connect an isolated, explicit null-output
   test process to the actual command/owner path, retaining hardware traps. This
   checkpoint's IPC workers are synthetic; .54 qualifies actual UI/DSP through a
   separate child-process dispatch double. Do not present the two runs as one
   end-to-end real-runtime/hardware result. Verify actual native recording command
   conflicts separately; these tests use the real recording lease without capture.
3. **Physical N5:** selected speakers/headphones, output changes/disconnect,
   native helper/device loss, actual clocks/latency/listening and sustained load.
   Preserve Rendered default, Native opt-in and the existing pending recording
   question. A muted ordinary Live run still opens hardware; never use it as null.
4. **Independent source work:** broader rate/channel/range/state parity, bounded
   native waveform snapshots, original-based recipe reprocessing, scale,
   restoration and freeze acceptance remain as scoped in .54 and the gap analysis.

5. **Build turnaround and footprint:** `media/build.rs::build_helpers` recompiles
   Swift and VST3 sources when the root build script reruns for a version/feature
   change. Add reuse only with a complete source/vendor/toolchain/SDK/target/flags
   cache key, verified outputs and atomic publication. Keep embedded helpers and
   staged signed sidecars consistent; never reuse the previously stale AU helper.
   Test source/SDK/flag invalidation and missing/corrupt outputs. Reuse the existing
   Cargo target and preserve live app bundles rather than creating another cache.

No installed app, microphone, output-device setting or live session is changed by
these tests. Product boundaries with CometBeat and CrisperWeaver stay in force.


## Native helper build cache — 0.13.57 checkpoint

The shared build-only crate [`scripts/native-helper-build`](../scripts/native-helper-build/README.md)
replaces duplicate unconditional Swift/VST3 compilation. Embedded development
helpers and staged sidecars reuse one verified generation under the existing
Cargo target. Its content key covers source/vendor files, the complete selected
SDK/toolchain, target and the recipe/flags. No timestamp-only shortcut or adoption
of old unreceipted binaries is used. Full hashing has a warm-build I/O cost;
optimized hashing and canonical-file deduplication keep that bounded by the inputs.
Compiler module caches stay in owned temporary directories and are discarded.

A process lock protects verification/publication/staging. Outputs require matching
SHA-256, executable permissions and the requested Mach-O architecture. Failed builds
preserve the previous cache/output. Atomic cache publication and individually
atomic copies recover after interruption; copies are separate files so bundle
signing cannot mutate the cache. A successful build stages both helpers, but the
two output copies are not one filesystem transaction. Only one cache generation
is retained. See the crate README for reuse, cleanup and regression commands.

Validation results are recorded in [cache evidence](evidence/native-helper-build-cache.json).
No live bundle, audio device, microphone, installation or Apple submission is part
of this source checkpoint. The installed baseline and isolated recording preview
remain separate from the new source version.

### Continue in this order

1. **Real Wry/WebKit and OS events:** use a separate isolated identity/setup to
   qualify binary upload/close and actual window-destroy/exit delivery, preserving
   running sessions. Snapshot-only checks can progress without starting playback.
   The .56 MockRuntime factory cannot silence Wry; Wry still opens real output.
2. **Combined DSP/command ownership:** connect a dedicated test-only null sink to
   actual command/owner handling with hardware traps. Cover recording-command
   exclusion, delayed start/close, teardown and zero retained snapshots/helpers.
   Keep .54 UI/DSP and .56 mock IPC evidence separate until this is qualified.
3. **Physical N5:** selected outputs, hotplug/device/helper failure, clocks,
   latency/listening and sustained load. Retain Rendered default and Native opt-in;
   do not repeat the pending isolated recording question or automate microphones.
4. **Independent source editing:** explicit mono/rate/range/state parity before
   broadening native admission; bounded native effect waveform snapshots;
   original-based recipe reprocessing; scale/memory, restoration and reversible
   freeze acceptance. Scope remains in .54 and the gap analysis. Composition and
   ASR/TTS creation stay with CometBeat and CrisperWeaver.

The build-turnaround task from .56 is implemented here. Future cache work should
follow measured defects: preserve complete keys, corruption detection, signing
isolation, a single current generation and source freshness when improving speed.

Validation for .57: **13 cache tests**, full Mac app library **81 passed / 8 ignored**,
non-test Mac library check, production frontend build, lint, formatting and **24
release checks** pass. The fresh check took 213.64 seconds; a forced rerun of both
build scripts took 94.50 seconds with two cache hits and no helper compilation.
These are observations on a busy host, not a controlled benchmark. The published
cache is 916,520 bytes. Actual embedded/staged/alias checksums match, with staging
inodes separate from the cache. The full frontend suite and actual AU/VST DSP
fixtures were not rerun; prior evidence remains separate.


## Real-runtime snapshot qualification — 0.13.58 checkpoint

The user reaffirmed the full ordered [audio workstation roadmap](AUDIO_WORKSTATION_ROADMAP.md).
The stale gap-table entry calling freeze missing is corrected: bounded reversible
freeze exists; streaming/group/bus/routing expansion remains open.

A dedicated debug Mac executable now qualifies actual Wry/WebKit snapshot commands
and OS window/app lifecycle. It embeds only two test assets, uses a distinct
identity and WebKit store, registers no playback/recording commands and defines
input/output AudioQueue abort guards. The runner verifies those symbols and actual
embedded identity before signing/running a fresh temporary bundle. Existing live
app bundles are preserved. Production and QA call the same extracted window
resource-cleanup and app-shutdown functions; their ordering is unchanged.

The finalized two-asset runtime run passes, including exact planar stereo sample
verification through a bounded no-insert graph. Real raw CPS1 upload, invalid JSON/nonfinite/incomplete requests, Unicode metadata,
cross-window ownership, peer destruction with an unfinished upload, revoked
admission, explicit close and actual Exit cleanup pass. The final run retains one
sealed snapshot before Exit, then reports zero entries/bytes and closed admission.
Ordinary app Mac library **81 passed / 8 ignored**, non-test library check, build,
lint, formatting and **28 release checks** pass. Full frontend and actual audio
DSP/helper fixtures were not rerun. See [protocol](NATIVE_RUNTIME_QUALIFICATION.md)
and [evidence](evidence/native-runtime-snapshots.json).

This is snapshot-only, subset-registration acceptance. It does not qualify the
complete product builder/capabilities, React transport, running workers/native-insert DSP,
recording conflicts, sandbox/Store signing, persistent-store relaunch or physical
audio. The .54 UI/DSP bridge and .56 mock IPC results remain separate evidence.
Only the temporary ad hoc QA bundle was built/signed; no product install, tag,
Apple upload or microphone/device action is included.

### Next work

1. **Combined command/DSP ownership:** qualify actual command handlers, admitted
   playback owners and production DSP in a dedicated test-only null-output process.
   Keep hardware guards. Cover delayed start/close, parameter/bypass/state behavior,
   recording command conflicts, window/exit retirement and zero retained workers,
   helpers and snapshots. The existing MockRuntime factory works only for Mock;
   normal/test Wry playback still opens real hardware. Do not weaken that boundary
   or claim that this snapshot-only executable provides a Wry null playback mode.
2. **Physical/signed/platform N5:** continue only with real device/user availability,
   preserving installed/recording-preview sessions and the pending human question.
   Keep Rendered default and Native opt-in; no repeated question or automated mic.
3. **Independent product work:** source-format/range/state parity, bounded native
   effect waveform snapshots and original-based recipe recall, then measured paging/
   waveform caches, monitoring/plug-in usability, session/delivery, restoration and
   recorded-audio timing. Full acceptance criteria are in the new ordered roadmap;
   software work need not wait for unavailable physical checks.


## Native command and DSP qualification — 0.13.59 checkpoint

Actual generated command handlers, production snapshot/playback registries and
native worker/ring/graph now run together through MockRuntime windows and an
explicit synthetic PCM consumer. Existing MockRuntime-only factory restrictions
are unchanged. No runtime null setting, output hook or field is added to ordinary
app builds. Recording-start accepts a generic Runtime for actual command exclusion
testing; the ordinary Wry path, command name/arguments and capture code are unchanged.

Tests live under the existing IPC fixture, gated by `cfg(test)` and both explicit
QA features. They define queue-creation and CoreAudio property-query abort guards;
the dedicated runner verifies all four definitions before running only that exact
namespace. Test-only null consumption adds a bounded observer and helper count.

Six default cases pass; the explicit trusted-system-AU run passes all seven. Checks
cover finite PCM gain, live controls, pause/resume, actual recording-command
exclusion, the reverse recording lease, cross-owner control rejection, blocked
consumer cancellation/join, owner/app retirement, ring fault/error close, real
limiter gain changes/bypass without another helper and forced helper-loss cleanup.
Both actual AU helper sessions join/reap; retained snapshot bytes return to zero.
Ordinary Mac library tests remain **81 passed / 8 ignored** and the non-test library
check passes. Runner/refusal/timeout cleanup checks bring the release suite to **33 tests**.
Production frontend build, full lint and Rust formatting also pass.
[Protocol](NATIVE_COMMAND_DSP_QUALIFICATION.md) · [evidence](evidence/native-command-dsp.json).

This combines commands and real DSP **with MockRuntime**, not Wry playback. Native
retirement is called through the production coordinator, not delivered as OS events
here. Real Wry snapshot/events (.58) and actual React/DSP (.54) remain separate
results; do not combine them into full product/platform/hardware acceptance.
Only the trusted Apple effect runs; no device, physical microphone, app bundle,
installation, tag or Apple upload is part of this source checkpoint.

### Next work

1. **Source-editor formats/ranges:** continue the independent product work now;
   physical checks need not stall it. Start with explicit whole mono 48-kHz source
   audition before broader rates/ranges. `src/audio/engine/NativeSourceAudition.ts`
   already duplicates mono to stereo to keep center level neutral; reuse that plan
   rather than adding another conversion. Qualify source UI admission, first/looped
   passes, channel shape, native/rendered parity, original retention and one-Undo
   Apply before enabling each case. See the .54 scope and ordered roadmap.
2. **Native FX waveforms and recipe recall:** bounded snapshots with stale/cancel/
   memory guards; reprocess recalled recipes from retained originals. Preserve
   responsive controls and distinguish waveform snapshots from instantaneous audio.
3. **Remaining acceptance:** full actual Wry command/worker/DSP ownership requires
   a separate explicit guarded setup; this checkpoint does not provide a Wry null
   playback mode. Ordinary/test Wry still targets real output. Physical/signed/
   platform N5 remains device/user dependent, with Rendered default and Native
   opt-in. Preserve running apps and do not repeat the pending recording question.
4. **Broader product phases:** measured paging/waveform caches, monitoring/plug-in
   UX, sessions/delivery, restoration and recorded-audio timing remain fully scoped
   in [AUDIO_WORKSTATION_ROADMAP.md](AUDIO_WORKSTATION_ROADMAP.md). Do not reintroduce
   composition or ASR/TTS creation from the companion apps.


## Whole mono source audition — 0.13.60 checkpoint

Native source preview now admits whole, unretimed mono or stereo 48-kHz clips,
all channels, 2048 frames to two minutes. Rendered stays default. The existing
source adapter copies mono at unity into both stereo monitor channels before
panning. It never replaces the mono source with that monitor buffer. Render preview
still stops/joins the owner and runs a fresh helper pass; Apply retains the helper's
channel count and raw samples, excluding monitor gain and the private limiter.
Original media and one Undo step remain available. EN/DE help describes the scope.

Entry points: `SourceEditor.tsx`, `NativeSourceAudition.ts`,
`tests/unit/audio/NativeSourceAudition.test.ts`, `scripts/test-source-native-ui.mjs`.
Run the actual editor/null-DSP runner twice, default stereo and
`CRISPAUDIO_TEST_SOURCE_CHANNELS=1`; setup and hardware guards are documented in
`scripts/native-source-clock/README.md`. Check finite end, loop/live controls,
mono bypass unity on both outputs, fresh render/Apply shape and exact PCM,
retained original/Undo, cancellation and zero retained worker resources.

Next ordered work:
1. Qualify and then admit explicit partial source selections (first one contiguous
   all-channel 48-kHz range), including source offset, joined cursor, reset/change
   cancellation, first/looped processing and fresh Apply boundaries. Do not simply
   relax the UI guard: current native input contains the whole clip, and rendered
   preparation expects whole-clip PCM. Define selected-window/history/tail semantics
   before modifying either. Keep multiple ranges and individual channels excluded
   until their own tests pass.
2. Qualify other rates independently against actual helper renders: source-clock
   boundaries, resampling length/latency and Apply channel/sample-rate shape. Offline
   plan support alone does not qualify native audition. Keep 48 kHz admission.
3. Add bounded native FX waveform snapshots, stale-generation rejection and clear
   source/prepared/live semantics; do not send unbounded callback PCM into React.
4. Recall printed recipes from retained originals with one Undo; preserve original
   offsets, avoid cumulative reprocessing, and test reopen/Redo/cancellation.
5. Continue the ordered workstation roadmap: measured long sessions/memory,
   monitoring/plug-in UX, session/delivery, restoration and recorded-audio timing.

The .59 MockRuntime+DSP and .58 actual Wry snapshot/lifecycle evidence remain
separate. This editor/null-DSP work does not qualify actual Wry playback, physical
output/recording, arbitrary plug-ins, sustained load or signed/mobile packaging.
Keep the installed baseline and isolated recording preview sessions intact; no
installation, release tag or Apple upload is included in this source checkpoint.

Validation: actual editor/null-DSP checks pass for mono and stereo (18 sessions
joined each, zero retained snapshots/bytes, exact applied PCM and preserved channel
count). Full frontend run: 2,204 passed and two unchanged tests timed out; an isolated
one-worker rerun of those tests plus source adapter/hook/plug-in checks passes all
65 tests in five files. Build, full lint, final runner lint and 39 release checks
pass. No production Rust/DSP change; prior native results remain separate evidence.
[Source preview evidence](evidence/source-native-ui.json).

The preceding .59 Mac CI failed because `rust-cache` strips the helper cache's
ownership/manifest files before saving target artifacts. Hosted CI/release workflows
now reset only that restored helper cache, before Cargo starts, at the target root
and two known Mac triples. Six tests cover partial restores, scope, refusal outside
Mac CI and symlink protection. Normal build ownership validation is unchanged;
Rust dependency caches remain available. Verify the new Mac CI result after push.


## Contiguous source selection — 0.13.61 checkpoint

Native source preview now accepts one contiguous selection of at least 2048
samples within an unretimed mono/stereo 48-kHz clip, with all channels selected.
The entire clip remains limited to two minutes and the existing allocation budget.
Rendered stays default. No extra dialog or transport is added.

`NativeSourceInput.range` is a half-open clip-relative sample interval. The plan
validates it before allocating/uploading and retains the complete clip PCM.
`NativeSourceAudition` sets the native start/end/cycle boundaries and subtracts the
selected start from its reported position. SourceEditor maps that relative position
back to selected samples without repair audition padding. The production worker
already processes the full clip history before emitting the selected interval;
no worker, ring, helper DSP or native app command changes are required.

Loops retain DSP history and stop at the selected end; tails outside the interval
are excluded. Render preview still joins native playback and processes the whole
clip in a fresh helper pass. Existing Apply replaces only selected samples,
retaining the rest byte-for-sample, original source/offset and one Undo. Live
history and real-time/offline plug-in modes can still differ from that fresh pass.

Hardware-free qualification entry points:
- `scripts/test-source-native-ui.mjs`: set `CRISPAUDIO_TEST_SOURCE_RANGE=1`,
  source channels 1 and 2 separately. The generated source has distinct audio
  outside a clip starting at a nonzero file offset; select its middle half.
- `scripts/native-source-clock`: rebuild its explicit test executable. The bridge
  retains at most 4096 consumed floats plus a frame counter for comparisons;
  `bridge_capture` is a test-only endpoint, absent from the app.
- Four strong queue/property abort guards are retained with `black_box`; the Node
  bridge verifies their actual linked symbols before launch. An older driver
  whose unused guard was stripped is explicitly refused. Existing muted-wire
  admission stays enforced. Trusted helper children remain outside these parent
  guards; this is not an arbitrary plug-in sandbox.
- `NativeSourceAudition.test.ts`: full history PCM, selected start/end/loop, relative
  clock, unchanged input/state and invalid/short bounds rejected before allocation.

Next ordered work:
1. Other rates: qualify actual resampling length, selected boundary rounding,
   latency, helper state and fresh Apply rate/channel shape before admitting them.
   `nativeSourcePlan` offline support alone does not qualify native playback.
2. Individual channels and multiple ranges need explicit processing/history/clock
   semantics. The production native loop supports one interval, not joined ranges;
   do not relax UI guards without a defined graph/cursor/Apply implementation.
3. Bounded native FX waveform snapshots: debounced helper preparation, cancellation,
   generation/source/parameter identity, memory limits and honest snapshot labels;
   preserve responsive playback and monitor-only gain exclusion.
4. Original-based recipe recall: restore retained source/offset, process fresh from
   the original, avoid cumulative effects; cover Apply, Undo/Redo, reopen and stale
   results with bounded asset ownership.
5. Continue measured long sessions/memory, monitoring/plug-in UX, session/delivery
   and restoration/recorded-audio timing from the accepted workstation roadmap.

Actual Wry playback/product registration, physical recording/output, timing/load,
arbitrary plug-ins and signed/mobile acceptance remain separate. Preserve the
installed baseline and isolated recording preview; no install/tag/upload here.

Validation: **2,215 frontend tests in 233 files**, 56 focused source tests in three
files, build, full/final runner lint, 39 release checks and 21 standalone native
checks pass. Final actual editor/null-DSP runs pass for mono and stereo: **19
sessions joined each**, zero retained snapshots/bytes, exact first-pass and later
loop samples for the trusted delay fixture, and exact partial Apply including
unchanged outside samples/original offset. Short/multiple ranges stay gated.
EN/DE controls fit 1440/375-pixel desktop Chromium viewports; this is not iOS.
[Evidence](evidence/source-native-ui.json).

Both preceding .60 general CI and iOS checks succeeded, confirming the Mac helper
cache restore repair. Refresh this checkpoint's newly triggered CI after push;
there is no Store submission or physical audio validation in a main-branch push.


## 44.1-kHz source audition — 0.13.62 checkpoint

Source preview admits 44.1/48-kHz mono/stereo, one contiguous all-channel selection
of at least 2048 source samples, unretimed clips up to two minutes and the existing
full-history memory bound. Rendered remains default; all other rates remain gated.
The mode label is now **Native · 48 kHz**, with EN/DE help explaining that native
converts before effect processing while fresh Rendered processes at source rate.
Sample-rate-sensitive and nonlinear effects can differ; this is not a promise of
arbitrary cross-rate plug-in equivalence. Apply keeps the original source rate,
length, channel count and exact prepared samples, preserving outside audio/Undo.

`NativeSourceAudition` admits only the two qualified rates and anchors its relative
cursor to the rounded 48-kHz start boundary. `SourceEditor` admits the same rates.
Existing `NativeTimelineSnapshot` performs bounded Web Audio conversion and checks
cancellation/current identity after the conversion, before any native admission.
New tests cover abort, supersession and converter failure at that extra await;
no Rust worker, native app command or rate-conversion implementation changes.

Qualification uses the existing guarded driver (four linked abort symbols checked
before launch). The actual editor runner accepts `CRISPAUDIO_TEST_SOURCE_RATE`:
- 44.1-kHz mono and stereo with odd sample bounds, source offset, all existing
  lifecycle/control/Apply checks, plus a 48-kHz stereo regression.
- A generated 997/9701-Hz signal and impulse through trusted minimum-delay VST3:
  first 2048 consumed frames against a fresh 48-kHz helper render of identically
  converted input; finite/looped playback, whole clip and minimum head/tail counts,
  rounded clock and intact originals. A separate metric records the difference
  from original-rate processing: the plug-in's one-sample minimum delay has a
  different duration at each rate. This does not qualify arbitrary plug-ins.
- A 0.125-second delay history check remains separate: 44.1-kHz comparisons allow
  1e-5 full-scale error after conversion, versus 1e-6 at 48 kHz. Apply remains an
  exact original-rate comparison, with no monitoring conversion printed into it.

Next ordered work:
1. Bounded native FX waveform snapshots: fresh helper render at source rate,
   debounce/cancel, source/selection/parameter/state generations, bounded memory,
   honest snapshot labels distinct from instantaneous native 48-kHz output. Use
   a helper/offline graph; muted Live/capture paths can open hardware queues and
   must not be repurposed as offline waveform renderers. Do not
   stream unbounded callback PCM to React or block native playback for drawing.
2. Original-based recipe recall: start from retained originals/offsets, avoid
   cumulative processing; preserve original assets, one Undo and redo/reopen/stale
   result behavior, with existing helper-state/latency constraints.
3. Other rates, individual channels and multiple ranges each need their own
   conversion/history/clock/Apply evidence. Do not admit the offline plan's entire
   8–192-kHz range or join native intervals by relaxing UI guards alone.
4. Continue the accepted long-session/memory, monitoring/plug-in UX, sessions/
   delivery and restoration/recorded-audio timing roadmap. Actual Wry playback,
   physical device/timing/load, arbitrary plug-ins and signed/mobile acceptance
   remain separate; preserve running baseline and recording-preview sessions.

Validation: **2,220 frontend tests in 233 files**, 76 focused source/snapshot tests
in four files, build, full/final runner lint and 39 release checks pass. Final editor/
null-DSP runs pass for 44.1-kHz mono/stereo and 48-kHz stereo: **24 sessions joined
each**, zero retained snapshots/bytes and exact source-rate Apply/outside samples.
Changing-signal finite/looped native output matches the fresh 48-kHz processing
reference exactly. Whole clips and minimum head/tail selections finish with exact
native counts (2,229 frames for 2,048 source samples at 44.1 kHz; 2,048 at 48 kHz).

The constant 44.1-kHz delay comparison to original-rate processing differs by at
most 7.093e-6 full scale, within the explicit 1e-5 conversion tolerance. The dynamic
fixture also reports a separate difference between processing rates; this is not
presented as arbitrary plug-in parity. The existing guarded Rust driver is unchanged
and reused; its .61 21-test result remains a baseline, not a new standalone run.
[Evidence](evidence/source-native-ui.json). Both .61 CI and iOS checks succeeded.

The installed baseline/recording preview remain untouched. Main-branch CI is new
at push; no install, release tag, physical audio check or Apple upload is included.


## Native FX waveform snapshots — 0.13.63 checkpoint

Native mode now refreshes the waveform after a 350 ms parameter pause, using a
fresh helper pass at the source rate. It keeps the running native graph intact.
The **FX · rate** badge identifies current processed PCM; Original shows dry audio,
and updating/limited/error states show the source instead of stale effect output.
Only selected samples are spliced into the display; monitor gain and protection
are excluded. This does not enable Apply or change project audio, analysis or
loudness matching. Source-rate renders can differ from instantaneous native
48-kHz processing, real-time mode and retained loop history.

Implementation:
- `SourcePluginWaveform` admits mono/stereo 44.1/48-kHz clip PCM within a 64 MiB
  allocation estimate, including encode/IPC/decode copies and helper latency
  padding. Arbitrary plug-in internal allocation is outside the PCM estimate.
  Large clips keep their source waveform; explicit Render preview stays available.
- It encodes the decoded clip window at the source rate into an owned temporary
  conversion transaction, renders from offset zero with cloned base state/current
  parameters, checks result metadata and file size before read/decode, validates
  PCM shape/finiteness and removes input/output files. It never retains display
  inputs as recordings or project/Undo assets, even after late cancellation.
- `useSourcePluginWaveform` debounces/version-checks requests, drops stale display
  PCM immediately, cancels disabled/recording/arrangement/Original/unmounted work,
  and serializes replacements. A module barrier also serializes across editor
  replacement; explicit Render preview waits for cancellation/cleanup to settle.
- `mediaJob` has optional cleanup for a successful result arriving after abort.
  The narrowly scoped app-cache preview removal permission also fixes cleanup
  availability in the next built Tauri app. Existing installed apps are untouched.
- Snapshot faults remain local display status; they do not become playback faults.
  No hardware output/capture path is used to render waveform PCM.

Next ordered work:
1. **Original-based effect recipe recall.** Add an explicit edit/reprocess action
   for saved source FX, resolving retained source ID/offset and original-rate PCM
   before a fresh pass from saved base state/parameters. Match the existing Restore
   mapping (`sourceEdit.offset + clip.sourceOffset`) and test trimmed/split windows.
   Parameter edits must not
   reapply the effect cumulatively to its already processed output. Do not mutate
   the arrangement while recalling/auditioning. Apply must preserve timing, channel
   shape, outside samples, retained originals and one Undo/Redo transaction.
   Cover close/project/source/selection changes, helper failure/cancellation,
   owned staging cleanup, save/reopen and missing originals/plugins. Scope a first
   single-plugin-recipe slice explicitly; mixed operation journals must replay
   earlier operations correctly or remain unavailable with a clear explanation,
   rather than silently dropping those edits. Keep retimed cases gated until their
   source-coordinate/range mapping is implemented and verified.
2. **Separate source admission expansions.** Other rates need conversion length,
   rounding, latency/state and fresh Apply tests. Individual channels and multiple
   ranges need defined graph history, cursor/loop and selected Apply semantics.
   Keep current native guards; offline 8–192-kHz plan support is not qualification.
3. **Accepted workstation phases.** Continue measured long-session/memory work,
   monitoring/plug-in UX, session/delivery and restoration/recorded-audio timing
   per AUDIO_WORKSTATION_ROADMAP.md. Original-based recall does not complete these.
4. **Platform evidence.** Actual Wry playback/product registration, physical device
   timing/listening/load, arbitrary plug-ins and signed/mobile acceptance remain
   separate. Preserve the installed baseline and isolated recording preview.

Validation: **2,243 frontend tests in 236 files**, production build, full/final
runner lint and 39 release checks pass. The 23 new cases cover renderer admission,
selection/shape/finiteness, cancellation/cleanup, cross-editor serialization, stale
identity and late successful media-job disposal. No Rust code changed or native
test suite was rerun; prior native results remain labelled baselines. Both .62
general CI and iOS checks succeeded.

Final actual editor/null-DSP runs pass at 44.1-kHz mono/stereo and 48-kHz stereo:
**24 sessions joined each**, zero retained native snapshots/bytes and zero display
inputs. Waveform pixels match a fresh source-rate render exactly, with selected
samples spliced into unchanged outside PCM and no monitor gain printed. Injected
snapshot-only failure leaves native playback running; a later parameter edit
recovers the waveform. Existing exact Apply/original/Undo, dynamic rate-reference,
range/clock, lifecycle/fault and EN/DE 1440/375 desktop Chromium checks pass.
The fixture uses actual trusted AU/VST3 helpers and temporary files, with mocked
Tauri filesystem/conversion wrappers; it does not establish production ACL,
window ownership or signed sandbox acceptance. [Evidence](evidence/source-native-ui.json).
No install, release tag or Apple upload is part of this source change.


## Original-based saved-effect editing — 0.13.64 checkpoint

Source Editor → External effects → **Edit saved effect** revises one saved plug-in
operation from its retained original. Restored parameters/base state feed a fresh
source-rate Rendered preview; transient post-render state never seeds another pass.
Original/Preview switches preserve audition position, the waveform shows the full
processing window with the current clip outlined, and playback uses that clip.
Monitor changes never print into Apply. Parameters invalidate prepared output.

This first slice admits matched decoded 44.1/48-kHz mono/stereo, up to two minutes
and a 256 MiB PCM allocation estimate. It retains the saved ranges and channel
choice, including disjoint ranges and an individual channel. It does not offer
Native recall or range/channel editing. Mixed journals, retimed clips, missing
originals/plugins, inconsistent bounds/layout and excessive windows remain gated.
Older recipes may lack original file-processing-rate provenance; fresh passes use
the retained decoded source rate, without promising historical byte equivalence.

Code entry points:
- `sourcePluginRecall.ts` validates one operation and retains the complete derived
  source window: original start = `sourceEdit.offset`, length = derived buffer
  frames. Visible clip = `clip.sourceOffset` plus duration within that window.
  Render before cropping, so trimmed/split clips keep pre-trim DSP history. Apply
  preserves that complete buffer and clip source offset, replaces the operation
  instead of appending it, and changes only the selected clip's source reference.
  Other clips keep the old source. Restore still maps to
  `sourceEdit.offset + clip.sourceOffset` in the original.
- `SourcePluginWaveform.renderSourcePluginPass` shares the existing serialized,
  cancellable, owned float-WAV/helper/decode pipeline with waveform snapshots,
  using a separate admission budget and validated helper latency. Its base state
  is cloned from restoration; result state is discarded. Snapshot callers still
  have their own 64 MiB display budget and cannot enable Apply.
- `SourcePluginRecallCommit` stages one full-window derived file using existing
  conversion transactions, protects it before observable publication, checks
  project/source/recording/playback identity, and publishes one store mutation.
  Mark publication begun before invoking subscribers; an uncertain thrown
  subscriber retains protected files, matching the recovery-import convention.
  Cancel/stale/encode/write/protect failures roll back unpublished assets.
- `SourcePluginRecall` owns compact recall controls, source/prepared drawing,
  visible-clip audition/playhead and monitoring. Render/audition stop and join the
  arrangement native owner before work starts; a late acknowledgement checks the
  request before touching a replacement source owner. Parameter edits, close, project/
  source changes, arrangement start and recording abort late work. Direct store
  subscriptions keep invalidation sticky even when a state change and return are
  batched into one React render. A plan that
  becomes unavailable before mounting shows a recoverable message. Back/close
  leaves project media unchanged; only Apply publishes.

Next scoped work:
1. **Replay mixed operation journals and edit recipe ranges/channels.** Define
   source-coordinate windows for every operation before replay. Existing generic
   edits after trimming can change their coordinate origin; do not infer a complete
   history from the last operation or silently omit earlier edits. Start with an
   explicitly admitted journal subset, replay utilities/built-in chains and each
   plug-in from its saved base in order, then extend restoration cases with their
   DSP/latency limits. Parameter/range edits must preserve unrelated operations,
   originals, outside samples, one Undo/Redo, reopen, and owned cancellation.
   Legacy journals without enough window/rate provenance must stay gated with an
   explanation or gain an explicit migration path. Retimed mapping remains separate.
   The ordinary SourcePluginEffects preview still has its legacy file-path/input
   persistence path. Route it through owned decoded-PCM staging in a separately
   qualified change, covering generated sources and cancellation; preserve or
   explicitly scope its existing rates/windows instead of silently shrinking them.
2. **Separate Native admission expansions.** Other rates need conversion length,
   rounding, latency/state and fresh Apply evidence; individual channels and
   multiple ranges need defined graph history, clock/cursor and loop semantics.
   Native recall can first target an explicitly admitted all-channel saved effect
   covering the entire visible clip, retaining its full original history and using
   the existing source owner/hook. Qualify live controls, A/B, snapshots, stop/join,
   fresh Apply and failures before admitting it. Keep partial/disjoint/channel-only
   cases gated until output masking/history semantics are implemented.
   Offline recall support does not qualify those Native cases or 8–192 kHz generally.
3. **Continue the accepted workstation phases**: measured long-session memory,
   monitoring/plug-in UX, session/delivery and restoration/recorded-audio timing
   per AUDIO_WORKSTATION_ROADMAP.md. Track staged/retained assets without deleting
   originals or files referenced by Undo, unsaved or other projects.
4. **Keep platform evidence separate.** Actual Wry playback/product registration,
   physical timing/listening/load, arbitrary plug-ins and signed/mobile acceptance
   remain open. Add real-window owner-scoped helper-job cancellation and bounded
   cleanup of known preview-cache outputs; React-modal cleanup evidence does not
   establish that exit/window path. Never collect unknown recording files as cache.
   Preserve the installed baseline and isolated recording preview.

Validation: **2,296 frontend tests in 239 files**, 74 focused tests in five files,
production build, full/final runner lint and 39 release checks pass. The 53 new
cases cover the model, owned Apply, controls and helper latency. Four same-batch
round-trip cases (project, sources, arrangement and recording) ensure pending
results cannot become valid again just because the store returns to old values.
Both .63 general CI and iOS checks passed. No native suite was rerun; prior native
suite results remain labelled baselines. No install, tag, Apple upload or native
rebuild is included.

Combined editor/null-DSP runs pass at 44.1-kHz mono/stereo and 48-kHz stereo,
closing **24 native sessions each** with zero retained snapshots/bytes or temporary
inputs. Saved AU/VST3 input, full-window Apply and repeated Apply match fresh
original-based samples exactly. Trim/split history, fixed disjoint ranges/channel,
sibling independence, restored base state/parameters, Undo/Redo, portable reopen,
waveform pixels, Rendered A/B, monitor exclusion, late close and mixed-history gating
pass in EN/DE desktop Chromium at 1440/375 pixels.

The stereo 44.1-kHz combined recall preceded the final sticky guard; a fresh final
44.1-kHz stereo recall-only browser run verifies that guard and held replies across
project/recording round trips (zero native sessions). Mono combined runs after the
guard change; the final 48-kHz combined run includes the browser round-trip checks.
Four current unit cases additionally cover all store round trips. Filesystem,
conversion and resource-relocation wrappers are mocked; this does not qualify
actual Tauri ACL/bookmarks/window ownership or signed sandbox behavior. Trusted
helper DSP and fixture files are real. [Evidence](evidence/source-plugin-recall.json).

Final transport review adds the arrangement close/join barrier before recalled
Render/audition. Two additional tests cover delayed close and unmount before its
acknowledgement, including refusal to stop a replacement source owner. The final
fresh stereo browser run holds a real null-native arrangement close acknowledgement
and proves no helper input is allocated before release. That additional session
joins with zero snapshots/bytes; the complete recall/A-B/reopen/epoch checks then
pass again. The three combined runs above predate this last UI barrier and are
separate evidence. Final current full suite: 2,296/239, focused 74/5, build and lint
pass. No further production edits followed these checks.


## Editable saved-effect ranges/channels — 0.13.65 checkpoint

Source Editor → External effects → Edit saved effect now has a collapsed
**Ranges & channels** section. Choose saved ranges, the current clip, or the full
retained processing window. Edit exact half-open sample boundaries, add/remove
separate ranges and choose all channels or one channel. Numeric fields support
keyboard entry and the shared touch/pen vertical scrub. Overlapping/adjacent ranges
merge; malformed, fractional, empty, out-of-window or >64-range masks are refused.
Changing a field clears the prepared result; Render preview is required again.
The waveform shows the chosen channel(s) and current mask. Info explains that
playback still auditions only the outlined clip, including pre-trim effect history.

Preparation validates/copies the mask and applies it after a fresh complete original
helper pass. Outside samples and unselected channels stay dry, including regions
removed from the previous mask. Apply replaces the saved operation's mask and
parameters together through the existing owned transaction, preserving originals,
full-window offsets, siblings, one Undo/Redo and portable reopen. Admission limits
and cancellation/arrangement-join protections from 0.13.64 remain unchanged.
This change adds no backend/DSP behavior or Native recall admission.

Next, in order:
1. **Mixed journal replay provenance.** The old generic Source Editor crops to the
   visible clip and changes `sourceEdit.offset` when adding an operation, but earlier
   operation ranges may refer to older windows. Fitting ranges alone cannot prove
   replay safety. Define and validate per-operation origin, frame count, rate and
   cropping boundaries for new journals; keep insufficient legacy histories gated
   or provide an explicit migration. Replay utilities, built-in chains and plug-ins
   in saved order/from saved base states. Qualify trim/split, unaffected PCM,
   cancellation, owned publication, one Undo/Redo and reopen before opening the gate.
   Do not rebuild from only the last operation and lose earlier work.
2. **Ordinary SourcePluginEffects staging.** Replace its legacy file-path/input
   persistence flow with owned decoded-PCM staging; cover generated sources,
   cancellation, rates/windows and publication without silently narrowing support.
3. **Native recall and format admission.** Begin with a separately qualified
   all-channel/whole-visible-range case, retain original history and use the existing
   source owner. Partial masks require explicit graph/history/output semantics.
   Other rates require rounding/length/latency/clock/cursor and fresh Apply evidence.
4. Continue long-session memory, monitoring/plug-in UX, sessions/delivery and
   restoration/recorded-audio timing from AUDIO_WORKSTATION_ROADMAP.md.
5. Physical/signed/mobile and actual Wry output qualification remain separate;
   preserve installed sessions and the pending recording check. Add real-window
   owner-scoped helper-job cancellation and bounded collection of known preview
   outputs. Never infer that unknown or retained recordings are disposable cache.

Validation: **2,311 frontend tests in 239 files** pass, including 15 added
model/control/owned-publication regressions (62 focused checks in three files). Production build, full lint, final
fixture lint and 39 release checks pass. Rust/DSP and native suites are unchanged;
previous native suite results remain baselines. Browser/helper evidence and CI are
recorded below. No tag, install, signing or Apple upload.

Final browser evidence: recall-only actual React → trusted AU/VST3 helpers → guarded
null driver passes for **44.1-kHz mono/stereo and 48-kHz stereo**. Every edited-mask
Apply and original-input comparison has error zero; waveform pixels match the
independent reference. Selected and excluded samples/channels, trimmed history,
sibling sources, restored base state, one Undo/Redo, portable mask/parameter reopen,
Rendered A/B, monitor exclusion, held close/epoch cancellation and mixed-history
gating pass. Expanded EN/DE controls fit 1440/375 desktop Chromium widths.
Each run joins one held null-native arrangement close before staging; three sessions
close with zero snapshots/bytes and temporary inputs. Four published files per run
survive Undo/reopen before each fixture removes only its temporary root.
FS/conversion/relocation wrappers are mocked; helper DSP/files are real. This is
not actual Wry/device/listening/signed/mobile acceptance. Current full Native common
UI checks were not rerun; earlier evidence remains historical.
[Evidence](evidence/source-plugin-recall-selection.json).

The preceding 0.13.64 CI/iOS workflows remained queued at this wrap; do not call them
passed. Refresh workflows for this checkpoint after pushing.


## Source edit window provenance — 0.13.66 checkpoint

New ordinary Source Editor Apply histories now record versioned decoded-rate/channel
coordinates and each operation's original-source window. A later crop preserves
all preceding full windows/ranges and records its new root sample origin. Capture
happens before persistence; portable/linked save, load and recovery share actual
buffer validation. Comp bases and frozen originals are included. Single-effect
recall validates any advertised journal and preserves it through mask/recipe edits.
See [the stored contract and example](SOURCE_EDIT_JOURNALS.md).

Legacy histories are not inferred or promoted; truncating the 64-operation journal
or destructively processing retimed audio drops the completeness marker. Reversible
retiming retains the pre-retime derivative for validation. This checkpoint captures
coordinate provenance; **mixed replay remains gated**. It does not prove historical
external helper DSP rate, processor validity or byte equivalence.

Next scoped work, in order:
1. **Implement mixed replay for explicitly admitted processors.** Use the new
   windows: process the first original window fully, crop each preceding result to
   the next recorded window, then execute that operation with its own local ranges
   and channels. Validate saved parameters/base state and reject unknown processors.
   Start with deterministic utilities plus one external effect; expand chains and
   restoration with separate latency/rate/working-set evidence. Select an operation
   explicitly in the editor; replace it and replay all others unchanged. Qualify
   full/trim/split histories, unaffected PCM/channels, original mapping, sibling
   sources, one owned Apply/Undo/Redo, portable reopen, cancellation/staleness and
   allocation limits before opening the gate. Legacy journals without a completeness
   marker still require an explicit migration, never fitting-range inference.
   A useful migration candidate is a legacy single effect's explicit fresh original-
   based Render + Apply: that new pass observes a full processing window and could
   seed verified coordinates. Qualify it before promoting the history; reading the
   old recipe alone is not proof of its preceding window.
2. Route ordinary SourcePluginEffects through owned decoded-PCM staging and owned
   Apply publication, covering generated sources/rates/windows and cancellation.
   Its legacy `persist_recording` path remains; this checkpoint adds metadata only.
3. Separately qualify Native recall and other source admission as scoped in .65;
   then continue long-session memory, monitoring/plug-ins, session delivery and
   restoration/recorded-audio timing from AUDIO_WORKSTATION_ROADMAP.md.
4. Keep actual Wry/device/listening/signed/mobile checks separate. Preserve installed
   sessions and pending physical recording checks. Real-window helper ownership
   and bounded known-preview collection remain open; never collect unknown or
   retained recordings as disposable cache.


Validation: **2,347 tests in 240 files** pass (36 new cases), with 93 focused tests
in six files, final production build/full lint and 39 release checks passing.
The first full run caught a segment-less-track compatibility regression; the final
traversal guard preserves the existing pan-automation diagnostic, and the final
full suite passes. No Rust/DSP/driver changes or native suite rebuild/rerun.

Fresh post-fix ordinary editor browser checks at 48-kHz stereo capture invert,
trim/channel normalization, original-source windows, preserved originals/sibling,
one Undo/Redo and portable metadata reopen. Float-normalization error is below
3e-8; original sample error is zero. This run opens zero native sessions.
The combined 44.1-kHz stereo Native/null-DSP and recalled AU/VST3 run passes with
24 sessions closed, zero snapshots/bytes/temporary inputs and fresh Apply error
zero. That combined run precedes the final missing-group traversal guard; the
post-fix ordinary browser/full suite are separate final evidence. Source masks,
trim history, base states, reopen, A/B and responsive EN/DE checks remain passing.
Filesystem/conversion/relocation wrappers are mocked; helper DSP/files are real.
These are offline/null checks, not actual device/Wry/listening/signed/mobile
acceptance. [Evidence](evidence/source-edit-journals.json).

The preceding 0.13.65 iOS workflow passed; general CI remained queued. Refresh the
new checkpoint workflows after pushing. Installed apps and user sessions remain
untouched; no tag or Apple upload.


## Ordered saved-effect replay — 0.13.67 checkpoint

Source Editor → External effects → Edit saved effect now admits verified mixed
histories containing external plug-ins plus normalize, silence, DC removal, edge
fades, polarity inversion and stereo swap/mono/copy tools. A compact dropdown
selects which saved external effect to edit. Other operations retain their recipes.
The first slice allows up to eight operations, a first processing window up to
30 seconds, decoded mono/stereo 44.1/48 kHz and a 256 MiB PCM allocation estimate.
Single-effect admission remains two minutes within its existing PCM budget.

`SourcePluginRecallRender` starts from the first full original window, executes
saved operations in order, crops only between recorded windows and restores each
plug-in's base state. The selected recipe/mask is replaced; other recipes stay
unchanged. Missing/unsupported processors and unverified/retimed histories are
refused before helpers run. Utilities yield between bounded stages; helper passes
keep the existing serialized owned staging and cancellation. Apply publishes only
the final window through the owned conversion, preserving offsets, originals,
sibling source references, Undo/Redo and portable reopen.

The waveform/Original comparison shows the final combined source window, with all
output channels for mixed replay (later channel operations can move an earlier
single-channel effect). Its mask overlay intersects the selected effect with that
window. Advanced range fields use the selected effect's own sample clock; the
Current clip preset translates into that clock. Info explains earlier ranges that
are outside the displayed result. Original compares dry retained audio, not the
preceding processed stage. Switching effects discards local drafts and restores
that effect's saved settings. Root-level epoch/ref state keeps invalidation sticky
across switches and same-batch state round trips. Arrangement close/join still
precedes helper allocation/audition; monitor level never enters Apply.

Next scoped work:
1. **Ordinary SourcePluginEffects owned staging/publication.** Replace its legacy
   file-path/input and `persist_recording` paths with owned decoded PCM and a
   protect-before-publication transaction. Cover generated sources, rate/window
   policy, cancellation/staleness and failures without silently reducing support.
2. **Broaden ordered replay deliberately.** Built-in chains, filters, restoration
   and editing utility settings need processor-specific parameter/state, padding,
   latency/working-set and crop-history checks. Larger windows/operation counts
   need measured responsiveness/memory. Current utility stages are synchronous
   inside the bounded window and yield between stages; no long-session benchmark
   or arbitrary plug-in internal allocation guarantee is included.
3. **Native recall and other formats stay separate.** Keep the scoped all-channel
   contiguous admission proposal and required clock/cursor/latency/fresh Apply
   evidence from .65. No extra Native or general 8–192-kHz support is implied.
4. Continue accepted long-session memory, monitoring/plug-ins, sessions/delivery,
   restoration/recorded-audio timing and physical/signed/mobile qualification.
   Preserve installed apps, pending recording checks and retained/unknown assets.
   Real-window helper ownership and bounded known-preview cleanup remain open.


Validation: **2,375 tests in 241 files** pass, with 90 focused checks in four files
and 28 added regressions. Production build, full lint and 39 release checks pass.
Both preceding 0.13.66 general CI and iOS workflows passed. Rust/DSP/driver and
native suites were not rebuilt or rerun; their prior results remain baselines.

Actual browser workflows build four operations through ordinary Apply: inversion,
ADelay, later crop/channel edge fades, then AUPeakLimiter. Real trusted-helper checks
pass at **48-kHz stereo and 44.1-kHz mono**: both effects editable, repeated renders,
earlier mask/clock translation, full helper input history and three fresh Apply
comparisons all have sample error zero; waveform pixels match the independent
reference. Other operations, original mapping, siblings, one Undo/Redo and portable
reopen survive. Rendered A/B, EN/DE 1440/375 layouts and held first-stage reply/close
cancellation pass. Each run retains three published files through Undo/reopen before
the fixture removes only its own root; no native session is opened in mixed runs.

The stereo mixed run precedes the manifest-only version bump; production replay
logic is the same. The final mono run and single-effect regression follow it.
The fresh 48-kHz stereo single-effect run also passes held native arrangement close,
showing no helper input before acknowledgement, and joins one null session with
zero snapshots/bytes. Its A/B, mask, reopen and epoch checks pass. FS/conversion/
relocation wrappers are mocked; helpers/files/null DSP are real. These checks do
not establish actual output/listening, Wry ACL/bookmarks, arbitrary plug-in sandbox,
physical/timing/load or signed/mobile acceptance. Maximum count/window responsiveness
and memory remain future measurements. [Evidence](evidence/source-plugin-replay.json).

No installer, tag, signing or Apple upload. Installed sessions remain untouched;
refresh workflows for the new source push.


## Owned Source Editor Apply — 0.13.68 checkpoint

Ordinary Source Editor Apply now uses `SourceEditCommit.ts` for all prepared edit
kinds. It captures the current-format journal before persistence, copies and checks
finite PCM, encodes with an AbortSignal, then owns begin/write/protect/publication/
finish as one operation. Protection precedes the single synchronous project/Undo
publication. Failed/stale/cancelled unpublished files roll back; once publication
starts, retain conservatively even if a store subscriber throws. Originals, sibling
clips, visible duration, channel PCM and journal coordinates stay intact. Web Apply
uses the same publication coordinator without native storage. The coordinator adds
no recalled-effect rate, channel or duration restrictions to ordinary Apply.

The editor prevents duplicate Apply jobs and subscribes during the operation to
project/source-map changes, playback and recording. Invalidation is sticky even for
same-batch state round trips. Unmount aborts the job, including late successful
writes; cleanup removes subscriptions after transaction finalization. No new UI,
backend/DSP behavior, legacy handling, installation, signing or Apple upload.

Qualification and limitations are recorded in
[evidence/source-edit-owned-apply.json](evidence/source-edit-owned-apply.json).
Browser tests use real React/store, synthetic desktop filesystem/conversion IPC,
real fixture files and offline Web Audio; they do not qualify Wry permissions,
actual devices, listening or signed/mobile behavior. Existing native suites remain
baselines. No long-session/peak-memory performance claim.

Next, in order:
1. **Ordinary external-effect preview input staging.** `SourcePluginEffects` still
   reads the source file path and persists generated input with `persist_recording`.
   Replace that input path with owned decoded PCM for the actual visible window;
   always release inputs and helper outputs on success, failure, cancellation and
   editor replacement. Preserve or explicitly qualify existing rates/channels and
   define output resampling/length policy. Join competing owners before allocation;
   do not blindly impose recalled-effect or display-snapshot admission limits.
   Test generated and file-backed sources with misleading file-rate/offset metadata,
   trim/masks, stable base state, repeated renders, late close/stale replies and Apply.
2. Broaden current-format replay: chains/filters/restoration and utility settings,
   processor-specific state/padding/latency/crop checks, measured larger-history
   working sets and responsiveness. Native recall/format admission stays separate.
3. Continue accepted long-session, monitoring/plug-ins, sessions/delivery and
   restoration/recorded-audio timing work. Real-window helper ownership and bounded
   known-preview cleanup remain open; retain original/Undo/unsaved/unknown assets.
4. Physical/signed/mobile acceptance stays pending; preserve installed apps and the
   unanswered recording check. No legacy migration or compatibility-only work.

Validation for 0.13.68: **2,392 tests in 242 files** pass, including 17 new Apply
cases; 66 focused tests in three files pass. Production build, full lint plus final
changed-file lint, and 39 release checks pass. Ordinary React workflows pass at
44.1/48-kHz stereo: normalization error below 3e-8, original error zero, one Undo/Redo,
sibling/portable reopen and held-write close/project/recording invalidation. Final
48-kHz mixed AU/VST3 replay passes with zero input/Apply error and seven published
owned files retained through Undo/reopen. All three browser runs open zero native
sessions; synthetic IPC/FS wrappers are not actual Wry/device acceptance. Source
logic was frozen before final checks; no Rust/DSP/native rebuild or installed-app
changes. Previous 0.13.67 workflows were cancelled by the newer documentation push;
0.13.66 both passed. Refresh current push workflows rather than assuming green CI.

## Owned ordinary effect previews — 12 December 2026 checkpoint

This completes the next source staging step recorded after 0.13.68 without changing
the package version. `SourcePluginEffects` sends its actual decoded visible window
to `SourcePluginPreview`, with the decoded sample clock, rounded start/length and
existing EOF clamp. Generated sources and sources with a retained file use the
same PCM path. The file's clock/path is no longer an alternate source of preview
samples, and temporary input is never published through `persist_recording`.

`SourcePluginPass` serializes ordinary previews, saved-effect replay and automatic
waveform snapshots, including across editor replacement. Each caller retains its
own admission policy. Ordinary previews preserve the helper's mono/stereo, integer
8–192-kHz and <=120-second visible-window scope, without importing narrower recall,
waveform or live-automation packet limits. The conversion has a 256 MiB file bound;
the largest admitted input WAV is **184,320,056 bytes**. This is a staged-file size,
not measured peak memory or a bound on plug-in internals.

After competing playback owners close, a pass stages the full visible window as
Float32 WAV and invokes the helper with offset zero. It restores the selected base
state and copied parameters each time; returned DSP history never seeds another
render. Channel/range masks are applied after processing the full visible window.
Helper rate/frame metadata, actual WAV rate/frame/channel fields and decoded
format must all agree. Checking the WAV before decoding prevents implicit resampling
from hiding a wrong helper rate. Reject wrong length/channels/rate, nonfinite samples
or invalid latency rather than padding, truncating or converting the result.

The queue keeps ownership until helper completion and cleanup. It rolls back owned
input and removes known output after success, failure and cancellation, including
late successful helper replies. Project/source-map/playback/recording transitions
latch cancellation even across immediate state round trips. Parameters, selection,
disable, close and explicit Cancel also reject stale previews. The playback barrier
rechecks cancellation/generation after awaits before stopping another owner or
allocating input. Apply remains the separate 0.13.68 protect/publish transaction,
with retained originals, sibling clips, mask coordinates and one Undo/Redo.

Verification entry points:

- [Owned-pass unit tests](../tests/unit/audio/SourcePluginPreview.test.ts): decoded
  formats, bounded staging, exact WAV headers, metadata/PCM mismatches, failures,
  cancellation, late replies and queued ownership.
- [Component regressions](../tests/unit/components/SourcePluginEffects.test.tsx):
  generated/file-associated input, visible trims, stable state/parameters, sticky
  transitions and held owner close.
- [Browser staging exercise](../scripts/test-source-plugin-staging.mjs): real
  editor/store/codec behavior with generated audio and a simulated desktop/helper
  bridge. It does not establish real AU/VST3 DSP or Wry file permissions.

Actual Mac helpers, native window/file grants, physical listening, sustained load,
signed packages and mobile acceptance remain open for this checkpoint. Earlier
native/helper measurements remain historical evidence. No installed app, tag,
signing or Apple upload is part of this source change.

Next, in order:

1. Broaden verified current-format replay to built-in chains, filters and restoration.
   Validate processor parameters/state, padding/latency, earlier full windows and
   later crops. Preserve all unedited operations, masks, originals and one Undo.
2. Measure responsiveness and working sets before increasing replay window/count
   limits. Keep Native recall and additional format/channel/range admission separate.
3. Continue the accepted long-session, monitoring/plug-in, session/delivery and
   restoration/recorded-audio timing phases. Real-window helper ownership and bounded
   known-preview cleanup remain open; retained and unknown assets are never cache.
4. Complete physical/signed/mobile checks in their stated environments. Preserve
   installed sessions and pending recording checks. Do not add legacy migrations.


## Built-in processors in ordered replay — 13 December 2026 checkpoint

This continues the next step recorded after owned ordinary preview staging,
without changing the package version. **Edit saved effect** now accepts verified
current-format histories containing built-in chains, filters, de-hum, spectral
attenuation and short-peak declipping around external effects. Basic/channel
utilities keep their existing behavior. The compact saved-effect selector still
changes only the chosen external recipe and mask.

`sourceReplayProcessors.ts` validates the complete saved parameter payload and
each operation's existing processor limits before any helper starts. Filters use
three saved numeric fields; restoration keeps all seven numeric UI fields and
validates the active kind. Chain order, stage values and bypass states are exact.
Unknown, missing, nonfinite or conflicting fields cannot silently gain admission.
No legacy migration or reconstruction is introduced.

`SourcePluginRecallRender` uses the ordinary `renderSourceFilter` path, including
joined selected ranges and fresh graph history. Restoration runs through the
existing dedicated worker with full-window context. Crops happen only between
saved windows. Every stage must return finite PCM of the exact channel/frame
dimensions before later processing. Changing an upstream effect can make the
saved declipper return `restoration.noPeaks`; that discards the whole replay and
leaves the project unchanged. Other recipes, masks, originals, siblings and source
offsets remain intact through the final owned Apply and one Undo/Redo.

Cancellation terminates restoration workers. An already rendering
OfflineAudioContext settles before disconnecting its nodes; its cancelled output
cannot start another processor or publish. Keep this distinction when describing
responsiveness. The unchanged admission is eight operations, a 30-second first
window and 44.1/48-kHz mono/stereo within a 256 MiB explicit PCM estimate. The
estimate covers sequential PCM and spectral scratch arrays, not total process
memory, retained sources, garbage collection or graph/plug-in internals.

Verification entry points:

- [Admission tests](../tests/unit/lib/sourceReplayProcessors.test.ts) exercise all
  five processor types at both rates and channel counts, strict settings, active
  parameter limits and accumulated de-hum context before helpers run.
- [Ordered processing tests](../tests/unit/audio/SourcePluginRecallProcessors.test.ts)
  cover context before crops, selected channels/ranges, repeatability, no-peaks
  failure, cancellation and malformed results outside later cropped regions.
- [Source editor controls](../tests/unit/components/SourcePluginRecall.test.tsx)
  cover opening the new histories, Apply coordination, error messages and late
  graph/worker replies after Cancel or close.
- [Browser exercise](../scripts/test-source-processor-replay.mjs), included in
  Editorial interchange CI, uses real Web Audio graphs, restoration/codec workers,
  the project store, one Undo/Redo and portable reopen. Its separate graph reference
  distinguishes full-window history and joined ranges from incorrect early crops
  or per-range resets. External-effect/Tauri IPC is synthetic with actual temporary
  WAVs; this is a model workflow, not React/native DSP/Wry/device acceptance.

The responsiveness checkpoint below measures the existing upper bound before any
window/count expansion. Manual click repair, model-based processors, additional
formats and Native recall require their own admission work. Continue the accepted
workstation phases and actual Mac helper, Wry, physical/signed/mobile checks.


## Replay responsiveness and memory — 13 December 2026 checkpoint

This continues the processor-replay checkpoint without a package-version change.
`runSourceReplayUtility` transfers fresh copied planes to a disposable worker that
runs the unchanged `processSource`/`processSourceUtility` math. Abort, worker errors,
message errors and post failures terminate ownership once. Late replies cannot
advance a cancelled history. Returned planes must be complete, distinct and owned;
retained original and derivative buffers are never transferred.

`sourceReplayPcm` bounds main-thread validation and masking to 65,536-frame chunks
with an eight-millisecond cooperative work interval. Every saved window is checked
before later processing or cropping, including outside selected channels/ranges.
The final result reuses completed validation. The requested recipe is copied before
awaited work, preserving the relationship between rendered samples and saved state.
No processor math, sample origin, original/sibling, Apply or Undo contract changes.

The [measurement method and scope](SOURCE_REPLAY_MEASUREMENTS.md) cover 16 generated
resident profiles in isolated Linux Chromium processes. Both utility-heavy and
chain/filter/restoration histories use eight operations, nested crops, one or
30 seconds, both admitted rates and channel counts. Real Web Audio, codec and
restoration/utility workers run with synthetic external-effect/Tauri IPC using
owned WAV files and binary transfer. Reports separate first/repeat replay, timer
cancellation, restoration-worker cancellation, release and diagnostic forced GC.
Repeated PCM hashes and retained originals must agree; temporary files must clear.

The dedicated `source-replay` CI job records the PR base's two near-limit stereo
profiles before running the current full matrix, retaining both for comparison.
It records process-tree RSS/PSS with live CDP coverage checks
and timer gaps without using machine-dependent timing thresholds as test gates.
These observations exclude Node/Vite/helper memory and cannot establish the real
plug-in, Wry/WebKit, signed/mobile or physical-device limits. The existing 256 MiB
explicit allocation formula remains separate from process resident memory.

Verification includes actual utility-math and worker transfer/ownership tests,
chunked mask/validation cancellation, existing ordered/UI replay checks and the
browser matrix. All **3,387 frontend tests / 323 files**, TypeScript, ESLint and
the production build pass locally. The [archived matrix](evidence/source-replay/summary.json)
passes 16 profiles, 32 replays and 24 cancellations; all 120 phases verify six
readable browser processes against CDP. Maximum sampled PSS is 533.2 MiB, with
151.6 ms maximum sampling gaps. Utility cancellation request delay is 0.1–1.1 ms
across the matrix, while other processing and transfer pauses remain observable.
The matching local comparison uses identical output hashes but has higher repeated
working sets and slower throughput. Keep the existing admission; investigate
transient copies and repeated-replay memory before expanding it.

The archive uses the corrected binary Blob bridge and parent-ID process discovery.
Earlier typed-array upload timings and parent-only local RSS/PSS are superseded;
the production source was unchanged while correcting those measurements.
Keep separate actual Mac helper/Wry qualification and any proposed
window/count expansion; do not infer them from successful software CI.


## Owned PCM during replay — 13 December 2026 checkpoint

This continues the responsiveness checkpoint without changing the package version
or admission. Three copies are removed: the utility worker's result window, the
filter's concatenated input scratch and the plug-in mask's output window. At the
largest measured 48-kHz stereo, 30-second window, each full copy is 11,520,000 bytes;
this is explicit allocation accounting, not a process-memory guarantee.

Ordinary utility APIs remain nonmutating. Their shared kernels use an owned path
only inside the replay worker after checking complete, distinct transferred planes.
The runner still copies retained sources before transfer. Read both stereo samples
before changing either destination and preserve all normalization/DC/fade math.
Filter input is filled directly in bounded chunks after validation; an active
OfflineAudioContext still settles before cancelled output is discarded.

`maskOwnedSourceReplayPcm` consumes only the fresh helper output. Before mutation,
reject any dry-buffer alias, repeated wet backing, offset/partial view or shared
memory and validate every wet sample. Restore only dry gaps/unselected channels.
Cancellation can discard partially masked owned output but cannot alter retained
sources. The final stage/Apply, coordinate, recipe, sibling and Undo rules remain.
See the [binding ownership contract](contracts/SOURCE_EDITING.md#owned-pcm-during-replay--13-december-2026).

[Measurements](SOURCE_REPLAY_MEASUREMENTS.md#owned-pcm-checkpoint--13-december-2026)
archive two matching near-limit runs per revision and the full 16-profile candidate
matrix. All profile output hashes match the prior full baseline matrix with the
same baseline production/harness hashes; fresh near-limit runs also agree. The candidate
passes 32 replays, 24 actual cancellations and complete six-process coverage across
120 phases, with unchanged retained inputs and no remaining owned files.

Processor repeated PSS is 410.4–431.5 MiB versus 449.0–540.7 MiB in the two fresh
baseline observations. Utility repeated PSS overlaps: 466.4–479.6 versus
475.7–476.7 MiB. Processor first replay is slower, so claim the specific removed
allocations and scoped measurements, not general memory or throughput improvement.
The separate matrix peaks at 467.5 MiB PSS with 197.8 ms maximum sampling gaps;
it is not a bound. Keep the eight-operation/30-second profile and budget formulas.

The [browser exercise](evidence/source-replay-owned/processor-replay.json) passes
all four rate/channel combinations, with zero reference error, Apply/Undo/Redo,
portable reopen, unchanged originals/siblings and cancellation/failure cleanup.
Utility and mask tests cover exact samples, ownership rejection and aborts; filter
tests cover joined selections, direct input copying and active-render settlement.
All **3,425 frontend tests in 324 files**, the production frontend build and lint
pass. External-effect IPC is synthetic;
actual AU/VST3, Wry/WebKit, signed/mobile and physical checks remain separate.

Next measure sustained replay/release beyond two passes and remaining
encode/decode/transfer pauses within the current profile. Qualify actual Mac helpers
and Wry, then justify any larger history/window separately. Continue the accepted
Native and workstation phases with original assets intact.

## CrispASR audio tools — checkpoint after 0.13.68

Implemented and pushed (commit `68dea6d` on main, follow-ups in this checkpoint).
Read [CRISPASR_AUDIO.md](CRISPASR_AUDIO.md) first. Summary for orientation:

- `media/src/crispasr.rs` loads `libcrispasr` in-process through its C ABI
  (`dlopen`/`LoadLibraryW`; no subprocess, no Cargo/CMake dependency). Audio-only:
  stem separation, generative speech regeneration (Sidon), Silero voice regions,
  Beat This! beats. ASR/TTS creation stays in CrisperWeaver. Library lookup:
  explicit path → `CRISPASR_LIB` → beside the executable / `../Frameworks` →
  (debug builds only) `src-tauri/generated/crispasr`.
- CLI: `separate-audio`, `regenerate-speech`, `speech-regions`, `detect-beats`;
  `edit-project` recipes `tighten-pauses`, `beat-markers`.
- Tauri: `crispasr_status`, `crispasr_process`, `crispasr_analyze` (raw planar
  f32 IPC, cancellable via `cancel_media_job` between chunks).
- GUI: `src/components/timeline/CrispTools.tsx` (Source editor tools, stem tracks,
  Tighten pauses in Workspace → Transcript, Detect beats in the musical dialog),
  `src/lib/crispasr.ts`, `src/audio/plugins/StemTracksCommit.ts`, settings paths
  in `settingsStore.crispasr`. EN/DE.
- macOS bundling: `scripts/build-crispasr.sh` builds the pin in
  `scripts/crispasr-revision.txt` (v0.8.49) with opus/ogg, FFmpeg, curl and
  CoreML **off** (CrispAudio passes PCM; Glint/Apple decode files) and stages
  gitignored `src-tauri/generated/crispasr/` (6 relocatable dylibs, ~23 MB,
  `manifest.json`, `tauri.conf.json` frameworks overlay). `release.yml` macOS
  jobs and `macos-release.yml` run it and pass `--config …/tauri.conf.json`;
  `scripts/release/check-macos-app.py` verifies bundled libraries.

Evidence: [evidence/crispasr-audio.json](evidence/crispasr-audio.json).

### Pending lanes (in recommended order)

Every lane is independently doable. Environment variables used below:
`CRISPASR_BIN` (crispasr CLI from a CrispASR build), `CRISPAUDIO_CLI` (this repo's
`crispaudio` binary: `cargo build --manifest-path media/Cargo.toml --bin crispaudio`
with a shared `CARGO_TARGET_DIR`), `CRISPASR_LIB` (a `libcrispasr.dylib`),
`CRISPASR_MODEL_DIRS` / `CRISPASR_TEST_MODELS` (folders holding the GGUF models
named in the scripts), `CRISPAUDIO_PLAYWRIGHT_MODULE`, `CRISPAUDIO_CHROME_EXECUTABLE`.
Models auto-download with `crispasr … -m auto --auto-download` where supported.

**C1 — Complete the separation benchmark (measurement only).**
`scripts/benchmark-separation.py OUT --music TRACK [--ratios 6,0,-6] [--slow]`
mixes TTS speech (Piper, MeloTTS, Kokoro; Harvard sentences) with generated
piano-like music (exact notes) and an optional real instrumental track, separates
with mel-band-roformer, htdemucs and mini-bs-roformer via `crispaudio
separate-audio`, and reports SI-SDR, leakage, WER (Parakeet TDT v3 q4_k, Whisper
large-v3-turbo, Qwen3-ASR 0.6B) and note F1 (Basic Pitch, piano-transcription,
Onsets & Frames, MT3; `--slow` adds hFT-Transformer). Status: the first full run
built the 51 s three-voice speech track, then `crispaudio separate-audio` died
with **SIGBUS** on the speech-only leakage step. Rerunning the identical command
on the same file afterwards succeeded with both the pinned bundle and a newer
CrispASR build; at the time model files were being removed from the model folders,
so a model/library file changing under an mmap is the leading but **unconfirmed**
explanation. To do: rerun the whole script (≈1–2 h at moderate load; outputs
`results.json` incrementally) with model folders that nobody modifies; if SIGBUS
recurs, capture a crash report (`~/Library/Logs/DiagnosticReports`) and bisect
(model file, `CRISPASR_GGUF_MMAP`, Metal vs `-ng`). Then add a results table to
CRISPASR_AUDIO.md and the evidence JSON. Use a real track you are allowed to use
locally; never commit it or its path. mini-bs-roformer needs lane C2's library.

**C2 — Bump the CrispASR pin past v0.8.49.** v0.8.49 cannot open
mini-bs-roformer models ("cannot open model"); support landed in later CrispASR
commits. When CrispASR tags a release containing it: update
`scripts/crispasr-revision.txt` (`TAG COMMIT`, the tag's peeled commit from
`git ls-remote REPO TAG^{}`), run `scripts/build-crispasr.sh`, confirm the
script's verification passes, rerun `cargo test --lib crispasr -- --include-ignored`
with `CRISPASR_TEST_MODELS`, and rerun `scripts/test-crispasr-ui.mjs`. Update
the licence notice `src/lib/licenses/crispasr.txt` from the new tag (LICENSE +
THIRD_PARTY_NOTICES.txt) and the docs' version mentions. Also map "cannot open
model" to a clearer message suggesting an unsupported model or older library.

**C3 — First signed macOS run with the bundled library.** Trigger
`macos-release.yml` by `workflow_dispatch` with `dry_run: true` (no upload).
Acceptance: the "Build bundled CrispASR library" step succeeds (cache keyed on the
revision file), `check-macos-app.py` prints "Bundled CrispASR libraries verified
(6)", `codesign --verify --deep --strict` passes. CI runners have not yet built
CrispASR; expect the first build to take tens of minutes. Then do lane C4 on that
signed, sandboxed build.

**C4 — Real Tauri app acceptance.** The browser harness covers React/store/real
models but not Tauri IPC, the sandbox or security-scoped model files. Build an
app with the overlay (`npx tauri build --bundles app --config
src-tauri/generated/crispasr/tauri.conf.json`, separate `CARGO_TARGET_DIR`) or use
`npm run tauri dev` (debug finds the staged library). Do not replace or disturb an
installed app or a running native preview; follow HANDOVER.local.md rules. Check:
library status line, choosing each model through the dialog, every tool once,
Cancel during separation (takes effect between 30 s chunks), relaunch keeps model
access (sandboxed builds need the remembered security-scoped resources), Metal
works inside the sandbox, and Undo/save/reopen of stem tracks and pause edits.

**C5 — Rust tests for the IPC layer.** `src-tauri/src/commands/crispasr.rs`
parses the `x-crispasr` header and raw body and encodes the stem response inline.
Extract pure `parse_request(header, bytes)` / `encode_stems(stems)` functions and
unit-test them (channel/length mismatch, >2 channels, oversized body, UTF-8 stem
names) against `decodeStems` in `src/lib/crispasr.ts` with a shared fixture.

**C6 — Quality on real material and listening.** Objective numbers exist only for
synthetic/TTS material (see CRISPASR_AUDIO.md). Qualify on varied real
recordings (interviews with music beds, noisy field recordings) with a human
listener; record judgements and failure cases. Beat detection: downbeats on real
music (synthetic clicks gave inconsistent downbeats, so the UI fell back to
tempo-only correctly); verify meter/bar-marker results on several real songs.

**C7 — Windows/Linux bundling.** Loader already supports `crispasr.dll` /
`libcrispasr.so`. Needed: a build script per OS with the same options, Linux
`$ORIGIN` rpath, Windows dependent-DLL search (use `LoadLibraryExW` with
`LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS`, otherwise the
ggml DLLs beside crispasr.dll are not found), Tauri `bundle.resources` (no
`frameworks` key) and release.yml wiring. iOS cannot `dlopen` a downloaded
library: it would need a static xcframework link and is out of scope until decided.

**C8 — Finer cancellation.** One CrispASR call per chunk cannot be interrupted
(the C ABI has abort callbacks for chat sessions only). Option A: smaller chunks
(costs more overlap). Option B (preferred, owning repo): add an abort callback to
CrispASR separation/S2S sessions upstream, then poll `jobs::cancelled()` from it.

**C9 — Stem tracks scope.** Separation runs on the clip's visible window only,
mono/stereo, ≤20 min, ≤8 stems/256 MiB. Not done: multichannel sources, clips
with native inserts on the stem tracks, retimed/frozen clips (rejected by the
commit guards), and choosing which stems to add.

**C10 — Pause tightening scope.** Uses the rendered mix; per-track VAD,
speaker-aware thresholds, and "only between transcript words" are not done.
Picture projects round cuts inward to frames; blends and locks block edits as in
range edits.

Validation at this checkpoint: full Vitest **2,407 tests in 244 files** pass
(run with `--testTimeout=30000` because the machine load was ~38; default 5 s
timeouts failed only under load, and the affected files pass in isolation),
production build and lint pass, media crate tests (154) and clippy pass, Tauri
`cargo check`/clippy pass, `real_models` passes against both a developer CrispASR
build and the staged pinned bundle, and `scripts/test-crispasr-ui.mjs` passes all
steps. CI for `68dea6d` was queued at push; refresh workflow results.

