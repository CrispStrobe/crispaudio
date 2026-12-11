# Delivery, portable media and cut exchange — local 0.9.1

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
   Audio is decoded in memory. Desktop video selection attaches picture only.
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
containers, disabled clips, generators, retimes, unsupported effects and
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
tracks. Unlinked audio becomes a missing reference. Retimed derivatives are
ordinary clips. FX, gain, pan, automation, routing, fades, transitions, solo,
composition, titles, captions, take comps and transcripts are omitted.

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
this profile. The mix, routing and effect omissions described under OTIO
still apply. Other formats currently export these overlaps on separate lanes.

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

The reader resolves original media, the primary storyline, gaps and one
level of connected audio and picture. It maps roles to track names,
retains disabled lanes and computes connected positions relative to each
trimmed parent. An audio clip can extend across several picture edits.
Proxies and missing originals require manual relinking. Unsupported timing,
nested storylines, generic clip containers, compound or multicam references,
auditions, transitions and partial channel routing block the selected project.
Use a simplified export for those edits.

For export, choose **Review cut exchange → Final Cut Pro · FCPXML 1.10**.
A visible bottom picture layer forms the primary storyline. Audio-only sessions and hidden backgrounds use a
gap with connected clips. Picture cuts must align to frames. A partial
final frame adds a short, reported gap. Audio positions and source trims
keep rational sample timing. The output is a standalone document.

A linked same-file A/V pair with matching clocks, name, enabled state and
synchronized trims can retain split audio boundaries in one asset clip.
Slipped edits, separate recordings and embedded audio without its original
path use independent clips. Review the link warning and reconnect originals
on return. Offline placeholders require relinking. Check paths, roles,
marker ranges spanning cuts, dimensions and warnings before sharing.
The [editor return exercise](TIMELINE_INTERCHANGE.md#editor-return-exercise)
describes what still needs testing in an editor.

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
