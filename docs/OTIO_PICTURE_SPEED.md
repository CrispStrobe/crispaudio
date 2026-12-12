# Picture speed, freeze frames and reverse in OTIO

The picture profile (IX-09g.1–8) accepts one enabled effect per
independent picture clip in loose OTIO Clip.1 and Clip.2 documents.
Use `LinearTimeWarp.1` for forward or reverse speed from 0.25× to 4×,
and `FreezeFrame.1` for a hold.
These effects require the desktop app with the optional FFmpeg backend.
On macOS, launch CrispAudio with `CRISPAUDIO_MEDIA_BACKEND=ffmpeg` and
make sure the app can run `ffmpeg` and `ffprobe`. The video export
selector applies only to exports. Apple-only mode, browser and iOS
do not render these picture copies.

## Match the clocks

Choose the same rate for the camera, OTIO sequence and project. Review
shows the familiar menu labels. The OTIO file and renderer use the
corresponding exact rates.

| Project menu (fps) | OTIO and camera rate | Samples per frame at 48 kHz |
| ---: | ---: | ---: |
| 23.976 | 24000/1001 | 2002 |
| 24 | 24 | 2000 |
| 25 | 25 | 1920 |
| 29.97 | 30000/1001 | 1601.6 |
| 30 | 30 | 1600 |
| 50 | 50 | 960 |
| 59.94 | 60000/1001 | 800.8 |
| 60 | 60 | 800 |

For example, at 29.97 fps, five picture frames span exactly 8,008
samples at 48 kHz. Rounding each frame to 1,602 samples would put
sound two samples late after just five frames. For independently cut
sound, round each absolute edit position to the nearest sample. Keep
both ends of each audio speed effect on whole samples before and
after the speed change. A file that uses the literal decimal rate
`29.97` has a different clock from `30000/1001` and is rejected.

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
4. For an editable return, including after saving and reopening the
   project, choose loose Clip.1 or Clip.2 and enable **Export original
   picture and sound with editable OTIO speed effects**. Wait for
   verification before saving. Keep all media unchanged until delivery.
   Check playback in the receiving editor. Third-party interpretation
   remains unverified.

## Verify an original after reopening

Keep the camera file and its CrispAudio MP4 in their original locations
on the same desktop. Each new MP4 name includes SHA-256 digests that
bind the camera path, duration, source timecode, drop-frame setting,
reel, render settings and contents of both files. Editable review
checks the entire camera file once per path, even for a short cut.
It also reads each distinct MP4 in full. Reads use 1 MiB blocks and can
be cancelled. The check runs when you request the editable version.
Opening a project or choosing the rendered version skips this check.

A split reuses the full MP4 check for both halves. The source frame
boundaries are checked separately for each half. Retimed audio must
still pass its PCM replay check. If a file moved, a digest differs or
the copy predates this check, use the rendered version or reimport from
OTIO with the intended camera. A failed check never regenerates or
replaces media. These checks establish file consistency at review time.
They cannot detect subsequent changes or establish who created a file.

## Freeze a camera frame

In an OTIO picture clip, set the start of the source range to the
camera frame to hold. Set the duration to the number of frames it
should stay on screen. Use `FreezeFrame.1` with `time_scalar` set to
zero. A zero-rate `LinearTimeWarp.1` is rejected. The camera needs
only the selected frame, so you can hold its last frame.

For example, in a 100-frame recording with a zero start, set the start
to 99 and the duration to 8. Review shows **Freeze frame**, source
frame 99 and **1 → 8 frames**. Enable **Render freeze frames and speed
changes when adding tracks**. The silent MP4 shows frame 99 eight times.
Remove three frames at the left and two at the right. An editable return
now holds frame 99 for three frames. Splitting the hold keeps frame 99
on both sides. Audio retains its own timing throughout.

**Speed / Pitch → Review original timing** restores a single camera
frame even after a trim. To keep the hold, leave its rendered clip
on the timeline. Check the first and last displayed frames and the
sound in the receiving editor.

## Reverse a picture interval

Use `LinearTimeWarp.1` with a negative `time_scalar` from `-0.25` to
`-4`. Its magnitude is the speed: `-0.5` is half-speed reverse and
`-2` is double-speed reverse. The duration is the number of frames on
the timeline. Multiply it by the speed magnitude to get the number of
selected camera frames. Both counts must be whole frames. Audio
continues on its own track.

An unmarked OTIO file asks what the source range means before opening the
ordinary media review. There is no default. Choose the convention used
by the source editor, then review the exact first and last displayed
camera frames. Changing the choice clears selected media and render
approval. Cancel, a new file, a project change or starting playback
discards the pending review.

| Source-range convention | Meaning of source start | Example: start 100, duration 8, speed −1× |
| --- | --- | --- |
| First displayed frame | The highest camera frame, played first | 100, 99, …, 93 |
| Lowest frame of the interval | The lowest selected camera frame | 107, 106, …, 100 |

