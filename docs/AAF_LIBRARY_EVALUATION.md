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
a unit envelope inside a zero-gain operation. Processing never changes
the linked or embedded sample bytes.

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
1,984 MiB of audio and rejects one extra 32-bit sample.

### Streaming large sessions

The [writer](../aaf/src/write.rs) builds the bounded AAF graph in memory
and writes PCM directly into the staged compound file. It reopens the
composition, resolves the file source IDs and compares every byte against
a fresh read of the selected samples. The [extractor](../aaf/src/package/extract.rs)
checks the graph and stream lengths before writing WAVs, then reads the
streams again to compare the results. CFB allocation tables, the graph
and transfer buffers still consume memory. No full PCM payload is held.

The regular Python regression uses 72 MiB plus one 32-bit sample. On Linux
each native child runs under a 64 MiB address-space limit. For the optional
full-size run, allow at least 5 GiB free on a local volume and run
`python3 scripts/test-embedded-aaf.py aaf/target/debug/examples/exchange --max-stream`.
The source is removed before extraction. The script compares SHA-256 across
source PCM, independent pyaaf2 stream reads and the extracted WAV payload.

| Linux boundary check | Result |
| --- | --- |
| 48 kHz, 32-bit mono | 520,093,696 frames, 2,080,374,784 PCM bytes |
| Closed AAF | 2,082,803,712 bytes |
| Peak resident memory in one measured run | 15,400 KiB on write and 22,800 KiB on extraction |
| After relocation with the original removed | All three PCM hashes matched |

A larger experimental file crossed the CFB range-lock sector and produced a
pyaaf2 warning. The supported writer and reader cap the complete file at
2 GiB minus 4 KiB and the aggregate PCM at 1,984 MiB. Linked AAF keeps its
64 MiB limit. The full-size test exercises one long stream. Dense sessions,
physical drive interruptions and commercial workstation behavior still
need separate qualification.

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
