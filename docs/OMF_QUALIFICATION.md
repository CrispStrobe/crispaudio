# OMF 2 fixture checks

IX-06g.1 tests one OMF 2 writer with synthetic edits. The application has
no OMF import or export yet. Use [desktop AAF](DELIVERY.md#embedded-pcm-and-split-mono)
for the supported sound exchange workflow.

## Reproduce the checks

Use Python 3.12 and Rust 1.95 or newer. The [test program](../scripts/craft-aaf-probe/Cargo.toml)
uses the same [pinned Craft revision](https://github.com/storytold/craft-libs/tree/abe026fd33965b22c0b0a0ae1e3defbd3c3c53ce/crates/aaf)
as the [AAF comparisons](AAF_LIBRARY_EVALUATION.md). Craft is dual licensed
under MIT or Apache-2.0 and stays outside the application dependency graph.
Run from the repository root with a new output directory.

```sh
cargo build --release --locked --manifest-path scripts/craft-aaf-probe/Cargo.toml --target-dir media/target-cli/craft-aaf
python3 scripts/verify-omf.py media/target-cli/craft-aaf/release/crispaudio-craft-qualification --output OmfChecks
```

Omit `--output OmfChecks` to discard the files after verification. CI uses
the debug probe built for the AAF cross-reader checks.

## Evidence and limits

The Rust probe authors a new composition and constructs signed 24-bit ramps.
The [Python reader](../scripts/verify-omf.py) uses only the standard library.
It decodes the Bento table of contents, resolves property names and follows
references from the header through the composition, timecode, sound slots,
master and file sources. It checks file descriptors, embedded media IDs,
WAV summaries, complete PCM and edited ranges against its own recipe.
For linked files it compares the path and encoded URL without opening them.

| Check | Local result |
| --- | --- |
| Linked and embedded, mono and stereo, 44.1 and 48 kHz | 8 files, 16 sample-accurate cuts |
| Embedded WAVE data | All 2,486,700 PCM bytes matched |
| Deliberately altered copies | 44 detected, including changes to offsets, lengths, IDs, locators, table bounds and a sample outside both cuts |

The reader handles only this writer's small, big-endian files with a single
table buffer and unfragmented values. It assumes known test data. Do not
use it for incoming projects. A second writer, independent workstation
returns, channel mapping, fades, handles, large files and general OMF
conformance remain open.

## Compare a workstation import

1. Use a new session at the folder's sample rate and channel count.
   Import `Embedded.omf` without the source WAV present. In a separate
   session import `Linked.omf` and manually relink the intentionally
   offline `/Offline/Mikro Ü%.wav` to its sibling WAV.
2. Check composition **Rust**, track **Rückweg**, 30000/1001 drop-frame
   timecode and start frame 107,892 (one hour). The timecode duration
   rounds to 30 frames. The sound slot is shorter by about 0.546 ms at
   44.1 kHz or 0.583 ms at 48 kHz. Keep its precise sample length.
3. With zero-based sample positions, expect 17 silent sample frames,
   a cut starting at source frame 1 for one second plus one sample frame,
   a one-sample gap and the last sample frame of the three-second original.
   Stereo right is the negative of left. Verify that the cuts are editable.
4. Export exactly 44,120 or 48,020 sample frames at unity, with no
   dither, normalization, resampling or padding. Compare the PCM with
   `Reference.wav`. For stereo, run the command below with both files
   in the working directory and the path to the repository script adjusted
   as needed. For mono compare the decoded single channel directly.

```sh
python3 scripts/compare-levels.py Reference.wav Return.wav --tolerance 0
```

Record workstation, version, OS, relink steps, any channel split, first
differing sample and returned document. A passing file check alone cannot
establish workstation support.
