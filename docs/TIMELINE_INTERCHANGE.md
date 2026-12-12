# Timeline interchange for picture and sound

Accepted scope on 11 December 2026 · [Product plan](../PLAN.md) ·
[Workstation phase 5](AUDIO_WORKSTATION_ROADMAP.md) · [Delivery](DELIVERY.md)

## What an editor should be able to do

Open a cut from Premiere or Resolve, choose a sequence, locate its sources and
review losses before committing a single undoable edit. Clean dialogue, sync
cameras and microphones, cut by transcript, repair audio, duck music and return
the edit to picture finishing. Keep camera originals, handles and project history
available. The native CrispAudio project remains the full-fidelity master.

| Workflow | Expected output |
| --- | --- |
| Premiere to CrispAudio | Editable picture, camera sound and separate microphones with their own in/out points. |
| CrispAudio to Resolve | A synced rough cut ready for colour work, including J/L cuts and media references. |
| Resolve to CrispAudio and back | Unchanged picture timing plus edited dialogue, music, effects and optional stems. |
| CrispAudio to Final Cut Pro | Storyline, connected clips, roles and supported transitions. |
| Premiere through CrispAudio to Final Cut | Conversion through a shared model with a per-feature loss report. |
| CrispAudio to Pro Tools or Avid | AAF with individually editable tracks and optional handles. |

Offer three delivery choices. **Editable timeline** references original sources
and carries the supported edit decisions. **Audio post-production** keeps picture
cuts and delivers processed audio, channel splits, stems and handles. **Rendered
compatibility** bakes only selected unsupported features into new derivatives.
Show what stays editable, what is baked, what is omitted and what needs relinking.
Retain originals and prevent double processing when reopening or returning an edit.

## Baseline and first regressions

