# CrispAudio — Active roadmap

Updated 2026-12-13. The October audio plan remains active. The December
interchange work extends session delivery and M8.

## Video and audio timeline interchange

[Interchange roadmap, evidence and acceptance criteria](docs/TIMELINE_INTERCHANGE.md)
covers editable cuts, sound post-production and selective rendering.
Keep native CrispAudio projects authoritative.
Preserve frame and sample accuracy and report each unsupported mapping before Apply.

| Task | Deliverable | Acceptance |
| --- | --- | --- |
| IX-00 | Qualify libraries and original fixtures | Pin versions, inspect enabled dependencies, notices and source obligations. |
| IX-01 | Shared timing and mapping | Test ordered layers, subframe audio, offsets, timecodes, links and two-hour drift. |
| IX-02 | OTIO import and export | Review, relink, apply, undo, reopen and validate externally. |
| IX-03 | Premiere and Resolve XML | Read and write xmeml v4/v5 with verified A/V links. |
| IX-04 | Final Cut Pro | Read and write FCPXML documents and bundles with connected clips. |
| IX-05 | EDL and ALE | Verify reels, rate, drop-frame and media metadata. |
| IX-06 | AAF and OMF | Transfer editable audio with handles, channel maps and gain. |
| IX-07 | Native Premiere import | Select a sequence, remap bins and validate cuts against reference exports. |
| IX-08 | Media packaging | Collect, consolidate, relink and verify privacy in OTIOZ and portable projects. |
| IX-09 | Advanced mappings | Check retiming, automation, captions, multicam and transitions at picture and audio level. |
| IX-10 | Resolve and native format research | Inspect DRT/DRP and Fairlight in isolation. Evaluate native writing separately. |
| IX-11 | Editor integration | Qualify optional official APIs, CLI and web paths, including file-based fallback. |
| IX-12 | External acceptance | Publish a versioned reader/writer matrix with real playback and sync results. |

