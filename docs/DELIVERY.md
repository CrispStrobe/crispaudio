# Delivery, portable media and cut exchange

Open **Delivery** in the timeline toolbar. Choose a built-in archive, landscape,
portrait or review preset, then adjust the settings for this export. Named presets
are saved on this device. Each queued job retains its project, source map, settings,
range and output path; changing the editor afterward does not alter that job.
Completed outputs have a `.delivery.json` settings record.

## Export and queue

Whole project, edit range, selected clips and selected track/bus stems are separate
scopes. Selected-clip export isolates the selected sound/picture and keeps their
source clocks. Picture-only selections contain no unselected sound. Select linked
sound and picture together when both are needed. Selected-clip exports exclude
unselected titles/captions. Range exports render the earlier DSP history before
cropping to the range. Caption sidecars are clipped and shifted to start at zero.

SRT and WebVTT use the same subtitle writer in the **Transcript** tab,
**Titles and captions**, the queue and the [FCPXML review](#editable-fcpxml-captions). Cues appear
in playback order. Each endpoint rounds independently to the nearest
millisecond after trimming. At 24000/1001 fps, frame 12 becomes 501 ms,
even when you export a 25 fps movie. You can also use subframe times in
the editor and the queue.

Remove blank lines and control characters within a cue. If both ends
round to the same millisecond, lengthen the cue or adjust the range
before saving. Choose WebVTT for literal text that an SRT player could
treat as formatting. **Copy edited transcript** requires a nonempty
transcript. Closing the caption editor cancels a pending subtitle import.

WAV supports 16/24/32-bit integer PCM, stereo or mono. Mono averages the two rendered
channels. Linked 48 kHz projects on macOS also support FLAC and AAC with an export
bitrate. Other desktop projects use Web Audio for WAV. MP4/MOV picture delivery
uses the Apple compositor on macOS, with explicit even dimensions (64–4096) and
1–60 fps. Highest-quality delivery preserves composition dimensions. ProRes 422 /
LPCM requires MOV and a compatible Apple encoder. Resolution/frame rate changes
fit source picture to the composition; nearest frames are duplicated/dropped.
No custom video bitrate or optical flow is provided. Apple medium-quality export
was rejected for this workflow because it changed requested dimensions.

Stems are **solo exports** of the selected track or bus. They include the existing
routing, effect returns and master processing, using the same solo rules as the
mixer. A selected bus includes its upstream sources. Solo overrides stored mute
for auditioned sources. Nonlinear processing means these stems may not add back
exactly to the full mix; these are not pre-master summing stems.

Choose an output folder and add jobs to the queue. Jobs run sequentially and show
rendering/encoding/caption/settings phases, final paths and errors. Progress is by
phase and completed job count, not a fabricated percentage. Cancel queued or active
jobs; an active native job must finish cancellation before the next starts. Retry
uses the retained snapshot and a new output filename. Output publication does not
overwrite existing files. If a sidecar/settings write fails after the media completes,
the completed media remains at the displayed path. Closing the Delivery dialog
keeps the queue; leaving the timeline/unmounting it cancels the session queue. Queue snapshots now survive app restart. Interrupted jobs return as failed
with their original session/settings/source references, ready for **Retry to new
file**. They are not silently re-exported. Completed entries do not decode their
audio on restoration. Missing sources report their retained output path and remain
in storage rather than being silently replaced. Delivery/copy operations require desktop;
existing browser/mobile quick exports remain available separately.

## Collect a portable project

**Review project media** freezes a project snapshot and lists referenced files,
size and missing media. **Locate missing media** updates that reviewed snapshot;
the open editor is unchanged. Collection is blocked until all references resolve.
Choose a parent folder to create a fresh package containing `project.crispaudio.json`
and `media/`. Media paths, retained original retime paths and provenance originals,
video/still paths and alternate-take sources are collected. Embedded audio stays
inside the project JSON. Canonical duplicate files are copied once. Originals are
never moved. Copying checks cancellation, source size/change and synchronizes the
output; a failed job cleans up its own files and publishes no usable project.

Move the whole package, then open its project through the app's project picker.
Relative references resolve against that project file; normal missing-media
recovery remains available. This is a folder package, not a ZIP archive or an
exchange of installed external ASR executables/models. Very large media still
requires adequate disk space; wider paging/import rewrites remain deferred.

## Editable audio levels

Open **File → Delivery → Timeline exchange**. Import an edit and check
**Apply imported gain, fades and gain automation**. When supported settings
are present this option starts checked. The counts refer to non-unity
levels, individual fade edges and automation points. **Save review report**
lists the values and the current choice. Uncheck the option for a dry edit.
This can make a silent passage audible. Matched xmeml transitions and track
mute remain in place. **Add as new tracks** still creates one undoable edit.

| Format | Editable settings | What to check |
| --- | --- | --- |
| OTIO and OTIOZ, Clip.1 and Clip.2 | Clip gain, independent linear, exponential and S-curve fades, track volume and gain automation | These values are CrispAudio metadata. Other editors may ignore or discard them. |
| FCPXML 1.9–1.11 input, 1.10 output | Static clip gain, whole-clip mono/stereo mute, independent linear fades that do not overlap, supported linear volume keys | Confirm fade shape, interpolation and silence after relinking. Unsupported curves, container fades and partial fade ramps trigger warnings. |
| FCP 7 XML v4/v5 input, v5 output | Static Audio Levels, supported gain keys and matched linear crossfades | Stereo channel levels and keys must agree. Use a separate render for independent fades or automation on a transition. |
| Desktop linked, consolidated or embedded AAF | Clip gain, zero gain, non-overlapping linear fades, track volume and linear gain points | [Check mute and automation in the receiving editor](#aaf-levels-and-fades). The PCM still contains muted sound. |

When the fade-in and fade-out overlap, CrispAudio multiplies their
gain values. Starting playback inside a fade resumes at that level.
Listen to both ends of short clips and check the first sample after a
gap. For XML or AAF, review the unsupported edges before delivery.

**Review cut exchange** reports losses for each selected format, including
portable combinations. The original recordings are unchanged. Pan, track
fades, processing, sends, bus routing and master levels remain outside these
mappings. Include a reference mix when the sound matters. If a native trim
leaves a fade longer than the clip, export omits that edge with a warning.

## OTIO cut exchange

Open **File → Delivery → Timeline exchange**. Keep a native CrispAudio
project for the complete mix, graphics and source history. A plain `.otio`
file contains edit decisions and references. It can reveal local paths. It
does not include the referenced recordings.

### Bring in an edit

1. Choose **Import OTIO cuts** and select a plain `.otio` timeline. Use an
   empty session for a standalone edit. Importing into an existing project
   adds tracks starting at zero. The original tracks remain audible and the
   new picture layers go above the existing picture.
2. Review the track list, timing, markers and warnings. For a sound pass on a
   mixed sequence, select **Import audio and markers only**. The existing
   frame rate and sequence origin take precedence when already set. The
   origin is exchange metadata and never shifts the clips or playhead.
3. Confirm each media choice. Unique, exact local paths may match already
   loaded media of the same kind. For other references select a loaded source
   or **Choose file**. A document cannot initiate file or network reads.
   Audio is decoded in memory. For files chosen in review, a declared
   recording rate from 8 to 192 kHz takes precedence over the project rate.
   This preserves the last sample of a full-length edit. Check that the
   recording matches the declared rate. Desktop video selection attaches picture only.
   Link the corresponding audio explicitly, using a separate audio file if
   necessary. On the web, use audio-only import for edits with offline video.
4. Choose **Add as new tracks**. Undo/Redo covers the arrangement in one step.
   Audio sources remain available for Redo. Cancel or close to discard the
   review. Playback, recording or a changed session invalidates it. A source
   shorter than the referenced cut blocks Apply.

The reader supports a flat Timeline.1 containing Audio/Video tracks, clips,
gaps, enabled track states, Stack timeline markers and regions, active Clip.2
references and legacy Clip.1. Source ranges account for a nonzero media start.
A/V links use CrispAudio metadata. Other editors may omit it. Nested or trimmed
containers, disabled clips, generators, unsupported speed effects and
transitions can prevent import. Unsupported ordinary effects and non-timeline
markers are reported. Use a cuts-only copy when an edit is outside this profile.

Input limits are 8 MiB of JSON, 64 nesting levels, 128 tracks, 10,000 items,
512 media references, 2,000 timeline markers and seven days per clock. Up to
32 picture layers can be present in the resulting project. A review shows
up to 64 warnings. Bundles and native editor projects are outside this profile.

### Return an edit

**Review cut exchange** prepares a snapshot. Choose **Clip.1** for legacy
consumers or **Clip.2** for the media-reference map schema, review omissions
and use **Save OTIO cuts**. The exporter uses audio sample clocks, preserves
picture order, start time, gaps, source offsets, stored mute/visibility,
point markers and named regions. Overlapping clips on one lane become separate
tracks. Unlinked audio becomes a missing reference. By default, rendered speed changes
return as ordinary clips. [Editable audio levels](#editable-audio-levels) use
versioned clip and track metadata. Linear and step automation retain their
timeline positions. Shaped segments keep their baked points and review
handles. Overlap lanes each receive the original fader and automation.
A changed source trim invalidates edge fades. Changed placement or trim
also invalidates absolute gain automation on that track. The static levels
remain. A surviving timeline summary can flag stripped child metadata.
There is no reliable warning if a third party removes all metadata.

Linear gain factors range from 0 to 4. Keep points in strictly increasing
order with up to 10,000 per track and 50,000 per document. Gaps count
toward the item limit and each offline clip needs its own reference.
Picture transitions, solo, composition, titles, captions, take comps and
transcripts are omitted.

### Constant-speed OTIO audio

**Import OTIO cuts** recognizes one enabled LinearTimeWarp effect per
independent audio clip. Review each speed, source offset, number of samples
read and number of samples produced. At 2×, a one-second placement reads
two seconds of the original. Pitch follows speed. A/V links, transitions,
reverse, freeze frames, variable speed and stacked effects
need rendering in the source editor first.

1. Match the original recording. When choosing a file, use mono or stereo
   RIFF WAV at the indicated rate, with integer PCM (8, 16, 24 or 32 bit)
   or 32-bit float samples. Already loaded mono or stereo audio must have
   the same sample rate. Check the source and the placement before enabling
   **Render these speed changes when adding tracks**.
2. Choose **Add as new tracks**. Each speed change creates a separate PCM
   recording. Cancel discards the staged render. The clip speed controls
   can restore the original trim. Save the project to retain both versions.
3. To exchange the rendered result, choose **Review cut exchange** and
   **Save rendered WAV copies**. Save each unlinked recording. Relink the
   missing references to the corresponding float WAVs in the destination
   editor. These files already include the speed change. Keep playback at
   normal speed. Levels and fades remain separate. AAF and portable
   collection still require compatible linked media. For a small complete
   audio edit, [single-file OTIOZ](#single-file-otioz-audio) includes the WAVs.
4. To return an editable OTIO effect, choose Clip.1 or Clip.2 and enable
   **Verify and export original audio with OTIO speed effects**. CrispAudio
   regenerates the samples from the loaded original and checks them against
   the rendered clip. Changed audio, new trims or unsupported processing can
   prevent this return. Use the rendered version in that case. Supply the
   original media separately and check playback in the receiving editor.

The supported range is 0.25× to 4× at 8–192 kHz. Each operation accepts
up to 64 speed clips and 64 MiB of rendered 32-bit samples across channels.
Both the consumed and the played ranges must use whole samples. For example,
a 48 kHz stereo render uses 384,000 bytes per second.

### Constant-speed OTIO picture

Use **Import OTIO cuts** on desktop with FFmpeg. Match the camera and
project at 23.976, 24, 25, 29.97, 30, 50, 59.94 or 60 fps. If review
flags a different project rate, set the project rate and reopen the
OTIO file. For a mixed edit you can also choose **Import audio and
markers only**. Check the displayed source frame and frame counts.
Enable **Render these speed changes when adding tracks** to make
silent MP4 copies at 0.25× to 4×. When a clip holds a single picture,
choose **Render freeze frames and speed changes when adding tracks**.
Check the [held camera frame](OTIO_PICTURE_SPEED.md#freeze-a-camera-frame)
and the output length. Each whole-frame trim or split of a hold keeps
that camera frame. Import sound on its own track.

For [reverse from 0.25× to 4×](OTIO_PICTURE_SPEED.md#reverse-a-picture-interval),
an unmarked OTIO file first asks whether its source start names the first
displayed frame or the lowest frame of the selected interval. Choose the
convention used by the source editor, then review the displayed first and
last camera frames before allowing the render. Changing this choice clears
the previous media review and render approval. The review shows the actual
displayed endpoints: a fast reverse can skip the lowest selected frame.
Each reverse interval must fit a conservative 256 MiB frame-buffer estimate:
at 1920×1080, up to 32 input frames; at 3840×2160, up to eight. These are
camera frames before repetition or skipping. For example, 32 input frames
can produce 128 output frames at 0.25× or eight at 4×.

For [late cuts](OTIO_PICTURE_SPEED.md#use-a-later-part-of-a-recording),
review shows how many camera frames CrispAudio may need to check.
The first 216,000 frames are available, starting at frame zero.
Each cut can use up to 3,600 camera frames and produce up to 3,600
output frames. Cancel if the scan takes too long.

The default export references the copies. For editable speed, including after a
project reopen, choose loose Clip.1 or Clip.2 and enable **Export original picture
and sound with editable OTIO speed effects**. You can split or trim the
picture when both edges still land on whole camera frames. For example,
at 1.5× trim two output frames to remove three camera frames. Keep the
camera and the CrispAudio MP4 in place. Editable review reads both files
in full. On a slow drive this can take time. If either file has changed
or moved, use the rendered version or import the OTIO edit again.
A new retime after relinking uses the current camera path.
Editable reverse returns record the first-displayed-frame convention.
Check that the receiving editor uses the same convention; the rendered
return remains the default.
See [picture speed limits and checks](OTIO_PICTURE_SPEED.md).

### OTIO verification

After `npm ci`, install `opentimelineio==0.18.1` in a Python test environment
and run `python scripts/verify-otio.py`. This optional check loads both
schemas with the official reader, rewrites them and exercises the importer
with an independent camera-timecode fixture. Native editor qualification
is tracked in [IX-12](TIMELINE_INTERCHANGE.md#ix-12--external-acceptance).

Schema reference: [OpenTimelineIO serialized data](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/main/docs/tutorials/otio-serialized-schema.md).
Apple codec preset: [ProRes 422/LPCM](https://developer.apple.com/documentation/avfoundation/avassetexportpresetappleprores422lpcm).

## Final Cut Pro 7 XML

Use **File → Delivery → Timeline exchange → Import FCP 7 XML** for an
`.xml` or `.xmeml` document in the older format used by Premiere and Resolve.
For modern Final Cut files, see [FCPXML](#modern-final-cut-pro-xml).
Native Premiere and Resolve projects remain outside this reader.

1. Choose the sequence if the file contains several. Each selection starts a
   fresh review. If a nested edit or unsupported transition blocks a sequence,
   select another or export a simplified copy in the source editor.
2. Review timing, markers, track states and media. Use an empty project to
   retain the source sequence clock. A project with its own clock keeps it.
   Use **Import audio and markers only** for a sound pass on a mixed edit.
   Reported camera and recorder timecodes describe the file origin. The trim
   is relative to that origin, so a two-hour source clock and a two-second
   trim start playback two seconds into the selected recording.
3. Confirm existing media or choose files. An XML path never opens media.
   Relink a joined stereo pair once with a two-channel recording. Channel
   mismatches or a file shorter than the required edit block Apply. Desktop
   video selection adds no automatic audio. In a browser use already loaded
   picture or import sound only.
4. **Save review report** downloads optional JSON for the current snapshot.
   **Add as new tracks** applies once. Cancel discards staged choices. Changes
   to the project, source map, playback or recording invalidate the review.
5. For the return trip choose **Review cut exchange → Export format → Final
   Cut Pro 7 XML · xmeml v5**. Review the warnings and save the report before
   **Save FCP 7 XML**. XML may include absolute paths. Reports can contain
   source, track and clip names. Review both before sharing. Browser-picked
   media without a local path is exported offline and needs relinking.

**Timing.** Record positions in FCP 7 XML use whole frames. At 25 fps,
a 3.010 s placement moves 480 samples earlier at 48 kHz. A 2.010 s file trim
has a 2 s frame fallback. CrispAudio also writes Premiere source ticks when
the original duration fits the grid, the trim or displacement is an exact
sample count and both out points fit. Readers ignoring those ticks play the
frame fallback. Use OTIO or modern FCPXML to retain audio placement between
frames. Disappearing cuts, gaps or ranges, source overruns and unequal
mixed-rate durations block xmeml export.

The reader applies a tick correction only to the sound file trim. Both ends
must give the same shift of at most half a source frame. Inconsistent pairs
produce a warning with the affected clip. A nonzero legacy `subframeoffset`
blocks import because the unit is ambiguous. Check the signed drift and
report in the receiving editor.

**Supported edits.** Reused file IDs, linked or independent audio and
picture, matching linked stereo pairs, gaps, point and range markers, reel
names, sequence and file clocks, NTSC rates and drop-frame labels are covered.
Mixed mono and stereo clips use separate output lanes. Review track names,
mute and visibility, link groups and the final gap on return.

**Dissolves.** Use two overlapping clips on one track. For picture, choose
a fade transition on the incoming clip lasting exactly the overlap. For
sound, match the facing linear fade lengths to the overlap. The xmeml
writer recognizes these edits, retains supported start, center and end
alignments and defaults new blends to center. Leave enough media on both
sides and keep record boundaries on the sequence frame grid. Both clips
need matching rates and channel layouts. Use separate lanes for ordinary
overlaps. Check any warning about lost fades before saving.

Import accepts a two-sided Cross Dissolve or a linear Cross Fade (0 dB)
with adjacent transition boundaries and full source handles. Unsupported
transitions, speed changes, nested edits and incomplete channel splits block
this profile. A single active, whole-clip Audio Levels filter transfers
its linear factor from 0 through 3.98109. A higher export value reverts to
unity with a warning. Check the [audio settings](#editable-audio-levels)
before delivery. CMX exports supported picture dissolves. OTIO and modern
FCPXML put overlapping cuts on separate lanes.

The XML reader accepts at most 8 MiB, 64 levels, 200,000 elements and 128
sequences. A selected edit is limited to 128 physical tracks, 10,000 physical
clip items, 512 media choices, 2,000 markers and seven days of edit time.
Sequence and file timecode origins must fit one day. Export link groups
are limited to 64 physical members. The report and preview retain up to 64
warnings including a truncation notice. See the [verification matrix](TIMELINE_INTERCHANGE.md#verification-matrix)
for what has been checked in independent software.

## Modern Final Cut Pro XML

In **File → Delivery → Timeline exchange**, choose **Import FCPXML** for a
1.9, 1.10 or 1.11 document. Choose **Open .fcpxmld folder** for a bundle
where directory selection is available. Only the single root `Info.fcpxml`
is read. You can also select that file directly. The picker accepts at most
10,000 listed files. It never loads bundled media automatically. Use the
same project selection, media review, audio-only option, report and Undo
as for FCP 7 XML. For video with embedded sound, confirm both components.

The reader resolves the primary storyline, gaps, original media and
connected picture and audio. Roles become track names. Disabled lanes
stay disabled. A connected edit is positioned in its parent's source
clock and can outlast the parent.

Selected generic `clip` wrappers, secondary storylines and repeated
`ref-clip` references to same-rate sequences become ordinary editable
cuts. This flattens the hierarchy. Editing one instance will no longer
change the others. Review the trims, layer order, roles, markers and
compositing. Use explicit durations and one primary element per wrapper.
Cycles, excessive nesting, speed changes, unsupported split trims,
ambiguous angles, auditions, transitions and partial channel routing can block
the selected project. Simplify these in the source editor first.

### Synchronized clips and camera angles

Import a project with **Import FCPXML** or open the bundle. Expand
**Final Cut source clips and angles** in the import review. Each visible
compound, synchronized clip and multicam placement has a separate number.
Use the parent number to follow nesting. Times in seconds describe the
visible interval on this timeline and the in-point on the source clock.

- A synchronized clip needs a primary storyline covering its trim.
  A recorder anchored inside it follows the source trim. Independently
  connected items on the outside retain their own timeline positions.
- A multicam cut needs explicit angle choices. One angle can supply both
  components, or separate angles can supply picture and sound. A switch
  to a different camera can keep the same microphone. Only active angles
  supply cuts. Unused cameras do not need relinking.
- Save the review report before applying. Its `fcpxml.containers` records
  the original choices. `fcpxml.clips` associates selected cuts with their
  source containers and `fcpxml.media` identifies recordings by key and
  name. **Import audio and markers only** limits the cut and media lists
  to sound while retaining the original camera choices for reference.

Choose **Add as new tracks** for an undoable edit. This creates ordinary
cuts. A flat export contains the edited result without angle switching,
unused recordings or shared compound definitions. Check sync at every
camera switch. If the project uses multiple active microphones per switch,
angle effects, routing overrides, outer split edits or mixed storyline
rates, simplify those structures in Final Cut before importing.

### Returning the original Final Cut hierarchy

To return a selected project with switchable angles, import the complete
edit into an empty compatible timeline. Leave **Keep the Final Cut hierarchy
for export** and the imported audio settings enabled. You can save and
reopen the project, rename it and relink the original media. In **Review
cut exchange**, choose **Final Cut Pro · Original hierarchy**. Review the
angle count and offline list. Open the result in Final Cut and check every
angle switch, the external recording and repeated compound instances.

CrispAudio keeps a limited copy of the selected storyline and its resources.
It omits original directory paths, unrelated projects, proxies and bookmarks.
Names of unused angles and media can remain in the project. The exported
XML uses current local file links. Browser media, missing links and unused
angles may need relinking in Final Cut. Inspect names and paths before
sharing. Clear the import checkbox if you only need the editable cuts.

This option preserves the original edit. Solo playback and changes to cuts, levels, roles,
markers or synchronization can prevent a matching return. Use a flat export
to send those changes. Audio-only imports and portable delivery also use
flat timelines. Check effects, routing, graphics and captions separately.

### Flat Final Cut export

For export, choose **Review cut exchange → Final Cut Pro · FCPXML 1.10**.
A visible bottom picture layer forms the primary storyline. Audio-only sessions and hidden backgrounds use a
gap with connected clips. Picture cuts must align to frames. A partial
final frame adds a short, reported gap. Audio positions and source trims
keep rational sample timing. The output is a standalone document.

Static `adjust-volume` uses dB. Zero gain requires a known mono or stereo
layout and uses a full-window channel mute. A finite −96 dB value remains
finite. Check extremes in the destination editor. A partial mute or
stacked clip and channel adjustments block import. A wrapper's static
gain multiplies its contained audio. A trim through an unfinished fade
does not restart it at the cut.

A linked same-file A/V pair with matching clocks, name, enabled state and
synchronized trims can retain split audio boundaries in one asset clip.
Slipped edits, separate recordings and embedded audio without its original
path use independent clips. Review the link warning and reconnect originals
on return. Offline placeholders require relinking. Check paths, roles,
marker ranges spanning cuts, dimensions and warnings before sharing.
The [editor return exercise](TIMELINE_INTERCHANGE.md#editor-return-exercise)
describes what still needs testing in an editor.

### Editable FCPXML captions

1. Import a picture sequence in FCPXML 1.9–1.11. For one role, review
   **Add an editable caption track**. For several roles, choose one under
   **Caption role** or choose **Skip captions**. The number beside each
   role is its cue count. Cues without a role appear together. Audio-only
   import skips captions. An existing caption track always stays in place,
   even if it is empty, hidden or locked.
2. Choose **Add as new tracks**. One Undo removes the imported picture,
   sound and new cues together. Edit the text in **Titles and captions**.
   The new track uses the caption preset with burn-in off. The role belongs
   to that track. Replacing all cues from a transcript or subtitle file
   clears the original role.
3. In **Review cut exchange**, choose **FCPXML 1.10**. Enable **Include
   caption text and timing** to share all text on the visible track and
   its original role, if assigned. Each new review starts with sharing off.
   Reports list counts and the inclusion choice. They omit cue text and
   role names.
4. Choose **Save FCPXML**. Use **Save SRT** or **Save WebVTT** in the same
   review for matching subtitle files. Each save is separate. If you edit
   the project, start a fresh review and save the files again. Check the
   default filenames before saving different languages of the same edit.

The XML retains the exact role label, including any language subrole.
CrispAudio stores one selected track. Cues can overlap across roles.
Within each role, use non-overlapping cues with both endpoints on picture
frames inside the sequence. Anchor a single text block to a primary
storyline item or gap. A cue may continue across cuts. All active roles
must pass validation. The limits are 128 roles, 10,000 cues in total,
512 UTF-16 code units per assigned role, 4,000 per cue and 8 MiB per
document. Disabled cues are skipped with a warning. Simplify nested
captions, roll-up captions and multiple text blocks before import.

The flat XML uses the picture frame clock. SRT and WebVTT use elapsed time
from the sequence start, even at a nonzero timecode. Each endpoint rounds
to the nearest millisecond. Keep the XML for frame-accurate editing.
Subtitle files contain text and timing only. Remove blank lines inside
cues before saving a sidecar. If SRT could interpret text as formatting,
use WebVTT to preserve the literal text. A sidecar error leaves the XML
available. For a failed XML review, correct the cues or clear the checkbox
to save the cuts alone.

Inline styles become plain text. Position, fonts, speaker data and notes
are omitted. Check the language, line breaks and first and last displayed
frames in Final Cut.

### Package a reviewed export

The optional Python 3.12 utility packages a flat CrispAudio 1.10 export
with one root `Info.fcpxml`. Choose a **new** folder. The first command
keeps the original links without opening the files. The second copies
every selected original in full, including unused takes, and rewrites
the references. Repeat `--media` once per distinct source. Check available
space and permission to share the entire recordings first.

```sh
python3 scripts/fcpxml_bundle.py edit.fcpxml linked.fcpxmld --linked
python3 scripts/fcpxml_bundle.py edit.fcpxml copy.fcpxmld --media camera.mov --media mic.wav
```

Both bundle modes preserve plain captions already included in the XML.
Review the text before sharing a linked bundle, even when sending no media.
Use absolute local media links and supported media extensions. The copy
mode requires exact matches and regular files. It generates fresh media
names. Open the new folder in Delivery and verify the references. The
manifest uses absolute paths so moving a copy can require relinking.
Test the receiving editor with a small project before a production handoff.

## CMX 3600 picture EDLs

In **File → Delivery → Timeline exchange**, choose **Import CMX 3600 EDL**.
Select the actual frame rate used by the editor. FCM specifies how frames
are numbered and cannot identify the rate by itself. A new rate selection
starts a fresh review. CrispAudio checks its own rate comment when present.
The first record timecode sets the sequence origin. An initial black event
preserves a leading gap.

**Check the timecode of the first frame of the file** for every reel.
If the EDL starts a shot at `02:00:02:00` and the file starts at
`02:00:00:00`, enter the second value. Playback then starts two seconds
into the file. An external EDL without a file origin assumes zero until
you edit this field. Changing it updates every use of that reference and
keeps the cuts fixed. If it moves past a source in point, correct the
field before applying. Choose media as for XML. Only the desktop picker
can attach new picture files. **Add as new tracks** is one Undo step.

For export, choose **Review cut exchange → CMX 3600 · EDL**. Choose one
picture track if the project contains several. Separate overlapping lanes
are separate choices. Review the reel map and rounding notices, then save
the report and **Save EDL**. Both files can expose paths. The report keeps
the original name, reel and URL behind each eight-character alias. The
document includes conventional source and record columns, clip and path
comments, plus optional CrispAudio comments for unshortened names, source
origin, rate and dissolve alignment. Keep the report when another editor
discards comments. Check the source clocks and path assignments on return.

- Use one picture rate of 23.976, 24, 25, 29.97, 30, 50, 59.94 or 60 fps.
  The fractional labels use exact ratios. Only 29.97 and 59.94 support DF.
- Supported transitions have a zero-length outgoing cut and an incoming
  dissolve of 1–999 frames. Keep the complete handles and whole-frame
  boundaries. Ordinary cuts report rounding. Lost gaps, collapsed clips,
  overlapping events without a supported dissolve, mixed rates, speed
  changes, wipes and midnight wrap block this profile.
- Only the picture transfers. Combined events lose sound with a warning.
  Use a picture-only list for separate sound events. Use XML or OTIO for
  multiple tracks, sound, links and markers.
- Limits include 8 MiB, 999 events including black, 512 references and
  24-hour addresses. Hidden layers become visible if exported.

## Avid ALE media logs

Open **File → Delivery → Avid ALE media log**. Start a new log at the
recording rate or open an existing UTF-8, tab-delimited `.ale`. The log
is a temporary workspace. **Save ALE** before closing Delivery. Logging
does not open media, create clips or change the project's Undo history.

- **Map or add columns** renames a column across all entries. For example,
  map `Roll` to `Tape` and `Out` to `End`. Use distinct names. Keep
  additional fields such as microphone or camera notes under their own names.
  Repeated tapes and source filenames stay on separate rows.
- Review **Scene**, **Take**, **Source File** and any source timecodes.
  Leave times blank for metadata-only entries. Otherwise enter **Start**
  and either **End** or **Duration**. End is exclusive. If both are present,
  they must agree. Midnight wrap is unsupported. At 29.97 DF,
  `00:00:59;29` to `00:01:00;02` is one frame.
- The heading supplies FPS. Supported labels are 23.976, 24, 25, 29.97,
  30, 50, 59.94 and 60. Semicolons indicate drop-frame at 29.97 or 59.94.
  The limits are 8 MiB, 10,000 entries, 64 columns and 4,096 characters
  per field. A failed save points to the entry that needs correction.

## Inspect a Premiere project

Open **File → Delivery → Timeline exchange → Inspect a Premiere project (.prproj)** and
choose a plain or gzip-compressed Premiere XML project. Select a sequence
to see its audio and video track counts, clip count, ticks per frame,
direct dependencies, nested sequence names and unresolved references.
Filter the list to files referenced directly by the selected sequence.
Nested sequences are listed separately. Their media are not recursively
included in this filter.

**Save Premiere report** includes all sequences, the complete inventory
and compatibility warnings, even if the view is filtered. Check paths
before sharing. Proxy flags, offline reasons and conflicting paths come
from project metadata. The inspector never tries to open those paths.
It flags recognized effects, captions, graphics, Lumetri and Dynamic Link.
Inspection leaves both projects untouched. To add cuts, review one sequence
as described below. The inventory report remains available separately.

Both the input and expanded UTF-8 XML are capped at 8 MiB. The inspector
allows up to 512 sequences, 10,000 media records, 4,096 track visits and
50,000 clip items. Encrypted or unrelated project formats cannot be read.

### Review Premiere cuts

1. Pick a sequence, then choose **Review Premiere cuts**. The selection
   uses the sequence ID, so two sequences with the same name stay distinct.
   The review covers the whole sequence. Check **Cut positions in seconds**
   for timeline and source intervals and explicit link groups. The sequence
   timecode is separate from these positions.
2. Match the listed sources or select **Audio only** for a mixed sequence.
   Unique absolute paths can match already loaded sources. No media is
   fetched from project paths. Offline, proxy or conflicting references
   need manual assignment. By default each nested sequence needs a full
   render from zero, separately for picture and sound. For a still supply
   a held video long enough for its longest use. Every still starts at zero.
3. **Save review report** records the selected sequence ID, direct nested
   IDs, reviewed tracks, cuts, link groups, marker names and ranges, plus
   warnings. Check names before sharing. **Add as new tracks** applies
   everything in one undoable step after the media checks. Selecting a
   different sequence discards pending assignments.

**Expand nested sequences into editable cuts** is optional. Select it before
review to replace each eligible sequence reference with the child clips
inside its source interval. Picture references place only video. Audio
references place only sound. Parent and child track mute both apply. The
child's display timecode does not shift the edit. Each placement has its
own links. Only explicitly paired uses of the same child preserve its A/V
links across tracks. Check the track order and solo each side of a split edit.

Expansion requires matching picture rates and compatible known dimensions
for video, or matching sample rates for sound. The main sequence keeps its
markers. Children can be nested eight levels deep, with a 50,000-visit
budget across repeated rows and clips. A multicam warning, unsupported
child or out-of-bounds trim can block expansion. Clear the option and
review renders in that case. The separate inspection filter stays direct.

The reader accepts normal-speed cuts and gaps, static track mute,
explicit links (including split edits), sequence markers and regions.
Check the mix and picture against a reference render. Effects, motion,
automation, routing, clip markers, captions and multicam choices do not
transfer. Unsupported transitions, disabled clips, retiming, ambiguous
references, cycles and unsupported channel selections block the sequence.
Try a cuts-only copy, [FCP 7 XML](#final-cut-pro-7-xml) or
[OTIO](#otio-cut-exchange) in those cases. Keep the original .prproj.
CrispAudio does not write Premiere projects.

Limits per review are seven days, 128 tracks including at most 32 video
tracks, 10,000 cuts, 512 media references and 2,000 sequence markers.

## Linked PCM AAF

### Desktop import and export

The desktop **Timeline exchange** panel reads and writes linked and
[embedded PCM](#embedded-pcm-and-split-mono) in Rust. It needs no Python installation. Use trusted AAFs.
The web and mobile apps retain OTIO exchange.

1. Choose **Import linked AAF**. Review the sequence clock, tracks, source
   paths and channels. Incoming paths are labels. Only unambiguous matches
   to loaded local sources are preselected. Choose any remaining recordings
   yourself. **Add as new tracks** applies the reviewed edit in one Undo step.
2. To export, choose **Review cut exchange → AAF audio · PCM**.
   Review omitted processing and the complete recording paths. Use
   **Select original recordings** to authorize the listed WAV or AIFF files.
   Repeat for additional directories. Changing the project invalidates review.
   For recordings linked without an absolute path, use the
   [embedded workflow](#embedded-pcm-and-split-mono) below.
3. For whole recordings, choose **Save linked AAF** and a new `.aaf` name. The writer checks the
   selected PCM headers against the edit and reopens the generated AAF before
   publishing without replacement. A resampled or trimmed substitute with a
   different sample rate or frame count fails the check. Use the matching
   original and sample grid. Line up the sequence origin with a picture frame.
4. **Save review report** includes exact sample positions, offsets, source
   extents, timecodes, channels and paths. A source's available head is
   `offset` samples and its tail is `frames − offset − length`.

**Privacy.** The default export links entire files including unused
passages. Deliver the recordings separately or choose
[trimmed WAVs](#trimmed-aaf-packages). Both modes use absolute paths and
store no audio inside the AAF. The review report contains original paths
even when you trim. Check the destination, both channels and a one-sample
slip in the receiving application before relying on the result.

The native reader accepts a single flat audio composition with sample-based
sound slots, filler and simple master-to-file links. It reads compact WAVE,
AIFF and PCM descriptors. Linked exports use WAVE or AIFF descriptors.
Use mono or interleaved stereo integer PCM at 16, 24 or 32 bits and
8–384 kHz. Each track has one sample rate. The reader limits AAF size
to 64 MiB, the edit model to 8 MiB, and the project to 128 tracks, 512
linked sources, 10,000 clips and gaps, and seven days. Subframe source
timecode uses a whole frame plus a CrispAudio tag. Other editors may
discard the remainder. See [independent checks](AAF_LIBRARY_EVALUATION.md).

### AAF levels and fades

In **Review cut exchange → AAF audio · PCM** or **Collect originals**,
choose how to send gain. The options also apply to copied WAVs and
embedded PCM. Changing the option discards any previous package preview.

| Option | Result |
| --- | --- |
| Keep track faders and automation separate | The default writes separate operations around the sound sequence. Clip levels and fades stay editable. |
| Combine each track fader with its automation | Multiplies each automation value by the fader once. On return, automated tracks have unity faders. Static faders on other tracks stay separate. Choose this for readers that recognize only one track operation. |
| Cuts and gaps only | Leaves out gain, fades and automation. Check the omission counts and listen for newly audible passages. |

For a reader that misses stereo operations, try **Split into two mono
tracks** with combined faders and hard-pan the two tracks left and right
in the destination. Verify both channels against a reference render.
**Muted material is still in the PCM.** Remove sensitive content from
the media itself before delivery, even with zero handles.

Use one channel layout per automated track or track with a non-unity
fader. Gains range from 0 to 4 in linear amplitude. Combined values must
fit that range. Levels round to eight decimal places on export. Positive
values that would round to silence stop export. Keep non-overlapping
linear fades and automation points on the track's sample grid. A step
becomes a linear ramp spanning one sample, preserving the values on that
grid. At most 10,000 track points per lane and 50,000 total fit, including
split channels and added step points. Very long spans need representable
32-bit time fractions. See the [reader results](AAF_LIBRARY_EVALUATION.md#editable-gain).

The reader accepts constant gain and linear point lists on sound
sequences. On individual source clips it accepts constant gain and
linear edge ramps with a common peak. A bypass override, an unfamiliar
operation, an arbitrary clip envelope or a mismatched channel layout
stops import. Confirm the values in the import review before applying
the edit. The separate Python OTIO converter still exchanges dry cuts.

### Portable edit packages

Use desktop **Delivery → Collect originals** to send editable cuts and one
shared set of whole source files. **This includes discarded passages and
the original file metadata.** For confidential material, remove sensitive
audio from the media, use a trimmed AAF with zero handles and check the
extracted samples before sharing. Check
labels, reel tags and markers for identifying details in either workflow.

1. Choose any combination of OTIO (Clip.1 or Clip.2), FCPXML 1.10 and
   linked PCM AAF. Review the warnings for the selected formats. AAF uses
   only enabled sound tracks and needs matching PCM WAV or AIFF files.
   OTIO and FCPXML can also reference video and muted tracks.
2. Choose **Select media files** and confirm the exact local paths shown.
   Add files from several folders if needed. Unlinked recordings need
   local files first. The limit is 512 selected files and 8 MiB per text
   edit. The [list of media extensions](../aaf/src/package/portable.rs)
   controls which files can be collected. Copying preserves the bytes.
   Playback support depends on the receiving application.
3. Enter a fresh folder name. Choose **Choose destination and check files**.
   Check the paths, file count, SHA-256 digests and size. Files with identical
   bytes share a numbered copy, even if they have different names or file
   clocks. Two different files with the same name remain separate. Allow
   extra space for the edits, manifest and filesystem overhead.
4. **Save portable package** copies and checks the media, then publishes the
   new folder in one operation. **Cancel operation** is available during
   verification and copying. A changed input requires a fresh preview.
   **Save review report** records the options, warnings and media checksums.
5. Send the entire folder. It contains the selected `edit.otio`,
   `edit.fcpxml` and/or `edit.aaf`, a `media` folder and `manifest.json`.
   The manifest uses relative paths. Editor locators contain absolute
   paths to the copies and can reveal the destination folder name.

After moving or copying the folder, use **Relink moved package**. Enter
a new subfolder name (default `Relinked`), choose **Choose package and
verify**, then select the directory containing `manifest.json`. After the
checks pass choose **Save relinked edits**. Open the fresh documents in
that subfolder. They reference the moved media directly. Keep the root
edits and manifest intact for later moves. Save subsequent edits elsewhere.

Verification checks the listed members against their recorded lengths and
SHA-256 hashes. A changed edit or recording stops relinking. Recover a
clean copy or collect again from the source project. Use packages from
trusted senders. A checksum cannot establish who made a package. Other
files added to the folder are outside the manifest. Only packages created
by **Collect originals** support this workflow. Trimmed AAF folders and
OTIOZ archives have different layouts.

### Use part of a long WAV or RF64 recording

1. In **Import Audio**, choose the destination and **Browse WAV or RF64**.
   Pick a local mono or stereo recording at 8–192 kHz in signed PCM16,
   PCM24, PCM32 or Float32. In the browser, selecting or dropping a single
   WAV over 256 MiB also opens this view. The normal desktop path picker
   and multi-file imports still load complete files.
2. Drag the selection to another part of the recording or enter the start
   and end in seconds or `hh:mm:ss.ssssss`. The end is exclusive. Times
   round to the nearest source frame. **Preview selection** plays directly
   from the file. Cancel to stop. Preview can exceed the insertion limit.
3. For a visual overview choose **Scan waveform and cache peaks**. This
   optional scan reads the whole file and shows the first channel as it
   progresses. The local cache stores peaks and block hashes. Reopening
   checks the bytes again to avoid showing stale peaks.
4. **Insert selection** places an independent copy at the playhead. Each
   excerpt can occupy up to 32 MiB of decoded Float32 audio, about 87
   seconds at 48 kHz stereo. Choose a shorter interval if necessary.
   One Undo removes the insertion and any track created with it.

Keep the original recording if you might want more material. An excerpt
has no handles beyond its endpoints. Project saves, recovery and OTIOZ
carry only the imported samples for this source. Other project recordings
may still include their unused audio. The selection name includes the
filename and time range. Check names before sharing a project.

### Link an entire recording

In **Import Audio**, choose a destination and **Browse WAV or RF64**.
Choose **Link entire recording to timeline**. The start and end fields
only apply to a preview or an excerpt. The full clip starts at the
playhead. For several microphone recordings, create a new track for each
and return the playhead to the same starting time before you add it.

The first scan reads the entire recording in small blocks to build an
overview and verify the audio. It can take a while on a slow drive. You
can cancel before insertion. A secure browser context with Web Crypto is
required. Keep the original file available while editing.

Use the regular transport, range playback, trimming, splitting, track
controls and built-in playback effects. The overview shows the source
signal. Zoom in and pause to load more detail. If the drive stops
responding or playback falls behind, check the recording and restart
from the desired position. For sample editing, freezing, native plug-ins
or recording against the mix, work with independent excerpts.

Linked playback converts each source to the device rate. A linked mix
uses the project rate. Both use a band-limited filter for rate changes
and fractional trims. Aligned samples at the same rate pass through
unchanged. The filter uses nearby audio on both sides of an edit. Check
sharp cuts and leave peak headroom, especially at a lower output rate.

When looping a linked project or selection, each repeat starts at the
first frame of the chosen range. Allow a short pause while the editor
buffers the next pass. Playback can continue without screen updates as
long as the browser keeps audio and file access active.

**Save project** keeps a reference for each linked recording. Back up
the recordings alongside the project. The project alone cannot restore
them. Opening a saved project or recovering the arrangement asks you to
locate each distinct recording. A renamed copy is fine if the audio and
format still match. CrispAudio checks the whole recording. Choose again
after a mismatch or cancel to keep the current project.

#### Export a linked mix

Choose the regular mix or range export command on desktop or in a
browser with a direct save picker. Review the duration, file size and
format. Linked mixes use stereo 32-bit float WAV at the project sample
rate. The dialog selects RF64 automatically if the audio exceeds RIFF
capacity, even when another format is selected in settings. Check that
the receiving application can open RF64.

Choose a new name. The desktop app checks available space and accepts
up to 64 GiB per output. It finishes writing a temporary file before
making the result visible. Existing files stay intact. If a recording
becomes unreadable, reconnect the drive, check the link and retry.
A browser may leave an empty file after a cancelled save.

The mix includes clip and track fades, gain, pan, automation, mute,
solo, built-in effects, buses, sends, ducking, master level and the
sample-peak limiter. Keep clips with different output channel counts on
separate tracks. A compressor or reverb can turn a mono clip into stereo.
Disable native plug-ins before export. Listen to the result, especially
modulated effects and echoes, which can differ from live playback.

**Full projects** keep the project duration by default. To keep echoes
or reverb beyond the end, enable **Add … s for effect tails**. The time
shown includes only the extra space needed after existing end silence.
A fade to zero after a clip effect also fades its tail. Put the effect
on a track or bus to let it ring after a clip fade.

**Ranges** always keep the selected length. If the mix has processing
history, CrispAudio starts rendering at project time zero and discards
the audio before the selection. Exporting a short selection near the
end of a long recording can therefore take time.

### Single-file OTIOZ audio

For an audio-only edit, choose **Review cut exchange** and select
**OTIOZ · Clip.1 · Audio** or **OTIOZ · Clip.2 · Audio**. The review
lists the recordings, WAV filenames, durations, byte counts, RIFF or RF64
format and complete ZIP32 or ZIP64 archive size. You can save a
JSON copy of this list.
To proceed, enable **Include the complete recordings listed above** and
choose **Save OTIOZ archive**. On desktop choose a new `.otioz` file name.
CrispAudio writes a temporary file and checks the archive before making it
visible at that name. You can cancel during preparation. Once the final
save starts, Cancel is disabled. If another file appears at your chosen
destination, it stays intact. Choose a different name and save again.

**Desktop export** can package full linked recordings and loaded clips
together. It supports up to 512 WAVs and 64 GiB including the timeline.
A progress bar tracks writes. Keep the original files connected until
the save completes. A changed recording cancels the save.

**Import** accepts archives up to 64 GiB. Above 64 MiB, CrispAudio links
to the recordings inside the selected archive. Check the receiving
editor's ZIP64 and RF64 support before delivery. Browser downloads
use loaded audio only and remain limited to 64 MiB.

**Every included recording is audible outside the edit.** A short cut can
include a whole interview. Muting a clip, disabling a track or lowering
its gain leaves the underlying audio intact. Names, markers and reel
labels may remain visible. For shorter source windows consider
[trimmed AAF](#trimmed-aaf-packages).

The archive contains the flat edit and numbered 32-bit float WAVs made
from each source. Repeated uses of the same source share a WAV. To share
a finished mix with all its processing, use [Export a linked mix](#export-a-linked-mix).
Speed changes use the rendered recording at normal speed by default. The retained
original is then included only when another clip uses it directly. To keep
speed editable, select **Verify and export original audio with OTIO speed
effects**. Review the new list before approving it. This can replace a
short rendered excerpt with the entire original recording. CrispAudio
replays the edit and checks the samples before writing. Check pitch and
speed in the receiving editor. Audio levels and fades use OTIO metadata
which other editors may ignore.

#### Render affected audio for OTIOZ

In **File → Delivery → Timeline exchange**, open **Review cut exchange**.
The processing review shows which settings the selected format can
omit, change or store as metadata. A track or clip number refers to its
position in the current project unless the review names an output lane.

1. Choose either OTIOZ audio version. For clips with a speed change,
   keep the rendered speed copy. Editable speed and selective rendering
   are separate export options.
2. Select **Render affected clips, tracks and routing groups** when offered.
   An effect on one clip creates a new WAV for that clip. Track processing
   such as pan or a track fade creates a stereo stem. Tracks linked by buses,
   sends or ducking share a stem so the mix plays once. Independent cuts
   stay editable. Effect tails can extend the edit or overlap a later cut.
3. Review the new WAV list, length, total size and render details. Save
   the JSON report if you need a record of the processing. Approve the
   complete recordings again and choose **Save OTIOZ archive**.

**The package includes full source recordings on muted tracks.** Anyone
with the archive can listen to material outside the edit. Confirm the
original tracks stay muted in the receiving editor to avoid double playback.
Keep the project for changing effects later. The render record describes
the export and cannot rebuild a live effects rack. Other editors may
ignore CrispAudio level and automation metadata.

Use a [full mix](#export-a-linked-mix) for master gain, master effects,
a limiter or a routed group with muted members. Clear Solo and disable
native plug-ins before selective export. The same browser size and
desktop linked-source rules apply as for other OTIOZ packages.

#### Reopen a packed edit

1. In **Delivery → Timeline exchange**, choose **Import OTIOZ audio**
   and select the archive itself. CrispAudio reads and checks the package in blocks.
   It never opens paths from the timeline or writes extracted WAV files.
2. Review the recording names, channel counts, sample rates, frame counts
   per channel and number of cuts. Check the clock, mix settings and
   warnings. **Save review report** stores these details as JSON.
3. For editable speed, review the input and output samples and enable
   rendering. For a rendered copy the effect is already in the audio.
   Choose **Add as new tracks** or **Cancel**. Undo removes the edit in
   one step. As with ordinary imports, the source pool retains audio for Redo.
4. **At or below 64 MiB**, the imported WAVs are loaded into memory.
   Saving a project embeds them, even in linked mode.
5. **Above 64 MiB**, keep the archive with your linked project. The
   first scan checks every recording and builds its waveform. Watch
   the progress bar or cancel before applying. While editing, keep
   the archive on a connected drive. Closing a project releases the
   file access.
6. On reopen or recovery, select the archive again. A renamed copy
   works. CrispAudio checks all matching recordings in one selection.
   You can also choose each exact extracted WAV or RF64 file. If the
   audio has changed, select the original or cancel. The saved links
   alone cannot recover missing audio.

Use OTIOZ 1.0.0 with a flat audio edit and up to 512 mono or stereo WAVs
at 8–192 kHz. The ZIP and its expanded contents each have a 64 GiB limit.
The timeline limit is 8 MiB. Large archives require Web Crypto in a
secure context. The scan can take several minutes. The desktop app
can package these links again. The reader accepts signed 16-, 24- and 32-bit
PCM and 32-bit float. Web Audio stores samples as Float32, so low bits of
32-bit integer PCM may round. The recording rate stays independent of the
project rate. Every active reference must match a WAV under `media/` by
exact name and every WAV must be used. Declared lengths, rates, channels
and cut bounds must agree with the recordings.

Use the regular OTIO dialog and separately supplied media for external
references, picture edits or other file formats. Small archives can use
ZIP64 headers even for short recordings. CrispAudio accepts single-volume
ZIP64 size and offset fields. Linked imports support RF64 members.
Compressed WAVs, nested directories, data descriptors and other ZIP
extensions remain outside this profile. See [archive limits](TIMELINE_INTERCHANGE.md#ix-08--portable-and-consolidated-delivery).

### Trimmed AAF packages

After selecting the original recordings in the desktop export review,
enable **Copy trimmed WAVs with handles**. Choose 0, 1, 2, 5 or 10 seconds
per side. Zero copies just the edited interval. Extra audio stops at the
original file boundaries. Each cut gets its own WAV, even when two cuts
use the same recording. This mode accepts up to 512 cuts.

1. Enter a new folder name. Choose **Choose destination and preview** and
   select its parent directory. Review the final AAF path, exact WAV bytes
   and each cut's head, duration and tail in sample frames. Leave extra
   space for the AAF and filesystem overhead. Preview writes no files.
2. **Save AAF and WAVs** copies the reviewed sample ranges without
   resampling or mixing. AIFF integer samples change byte order for WAV.
   The default preserves interleaving. All modes preserve bit depth. Ancillary file metadata is
   omitted. File timecode advances to the first copied sample, which can
   fall between picture frames.
3. **Cancel copy** requests cancellation until publication. Wait for the
   result. Cancelled and failed jobs discard staging. The app checks input
   identity, WAV headers and lengths and reopens the AAF before publishing
   the folder in one operation. Existing destinations stay untouched.
   Review again after changing media, folder or handles, or after a failed
   attempt. Use a local filesystem with exclusive rename support.
4. Deliver the entire folder containing `edit.aaf` and
   `media/0001.wav`, `media/0002.wav` and so on. The AAF links the final
   copies by absolute path. Relink them to the new folder after moving if
   required. **Save review report** includes the preview in `aafDelivery`.
   Its `handles` field is null for original links and zero for an exact trim.

### Embedded PCM and split mono

Use **Embed trimmed PCM with handles** for a single portable AAF. Pick the
recordings and handle duration as for trimmed WAVs. Review the sample
counts, channel choices and PCM bytes, then choose **Save embedded AAF**.
The new folder contains only `edit.aaf`. Move that file on its own.
There are no external recording paths in its descriptors. Clip names,
track labels and reel tags still travel with it. Keep the review report
private if it contains original paths. Choose zero handles to exclude
unused samples outside the cuts.

When you [link an entire recording](#link-an-entire-recording) or
[link extracted WAVs](#embedded-pcm-and-split-mono), the project keeps an
audio fingerprint. For embedded export choose **Select original for** each
listed recording. You can select a renamed copy with a `.wav`, `.wave`,
`.bwf` or `.rf64` extension. The audio format and samples must match.
Repeated uses of the same audio with different reel clocks share a
selection. If a project also uses recordings with known file paths,
choose those under **Select original recordings**. Either selection
can come first. Changing a selection clears the preview.

**Preview** reads headers and shows the retained windows.
**Save** verifies every sample of each reselected original
before writing those windows. Even a change outside the cuts stops the save.
Select the matching recording and preview again. You can cancel during
verification. A recording inside an OTIOZ archive or a floating-point link
cannot be reselected as an integer PCM original.

Both trimmed modes offer the following choices under **Stereo recordings**.

| Choice | Result |
| --- | --- |
| Keep stereo | One interleaved source per stereo cut. |
| Split into two mono tracks | Each track containing stereo becomes adjacent L and R tracks. Check panning in the receiving editor. Mono clips occur once on the first track, with a gap on the second. |
| Left channel only or Right channel only | One mono source per cut. The other stereo channel is discarded. Mono clips retain their original samples. |

The limit is 128 tracks and 512 cuts **after** splitting. All five handle
settings use the same clamped integer sample windows. Embedded export
and extraction allow **8 GiB of raw PCM in total**, including one recording
larger than 4 GiB. Use an integer PCM WAV or RF64 source for a long take.
The extractor writes numbered `.wav` files and chooses RF64 when the
padded audio and header exceed RIFF limits. A small cut from an RF64 source
still extracts as a standard WAV. Large AAFs use 4 KiB sectors.
Confirm support above 2 GiB with your receiving editor. Linked AAF,
copied WAVs and selective folders retain their existing format limits.
Allow space for both the AAF and the extracted WAVs. A minute of
48 kHz, 24-bit stereo takes 17,280,000 bytes before handles. Count every
use of repeated media. For larger deliveries, split the edit into several AAF files.

1. Choose **Import embedded AAF**, select a trusted file, enter a new
   folder name and choose **Choose destination and extract WAVs**.
   The reader checks the composition, descriptor and stream lengths.
   It publishes numbered WAVs in a new folder without overwriting files.
   An existing destination stops extraction. You can request cancellation
   while the worker starts, copies or checks the WAVs. If the folder was
   already published, it stays on disk. Wait for the final status before
   disconnecting the drive.
2. Choose **Verify and link extracted WAVs** and select all the numbered
   WAVs together in any order. The scan builds waveforms and checks the
   format and PCM digest of each file against the extraction. A failed
   replacement clears the assignments. Linked audio requires 8–192 kHz
   and Web Crypto. If the batch would exceed 128 MiB as decoded samples,
   this is the only import option. Unsupported files remain on disk.
   For smaller batches you can also choose **Select all extracted WAVs**
   for exact path matching or load recordings individually.
3. Choose **Add as new tracks**. Undo reverses the timeline change.
   The extracted files remain on disk after Undo or cancellation of review.
   Keep them with the project. Select matching recordings again on linked
   project reopen or recovery.

Embedded import expects a single flat audio composition with sample-rate
tracks, a master and a file source per recording, packed little-endian
integer PCM and no external locators. An edit can reuse a recording.
Mixed linked and embedded graphs, compressed audio, external channel maps,
processing beyond [the gain profile](#aaf-levels-and-fades), pan automation
and OMF are outside this profile.
See [verified cases and limits](AAF_LIBRARY_EVALUATION.md).

### Render affected audio for AAF

In desktop **Delivery → Review cut exchange → AAF audio · PCM**, keep
the track faders separate or combine them with automation. Choose
**Render affected clips, tracks and routing groups**. This option
requires processing to render and is unavailable for cuts and gaps only.

1. Review the recordings, processing history and available head and tail
   samples per cut. Confirm **Include the complete recordings listed above**
   only if the recipient may hear the unused passages. To restrict audio to
   selected windows, use conventional trimmed delivery.
2. Choose **Save both AAFs and media in a new folder**. Wait for verification
   to finish. Deliver the entire folder. Both AAFs name the destination
   WAVs by absolute path, so the receiver may need to relink after moving.
3. Open **Timeline.aaf** for playback. It includes affected clips with their
   effect tails, processed tracks and groups that share buses, sends or
   ducking. Other edits keep supported gain controls. Overlaps and changes
   in recording format can create extra tracks.
4. Open **Originals.aaf** separately to trim or rebuild the mix. Playing both
   edits together doubles the audio. The editable version retains the
   participating cuts, their full available handles and supported levels.
   **processing.json** records rendering decisions and settings for review.
   It cannot restore a live effect chain.

The shared `media/` folder contains 32-bit integer WAVs made from the
current project audio. These include current speed-adjusted copies, which
cannot recover earlier versions or editable speed changes. Conversion
from the editor's floating-point samples can change low bits. A nonfinite
sample or any amplitude above full scale, even in an unused passage,
stops publication. Each WAV must fit standard RIFF. All WAVs together
may occupy up to 64 GiB and the processing history up to 8 MiB.

Clear solo, disable native plug-ins, master effects and the limiter, and
set master gain to unity. Resolve muted participants in connected groups
first. Independent muted tracks, picture and markers are omitted. For
a finished master with master processing, use mixdown.

### Render affected audio for XML and loose OTIO

Use this desktop option for an audio-only project when another editor needs
both the processed sound and the ability to slip or recut the original takes.

1. In **File → Delivery → Timeline exchange → Review cut exchange**, choose
   FCPXML 1.10, FCP 7 XML (xmeml v5), OTIO Clip.1 or OTIO Clip.2. Choose one
   format per folder. Keep the current speed-adjusted copies.
2. Select **Render affected clips, tracks and routing groups** when the
   review identifies processing to render. Check the file list, effect tails,
   gain warnings and **Available handles by clip**. The handle counts use
   source samples. Render lengths and tails use the project sample rate.
3. **Anyone receiving the folder can hear unused passages.** Check that you
   may share the entire recordings. Approve the file list, enter a fresh
   folder name, choose **Save both edits and media in a new folder** and
   select its parent. A new review requires fresh approval.
4. Send the whole folder. Open `Timeline` for playback. Open `Originals`
   separately to adjust the cuts. Playing both at once doubles shared audio.
   Both reference the same numbered WAVs in `media/`. Keep `processing.json`
   with them for the render settings. Keep the native project to change
   effects, buses and routing.

| Destination | Processed timeline | Editable originals and transfer |
| --- | --- | --- |
| FCPXML | Keeps compatible linear edge fades and clip gain. Prints nonlinear or overlapping fades. The storyline can extend to the next picture frame. | Uses the original trims at rational times. The XML contains the destination path. Relink after moving. |
| FCP 7 XML | Prints fades and clip levels above 3.98109. Pads the end of a rendered tail with silence when necessary. | Preserves eligible matching linear crossfades. Use whole-frame cuts, source offsets and timecodes. For subframe cuts use FCPXML or OTIO. Relink after moving. |
| Loose OTIO | Prints levels and fades that a reader could ignore in private metadata. Unaffected cuts remain editable. | Keeps compatible gain and automation in CrispAudio metadata. Keep the relative `media/` paths together and relink if requested. |

Both processed XML formats multiply a constant fader into editable clip
levels when the result fits. A printed clip already includes its input gain.
By default, a track with gain automation, pan, track effects or an
out-of-range product becomes one stereo WAV. Connected sends, buses and ducking render together.
The dry XML retains supported clip controls. Track faders and automation do
not transfer as live track controls. Check the dry edit's warnings before
auditioning it, especially where the project was silent.

The folder excludes muted tracks and retains complete current recordings
from participating tracks. Earlier source revisions are excluded. Clear Solo,
disable native plug-ins and use a neutral master. Use a full mix for master
processing or a connected group containing muted tracks. Picture, graphics
and captions require a different export. Mono and stereo WAVs use signed
32-bit PCM at 8–192 kHz. Conversion can change low bits. Samples outside
full scale, including unused passages, stop publication. Each WAV must fit
standard RIFF. Combined WAVs are limited to 64 GiB, each edit to 512 media
references and each text file to 8 MiB. The writer checks the staged audio
and documents before publishing and leaves an existing folder intact.

### Editable XML gain automation

In an audio-only desktop XML review, select **Render affected clips, tracks
and routing groups**. When an audible track has gain points, select
**Keep compatible gain automation editable** to try clip keyframes in
`Timeline`. Review the new file list and approve it again. Leave the option
off for a rendered track if the receiving editor ignores keys or changes
the sound. Ordinary cut exports and the separate `Originals` XML still
omit track automation.

- **Final Cut Pro XML** uses dB keys at source times. Two adjacent samples
  mark each jump. Extra points reduce the difference between linear gain
  and linear dB interpolation. Compatible linear edge fades stay separate.
  A keyed level at or below −96 dB, including silence, or above +12 dB
  requires a track render.
- **Premiere and Resolve via FCP 7 XML** use Audio Levels in linear units.
  Points must fit whole source frames. For a jump, the timeline splits
  the clip at the exact frame, preserving the source offset on each side.
  CrispAudio renders the track if the jump falls between sequence frames
  or source samples, or if the split would break a link group. Zero
  remains zero. Independent fades are in the media.
- **Both** use the original project clock to compute gain at trim boundaries.
  A clip render includes its own effects, gain and unsupported fades. The
  track envelope and fader then apply once, including during the tail.
  Check notices for tracks that required rendering. In `processing.json`,
  `gainAutomation` lists the original track number, fader, points and
  output counts. The logical count excludes duplicate stereo keys.
  `gainFallback` lists automated tracks baked into WAVs.
  A compatible automated edit can share just one recording with its
  originals, with no additional WAV.

On import, keep **Apply imported gain, fades and gain automation** enabled.
CrispAudio places the combined levels on unity-fader tracks. Neighboring
clips can move to separate tracks to keep each side of a jump independent.
Changing a returned fader affects those new tracks. Keep the project for
the original fader, exact step controls and curve handles. Compare
`Timeline` with a reference mix before relying on the receiving editor.

### Optional OTIO converter and handles

The separate Python utility can consolidate files with handles. The app
never starts it. Use a Python 3.12 virtual environment in the checkout
and install `pyaaf2==1.7.1`. Use trusted exchange files.

1. Link the original PCM WAV or AIFF files in the desktop project. Choose
   **Review cut exchange → OTIO · Clip.2** and save the cut list. A web
   upload with no path needs a linked source first. Review the mix and
   mute decisions. The AAF contains dry edits on enabled audio tracks.
2. Pass each distinct active recording with its own `--media` option.
   The selected file must match its exact local file URL. The converter
   never opens paths from the document on its own. Use new output names.
3. On return, convert a supported linked AAF into OTIO. In Delivery choose
   **Import OTIO cuts**, confirm channel counts and relink the recordings.
   Check the sequence clock and source offsets before adding tracks.

```sh
python3 -m pip install pyaaf2==1.7.1
python3 scripts/aaf_exchange.py export cut.otio linked.aaf --media mic.wav --media room.aiff
python3 scripts/aaf_exchange.py export cut.otio short.aaf --media mic.wav --media room.aiff --handles 2
python3 scripts/aaf_exchange.py import short.aaf return.otio
```

**Privacy and handles.** The linked export references entire originals,
including discarded passages. The consolidated export writes one new integer PCM WAV
per cut in `short.media/`, with up to two seconds before and after it.
Allowed handle lengths are 0, 1, 2, 5 and 10 seconds. Zero copies only the
used interval. The JSON result reports the actual head, tail and duration
in sample frames. Append `--dry-run` to either export command to preview
the paths, available audio and total bytes of new WAVs without writing
files. The byte count excludes the AAF. Check those files and paths before sending them. Provide
the adjacent media with the AAF. Locators are absolute, so a moved package
may need relinking. The destination filesystem must support hard links
for publication without overwrites.

**Scope.** The converter accepts a flat composition, cuts and silence,
one linked interleaved mono or stereo source slot per file and sample-based
audio edits. Use 16-, 24- or 32-bit integer PCM with one sample rate per
track. Use frame-aligned sequence timecode. Subframe file origins round
down in the timecode slot and retain the remainder in a CrispAudio tag.
Other applications may ignore the tag. Picture, muted tracks, link groups,
markers, processing and mix automation are omitted. Split channels, embedded
audio, fades, effects, arbitrary mob chains and OMF are outside this profile.
The limits are 64 MiB AAF, 8 MiB OTIO, 128 tracks, 10,000 items and 512
sources or consolidated clips. DAW compatibility remains to be tested.

## Regions, naming and summing stems (local 0.11.0)

Save source selections as named regions in Source Editor → Ranges, or reuse the
project's existing named sections. Delivery → Named regions creates an independent
export for each interval, clipping caption sidecars to that interval. Names and
metadata is collapsed initially. Filename templates accept {project}, {region},
{track} and {index}; the unique suffix protects existing files. Title, artist and
comment are embedded as RIFF INFO in WAV, including odd-length mono PCM, and saved
in every delivery manifest. Other formats currently retain these fields in the
manifest, not embedded container tags.

Solo stems preserve the existing solo/master behavior. Pre-master summing stems
instead export individual contributions to the master input, including complete
upstream sends/buses/ducking and track processing. Other master contributions route
to a silent export-only sink. Master gain, master inserts and output limiter are
excluded. Sum every contribution to reconstruct the pre-master mix; apply master
processing once afterward. Only tracks/buses with a direct output or send to the
master are eligible. The open project and routing remain unchanged.

Queue snapshots use a separate IndexedDB database. Media with linked paths stays
linked; generated audio is embedded for recovery. Every runner persists its job
before publishing output. Cancellation and app closure retain retryable snapshots;
retry always chooses a fresh output name. Large unlinked sources above the existing
256 MiB recovery bound require a linked project first.

### Saved queue recovery (0.11.2)

Queue entries and immutable audio snapshots are separate IndexedDB records. Existing
0.11.0–0.11.1 records migrate in one transaction. Phase updates write only changed
entries; retries share the original snapshot. Opening the application restores
history without loading linked files or decoding audio. Interrupted jobs await an
explicit Retry, which loads the saved session and chooses a fresh output filename.

Failed/cancelled entries have a media-review action. Locate missing media there to
update that saved export's snapshot; the current editing session stays unchanged.
Retry rejects unavailable required audio before writing an export. Queue entries
can be removed individually; Clear finished exports removes done/cancelled entries,
retaining failed and active work. These actions remove saved queue data, never
output files. Snapshots are collected only when no remaining entry references them.