The examples use a zero camera timecode origin. A nonzero source timecode
is independent of the frame numbers shown in review. Do not select a
convention merely because its interval fits the file: both can fit and
show different footage. Compare with the source editor. If the convention
is unknown, obtain a rendered reverse clip from that editor.

At speeds above 1×, the lowest selected camera frame may be skipped. For
example, select the 16 camera frames from 100 through 115 and play them
at 2× reverse speed for eight output frames. The pictures are
**115, 113, 111, 109, 107, 105, 103, 101**. Review shows **115 → 101**
and **16 → 8 frames**. The first-displayed-frame convention writes start
115, duration 8 and scalar −2. The interval-start convention writes
start 100 with the same duration and scalar. They select identical footage.

At 0.5×, the same interval lasts 32 output frames. Each camera picture
appears twice, starting with 115, 115, 114, 114 and ending with 100, 100.
There is no motion interpolation.

For frames 107 through 100 played backwards at 1×, a one-frame left trim and a
two-frame right trim leave frames 106 through 102. Whole-frame splits keep
the corresponding descending subsequences. Save and reopen, then verify
the camera and MP4 before exporting the editable version. **Review original
timing** restores the selected camera interval in ascending order, including
any frames that a faster reverse skipped. At other speeds, align cuts to
whole frames on both clocks using the table below.

Editable Clip.1 and Clip.2 returns use the first-displayed-frame convention.
The document records that convention and the reverse clip count, so
CrispAudio can reopen it without guessing. The saved review report also
records the selected interpretation. Other applications may ignore these
metadata. Compare their rendered frames before delivering an editable
reverse; the default return references the rendered MP4.

### Reverse buffer limit

FFmpeg retains the selected frames while reversing. CrispAudio converts
the selected interval to 8-bit 4:2:0 and checks constant decoded dimensions
before running the reverse filter. A conservative estimate must fit
**256 MiB per interval**. This admits **32 input frames at 1920×1080** or
**eight input frames at 3840×2160**, before repetition or skipping. For
example, 32 input frames can produce 128 output frames at 0.25× or eight
output frames at 4×. Speeding up a longer source interval does not reduce
its buffer requirement. At a smaller frame size the ordinary
3,600-frame limit can apply. Shorten a larger reverse interval before
importing it. Forward cuts and freezes keep their existing limits.

The estimate includes padding and a per-frame allowance. Decoder, encoder
and application memory are additional; 256 MiB is not a process memory
limit. Late reverse intervals still incur the same camera timestamp scan
and decode from frame zero as other picture effects.

### Why the convention is explicit