At [522d341](https://github.com/CrispStrobe/crispaudio/tree/522d3411355002114b7a0ff4e25276324e75fc90),
[cutInterchange](../src/lib/cutInterchange.ts) writes reviewed OTIO Clip.1
JSON with gaps, source offsets, extra lanes for overlaps, mute/visibility, escaped
file references and missing-media warnings. Unlinked audio remains offline. Start
time is zero. Gain, routing, automation, FX, fades, titles, captions, markers,
transitions, multicam/comp state and transcripts are omitted. Retimed derivatives
are ordinary files. Import is absent at this baseline.

An exploratory conversion through @chatoctopus/timeline 0.3.1 retained selected
frame-aligned cuts at 25, 30000/1001 and 24000/1001 fps and generated parseable
xmeml and FCPXML. At 25 fps it rounded a 3.010 s placement and 2.010 s source
offset to 3 s and 2 s, losing 480 samples at 48 kHz. Encoding audio at 48 kHz
helped its reader, but its writer still rounded on re-export. CrispAudio picture
tracks run top first while the [OTIO stack](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/main/docs/tutorials/otio-timeline-structure.md)
paints bottom first. Cover both regressions. These were synthetic checks.
Premiere, Resolve, Final Cut and DAW acceptance remains open.

## Implementation checkpoint · 11 December 2026

The [Delivery workflow](DELIVERY.md#otio-cut-exchange) implements the first
IX-01/02 profile in TypeScript with no new runtime dependency. It supports
flat Clip.1/Clip.2 cuts, explicit relinking, sound-only extraction, additive
Undo/Redo, project clock origin, sample-rate audio, ordered picture, A/V link
metadata, markers, regions and trailing gaps. Source, parser, mapping and UI
tests are in `tests/unit/`. The [optional official-library tests](../scripts/verify-otio.py)
passed against OpenTimelineIO 0.18.1. A browser check in English and German
imported an independently generated timeline, assigned a local WAV and exported
Clip.2. The official reader confirmed 3.010 s placement, 2.010 s file trim,
a one-hour origin and the marker. Desktop media selection has automated mock
coverage. Native editors and actual desktop video remain unqualified.

**IX-03 first profile** — [Delivery](DELIVERY.md#final-cut-pro-7-xml)
reads xmeml v4/v5 and writes v5. [Project mapping](../src/lib/interchange/projectCuts.ts)
supplies OTIO and both XML dialects. [Sequence selection](../src/lib/interchange/readXmeml.ts)
resolves file definitions across bins, matches linked stereo and preserves
independent picture and sound boundaries. [Export](../src/lib/interchange/writeXmeml.ts)
quantizes absolute boundaries once, shows signed drift and refuses edits that
would erase a clip or gap. The optional JSON report captures the review,
including bounded warnings. No new runtime dependency or bundled sample media.

File offsets stay zero-based in the project. A per-clip record retains file
timecode, rate, drop-frame flag, reel and declared file properties. A clip
that changes source ID cannot silently transfer the clock to the new media.
OTIO uses available_range and source_range for nonzero source origins. Its
CrispAudio metadata carries extra clock and reel information. XML uses file
timecode and relative in/out. The two timeline rate controls display short
NTSC labels but set 24000/1001, 30000/1001 or 60000/1001. The DF flag affects
frame numbering only. It clears when the user changes to an incompatible rate.

**IX-03b/c and IX-04a** — [Dissolve mapping](../src/lib/interchange/dissolves.ts)
uses actual overlaps in the native project. The xmeml path recombines
supported picture dissolves and linear sound crossfades. The CMX profile
recombines supported picture dissolves. The
[Premiere clock](../src/lib/interchange/premiereTime.ts) compares the two
source tick endpoints with integer arithmetic. Record timing stays on
the frame grid. [Modern Final Cut XML](DELIVERY.md#modern-final-cut-pro-xml)
has its own [reader](../src/lib/interchange/readFcpxml.ts) and
[writer](../src/lib/interchange/writeFcpxml.ts). No new runtime dependency.

**IX-04b, IX-05a and IX-06a** — Delivery now reviews same-rate FCPXML
containers and [CMX picture lists](DELIVERY.md#cmx-3600-picture-edls).
The [bundle writer](DELIVERY.md#package-a-reviewed-export) and
[linked PCM AAF converter](DELIVERY.md#linked-pcm-aaf) are separate,
user-invoked tools. Neither adds a Python runtime to the PWA or desktop app.
Their [checks](#edl-aaf-and-container-checks) are distinct from commercial
application acceptance.

**IX-05b and IX-06b/c/d** — Desktop Delivery imports and exports
[linked PCM AAF](DELIVERY.md#desktop-import-and-export) directly. Choose
original links, [native trimmed packages](DELIVERY.md#trimmed-aaf-packages)
or [embedded PCM](DELIVERY.md#embedded-pcm-and-split-mono).
Both trimmed modes support explicit stereo channel selection and split mono.
The optional converter remains an independent check on the sample windows.
[ALE](DELIVERY.md#avid-ale-media-logs) stays a separate editable media log.

**IX-07a/b/c** — [Premiere inspection](DELIVERY.md#inspect-a-premiere-project)
can hand a selected sequence to [cut review](DELIVERY.md#review-premiere-cuts).
Review shows supported source and timeline intervals before any media
assignment. Optionally expand matching child timelines or supply renders.
Only Apply adds tracks.

## Verification matrix

Local Linux checks through 12 December 2026. Each row covers only the stated path.

| Path | Evidence | Remaining limits |
| --- | --- | --- |
| IX-09g.7–8 picture reverse | [Native limits](../scripts/verify-otio-picture-limits.py) compare 132,030 numbered frames across 91 forward, freeze and reverse renders. [Chromium/CLI sync](../scripts/verify-otio-picture-speed.py) checks 1,704 frames, 136 microphone pulse positions and 48 OTIO returns at eight rates, with explicit source-range choices, asymmetric trims and splits. | Reverse from 0.25× through 4× with a 256 MiB input-frame buffer estimate. Desktop IPC is simulated; source-editor interpretation, native file grants and physical playback need separate acceptance. |
| IX-09e.2 editable gain | [Two additional XML returns](evidence/editable-gain.json) checked 134,400 stereo frames. Peak absolute error 4.47 × 10⁻⁸. Independent equations check every gain segment including endpoints. | Local XML and Chromium playback. External interpolation, volume and relinking remain open. |
| IX-09d.5 selective folders | [Four paired returns](../scripts/verify-selective-portable.py) checked 265,440 stereo frames, including tails and XML end silence. | Simulated desktop IPC, real Rust queue. Check commercial playback, relocation and return separately. |
| IX-09d selective OTIOZ | [Clip.1 and Clip.2](../scripts/verify-selective-otioz.py) compared 132,000 stereo frames across the two returns, including tails. | Export record only. Validate mute and level metadata in each destination. |
| IX-08f.22 linked input | [ZIP64 + RF64](../scripts/verify-linked-otioz.py) reopened 4,294,970,093 bytes, including project and recovery relink with one selection per operation. | Synthetic sparse file. Test physical devices and larger sessions. |
| IX-09a/b/e.2 audio render | [Chromium offline mixes](../scripts/verify-level-renders.py) cover 30 returns at 44.1, 48 and 96 kHz across loose and packed OTIO, AAF, ordinary XML and editable XML. Compared 3,762,000 stereo frames with independent equations. Peak error 3.50 × 10⁻⁷ of full scale. | Each reference contains only its format’s supported settings. Commercial playback and renders are open. |
| IX-09a fade curves | [Independent sample comparison](../scripts/verify-fade-curves.py) of 45 Web Audio renders over 453,948 stereo frames. Worst absolute error below 2.3 × 10⁻⁶ after correcting a first-sample error of 0.5 in a 44.1 kHz return. | Chromium, full edits and direct starts. Native and commercial audio engines remain separate tests. |
| IX-08e OTIOZ | [12 direct imports](../scripts/verify-otioz.py), 24 app archives checked by OpenTimelineIO 0.18.1 and Python. Both schemas, three rates, fractional source origins and rendered and editable speed. Six packed mixes over 752,400 stereo frames matched loose OTIO exactly. Peak absolute error below 1.4 × 10⁻⁷ against independent equations. | Audio-only ZIP32 profile. Actual editor playback and physical transfers remain open. |
| IX-08f OTIOZ | [Browser and native replay](../scripts/verify-otioz.py) compare a 67,077,853-byte ZIP32 archive, 73 writes and 8,384,509 stereo frames. [Rust tests](../aaf/src/package/otioz/tests.rs) cover cancellation, destination races, transfer order and CRCs. | Replay exercises the filesystem queue. Physical picker grants, live IPC and memory for long sessions remain open. |
| OTIO levels | [OpenTimelineIO 0.18.1](../scripts/verify-otio.py) retained versioned metadata on four returns. Four one-sample source slips and four timeline moves triggered the expected omissions. | The OTIO library does not render these private settings. |
| xmeml levels | [Adapter 1.0.0](../scripts/test-xmeml-levels.py) read 24 exported placements across 36 channel records. Six independent v4 imports and 12 mono rewrites passed. | Stereo rewrite loses reciprocal links. Independent fades are not transferred. |
| FCPXML levels | [28 synthetic outputs](../scripts/test-fcpxml-levels.py) checked under each of the three DTDs. 84 validations, 168 audio placements, split A/V, connected audio, mute and one-sample fades. | DTD checks cover syntax. Test actual volume, mute and curve behavior in Final Cut. |
| OTIO Clip.1 and Clip.2 ↔ CrispAudio | [Official-library check](../scripts/verify-otio.py) with OpenTimelineIO 0.18.1. Independent camera origin, gaps, markers, picture order, sample trims and both schemas. | Third-party retention of CrispAudio metadata is unverified. |
| Independent xmeml v4 → CrispAudio | [Adapter check](../scripts/verify-xmeml.py) with otio-fcp-adapter 1.0.0. Second sequence, shared files, separate clocks and region. | Flat cuts only. |
| Four upstream XML subsets → CrispAudio | 112 physical clip items became 76 logical cuts, including 37 linked A/V pairs. Start, duration and relative source offset agreed with the adapter within 10 ns. | In-memory subsets of three Premiere examples and one Hiero example. Excluded edits were removed before the comparison. Whole files and actual applications are unqualified. |
| CrispAudio xmeml v5 → adapter → v4 → CrispAudio | Tested cuts, reel, picture order and markers survived. Independent stereo read produced a single stereo clip. XML fields and direct CrispAudio reimport retain links. | Adapter 1.0.0 drops link elements on re-export. Check track switches, labels and trailing gaps in the receiving editor. |
| Timecode and drift | Every minute of a day at 29.97 and 59.94 DF. Independent checks at the first and tenth minutes, one and two hours. A 1,800-cut XML run ends at the expected two-hour frame. | xmeml rounds record positions. Source ticks are checked separately. |
| Delivery in Chromium 143.0.7499.0, EN and DE | [PWA exercise](../scripts/verify-exchange-browser.py) selects a second sequence after an unsupported one, assigns generated 48 kHz stereo WAV, applies the edit and downloads the report, XML and Clip.2. Checked 3 s placement, 2 s file trim, 1 h sequence and 2 h file clocks. | Structural checks on the downloads. Desktop video selection uses mocks. No physical playback or vendor render test. |
| xmeml dissolves | [Preview and round-trip tests](../tests/unit/lib/xmemlDissolves.test.ts) compare weights at 21 frames and 40,320 sample positions. Adapter 1.0.0 agreed on the handles of 11-frame start, center and end dissolves. A Premiere V4 subset retained its 25-frame center dissolve. | The V4 subset retains the shared file from V1 and excludes sound, links and an inconsistent sequence length. Opacity and envelope checks do not qualify an editor render. |
| Premiere source ticks | Compared 261 pairs from the pinned Premiere samples against rational frame times. 259 matched. The two exceptions differed by 12 and 13 frames. [Tests](../tests/unit/lib/premiereTime.test.ts) include one-sample slips after six days, NTSC and stereo. | Only equal endpoint shifts up to half a frame refine audio trims. The independent adapter ignored a one-sample slip. Keep the rounded fallback and the warning. |
| FCPXML documents | [Independent checks](../scripts/verify-fcpxml.py) validate synthetic inputs against the 1.9, 1.10 and 1.11 DTDs and two 1.10 exports against that DTD. Python fractions confirm one-sample offsets over 1,800 picture cuts and 1,800 connected clips in a 7,207.2 s NTSC sequence. The OTIO FCP X adapter 1.1.0 agreed on three whole-frame ranges. | The adapter reads old asset URLs and truncates timing to frames. Its check uses 25 fps and a zero sequence origin. DTD validation alone cannot guarantee import. |
| Modern Delivery in Chromium, EN and DE | Reopened a downloaded .fcpxml file, selected a bundle with a misleading nested manifest, relinked the original WAV and verified a one-sample difference on export. [Project test](../tests/unit/lib/interchangeProject.test.ts) covers a same-camera split edit across save and reopen. | Desktop file access in that test is mocked. Portable embedded audio lacks a linked path and is kept separate. |
| Synthetic slate and stereo | The [return exercise](#editor-return-exercise) passed its reference and rejected a delayed picture frame, a delayed audio sample, reversed stereo and an enabled mute guard. | Generated cuts only. Vendor renders and dissolve returns remain pending. |
| Premiere, DaVinci Resolve and Final Cut Pro | Pending for each editor, build and platform. | Do not claim application support based on these tests. |

Run `npm ci`, `npm test`, `npm run lint` and `npm run build`. Optional Python
test tools are separate from the application. Use OpenTimelineIO 0.18.1,
otio-fcp-adapter 1.0.0 and Playwright 1.62.0 with Chromium installed. Run
`python scripts/verify-otio.py`, `python scripts/verify-xmeml.py` and
`python scripts/verify-exchange-browser.py`. For the upstream subset test set
`OTIO_FCP_TEST_DATA` to `tests/sample_data` in the
[pinned adapter checkout](https://github.com/OpenTimelineIO/otio-fcp-adapter/tree/aa7baedc157cf1edf5b08f3795f26075440a1224).
The check skips that one test if the directory is absent. The adapter and
its media are never fetched by the app.

Reference material for the original TypeScript implementation includes Apple's
[rate table](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/FrameRate/FrameRate.html)
and [element catalog](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Elements/Elements.html).
The writer emits Premiere-style `MZ.TrackName`, `currentExplodedTrackIndex`
and `totalExplodedTrackCount` attributes beyond the
[strict Apple DTD](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/DTD/DTD.html).
These preserve track names and prevent duplicate stereo playback in the tested
adapter. They need explicit review in other readers.

For modern XML also install the test-only
[OTIO FCP X adapter 1.1.0](https://github.com/OpenTimelineIO/otio-fcpx-xml-adapter/tree/c61839e105fb035589d3ec704b1266a22089b425)
and lxml. Point `FCPXML_DTD_DIR` at local copies of `FCPXMLv1_9.dtd`,
`FCPXMLv1_10.dtd` and `FCPXMLv1_11.dtd`, then run
`python3 scripts/verify-fcpxml.py`. Without the directory the DTD test
is skipped. The tested [DTD copies](https://github.com/CommandPost/CommandPost/tree/develop/src/extensions/cp/apple/fcpxml/dtd)
have Git blob IDs `8e93493a73fff87ef4b6dc94118f26341958eef8`,
`ea383451f73948d8c37a2c3bfa2f4e9da15039fa` and
`7619e5426f1525ec49fb1b135b491207422125ed`, respectively. They are
not distributed with CrispAudio. References include Apple's
[timing model](https://developer.apple.com/documentation/professional-video-applications/timing-attributes),
[DTD](https://developer.apple.com/documentation/professional-video-applications/document-type-definition),
[reel metadata](https://developer.apple.com/documentation/professional-video-applications/metadata-keys-and-sources)
and the [Premiere time object](https://ppro-scripting.docsforadobe.dev/other/time/).

### EDL, AAF and container checks

On 11 December 2026 the [Linux interchange job](https://github.com/CrispStrobe/crispaudio/actions/runs/48757499314/job/149888625967)
at `4b63063` passed 22 Python tests and the English and German Delivery
exercise in Chromium 151.0.7922.34. This included the CMX dissolve and
reverse-direction example, sample-accurate linked AAF, trimmed PCM,
FCPXML compound timing and reopening both package modes. The optional
full-day check below adds a comparison at every minute for all ten
rate and frame-numbering combinations.

Use a Python 3.12 virtual environment and a checkout with `npm ci`. These
commands use generated fixtures, the production TypeScript modules and
separate adapter packages. Check the **Editorial interchange** and
**Frontend lint & test** jobs on the exact revision for pass/fail results.

```sh
python3 -m pip install opentimelineio==0.18.1 otio-cmx3600-adapter==1.0.0 pyaaf2==1.7.1 otio-aaf-adapter==2.0.0
python3 scripts/test-aaf-pcm.py
python3 scripts/test-aaf-exchange.py
python3 scripts/verify-edl-aaf.py
node scripts/verify-edl-day.mjs
python3 scripts/test-fcpxml-bundle.py
python3 scripts/test-fcpxml-angles.py
python3 scripts/verify-fcpxml.py ModernXml.test_compound_trims ModernXml.test_bundle_reopen
```

| Path | What the checks compare | Remaining acceptance |
| --- | --- | --- |
| CMX 3600 ↔ Delivery | [EDL tests](../tests/unit/lib/edl.test.ts) cover minute, tenth-minute and hour crossings, collisions, gaps, aliases, file clocks, invalid pairs and frame loss. [OTIO adapter comparison](../scripts/verify-edl-aaf.py) exercises separate writing, a 25 fps dissolve and independently formatted DF addresses. | Reopen in Premiere and Resolve. Check reel relinking, DF mode, first and last black, and the outgoing handle. |
| FCPXML containers | [Container tests](../tests/unit/lib/fcpxmlContainers.test.ts) and Python fraction checks cover primary wrappers, secondary spines, outer trims, repeated references, channel selection and rejection of cycles. [Bundle tests](../scripts/test-fcpxml-bundle.py) cover references, explicit copies, refusals and cleanup. | Compare against actual Final Cut and Resolve imports, including moved packages. DTD tests need the local files described above. |
| Selected angles and sync | [12 rational-clock cases](../scripts/test-fcpxml-angles.py) cover 1.9, 1.10 and 1.11, two sample rates, two recorder choices, 60 visible containers and 96 placements before and after both flat and hierarchy export. Local DTD checks cover 12 inputs and 24 exports. [Reader tests](../tests/unit/lib/fcpxmlAngles.test.ts) cover masks, marker identity, cycles and refusals. | Verify switches in Final Cut and the continuity of the original recording. |
| PCM and consolidation | [PCM checks](../scripts/test-aaf-pcm.py) inspect integer width, byte order, stereo interleaving, padding, clamped trims, changed sources and overwrite refusal. | Measure storage and cancellation with long originals on each filesystem. |
| Linked AAF ↔ OTIO | [Converter tests](../scripts/test-aaf-exchange.py) include DF and source clocks, one-sample edits, silence, clamped handles, dry runs and a separately constructed PCM descriptor. [Cross-reader checks](../scripts/verify-edl-aaf.py) compare the OTIO AAF translation and reopen returned OTIO in the TypeScript reader. Both AAF translations use pyaaf2 underneath. | See the independent binary comparison below. Verify editable slots in Pro Tools or Media Composer. No Edit Protocol conformance or DAW playback claim. |
| English and German review | [Component tests](../tests/unit/components/CutExchangeControls.test.tsx) use mocked desktop video selection. [Browser checks](../scripts/verify-exchange-browser.py) choose a DF rate, correct source timecode and inspect the report without opening a camera file. | Physical desktop relinking and accessibility review. |

### Desktop AAF, ALE and Premiere inspection

[Hosted checks on the linked AAF revision](https://github.com/CrispStrobe/crispaudio/actions/runs/48767625200)
cover `66a402e`. The table records local Linux evidence for the extended
implementation through 12 December 2026. The [workflow](../.github/workflows/ci.yml)
also runs the standalone AAF tests on Linux, macOS and Windows and adds
Premiere timing comparisons to the interchange job.

| Path | Verified | Remaining |
| --- | --- | --- |
| Desktop AAF | [Rust](../aaf/src/lib.rs) and the [Python tests](../scripts/test-native-aaf.py) read each other's mono WAV and stereo AIFF, including mixed track rates, file clocks, reels and one-sample gaps. Missing media, mismatched lengths, broken chains, unsupported SourceClip fade fields and overwrites fail. [Independent evidence](AAF_LIBRARY_EVALUATION.md) covers 12 Python exports, 12 Rust relinks, 20 Rust packages, four Craft-authored AAFs and one deliberately shifted edit. | Open linked AAFs on each desktop OS, test real picker permissions, then check audible output, channel order and slip limits in a DAW. |
| Native AAF handles | [Rust package](../aaf/src/package.rs), [filesystem tests](../aaf/src/package/tests.rs) and [job tests](../aaf/src/package/queue.rs) cover all five handle lengths, byte counts, odd padding, fractional clocks, changed sources, cancellation during copying and after readback, space and destination collisions. 16 crate tests passed on Linux. Standalone cross-checks compiled for Windows x64 and Apple silicon. [Python comparisons](../scripts/test-native-aaf.py) matched complete WAV bytes, AIFF channel order, mixed rates and rebased offsets. | Run real desktop dialogs on each OS, stress large media, disconnects and low space. Absolute links require relinking after relocation. No automatic path remapping. |
| Embedded AAF and split mono | [Native extractor](../aaf/src/package/extract.rs), [pyaaf2 cases](../scripts/test-embedded-aaf.py) and [Craft](AAF_LIBRARY_EVALUATION.md) verify both directions. The 54 embedded Craft cases add all five handle choices, split and single-channel selection, 24-bit signed ramps, raw windows and exact cut ranges. The independent Python suite detects a changed right-channel sample. | [Streaming profile](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions) allows 8 GiB of PCM with automatic RF64 extraction. [Single-take measurements](evidence/embedded-rf64.json) cover an odd-length stream above 4 GiB. Verify large-file acceptance, panning and file grants with a DAW. |
| Portable edits | [Independent checks](../scripts/test-portable.py) cover seven format selections and both OTIO schemas. Across 11 packages, readers checked 20 documents before and 20 after moving without originals. One-sample edits, fractional source clocks, same-name collisions, duplicate bytes, Unicode and literal percent signs are included. EN and DE browser tests use the Rust examples. | The synthetic MOV tests transport only. Validate decoding and editor behavior on actual Mac and Windows handoffs. |
| Delivery interaction | [Chromium 141](../scripts/browser_aaf.py) drove the built English and German UI with simulated Tauri dialogs and IPC. It relinked a moved 48 kHz recording, applied cuts, selected the original and wrote via the real Rust example. pyaaf2 reopened the linked result after removal of the WAV. At 375 px it checked both trimmed WAVs, exported split embedded audio, deleted the source, extracted four WAVs, compared every sample, selected the WAVs in reverse order and applied the edit. [Component tests](../tests/unit/components/CutExchangeControls.test.tsx) also exercise Undo and stale reads. | Webview, Tauri command dispatch and physical file grants need separate checks. |
| ALE | [OTIO ALE 1.1.0](../scripts/verify-ale.py) read Delivery output and supplied the reverse case. [Browser tests](../scripts/browser_ale.py) at 375 px remapped three columns, changed a take and verified Unicode, duplicate reel labels and 29.97 DF intervals in both languages. | Actual bin import and export in Media Composer. |
| Premiere | [Inspector](../src/lib/interchange/inspectPremiere.ts) read 80 public projects with 201 media records. For 66 paired ExtendScript dumps, [external comparisons](../scripts/verify-premiere.mjs) matched 117 sequences and 143 path labels. [Browser checks](../scripts/browser_premiere.py) exercised direct-media filtering, malformed replacement and complete JSON reports in both languages at 375 px. | Stored paths do not establish file availability. |
| Premiere cuts | [Native reader](../src/lib/interchange/readPremiere.ts) matched 102 of the 117 paired sequences. The test also confirmed 15 expected rejections. The [comparison](../scripts/verify-premiere.mjs) covered 239 placements and 189 markers. [Independent synthetic cases](../scripts/verify-premiere-cuts.py) compare 25 and 30000/1001 fps, linked A/V, sequence origins, a region and a one-sample sound slip with hand-written FCP 7 XML and the official OTIO library. Moving the trim by another sample failed comparison as expected. Both languages completed selection, relinking, Apply and OTIO re-export in Chromium. | Only 51 of the public placements are file trims. This default path treats 111 nested trims and 77 still placements as render references. Test current camera projects and their own Premiere XML and OTIO returns. The public dumps and synthetic comparisons do not prove playback or rendering. |
| Premiere expansion | [Opt-in placement](../src/lib/interchange/expandPremiere.ts) matched 40 of 56 nested parent sequences in the same paired dumps. The 86 placements include 84 from child tracks and 46 held stills. The remaining 16 parents produced expected refusals. [Synthetic tests](../tests/unit/lib/readPremiere.test.ts) cover two levels, repeated instances, split A/V, rate mismatches and the depth limit. XML and OTIO checks compare both flat and expanded trims at both rates. Chromium exercised a child trim starting 12,001 samples into the recording, Apply and OTIO export in both languages. | Only root markers transfer. Compare actual multicam and mixed-rate projects using separate renders. |

Reproduce after the packages above and `npm ci`. Use Rust stable. The
standalone AAF crate declares 1.88, consistent with the locked time crate.
The optional Craft comparison needs Rust 1.95 or later.

```sh
python3 -m pip install otio-ale-adapter==1.1.0 playwright==1.62.0
python3 scripts/verify-ale.py
python3 scripts/verify-premiere-cuts.py
cargo test --locked --manifest-path aaf/Cargo.toml
cargo build --locked --manifest-path aaf/Cargo.toml --example exchange --example portable
python3 scripts/test-portable.py aaf/target/debug/examples/portable
python3 scripts/test-native-aaf.py aaf/target/debug/examples/exchange
python3 scripts/test-embedded-aaf.py aaf/target/debug/examples/exchange
python3 scripts/verify-craft-aaf.py --native aaf/target/debug/examples/exchange
npx vite build
python3 -m playwright install chromium --only-shell
AAF_EXCHANGE_NATIVE=aaf/target/debug/examples/exchange python3 scripts/verify-exchange-browser.py
```

For the optional Premiere corpus, use the [pinned public sample directory](https://github.com/Pouf/py-premiere/tree/1f8929e5319f987aec9f5fa9600a7f0604408c32/samples/models/minimal)
with `node scripts/verify-premiere.mjs /path/to/minimal`. The projects and
dumps stay outside the repository. Use the actual media project files,
with Git LFS pointers resolved. For small machines run Node with
`--expose-gc` or split the projects and paired JSON files into smaller
directories. The test checks sequence IDs, track order, names, mute where
exposed, source and timeline intervals within 1 ns, marker ranges, clocks
and stored paths. It never opens the referenced media. The refusal list
covers 11 transitions, two retimes, one disabled clip and one negative trim.
Any unexpected acceptance or rejection fails the comparison.

### Editor return exercise

With npm dependencies, Python 3.10+, FFmpeg and ffprobe installed, choose
a **new directory** and run the [generator](../scripts/check-editor-return.py).

```sh
python3 scripts/check-editor-return.py --generate /tmp/ix03a
python3 scripts/check-editor-return.py --check Render.mov --xml Return.xml
```

The first command generates timecoded ProRes slates, stereo PCM clicks,
xmeml, warnings and a direct FFmpeg reference. It checks its own outputs.
Import `Exchange.xml` in Premiere or Resolve. Preserve the four seconds
including black and silence. Return a 25 fps movie with one 48 kHz stereo
PCM track and a single xmeml sequence. The second command checks the
returned movie and XML. Omit `--xml Return.xml` to check only a render.
Keep the build, platform, settings and reports with each result.

The edit has a 1 h record clock, a 2 h camera origin, reel R01, a five-frame
audio lead, two link groups, a marker at frame 50 and a muted second stereo
track. Verify all 100 frames including gaps, 192,000 stereo sample frames
and 17 click onsets per channel. No commercial application is used by the
generator. Repeat the editor exercise with separate transition and tick
cases before closing IX-03.

## Architecture

Map the [current session model](../src/types/audio.ts) to a common representation
of sequences, media, independent source and timeline intervals, tracks, linked
clips, gaps, transitions, markers, channel layout and diagnostics. Keep master
timecode, source timecode, frame rate and drop-frame display separate. Use half-open
ranges, exact frame-rate ratios and integer samples. Evaluate craft-time's
254,016,000,000 ticks/s against rational arithmetic. Use decimal strings or
lossless integer transport across Rust and JavaScript for unsafe integer ranges.
Convert absolute boundaries once. Avoid accumulated rounded durations.

Start with the TypeScript delivery path. Put shared native readers/writers under
`media/src/interchange/` if qualified, with modules for model, time, timecode,
diagnostics, relinking and each format. Reuse this layer from Tauri and the CLI.
Keep review, compatibility reports and session mapping in `src/lib/interchange/`
and the existing Delivery surface. Evaluate WASM for the browser. Keep a small
JSON path usable offline without Python, FFmpeg or a commercial editor. Use the
official reader and independent adapters in tests. Avoid divergent time semantics.

Treat external documents as untrusted data. Bound bytes, nesting, tracks, items,
diagnostics and decompression. Disable external entity resolution and network
fetches. Resolve media through approved selections and the existing media store.
Never execute project scripts, instantiate referenced plug-ins or follow archive
paths outside the destination. Keep original files immutable. Reject ambiguous
matches, unsupported structures that change timing and stale review snapshots.
Provide offline placeholders or block Apply with a precise explanation.

## Tasks and definitions of done

Each item is proposed until evidence is recorded. IX-00, IX-01 and IX-02 come
first. Follow with IX-03/04, IX-06 and IX-07. IX-05 can proceed once timing is
stable. Run IX-12 for each format as it becomes available.

### IX-00 — Dependency and fixture qualification

- Compare isolated craft-timeline and craft-time against the existing TypeScript
  implementation. Test Rust 1.95 upstream against our declared Tauri minimum
  1.77.2 and current CI toolchains. Measure build size and web feasibility.
- Pin the selected revisions and review the effective production features,
  transitive licences, attribution files, assets and source delivery per target.
- **Done when** repeatable offline tests use original speech-free synthetic WAV,
  slate, timecode, flash and click fixtures plus independently generated documents.
  Record tested versions, size, constraints and evidence in the format matrix.

### IX-01 — Shared model and accurate timing

- Preserve source IDs, links, mono/stereo and multichannel layout, gaps, A/V
  offsets, mute/visibility, start timecode and separate source and project rates.
  Reverse only the picture ordering at the boundary. Keep implicit first-layer
  clips on their correct layer. Report each approximation and missing reference.
- **Done when** the two baseline regressions pass, camera origins and mixed rates
  survive, and a two-hour test has no cumulative drift. Cover 44.1/48/96 kHz,
  24/25/30/50/60 fps, 24000/1001, 30000/1001, 60000/1001 and drop-frame boundaries.

### IX-02 — Bidirectional OpenTimelineIO

- Read Clip.1 and Clip.2 including active references. Qualify both output schemas.
  Handle external and missing media, audio/video tracks, gaps, enabled states,
  point and range markers, sequence timecode and supported transitions.
- Preview the sequence, choose media or relink explicitly, show omissions, then
  apply to a new or existing session. Reject unsupported trims or nested timing
  until mapped. Carry safe CrispAudio-specific metadata in its own namespace.
- **Done when** import, cancellation, one-step Undo/Redo, project save/reopen and
  re-export preserve supported cuts. Validate with official OTIO and independently
  exported Premiere/Resolve files. Check for duplicate camera audio.

### IX-03 — Premiere and Resolve XML

- Read and write Final Cut Pro 7 XML (`xmeml` v4/v5). Resolve file ID reuse,
  multiple sequences, bins, reel IDs, NTSC flags, source timecodes, stereo pairs,
  linked clip items, disconnected J/L cuts, markers and simple dissolves.
- **Done when** Premiere and Resolve can open the new documents and the returned
  timeline matches a reference render and cut list. Preserve a conversion report.

**IX-03 work packages**

- **IX-03a · External return** has a [synthetic exercise](#editor-return-exercise).
  Record actual Premiere and Resolve returns against the reference. Preserve
  reports and capture any relink, channel or duration discrepancies.
- **IX-03b · Dissolves** covers adjacent two-clip sentinels with complete
  handles, matching lanes and exact record frames. Verify start, center,
  end and odd durations in real picture and audio renders. Constant-power,
  edge and custom transitions remain outside this profile.
- **IX-03c · Precision** covers consistent Premiere audio source ticks.
  Verify Premiere interpretation and return drift for 44.1, 48 and 96 kHz.
  Independently qualify nonzero legacy subframe offsets before admission.
  Add v4 output only if needed by a receiving workflow.

### IX-04 — Modern Final Cut Pro

- Support FCPXML documents and `.fcpxmld` bundles with root `Info.fcpxml`.
  Start with 1.9–1.11 and qualify other versions explicitly. Map rational seconds,
  resources, spines, gaps, roles, connected lanes and compound clips. Never label
  this format as Premiere's older XML dialect.
- **Done when** Final Cut and Resolve fixtures reopen with connected audio in
  sync, including nonzero parent source offsets. Flag unhandled auditions, sync
  and multicam containers without collapsing time.

**IX-04 work packages**

- **IX-04a · Documents and connected edits** reads 1.9–1.11, selects a
  bundle's single root manifest and writes standalone 1.10. Covered edits
  include gaps, one level of connected clips, roles, enabled states, markers
  and synchronized split A/V trims. Validate those edits in Final Cut and
  Resolve with nonzero origins and one-sample audio displacements.
- **IX-04b · Containers and delivery** flattens selected `clip` wrappers,
  nested spines and repeated `ref-clip` sequences with a maximum traversal
  depth of 16, 10,000 story items and a 200,000-visit expansion budget.
  The [bundle tool](../scripts/fcpxml_bundle.py) writes a linked package or
  copies explicitly supplied originals. Mixed-rate compounds and split
  trims on wrappers remain open.
- **IX-04c · Synchronized clips and multicam** flattens supported
  `sync-clip` and `mc-clip` placements into ordinary edits. Select at
  most one source per component via explicit `mc-source` children.
  A shared angle is traversed once. A marker at the same location in
  both selected views of one shared source is emitted once. The source
  report keeps effective trim ranges and parent links for repeated uses.
  Counts and limits apply across nested references. Unsupported overrides
  and missing selections fail the review. See [Delivery](DELIVERY.md#synchronized-clips-and-camera-angles).
  For optional DTD checks install lxml and set `FCPXML_DTD_DIR` to a
  directory containing FCPXMLv1_9.dtd, FCPXMLv1_10.dtd and FCPXMLv1_11.dtd.
  For editor acceptance, switch from A to B at frame 25 of a 50-frame
  25 fps edit while holding the recorder on A. Compare both channels
  around sample 48,000, reopen the flattened document and check frame
  numbers across the cut. Run the same sound-only return without picture.

- **IX-04d · Returning a hierarchy** retains a filtered graph for a complete
  import into an empty compatible timeline. Repeated references share the
  same definition. Selected angles and alternate angles keep their original
  clocks. The saved template belongs to one selected project and uses
  offline references. The [writer](../src/lib/interchange/writeFcpxmlHierarchy.ts)
  validates this template, rebinds media, reopens the constructed document,
  reapplies the cuts and compares their media, timing, link groups, levels,
  tracks and markers with the project. A mismatch blocks hierarchy export.
  [Regression cases](../tests/unit/lib/fcpxmlHierarchy.test.ts) cover saved
  projects, invalid graphs, stale edits and missing media. Test switching
  and changing a shared compound in Final Cut before claiming editor
  acceptance. Updating the graph to reflect arbitrary timeline edits remains open.

### IX-05 — EDL and ALE

- Read/write CMX 3600 EDL with selected picture track, reel mapping, source and
  record timecode, FCM mode, cuts, supported dissolves and clip/path comments.
  Ask for missing rate information. Report flattening and reel collisions.
  Read/write Avid ALE as a media log with explicitly mapped metadata columns.
- **Done when** drop/non-drop minute, tenth-minute and hour boundaries, long
  filenames and reel round trips pass. Keep ALE distinct from edit decisions.

- **IX-05a · CMX 3600** — [Read](../src/lib/interchange/readEdl.ts) and
  [write](../src/lib/interchange/writeEdl.ts) one picture lane. Use the
  first record address as origin, explicit black for gaps, absolute source
  addresses, source clock correction and collision-safe eight-character IDs.
  A standard D event begins at the start of the overlap. The alignment hint
  is a CrispAudio comment. Validate other editors' interpretation separately.
- **IX-05b · ALE** — [Media logs](DELIVERY.md#avid-ale-media-logs) support
  scene, take, tape, filename, optional source ranges, rate and custom
  columns. The separate editor preserves repeated rows and validates
  mapped fields on save. Drafts last until Delivery closes.

### IX-06 — AAF and OMF sound exchange

- Start with linked PCM WAV/AIFF and AAF Edit Protocol cut lists. Follow with
  embedded PCM, split mono, gain/keyframes, fades, markers, transitions, silence,
  channel mapping and consolidated handles of 0, 1, 2, 5 or 10 seconds. Clamp
  handles to available source media. Add OMF 2 read/write as a separate profile.
- **Done when** independent readers and actual Pro Tools or Media Composer
  sessions confirm editable tracks, correct handles and sample offsets. Test
  Premiere and Resolve exports separately, including large media and cancellation.

- **IX-06a · Linked PCM** — [Offline conversion](../scripts/aaf_exchange.py)
  uses pyaaf2 1.7.1 and Delivery OTIO. Cuts use sample-rate sound slots,
  filler and linked master/file source references. The profile supports
  whole recordings or trimmed WAVs with clamped handles. Read back the
  generated composition before publication. Require an explicit media
  selection for writing. Treat incoming locators as data only.
- **IX-06b · Independent validation and DAW return** — [Rust import and export](../aaf/src/lib.rs)
  use cfb with [sample-based Delivery mapping](../src/lib/interchange/aaf.ts).
  [Three implementations](AAF_LIBRARY_EVALUATION.md) now exchange files.
  Commercial DAW returns remain open. Record version, file placement, actual left/right samples,
  clock, track order, editability and handle limits for both delivery modes.
  Include 44.1 and 48 kHz, a one-sample slip and a moved package. Test
  embedded essence, split channels, processing, OMF and Edit Protocol
  compliance separately.

- **IX-06c · Embedded PCM and split mono** — [Desktop read and write](DELIVERY.md#embedded-pcm-and-split-mono)
  use a PCMDescriptor and one EssenceData stream per output cut.
  The extractor matches file source IDs before materializing numbered
  WAVs. Selection of left, right or both channels in separate tracks
  also works for trimmed external WAVs. The publication check compares
  the reopened composition and every PCM byte. The comparison matrix
  above covers the supported profile. For OMF 2 see IX-06g.1 below.
- **IX-06d · Native consolidation** — [Desktop package workflow](DELIVERY.md#trimmed-aaf-packages)
  writes a linked AAF and one integer PCM WAV per cut. The preview
  freezes the explicit source selections, destination and handle windows.
  A revocable single-use token identifies the plan. Rust checks available
  space against the WAV estimate and verifies the sources again before
  publication. The final rename refuses replacement. Test disk-full
  failures and long copies on physical filesystems before wider qualification.

- **IX-06e · Large embedded sessions** — [Streaming results](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  cover file-backed export, verification and extraction with per-block
  cancellation. The aggregate counts all handles, repeated cuts and output
  channels. Keep the independent 64 MiB cap on linked containers.

- **IX-06f.1–3 · AAF above 2 GiB** — The [field audit and run matrix](AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
  cover 64-bit extents, sector ownership, the CFB range lock and chained
  DIFAT pages. The [independent check](../scripts/verify-large-aaf.py)
  removes input media before comparing the raw streams with pyaaf2 and
  Craft. Metadata and PCM have separate limits.
- **IX-06f.4 · File-backed Apply** — The [desktop extractor](../aaf/src/package/extract.rs)
  computes the v6 PCM identities during readback. The [editor](../src/lib/interchange/linkExtractedAaf.ts)
  verifies the entire numbered batch and shares an eight-page cache.
  Use `--link` for the [Chromium return](../scripts/reopen-extracted-aaf.mjs)
  including reversed selection, sample positions beyond signed 32-bit,
  both ends of each source, linked project save and verified reopen.
  The largest [linked return](evidence/large-selective-aaf.json) scanned
  4,831,838,165 PCM bytes in slices of at most 1 MiB.
  Browser and desktop memory use still require device qualification.

- **IX-06g.1 · OMF 2 writer checks** — A [separate reader](OMF_QUALIFICATION.md)
  checks the pinned Craft writer against original linked and embedded
  PCM24 fixtures. The sound slot keeps one-sample edits and the timecode
  slot rounds to 30 frames. Test workstation relinking, channel layout
  and independent returns before implementing OMF import or export.

### IX-07 — Premiere project import

- **IX-07a · Inspection** — [Read-only inspection](DELIVERY.md#inspect-a-premiere-project)
  covers plain and gzip XML, sequence discovery, stored ticks, direct media
  and nested references, project-wide paths and selected compatibility flags.
- **IX-07b · Cut reconstruction** — [Selected A/V cuts](DELIVERY.md#review-premiere-cuts)
  use integer tick arithmetic, direct object references, explicit link
  groups, static lane mute, marker ranges and separately identified nested
  renders. Preserve the inventory and report rejected edits. Extend to
  bin mapping and selected motion and audio controls after testing
  against more projects. Leave the native project untouched.
- **IX-07c · Nested expansion** — Intersect each child interval with
  the parent trim in integer ticks before converting to seconds.
  Preserve the requested media kind, static track mute and links local
  to each placement. Enforce depth, visit and output budgets. Render
  mode remains available for incompatible sequences.
- **Done when** a versioned set of own projects matches their reviewed OTIO/XML
  equivalents and imported media can be relinked. Return edits via interchange.

### IX-08 — Portable and consolidated delivery

The native AAF package implements the trimmed WAV path. It duplicates
repeated uses intentionally so each delivered file exposes only its own
window. Embedded PCM is independently movable within its size limit.
[Collect originals and relink](DELIVERY.md#portable-edit-packages) support
any subset of OTIO, FCPXML and linked AAF in desktop Delivery. A single
snapshot supplies the writers. [Native collection](../aaf/src/package/portable.rs)
uses SHA-256 and byte length for deduplication and readback. The manifest
lists only generated relative names. Relinking verifies the root files
and reissues the documents with local absolute URLs in a new subdirectory.
It never opens an incoming URL. The original documents stay intact.
[Native tests](../aaf/src/package/portable/tests.rs) exercise invalid names,
symlinks, changed inputs, token reuse, cancellation and destination races.
The existing desktop lockfile already includes quick-xml 0.39.4 for XML
handling and sha2 0.10.9 for hashing.

**IX-08b · [OTIOZ audio export](DELIVERY.md#single-file-otioz-audio)**
uses a [checked review](../src/lib/interchange/otioz.ts) of the decoded
audio. The [ZIP writer](../src/lib/interchange/otiozZip.ts) accepts only
the ordered version file, `content.otio` and numbered media entries.
Version 1.0.0 uses stored members with CRC-32. The desktop 64 GiB and
browser 64 MiB export budgets include the central directory. Browser downloads keep the output as a Blob of
immutable blocks and ZIP headers. The desktop path streams directly into
a temporary file.

**IX-08e · [OTIOZ return](../src/lib/interchange/readOtioz.ts)** checks
ZIP32 and the ZIP64 input profile below using bounded Blob ranges. Accept
stored files and the official adapter’s raw DEFLATE text members via
`DecompressionStream`. Match contiguous local headers to directory records
and verify all CRCs. Reject unrelated extra fields, descriptors, comments,
ambiguous names and non-file entries.
For resident imports cap encoded and expanded data at 64 MiB each. Check every active reference
against the [RIFF header](../src/lib/interchange/otiozWav.ts) before
coalescing aliases. Decoded Float32 samples require at most 128 MiB
plus waveform data and optional speed derivatives. No paths are opened.
Larger files use [linked import](#ix-08f22--linked-otioz-import).

Apply adds new tracks and sources together. Export uses rendered copies
unless the user requests verified originals with LinearTimeWarp.

**IX-08f · Larger sessions**

- **1 · ZIP I/O.** Validate the directory and local records before reading
  payloads. Each archive read is at most 1 MiB. Text may still occupy a
  contiguous array of up to 8 MiB.
- **2 · Desktop publication.** The [save bridge](../src/lib/interchange/saveOtioz.ts)
  waits for each binary write before requesting more audio. The
  [native queue](../aaf/src/package/otioz.rs) admits one save at a time.
  Only the initiating window can use its token. The queue checks the target
  and available space, writes in order and verifies each CRC independently.
  The only backwards writes fill the four reserved checksum bytes of the
  current member. The final index must agree with all headers and the exact
  reviewed size. Sync the file before requesting publication. Cancellation
  through this point discards staging. Reloading or closing the originating
  window also revokes a save still waiting for its first disk operation.
  Publication consumes the token and
  uses one same-volume no-replace rename. On macOS use the app's private
  temporary directory for the same volume and a folder grant for other volumes.
- **3 · PCM encoding.** [Pull Float32 blocks](../src/lib/wavExport.ts) from
  the existing codec worker, up to 1 MiB including the first RIFF/fact
  header. Preserve stereo interleaving, headroom and the original frame
  count. The first block supplies the only WAV header. Later blocks pass
  one planar buffer to the worker, which returns the same allocation with
  interleaved samples. The worker clears its scratch space after each use.
  The shared ZIP writer recycles borrowed PCM only after the sink finishes.
  Other callers own each returned block by default.
- **4 · Resident PCM decoding.** Store only archive ranges for WAVs. Check all CRCs,
  headers, reference bounds and the aggregate 128 MiB decoded PCM budget
  before allocating audio. The second pass decodes at most 262,144 samples
  per block into the final channels. Editor audio, waveforms and speed
  derivatives still occupy memory.
- **5 · ZIP64 input.** Read single-disk ZIP64 v1 records within the existing
  cap. A local header can carry both sizes even if the directory uses
  ordinary fields. Central entries carry only the sizes or offset marked
  as missing. Require one exact ZIP64 extra field when needed. Compare
  64-bit values as unsigned integers against the admission limit before
  converting them to JavaScript numbers. The optional ZIP64 end record
  and locator must agree with the classic trailer and directory bounds.
  [Independent record tests](../tests/unit/lib/otiozZip64.test.ts) include
  mirrored and sentinel trailers, offset-only extensions and disagreements
  above 32 and 53 bits.
- **5–6 · Memory admission.** Browser downloads use ZIP32. They share the
  64 MiB cap with resident imports. See .19 for desktop output and .22 for linked input.
  The [large recording checks](#ix-08f713--file-backed-recordings-and-large-output)
  cover file-backed excerpts, RF64 encoding, ZIP64 streaming and recovery.

Run the near-limit check with the same browser dependencies as CI.

```sh
cargo build --locked --manifest-path aaf/Cargo.toml --example otioz
python3 scripts/verify-otioz.py --near-limit --native aaf/target/debug/examples/otioz
```

The browser compares each streamed block and CRC patch with the downloaded
archive. The native example replays those offsets and lengths from the
verified download, using zero CRC placeholders. Compare both files, refuse
a duplicate save and reopen the published file in a fresh document.
Python checks every interleaved sample. Chromium checks both decoded planes.

For an isolated encoder probe use `node scripts/verify-source-wav-blocks.mjs`
on Node 24. Generate stereo 48 kHz samples on demand over 10, 30, 60 and
120 minutes, check every sample and discard the blocks. At four hours
reject RIFF overflow before reading audio, then check the same source
using explicit RF64. The peak RSS reported here covers
Node and its worker only. This test bypasses the archive admission check.

**IX-08f.6 · Browser memory**

On Linux, run `python3 scripts/measure-otioz-memory.py --repeats 3` with
the same Playwright setup. Each phase gets a fresh Chromium instance.
The script samples proportional set size (PSS) from `/proc` for the
browser, renderer, GPU and network processes reported by Chromium. It
waits 10 ms between scans. For each run, subtract the reading just after
preparing the source or selecting the input file from the highest observed
reading. This includes worker startup. Sampling can miss brief spikes.

Median increases in MiB on Linux with Chromium 158.0.8127.0 over three
runs per cell. The [baseline](https://github.com/CrispStrobe/crispaudio/commit/7e8a9a0a8ffa98e1b48c30be6bd88b64eca2009b)
uses the same probe before enabling block reuse.

| Archive bytes | Stream before | Stream after | Download before | Download after | Import before | Import after |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 8,357,597 | 30.9 | 12.8 | 41.3 | 24.1 | 34.4 | 34.6 |
| 33,523,421 | 94.5 | 13.2 | 128.4 | 49.1 | 93.8 | 92.2 |
| 67,077,853 | 120.7 | 13.0 | 181.5 | 82.2 | 111.6 | 122.2 |

The stream test discards each block after checking offsets and sizes.
It excludes native IPC and disk writes. The download retains a Blob and
saves the file. Import decodes that file and verifies every sample. Its
code was unchanged. The largest import ranged from 110.4 to 123.6 MiB
before and 109.0 to 126.1 MiB after. These overlapping ranges give no
evidence of an import improvement.

For the largest stream after reuse the browser processes already used
225.8 MiB at the median before encoding. Their median sampled peak was
239.1 MiB. This probe omits the full editor, other tracks, waveform UI
and desktop runtime. Keep the existing admission limits.

**Production editor and recovery**

Check the near-limit recording through the built editor and the first
30-second autosave. Use a new output directory and the browser dependencies
above. Run the Rust example build first.

```sh
npm run build
python3 scripts/verify-otioz.py --output otioz-run --native aaf/target/debug/examples/otioz
python3 scripts/verify-otioz-recovery.py 'otioz-run/Relocated Ä #100%/Native-Near-limit.otioz'
```

The [recovery check](../scripts/verify-otioz-recovery.py) imports the file,
adds the track, confirms the recording and downloads a fresh Clip.2 edit.
It compares the source and available ranges and checks the WAV digest against
both the downloaded member and the published IndexedDB snapshot. The final
test-only hash reads the stored WAV after autosave completes.

Previously the recovery cache sent all 67,076,072 PCM bytes in one worker
message. It now sends 64 messages of at most 1,048,520 bytes for this source.
Each returned block becomes immutable before its buffer can be reused.
Version 4 stores one complete WAV Blob per distinct immutable buffer.
The reload and repeat export checks below also verify bounded decoding.

Run `python3 scripts/verify-otioz.py --output Archives` with the OTIO and
Playwright test environment. Move six edits, delete their source files and
check three more from the official adapter with 24-bit stereo and a
two-hour origin plus half a sample. Reopen the projects before returning
both forms of the speed edit. Reimport the editable form and check a
second generation. At 44.1 and 48 kHz, also repackage the official media
with Python's forced ZIP64 local header and with extended directory records.
These four small inputs exercise both rendered and editable returns.
Compare every WAV sample, the final trim, mute, gain,
fades, automation and shared recordings. The production UI test covers
both languages, reports, damaged audio, Apply and renewed approval.
The [mix check](../scripts/verify-level-renders.py) compares the two
packed schemas with unpacked OTIO and independent reference samples.

- Extend collection to video and larger archives.
  Keep reference-only delivery and trimmed handles available separately.
  Exercise actual cross-platform filesystem moves and interrupted copies.
- **Done when** moving the package to a new root relinks correctly on Mac and
  Windows. Show full-source inclusion, paths and size before packaging. An OTIOZ
  with complete interview recordings can expose discarded passages. Check actual
  packaged content and prevent extraction outside the selected directory.

### IX-08f.7–13 · File-backed recordings and large output

The [WAV and RF64 browser](DELIVERY.md#use-part-of-a-long-wav-or-rf64-recording)
lets a user audition and extract sound from a recording larger than the
editor's working memory. An inserted excerpt is an independent, resident
source. Full recording links are covered separately below.

**7 · Regions and audition.** The [shared parser](../src/lib/pcmWav.ts)
reads headers before allocating samples. It accepts mono and stereo PCM16,
PCM24, PCM32 and Float32 at 8–192 kHz. Only the loose-file browser accepts
RF64 with a leading 28-byte ds64 payload and one oversized data chunk.
Validate sizes as unsigned 64-bit integers before converting to safe file
coordinates. Reject ambiguous layouts, partial frames and count mismatches.
Float samples must be finite. Preserve the recording rate and headroom.

The [region cache](../src/lib/pcmRegions.ts) holds eight 131,072-frame pages
per open file, up to 8 MiB of decoded stereo samples. Preview and insertion
share pages. [Preview](../src/audio/engine/PcmAudition.ts) schedules at most
three one-second buffers at a time against the source sample clock. An
underrun stops playback. Insertion copies only the selected frames into
a new source of up to 32 MiB and creates any new track in the same undo
step. The source pool keeps these samples for Redo. Neither the original
file nor a path to it is published with the edit.

**8 · Incremental waveform.** The optional [overview](../src/lib/pcmPeaks.ts)
computes up to 8,000 min/max pairs for the first channel. It reads sequential
blocks and reuses planar scratch space. A cache hit still requires reading
and hashing the file. Each block's SHA-256 must match before the stored
extrema can be used. Split bins keep independent contributions from their
neighboring blocks. IndexedDB retains up to 16 entries of at most 1 MiB
in `crispaudio-pcm-peaks`, without names, paths or PCM. Missing storage,
quota failures or more than 24,576 blocks leave incremental scanning available.

**9 · Recovery.** Version 4 retains the existing IndexedDB stores and reads
versions 1–3. Each distinct immutable buffer has one media key. Aliases
share a WAV, decoded channels and peaks. A reused source ID can refer to
new audio. Identical bytes in separately decoded buffers are still separate
assets. Publish metadata and reclaim unused keys only after verifying every
required key in the same transaction. If another autosave is still writing,
retain the latest pending edit. Retry a failed recovery write at the next tick.

The [production recovery check](../scripts/verify-otioz-recovery.py) now
reloads the editor, restores the 8,384,509-frame recording and exports again.
Chromium 158 read 70 Blob slices of at most 1,048,576 bytes. The input,
both exports and the durable WAV shared SHA-256
`09e8fdf27edbdd977f3c2534e5925ca29f55b643e2ed931c9fc7bbfb6f391cc1`.
The clip and available ranges also matched. Embedded mono/stereo Float32
at supported rates decodes directly into final channels. Linked media,
legacy integer WAVs and other layouts retain their existing full-file decoder.
The per-buffer recovery ceiling remains 256 MiB of decoded PCM.

**10 · ZIP64 stream.** [Plan](../src/lib/interchange/otiozZip.ts) STORE
sizes and offsets separately at the 32-bit sentinel. The Rust stage
reconstructs the entire index from validated headers, offsets and CRCs.
Small saves still use ZIP32. The forced ZIP64
fixture published 2,633 bytes through native staging. The separate large
test wrote a 4,294,969,765-byte sparse file in 4,110 writes, each at most
1 MiB. It placed a second WAV after a 4,294,967,300-byte RIFF member.
OpenTimelineIO 0.18.1 read the edit at the last sample of the first take.
Python checked both WAV lengths, the boundary samples and all archive CRCs.
The large test used the seekable file sink outside the production queue.

**11 · RF64 output.** The opt-in Float32 encoder uses a 92-byte header with
64-bit file, data and sample counts. The same worker transfers the PCM.
The four-hour Node probe checked all 691,200,000 stereo frames in 5,274
blocks, producing 5,529,600,092 bytes. Peak process RSS for the duration
ladder was 130,612 KiB. An independent FFmpeg check used the original first
and last blocks with a sparse silent middle to verify the duration and last
stereo sample. See .19 for automatic container selection.

**12 · Measurements.** Use Node 24, Python 3.12, Playwright, Chromium,
OpenTimelineIO 0.18.1, FFmpeg and a filesystem supporting sparse files.
Build the native example and PWA first. The large tests are opt-in.

```sh
npm run build
cargo build --locked --manifest-path aaf/Cargo.toml --example otioz
node scripts/verify-otioz-zip64.mjs --large --native aaf/target/debug/examples/otioz
node scripts/verify-source-wav-blocks.mjs --ffmpeg
python3 scripts/verify-pcm-regions.py --pss
python3 scripts/verify-pcm-regions.py --minutes 240 --recover --german-mono
for minutes in 10 30 60 120 240
do
  python3 scripts/verify-pcm-peaks.py --minutes "$minutes"
done
```

The [built PWA check](../scripts/verify-pcm-regions.py) ran on Linux in
a fresh Chromium 158.0.8127.0 per row. Sparse 48 kHz stereo Float32 files
contain a known four-second signal at the very end. Preview that interval,
insert without rereading pages, Undo, Redo and verify all 192,000 stereo
frames in a Clip.2 OTIOZ download. The separate four-hour recovery run
removed the original file before export, waited for autosave, reloaded
and re-exported the recovered excerpt. The PCM payload SHA-256 was
`0a359c3d844e7271550776cfcaba4eb9db6504d2cb1ed5c788b02593d39feb99`.

| Duration | Source bytes | Bytes read through insert | Initial PSS MiB | Peak PSS MiB | Increase MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 min | 230,400,056 | 1,810,488 | 265.2 | 311.0 | 45.8 |
| 30 min | 691,200,056 | 2,285,624 | 264.1 | 309.1 | 45.0 |
| 1 h | 1,382,400,056 | 2,474,040 | 264.9 | 311.9 | 47.0 |
| 2 h | 2,764,800,056 | 1,802,296 | 262.1 | 305.0 | 42.8 |
| 4 h | 5,529,600,092 | 2,555,996 | 264.8 | 313.6 | 48.8 |

PSS covers Chromium processes from opening Import Audio through Redo.
The probe waits 25 ms between samples, refreshes the process list during
playback and discards incomplete samples if a process exits. Each row
has 142–149 readings, with 0–6 discarded. It excludes waveform scanning,
download and recovery. One earlier renderer crashed during a concurrent
run. The cause is unknown. Sampling can miss brief peaks.

A second four-hour fixture contains 230,400,000 fully written mono
PCM16 samples at 16 kHz. The German interface at 390 px scanned the
waveform and kept the marker for the last three seconds visible at the
right edge. All 48,000 samples sent to Web Audio matched the source.
This is Chromium mobile emulation on Linux.

The [waveform test](../scripts/verify-pcm-peaks.py) ran separately in
Chromium 141 with real IndexedDB and sparse RF64 input, checking every
bin on three fresh pages. All five warm scans decoded zero blocks. Editing
one frame without changing the filename, length or modification time
forced exactly one block to be decoded. Each pass read the entire PCM.

| Duration | Blocks per pass | Cache payload bytes | First scan s | Reopen s | One frame changed s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 min | 220 | 72,792 | 1.783 | 1.493 | 1.265 |
| 30 min | 660 | 90,392 | 5.523 | 3.843 | 4.156 |
| 1 h | 1,319 | 116,752 | 11.866 | 7.996 | 8.031 |
| 2 h | 2,637 | 169,472 | 21.907 | 16.146 | 15.734 |
| 4 h | 5,274 | 274,952 | 47.738 | 38.543 | 34.236 |

**13 · Admission remains open.** Measure full-length playback, repeated
seeks, simultaneous tracks, editing, effects, Undo, recovery and disk
pressure on each supported desktop and mobile runtime. Account for
storage quota, staging space and other live audio before lifting any
limit. The measurements above describe short excerpts and isolated scans.
They cannot establish a safe session size on a 16 GB Mac.

### IX-08f.14–20 · Linked timeline audio

Use [Link entire recording to timeline](DELIVERY.md#link-an-entire-recording)
to play long recordings through the main transport. The excerpt limit
and the browser download limit still apply to their original operations.

| Package | Implementation | Boundary |
| --- | --- | --- |
| .14 | [Frame reads](../src/lib/timelineSource.ts) for resident or file PCM | Mono or stereo WAV and RF64 for links |
| .15 | [Rolling queue](../src/audio/engine/TimelineStream.ts) with seek cancellation | Each loop buffers again before restarting |
| .16 | [Continuous mixer graph](../src/audio/engine/TimelineEngine.ts) | Web Audio playback, excluding native inserts |
| .17 | [Block mixdown](../src/lib/streamingMixdown.ts) for project or range | Built-in effects and routing with retained state. Native inserts excluded |
| .18 | [Verified links](../src/lib/pcmLinks.ts) for save, reopen and recovery | User supplies missing files before the arrangement is installed |
| .19 | Automatic RIFF or RF64 for linked stereo mixdown | Desktop WAV and OTIOZ up to 64 GiB. Downloads up to 64 MiB, linked imports up to 64 GiB |
| .20 | Reproducible engine, editor and export checks | Physical devices, long listening sessions and storage pressure remain open |

**Scheduling.** Each recording uses its existing eight-page cache. The
queue primes up to three seconds across all overlapping linked clips
before assigning one future Web Audio origin. Reads run serially. One
second of PCM is the largest scheduled block. The queue limits pending
plus active output to 32 MiB and 1,024 blocks in addition to the caches,
read scratch, existing resident audio and graph overhead. A completed
voice disconnects and leaves the queue. One-frame silent wakeups drive
refills from the audio clock and skip long gaps. A missed deadline or a
read error stops the graph. A new generation invalidates outstanding
reads, including reads that finish after a stop.

**.20b · Range endings and loops.** A one-frame silent source marks the
end of the transport range on the audio clock, including any trailing
silence. The transport ignores events from superseded graphs. Display
refresh only updates the cursor. The current loop switch determines
whether the boundary stops playback or primes a fresh graph from the
range start. This preserves the opening samples when a display update
arrives late. Repeated passes have a gap for priming and scheduling.
The browser can still suspend audio, file access or event delivery.

**.21a · Sample-rate conversion.** [The reader](../src/lib/timelineSource.ts)
takes the source offset and absolute output frame for every request.
Aligned reads at the same rate copy the PCM exactly. When independent
rounding adds one frame at the end, repeat the last sample. Reject longer
overruns. Linked playback and bounded mixdown use the same
[windowed sinc](../src/lib/bandlimited.ts) at fractional positions and
unequal rates. Resident-only playback retains the browser's converter.

For S = max(1, input rate / output rate), the kernel has a radius of
ceil(96 S) input samples and a four-term Nuttall window. The cutoff is
95% of the lower Nyquist frequency. Interpolate between normalized
rows at ceil(512 / S) intervals per input sample. Up to eight immutable
tables are cached, under 3.4 MiB in total at 8–192 kHz. Read at most
131,072 source frames plus the two filter wings per slice. Only extend
the signal at the physical recording edges. Trims, page boundaries and
seeks see the same surrounding samples. A centred filter adds no timing
offset, but can ring around abrupt changes. Keep headroom for overshoots.

**.21b · Signal checks.** Run
`CRISPAUDIO_SRC_REPORT=1 npm test -- tests/unit/lib/timelineResampling.test.ts --reporter=verbose`.
The [tests](../tests/unit/lib/timelineResampling.test.ts) use analytic
tones, silence, impulses, DC and a sweep near hour four. Compare with
the old reader by running the same test file at `0506a10`. Values below
are RMS residuals in dB relative to a unit-amplitude sine. For a rejected
tone the reference is silence. More negative values mean less error.

| Clock change (kHz) | Probe | Linear | Band-limited |
| --- | --- | ---: | ---: |
| 44.1 → 48 | 20,000 Hz pass | −4.16 | −107.99 |
| 48 → 44.1 | 20,000 Hz pass | −5.39 | −107.74 |
| 48 → 44.1 | 22,073 Hz reject | −4.82 | −118.97 |
| 96 → 48 | 24,017 Hz reject | −2.93 | −119.81 |
| 192 → 8 | 4,503 Hz reject | −0.02 | −127.98 |
| 192 → 44.1 | 183–18,000 Hz sweep | −37.24 | −120.01 |

These generated probes do not bound the response at every frequency.
The [real-time comparison](../scripts/verify-linked-timeline.py) also
checks 228,000 stereo frames each with aligned sources and a mixture of
44.1, 48, 96 and 192 kHz, fractional trims and an out-of-band tone.
The reference generates the wanted signal directly at 48 kHz. A separate
negative control repeats a clock sample to check the capture.

Clip inputs feed one persistent
gain, insert and fade chain per clip. Muted tracks continue reading so
live mute and solo changes preserve the processing state. Linked
waveforms use source peaks. At rest, a settled viewport can refine a
clip from at most 32 MiB of decoded input, with 128 MiB of total work
and 4 MiB of retained peak pairs across requests.

**.17a · Stateful effects.** [The mixer](../src/lib/streamingMixer.ts)
plans the processing graph before opening the output. Every pass owns
fresh processors. It pulls at most 32,768 stereo frames at a time and
splits expensive chains into smaller calls, yielding for cancellation.
Each write must finish before its buffer is reused. A processed range
runs the graph from zero and discards the prefix. An unprocessed range
can seek directly. No whole-project offline context is created.

[The twelve built-ins](../src/lib/streamingEffects.ts) cover the five
biquads, compressor, delay, chorus, ring modulation, bit crushing,
distortion and reverb. Use the same step and linear automation parameters
as playback. Delay feedback uses an extra 128-frame quantum. Oscillators
integrate rate over the project sample clock in double precision for
both static settings and held automation. The compressor's 6 ms lookahead
and the 4× waveshaper's filter delay are part of the sound. Their
TypeScript ports retain the BSD notices of the existing WebKit adaptations.
The convolver uses the same seeded stereo response with a direct head
and FFT partitions. Processor timing, modulation and floating-point
rounding can vary across Web Audio engines.

**.17b · Routing and duration.** Clip gain precedes its rack and the
clip fade follows it. Apply track fade and gain automation, then inserts,
then ducking from the detector's post-pan peaks. Take pre-fader sends
here, followed by level, pan, main output and post-fader sends. Process
buses in source-first order. The master rack precedes the master fader
and stereo-linked sample-peak limiter. Reject routing cycles, enabled
native inserts and inconsistent per-track clip channel layouts. The
channel check follows clip inserts because reverb and compression
promote mono to stereo.

The full project can optionally extend to the last estimated tail along
any routed audio path. Existing end silence counts toward that time.
A completed post-insert fade holds zero. Recursive filters and feedback
use a decay estimate of −120 dB. A rack or requested extension over
60 seconds is outside this profile. Ranges always end at the selected
frame. Allow up to 1,024 inserts, 64 MiB estimated processor buffers
and 32 MiB for track scratch, bus sums and peak detectors. Those budgets
exclude the sources, their existing caches, codec, automation, JavaScript
objects, transient allocations and browser overhead.

**.19a–c · Native delivery.** [The shared bridge](../src/lib/nativeTransfer.ts)
and [Rust queue](../aaf/src/package/otioz.rs) implement the publication
contract in .2 above for both outputs. The desktop ceiling of 64 GiB
includes headers and the ZIP index. One raw block of at most 1 MiB can
be in flight. For stereo Float32 mixes, validate RIFF or RF64, ds64,
fact, sample and byte counts, frame alignment and finite PCM. For
archives, verify each CRC and reconstruct the ZIP32 or ZIP64 directory,
including sizes and offsets crossing the sentinel independently.
The last write syncs the file. Only publish can rename it. Cancellation,
ordinary I/O errors and window teardown discard an uncommitted stage.
A forced process kill or power failure can leave a staging directory.

[Packed audio](../src/lib/interchange/otiozLinked.ts) rechecks the approved
recording identity over the raw blocks used by the encoder, bypassing
the playback cache. One PCM owner supplies one complete Float32 WAV at
its own sample rate. Linked recordings require desktop export and a
completed fingerprint. Even muted or trimmed clips include the entire
source. No source path or link fingerprint is stored in the archive.
Use the mix writer for the whole programme or [selective rendering](DELIVERY.md#render-affected-audio-for-otioz)
to process parts of an editable cut list. The 512 WAV and 8 MiB timeline limits still apply.
The in-memory importer and browser downloads retain the 64 MiB limit.

### IX-08f.22 · Linked OTIOZ import

[Open a packed edit](DELIVERY.md#reopen-a-packed-edit) above 64 MiB as
links into one selected file. [The ZIP reader](../src/lib/interchange/otiozZip.ts)
limits archive and expanded sizes separately to 64 GiB, with at most
512 stored WAVs, an 8 MiB edit and single-disk ZIP32 or ZIP64 records.
Text members can use raw DEFLATE. Check their compressed sizes before
inflating. Parse WAV and RF64 headers and validate all cut bounds and
references before scanning the recordings. The archive index is private
to the scan until every member passes.

[Staging](../src/lib/interchange/readOtioz.ts) feeds the raw PCM blocks
to the ZIP CRC, SHA-256 identity and peak scan in one pass. Check the
CRC over the rest of each member too, including padding and metadata.
Each explicit file slice is at most 1 MiB. Aliases share one source.
All linked members of an archive share eight decoded pages of 131,072
frames each (up to 8 MiB total). At most 8,000 min/max pairs per member
add at most 31.25 MiB for 512 overviews. These are separate budgets
from the edit, peak persistence, temporary buffers, playback queue and
browser overhead. No whole recording is decoded for a linked import.
LinearTimeWarp derivatives still have a 64 MiB total output budget and
64-clip limit. Read the source window in blocks for each 2,048 output
frames and clamp the filter to the approved trim.

[Project and recovery links](../src/lib/pcmLinks.ts) add the member key
to the existing identity. Relinking checks the requested header first,
then verifies the package and matches every requested key and identity
it can supply. A selected extracted WAV must pass the same PCM check.
Neither path stores an external archive location.

[Unit and editor tests](../tests/unit/lib/linkedOtiozImport.test.ts)
cover aliases, peak cache hits, changed payloads and metadata, page
eviction, cancellation, speed and recovery. The [large browser check](../scripts/verify-linked-otioz.py)
checks a 4,294,970,093-byte archive in Chromium after OpenTimelineIO
and Python read it. Check both ends of the RF64 member and a second
member whose offset needs ZIP64. Repeat after project and IndexedDB
recovery, with one archive selection each. Run with `--large` for sparse
input or add `--native` for the actual desktop queue. The admission
ceiling is not a measurement at 64 GiB.

To test the built editor too, use the optional production check. This
uses the same generated ZIP64 file, waits for the normal autosave timer,
reloads the page, selects the archive once and saves the recovered
project. Compare both version 6 source lists and check that no PCM
passes through the WAV encoder during save or recovery.

```sh
npm run build
python3 scripts/verify-linked-otioz.py --large --editor
```

Add `--native aaf/target/release/examples/otioz` for the Rust queue
with at least 4 GiB additional space. The Linux test used sparse
generated audio. Repeat on real volumes before setting device limits.

**Identity and recovery.** Only projects containing links use version 6.
Each link stores its label, PCM format, channel count, clock, frame count
and SHA-256 chain. Split raw interleaved audio into 131,072-frame blocks,
hash each block and hash groups of up to 1,024 digests. Prefix each group
after the first with the previous group digest. The peak scan shares
these reads and only a completed scan supplies an identity. The link
contains no path, permission or audio payload. Identical links can share
one reader after verification. Recovery v5 reads earlier snapshots and
keeps embedded and linked audio separate. A different file with the same
name, size and timestamps cannot stand in for changed audio.

**Checks.** With Node dependencies, Python Playwright and Chromium installed,
run the following from the repository root.

```sh
npm run build
npm test -- TimelineStream useTimelineTransport PcmRegionImport pcmDetail pcmLinks recovery streamingMixdown
node scripts/verify-linked-playback.mjs
python3 scripts/verify-linked-timeline.py
python3 scripts/verify-linked-transport.py
python3 scripts/verify-streaming-effects.py
node scripts/measure-streaming-effects.mjs
cargo build --locked --release --manifest-path aaf/Cargo.toml --example otioz
# Linux process file-size limits
python3 scripts/verify-native-pressure.py aaf/target/release/examples/otioz
python3 scripts/verify-streaming-mixdown.py --native aaf/target/release/examples/otioz
python3 scripts/verify-linked-otioz.py --native aaf/target/release/examples/otioz
# Large native writes need more than 4 GiB free per run. Run sequentially.
cargo test --release --locked --manifest-path aaf/Cargo.toml --lib publishes_four_gib_rf64 -- --ignored
python3 scripts/verify-linked-otioz.py --large --native aaf/target/release/examples/otioz
# Longer checks with sparse input and generated audio
node scripts/measure-streaming-effects.mjs --four-hours
python3 scripts/verify-linked-timeline.py --minutes 240
python3 scripts/verify-streaming-mixdown.py --four-hours
```

The [accelerated scheduler test](../scripts/verify-linked-playback.mjs)
runs four synthetic stereo sources at 48 kHz for 14,400 seconds on a
simulated audio clock. It checks every scheduled interval and samples
six positions per channel per block. The expected 57,600 blocks contain
2,764,800,000 source frames. With three seconds of lookahead the four
queues together use at most 4,608,000 bytes of scheduled output. This
excludes source caches and browser overhead.

The [transport check](../scripts/verify-linked-transport.py) runs the
React hook in Chromium with display callbacks suppressed. It checks
7,201-frame range passes, switching loop off and ending a single pass.
It then issues 25 pairs of competing seeks across four sparse four-hour
RF64 files and verifies 100 stereo starts on a shared clock. Deleting
one file after priming must stop the graph on a subsequent read. This
simulates a missing file. Drive ejection, operating-system suspension
and sustained recording still need a physical test.

**.20c · Partial writes.** The [Linux check](../scripts/verify-native-pressure.py)
sets a file-size limit in a child process running the native writer.
It requires a file-too-large error at zero bytes, inside the header,
halfway through the output and one byte from completion. For RIFF, RF64
and OTIOZ it checks that each failure removes the stage, retry succeeds
byte for byte and a second publication cannot overwrite the first.
These tests leave disk exhaustion, sync failures and drive ejection
for physical acceptance.

The Chromium playback test captures 228,000 stereo frames from a real-time
AudioWorklet and compares them with a resident graph, including a delay
across refills. A second input bypasses the mixer and carries an exact
sample counter. Chromium can report the previous quantum's `currentFrame`
near a graph update while both audio inputs continue. The check logs
these events and requires the next timestamp to recover. Every counter
sample must be consecutive and both audio channels must match the
resident reference within the same tolerance. A separate run must
detect a deliberate repeat at frame 48,000.

The test also drives the built editor through linking, save,
Undo, Redo and a seek near EOF. The export comparison reopens actual
browser-private files at 44.1, 48 and 96 kHz. On Linux with Chromium 158
the direct mix differed from Web Audio by at most 1.08 × 10⁻⁶ of full
scale. With clip, track, bus and master EQ, sends, ducking and limiting,
the maximum was 1.18 × 10⁻⁶. The routed 48 kHz WAV replayed through the
native queue with all 768,056 bytes identical.

[Individual comparisons](../scripts/verify-streaming-effects.py) at the
same three rates covered 39 static and 18 automated cases. The largest
absolute differences were 2.48 × 10⁻⁵ for static chorus at 96 kHz and
3.33 × 10⁻⁴ for a moving delay at 44.1 kHz (rounded up). Compare these
specific fixtures separately from the direct mix tolerance.

[Four-hour DSP measurement](performance/streaming-effects-four-hours.json)
uses four periodic mono signals, two EQs per channel and master compression
and delay. All 691,200,000 stereo frames were processed. The first 262,144
frames matched across different block splits, and all 21,050 steady blocks
matched the repeated signal. The separate four-hour mix test reads four
generated stereo RF64 sources and checks both channels of the worker
output, including a delayed bus and a pre-fader send. Its checking sink
does not publish a physical file.

The [linked archive probe](../scripts/verify-linked-otioz.py) sends a full
536,870,913-frame PCM16 source through the linked reader, fingerprint,
Float32 worker and ZIP writer. It keeps the final one-frame cut followed
by another WAV beyond 4 GiB. The resulting 4,294,970,093-byte archive
uses 16,397 writes. OpenTimelineIO 0.18.1 reads both cuts and Python
checks the CRCs, ds64 and boundary samples. Without `--native` the
fixture creates a sparse reference only. With `--native` it performs
the checks against the Rust-published output. These tests exclude
physical microphone capture, removable media and real desktop dialogs.

### IX-09 — Advanced mappings

**IX-09a · [Editable audio levels](DELIVERY.md#editable-audio-levels)** uses
the shared cut model and existing Delivery review. The independent PCM
test writes each edit, reads it, applies it to a fresh project and calls
`TimelineEngine.renderMixRange` in Chromium. Python computes expected
values from integer sample indices, without using the app's envelope
functions. The test exercises unequal stereo channels, boosts, attenuation,
zero gain, edge ramps, gaps, a fader and linear and step automation.
The automated threshold is 0.00001 of full scale per sample.

With the test dependencies above and Playwright Chromium installed, run

```sh
python3 scripts/test-xmeml-levels.py
python3 scripts/test-fcpxml-levels.py
python3 scripts/compare-levels.py --self-test
python3 scripts/verify-fade-curves.py
python3 scripts/verify-level-renders.py --output Levels
python3 scripts/compare-levels.py Levels/fcpxml-48000-reference.wav returned.wav
```

Use a new directory. Relink the matching `stereo-<rate>.wav` in the editor.
Start with `fcpxml-48000.fcpxml`, 25 fps. Render exactly two seconds from
zero as interleaved 24-bit stereo PCM without normalization, extra gain,
dither or effects. Check the quiet first clip, the boost at 0.48 s, the
mute at 1 s and the return at 1.52 s. Compare to the matching format and
rate. Both OTIO schemas share the OTIO reference. Then move an edge by
one sample and check that the comparator detects a difference in audible
content. Record the editor, platform, relink steps and actual results.
Keep unsupported real-editor mappings open until a return is measured.

The [fade curve check](../scripts/verify-fade-curves.py) uses a constant
stereo signal to isolate the envelope. For each sample it computes the
exponential or smoothstep value and multiplies the two edges where they
overlap. Exercise 1–120 ms fades at all three rates. Compare the original
and both packed schemas, with four direct starts per edit. The schedule
initializes a fresh gain node before playback, uses a single ramp for
each straight interval and samples curves by progress. Retain the first
sample, the silent gaps and the fractional event boundary checks.

**IX-09b · [Native AAF levels](DELIVERY.md#aaf-levels-and-fades)** extends
the same review to linked, trimmed, embedded, split and portable PCM.
[Reader comparisons](AAF_LIBRARY_EVALUATION.md#editable-gain) distinguish
interpreted gain from original sample bytes and expose reader-specific
losses. Run with the interchange dependencies and Playwright installed.

```sh
cargo build --locked --manifest-path aaf/Cargo.toml --examples
python3 scripts/test-aaf-levels.py aaf/target/debug/examples/exchange --otio
python3 scripts/verify-level-renders.py --native aaf/target/debug/examples/exchange --output LevelsAAF
```

Compare `split-48000.aaf` (combined volume, two mono lanes) and
`embedded-48000.aaf` (separate controls, stereo) with
`aaf-48000-reference.wav`. Both use zero handles. Hard-pan the split
channels and render from zero to two seconds. The linked versions
`aaf-48000.aaf` and `combined-48000.aaf` use absolute paths. The test
renders the linked versions through Chromium. The standalone AAF
suite checks embedded windows and control values separately.

**IX-09c · [Constant-speed OTIO audio](DELIVERY.md#constant-speed-otio-audio)**
maps one enabled `LinearTimeWarp.1` to an original recording and a rendered
derivative. The explicit source range gives the playback length. Multiply
it by `time_scalar` to find the consumed source length. Keep the reference
origin separate from the integer trim. The render uses a normalized
Blackman-windowed sinc interpolator with a reduced cutoff on speed-ups.
It extends the first and last samples at the trim boundaries. Source
handles are never mixed in. Native return replays the operation and
compares the two buffers sample by sample. XML and AAF adapters refuse
raw speed effects before Apply.

Run with the official OTIO adapter, Playwright and Chromium installed.

```sh
python3 scripts/verify-otio-speed.py --output SpeedChecks
```

The independent fixture has seven speeds from 0.25× to 4× at each of
44.1, 48 and 96 kHz, a one-hour source clock plus one sample and one-sample
gaps. Both schemas reopen in the official reader. Chromium renders the
actual mix before and after both returns. Compare every sample including
edges for round-trip equality. For the independent sine and alias checks,
skip 128 frames per edge and require an absolute error below 0.00002.
The output mix WAV is a 24-bit copy of the first browser render. The
[production UI test](../scripts/browser_speed.py) separately checks
opt-in, WAV download, relink and both export modes.

**IX-09d.1 · [Processing review](../src/lib/interchange/processingReview.ts)**

Cut exchange lists losses by format in the review and JSON report.
Distinguish omitted, changed, rendered, metadata-only and blocked
settings. Count xmeml fades on output lanes after pairing dissolves.
Compare separate, combined and dry AAF levels. For OTIO, warn about
private level metadata even where the app can recover it. EDL carries
picture only. The Final Cut hierarchy writer still requires a matching edit.

**IX-09d.2 · [Selective OTIOZ](../src/lib/interchange/selectiveOtioz.ts)**

Offer the option for Clip.1 and Clip.2 audio with rendered speed.
Validate the complete streaming graph first. Print a clip with enabled
inserts or a fade longer than its trim before the track fader. Preserve
mono unless the rack expands it. Affected tracks become stereo stems.
Treat sends, bus outputs and side chains as undirected connections
when grouping tracks. Render each connected component once. Start
stateful stems at project zero and stop at the last local cut plus its
tail. Leave independent supported cuts editable. Reject active native
plug-ins, Solo, muted members of connected groups, master processing,
non-unity master gain and limiting. The bounded mixer's channel layout,
state and rate limits apply.

**IX-09d.3 · Originals and processing record**

Keep each affected cut on a muted track with its complete current
source and original trim. A retimed clip uses its current derivative.
Preserve overlapping tails, subject to the mixer's 60-second extension
limit. The JSON report and `metadata.crispaudio.renders` version 1 map
each render to its WAV, mode, sample rate, start, frame count, tail,
input files, trims, gain, fades and applicable insert and routing settings.
This is an export record. Import reads the audio without recreating live
processors or source edit history. An ordinary re-export does not carry
the record forward. Keep the original package or its report.

Write original recordings first. While encoding a linked source, verify
its identity and retain one digest per 131,072-frame page. Recheck each
raw page used by a render, with a fresh eight-page cache. A mismatch
aborts publication. Retry starts new readers and processor state.

```sh
python3 scripts/verify-selective-otioz.py
```

The [Chromium fixture](../scripts/render-selective-otioz.mjs) uses
44.1 and 48 kHz sources, an independent cut overlapping an echo, a
panned strip and a ducked bus with a send. Clip.1 uses loaded sources
and Clip.2 uses linked inputs. Compare 66,000 stereo frames per return
against the pre-export streaming mix, including a 6,000-frame tail.
Peak absolute error was 1.49 × 10⁻⁸ in both returns. OpenTimelineIO
0.18.1 and Python separately check mute, references, duration, CRCs,
handle impulses and WAV lengths. The [production UI check](../scripts/browser_selective.py)
opens a Float32 impulse project at 375 px in English and German. It
checks fresh recording approval, the report, mute flags and all 25,200
stereo frames of the downloaded WAV against two exact impulses, one
after the trim. Test a receiving editor's treatment
of muted tracks and metadata before relying on it for a session.

**IX-09d.4 · [Selective AAF](DELIVERY.md#render-affected-audio-for-aaf)**

The [planner](../src/lib/interchange/selectiveAaf.ts) places the processed
edit and dry cuts in separate AAFs. This avoids relying on a receiver's
handling of muted lanes. The [desktop writer](../aaf/src/package/selective.rs)
accepts sequential blocks of up to 1 MiB, checks the processing record,
rereads each WAV and reopens both compositions before publishing.

```sh
cargo build --locked --manifest-path aaf/Cargo.toml --example exchange --example selective
python3 scripts/verify-selective-aaf.py aaf/target/debug/examples/selective aaf/target/debug/examples/exchange
```

[Chromium and Rust replay](../scripts/verify-selective-aaf.py) exercised
two full recordings and three renders. pyaaf2 checked the compositions,
source links, aliases, levels and available handles. The returned mix
matched 66,000 stereo frames per case, including a 6,000-frame tail.
Peak absolute error was 1.49 × 10⁻⁸ with resident sources and separate
faders, and 2.24 × 10⁻⁸ with linked inputs and combined faders. Verify
desktop IPC, actual relinking, automation playback and the separate
editable edit in a receiving DAW before claiming workstation acceptance.

**IX-09d.5a–c · [Selective XML and loose OTIO](DELIVERY.md#render-affected-audio-for-xml-and-loose-otio)**

The [planner](../src/lib/interchange/selectivePortable.ts) reopens both
documents before consent. It compares clip occurrences by locator, clock,
start, offset and duration, checking the processed levels as well. The
[desktop writer](../aaf/src/package/selective/text.rs) binds only XML
media locators to the destination. Loose OTIO keeps relative links. It
checks the referenced WAV sets and render history, verifies padding is
zero, rereads each WAV with SHA-256 and checks both documents and the
sidecar byte for byte. Only a successful final rename publishes the folder.

**IX-09e.1 · Static faders in selective XML.** A supported product of
track volume and clip gain becomes a scalar clip control in the processed
timeline. The processing record lists the original `foldedFaders` by
one-based logical output lane, before physical stereo expansion. A rendered
voice starts at unity here because it already includes its own clip gain.
An unsupported product requires the full strip. The ordinary cut exporter
and unprocessed XML keep their existing mappings. Automated tracks render
by default.

The [test](../scripts/verify-selective-portable.py) used two full recordings
at 44.1 and 48 kHz, eight original cuts, two clocks for one WAV, editable
gain, an automated track, a bus, ducking and a 6,000-sample echo. Both XML
returns used five renders. Both loose OTIO returns used six. The test
checked the published WAVs and compared every sample after Apply in
Chromium. A separate parser checked FCPXML with rational arithmetic.
OpenTimelineIO read xmeml and both OTIO schemas. See the [recorded
measurements](evidence/selective-portable.json).

| Return | Input | Stereo frames | Max absolute sample error |
| --- | --- | ---: | ---: |
| FCPXML 1.10 | Linked | 67,200 | 2.98 × 10⁻⁸ |
| xmeml v5 | Resident | 67,200 | 2.98 × 10⁻⁸ |
| OTIO Clip.1 | Resident | 65,520 | 2.98 × 10⁻⁸ |
| OTIO Clip.2 | Linked | 65,520 | 2.98 × 10⁻⁸ |

The final 1,680 XML frames were silent. FCPXML extended the storyline.
xmeml extended the affected WAVs and recorded the extra `paddingFrames`
separately from the actual `length` and `tailFrames`. No commercial application
was involved. The production UI check uses a simulated folder picker and
IPC with the real Rust queue, in English and German at 375 px.

```sh
cargo build --locked --manifest-path aaf/Cargo.toml --example selective --example exchange --example portable
python3 scripts/verify-selective-portable.py aaf/target/debug/examples/selective
npm run build
AAF_EXCHANGE_NATIVE=aaf/target/debug/examples/exchange python3 scripts/verify-exchange-browser.py
```

To create a workstation comparison set, add `--examples /path/to/new-folder`
to the selective portable command. Each subfolder includes `Reference.wav`,
the pre-export 48 kHz stereo mix in PCM32 with the expected end silence.
Re-export only Timeline from the other editor at the same rate and extent,
without normalization. Run `python3 scripts/compare-levels.py Reference.wav returned.wav`
with the appropriate file paths. Record the application version, pan law,
channel layout, sample-rate conversion, dither and any reported differences.
The test signals include full-scale impulses in the unused source handles.

**IX-09e.2 · [Editable XML gain automation](DELIVERY.md#editable-xml-gain-automation)**

The [planner](../src/lib/interchange/selectiveOtioz.ts) tests every
independent voice, including padded tails, before committing to editable
keys for a track. The [projection](../src/lib/interchange/xmlGain.ts)
evaluates the gain envelope at the visible in and out points. A step on
the exclusive out point takes effect on the next cut. Rendered voice
gain starts at unity. Unsupported strips and routed groups keep their
existing render path. The processing record retains the original point
clocks, amplitudes and outgoing step or linear segment types.

FCPXML writes explicitly linear dB keys with source time, separate
compatible fades and a one-sample guard for jumps. To limit the impact of
different interpolation laws, subdivide until
`max(a, b) × ln²(b / a) / 8 ≤ 0.00001` or the keys occupy consecutive
samples. This is the linear interpolation error bound for the exponential
on that interval. CrispAudio interpolates the decoded amplitudes. FCP 7
XML uses the source frame offset in `when`, requires matching stereo keys,
and represents a jump with a through edit. A requested split on a linked
clip or between samples of the original recording falls back to a stem. No key rounds to a neighboring frame.

The cap is 10,000 keys per projected clip and 20,000 logical keys and
2,000 extra splits per export. The normal document, track and link limits
still apply. Reopening before publication compares every clock, level,
fade and key in the processed edit. Import isolates adjacent keyed clips
on independent tracks. A keyed pair with no renders must reference
identical media sets. The native writer checks the exact physical key
count after xmeml stereo expansion and rejects keys in the dry XML.

| Editable timeline | WAVs | Logical / physical keys | Fallback tracks | Peak absolute stereo error |
| --- | ---: | ---: | --- | ---: |
| FCPXML 1.10 | 8 | 267 / 267 | 10 | 4.47 × 10⁻⁸ |
| xmeml v5 | 10 | 9 / 12 | 10, 11 | 4.47 × 10⁻⁸ |

Both 12-cut edits used the same 67,200-frame stereo reference. Check the
trimmed stereo ramp at 0.20 s, the jump inside the fade at sample 24,960
and the overlapping printed edges. A fractional-sample point requires
a stem in both. A point at 0.13 s stays editable only in FCPXML. The
independent XML check found less than 10⁻¹⁰ absolute gain error using
linear amplitude and at most 9.84 × 10⁻⁶ in a simulated FCPXML dB
interpolator. See [measurements](evidence/editable-gain.json). The
production UI exercise adds four transfers of one original stereo WAV
with no renders, changing approval in both languages.

Run the selective command above with `--examples` and compare the
`fcpxml-editable` and `xmeml-editable` folders separately. For FCPXML
syntax checks set `FCPXML_DTD_DIR` as described above. The existing
`verify-level-renders.py --native aaf/target/debug/examples/exchange`
also checks a step at 1.56 s inside a fade for both editable XML formats,
both AAF modes and both loose and packed OTIO schemas. Its ordinary XML
cases cover scalar levels. The 30 returns at three rates total 3,762,000
stereo frames. The largest sample error was 3.50 × 10⁻⁷.

Check the first silent frame at 0.88 s after the xmeml split. A duration
of 0.28 s can round up in Web Audio and leak the next source sample.
[TimelineEngine](../src/audio/engine/TimelineEngine.ts) now schedules a
stop at the exact context frame for same-rate, sample-aligned resident
clips, before processing their effect tails. Fractional trims and mixed
rates retain the original scheduling. Receiving applications still need
actual playback, edit and export checks.

**IX-09f.1 · [Editable FCPXML captions](DELIVERY.md#editable-fcpxml-captions)**

A caption's timeline start is the anchor's record position plus the
caption offset minus the anchor's source start. The exclusive end may
fall in another shot. The [reader](../src/lib/interchange/readFcpxml.ts)
checks both endpoints against the frame grid and orders the cues before
Apply. The [writer](../src/lib/interchange/writeFcpxml.ts) attaches each
cue once above the picture lanes and emits the local offset before markers.
Sequence timecode and source timecode remain independent.

The [Python checks](../scripts/test-fcpxml-captions.py) use exact fractions
to recover 24 cue ranges from six exports. Inputs span 1.9–1.11 at 25 fps
and 30000/1001 DF. All six inputs and six 1.10 exports passed their local
DTDs. Tests cover a nonzero gap clock, trimmed camera originals, Unicode
and multiline text, adjacent one-frame edits, the exclusive sequence end
and a copied bundle with a new media URL. The [production check](../scripts/browser_fcpxml.py)
uses Chromium at 375 px in English and German with simulated desktop file
selection and saves. It checks default omission, opt-in export and a
second import into a project with an existing caption lane.

**IX-09f.2 · Role selection and matching subtitle files**

The reader groups active cues by the exact role attribute, including
language subroles. It validates each group independently and caps the
aggregate count. With multiple groups the review has no default. Apply
discards every unselected group before publishing the project. The selected
label survives project reopen, flat XML and linked or copied bundles.
Reports carry counts only. The [sidecar writer](../src/lib/interchange/captionSidecars.ts)
uses the same reviewed projection as the XML. Each timestamp comes from
the absolute frame index on the sequence-relative clock. At 30000/1001,
frames 59 and 60 become 1,969 and 2,002 ms.

The fixture matrix adds six bilingual inputs with overlapping translations.
The 12 inputs and six outputs use the pinned local DTDs. The production
exercise switches roles, skips all and selects a translation before Apply.
It checks a one-frame DF cue, role omission from reports, literal text via
Chromium’s WebVTT reader and independent SRT and VTT saves.

```sh
python3 scripts/test-fcpxml-captions.py
python3 scripts/test-fcpxml-bundle.py
npm run build
python3 scripts/verify-exchange-browser.py
```

Set `FCPXML_DTD_DIR` as described above to include syntax validation.
Final Cut playback, caption language assignment and editor-exported
returns still need workstation testing.

**IX-09f.3 · Consistent subtitle delivery**

The editor, queue and transcript use the [same subtitle writer](../src/lib/subtitles.ts)
as the FCPXML review. Frame 12 at 24000/1001 fps rounds to 501 ms.
Clip a range before rounding endpoints and retain free-time edits. Test
both file formats with [range delivery](../tests/unit/lib/delivery.test.ts)
and [caption replacement](../tests/unit/components/GraphicControls.test.tsx).
Use WebVTT to preserve literal markup, including from a speech transcript.

**IX-09g.1–8 · [Picture speed, freeze frames and reverse in OTIO](OTIO_PICTURE_SPEED.md)**

One independent picture clip can consume a whole number of camera frames
at a constant speed from 0.25× through 4×. A trim or split can restart
the effect when both camera edges and both edit edges are whole frames.
IX-09g.4 checks the complete original and MP4 against the application-owned
[file name](../media/src/retime/picture_assets.rs) during editable review.
The original camera path, source clock, reel and full render settings are
part of that check. Reopening alone cannot authorize an editable return.
The default rendered export remains independent of the check.

IX-09g.5 accepts `FreezeFrame.1` with scalar zero for picture only.
The start of the source range identifies one complete camera frame.
The duration specifies the hold on the timeline. A trim changes this
duration and leaves the frame index intact. The original render request
records the effect and the full output count, even when a one-frame
slow-motion source would produce identical pixels. The reader checks
the freeze count as well as the total number of picture effects when
those counts are present in the returned document.

IX-09g.6 separates the camera position from the length of the effect.
Each cut may end as late as frame 216,000 exclusive. A cut can consume
or produce up to 3,600 frames on each clock. Charge each cut once for
the larger of those counts and separately for its end position in the
camera file. The limits are 14,400 and 432,000 frames respectively.
The [timestamp reader](../media/src/retime.rs) consumes FFprobe JSON
incrementally, tracks the first break in the frame sequence and compares
the interval against the exact camera time base. Cancellation takes
precedence over a partial JSON document.

IX-09g.7 introduced picture reverse at 1×. Unmarked negative scalars
require a source-range choice before media review: the first displayed
frame or the lowest frame of the selected interval. No choice is inferred
from bounds. Review displays the actual descending frame endpoints. The
internal interval remains ascending and each whole-frame trim is taken
from the corresponding end. Editable returns always name the first
displayed frame and record `picture_reverse_anchor` together with
`picture_reverse_clips` in timeline CrispAudio metadata. Missing, invalid
or inconsistent convention/count fields in a marked return are rejected.
See the [source-convention evidence](OTIO_PICTURE_SPEED.md#why-the-convention-is-explicit)
before interpreting third-party reverse edits.

IX-09g.8 extends reverse to the same 0.25×–4× magnitude range and exact
input/output frame ratios as forward speed. The source interval contains
`outputFrames × abs(speed)` camera frames. Canonical OTIO starts at its
highest included frame. The first displayed frame is that high frame;
the last is `high − floor((outputFrames − 1) × inputFrames / outputFrames)`.
Review and the saved report show those actual displayed endpoints. A fast
reverse can skip the lowest selected camera frame. Whole-frame trims and
splits preserve the phase only when their boundaries also land on whole
camera frames. Editable return rejects a partial repetition or stride;
the default rendered return remains available. Original-timing restoration
returns the selected ascending camera interval, including skipped frames.

Native reversal uses `trim,format=yuv420p,reverse` before the existing
timestamp mapping. The streamed probe checks constant frame dimensions
through the requested end. Charge each retained frame as four bytes per
pixel with width and height rounded up to 64, plus 4,096 bytes. The
256 MiB admission limit allows 32 input frames at 1920×1080 and eight at
3840×2160. Charge input before repetition or skipping: 32 input frames can
produce 128 frames at 0.25× or eight at 4×. It is not a process memory limit. Existing forward and freeze
serialization and render arguments are preserved. Reverse direction is
part of the existing request digest, including a one-frame interval where
the pixels would otherwise be indistinguishable.

The [synchronization test](../scripts/verify-otio-picture-speed.py)
compares 1,704 decoded H.264 frames, their timestamps and 136 independent
48 kHz pulse positions across 24, 25, 30, 50, 60, 24000/1001, 30000/1001
and 60000/1001 fps. It exercises ten forward speeds, six reverse speeds
and one freeze per frame rate, with gaps covering each possible fractional
sample position at the last two rates. Camera frame 7,455 stays visible
throughout an eight-frame hold and its three-frame trim. A separate
microphone clip continues at normal speed. OpenTimelineIO 0.18.1 reads
48 returns across Clip.1 and Clip.2: full, asymmetrically trimmed and
split projects, each saved and reopened before export. The measured Web
Audio channel must match byte for byte. Each trial rejects a mismatched
camera clock. Both unmarked reverse conventions must normalize to the
same camera interval after an explicit choice; initial imports alternate
between them. Every returned document must record the first displayed
frame and exact reverse count. Reverse cases cover 0.25×, 0.5×, 0.75×,
1×, 1.5× and 4×, preserving the original repeated or skipped frame phase
through aligned trims and splits. The separate microphone stays at its
original sample position. This uses the compiled media CLI and Chromium
with simulated desktop calls. Verify playback separately in receiving editors.

The [native limit test](../scripts/verify-otio-picture-limits.py)
compared 132,030 decoded frame numbers and timestamps across 91 renders
with FFmpeg 7.1.6.
These included 25 moving cuts ending on camera frame 3,599 and 15 holds
on the first, an interior and the last camera frame. The longest hold
lasted 3,600 frames. A longer 60000/1001 fps source tested a
3,600-to-3,557 frame cut and an eleven-frame hold ending at the
216,000-frame boundary. Reverse cases cover normal speed, slow and fast
extremes, 0.75×, 1.5× and a 3,599-to-3,557 ratio. Four late reverse cuts
cover 3,600-to-3,600, 3,600-to-900, 900-to-3,600 and 3,599-to-3,557
frames. Invalid rates, nonintegral ratios, reversed freezes and over-limit
input, output or scan windows left no output. A one-tick displacement at
frame 3,700 blocked cuts ending on
or beyond the bad timestamp and allowed a cut ending before it.
Five more one-frame sources passed at
their own rate. The CLI refused all five mismatches without creating
an output file. A 1920×1080 camera accepted 32 input frames at 0.25×, 1×
and 4× and rejected 33 input frames at 1× and 3× without output. Its
forward cut still passed. Native Rust decoding tests also checked 56
small reverse renders at all eight rates, including a 5-to-7 ratio.
Both Python checks run in the Media CLI job.

**Further mappings**

- Add transitions, automation, opacity, transforms, speed ramps, larger reverse intervals,
  parallel caption tracks, styling, titles, multicam choices and nested
  sequences by format. Preserve editable parameters where possible. Offer
  selective rendering and audio stems for other features.
- **Done when** rendered frames and audio agree with references at boundaries.
  Every unsupported feature is visible in the review and saved report.

### IX-10 — Resolve and experimental native writing

- Study read-only Resolve `.drt` timelines and `.drp` projects, including Fairlight
  clips, buses, fades and markers. Treat `.dra` as a separate archive. Keep
  project databases untouched. Evaluate native Premiere/Resolve writing only
  after provenance, licence, version and actual render review. Write new copies.
- **Done when** each tested version has documented supported fields, failure
  cases and visible/audible results. Record a go/no-go decision for each writer.
  Investigate REAPER RPP and Blender VSE separately for both directions.

### IX-11 — Application integration

- Explore optional Premiere UXP export via ProjectConverter for OTIO/XML from
  26.2 and AAF from 26.3. Evaluate official Resolve scripting separately. Keep
  ordinary files available. Expose inspection and conversion to the CLI where
  supported and qualify web/WASM capabilities without runtime subprocesses.
- **Done when** users can send a sequence, review the result and return it with
  explicit consent, including when integration is missing or access is denied.

### IX-12 — External acceptance

- Publish format × direction × application/build × platform × feature results.
  Separate parser tests, independent reader verification, actual application
  import, rendered picture and audible sync. Test one-way and return paths.
- **Done when** the supported profiles have frame-exact cuts, sample-exact audio
  where representable, declared rounding elsewhere, correct layering and
  timecode, and two-hour drift checks. Verify offline media, Unicode paths, stale
  reviews, cancellation, Undo/Redo, save/reopen and untouched originals.
- Exercise English/German, keyboard, accessible controls and touch. Show the
  affected sequence, track, item and reason for each loss. Keep unverified
  applications labelled as such. Never infer compatibility from parsing alone.

## Licensing and provenance

CrispAudio remains MIT. MIT, BSD, Apache-2.0 and **MPL-2.0** components are
acceptable. MPL is file-level copyleft. Preserve notices, keep covered files
and their modifications under MPL, make corresponding covered source available
and tell binary recipients how to obtain it. Keep independent MIT files separate.
See [MPL §§3.1–3.4](https://www.mozilla.org/en-US/MPL/2.0/) and the
[Mozilla FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/). Exclude NC, GPL, AGPL
and LGPL dependencies from the bundled interchange path. Review optional codecs,
patents, tools, SDK terms, assets and trademarks independently. An external
[FFmpeg](https://ffmpeg.org/legal.html) install stays optional.

Prefer documented formats, authorised use and original fixtures. Cite the origin
of every adapter, including ported code. Do not copy vendor code, manuals, DTDs,
templates, icons or media without redistribution rights. Avoid protected access
mechanisms and confidential information. Use product names factually for
compatibility without suggesting endorsement. Review applicable agreements before
native analysis. This is engineering guidance for Germany/EU, not legal clearance.

- [CJEU C-406/10, SAS Institute, paras 39–46](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62010CJ0406)
  distinguishes functional formats from software expression. Paragraph 45
  reserves separate copyright in qualifying original works.
- [UrhG §69a](https://www.gesetze-im-internet.de/urhg/__69a.html),
  [§69d(3)](https://www.gesetze-im-internet.de/urhg/__69d.html),
  [§69e](https://www.gesetze-im-internet.de/urhg/__69e.html) and
  [§69g](https://www.gesetze-im-internet.de/urhg/__69g.html) distinguish lawful
  observation from narrowly constrained decompilation and mandatory exceptions.
  Check [GeschGehG §3](https://www.gesetze-im-internet.de/geschgehg/__3.html),
  [MarkenG §23](https://www.gesetze-im-internet.de/markeng/__23.html) and
  [Adobe terms §17](https://www.adobe.com/de/legal/terms.html), including its
  information request provision before interoperability decompilation.
  No decompilation is planned.

## Reference implementations and evidence

| Source | What to evaluate |
| --- | --- |
| [Adobe release notes](https://helpx.adobe.com/premiere/desktop/whats-new/release-notes.html), [ProjectConverter](https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/projectconverter), [Resolve 18.5 guide p. 10](https://documents.blackmagicdesign.com/SupportNotes/DaVinci_Resolve_18.5_New_Features_Guide.pdf#page=10) | Official OTIO paths. Blackmagic distinguishes DRT exchange between Resolve installations from OTIO exchange across applications. |
| [Adobe XML](https://helpx.adobe.com/premiere/desktop/organize-media/import-files/migrate-from-final-cut-pro-x.html), [Apple FCPXML](https://developer.apple.com/documentation/professional-video-applications), [Adobe AAF](https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-aaf-files.html) | Dialects, bundles and vendor limits. |
| [Craft libraries](https://github.com/storytold/craft-libs) · MIT or Apache-2.0 | Inspect craft-timeline with only xml/otio, craft-time, craft-xml, craft-cfb, craft-prproj with its upstream MIT notice, and craft-aaf with its broader native audio dependency graph. |
| [OpenTimelineIO](https://github.com/AcademySoftwareFoundation/OpenTimelineIO) · Apache-2.0 | C++ core, opentime and Python bindings. Independent checks via separate [FCP7](https://github.com/OpenTimelineIO/otio-fcp-adapter), [FCPXML](https://github.com/OpenTimelineIO/otio-fcpx-xml-adapter), [EDL](https://github.com/OpenTimelineIO/otio-cmx3600-adapter) and [AAF](https://github.com/OpenTimelineIO/otio-aaf-adapter) adapters. Check version and effect limits individually. |
| [pyaaf2](https://github.com/markreidvfx/pyaaf2), [ChatOctopus/timeline](https://github.com/ChatOctopus/timeline) · MIT | Independent AAF reader/writer and TypeScript conversion comparison. Watch subframe rounding, Node-specific helpers and optional ffprobe. |
| [py-premiere](https://github.com/pouf/py-premiere), [drpkit](https://github.com/higuchiki/drpkit) · MIT | Native precedents, limited writing and Fairlight inspection. Treat templates separately. [DRP authoring notes](https://github.com/samuelgursky/davinci-resolve-mcp/blob/main/resolve-advanced/vendor/drp-format/README.md) show how a title may pass structural tests but render blank. |
| [FilmCraft](https://github.com/storytold/filmcraft), [SoundCraft](https://github.com/storytold/soundcraft) · MIT or Apache-2.0 | Study the [format matrix](https://github.com/storytold/filmcraft/blob/main/docs/file-format-parity.md), layered editing, picture sync, common commands and timecode. Review Symphonia under MPL-2.0 separately. Brand and asset terms differ. |
| [Uncut](https://github.com/blazejkustra/uncut), [MakeMyClip](https://github.com/MakeMyClip/editor) · MIT | Study user-facing loss reports, transcript-based J/L edits, XML output and caption sidecars. Exclude bundled or external media tools from source licence assumptions. |