**11 December 2026** — [OTIO](docs/DELIVERY.md#otio-cut-exchange),
[FCP 7 XML](docs/DELIVERY.md#final-cut-pro-7-xml) and
[FCPXML](docs/DELIVERY.md#modern-final-cut-pro-xml) share media review,
reports and one-step Undo. IX-03 now includes two-clip picture dissolves,
linear sound crossfades and qualified Premiere source ticks. IX-04a reads
1.9–1.11 documents and bundle manifests and writes 1.10 documents with
connected lanes. IX-04b flattens selected containers on import.
[IX-05a](docs/DELIVERY.md#cmx-3600-picture-edls) adds picture EDL
review, reel and file clock correction, a lane selector and CMX export.
[IX-05b](docs/DELIVERY.md#avid-ale-media-logs) reads and writes separate
media logs with editable mappings. [IX-06](docs/DELIVERY.md#linked-pcm-aaf)
reads and writes linked PCM AAF directly on desktop.
[IX-06d](docs/DELIVERY.md#trimmed-aaf-packages) adds cancellable native
consolidation, preview and lossless WAVs with actual head and tail counts.
[IX-06c](docs/DELIVERY.md#embedded-pcm-and-split-mono) adds self-contained
trimmed PCM, extraction and optional split, left-only and right-only delivery.
[IX-06e/f](docs/AAF_LIBRARY_EVALUATION.md#streaming-large-sessions) streams
embedded PCM up to 8 GiB in total, with RIFF or RF64 extraction.
[Large AAF checks](scripts/verify-large-aaf.py) cover two independent AAF
readers, direct allocation checks, extraction and linked editor reopening.
[IX-08](docs/DELIVERY.md#portable-edit-packages) collects complete originals
once for any combination of OTIO, FCPXML and linked AAF. A moved package
can regenerate all included edits from verified media in place.
[IX-08e](docs/DELIVERY.md#single-file-otioz-audio) extends IX-08b with
direct OTIOZ import. Review one copy of each recording and add the edit
in a single operation. Choose rendered audio or verified originals with
editable constant speed on export. Both schemas pass the stereo mix checks.
[IX-08f.1–4](docs/TIMELINE_INTERCHANGE.md#ix-08--portable-and-consolidated-delivery)
stream ZIP and WAV data in blocks up to 1 MiB. Desktop saves use private
staging and a no-replace rename. Small imports decode into the final AudioBuffers.
IX-08f.5 reads ZIP64 size and offset fields.
IX-08f.6 measures isolated Chromium processes at
[three archive sizes](scripts/measure-otioz-memory.py).
[IX-08f.7–13](docs/TIMELINE_INTERCHANGE.md#ix-08f713--file-backed-recordings-and-large-output)
adds [file-backed audition and excerpt import](docs/DELIVERY.md#use-part-of-a-long-wav-or-rf64-recording),
incremental peaks and verified IndexedDB caching. [Recovery](scripts/verify-otioz-recovery.py)
shares immutable media, restores Float32 samples in blocks and verifies
a second export after reload. The ZIP64 writer and Rust index checks
pass independent fixtures. The explicit RF64 encoder passes four hours
of stereo PCM. The [built editor](scripts/verify-pcm-regions.py) can
preview and insert the end of a four-hour file. Independent excerpts
are limited to 32 MiB each. Browser OTIOZ downloads and resident imports
retain the 64 MiB cap.

[IX-08f.14–20](docs/TIMELINE_INTERCHANGE.md#ix-08f1420--linked-timeline-audio)
adds [full recordings on the timeline](docs/DELIVERY.md#link-an-entire-recording),
frame-based lookahead and seeks, the Web Audio mixer, project v6 links
and recovery v5.

- **IX-08f.17a/b** · [Bounded mixdown](docs/DELIVERY.md#export-a-linked-mix)
  now covers all twelve built-in effects, automation, buses, pre/post
  sends, ducking, limiting, range history and optional extra tail time.
  Native plug-ins remain outside the linked processing profile.
- **IX-08f.19a–c** · Desktop WAV/RF64 and [linked OTIOZ](docs/DELIVERY.md#single-file-otioz-audio)
  use transactional publication up to 64 GiB with automatic ZIP64 and
  RF64. Verify large writes and independent readback in Linux CI.
- **IX-08f.20a–c** · Four-hour signal checks cover generated inputs.
  [Linked transport tests](scripts/verify-linked-transport.py) cover
  loop restarts without display updates, competing seeks and file loss.
  [Linux write tests](scripts/verify-native-pressure.py) check cleanup
  and retry after the file system refuses a complete or partial write.
  Repeat with four physical microphones, background playback, storage
  pressure and drive removal before setting device-specific limits.
  Verify the native picker and large files on each destination volume.
- **IX-08f.21a/b** · Linked playback and bounded mixdown share a
  [band-limited reader](src/lib/bandlimited.ts). [Signal tests](tests/unit/lib/timelineResampling.test.ts)
  cover fractional trims, alias rejection, impulse timing and seeks near
  hour four.
- **IX-08f.22** · [Reopen a packed edit](docs/DELIVERY.md#reopen-a-packed-edit)
  above 64 MiB via verified links to WAV or RF64 members. The linked
  reader admits ZIP32 or ZIP64 up to 64 GiB. [Check](scripts/verify-linked-otioz.py)
  the 4 GiB boundary, two recordings, project save, relink and recovery.
- **IX-09d.1–3** · [Review processing losses and render affected audio](docs/DELIVERY.md#render-affected-audio-for-otioz).
  Clip.1 and Clip.2 OTIOZ can include processed clips, track stems and
  connected routing groups. Preserve the current full recordings, tails
  and a processing record. Check [both returns](scripts/verify-selective-otioz.py).
- **IX-09d.4** · [Selective AAF delivery](docs/DELIVERY.md#render-affected-audio-for-aaf)
  writes separate processed and editable AAFs with shared WAVs, complete
  handles and processing history. [Check](scripts/verify-selective-aaf.py)
  both fader modes and compare the returned audio including tails.
- **IX-09d.5a–c** · [Selective portable edits](docs/DELIVERY.md#render-affected-audio-for-xml-and-loose-otio)
  now support FCPXML, xmeml and both loose OTIO schemas on desktop.
  [Native publication and return checks](scripts/verify-selective-portable.py)
  cover shared media, dry trims and effect tails across all four profiles.
- **IX-09e.1** · The processed XML timeline folds compatible static track
  volume into editable clip gains.
- **IX-09e.2** · [Opt into editable XML gain](docs/DELIVERY.md#editable-xml-gain-automation).
  Both automated returns reproduce a shared stereo reference through trims,
  jumps inside a fade, overlapping fades, effects and end silence. Compare
  [measurements](docs/evidence/editable-gain.json) with real editor returns
  before changing the rendered default. Check Final Cut interpolation,
  Premiere and Resolve split edits and stereo grouping in IX-03a.
- **IX-09f.1** · [Editable FCPXML captions](docs/DELIVERY.md#editable-fcpxml-captions)
  transfer one plain text lane with picture. [Clock and bundle tests](scripts/test-fcpxml-captions.py)
  cover gaps, cuts and one-frame cues at 25 fps and 29.97 DF. Verify
  caption roles, styling and frame boundaries in Final Cut.
- **IX-09f.2** · Select one language role or omit all captions during
  import. Keep the selected role through reopen and flat FCPXML return.
  [Coordinated SRT and WebVTT](docs/DELIVERY.md#editable-fcpxml-captions)
  use the reviewed cue boundaries. Check an actual multilingual return,
  role assignment, caption styling and placement in Final Cut. Simultaneous
  editing of multiple caption tracks remains open.
- **IX-09f.3** · The caption editor, transcript, delivery queue and flat
  FCPXML review share [subtitle timing and text checks](docs/DELIVERY.md).
  Test literal markup, blank lines, subframe ranges and the half-millisecond
  boundary at 24000/1001 fps. Preserve existing cues during failed imports.
- **IX-09g.1–4** · [OTIO picture speed](docs/OTIO_PICTURE_SPEED.md)
  supports 0.25× through 4× on desktop with FFmpeg at matching 24, 25,
  30, 50, 60, 24000/1001, 30000/1001 and 60000/1001 fps.
  [Frame and audio comparisons](scripts/verify-otio-picture-speed.py)
  cover both loose OTIO schemas before and after aligned trims and all
  five 48 kHz sample phases at 29.97 and 59.94 fps. IX-09g.4 checks the
  camera, rendered MP4 and source clock again on editable review after
  reopening.
- **IX-09g.5** · [Freeze frames](docs/OTIO_PICTURE_SPEED.md#freeze-a-camera-frame)
  keep a single camera frame through whole-frame trims, splits and
  editable Clip.1 and Clip.2 returns. Compare the first, interior and
  last camera frames in the [native checks](scripts/verify-otio-picture-limits.py).
  Verify both versions in receiving editors.
- **IX-09g.6** · [Late camera cuts](docs/OTIO_PICTURE_SPEED.md#use-a-later-part-of-a-recording)
  extend the source range to 216,000 frames. Check timestamps incrementally
  from frame zero through the exclusive end. Limit each edit to 432,000
  scanned frames and 14,400 frames of effects. Compare the last allowed
  frame and refuse a one-tick timing error before the cut. Checks on long
  physical camera recordings remain open.
- **IX-09g.7** · [Reverse picture at 1×](docs/OTIO_PICTURE_SPEED.md#reverse-a-picture-interval)
  requires an explicit source-range convention for unmarked OTIO files.
  Review the first and last displayed camera frames. Keep the chosen
  interval through trims, splits, reopening and verified editable returns.
  Bound the reverse frame buffer estimate to 256 MiB before rendering.
  Check both conventions and all eight clocks with independent decoded
  frame and microphone references. Receiving editor interpretation remains open.
- **IX-09g.8** · [Reverse speed from 0.25× to 4×](docs/OTIO_PICTURE_SPEED.md#reverse-a-picture-interval)
  repeats or skips frames after reversing the selected camera interval.
  Review reports the actual first and last displayed frames and both frame
  counts. Keep aligned trims and splits through reopen and editable Clip.1
  and Clip.2 returns. The 256 MiB reverse estimate counts input frames.
  Compare decoded slow/fast frames, independent microphone samples and both
  source-range conventions. Physical playback and receiving editor returns
  remain separate acceptance.
- **IX-06g.1** · [OMF 2 writer checks](docs/OMF_QUALIFICATION.md) cover
  eight linked and embedded fixtures with an independent Python reader.
  Check both modes in a workstation before adding application support.
- **IX-06f.5** · [Full 8 GiB extraction and linked reopen](docs/AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  passed in [GitHub CI](https://github.com/CrispStrobe/crispaudio/actions/runs/48952198327/job/150561822938#step:14:1).
  Physical storage, native pickers and workstation qualification remain open.
- **IX-06f.6** · [Single RF64 take](aaf/README.md) verified locally and in
  [GitHub CI on #82](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170#step:14:1) with
  4,294,991,871 bytes of mono PCM24, raw CFB traversal, pyaaf2, Craft,
  extraction and a linked Chromium project reopen. Verify other receiving
  applications on physical storage. The 8 GiB aggregate limit still applies.
- **IX-06f.7** · [Re-export linked PCM](docs/DELIVERY.md#embedded-pcm-and-split-mono)
  after reselecting originals. Exercise two renamed recordings and four
  exact trims in the English and German [browser check](scripts/browser_aaf.py).
  Native picker and sandboxed file access still need device checks.

The [IX-06b comparison](docs/AAF_LIBRARY_EVALUATION.md) covers three binary
implementations, 102 exchange cases and a deliberate one-sample mismatch.
[IX-07a](docs/DELIVERY.md#inspect-a-premiere-project) inventories plain
and compressed .prproj files. [IX-07b](docs/DELIVERY.md#review-premiere-cuts)
imports selected normal-speed A/V cuts, explicit links and sequence markers.
IX-07c optionally expands compatible child sequences, preserving parent trims
and mute. Stills and unsupported nests need rendered replacements.
[IX-04c](docs/DELIVERY.md#synchronized-clips-and-camera-angles) imports
selected same-rate synchronized clips and multicam switches. Review the
source hierarchy and selected angles before flattening them to editable cuts.
[IX-04d](docs/DELIVERY.md#returning-the-original-final-cut-hierarchy)
can return the original compound, synchronized and multicam structure
after renaming or relinking an otherwise matching edit.
[IX-09a](docs/DELIVERY.md#editable-audio-levels) adds static clip gain to
both XML formats, independent linear edge fades to modern FCPXML and
editable clip levels, fades, track volume and gain automation to OTIO
through versioned CrispAudio metadata. Review imported levels and
format-specific omissions before Apply or export. The [curve tests](scripts/verify-fade-curves.py)
compare short, overlapping and resumed fades before and after OTIOZ
round trips. Web Audio now initializes the first sample at the fade level.
[IX-09b](docs/DELIVERY.md#aaf-levels-and-fades) exchanges editable AAF
gain, mute, linear edge fades, track volume and automation. Choose separate
faders, combined envelopes or dry cuts. Check the reader-specific losses
in the [AAF matrix](docs/AAF_LIBRARY_EVALUATION.md#editable-gain).
[IX-09c](docs/DELIVERY.md#constant-speed-otio-audio) supports independent
OTIO audio at constant speed. Return rendered WAVs or verify originals
for editable Clip.1 and Clip.2 effects. For picture see IX-09g.1–8 above. Speed ramps remain open.
See the [verification matrix](docs/TIMELINE_INTERCHANGE.md#verification-matrix)
for exact coverage and omissions.

**Next** — Run the [slate and stereo return exercise](docs/TIMELINE_INTERCHANGE.md#editor-return-exercise)
in Premiere, Resolve and Final Cut. Check real dissolves and ticks independently.
Open linked, consolidated and embedded AAFs in actual DAWs. Check both
channels, split panning, one-sample slips and actual handles. Test the
extraction picker, moved packages and long recordings on each desktop OS.
Check Mac-to-Windows and Windows-to-Mac moves. Compare real XML gain,
mute and fade returns with the [stereo references](docs/TIMELINE_INTERCHANGE.md#ix-09--advanced-mappings).
Verify real DAW gain and compare actual Final Cut angle switches
against a continuous external recording. Picture packaging, physical large-file
transfers and in-app OMF 2 remain open. For IX-07b/c compare more native
Premiere projects with matching editor-exported XML and OTIO files,
especially mixed camera audio and nested timelines. Verify ALE in Media Composer. Desktop
picker tests on each OS and full rendered sync qualification remain open.

MPL-2.0 dependencies are accepted alongside MIT, BSD and Apache-2.0. Keep
CrispAudio MIT and fulfil MPL obligations for covered files. The
[licensing checklist](docs/TIMELINE_INTERCHANGE.md#licensing-and-provenance)
also covers native formats, fixtures and excluded dependencies.

## Audio workstation checkpoints

October source candidate 0.13.68 (installed baseline 0.13.33).

The user reaffirmed the full ordered [audio workstation roadmap](docs/AUDIO_WORKSTATION_ROADMAP.md)
on 19 October: native acceptance → source FX → long sessions → monitoring/plug-ins
→ sessions/delivery → restoration/recorded-audio timing. Each phase has concrete
acceptance criteria; existing partial tools must be extended rather than recreated.

**13 December 2026 — Filter and restoration staging** captures each request before
cooperative work yields. Filters copy only dry complements before scattering the
joined render, and clean up partially constructed graphs. Restoration copies
retained input in cancellable chunks before creating its worker; malformed replies,
message errors and aborts settle once. [Paired browser evidence](docs/SOURCE_REPLAY_MEASUREMENTS.md#filter-and-restoration-staging--13-december-2026)
checks exact audio, sustained replay and ownership; sampled memory and heartbeat
results remain mixed. All ordinary and replay admission limits stay unchanged.
Continue whole-window validation/transfer attribution and longer-session release
measurements, then actual Mac helpers/Tauri IPC and Wry qualification.
[Current handoff](docs/WORK_HANDOFF.md#13-december-2026--filter-and-restoration-staging).

**13 December 2026 — Owned plug-in input bytes** sends the codec's Float32 WAV
allocation directly to source-helper staging. Retained PCM receives independent,
cancellable chunked copies before transfer; Blob persistence and delivery keep
their existing APIs. [Paired browser measurements](docs/SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-input-checkpoint--13-december-2026)
check the same audio, repeated replay and temporary ownership. Keep all existing
preview, waveform and replay limits. Continue validation/filter and longer-session
release measurements, then actual Mac helpers/Tauri IPC and Wry qualification.
[Current handoff](docs/WORK_HANDOFF.md#13-december-2026--owned-plug-in-input-bytes).

**13 December 2026 — Owned plug-in return buffers** removes the complete encoded
WAV copy and the decoded PCM copy when private buffer ownership permits reuse.
Other layouts receive independent snapshots. Whole-window validation precedes
bounded dry-gap restoration; originals, cancellation, helper cleanup and all
preview/waveform/replay admission limits remain intact. The
[paired sustained comparison](docs/SOURCE_REPLAY_MEASUREMENTS.md#owned-plug-in-return-checkpoint--13-december-2026)
preserves near-limit PCM through ten passes per workload, with mixed working-set
and heartbeat observations. Continue input encode/copy and validation/filter
measurements, longer-session release and actual Mac helper/Wry qualification.

**13 December 2026 — Hosted sustained replay evidence** records
[PR #98's completed source-replay job](docs/SOURCE_REPLAY_MEASUREMENTS.md#hosted-sustained-checkpoint--13-december-2026):
ten successful passes per near-limit workload, the ordinary 16-profile matrix,
24 cancellations, matching PCM and complete process/temporary-ownership checks.
All nine CI jobs passed before merge `5e9dbd2`.
[Archived reports](docs/evidence/source-replay-sustained/summary.json) retain the
source identities and cycle-level measurements. Baseline/current production is
identical, so differences are repeat observations. Natural quiet memory and
forced GC remain separate diagnostics; no leak result or memory ceiling is claimed.
**Next:** investigate remaining validation/copy costs and working-set trends,
then actual Mac helpers/Tauri IPC and Wry before expanding the existing profile.

**13 December 2026 — Owned PCM in saved-effect replay** removes duplicate utility
worker results, concatenated filter staging and the extra plug-in mask output.
Workers reuse only transferred copies; masks consume fresh helper-owned planes
after complete validation and alias rejection. Originals, dry gaps, processing
math, saved crops, cancellation and one Apply/Undo retain their contracts.
[Matching measurements](docs/SOURCE_REPLAY_MEASUREMENTS.md#owned-pcm-checkpoint--13-december-2026)
compare two near-limit baseline/candidate runs and the full admitted matrix.
Keep the eight-operation, 30-second profile and existing allocation formulas.
The [hosted sustained checkpoint](docs/SOURCE_REPLAY_MEASUREMENTS.md#hosted-sustained-checkpoint--13-december-2026)
above extends the two-pass observations without changing production or admission.
Further memory-trend and actual Mac helper/Wry qualification remain open. Continue the
accepted workstation phases. [Current handoff](docs/WORK_HANDOFF.md#owned-pcm-during-replay--13-december-2026-checkpoint).

**12 December 2026 — Owned ordinary effect previews** completes the next source
staging step after 0.13.68. [Rendered previews](docs/SOURCE_EDITING.md#rendered-external-effect-preview)
use the exact decoded visible window for imported and generated sources. Ordinary
previews, waveform snapshots and saved-effect replay share one queued file owner.
The existing mono/stereo, integer 8–192-kHz and 120-second helper scope remains;
helper metadata and actual WAV headers must retain the source rate, frame count
and channels. Temporary inputs/outputs are released on completion, failure and
cancellation. The 256 MiB staging-file bound is separate from peak RAM.
[Owned-pass tests](tests/unit/audio/SourcePluginPreview.test.ts) and the
[browser exercise](scripts/test-source-plugin-staging.mjs) cover software behavior;
real Mac helpers, Wry grants and physical/signed/mobile acceptance remain open.
The following checkpoint adds the next processor replay slice.

**13 December 2026 — Replay responsiveness and memory qualification** moves
basic audio and channel utilities into disposable workers and chunks full-window
PCM validation and masking. Cancellation stops a utility worker without detaching
originals or publishing a partial history. The same math, crops and admission
limits remain. [Measurements](docs/SOURCE_REPLAY_MEASUREMENTS.md) compare one-second
and near-limit histories in isolated Linux Chromium processes, with per-phase
RSS/PSS, heartbeat gaps, repeated output hashes, cancellation and release. Hosted
CI compares the pull request base before running all 16 current profiles.
The [recorded matrix](docs/evidence/source-replay/summary.json) passes all 16
profiles and 24 cancellations with complete process coverage and unchanged audio.
It shows faster delivery of utility cancellation requests, with higher repeated
working sets and slower replay in the matching local comparison.
The subsequent owned-PCM checkpoint above removes three transient copies.
The hosted checkpoint above records the short sustained protocol; larger-history
and Mac helper/Wry qualification remain separate work. Continue the accepted
workstation phases. No legacy migration.
[Current handoff](docs/WORK_HANDOFF.md#replay-responsiveness-and-memory--13-december-2026-checkpoint).

**13 December 2026 — Chains, filters and restoration in saved-effect replay**
admits current-format built-in chains, filters, de-hum, spectral attenuation and
short-peak declipping around an editable external effect. Every saved processor
and parameter payload is validated before helpers run. Filters retain their
joined-selection history; restoration keeps full-window context before later
crops. Failed or cancelled stages discard the whole replay, including a downstream
declipping stage whose saved threshold no longer finds suitable peaks. Apply keeps
the unedited recipes, originals, siblings and one Undo/Redo through portable reopen.
The eight-operation, 30-second, mono/stereo 44.1/48-kHz profile remains unchanged.
Real Web Audio and worker checks complement simulated external-effect IPC; actual
Mac plug-in/Wry/device acceptance remains separate.
The following responsiveness checkpoint above measures the existing upper bound;
broader admission still requires separate evidence. No legacy migration.
[Current handoff](docs/WORK_HANDOFF.md#built-in-processors-in-ordered-replay--13-december-2026-checkpoint).

0.13.68 makes **ordinary Source Editor Apply transactional** across built-in,
restoration, chain and external-effect drafts. New files are protected before one
project/Undo publication; failed, stale or closed operations roll back their own
files. Project/source/playback/recording transitions invalidate pending Apply even
if the state returns before an await completes. Originals, siblings and journal
coordinates remain intact. No new format/rate admission or legacy migration.
The December checkpoint above adds owned ordinary preview input staging.
[Apply checkpoint](docs/WORK_HANDOFF.md#owned-source-editor-apply--01368-checkpoint).

0.13.67 adds **bounded ordered replay** for verified mixed source histories:
external effects and basic audio/channel utilities, explicit saved-effect selection,
per-operation crop/history preservation and one owned Apply/Undo. Other operations
keep their recipes. The first slice admits eight operations, a 30-second first
window and matched 44.1/48-kHz mono/stereo within a 256 MiB PCM estimate. Legacy,
retimed and unsupported histories remain gated. At that checkpoint, next work was
ordinary source-preview staging, chain/restoration and larger-history qualification,
then the accepted Native and workstation phases.

**Compatibility scope (user decision, 19 October):** no users depend on earlier
project formats or source-edit histories. Do not build legacy migrations, historical
recipe reconstruction or compatibility-only UI/tests. Develop against the current
format; older development projects may require recreation. Preserve original media
and current-session/Undo assets. This supersedes older migration proposals below.
[Current handoff](docs/WORK_HANDOFF.md#ordered-saved-effect-replay--01367-checkpoint).

0.13.66 records **per-operation original-source windows** for new edit histories.
Later crops preserve preceding windows; project save/reopen/recovery validate the
retained original, decoded format and final derivative. Legacy, truncated and
retimed destructive histories are not promoted. This supplies coordinate provenance;
mixed replay still needs processor execution/validation, selection, owned Apply and
qualification. Next: admitted ordered mixed replay, ordinary source-preview staging,
then separate Native admission and the accepted workstation phases.
[Current handoff](docs/WORK_HANDOFF.md#source-edit-window-provenance--01366-checkpoint).

0.13.65 adds **editable saved-effect ranges/channels** in a collapsed section:
exact sample boundaries, saved/clip/full-window presets, disjoint ranges and
individual channels. Fresh full-window rendering preserves pre-trim history;
one Apply replaces the recipe/mask, with outside samples dry and one Undo/Redo.
Next: explicit per-operation window/rate/crop provenance for mixed journal replay,
owned staging for ordinary source plug-in previews, separately qualified Native
admission, then the accepted workstation phases.
[Current handoff](docs/WORK_HANDOFF.md#editable-saved-effect-rangeschannels--01365-checkpoint).

0.13.64 adds **original-based saved-effect editing**, as an explicitly scoped first
slice: one saved plug-in operation, Rendered preview, matched 44.1/48-kHz mono/stereo
and a 256 MiB PCM estimate. It renders the retained full window so trimmed/split
clips keep effect history; Apply replaces one recipe with one Undo/Redo step.
Temporary/derived files use owned transactions, with stale/close protection.
Mixed histories and retimed edits stay gated rather than losing earlier work.
At that checkpoint, next work was journal replay and range/channel editing, separately qualified source
admission, then the remaining accepted workstation phases.
[Current handoff](docs/WORK_HANDOFF.md#original-based-saved-effect-editing--01364-checkpoint).

0.13.63 adds **automatic native FX waveform snapshots**: fresh source-rate helper
renders, 350 ms debounce, cancellation and source/parameter identity, a 64 MiB
PCM allocation estimate, serialized ownership and temporary-file cleanup. Drawing
does not restart native playback or enable Apply. Source-rate/loop-history
differences remain explicit; large or failed previews show source audio.
Next: original-based recipe recall, then separately scoped format/channel/range
qualification and the remaining accepted workstation phases.
[Current handoff](docs/WORK_HANDOFF.md#native-fx-waveform-snapshots--01363-checkpoint).

0.13.62 admits **44.1-kHz source audition** alongside 48 kHz. Native processing
stays at 48 kHz, now stated in its mode label/help; Apply retains the original
source rate and samples. Fractional selection boundaries round to the native
clock, with cancellation before native admission during conversion. Other rates
and channel/range cases remain gated. Next: bounded native FX waveform snapshots
and original-based recipe recall; broaden formats only with separate evidence.
[Current handoff](docs/WORK_HANDOFF.md#441-khz-source-audition--01362-checkpoint).

0.13.61 adds **one contiguous native source selection** in bounded mono/stereo
48-kHz clips. The worker retains clip history before the selected interval; the
cursor and loop stay inside it. A fresh rendered Apply replaces selected samples
and preserves outside audio and original offsets. Short/multiple ranges, other
rates and individual channels remain gated. Next: separately qualified formats/
channels, bounded native waveform snapshots and original-based recipe recall.
[Current handoff](docs/WORK_HANDOFF.md#contiguous-source-selection--01361-checkpoint).

0.13.60 extends opt-in native source audition to whole mono 48-kHz clips using
unity stereo monitoring. Fresh prepared audio and Apply retain mono; monitor
controls do not print into the edit. Hosted Mac workflows also discard partial
restored helper caches before Cargo; ownership validation remains strict.
Rendered remains default. Next: explicit
selection/rate qualification, bounded native waveforms and original-based recipes.
[Current handoff](docs/WORK_HANDOFF.md#whole-mono-source-audition--01360-checkpoint).

0.13.59 combines **actual Tauri command ownership and production native worker/DSP**
using MockRuntime windows and a synthetic null consumer. Tests cover live controls,
recording-command exclusion, cancellation/join, retirement, ring faults and actual
Apple limiter parameters/bypass/helper loss. All queue and inventory guards are
verified in an explicit test-only process; normal Wry behavior is unchanged. This
is separate from .58 Wry snapshot/events and physical/full product acceptance.
Next independent product work is source format/range parity, waveform snapshots
and original-based recipe recall; physical checks do not block that work.
[Current handoff](docs/WORK_HANDOFF.md#native-command-and-dsp-qualification--01359-checkpoint).

0.13.58 qualifies **actual Wry/WebKit snapshot IPC and native lifecycle events**
in a dedicated debug executable with generated PCM, isolated assets/identity/store,
no playback/recording commands and verified queue abort guards. Shared production
cleanup handles real window destruction and app exit; retained snapshot memory
returns to zero. This does not qualify running DSP, full product registration or
physical audio. The full ordered workstation roadmap above remains open beyond
this first software acceptance step.
[Current handoff](docs/WORK_HANDOFF.md#real-runtime-snapshot-qualification--01358-checkpoint).

0.13.57 shares a **verified native-helper build cache** between embedded helpers
and Mac sidecars. Complete source/vendor/SDK/toolchain/target/recipe content keys,
executable/architecture/checksum validation, process locking and atomic publication
replace unconditional duplicate Swift/VST3 compilation. One generation lives in
the existing Cargo target; signing staged copies cannot mutate it. Source/UI/audio
behavior remains at the previous checkpoint; hardware/runtime acceptance stays open.
[Current handoff](docs/WORK_HANDOFF.md#native-helper-build-cache--01357-checkpoint).

0.13.56 tests the **actual Tauri snapshot/playback command handlers** with
MockRuntime windows, managed state, JSON arguments and raw CPS1 bodies. Private
`cfg(test)` output workers keep the tests hardware-free; no runtime null mode is
added. Checks cover window labels, malformed/incomplete uploads, controls,
recording exclusion, fault/error-close cleanup, a blocked close reply and a
pending start during owner retirement. A minimal mock context also rejects a
remote origin. This is command-dispatch acceptance, not WebKit/native-window
behavior, shipped capability validation or actual device/DSP acceptance.
[Current handoff](docs/WORK_HANDOFF.md#tauri-native-command-ipc--01356-checkpoint).

0.13.55 closes native upload admission **before** joining audio owners on window
or app teardown. A late command cannot use a retired snapshot; a command already
admitted under its owner lock is cancelled and joined before cleanup returns.
The actual production playback registry now has hardware-free admission, owner,
recording-exclusion and join tests, using synthetic workers and generated PCM.
The Tauri wrappers retain their existing command contract and real device path.
Actual IPC/window-event delivery, WebKit and physical acceptance still follow.
[Teardown handoff](docs/WORK_HANDOFF.md#native-teardown-admission--01355-checkpoint).

0.13.54 integrates opt-in **Native · Preview** into the Source Editor's shared
Play/Stop. Whole unretimed stereo 48 kHz clips (2048 frames–120 seconds) support
live parameters, warm Original/Preview bypass and monitor gain. Rendered remains
the default. Native monitoring starts at −12 dB or lower and uses a private −1 dBFS
sample-peak limiter; neither changes prepared audio or Apply. Fresh helper passes
retain restored state, originals and one Undo. Source waveforms/analysis remain
labelled snapshots. Ownership transitions stop/join before replacement; faults
require explicit recovery. See the [source UI handoff](docs/WORK_HANDOFF.md#shared-native-source-controls--01354-checkpoint).

Next, in order:

1. Qualify actual Tauri command/window/exclusive-owner transitions with a dedicated
   isolated native app, then WebKit and device/listening/load acceptance. Preserve
   both existing app sessions. Keep Rendered default and Native opt-in meanwhile.
2. Extend source admission only with explicit mono/rate/range state/latency/Apply
   tests. Add bounded native waveform snapshots without treating monitor output
   as edit data. Qualify more plug-ins and real-time/offline mode differences.
3. Continue recipe recall, broader effect chains, resident-memory/long-file work,
   restoration and freeze acceptance as scoped in the gap analysis and handoff.
   CometBeat owns composition; CrisperWeaver owns ASR/TTS creation.

## Prior source checkpoints (historical evidence)

0.13.53 adds a bounded **browser-to-Rust null bridge** for the production source
adapter, CPS1 snapshot upload, native worker and real-time AU/VST3 DSP. Test-only
command dispatch and synthetic queue time are isolated from the app; queue and
device-inventory traps remain. The bridge enables frontend lifecycle qualification
without rebuilding installed apps or opening audio hardware. It is not Tauri
command/window ownership, WebKit or Source Editor UI acceptance. Shared compact
native controls remain the next implementation, with first-pass state from .52
and owner joining from .51. [Latest handoff](docs/WORK_HANDOFF.md#native-source-browser-null-bridge--01353-checkpoint).

0.13.52 defines the source plug-in **first-pass recipe**: every helper render
starts from the state restored during effect selection plus an immutable snapshot
of current parameters. Post-render state never seeds the next render. Saved
parameters are restored with saved state; changing parameters immediately clears
the old prepared result and cancels its job. Late metadata/audio cannot replace
newer work, including source-buffer replacement without a project mutation.
Native source streaming controls remain hidden pending shared transport/UI
qualification. [Latest handoff](docs/WORK_HANDOFF.md#source-plug-in-first-pass-state--01352-checkpoint).

0.13.51 adds a shared source-preview ownership barrier. Native source upload
reserves ownership immediately; replacement, Stop and unmount retain its output
close/join promise. Arrangement playback, recording (including permission),
source/take/Mix A/B audition and input preview/calibration await that barrier.
Cancellation while waiting suppresses late starts. Even a rejected replacement
rate waits for the old output to close before rendered fallback can proceed.
This is frontend lifecycle integration, not activation of native source controls.
[Latest handoff](docs/WORK_HANDOFF.md#native-source-ownership-handoff--01351-checkpoint).

0.13.50 adds isolated **null-output source-worker qualification**. Production
native worker/DSP, the bounded PCM consumer and cursor publisher are shared with
a standalone Mac test driver that traps AudioQueue creation and device inventory.
Fifteen native tests pass: latency-aligned first/last samples, live controls on one
helper, retained delay history across loops, worker pause/control/resume, changed
latency/fault silence, cancellation and cleanup. A pre-cancelled owner now avoids
starting an insert. This uses a synthetic clock, not a physical output device.
Native source audition now explicitly admits **48 kHz only**; its offline plan
remains rate-generic. See [evidence](docs/evidence/native-source-null.json).

At the .50 checkpoint, the next task was to integrate a compact opt-in native source mode into the shared Source Editor
Play/Stop, retaining rendered fallback and admitting only qualified full-clip,
rate/channel cases. Join ownership transitions, validate saved-state/first-pass
Prepare/Apply behavior, monitor headroom and mono/stereo output semantics, and
cover real UI cancellation/fault/device-change paths. Native source UI remains
hidden. Core Audio timestamps, actual device routing/hotplug, WebKit, physical
latency/listening and sustained load remain separate acceptance. Broader FX,
recipe recall, waveform/restoration/freeze work stays scoped below.
[Current handoff](docs/WORK_HANDOFF.md#native-source-null-output-qualification--01350-checkpoint).

0.13.49 resolves the measured AU source-render parity blocker: complete bounded
file reads preserve the requested window, silent input padding drains pending
latency without extending output, and direct manual-output routing preserves
mono level. The original strict browser comparison now passes; 52 actual AU
window cases across 8–192 kHz have zero sample error against stream DSP, including
tiny clips, quantum edges, offsets and saved-state-only cases. See
[evidence](docs/evidence/au-source-window.json). Existing source Prepare/Apply
benefits when built with the new helper; running installed apps are unchanged.

0.13.50 adds the bounded null-output worker checks above and enforces 48 kHz
source-playback admission. The actual output device and shared Source Editor UI
still need their acceptance. Per-rate offline tests do not establish cross-rate
native playback/Apply equivalence. Preserve rendered fallback, channel semantics,
headroom, saved state, originals and one Undo.
[Current handoff](docs/WORK_HANDOFF.md#au-source-window-fidelity--01349-checkpoint).

0.13.48 adds an **internal, hidden native source-audition adapter** using the
existing native-owned output clock, warm latency-aligned bypass and exclusive
transport owner. It isolates a bounded full-clip source plan, preserves mono
listening level, accepts live parameter/monitor updates and handles stale/cancel/
output-change/EOF ownership. No source-editor control has been enabled.

Its historical AU parity failure is documented in the
[0.13.48 handoff](docs/WORK_HANDOFF.md#native-source-audition-foundation--01348-checkpoint)
and [measurements](docs/evidence/native-source-plan.json). Version 0.13.49 resolves
those measured offline differences; real-time source playback remains unqualified.

0.13.47 adds bounded ordered source chains: up to six high/low-pass, level and
clipper stages, individual bypass, compact reorder controls and versioned recipe
metadata. Values/bypass stay live; structural edits stop audition. The existing
serialized waveform/Prepare/one-Undo Apply path retains originals. Next: persistent
native source streaming with aligned bypass/latency and fault/cancel ownership;
broader chain types, seamless topology edits and recipe recall remain scoped.

0.13.46 adds versioned automatic live-filter waveform snapshots. Rendering is
debounced, serialized and limited to a 64 MiB allocation estimate; stale work is
discarded and source-only fallback is labelled. Prepare waits for background work.
Audio continues through the persistent graph; analysis/Apply still use Prepare.
Next: bounded ordered built-in chains, native source streaming and broader
performance/resident-memory qualification. See the handoff for acceptance tasks.

0.13.45 adds a continuous built-in source filter: high/low-pass and attenuating
output update in the playing graph, with smooth Original/Preview switching.
Prepare uses the same static graph for a reversible selected-sample edit; native
source Auto preview remains helper-rendered. Waveform PCM updates on Prepare.
See [source workflow and limits](docs/SOURCE_EDITING.md). This is the first bounded
live source graph, not arbitrary chains or native source streaming.

0.13.44 completes frozen-track Mix A/B restore for live mixer values while
protecting baked fields, plus localized package guidance and a 10 ms minimum
render preflight. Native AU/VST3 freeze qualification uses explicit repo-built
helpers through a test-only pipe bridge and the production browser offline graph;
see the next handoff entry for checked evidence and remaining platform limits.

0.13.43 adds bounded reversible track freeze: pre-fader clip/track DSP, an explicit
0–30-second tail, retained originals/racks, locked baked content, live mixer level/
pan/mute/solo, thaw and single-step Undo. Linked/portable reopen retains both
views; cancellation/project changes discard in-flight results. Initial limits:
10 minutes from zero / 256 MiB, no buses/ducked or linked/grouped clips. See
[freeze scope](docs/TRACK_FREEZE.md). Further native/Tauri/physical parity, streaming freeze,
linked/grouped editing, bus/sidechain freeze and frozen-package remapping remain.

0.13.42 adds opt-in source A/B loudness matching: cancellable integrated
K-weighted mono/stereo analysis, attenuation only, shared sample-peak headroom
and per-voice crossfades. Saved PCM/Apply/Undo are unchanged. Scope is measurable
0.4–120-second selections; unsupported/silent comparisons remain ordinary audition.
See [source restoration](docs/RESTORATION.md). The isolated native preview remains
0.13.41; its human speech check and N5 qualification are still pending.
Next independent work: extend source filters to live chains/native streaming and
broader waveform performance qualification, plus remaining freeze cases; broader
restoration detection/healing/drift tracking remains scoped below.
Start with [the engineering handoff](docs/WORK_HANDOFF.md) for scoped tasks N1–N5,
acceptance criteria and the remaining accepted product backlog.
The implementation records below are historical; their old missing-feature lists
and test counts do not describe the current application.

## Current product boundary and next work

The user's 16 October direction is recording, editing, restoration, mixing and
audio/video finishing. CometBeat owns music composition/instruments/sequencing;
CrisperWeaver remains the broader ASR/TTS workbench and owns TTS creation. TTS
creation is removed from CrispAudio in 0.13.22; existing generated clips, transcript
import/editing and captions remain. ASR launch/setup was retired in 0.13.25 and is
re-exposed through the external CrispASR CLI for word-timed transcription, optional
VAD and per-recording speaker labels. The GUI streams long audio in bounded chunks,
requires a lawful-basis/consent affirmation and uses no speaker database. Transcript
import, word editing and old aligned projects remain. CrispASR audio tasks (separation,
speech regeneration, pause tightening, beat detection) are in scope through the
in-process C-ABI loader in docs/CRISPASR_AUDIO.md; TTS creation is not. Do not build
a second music composition environment.

The [current comparison and gap inventory](docs/DAW_GAP_ANALYSIS.md) covers
ocenaudio, Ardour, LMMS, openDAW, Waveform, MusE, REAPER and Cubase. Implemented
features are not a claim of equivalent depth or production maturity. Large gaps
include a full source FX graph/restoration, native input FX and cue routing,
reversible freeze/render-in-place, session/asset workflows, broader automation,
finishing precision and scalable long-session playback.

All audio-workstation gaps in that inventory are now accepted roadmap work by the
user, including restoration/spectral repair, routing/input DSP, timing, session
management, finishing and long-session streaming. Accepted does not mean implemented;
large architecture changes need their own measured checkpoints. Effect-aware segment
waveforms are implemented through the 0.13.24 continuous-refresh checkpoint. ASR scope cleanup follows in 0.13.25. Proceed with release qualification,
complete-session acceptance, audible recording
count-in/pre-roll, physical-device checks when available and native plug-in
usability, in the accepted order. The gap document records the larger follow-up
sequence and acceptance boundaries. Historical “completed” entries below describe
bounded increments, not a finished state-of-the-art DAW. MIDI/composition expansion
is outside this app's active scope. Long-session paging/streaming is accepted in
the final scale phase; additional codec expansion has no new priority.

Development after 0.13.33 adds [native input transport and worker foundations](docs/NATIVE_INPUT.md):
independent bounded dry/cue queues, contiguous input clocks, explicit incomplete-take
faults and a native static AU/VST3 rack. Generated-input checks exercise real helpers
without WebKit. This is not wired to hardware capture or the recording UI; installed
0.13.33 remains unchanged. A Mac device-bound capture adapter now adds permission
preflight, channel mapping, timestamp validation, raw peak meters and synchronous
stop/disposal guards. Synthetic callbacks and read-only inventory pass; no physical
capture or new UI mode is qualified. A native dry-file worker now checkpoints float
WAV and a checksummed block index, gates complete publication on clean EOF/counts,
and recovers verified prefixes after interruption. Callback-to-file tests retain
partial stop tails and exact dry samples after an AU cue helper fails. A dry capture
session owner now creates files on its worker before opening capture, enforces a
32-million-frame source budget, checks devices/callback progress and joins shutdown
while retaining interrupted takes. It now optionally owns a native cue worker,
reserves up to two inserts per input from a shared eight-insert group budget and
kills registered helpers on cancellation/overflow. Cue failure mutes wet packets
while dry files continue. A group coordinator now validates all inputs up front,
rolls back partial startup, stops all captures before file joins and gates the whole
result with an atomic completion manifest. A cue scheduler now provides bounded
startup, partial-packet consumption, silence on underrun and integer host-clock
mapping/drift detection. A Mac device-bound output adapter now supplies silent
priming/arming, a real queue timeline/anchor path, device/clock watchdogs and guarded
shutdown. Its software callbacks pass with fake queue operations; hardware clocks,
backing/project placement and project insertion/Undo remain before native recording
app integration and physical qualification. A portable shared mixer now sums up to
16 scheduled cue lanes with prepared backing PCM, smooth level/balance/mono controls
and separate cue versus backing fault handling. The Mac shared-output path now consumes this mixer and worker-produced backing
through fixed queues, with atomic cue control handoff and whole-mixer clock binding.
Session/group preparation now completes files and cue racks before any capture
opens. A whole-run owner now coordinates readiness/arming/polling and gates complete
group publication on successful output/backing finalization. Validated timing manifests and an atomic editor take/Undo adapter are now
implemented internally. Owner-scoped Mac app commands and a typed client are now implemented, along with
native-clock lead-in, metronome and loop backing. The 0.13.34 candidate now connects the compact recording UI, native meters,
explicit routing and atomic project insertion. Compatible stays the default. Live monitor balance, per-input cues and mute are
implemented in 0.13.35. Version 0.13.36 adds an in-run timing ledger and verified
interrupted-group recovery commands. Version 0.13.37 adds compact review/import, completed-group reconciliation and
portable import receipts. Version 0.13.38 adds owned recovery progress/cancellation,
bounded project-filtered discovery pages and converted-file persistence on explicit
Import. Version 0.13.39 interrupts cue/backing startup on Stop/Cancel and tests
blocked subprocess cleanup, including late registration. Version 0.13.40 stages
new recovery conversions with owned rollback/retention receipts and bounded
abandoned-transaction cleanup. Version 0.13.41 adds Record-triggered first-use permission and an isolated Mac
qualification preview. Physical acceptance remains N5; follow
[the qualification protocol](docs/NATIVE_RECORDING_QUALIFICATION.md). Unreceipted legacy
files and uncertain successful publication are retained, pending reference-aware
asset management rather than heuristic deletion. See the handoff for the precise continuation.

Local 0.13.33 shares one Web Audio bridge across a native input cue rack.
Two inserts now add 4096 transport samples total rather than 8192 (85.3 vs 170.7 ms
at 48 kHz), plus summed plug-in latency. Static order/bypass, retained dry capture,
fault isolation and resource limits remain. Actual Mac IPC/WebKit AU/VST3 checks
cover one/two inserts for eight seconds and exact bypassed-impulse timing. Smaller
per-insert buffers missed deadlines and are not shipped. This remains a buffered
frontend-driven cue, not native low-latency ingress. Native input DSP, independent
cue devices/backing mixes and wet capture remain next, with physical/long/load
qualification separate. Obsolete generated build-script caches were pruned locally.

Local 0.13.32 adds per-input cue level, stereo pan/mono and optional buffered
native track inserts while retaining dry capture/take timing. Cue setup is collapsed
under Recording → Input. Native monitoring is limited to two enabled static AU/VST3
inserts per input/eight total; it adds 4096 samples per insert plus reported plug-in
latency. It uses the current playback output, not a separate headphone device/mix.
An input-only silent sink keeps raw meters/capture alive while the cue is off or
faulted. Native faults mute the cue and close its sessions without stopping dry PCM.
Actual Mac Tauri/WebKit one/two-AU generated-input checks pass; physical inputs,
VST3 cue chains, long/background/load behavior remain separate qualification.
Next: reduce monitoring latency in the native engine, independent cue devices and
backing mixes, wet capture with retained dry originals; continue restoration gaps.

Local 0.13.31 qualifies nonstationary deterministic material: voice-like envelopes,
percussion and sweeps, including clean-signal damage and de-hum at 8–192 kHz.
These are synthesized fixtures, not real-recording/listening acceptance. Declip
improvement is modest on noisy/transient fixtures; the conservative limits remain.
The restoration graph uses a logarithmic axis to expand low-frequency selection,
with matching shading, mouse/touch input and exact numeric bounds.
Next: native input FX/cue routing; continue real-material listening acceptance,
spectral healing, drift tracking and automatic loudness matching as separate work.

Local 0.13.30 adds bounded offline restoration: mains/harmonic notch filtering,
selected time/frequency-band attenuation and short hard-clip reconstruction. Worker
requests are cancellable and stale results rejected; static source boundaries,
originals and one-Undo Apply remain intact. Spectrogram band dragging and numeric
bounds share a compact collapsed section. Separate audition gain supports common
A/B level and sample-peak headroom without normalizing saved source PCM.
These are scoped tools: spectral attenuation is not spectral healing/inpainting;
clipped runs beyond 2 ms or unsuitable context are skipped. No universal quality
or varied-material listening qualification is claimed. Automatic loudness matching,
full live source FX and further restoration quality/selection workflows remain.
The following 0.13.31 checkpoint adds varied synthetic-material checks and improves
frequency selection; native input FX/cue routing remains next in the accepted order.

Local 0.13.29 adds source channel/polarity operations and bounded manual click
repair to the same preview/A-B/Apply workflow. Stereo swap, dual-mono average and
side-copy retain channel count/timing and require All channels. Inversion/repair
respect the chosen channels/ranges. Repairs interpolate gaps up to 1 ms with clean
context, preserve anchor bounds and retain original audio. Repair audition adds
100 ms context while processing only the chosen samples. Zoom to selection and
connected sample/dot drawing make tiny gaps inspectable. This is conservative
short-gap interpolation, not a general click detector, declipper or spectral tool.
Next: measured spectral repair, de-hum and declipping; continue source live FX,
audition level/loudness matching and broader accepted audio-workstation gaps.

Local 0.13.28 keeps source audition running across Original/Preview, cleanup draft
updates, Reset and loop changes. Short aligned crossfades and a moving source
cursor cover joined selections; active normalization follows target changes.
Comparison controls sit beside playback. Apply remains separate/undoable. Playback
buffers are lazy and voices bounded; recording/source changes/close stop audition.
This is continuous buffered source comparison, not a new live FX graph. Native
source previews still await helper renders; loudness matching, full live source FX,
channel/polarity utilities and manual click repair remain next restoration work.

Local 0.13.27 adds a local reusable track/input/FX template library, including
mono/stereo and gentle speech low-cut starters. Desktop Edit menu, touch ribbon
and Track Settings reach the same compact picker. Saving advanced settings is
collapsed. New tracks are empty, selected, independently identified and undoable;
recording is unarmed, monitoring off and the input defaults to this machine.
Templates exclude audio, takes, time automation and session routing. Native
inserts use their last saved state and require the same plug-ins. Sharing files,
full-session templates and live native-state capture are not implemented here.
Next: restoration quality/selection qualification and native input/cue workflows.

Local 0.13.26 adds bar-based count-in and pre-roll using scheduled Web Audio
anchors. Existing countIn seconds stay a silent delay. Monitor clicks are scheduled
ahead; published takes exclude lead-in input while originals keep source handles.
Cancelling before the recording point publishes nothing. Prepared wet backing
supports one intro before loop passes. Tempo/meter come from the existing global
musical clock; multi-arm uses maxima and selected lead-in has a 60-second budget.
Software PCM/synthetic capture pass; this adds no physical device qualification.
Next: continued source audition/restoration and recording workflow work,
with external-device/plugin acceptance when the relevant hardware is available.

Local 0.13.25 removed the ASR launch/setup GUI and app bridge (word-timed ASR is
later re-exposed through the external CrispASR CLI). Shared guarded
transcript import supports desktop and browser/mobile file selection, preserves
source and project clocks and adds a layout guard for genuine word-timed mix
imports. The current CrisperWeaver standard JSON exporter omits words: its cues
work now, while a word-preserving export remains an explicit cross-app gap. Do
not claim complete word-level CrisperWeaver roundtrip until that exporter exists.

Local 0.13.24 samples ongoing slider edits every 120 ms between serialized renders.
It keeps the last processed waveform visible with FX… until the latest rack is
ready; geometry/source changes discard the old view immediately. Hidden windows
suspend pending preview work. This improves visual feedback, while continuous
audio audition, native inserts and long-clip visualization remain accepted gaps.

Local 0.13.23 adds automatic built-in segment-FX waveform previews while editing.
Visible clips up to 60 seconds / 32 MiB render through the existing offline DSP,
with gain before the rack and fades after it. Original-source normalization keeps
effect level changes visible. Debounced, serialized work rejects stale results;
a 32 MiB/eight-entry cache bounds retained preview audio. Native inserts, longer
clips and failed/evicted previews show a source indicator. Track/bus/master FX
and tails outside clip bounds are excluded; extending these is accepted follow-up.

Local 0.13.20 adds a native-clocked monitor metronome to Mac Live playback.
The existing musical controls enable clicks and change their level without a DSP
restart. Absolute project-frame scheduling follows seeks, fractional beat periods
and loop boundaries. Clicks stay outside effects, exports and mix meters. Native
Preview and prepared recording backing gain monitor clicks in 0.13.21. Continuous native input
DSP, custom plug-in windows, MIDI and disk paging remain separate work.

Local 0.13.21 completes monitor clicks for rendered Preview and recording.
Preview follows the actual source-loop clock. Recording owns the click on its
capture-pass anchor, including after backing audio ends; punch boundaries,
regular-loop restarts and prepared-backing loops retain their own clocks. Stop,
cancellation and unmount clean up clicks. Native Live keeps its existing native
clicks; no second Web Audio metronome runs alongside them. Clicks are not routed
into exports or recorded input. Software PCM/synthetic-capture checks pass;
physical input/output acceptance is unchanged.

## Completed local software work: interaction and recording

The user accepted this order after 0.12.1:

1. Check CI: preceding main and iOS runs passed. New checkpoint runs are tracked separately.
2. Refine numeric controls: useful touch scales, explicit units/bounds, cancellation,
   one Undo per gesture and live feedback for mixer values.
3. Consolidate recording, track, clip and FX inspectors: compact rows and dropdowns,
   explanations behind info buttons, advanced sections collapsed, timeline visible.
4. Exercise complete sample-session workflows on desktop/touch: import/drop,
   selection/trim/fade/mix, generated recording, save/reopen, undo and delivery.
5. Support microphone recording alongside native-effects playback with a measured
   clock relationship, safe cancellation and no dry playback substitution.
6. Prepare distribution: profile/signing checks and signed/sandboxed hosting.
   Native Mac profile setup can use the existing VPS API credentials. Physical
   external-device/plugin acceptance requires the relevant hardware and plugins.


Implemented in 0.13.0: accelerated touch scrubbing with precise keyboard steps,
live editable mixer values with one Undo, one-track modeless settings and collapsed
recording options. Native-rack recording uses a prepared wet backing on the capture
clock; microphone takes and monitoring remain dry. Actual AU/VST3 and local hardened
sandbox probes pass with bundled helpers. Sample editing, comping, save/reopen and
exports pass desktop/touch browser checks. See [checkpoint evidence](docs/evidence/interaction-recording-0.13.0.json).

Distribution follow-up: the hardened sandbox test also passes a VST3 fixture in
Downloads through the existing static entitlement. Final signature/profile identity
and certificate checks, profile-derived Store entitlements and 21 release gate
regressions are implemented; real Mac signature checks run in CI.

TestFlight submission is complete for **iOS and native macOS 0.13.0/build 14**:
Apple processing is valid, internal testing is enabled, and both external Beta
App Review submissions are waiting for review. Both existing groups contain the
correct platform build. A Mac profile was created using the existing account
and canonical certificate. [Submission evidence](docs/evidence/testflight-0.13.0-build14.json).

Local 0.13.1 adds persistent macOS bookmarks for selected plug-in folders and
passes fresh folder access to native scan/render/stream helpers. A real NSOpenPanel
selection outside Downloads and a separate relaunch both pass the isolated hardened
sandbox probe, including external VST3 streaming and Swift helper input reads.
[Folder-access evidence](docs/evidence/macos-folder-bookmarks.json).

Local 0.13.2 extends persistence to selected media/project files and writable
media/output folders, including helper access and native-export staging. File →
Media Folder Access… supports grouped source folders. Dropped/Finder-opened projects
resolve relative media and accept saved format 4. Real sandbox tests pass file reads,
read-only source boundaries, writable project reopening and native AAC output across
five launches; unselected neighboring input remains inaccessible.
[Resource-access evidence](docs/evidence/macos-resource-bookmarks.json).

Local 0.13.3 stages Mac exports privately on the destination volume, avoiding
the extra folder picker for ordinary single-file exports. Other volumes retain
sibling staging and explicit folder access; final publication remains atomic and
exclusive. Project sidecar assets and delivery-folder selections remain explicit.
[Export staging checks](docs/evidence/native-export-staging.json).

Local 0.13.4 restores moved media paths from selected-resource bookmark identities
on Mac relaunch. Project loading, autosave recovery and saved-delivery decoding
apply unambiguous missing-path replacements, retaining manual relinking for
unavailable sources. Existing paths are never substituted.
[Moved-media checks](docs/evidence/macos-moved-media.json).

Next: collect beta feedback, check physical iOS devices and Finder gestures,
commercial plugins and external interfaces.
Local 0.13.6 enables track level/pan and built-in track wet/dry automation passes
during Mac Live playback,
with session-only audition, Touch/Latch/Write, review and one Undo. Preview and
microphone capture remain guarded. Native control updates no longer lose the
last queued value. The Windows recovery-test fixture now uses portable paths.
[Native mix automation checks](docs/evidence/native-mix-automation.json).

Wet/dry passes preserve the six supported effects’ DSP history and restore static
mix or the original Read envelope.
[Native effect mix checks](docs/evidence/native-effect-mix-automation.json).

Local 0.13.7 adds delay feedback and chorus depth passes without resetting running
effect history. [Parameter pass checks](docs/evidence/native-feedback-depth-automation.json).
Local 0.13.8 adds delay time, chorus rate and ring frequency passes. Track delays
reserve history before playback within the existing budget; native oscillators
retain phase across edits, Read restoration and loops.
[Delay and oscillator checks](docs/evidence/native-time-phase-automation.json).
Local 0.13.9 also updates these track effect knobs live, including Undo/Redo,
without resetting processors. Base values follow constructor clamping and remain
subordinate to saved curves. Other built-in settings and rack edits still restart.
[Live knob checks](docs/evidence/native-static-track-effects.json).
Local 0.13.11 makes same-type built-in effect reorders structural in Mac Live
playback, including Undo, Redo and paused resume. Stable optional processor IDs
survive ordinary edits and saved projects; reordering upgrades legacy racks and
pasting creates fresh processors. Knob changes still retain running DSP history.
[Effect identity checks](docs/evidence/native-effect-identity.json).

Local 0.13.10 extends live controls and reviewed passes to master and clip effects,
with scope validation, shared delay-history budgeting and native-fault guards.
[Scoped native checks](docs/evidence/native-scoped-effects.json).
Local 0.13.12 adds native AU/VST3 parameter Touch/Latch/Write passes at every
rack scope, with review, one Undo, independent Read restoration and saved curves
in Live, Preview and GUI exports. Curves use stable scope/instance/address IDs,
normalized values and explicit parameter ranges. Processing is block based.
[Native parameter checks](docs/evidence/native-parameter-passes.json).
Local 0.13.13 integrates native parameter curves with clip moves/nudges/paste,
speed changes and scoped range edits, including comp backups and locked empty
tracks. Splits, trims and slips retain the original timeline clock. Existing mix
snapshots retain curves and reject stale arrangement geometry.
[Native timeline-edit checks](docs/evidence/native-automation-edits.json).
Local 0.13.14 adds a compact native parameter curve editor: graph point editing,
actual-unit numeric fields, Linear/Step, keyboard/touch/pen, bounded dense overview
and one Apply/Undo. Record pass is collapsed; local edits protect locks, stale
projects, capture, metadata ranges and saved state.
[Native curve editor checks](docs/evidence/native-parameter-curve-editor.json).
Local 0.13.15 reuses that editor for built-in clip/master effects with readable
%, ms and Hz, preserves untouched stored precision, and makes built-in clip
curves follow moves, nudges, slides and paste. Speed scaling preserves valid
Linear/Step values at project zero.
[Built-in curve checks](docs/evidence/builtin-parameter-curve-editor.json).
Local 0.13.16 adds compact inspector range selection/copy/paste, numeric bounds,
mouse/touch dragging, playhead paste and time stretching. Built-in clip/master
inspectors share track-lane clipboards; native compatibility includes plug-in,
address and parameter range. Local drafts, boundary guards and one Apply/Undo
remain in place.
[Curve range checks](docs/evidence/curve-range-tools.json).
Local 0.13.17 consolidates track-lane paste review into two fields and a live
before/after curve comparison. Detailed interval/boundary information moves to
an info button. Typing/touch scrubbing remain visual drafts until one Paste/Undo;
carrier-frequency copy/paste labels are corrected in EN/DE.
[Paste review checks](docs/evidence/automation-paste-review.json).
Local 0.13.18 adds inspector segment shaping for built-in clip/master and native
clip/track/master curves. Presets and custom Bézier controls reuse the track-shape
math with raw/normalized bounds. Local review, cancellation, intact-shape reopen,
endpoint preservation and one Apply/Undo remain in place.
[Scoped shape checks](docs/evidence/scoped-curve-shapes.json).
Local 0.13.19 consolidates the remaining track gain/pan/effect shape review into
the same compact controls, with explicit pan minimum, raw effect units and a
single direct Apply/Undo. Detailed guidance and unit context stay behind Info;
snapshot/locks/capture/no-op guards remain intact.
[Track shape checks](docs/evidence/compact-track-shapes.json).
Continuous native input DSP remains future work.
Public App Store review is a separate release decision; iOS 0.3.0 stays published.

Audio troubleshooting interrupted the start: distortion persisted after quitting
CrispAudio. A reversible built-in-speaker format change from 96 to 48 kHz helped;
quitting Firefox and Amazon Music cleared the reported residual crackling. Their
individual roles and the initial cause are unproven. The app is reopened idle,
48 kHz is retained, and the user explicitly requested coding continue. Avoid extra
speaker/microphone checks unless requested. MIDI/codecs/paging remain deferred.

## Completed checkpoint: native playback and delivery

The user authorized these six steps in order on 2026-10-15:

1. Repair CI: the legacy sparse-track validation fix passed general and iOS CI.
2. Continuous native playback: Play/Stop/Pause, history-preserving seek, loops,
   per-insert project/tempo context and a separate monotonic DSP clock.
3. Live mixing: fader/pan/mute/solo/send controls, native parameters and bypass,
   track/master meters, loudness, device rebind and visible fault recovery.
4. Native-rack delivery: direct and queued wet WAV/FLAC/AAC exports with
   cancellation and saved-job source/settings ownership.
5. Qualification: exact loop/seek captures, UI stalls, 44.1 kHz sources,
   eight AU/VST3 instances for a minute including background playback,
   injected helper/underrun faults, recovery and German transport controls.
6. Consolidate the local app, notices, native sample session and documentation;
   diagnose Mac Store signing and prepare a checked dry-run workflow.

Local 0.12.0 implements this native transport on macOS, with an explicit rendered
Preview fallback. Native processing stays at 48 kHz; sources are frozen and
converted when required. Structural edits and unsupported built-in settings restart playback.
Native microphone/automation-pass recording, monitor clicks, custom plugin windows, commercial-plugin and
external-interface acceptance remain outside this checkpoint. Mac Store submission
still needs its native Mac profile setup and signed/sandboxed hosting acceptance;
no upload or release tag is authorized by the local checkpoint.

See [native playback](docs/NATIVE_PLAYBACK.md) and
[distribution status](docs/RELEASE_STATUS.md). The following implementation
records describe earlier increments; their then-pending native transport work is
superseded by this section.

## Accepted ocenaudio comparison stack (2026-10-13)

The user authorized all six steps in the recommended order after local 0.10.12:

1. Complete import/edit/FX/mix/save-reopen/export workflow and compact GUI consolidation.
2. Focused source waveform editor: precise ranges, channel selection, loop audition, sample detail and zero-crossing snapping.
3. Multiple separate ranges and cleanup: audition, silence trim, normalization and protective fades, retaining originals and undo.
4. Timeline-linked analysis: spectrum/spectrogram and selected-range peak/RMS/loudness/clipping statistics in optional panels.
5. Finishing: region exports, naming, metadata, restartable queue and pre-master summing stems.
6. Desktop external audio effect hosting: scanning, bypass, saved state and latency compensation. Audio effects do not require MIDI expansion.

Local 0.11.0 implements the first scope of all six steps: edited sample workflow,
clip FX audition, source-window editing, separate sample ranges/channel processing,
cleanup preview/commit with retained originals, optional spectral/statistical analysis,
named-region delivery, WAV metadata/naming, recovered export snapshots and summing
stems. The initial desktop plugin host supports Audio Unit and VST3 source effects
with generic controls, state, bypass and reported-latency compensation on macOS.
It renders visible source windows up to two minutes and refreshes audition after
parameter edits. Continuous timeline inserts, custom plugin windows, wider plugin
compatibility and Windows/Linux hosting are subsequent extensions, not implemented
by this source-processing host. Native third-party commercial plugins and physical
iPad/interface acceptance remain separate hardware/software acceptance checks.
Local 0.11.1 isolates each VST3 discovery operation with a ten-second deadline,
retains healthy results after scan failures and exposes collapsed failure details.
Local 0.11.2 stores export audio snapshots once, restores queue metadata without
media decoding, supports saved-job media relinking and cleans completed history
without deleting output files. Continuous native inserts remain a larger engine
extension: the current Web Audio playback path needs a streaming DSP bridge.
Local 0.11.3 adds the internal persistent native block transport and bounded frontend
session API. Real AU/VST3 tests compare variable-sized streaming blocks against
whole-file renders and exercise state, bypass, cancellation and hung-child cleanup.
Timeline inserts are still pending AudioWorklet scheduling, graph-wide latency
compensation, seek/loop integration, compact track controls and export parity.
Local 0.11.4 adds and validates the native AudioWorklet bridge with fixed sample
clock, pooled transfers and hard underrun/fault handling. Native VST3 timing and AU
bypass headroom pass through actual Chromium/WebKit worklets. It remains internal
until graph-wide compensation, timeline transport, track UI and export are ready.
Local 0.11.5 adds graph latency planning, integer-frame compensation and two-phase
native preparation/activation. Bypass retains declared plugin latency. Compensated
native/dry bus graphs are tested separately from production TimelineEngine; engine
integration, transport context, track controls and equivalent exports remain next.
Local 0.11.6 connects the planner to an internal TimelineEngine native playback
entry point: scope clocks, compensated clip/bus/send/sidechain paths, audible capture
anchor, cancellable loading and range-end disposal. Streaming IPC now carries binary
float32 packets. The ordinary UI playback command still uses the existing path;
native rack controls/persistence and export remain pending.
Local 0.11.7 supplies per-block project position, tempo, meter and musical origin
to VST3 realtime context and AU host callbacks. State queries require paused audio;
seeks/restarts use new sessions and discontinuous block positions are rejected.
Background/load qualification, equivalent native exports and compact rack UI with
persistence remain pending before ordinary playback activation.
Local 0.11.8 adds internal native whole-graph and history-preserving range exports,
with coordinated offline pauses, accepted-output barriers and cancellation cleanup.
An isolated actual Tauri executable validates wet DSP through production raw IPC
and the same timeline engine, including eight-second silent gaps in visible/hidden
windows. UI-load stress is intermittently failing with underruns and remains a
blocker for normal native rack activation. Wider graph/export qualification,
compact controls, persisted state/recovery and ordinary transport/loop wiring are
still pending. The new export API is not yet connected to delivery queue controls.
Local 0.11.9 persists clip/track/master native racks, program state and parameters
in version-4 projects and migrated recovery storage, with compact controls and
automatic native offline rendering from saved racks. Local 0.11.10 adds inline
AU/VST3 discovery and independent native rack copy/paste. New inserts are disabled;
ordinary native realtime playback remains gated on deadline qualification.
Validation-only backend timing now separates dispatch/helper round trips from
frontend residual delay and retains diagnostics on early failures. A controlled
500 ms UI stall reproduces missed worklet-input delivery despite fast completed
helper calls. Earlier output-delivery failure under heavy system load remains
unexplained. Next: measure worker input, backend completion and worklet acceptance
independently before choosing an off-main transport; then qualify graph-wide fault
handling, normal transport/loops, playback/export session ownership and remaining
FLAC/AAC native-rack delivery. Do not activate native playback or increase buffering
based on an isolated passing run.
The isolated worker probe now demonstrates that transferred worklet messages and
direct custom-protocol fetch both stall with the UI, while worker heartbeat tasks
continue. An independent worker native call waited about 489 ms before Rust receipt
during a controlled 500 ms UI stall; helper processing then took under 1 ms.
Worker-only relocation of the current bridge is rejected. The subsequent isolated
shared-memory/loopback HTTP experiment fixes worklet-to-worker delivery, but worker
HTTP dispatch still waits for the UI. Ordinary `tauri://` assets expose no shared
memory in the measured setup, even with isolation headers; a disposable isolated
HTTP frontend enables it. This frontend was used only for validation, with no
installed-app origin/storage migration. Native realtime remains gated. Stop adding
speculative browser transport variants: native realtime needs a render/audio path
whose deadlines do not depend on WebKit's document thread. Upstream WebKit also
routes worker WebSocket traffic through a main-thread peer; this is source evidence,
not a separately tested WebSocket result on the installed WebKit.

Local 0.11.11 adds explicit rendered preview for saved native racks. Play renders
the finished stereo mix once, then uses the existing monitor/device path. The
compact Preview indicator explains this mode; Play cancels a render while busy.
One memory-only cache serves pause/resume, seeks and source-level range loops.
Audio edits stop/invalidate it; cancelled or stale output cannot start later, and
replacement renders wait for earlier helper cleanup. Master output/loudness meters
remain available; per-track/FX meters, live mixing, microphone recording and monitor
clicks are unavailable in this mode. Existing ordinary playback remains unchanged.
Real Tauri checks capture exact wet stereo PCM during a 500 ms UI stall, seeking
and repeating loops, with zero native DSP calls during playback and helpers closed
before it starts. German GUI checks cover cache reuse, mix invalidation, cancellation
and the recording guard. This does not qualify continuous live native processing.
A validation-only native-owned worker/output experiment now passes exact VST3 wet
PCM through a 500 ms UI stall, with both native DSP and Audio Queue sample-clock
progress. Fixed bounded PCM slots connect the helper worker directly to the native
callback; WebKit carries no per-block audio. Deliberate starvation faults silently,
cancellation closes the helper, and output stays muted during digital capture.
This is a single-insert foundation, not enabled production timeline processing.
The opt-in native-engine graph now compiles owned project/source snapshots and
renders clip/track/bus/master racks, pre/post sends and sidechains on that worker.
It reuses the existing native built-in DSP; integer-frame compensation aligns
merges and both detector/program arrival orders. Insert failures, non-finite output
and changed reported latency latch the entire graph silent. Unit checks cover
varying block sizes and selected file-export parity; real four-instance AU/VST3
capture checks the routed mix, UI stall, starvation and collective cancellation.
These fixtures use generated PCM, with nonzero reported latency exercised by
synthetic inserts. An internal GUI snapshot client now freezes actual decoded
AudioBuffers and project values, uploads bounded binary chunks and seals owned
native snapshots. Cancelled/stale uploads and owner destruction release resources;
active native capture retains its source memory lease until cleanup. Muted range
capture reconstructs DSP history before a seek and gates the unaligned end. It is
not production Play. Next add continuous hardware-clock transport, seek/loop/state
transitions, scope-specific plugin tempo/position, live controls and device
lifecycle before switching the production timeline. See [native engine foundation](docs/NATIVE_AUDIO_ENGINE.md).
Graph-wide faults, transport/loops, session ownership and FLAC/AAC native-rack
delivery remain required before realtime activation.
Record scope and remaining requirements honestly; these are initial complete
workflows, not full commercial-editor parity. Large-file
paging remains deferred unless actual project measurements justify it. MIDI remains
deferred. Built-in microphone, playback and window movement are user-confirmed fixed.

## Accepted next stack (in order)

The user authorized all seven steps on 2026-10-13:

1. Recording reliability, preview input ownership and physical-device acceptance.
2. Take audition, comp-region removal/replacement/reset and version comparison.
3. Track folders, collapse, grouped selection/editing and mute/solo controls.
4. Keyboard navigation, contextual trim tools and precise clip placement.
5. Supported clip/master automation passes and additional useful FX parameters.
6. Mix A/B, metering and export review.
7. Short sample walkthroughs for recording, comping, mixing and video editing.

Work through these in order and preserve compact menus/inspectors. Hardware
acceptance can remain pending user/device availability while independent software
work proceeds; never describe synthetic streams as physical validation.

## Current priority: audio DAW workflow

The user explicitly lowered MIDI priority after 0.9.4. Further MIDI sequencing,
instrument tracks and MIDI interchange are deferred. Continue improving audio
recording, editing and mixing before expanding music sequencing.

The 0.9.5 consolidation moves secondary timeline tools into desktop menus and
command search, keeps compact editing controls visible and folds explanations
into Help. This GUI correction takes precedence over adding more permanent tools.

Clip/master supported FX automation inspectors are implemented in 0.9.6.
They use absolute project time, protected local drafts, one undo on Apply and
save/reopen. Live commits retain the running graph; offline/native comparisons
pass the existing moving-delay tolerance. Track lane/pass tools remain separate.
Supported clip/master recording passes and ring-carrier frequency automation
are implemented in 0.10.2. Arbitrary FX/plugin parameters remain broader work.

Coordinated recording of one to eight armed audio tracks is implemented in
0.9.7, using per-track device/channel/latency and a shared capture clock. Captures
are published together as one undo. Synthetic browser streams pass; physical
multi-device synchronization/drift remains an acceptance check.

The requested sample sessions ship in 0.9.8: audio mix, picture edit with sound
and titles, and alternate-take/comp practice. They open through File/command
search, retain the previous session in Undo and use original bundled/generated
media. Playback, save/open and native audio/video export are locally checked.

Input ownership and take audition/comp removal/reset/version comparison are
implemented in 0.9.9. Built-in MacBook microphone capture and audible speech playback are user-confirmed; additional
physical inputs can be checked later when connected. Track folders, collapse, shared mute/solo and linked clip selection are now
implemented and browser-checked. Faster editing is implemented: visible clip keyboard navigation, exact group
placement, context trims and multi-selection drag. The requested GUI pass is implemented: actual editing mode, boundary handles,
expanded context actions, focused clip dialog, information buttons, touch ribbon,
expanded help and persisted default Fit all. Clip/master Touch/Latch/Write passes and ring-carrier frequency automation are
implemented and checked across GUI/offline/native playback. Mix A/B with synchronized
audition, optional loudness matching, saved mix snapshots and one-undo restore is
implemented in 0.10.3. Actual exported-file audio review and meters are available
from File and completed delivery jobs. Four short modeless walkthroughs use the
original recording, comp, mixing and picture samples. All seven software steps
are complete at this checkpoint. See [mix review](docs/MIX_REVIEW.md) and
[sample walkthroughs](docs/SAMPLE_WALKTHROUGHS.md). Shared frame scheduling does not remove independent-device drift. Track folders
and grouped controls are distinct from routing.
0.10.5 moves direct Record/Stop into the transport, with a separate setup arrow
and live input meters in the transport and active track headers. Default count-in
is zero. Short-clip trim hit targets stay separate and above the playhead.
0.10.6 consolidates track headers with a shared right-click/touch action menu,
readable names at compact heights, per-track recording setup and protected actions
during capture. Trim handles follow the focused selected clip to avoid collisions.
0.10.7 brings video clips the same focused boundary handles and desktop/touch
context actions, retaining linked audio/video edits and protected cancellation.
0.10.8 adds explicit track selection highlights, modeless live fade/clip inspectors,
optional navigation and master loudness, and compact picture track/preview tools.
0.10.9 makes video plain-click/Shift-click selection consistent with audio and
protects track ranges from removed anchors.
0.10.10 preserves compact inspector geometry after dragging/rotation and starts
picture header ranges from a selected clip.
0.10.11 completes empty-track deselection/counts, collapsed-folder and legacy
video markers, displayed-order Shift ranges and selected empty recording targets.
0.10.12 keeps title/caption headers inside compact rows and protects timeline
and dialog changes during recording, with cancellable one-undo drags.
Window movement remains working per the latest user confirmation.
Keep secondary controls in menus or focused inspectors, with concise labels.

Playback remains fixed per user confirmation. M9 paging/codecs remains deferred.
Completed editing/mixing/video milestones and existing MIDI features are retained.

## Requested checkpoint: M2.3–M7

The selected feature stack is implemented and locally validated. The 0.9.0 app
and optimized CLI are installed with autosave preserved. Playback is regarded as fixed
following the user's audible installed-app test. No Apple release is authorized.

- M2.3: twelve selected gain/pan/FX lanes, saved curve handles, protected passes
  and independent copy/retime. The selection is gain/pan, delay mix/feedback/time,
  ring-modulator/bit-crusher/distortion/chorus/reverb mix, chorus depth/rate.
  Arbitrary insert parameters and new clip/master lane inspectors are broader work.
- M2.4: buses, acyclic outputs, pre/post sends and routed ducking, with live,
  offline and native render checks.
- M2.5: master loudness/true-peak estimates and measured, reviewed finishing.
- M3–M4: ordered picture layers, source In/Out placement, composition/keyframes,
  titles, stills, reusable presets and separate captions/sidecars/burn-in.
- M5: explicit timeline input/arming/monitoring, count-in, calibration, punch/loop
  takes, retained originals, comp regions and adjustable crossfades.
- M6: linked speed/reverse, voice-oriented pitch-preserving stretch/transposition,
  retained original mapping and native CLI derivation/recipe export.
- M7: reviewed multicam scenes/shot switching without restarting sound, source
  transcript mapping/search/correction, reviewed multiword lift/extract and sections.

[Checkpoint workflow and limits](docs/EDITOR_CHECKPOINT.md) defines the working
platform boundary: Apple layered/graphic export, nearest-frame retiming, physical capture acceptance,
external CrispASR and device acceptance still required for physical mobile capture.
Browser responsive tests are not physical iOS/Android validation. Existing DSP
precision/tail limits remain explicit. Wider paging/codec rewrites stay deferred.
M8 delivery/interchange is implemented in local 0.9.1: per-export settings,
solo track/bus stems, queue, media collection and reviewed cut-only OTIO export.
See [delivery workflows and limits](docs/DELIVERY.md). Local validation passes and app/CLI 0.9.1
are installed with recovery preserved. Later milestones add queue persistence,
pre-master summing stems, OTIO import and FCP 7 XML. ZIP packaging is still open.
M9 paging/codecs remains deferred by user preference; no rewrite starts implicitly.

M10 foundation is implemented in local 0.9.2: saved constant tempo/signature,
bars/beats ruler, musical snapping, transport-clock monitor metronome and
bar-aligned edit ranges. The absolute AV clock is preserved. See
[musical timeline workflow](docs/MUSICAL_TIME.md). Sample-accurate loop restarts,
tempo maps and live instrument tracks/plugin hosting remain future M10 increments.
M10 notes are implemented in 0.9.3: native Mac/Web MIDI input, piano roll,
quantisation, sine/bell rendering with retained editable notes and type-0 pattern
MIDI export. 0.9.4 adds a reviewed audio-clock MIDI capture pass alongside timeline
playback, ending on stop/seek/loop restart and publishing one placed pattern in
one undo step. See [MIDI workflow](docs/MIDI.md). Live instrument tracks, automatic
MIDI loop takes, arrangement MIDI import/export and richer instruments are now
deferred behind the audio DAW priorities above.

## Historical acceptance: ASR and spoken-word editing (0.8.5–0.8.6)

Implemented local 0.8.5: desktop CrispASR adapter, mix/microphone choice, German
forced word alignment, spoken-word deletion across all sound/picture, frame
coverage, undo/save/load, CLI transcription and word recipes. See
[Speech editing](docs/SPEECH_EDITING.md) for scope and real interview checks.
Implemented local 0.8.6: paste a shortened transcript, review ordered word
matches, resolve repeated occurrences, retain only matched audio/video passages,
one undo step, and export a reviewed CLI recipe. See
[Keep text editing](docs/KEEP_TEXT_EDITING.md) for real interview verification.
This fulfills the newly requested speech-editing increments; it does not complete
the remaining DAW/video roadmap. Embedded/mobile ASR, multiword text selection,
inline forced re-alignment remain future extensions. The source mapping, multiword
review and speaker-label workflow is implemented in 0.9.0. Existing priority/deferred paging decisions below remain in force.

## Product direction and priority decision

Build a useful general audio and video editor in complete, reviewable increments.
The first target is recording, arranging, mixing and finishing interviews,
voiceovers and short videos, with SFX/Voice integrated into the same project.
Grow toward music-production DAW workflows afterward. This ordering reflects our
current footage and feature base; it is not a claim of parity with an established
DAW or NLE.

**Long-recording import/playback optimisation is recorded but deferred.** The user
does not currently regard it as urgent. Native exports already stream the mix;
additional format/export milestones and a disk-paging rewrite must not displace
core editing, mixing and picture tools. Fix reproducible crashes, data loss or
incorrect results as part of the affected feature, even when performance work
is deferred. Reconsider paging only if measured memory/latency blocks the actual
projects needed for a milestone.

## Evidence and existing baseline

Verified by inspecting the current data model, editing helpers, timeline workspace,
playback/render paths and native media backends. Existing capabilities include:

- Audio tracks; multiple picture sources on **one** composition lane; linked AV
  groups; move/split/trim/slip; copy/cut/paste; basic all-track range ripple deletion.
- Clip/track fades, reviewed audio crossfades, picture transitions, source offsets,
  magnetic/grid snapping, frame/sample nudges, markers, editable POS/canvas length.
- Track gain/pan/mute/solo; gain automation points and waveform overlay; built-in
  clip/track/master effects. Voice processing can return to a timeline clip.
- Media bin/inspector, offset/drift analysis, reviewed microphone switching,
  transcript import/edit/navigation/export, basic picture orientation and colour.
- Save/load, linked/portable audio projects, recovery and relinking; native Mac
  WAV/FLAC/AAC/M4A and MP4/MOV paths; optional installed FFmpeg compatibility.

These are foundations to extend, not features to reinvent. In particular,
Range edits preserve unaffected picture transitions and offer reviewed hard-cut
replacement for crossed blends; the default preserve policy rejects such boundaries; gain/pan automation have a focused direct-edit lane; `project.video.clips` is a single
composition lane; timeline effects now include parametric EQ and a sample-peak
limiter, but still lack sends/buses and general parameter automation. Timeline recording/takes are not
implemented. SFX/Voice recording elsewhere does not fulfil that requirement.
Several older workflow documents describe superseded layouts/limits; update the
relevant document with each milestone rather than treating it as current evidence.

Established-product references used to organise the gaps:
[REAPER's recording, routing, automation and takes](https://www.reaper.fm/about.php),
[REAPER User Guide](https://www.reaper.fm/userguide.php), and
[Resolve's editing, trim, layered picture, titles and multicam workflows](https://www.blackmagicdesign.com/products/davinciresolve/edit/).
This roadmap's priority ordering is our product judgement, not a ranking from
those sources or an instruction to reproduce their entire UI.

## Order of importance

| Order | Feature gap | Why it matters |
|---|---|---|
| 1 | Complete range/trim/ripple editing and track protection | Cutting, rearranging and tightening material is the central editor workflow. |
| 2 | Proper mixer, parametric EQ, limiter, metering and editable automation | We must be able to balance and finish the sound, not merely apply effects. |
| 3 | Stacked video tracks and basic compositing | B-roll, overlays and picture-in-picture require more than one picture lane. |
| 4 | Titles, lower thirds, still images and real caption tracks | These are essential deliverables for interviews and short videos. |
| 5 | Timeline recording, monitoring, punch/loop and takes | Import-only editing is insufficient for a recording DAW and voiceover workflow. |
| 6 | Non-destructive speed/time/pitch tools | Needed for timing corrections, slow motion and arranging recorded material. |
| 7 | Multicam and deeper transcript-based editing | High value once the underlying timeline and picture stack are mature. |
| 8 | Delivery presets, stems, queue and project interchange | Enables repeatable finishing and collaboration with other tools. |
| 9 | Long-recording performance and additional streaming codecs | Important scaling work, deliberately deferred behind usable editing features. |
| 10 | Music sequencing, MIDI/instruments and plugin hosting | Required for broad music DAW parity, but a separate substantial product expansion. |

## Implementation roadmap

The desktop M1 editing milestone is complete; M2–M10 remain planned. Deliver small slices in the listed
order; update this plan with actual completion and validation evidence. Do not
assign release numbers or dates before the work is scoped. Desktop implementation,
web fallback and iOS support/device validation must be recorded separately.

### M1 — Make everyday timeline editing complete (desktop milestone complete)

Local 0.8.0 implements the first slice: saved independent time ranges, ruler
selection/handles/numeric bounds, selected-range playback and loop boundaries,
contextual help/EN–DE/macOS playback commands, and persisted audio/picture clip
locks enforced on direct/linked edits and CLI recipes. Range shading covers audio
and picture. Local 0.8.1 adds reviewed scoped lift/extract/insert-gap, saved ripple
participation, linked scope checks, automation boundary values and explicit
canvas/marker/transcript retiming, with GUI/CLI parity and undo validation.
Unaffected picture transitions remain; boundaries through blends or transcript
cues require review rather than silently damaging them. Generic range blend
handling is explicit (see 0.8.11 below). Local 0.8.12 completes the desktop
workflow audit and interactive source-handle/limit feedback. Mobile device
validation remains a separate release gate; musical sample-accurate looping is deferred.
Local 0.8.2 adds explicit selected audio-range export with full DSP preroll,
native bounded output, CLI audio/video export bounds and a reviewed action to
reuse the selected range for picture export. Real interview WAV samples match
the full mix slice; WebKit preserves delay history and exact sample counts.
Local 0.8.3 adds reviewed rolling cuts, ripple trims and trim-to-playhead with
source-handle/link/lock checks, edit-point navigation and macOS commands. GUI/CLI
parity covers eight cases; real linked Canon/H6 trims were rendered. Rolling
requires abutting cuts, not blends. These conservative limits remain explicit.
Local 0.8.4 adds named edit groups distinct from AV links, a persisted grouping
toggle, independent clipboard/track-import copies, and command search with
shortcut hints. Grouped scopes/locks are enforced in GUI and CLI; WebKit covers
group controls, command execution and German phone-sized layouts. Snap targets
exclude moving group members. These additions do not add effects or mixing routes.
Local 0.8.7 adds reviewed slide editing: fixed middle content moves between two
abutting neighbours, with linked AV, source-handle limits, locks, frame quantisation
and one undo. Incoming picture blends and ambiguous overlapping lanes are rejected.
Local 0.8.8 allows rolling existing two-clip picture transitions while preserving
their type and overlap length; linked audio moves by the same frame displacement.
Source handles, frame edges, locks and surrounding transition topology are checked.
Local 0.8.9 extends slide to incoming/outgoing picture overlaps, preserving both
windows and fixed middle source content while linked sound moves with it.
Local 0.8.10 adds linked ripple trims through picture overlaps: trim selected
source content, retain both transition windows and shift following participating
lanes. Clip IDs/links survive, with common scope/lock/global retiming checks.
Local 0.8.11 adds an explicit range policy: review each crossed picture overlap
and replace it with a hard cut at the original blend end before lift/extract/insert.
The preview includes resulting cut times; unaffected transitions/source clocks and
linked sound remain consistent. The CLI defaults to preserving blends and accepts
`transitionPolicy: "cut"` explicitly. Lift retains the canvas even after removing
its entire contents. Transcript boundaries still need review/adjustment; speech
edits keep their conservative default.
Local 0.8.12 completes the desktop M1 audit: actual extract/roll dialogs, linked
picture/two microphones, excluded fixed music, selected-range playback, actual
save/reopen and byte-identical range exports, undo/redo and native audio/video
render checks. A real Canon/H6 extract-plus-roll also matches the expected PCM
exactly. Direct audio/video edge dragging now shares bounded source/timeline
clocks, inward frame limits and a source-reserve display for linked partners.
Escape/cancel restores the original arrangement and pre-drag history/redo.
Local 0.8.13 adds the M2.1 mixer foundation: bottom dock, horizontal track/master
strips, stereo peak/RMS and held peak/clipping reset, dB faders, pan, mute/solo
and existing inserts. Mixer changes update the running graph without rebuilding
playback; persisted master gain applies to GUI/native exports. Browser narrow
layout checks do not substitute for physical iOS validation. Local 0.8.14 adds the graphical EQ portion of M2.2: pass, bell and shelving
bands with response/drag/keyboard/numeric controls and native DSP parity. Local
0.8.15 completes the limiter/gain-reduction portion: stereo-linked sample peaks,
instant attack, adjustable release, no lookahead or added latency, and GUI/native
export support. Local 0.8.16 adds the focused direct-edit gain lane; further M2.3 automation work precedes routing/buses. Desktop M1 completion does not imply iOS device
validation or sample-accurate musical loop restarts.
Loop restarts use the existing frame-driven scheduler; this is not sample-accurate
seamless musical looping. Paging and new codec work remain deferred.

1. Add explicit **time-range selection**, with range handles and a visible choice
   between clip selection and range selection. Reuse the existing selection model.
   Play/loop/export a selected range; clear it without losing clip selection.
2. Introduce track lock and explicit ripple participation/sync-lock. Locked tracks
   cannot be moved, trimmed, split or deleted by indirect edits; explain any blocked
   operation. Define how linked groups interact with locks before exposing controls.
3. Extend existing ripple deletion to lift versus extract, close-gap and insert-gap
   operations, with selected-track/all-participating-track scope. Handle transition
   boundaries and retime automation, markers and transcript cues deliberately.
   Do not silently discard those objects or require all transitions to be removed.
4. Add rolling trim (adjust a shared cut while keeping total length), ripple trim,
   trim-to-playhead and previous/next edit navigation. Keep slip editing visible;
   add slide after rolling/ripple semantics are stable. Show source handles and
   limits while dragging, with numeric/frame/sample control in the inspector.
5. Add persistent named edit groups distinct from AV source links, and a simple
   command search/shortcut reference for these actions. Keep common actions in the
   timeline/context menus and macOS menus; use the existing inspector on touch.

Completion example: remove an interview digression and tighten a cut with the
camera and two microphones in sync; music may stay fixed or ripple by explicit
choice. Preview, range export, save/reopen and undo/redo preserve the same result.
CLI recipes expose deterministic range/trim/ripple operations where applicable.

### M2 — Make sound mixing a first-class workflow

1. **Foundation complete in local 0.8.13.** Dockable track/master strips: peak/RMS meters, peak hold,
   clipping indication, dB faders, pan, mute/solo and inserts. On phones/tablets,
   show a focused strip or horizontal strip list rather than shrinking everything.
2. **Complete in local 0.8.14–0.8.15.** Graphical parametric EQ (high/low-pass,
   shelves and bell bands), sample-peak output limiter and compressor gain reduction.
   Existing effect presets remain compatible. Limiter follows master gain, has
   instant attack/adjustable release and adds no latency. True-peak is M2.5.
3. **Selected workflow complete in local 0.9.0.** The incremental implementation
   record follows; the twelve selected targets are enumerated in the active section.
   **Gain-lane slice implemented in local 0.8.16.** Focused lane shares timeline
   zoom/scroll; mouse/touch add/move/delete, keyboard/numeric edits, snapping,
   locks, one-step commit/cancel, save/open and existing range retiming. Linear
   gain with held endpoints; last supplied duplicate timestamp wins. Playback
   updates without restarting. **Local 0.8.17 adds envelope copy/paste and time
   stretching**, with selected-range/whole-envelope snapshots, interpolated edges,
   one-sample outside guards, locked destination protection, no-op/cancel history
   preservation and native recipes. Local 0.8.18 adds absolute pan points with the same direct editing, live updates,
   save/load and range retiming. Local 0.8.19 adds reviewed pan envelope copy/retime with an independent clipboard,
   static-pan snapshots and native recipes. Local 0.8.20 adds track delay wet/dry mix lanes,
   live complementary ramps, rack-attached envelopes, scoped range retiming and native recipes. Local 0.8.21 adds independent delay feedback lanes (0–95%)
   with live history preservation and native parity. Local 0.8.22 adds protected
   Read/Touch/Latch/Write pass capture on gain/pan/delay mix/feedback, explicit
   session arming, live audition, bounded review/apply, cancel/redo and native recipes.
   Capture uses audio-clock/frame samples; seeks, loops and interruptions discard
   drafts. Local 0.8.23 adds reviewed delay mix/feedback envelope copy/retime,
   separate session clipboards and native source-range/portable recipes.
   Local 0.8.24 adds outgoing Linear/Step point curves on all available lanes,
   with native/GUI scheduling, curve-aware clipboard/range/pass guards and validation.
   Local 0.8.25 adds delay-time lanes (0–2000 ms), live scheduling without clearing
   history, protected pass recording, an independent copy/retime clipboard and native DSP.
   Local 0.8.26 adds reviewed Ease-in/Ease-out/S-curve segment shaping on all five
   targets, baked into editable linear points with native recipes and outside
   protection. Local 0.8.27 adds reviewed custom Bézier with two pointer/keyboard/
   numeric handles and matching native recipes. Further selected FX parameters
   and persistent curve handles remain open. Local 0.8.28 adds ring-modulator mix
   lanes, protected recording, an independent clipboard and GUI/native rendering.
   Local 0.8.29 adds the same workflow for bit-crusher mix; local 0.8.30 adds distortion mix while preserving oversampling history.
   Local 0.8.31 adds chorus mix with delay-history and modulation-phase preservation.
   Local 0.8.32 adds reverb mix, retaining convolution history and the existing dry blend.
   Local 0.8.33 persists applied shape review handles with whole-span revision;
   Local 0.8.34 adds direct timeline handles for intact saved custom spans;
   Local 0.8.35 extends direct handles to ordinary Linear and saved preset spans;
   Local 0.8.36 adds chorus depth editing/recording/copy-retime and native recipes;
   Local 0.8.37 lets any intact saved shape interior point expose whole-span
   direct handles and review, while retaining individual point editing.
   Chorus rate completes the selected twelve-target workflow in 0.9.0; arbitrary
   additional parameters and new clip/master inspectors remain broader work.
4. Add buses and sends: start with track-to-bus routing and shared reverb/delay;
   specify pre/post-fader sends and feedback-cycle rejection. Sidechain/ducking
   follows the routing model; it should not be an unrelated special-case graph.
5. Add master loudness/true-peak readout and a target-based finishing action with
   a reviewable result. Keep existing microphone automation and loudness analysis
   integrated rather than duplicating them.

Completion example: balance question/answer microphones, EQ both, automate level,
add shared room reverb and export a controlled mix. Playback and supported native
renders use the same routing, automation and effects, with meaningful audio checks.

### M3 — Allow layered video and basic compositing

1. Migrate the single picture lane to ordered video tracks, reading all existing
   projects unchanged. Persist order, visibility, lock, linked audio and clips;
   update editing/selection/overview/serialization before adding compositor effects.
2. Implement top-down picture composition with opacity and normal alpha blending,
   gaps, independent lane overlaps and transitions. Preview and native exports must
   interpret the same stack. Remove the current two-picture/single-lane assumptions
   only when the new renderer supports those cases.
3. Add position, scale, crop and rotation controls with handles in the viewer;
   then keyframes for transform/opacity. Start with ordinary linear interpolation
   and extend to easing. Retain source orientation and frame-accurate timing.
4. Add source preview with source In/Out, insert/overwrite and append actions,
   reusing the media bin. Support silent picture imports. Make project resolution,
   frame rate and aspect ratio explicit, including portrait output.

Completion example: add B-roll above the interview, a picture-in-picture shot and
an opacity fade; reopen and export the same composition without moving its sound.

### M4 — Finish videos with titles, graphics and captions

1. Add still-image clips and a text/title track: editable text, font/size/alignment,
   colour/background, safe-area guides and a small set of lower-third templates.
2. Add a distinct caption track with timed cue editing and preview. Reuse existing
   transcript exchange; transcript text and delivery captions are related objects,
   not automatically the same artifact. Support SRT/VTT export and optional burn-in.
3. Add simple keyframed title position/opacity and reusable title presets. Validate
   wrapping, DE text, missing fonts and touch editing at the target output size.

Completion example: deliver the interview with speaker names, opening/closing title
and corrected German captions. Native picture export includes the selected text
and graphics; sidecar captions remain separately available.

Follow-up graphics track (see [GRAPHICS_ROADMAP.md](GRAPHICS_ROADMAP.md)):
- project-owned artwork manifests, relinking and reproducible SVG/PPTX conversion;
- a proper canvas editor (Konva/react-konva spike) for groups, snapping, shapes,
  diagonal Bauchbinden, text boxes and presets, editing the same CLI JSON;
- cross-platform MP4 graphics via pre-rendered RGBA PNG + FFmpeg overlay (or a
  wgpu compositor), with platform encoders and explicit licensing gates.

### M5 — Record directly into the arrangement

1. Add timeline track arming, input device/channel selection, input meters and
   explicit monitoring state. Record at the playhead with a count-in, preserve
   original captured media and allow immediate playback/undo. Begin with one input
   track; simultaneous multi-input recording requires platform-specific validation.
2. Add recording latency calibration/placement and dropped-frame/device-change
   reporting. Ensure monitored sound is not recorded again as an unintended loop.
3. Add punch In/Out and loop recording; store passes as takes, then take lanes and
   comp regions with adjustable crossfades. Keep the source takes recoverable.
4. Add appropriate macOS menu/keyboard/touch controls; document mobile permission,
   interruption and background behaviour only after device testing.

Completion example: record a voiceover with the attached USB microphone over an
existing scene, replace a sentence by punch-in, choose the best take and export.

### M6 — Change timing without destructive round trips

1. Add explicit clip playback rate and reverse, with linked AV time mapping and
   source bounds. Distinguish changing speed/pitch together from preserving pitch.
2. Add pitch-preserving stretch for audio and explicit pitch transposition; use
   cached derived media if needed, retaining the original and the editable settings.
3. Add video speed changes and later speed ramps. Define frame duplication versus
   interpolation clearly; optical-flow slow motion is a later quality extension.
4. Keep automation/fades/source offsets and linked clips correct under rate changes;
   expand precision/sync tests and CLI recipe/export support alongside the GUI.

Completion example: retime a scene and its linked sound, adjust a voiceover to fit,
then revert the processing without losing the original source.

### M7 — Multicam and transcript-driven interview editing

1. Build a multicam clip/group using saved sync results and the layered picture
   model. Display angle previews and switch angle at the playhead while keeping
   continuous independently mixed microphone sound.
2. Separate source transcript timestamps from edited-timeline cues. Add word-level
   selection/search and a reviewed proposal to lift/extract selected speech; reuse
   M1 edits so picture, linked sound, markers and automation remain consistent.
3. Add scene/section organisation, transcript correction and speaker labels;
   retain human review for ambiguous microphone/speaker/angle decisions.
4. Integrate CrispASR through an explicit CLI/backend contract when transcription
   is added. Do not create a new shared cross-app engine just for this integration.

Completion example: shorten a multi-angle interview by transcript selection and
choose shots while preserving the reviewed Tr1/LR microphone mix.

### M8 — Repeatable delivery and interchange

1. Add per-export settings/presets for resolution/frame rate, range, audio layout,
   codec/quality and caption delivery. Do not hide all delivery choices in global
   defaults. Validate before rendering and explain unsupported platform choices.
2. Add track/bus stems, selected-clip exports and a cancellable render queue with
   clear progress, output paths and retry. Reuse current job ownership/publication.
3. Add collect/copy project media and portable project packaging with missing-media
   review. Extend current relinking/recovery rather than replacing it.
4. Follow [IX-00 through IX-12](docs/TIMELINE_INTERCHANGE.md) for editable
   timeline interchange. Report losses in FX, routing and titles. Keep the
   original session available throughout exchange.

Completion example: deliver a landscape/portrait version, caption sidecar and
separate dialogue/music stems from one saved project, with reproducible settings.

### M9 — Deferred scaling and codec work

This records the previous performance proposal; it is not the next priority.

1. Measure real Canon/H6 import time, peak memory, waveform readiness, seek latency
   and playback stability, including reopen/recovery. Establish actual constraints.
2. Add native chunked decoding, cached multiresolution waveform peaks and bounded
   audio read-ahead around the playhead for linked desktop sources. Adapt import,
   project loading and recovery together; retain browser/in-memory paths.
3. Validate crossfades, FX history, seeking and AV synchronization with the paged
   path. Share the source/routing contract with the existing native mixer; no need
   for a separate shared cross-application engine.
4. Extend MP3/Opus streaming only through a genuine incremental encoder/container
   API; the existing whole-buffer Glint call is not streaming. A bundled permissive
   WebM path is separate work, not implied by invoking optional installed FFmpeg.

Move an individual item forward only when it blocks a higher-priority milestone
or measured real-project use, and record why the priority changed.

### M10 — Broader music DAW capabilities (later product expansion)

- Add tempo/time-signature and bars/beats rulers, metronome, musical snapping and
  loops before MIDI sequencing; preserve the existing absolute AV clock.
- Add MIDI device input, piano roll, quantisation and basic instruments, then
  instrument tracks and MIDI export. These are substantial new engine features.
- Evaluate desktop plugin hosting after the bus/automation/latency model is solid;
  check SDK/dependency licences and build/platform isolation before choosing a
  format. Desktop plugins do not automatically work in web/iOS builds.
- Add advanced musical stretch/warp, freeze/render-in-place, folders and larger
  session organisation once the preceding workflows justify them.

This milestone is necessary for broad music-production parity, but it should not
consume the interview/video editor's near-term milestones.

## Delivery rules and milestone acceptance

- Prefer built-in MIT/BSD/Apache-compatible implementations and existing system
  APIs. MPL-2.0 is also accepted. Check the selected dependency graph and provide
  required notices, covered source and access instructions for distributed builds.
  Optional installed FFmpeg remains explicit; do not silently bundle GPL tools.
- Implement project state, migration, undo/redo and saved representation with the
  feature. CLI edit/render behaviour should match GUI semantics where meaningful;
  GUI-only gestures and live device workflows do not need artificial CLI mirrors.
- Desktop video preview and export must share composition/time semantics; label
  approximations explicitly. Never ship a control whose renderer ignores it.
- EN/DE, keyboard/macOS menus, mouse and touch, contextual help, accessibility and
  compact layouts are part of each feature, not a final polishing phase.
- Test relevant edit invariants and audio/picture results, then validate the actual
  Canon/H6 interview or USB-mic voiceover workflow. Browser headless checks and
  simulator CI do not establish physical iOS recording/video correctness.
- Update the relevant workflow docs and RELEASE_STATUS with actual support/limits.
  Build/install a reviewable local milestone; tags and Apple distribution remain
  separate actions governed by the existing release workflow.

## Next concrete implementation slice

M2.1 and M2.2's EQ/limiter/gain-reduction controls are available in local 0.8.15.
M2.3's gain/pan direct lanes and gain envelope copy/retime are available in local
0.8.33, including independent pan envelope copy/retime, track delay mix/feedback/time
lanes, independent delay envelope copy/retime and protected Read/Touch/Latch/Write capture with explicit review.
Outgoing Linear/Step curves and reviewed Ease-in/Ease-out/S-curve point generation
and custom Bézier review handles are available, with ring-modulator mix added in 0.8.28 and bit-crusher mix in 0.8.29, followed by distortion mix in 0.8.30 and chorus mix in 0.8.31, then reverb mix in 0.8.32. Next add further selected FX parameters;
M2.3 remains open. Keep
buses/sends as M2.4 and loudness/true-peak finishing as M2.5. Codecs and disk paging
remain deferred; physical iOS validation remains outstanding.

---

# Historical implementation records (archived)

The following material is retained for provenance. Completed items and obsolete
baselines below must not override the active roadmap above.

# Interaction follow-up — local 0.6.4

Implemented fullscreen focus/keyboard isolation, long-list track drag scrolling,
Escape/capture cancellation, compact touch header geometry and status indicators.
Playhead hit targets no longer extend into neighbouring track controls.

# Preview and seeking follow-up — local 0.6.3

Fixed gap/tail preview loading, fullscreen request completion after close, visible
fullscreen failure notices, frame stepping across the extended canvas and typed
position viewport follow. Browser playback in intentional black is covered.

# Timeline usability — local 0.6.2

Implemented video removal/undo, pointer and keyboard track ordering, shared row
height extremes, help, editable position/canvas duration, automatic partial-video
dissolves, reviewed audio crossfades, portal fullscreen viewer and staged audio
import into existing/new tracks. Longer canvas exports black picture and silence.
Two simultaneous picture clips on one lane remain the composition limit.

# Shared timeline — local 0.6.1

Video clips now follow the audio ruler, zoom and horizontal scroll. A separate
ProjectOverview navigates the entire arrangement; VideoViewer remains fitted.
This supersedes the earlier fitted editable picture lane.

# Media workspace progress — local 0.6.0

Implemented multiple picture sources on one composition lane; linked AV editing;
frame trim/slip/ripple, configurable grid and markers; saved sync and optional audio
drift correction; reviewed mic switching, shared automation, noise reduction and
loudness measurement; transcript exchange/editing; optional resizable workspace;
proxies, cancellation, recovery and media relocation. CLI recipes and linked-source
rendering share the internal desktop media crate. See docs/MEDIA_WORKSPACE.md.

Remaining architecture work: fully paged GUI audio (CLI already streams files),
stacked multicam/linked clip rate changes, native mobile video composition and
physical-device tests. These are not claimed by 0.6.0. Browser/touch checks do not
prove iOS native behavior. Keep advanced transition preview limitations visible.

## Precision and picture editing (2026-10-08, local 0.5.0)

Implemented fitted video overview, draggable playhead, magnetic edges, exact/ms/sample
nudges, track fade envelopes and Voice round trips. Single-source picture clips now
support split/move/source trim/delete and timed transitions in GUI + CLI. Export
validates overlaps and never ripples audio implicitly. See TIMELINE_WORKFLOW.md.
Remaining: multiple picture sources/lanes, linked AV groups/ripple editing, frame-rate
selection, full 3D page simulation, native mobile video engine and device validation.

# CrispAudio — Production Readiness Plan

## Generic timeline workflow (2026-10-08, local 0.4.1)

- Replace the interview workspace with generic optional media tools.
- Move transport adjacent to tracks; expose Fit all, time zoom, track height,
  horizontal navigation and correct trackpad wheel axes.
- Implement New project/reset with undo, full project files, reusable track files,
  standalone camera import, and offset-only track auto-sync with drift reporting.
- Guard video readiness, retry loading, expand viewer with native fullscreen and
  fallback; preserve video duration through audio edits.
- Define consistent temporary Solo override of saved Mute for playback/export.
- Remaining: drift correction for arbitrary already edited tracks, silent-video
  import, multiple picture clips/multicam, native/device UX validation.

## Interview editing (2026-10-08, Codex — implemented)

- Merge `ios-native-features` into main and verify existing gates.
- Add an internal desktop media module and standalone `crispaudio` CLI: probe,
  correlate multiple anchors, estimate offset/drift, preserve channel count,
  render aligned 24-bit audio, and remux video without re-encoding its picture.
- Add a GUI sync/import workflow, video preview, confidence review, manual offset
  adjustment, and export of the edited timeline onto the original video.
- Preserve sample precision in portable projects and persist video/source metadata.
- Verify synthetic offset/drift cases plus the real Canon/H6 interview. Keep all
  personal recordings and generated media outside the repository.
- Verified: frontend lint/build/tests; native macOS app build and 16 Rust tests;
  five media DSP tests; generated-media CLI integration tests; browser GUI flow
  calling the real CLI; full Canon/H6 export with unchanged picture/camera hashes
  and residual alignment <= 1.75 ms across beginning/middle/end checks.
- Multiple picture clips/ripple editing/multicam, speaker-to-mic automation, and transcript navigation are
  follow-up work, documented in `docs/INTERVIEW_EDITING.md`.
- No separate cross-application engine. FFmpeg/FFprobe are desktop prerequisites;
  web/mobile keep the existing audio editor.

## Visual timeline and video workflow (2026-10-08, local 0.4.0)

- Implemented source-normalized waveforms, transient-preserving aggregation and
  deep-zoom samples, plus a normalized two-mic alignment overlay.
- Added the shared-clock filmstrip lane, larger/fullscreen video viewer and
  approximate time stepping. Single locked video; no arbitrary montage yet.
- Persisted in/out range; GUI and CLI export accurate encoded sections while
  preserving stream-copy behavior for the full recording.
- Local version bumped to 0.4.0; this does not itself submit an Apple release.

## Touch workflow and release readiness (2026-10-08)

- Fixed global CSS reset overriding Tailwind spacing utilities.
- Implemented guided file setup, explicit microphone comparison, preview toggle,
  waveform fit, position scrubber, visible clip split/delete actions, track mixer,
  and dialog-based clip inspector. Shared vertical scrolling keeps headers aligned.
- Touch selects/scrolls by default; moving/trimming is an explicit mode. Batch WAV
  import creates separate microphone tracks. iOS saves portable embedded audio.
- Documented exact Canon/H6 CLI and GUI steps and current distribution evidence.
- Open: real-device iPhone/iPad validation; full native mobile video workflow;
  macOS App Store signing and sandbox/media packaging. Do not describe the new
  interview feature as available on iOS or submitted to Apple.

## Historical v0.3.0 baseline

> **Status: COMPLETE (v0.3.0)** — All items addressed. CI gates green: eslint clean,
> `tsc --noEmit` clean, 845 JS + 11 Rust tests pass, `vite build` succeeds.
> PWA service worker, full i18n (EN+DE), WCAG accessible, mobile responsive.
>
> | Item | Status |
> |------|--------|
> | P0.1 SFX presets/waveforms/sliders dead (immer MapSet) | ✅ done |
> | P0.2 Voice processing stub → real VoiceEngine | ✅ done |
> | P1.1 Settings screen | ✅ done |
> | P1.2 About dialog | ✅ done |
> | P1.3 Third-party licenses list | ✅ done |
> | P1.4 i18n init + full string migration | ✅ done (init + all 3 panels + nav/modals/status bar; EN/DE at 263-key parity, all `t()` keys verified) |
> | P1.5 Timeline audio import | ✅ done |
> | P1.6 Timeline export mix | ✅ done |
> | P1.7 Tauri backend / persistence | ✅ done — project save/load (audio embedded as base64 WAV) via Tauri dialog + save_project/load_project; dead `ProjectData` removed. (`export_wav` command still unused; exports use the JS WAV encoder by design.) |
> | P2.1 SFX auto-generate on mount | ✅ done |
> | P2.2 StatusBar clock | ✅ done (panel-aware live playhead) |
> | P2.3 Timeline undo/redo hook misuse | ✅ done |
> | P2.4 Fake spectrum (SpectrumCanvas) | ✅ done (real radix-2 FFT magnitude spectrum + tests) |
> | P2.5 Dead/duplicated code | ✅ done (removed unused EffectsPanel, SpectrumAnalyzer) |
> | P2.6 A/B copy ignores locks | ✅ resolved by design — "copy to other" / swap are slot-level ops that intentionally replace the whole target slot; locks only guard preset/randomise within a slot |
> | P2.7 Build-fix commit | ✅ done |
>
> **All plan items addressed.** Remaining backend command `export_wav` is left
> as scaffolding (exports use the JS encoder); not a blocker.


Status of the build: **compiles, lints clean, 331 unit tests pass, `tauri build` produces a
signed-less `.dmg`/`.app`.** The problem is not the build — it is that large parts of the app
are **not wired end-to-end**. The UI renders but most interactions are dead.

This document captures the findings from a full audit of `crispaudio` compared against the
original working apps it was assembled from:

- **crispfxr-app** — original working SFX synth.
- **voicelab** — original working voice processor.
- **CrispSorter** — sibling Tauri+React app (only the Rust
  backend is present locally; its frontend isn't on disk, so Settings/About/Licenses are rebuilt
  from crispaudio's own primitives rather than copied).

---

## 0. Severity legend

- **P0 — blocker**: a headline feature is completely dead. Ship-stopper.
- **P1 — major**: a whole feature area is unusable or absent.
- **P2 — polish**: correctness/quality issues, not blockers.

---

## P0 — Blockers (core interactions dead)

### P0.1 — SFX: clicking presets / waveforms / sliders does nothing  ✅ ROOT CAUSE FOUND
**Symptom:** clicking any preset or waveform (and moving any SFX slider, and "Randomise")
has no effect — no sound, no visual change.

**Root cause:** immer's MapSet plugin is never enabled in the running app.
- `synthStore` is created with the `immer` middleware and stores `lockedParams: new Set()`
  (`src/stores/synthStore.ts:110`).
- `setParams` (`synthStore.ts:121`) and `loadPreset` (`synthStore.ts:164`) read that Set
  **through the immer draft** (`state.lockedParams.has(key)`), which forces immer to proxy the Set.
- `enableMapSet()` is only called in `tests/setup.ts:7` — **never** in `src/main.tsx`.
- At runtime immer throws `[Immer] The plugin for 'MapSet' has not been loaded`. The throw happens
  inside the Zustand `set()` call inside the React `onClick`; React swallows it, no state update,
  no re-render, no audio. The click is a silent no-op.

This single defect kills **all** SFX parameter interaction (presets, waveforms, every slider,
randomise) because they all funnel through `setParams`/`loadPreset`.

**Fix:** call `enableMapSet()` once at app startup in `src/main.tsx` (mirror `tests/setup.ts`).
Belt-and-suspenders: also call it at the top of `synthStore.ts` before `create(...)`.

**Reference behaviour (crispfxr-app):** generation and playback are decoupled — clicking a preset
regenerates the buffer but does **not** auto-play; the user presses Play/Space. crispaudio already
mirrors this (`handlePreset` → `loadPreset` + `generate`; explicit Play button). So no UX change is
needed beyond unblocking the throw.

**Acceptance:** click a preset → waveform canvas redraws + Play enabled; click waveform → buffer
changes; sliders update the waveform; Play produces sound; WAV export works.

### P0.2 — Voice: processing is a stub; every effect is a no-op  ✅ CONFIRMED
**Symptom:** loading audio, selecting a voice preset, and moving effect sliders produce no audible
change; "Processed" output always equals the source; export writes the unmodified input.

**Root cause:** `handleProcess` in `src/components/voice/VoicePanel.tsx:483-492` is a literal
pass-through stub:
```ts
// Stub process — in a real build this would call VoiceEngine
setTimeout(() => { setProcessedBuffer(sourceBuffer); ... }, 400);
```
The real DSP pipeline `src/audio/engine/VoiceEngine.ts` is complete and correct
(`class VoiceEngine { async processAudio(source, settings): Promise<AudioBuffer> }`,
granular pitch shift + formant + time-stretch + a 10-node OfflineAudioContext effect chain) but is
**never imported or instantiated anywhere**.

**Fix:** replace the stub with a real call:
```ts
const engine = new VoiceEngine();               // or module-singleton
const out = await engine.processAudio(sourceBuffer, currentSettings);
setProcessedBuffer(out);
```
`currentSettings` = the active slot's settings (or morphed) from `voiceStore`. Make `handleProcess`
async and guard against overlapping runs. Consider debounced auto-process on settings change to
match voicelab's `throttledProcess` (150 ms), or keep the explicit "Process" button — pick one and
make it consistent.

**Acceptance:** load a clip, pick "Robot"/"Chipmunk" → processed waveform differs and playback sounds
transformed; export writes the processed audio.

---

## P1 — Major gaps

### P1.1 — No Settings screen  ✅ CONFIRMED ABSENT
- There is **no** settings/preferences UI anywhere. The Sidebar **already renders a Settings gear
  button** (`src/components/layout/Sidebar.tsx:108-131`) but it has **no `onClick`** — dead element.
- A reusable `Modal` already exists (`src/components/common/Modal.tsx`: portal, Esc, focus-trap,
  backdrop click, `X` button) — build Settings as Modal content.
**Plan:**
  - Add modal state to `uiStore` (`activeModal: 'settings'|'about'|'licenses'|null`, `openModal`,
    `closeModal`).
  - Wire the gear button `onClick={() => openModal('settings')}`.
  - New `settingsStore` with zustand `persist` (localStorage to start; optionally back with
    `@tauri-apps/plugin-store` later to match CrispSorter).
  - Settings to expose: **theme**, **language (EN/DE)**, **default export sample rate / bit depth**.
  - Language dropdown calls `i18n.changeLanguage(lng)` and persists it (see P1.4).

### P1.2 — No About dialog  ✅ CONFIRMED ABSENT
**Plan:** `AboutModal` (Modal content) showing app name, version, identifier
(`com.crispstrobe.crispaudio`), short description, and repo/homepage links.
  - Version via `getVersion()` from `@tauri-apps/api/app` (source of truth:
    `src-tauri/tauri.conf.json:4` `"version": "0.1.0"`).
  - External links opened via `@tauri-apps/plugin-opener` (`openUrl`) — add the plugin (npm
    `@tauri-apps/plugin-opener` + `tauri-plugin-opener` crate + register in `lib.rs` + capability),
    mirroring CrispSorter. Fallback: `<a target="_blank">` if we choose not to add the plugin.

### P1.3 — No third-party licenses list  ✅ CONFIRMED ABSENT
**Plan:** `LicensesModal` rendering a scrollable list.
  - **JS deps**: add a script `licenses:gen` using `license-checker`/`license-checker-rspack`
    → `src/generated/licenses.json`, imported into the component.
  - **Rust deps** (optional): `cargo-about generate` with `about.toml` for `src-tauri` crates.
  - Each row: name, version, SPDX license, repo link (opened via opener).

### P1.4 — i18n built but never initialized or used  ✅ CONFIRMED
- `src/i18n/index.ts` configures i18next (EN+DE, detector, fallback `en`) and full EN/DE
  translation files exist — but `src/i18n/index.ts` is **never imported** (notably not in
  `main.tsx`) and **no component calls `t()`** (all strings hardcoded English). DE is unreachable.
**Plan (incremental):**
  - Import `./i18n` in `src/main.tsx` so i18next initializes.
  - Add the language switcher in Settings (P1.1).
  - Migrate user-facing strings to `t()` progressively (panels first). Full migration is large;
    do high-traffic surfaces (panel titles, buttons, Settings/About) now, backfill the rest.

### P1.5 — Timeline: cannot import audio (unusable)  ✅ CONFIRMED
- `projectStore.addSource` / `addSegment` are **never called by any component** — there is no media
  pool, no file import, no drag-drop that creates a segment. Tracks exist but are permanently empty,
  so `project.duration` stays 0 and playback has nothing to schedule. The TimelineEngine itself is
  real and fully wired for playback.
**Plan:** add a media-import affordance (toolbar "Import audio" button + drag-drop onto a track) that
  decodes the file to an AudioBuffer, calls `addSource`, and creates a segment via `addSegment` at the
  playhead. Reuse `FileDropZone` decode logic.

### P1.6 — Timeline: no export  ✅ CONFIRMED
- `TimelineEngine.renderToBuffer` (`TimelineEngine.ts:131`) is never called; no "Export Mix" button
  (the `timeline.export` i18n key exists but is unused).
**Plan:** add an "Export Mix" button to the transport/toolbar → `renderToBuffer()` → WAV encode →
  download (reuse the shared WAV writer; ideally the Rust `export_wav`, see P1.7).

### P1.7 — Entire Tauri backend is unused  ✅ CONFIRMED
- No `invoke`/`@tauri-apps/api` usage anywhere in `src`. The 5 registered commands
  (`open_audio_file`, `save_audio_file`, `export_wav`, `save_project`, `load_project`) are all dead.
- `struct ProjectData` is never constructed (the dead-code warning). Project save/load is not wired
  on either side; there is **no persistence at all** (closing the app loses everything).
**Plan (phased):**
  - Short term: at least one real `invoke` path — use Rust `export_wav` (proper multi-bit-depth
    encoder) for SFX/Voice/Timeline export instead of the three hand-rolled JS WAV writers, OR keep
    JS export and explicitly decide the Rust export is for "Save As…" via native dialog.
  - Decide project persistence: wire `save_project`/`load_project` to a real Save/Open flow, fix
    `ProjectData` (construct it or remove it), and add autosave/restore. If out of scope for now,
    document it as a known limitation rather than leaving dead code.

---

## P2 — Polish / correctness

- **P2.1 SFX auto-generate on mount:** `buffer` starts `null` and nothing calls `generate()` on
  load, so Play/Export are disabled until the first interaction. Call `generate()` once on mount
  (after `enableMapSet`) so the default sound is ready.
- **P2.2 StatusBar clock is fake:** `StatusBar.tsx:64` hardcodes `formatTime(0)`; it also only reads
  `useSynthStore`, so it's blank in Voice/Timeline modes. Wire it to the active panel's playhead.
- **P2.3 Timeline undo/redo misuses hooks:** `TimelinePanel.tsx:208-209` call `useTimelineHistory()`
  (a hook) inside a `useCallback` body, operating on a stale snapshot. Refactor to call
  `useProjectStore.temporal.getState().undo()/.redo()` directly in the handler.
- **P2.4 SpectrumCanvas is a fake static RMS approximation** (`SFXPanel.tsx:249`), not a real FFT.
  Cosmetic; optionally replace with an AnalyserNode FFT.
- **P2.5 Dead/duplicated code:** `samplesToAudioBuffer`/`playSamples` exported from `SynthEngine.ts`
  are unused (SFXPanel re-implements playback inline); `useAudioEngine` hook is unused. Consolidate.
- **P2.6 A/B `copyToOther`/`swapSlots`** do a full overwrite that ignores locked params (design
  quirk; confirm intended).
- **P2.7 Build-tree edits already made** (to get it compiling) are uncommitted: typed-array generic
  annotations + unused-var removals across 8 files, plus `Cargo.toml` feature-list no-op change.
  Commit these on a branch with the rest.

---

## Suggested execution order

1. **P0.1** SFX immer fix (one line, unblocks the whole synth) + **P2.1** auto-generate on mount.
2. **P0.2** Voice: wire `VoiceEngine.processAudio` (kills the biggest "doesn't work" complaint).
3. **P1.4** init i18n in `main.tsx` (prereq for Settings language switch).
4. **P1.1 / P1.2 / P1.3** Settings + About + Licenses modals; wire the Sidebar gear button.
5. **P1.5 / P1.6** Timeline import + export (makes the third feature usable).
6. **P1.7** one real Tauri `invoke` path (export_wav) + decide project persistence.
7. **P2** polish pass; commit on a branch; rebuild + retest + manual smoke test.

## Verification per step
- `npm run typecheck && npm run lint && npm run test` after each change.
- Manual smoke test via `npm run tauri dev` for audio (unit tests can't hear sound).
- Final `npm run tauri build` to confirm the bundle still builds.