The [OTIO integrator guide](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/wiki/OpenTimelineIO-Application-Integrator%27s-Guide#timing-effects)
describes the source start as a point in the media but gives no explicit
negative-speed example. The maintainer's [reverse test case](https://github.com/jminor/otio-time-warp-test-suite/issues/1)
and its [OTIO fixture](https://github.com/jminor/otio-time-warp-test-suite/blob/main/time_warp_test_suite.otio)
instead reverse a selected ascending interval. [Upstream discussion](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/issues/1890)
also records source-range discrepancies in exported reverse edits. The
choice prevents a successful CrispAudio round trip from being mistaken
for evidence of a source editor's interpretation.

## Trim or split a speed clip

The MP4 repeats or skips camera frames. It uses the frame active at the
start of each output frame. There is no motion interpolation. To keep an
editable effect, place the cut on a whole frame in both the MP4 and the
original. Otherwise use the rendered export to keep exactly what you see.

| Speed magnitude, forward or reverse | Output frames to trim at a time | Camera frames removed |
| --- | ---: | ---: |
| 0.25× | 4 | 1 |
| 0.5× | 2 | 1 |
| 0.75× | 4 | 3 |
| 1.5× | 2 | 3 |
| 2× | 1 | 2 |
| 4× | 1 | 4 |

For example, at half speed, output frames 0 and 1 both show camera
frame 0. Starting the new cut at output frame 1 leaves only one copy
of that image. Restarting a half-speed effect at camera frame 0 would
play it twice and shift the rest of the cut. For reverse, left trims
remove camera frames from the high end of the selected interval, and
right trims remove frames from its low end. A split must satisfy the
same alignment rule for each half.

## Use a later part of a recording

You can place a speed change or freeze anywhere in the first 216,000
camera frames. That covers one hour at 60 fps, two hours at 30 fps
or two and a half hours at 24 fps. A recording may be longer. Count
from the first frame in the file, even if its timecode starts at 01:00:00:00.

The desktop renderer checks the timestamps from the start of the file
through the end of the cut, then decodes from the start to select the
exact frames. A late cut can take time even for a short hold. You can
cancel before the tracks are added. Each cut counts separately toward
two limits, including repeated uses of the same camera.

| Limit per edit | What each cut contributes | Example at 60 fps |
| --- | --- | --- |
| 432,000 camera frames checked | Source offset in frames plus frames consumed | Holding frame 215,999 uses 216,000. |
| 14,400 frames of effects | The larger of the input and output frame counts | Holding one frame for five seconds uses 300. |

For example, two five-second holds on that last frame use up the
camera scan limit, even though they account for only 600 frames of
effects. Split the edit into smaller batches if you exceed a limit.
An editable export must also fit the limits when imported as a new
edit. Each half of a split clip counts separately in that document.

## Boundaries

- Supply an external reference with an available range. Use whole frames
  for source trim, record position and output length. For motion, use a
  speed magnitude from 0.25× through 4× equal to the camera frame count
  divided by the output frame count. Reverse additionally needs an explicit
  source-range convention. A freeze holds one camera frame for
  1 to 3,600 output frames. Sequence and source timecode origins remain
  independent.
- Start the first video stream at zero and use constant frame timestamps.
  FFmpeg checks timestamps from frame zero through the end boundary of
  each camera range. At the end of a file the last frame must have a
  known duration. CrispAudio corrects up to half a microsecond of
  rounding in the probed file duration when it coincides with a frame
  boundary. Each cut may consume up to 3,600 camera frames and
  produce up to 3,600 output frames.
- The frame size limit is 16,384,000 pixels.
  The 64 speed clips per document include audio, picture and freezes.
- Links, stacked effects, transitions, speeds outside this range, audio freezes, variable speed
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
python3 scripts/verify-otio-picture-limits.py media/target/debug/crispaudio
```

The [check](../scripts/verify-otio-picture-speed.py) generates frame-number
slates on a coarse AVI clock and stereo impulses at 48 kHz. For output
frame `i`, the expected source frame is
`offset + floor(i × inputFrames / outputFrames)`. The native path
assigns each camera frame an exact timestamp and rounds its start up
to the next output boundary. This avoids skipping the first frame of a
stride on a coarse source clock. The test decodes every number after
H.264 encoding, checks each timestamp, compares the PCM peaks and silent
gaps and rejects a camera with the wrong clock. It exercises all eight
rates and each of the five possible sample positions relative to a
frame boundary at 29.97 and 59.94 fps. It reopens each schema
before and after trimming and splitting clips. These include a 1.5× cut,
reverse speeds with different aligned trims on each side,
a two-sided trim of a freeze on the last camera frame and a quarter-speed
trim to a single camera frame at the end of the file. The measured channel must
match byte for byte across all returns. The test uses a simulated desktop
bridge and the compiled CLI. Native file access, physical
playback and commercial editor returns still need separate checks.

The reverse reference uses
`offset + inputFrames - 1 - floor(i × inputFrames / outputFrames)` with an
ascending interval offset. Both unmarked source-range conventions must
normalize to that same interval after an explicit choice. Initial imports
alternate the conventions across the eight rates. Returned documents must
record the first-displayed-frame convention and the exact reverse count.
The microphone alongside reverse remains at normal speed and its pulse
stays at the original absolute sample position through picture trims and
splits. The reverse cases cover 0.25×, 0.5×, 0.75×, 1×, 1.5× and 4×,
including the actual last displayed frame when faster motion skips the
low interval boundary.

The separate [limit test](../scripts/verify-otio-picture-limits.py)
needs only the CLI, Python, FFmpeg and FFprobe. It uses 3,600 numbered
frames for each of the five additional rates. Check both extremes of
the speed range, a 3,599-to-3,557 frame conversion and the last camera
frame alone. Hold frames 0, 1,782 and 3,599 for 1, 11 and 3,600 output
frames respectively. A second fixture contains a single H.264 frame starting
at zero. Its duration must distinguish the correct rate from a wrong
one, even without a second timestamp.

Reverse the last 1, 13 and 3,600 frames of each small camera, then compare
slow and fast reverse ratios through both extremes of the speed profile.
Include reverse cuts ending at the 216,000-frame scan boundary. Compare every decoded
number and timestamp. Reject out-of-range speeds, a reversed freeze,
an over-limit interval and a bad source clock without producing a file.
A separate 1920×1080 recording accepts 32 input frames at normal, quarter
and quadruple reverse speed. It refuses larger input intervals even when
fast playback would fit fewer than 32 output frames. The same long forward
cut remains available.

A 216,001-frame camera at 60000/1001 fps exercises a 3,600-frame
cut and a hold at the scan limit. The test compares decoded frames
and timestamps and checks that a cut one frame beyond the limit
fails. A separate H.264 source has a one-tick error at frame 3,700.
The error must block a cut ending at that boundary or later. A cut
ending before the error must still succeed.
