# CrispAudio PCM AAF

For the desktop controls, see [Delivery](../docs/DELIVERY.md#linked-pcm-aaf).
This Rust crate reads and writes a flat audio composition with sample-frame
timing. It never follows a locator from an imported AAF. Select the source
recordings explicitly or extract the embedded audio to a new directory.

## Choosing what to send

| Mode | What travels | What the recipient needs |
| --- | --- | --- |
| Linked AAF | A small edit with file paths | The original WAV or AIFF recordings, relinked if moved |
| Trimmed WAVs | A linked AAF and one numbered WAV per cut or channel | The entire folder and a relink after a move |
| Embedded AAF | A single `edit.aaf` containing the chosen windows | A reader that supports the file size and embedded PCM |
| [Selective delivery](../docs/DELIVERY.md#render-affected-audio-for-aaf) | Two edits with shared originals and rendered tracks | The entire folder. Listen to one edit at a time |

For the trimmed and embedded modes, handles add up to 1, 2, 5 or 10 seconds
at either end, bounded by the recording. Choose **0 s** to exclude unused
audio. Names and reel labels still travel. Selective delivery includes
complete recordings, even if a clip uses only a few seconds.

## One recording over 4 GiB

[Embedded delivery](../docs/DELIVERY.md#embedded-pcm-and-split-mono)
allows **8 GiB of PCM in total**. Repeated cuts and handles count toward
the limit. After a stereo split there can be up to 128 tracks and 512 cuts.

- The native profile accepts mono or stereo signed integer PCM at 16, 24
  or 32 bits and 8–384 kHz. Linked editor playback supports 8–192 kHz.
- The [RF64 reader](src/pcm.rs) expects a leading 28-byte `ds64` payload
  with exact file, data and sample-frame counts, an empty size table and
  one `data` chunk. RF64 file and data length fields use `0xffffffff`.
- Only packed little-endian samples go into the AAF `EssenceData` stream.
  The [extractor](src/package/extract.rs) writes RIFF when the complete
  window, header and odd-byte padding fit. Larger windows use RF64 with
  the same `.wav` extension. This also lets a short cut from RF64 come
  back as RIFF. Linked AAF, copied WAVs and selective delivery retain
  their existing RIFF limits for WAV files.

For an entire recording linked without a path, reselect the WAV or RF64
original to export an embedded AAF. Preview checks headers. Save recomputes
the [project fingerprint](../src/lib/pcmPeaks.ts) over the full recording
before staging any output. A renamed file can match. One changed sample
outside the cut will stop export. This workflow excludes floating-point
recordings and audio inside OTIOZ archives.

## Reproduce the checks

Run from the repository root on Linux with stable Rust, Node.js and a
Python 3.12 virtual environment. The Craft probe needs Rust 1.95 or later.
The small test exercises both independent readers, native extraction,
linked import and project reopen in Chromium.

```sh
cargo test --locked --manifest-path aaf/Cargo.toml
cargo build --locked --release --manifest-path aaf/Cargo.toml --example exchange
cargo build --locked --release --manifest-path scripts/craft-aaf-probe/Cargo.toml --target-dir media/target-cli/craft-aaf
npm ci
python3 -m pip install pyaaf2==1.7.1 opentimelineio==0.18.1 playwright==1.62.0
python3 -m playwright install chromium --only-shell
native=aaf/target/release/examples/exchange
craft=media/target-cli/craft-aaf/release/crispaudio-craft-qualification
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --smoke --link
```

Use a temporary volume that supports sparse input files. Run one case at
a time. Allow 9 GiB for a single RF64 recording and 17 GiB for the full
three-recording case. Use `--temp-dir` to select a volume.

```sh
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --rf64 --link
python3 scripts/verify-large-aaf.py "$native" --craft "$craft" --eight-gib --link
```

The [single-take run](../docs/evidence/embedded-rf64.json) matched all
4,294,991,871 bytes of mono PCM24 through raw sector traversal, pyaaf2,
Craft and extraction. The [hosted rerun](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170#step:14:1)
verified the same payload and [reopened the full 8 GiB session](https://github.com/CrispStrobe/crispaudio/actions/runs/48968231804/job/150612832170#step:15:1).
See [large-session verification](../docs/AAF_LIBRARY_EVALUATION.md#streaming-large-sessions)
for the allocation checks and independent reader versions. Check the
receiving workstation with a representative file before delivery. The
automated tests cannot confirm its file-size or channel-mapping behavior.
