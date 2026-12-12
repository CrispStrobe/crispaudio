# Constant picture speed in OTIO

The picture profile (IX-09g.1–2) accepts one enabled
`LinearTimeWarp.1` per independent picture clip in loose OTIO Clip.1 and
Clip.2 documents. Use the desktop app with the optional FFmpeg backend.
On macOS, this profile requires explicit FFmpeg configuration. Apple-only
mode, browser and iOS do not render these picture copies.

## Import and return

1. Choose an OTIO edit. Check each source offset, speed, input and output
   frame count. Use the original camera file at the stated rate. A
   document URL can match an already loaded file. It never grants access
   to a new file.
2. Enable rendering and add the tracks. The project keeps the camera
   original and a silent H.264 MP4 for each speed edit. Audio follows its
   own cuts and effects. To skip picture in a mixed edit, select audio
   only. Cancel or failure leaves the active timeline unchanged. Previously
   finished MP4 derivatives can remain in desktop application storage.
3. Play the default exported files at normal speed. Replacing a rendered
   MP4 with the original camera file would change the frames shown.
4. For an editable return during the same session, choose either loose OTIO
   version and enable **Export original picture and sound with editable
   OTIO speed effects**. This references the original camera files. It
   checks the session's source identities, paths and ranges. File contents
   replaced externally at the same path are not detected. Retimed audio
   also has to pass its existing PCM replay check. After reopening the
   project, relinking a camera or changing the speed, use the default
   rendered export. Check picture and sound together in the receiving
   editor. Third-party interpretation remains unverified.

## Trim or split a speed clip

The MP4 repeats or skips camera frames. It uses the frame active at the
start of each output frame. There is no motion interpolation. To keep an
editable effect, place the cut on a whole frame in both the MP4 and the
original. Otherwise use the rendered export to keep exactly what you see.

| Speed | Output frames to trim at a time | Camera frames removed |
| --- | ---: | ---: |
| 0.25× | 4 | 1 |
| 0.5× | 2 | 1 |
| 0.75× | 4 | 3 |
| 1.5× | 2 | 3 |
| 2× | 1 | 2 |

For example, at half speed, output frames 0 and 1 both show camera
frame 0. Starting the new cut at output frame 1 leaves only one copy
of that image. Restarting a half-speed effect at camera frame 0 would
play it twice and shift the rest of the cut.

## Boundaries

- Use a constant speed from 0.25× through 4×. Camera, sequence and project
  must all run at the same 24, 25 or 30 fps. Supply an external reference
  with an available range. Use whole frames for source trim, record
  position and output length. The speed must equal the camera frame count
  divided by the output frame count. Sequence and source timecode origins
  remain independent.
- Start the first video stream at zero and use constant frame timestamps.
  FFmpeg checks timestamps from frame zero up to the exclusive end of
  each camera range. The camera range must lie within the first 3,600
  frames. Each MP4 may contain up to 3,600 frames.
- For each cut, count the larger of the checked camera prefix and the
  output length. These counts may total up to 14,400 frames per edit,
  including repeated use. The frame size limit is 16,384,000 pixels.
  The 64 speed clips per document include both audio and picture.
- Links, stacked effects, transitions, reverse, freeze, variable speed
  and mixed frame rates are outside this profile. Apply a separate audio
  effect to retime sound. The picture job never extracts camera audio.

## Repeat the synchronization check

Install the usual interchange dependencies, OpenTimelineIO 0.18.1,
Playwright Chromium and FFmpeg with FFprobe, FFV1 and libx264. From the
repository root run

```sh
npm ci
cargo build --locked --manifest-path media/Cargo.toml
python3 scripts/verify-otio-picture-speed.py media/target/debug/crispaudio --output PictureChecks
```

The [check](../scripts/verify-otio-picture-speed.py) generates frame-number
slates on a coarse AVI clock and stereo impulses at 48 kHz. For output
frame `i`, the expected source frame is
`offset + floor(i × inputFrames / outputFrames)`. The native path
assigns each camera frame an exact timestamp and rounds its start up
to the next output boundary. This avoids skipping the first frame of a
stride on a coarse source clock. The test decodes every number after
H.264 encoding, checks each timestamp, compares the PCM peaks and silent
gaps and rejects a camera with the wrong clock. It reopens each schema
before and after a two-sided 1.5× trim and a quarter-speed trim to a
single camera frame at the end of the file. The measured channel must
match byte for byte across all returns. The test uses a simulated desktop
bridge and the compiled CLI. Native file access, physical
playback and commercial editor returns still need separate checks.
