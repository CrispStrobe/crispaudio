# Independent AAF checks

Keep [craft-aaf and craft-cfb](https://github.com/storytold/craft-libs/tree/abe026fd33965b22c0b0a0ae1e3defbd3c3c53ce/crates/aaf)
in the [comparison program](../scripts/craft-aaf-probe/Cargo.toml). This gives
the [Python converter](../scripts/aaf_exchange.py) and the
[desktop implementation](../aaf/Cargo.toml) a separate binary reader and
writer. The existing OTIO AAF adapter uses the same pyaaf2 binary reader as
the converter.

## Editable gain

[IX-09b](DELIVERY.md#aaf-levels-and-fades) uses native AAF
`OperationGroup` wrappers with the Amplitude parameter as a linear
Rational. Mono Audio Gain applies to mono signals and Stereo Audio Gain
to interleaved stereo. The [writer](../aaf/src/gain/encode.rs) uses
`ConstantValue` for static settings and `VaryingValue` with linear
interpolation for ramps. Point time is the sample position divided by
operation length. A wrapper around the sequence includes all filler.
A clip envelope uses its own length. A separately muted ramp keeps
a unit envelope inside a zero-gain operation. These editable operations leave
the linked or embedded samples unchanged.

The [reader](../aaf/src/gain/decode.rs) checks dictionary IDs, reference
paths, types, operation nesting, lengths, channel layout and point order.
The dictionary is reproducible with `scripts/aaf-dictionary.py` and
pyaaf2 1.7.1. Its operation and interpolation definitions add no runtime
dependency. Stereo and nested operations go beyond the mono example in
[AMWA AS-01 §12.17](https://static.amwa.tv/as-01-aaf-edit-protocol-spec.pdf).
No Edit Protocol conformance or commercial DAW acceptance is claimed.

| Reader or exercise | Observed result |
| --- | --- |
| [pyaaf2 and OTIO AAF adapter](../scripts/test-aaf-levels.py) | Six native outputs, nine lanes and 54 clips. pyaaf2 resolved the graph and evaluated 4,347 sample gains. OTIO retained effect metadata. The tests also read a separately authored file, rejected seven unsupported edits and reopened an edited two-hour 96 kHz file. |
| [Portable collection](../scripts/test-portable.py) | After relocation the independently inspected AAFs retained clip gain, the one-sample fade, zero gain, the track fader and the adjacent points for a step. |
| [Chromium](../scripts/verify-level-renders.py) | Both separate and combined faders at 44.1, 48 and 96 kHz passed the stereo PCM check after native linked write, reopen and Apply. Peak error was below 0.000001 of full scale. |
| [LibAAF](https://github.com/agfline/LibAAF/tree/7925dff4026be06b4edfacdfe458887c2d6503ca) offline aaftool | For the three split-mono embedded files with combined faders, all 24 clip windows and extracted channel payloads matched. The probe reported all six muted clips and six automation lanes. It missed interleaved stereo processing and dropped the inner track automation when a separate fader was present. |
| Pinned Craft turnover reader | Accepted dry controls but rejected gain groups. Use the cuts-only option for this reader. |

The LibAAF probe was an isolated manual check outside the application
and CI. To repeat it on a generated `split-48000.aaf`, use
`aaftool --no-color --aaf-clips --show-automation --pos-format samples --verb 0 --extract-essences --extract-format wav --extract-path NEW_DIR split-48000.aaf`
with an empty output directory. Compare the extracted channels with
the source windows. Check actual DAW rendering separately. A reader
that ignores the mute will play the original audio.

## Reproduce

Use Python 3.12, Git and Rust 1.95 or newer. The first Cargo build fetches
the pinned Git revision and locked registry dependencies. The
[comparison script](../scripts/verify-craft-aaf.py) generates temporary,
speech-free media and removes it before the independent Craft reader runs.

```sh
python3 -m pip install pyaaf2==1.7.1
cargo build --locked --manifest-path aaf/Cargo.toml --example exchange
python3 scripts/test-embedded-aaf.py aaf/target/debug/examples/exchange
python3 scripts/test-aaf-levels.py aaf/target/debug/examples/exchange
python3 scripts/verify-craft-aaf.py --native aaf/target/debug/examples/exchange
```

Omit `--native` and its argument to run the Python and Craft checks alone.
The program builds outside the desktop dependency graph. Override
`CARGO_TARGET_DIR` to reuse a separate test cache and adjust the example
path accordingly. No DAW, user project or original media is needed.

## What the files demonstrate

| Direction | Evidence |
|---|---|
| Python → Craft | 12 cases combine 44.1 and 48 kHz, 24-bit mono and stereo WAV, and original links or consolidated files with zero or one second of handles. Each channel has a distinct 24-bit ramp. The samples in every linked file match the expected range byte for byte. The strict turnover reader matches track names and order, 30000/1001 drop-frame start, a two-hour gap plus one sample, one-sample source offset, gap and last edit, trailing filler, absolute escaped locators and both actual handle lengths. Moving one cut by one sample causes the expected source-offset mismatch. |
| Desktop Rust → Craft and Python | The same 12 cases pass after the native reader loads the Python composition and the native writer links explicitly selected media. Python generates the handle copies. Craft checks the rewritten timing and locators. Python reopens both AAFs offline and compares complete edit models, including file clocks, fractional frame tags, reel, clip names, bit depth and channel counts. |
| Native Rust packages → Craft | 20 additional cases cross 44.1 and 48 kHz, 24-bit mono and stereo and all five handle settings. Rust copies the PCM and writes the AAF. After the WAVs are removed, Craft resolves the recorded references within the composition. The test compares each complete captured sample window with the original ramp, checks offsets, file extents, gaps and ordered tracks, and matches the preview byte count. |
| Craft → Python and desktop Rust | Four independently authored linked PCMDescriptor files use 512-byte sectors for mono and 4096-byte sectors for stereo. Both offline readers match the expected names, drop-frame start, edit sample positions, durations, channels, sample rate and URL. Python also checks the 24-bit depth. The Craft writer reports rounding to whole edit units. The sound edits match exactly. |
| Native embedded → Craft Preview | 50 cases cover 44.1 and 48 kHz, each at all five handle lengths. At each rate the input is mono or stereo. Stereo uses keep, split, left-only and right-only modes. After removal of the originals, Craft reads each full PCM stream and separately requests its edit range. Both byte sequences match independent signed ramps. The comparison includes the two-hour gap, source offsets, one-sample cuts, silence, track order, rates, drop-frame clock and absent locator paths. |
| Craft embedded → native | Four files cover both rates and channel counts with 512-byte or 4096-byte sectors. The Rust extractor recreates WAVs whose complete PCM matches the ramp and returns the expected two source trims, original timing and clip names. |

The matrix covers **102 exchange cases** (48 linked and 54 embedded)
and a separate deliberate one-sample timing mismatch. The
[native fixture suite](../scripts/test-native-aaf.py) additionally compares
the Rust preview and files against the Python handle planner and copier.
At every handle setting it checks mixed 16-bit mono WAV and 24-bit stereo
AIFF, repeated uses, a one-sample EOF cut, both channels, fractional file
clocks, and reopens the composition after moving the folder. Parsing a
moved AAF does not establish successful media relinking in a DAW.

### Embedded PCM cross-checks

The [separate pyaaf2 suite](../scripts/test-embedded-aaf.py) verifies eight
embedded combinations of channels and handles, linked split WAVs, 24-bit
big-endian stereo crossing a 65,536-frame copy boundary and 32-bit mono.
It checks file origins, gaps, descriptor properties, raw bytes, RIFF padding
and extraction after removing originals. Deliberately altering one sample
on the right fails the independent byte comparison. A pyaaf2-authored
16-bit AAF reorders two identically named sources and repeats a cut source.
The native reader matches file IDs and generates numbered filenames.
Seven malformed cases fail before publication. Preview accepts exactly
8 GiB of PCM across 256 windows and rejects one more 32-bit sample.

### Streaming large sessions

**IX-06f.1 · Field audit.** The [native profile](../aaf/src/lib.rs)
requires each extracted stream to fit one WAV.

| Layer | Fields and bounds |
| --- | --- |
| AAF timeline | Nonnegative signed 64-bit sample positions and lengths, up to seven days at 8–384 kHz. Rate and gain-point fractions must fit signed 32-bit components. At most 128 tracks, 512 sources and 10,000 clips plus fillers combined. |
| Essence | Mono or stereo little-endian PCM16/24/32. The descriptor stores a 16-bit block alignment and 32-bit average byte rate. Checked 64-bit frame count × alignment must equal the stream byte length. RIFF requires `36 + bytes + (bytes % 2) ≤ 0xffffffff`. Larger windows use RF64 on extraction. |
| Storage | 8 GiB aggregate PCM and 80 MiB additional container allowance. Linked AAF and the initial graph each have a 64 MiB cap. Readback allows 128 KiB per metadata stream, 32 MiB of graph reads and an 8 MiB serialized edit. |
| CFB v4 | 4,096-byte sectors, 32-bit sector IDs and 64-bit file offsets. Sector `s` starts at `(s + 1) × 4096`. Directory entries store the start ID at byte 116 and the 64-bit length at 120. Each FAT sector holds 1,024 entries. The header holds 109 FAT references and each DIFAT extension another 1,023 plus its next ID. |

**IX-06f.2 · Publication.** The [allocator](../aaf/src/compound.rs)
leaves directories and streams below 4,096 bytes to cfb. It counts the
allocation tables themselves, checks the final extent against free space
and streams regular PCM into a private file. Sector 524,286 covers the
[MS-CFB §2.8 lock range](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cfb/947df128-1f4a-4c02-b6ed-6d1d0c04c02f).
The writer reserves bytes `0x7ffff000–0x7fffffff`, zeroes the sector
and marks it `ENDOFCHAIN`.
Files extending into that sector require a v4 layout with exact table
counts, disjoint regular chains and an unreferenced zeroed lock sector.
The writer syncs, reopens by SourceMob ID and compares each source window
byte for byte before the single no-replace rename.

**IX-06f.3 · Independent readback.** The Linux fixtures used 48 kHz
stereo PCM32 and mono PCM24, with an additional mono PCM16 recording
at the aggregate limit. They included one-second handles, a cut starting at
sample 2,147,483,665 and a 30000/1001 drop-frame clock. After removal of
the inputs and relocation of the AAF, [raw CFB traversal](../scripts/check_aaf_cfb.py),
pyaaf2 1.7.1 and Craft Preview matched every full PCM hash. The two AAF
readers also checked timing and descriptors. Linux limited each native
and Craft child to 128 MiB of address space. Python ran separately.

| Fixture | PCM bytes | Closed AAF bytes | FAT / DIFAT sectors | Write and verify | WAV extraction and hash |
| --- | ---: | ---: | ---: | ---: | ---: |
| One stream above 2 GiB | 2,148,927,739 | 2,151,440,384 | 513 / 1 | 7.136 s | 11.035 s |
| Both streams above 2 GiB | 4,294,971,397 | 4,299,587,584 | 1,026 / 1 | 13.797 s | 15.222 s |
| Stereo payload of 4,294,967,240 bytes | 4,831,838,165 | 4,836,982,784 | 1,154 / 2 | 17.756 s | Skipped |
| Exact 8 GiB aggregate | 8,589,934,592 | 8,598,761,472 | 2,051 / 2 | 28.151 s | Skipped |

The three largest runs and the linked rerun of the first case rejected a bad lock marker, an incoming pointer,
nonzero lock contents, duplicate FAT references and a missing DIFAT
extension. Independent hashes caught substituted PCM. The [8 GiB
allocation test](../aaf/src/compound/tests.rs) uses implicit zero sectors.
The table records the original measurements.

**IX-06f.5 · Full 8 GiB extraction and linked reopen.** The [12 December CI
run](https://github.com/CrispStrobe/crispaudio/actions/runs/48952198327/job/150561822938#step:14:1)
on `efbcb68` completed `--eight-gib --link`. The extracted WAVs matched
all three source PCM hashes. Chromium scanned
8,589,934,592 PCM bytes in slices no larger than 1 MiB, applied three tracks
and reopened the 2,734-character linked project. Extraction, hashing and
browser checks together took 144.742 s. The six negative controls passed.
[Recorded measurements](evidence/large-selective-aaf.json) distinguish
this rerun from the earlier readback. Allow 17 GiB of temporary space.

**IX-06f.6 · One RF64 recording.** The [local run](evidence/embedded-rf64.json)
embedded 4,294,991,871 bytes of 48 kHz mono PCM24 in a 4,299,599,872-byte
AAF. The original was removed before direct CFB traversal, pyaaf2 and Craft
compared PCM hashes. Extraction restored the same samples in RF64, with
one pad byte outside the payload. Chromium read at most 393,216 bytes per
slice and reopened the 1,103-character linked project. To fit temporary
storage, a local wrapper reclaimed zero blocks after verification of each
output. Full file hashes matched before and after each operation.

On 12 December the [#82 CI job](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170#step:14:1)
verified both paths on the test merge of `fe003ff` into `5c6d91c`.
[Recorded results](evidence/large-aaf-pr82.json) match the earlier PCM
hashes for all four payloads. Chromium scanned every byte on both linked
reopens. The job reported 61.896 s for RF64 extraction and hashing including
the browser check, and 140.880 s for the [three-track run](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170#step:15:1).
These measurements apply to the hosted runner. Removable drives and
desktop file permissions still require separate checks.

**IX-06f.7 · Reselect linked originals.** The same test rejected an
incorrect RF64 length, data size or frame count. Changing only one sample
outside the exported windows passed header preview and stopped Save before
publication. All ten negative controls passed. In the [browser exercise](../scripts/browser_aaf.py),
two renamed recordings produced four sample-exact cuts in English and German
with simulated desktop dialogs and the real native writer. Physical drive
interruptions, native picker permissions and workstation returns remain open.

**IX-06f.4 · Linked reopening.** During byte comparison the
[extractor](../aaf/src/package/extract.rs) can also compute
[v6 identities](../src/lib/pcmPeaks.ts) on raw PCM in 131,072-frame
blocks. Each run of up to 1,024 SHA-256 digests begins with the previous
run's hash when present. In a [Chromium rerun](../scripts/reopen-extracted-aaf.mjs)
the editor scanned 2,148,927,739 PCM bytes once on initial selection
in slices of at most 1 MiB. Apply and reopen preserved trims and both
recordings' first and last frames. The linked project used 1,937 JSON
characters. Reopening verifies the selected WAVs again. Linked playback
accepts up to 192 kHz and extraction needs room for complete WAVs.

Two further linked runs included native extraction of **4,294,971,397**
and **4,831,838,165** PCM bytes. The largest individual recording held
4,294,967,240 bytes. After a free-space refusal, these runs relocated
the closed AAF to a second volume as a sparse copy and checked the
whole-file SHA-256 before extraction. Chromium again read at most
1 MiB per slice and reopened both projects. See the [recorded hashes,
sector counts, browser measurements and selective render errors](evidence/large-selective-aaf.json).
The timings in the table above cover the initial runs only.

Run the [large checks](../scripts/verify-large-aaf.py) after installing
pyaaf2 as above. Allow 5 GiB of temporary space for the default and
9 GiB for the second run on a volume supporting sparse input files.
The last two checks need 5 and 9 GiB respectively. To include WAV
extraction, omit `--readers-only` and allow 10 and 17 GiB respectively.

```sh
cargo build --locked --release --manifest-path aaf/Cargo.toml --example exchange
cargo build --locked --release --manifest-path scripts/craft-aaf-probe/Cargo.toml --target-dir media/target-cli/craft-aaf
native=aaf/target/release/examples/exchange
craft=media/target-cli/craft-aaf/release/crispaudio-craft-qualification
python3 scripts/verify-large-aaf.py "$native" --craft "$craft"
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --four-gib
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --riff-boundary --readers-only
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --eight-gib --readers-only
```

For a smaller linked exercise, install the frontend dependencies with
`npm ci`, install Python Playwright and Chromium, then run
`python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --smoke --link`.
Remove `--smoke` to repeat the browser check on the large fixture.
Combine `--link` with `--four-gib` or `--riff-boundary` for the larger
returns. The [AAF guide](../aaf/README.md#reproduce-the-checks) includes
`--rf64 --link` for a single recording above 4 GiB and `--eight-gib --link`
for the aggregate limit. Use `--extract-temp-dir` with an existing directory on another
volume to keep the WAVs separate from the AAF.

Craft's seekable Preview provides embedded PCM ranges. Its strict turnover
reader remains the linked-file comparison. The pinned Craft writer uses
the explicit little-endian stream marker `L`, while pyaaf2 uses `U`.
CrispAudio reads both and writes `U`. Both independent readers accepted
CrispAudio output. Direct pyaaf2 1.7.1 access to a Craft-authored stream
failed on the marker, so the four embedded return cases use the native
extractor. No commercial DAW or OMF result follows from these checks.

## Library choice

- **craft-aaf 0.1.0** at the linked commit, MIT or Apache-2.0, has an
  [exact rational turnover reader](https://github.com/storytold/craft-libs/blob/abe026fd33965b22c0b0a0ae1e3defbd3c3c53ce/crates/aaf/src/aaf/turnover.rs).
  It supports linked WAVE and PCM descriptors. A linked AIFF fixture was
  rejected as an unsupported descriptor. It leaves WAVE channel count
  unknown and does not expose the file source timecode or reel. Its
  general reader returned mono, 16-bit and no file timecode for these
  24-bit WAVE descriptors, including stereo inputs, with an empty report.
  The script pins this limitation so a future upgrade prompts review.
  Rely on validated descriptor summaries or explicitly selected media for
  channel layout and bit depth.
- **craft-cfb** builds without normal dependencies. Using craft-aaf also
  pulls in craft-audio with native decoders, craft-media, craft-xml,
  craft-time and craft-timeline. The upstream workspace declares Rust 1.95.
  CrispAudio's desktop manifest currently declares 1.77.2.
- **[cfb 0.14.0](https://docs.rs/crate/cfb/0.14.0)**, MIT, already appears in
  the desktop lockfile and declares Rust 1.74. It handles compound storage.
  The standalone Rust crate targets 1.88, the minimum declared by the
  already locked time 0.3.47 dependency. Test with stable Rust.
  CrispAudio supplies the AAF graph, source-clock policy and PCM validation.
  The separate Craft program exercises a different compound-file implementation.

These checks cover binary structure and timeline values. Listening, DAW track
editability, moved-package relinking, vendor timecode interpretation and AAF
Edit Protocol acceptance still need real application sessions. The strict
Craft turnover check does not cover AIFF, embedded media or OMF.


## Dictionary and provenance

The [dictionary](../aaf/dictionary.aaf) is empty structured storage generated
by [a maintainer script](../scripts/aaf-dictionary.py) using pyaaf2 1.7.1
with extensions disabled. It contains standard definitions and identification
metadata, no compositions or essence. CI regenerates it and compares its
bytes with the committed file. The native writer creates the composition,
masters, sources, descriptors, locators or essence streams, slots, edit items and generation
identifiers at export time. It uses no Python at runtime. The checkout includes
the [pyaaf2 notice](../aaf/LICENSE-pyaaf2) and [cfb notice](../aaf/LICENSE-cfb)
under `aaf/`. Craft stays in the separate test program.
