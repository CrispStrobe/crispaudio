# Constant picture speed in OTIO

The first picture profile (IX-09g.1) accepts one enabled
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
   project, trimming a derivative or changing its speed, use the default
   rendered export. Check picture and sound together in the receiving
   editor. Third-party interpretation remains unverified.

## Boundaries

- Use 1×, 2×, 3× or 4× at matching integer 24, 25 or 30 fps for camera,
  sequence and project. Supply an external reference with an available
  range. Source trim, record position and output length must be whole
  frames. Sequence and source timecode origins remain independent.
- Start the first video stream at zero and use constant frame timestamps.
  The FFmpeg path checks source timestamps from frame zero through the
  exclusive end of the edit. Stay within the first 3,600 frames per source
  window and 14,400 frames summed across all checked prefixes, including
  repeated use. The frame size limit is 16,384,000 pixels. The 64 speed
  clips per document include both audio and picture.
- Links, stacked effects, transitions, reverse, freeze, fractional speed,
  slow motion and mixed-rate picture speed are outside this profile.
  A separate audio effect is needed to retime sound. Camera audio is
  never extracted by the picture job.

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
frame `i`, the expected source frame is `offset + speed × i`. Dividing
timestamps in that source clock before selecting frames can pick the
last frame of each stride and shift the image. The strict native path
selects decoded frame indices and assigns fresh output timestamps. The
test decodes every selected number after H.264 encoding, checks the
corresponding PCM peak and silent gap, and rejects a camera with the
wrong clock. Browser renders before and after both OTIO returns must
agree byte for byte on the measured channel. The test uses a simulated
desktop bridge and the compiled CLI. Native file access, physical
playback and commercial editor returns still need separate checks.
