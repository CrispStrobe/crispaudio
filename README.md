# CrispAudio

**Record, edit and mix audio. Build sound effects, process voices and cut video in the same project.**

CrispAudio is an audio workstation with a multitrack timeline, a source waveform
editor, a sound-effect synthesizer and voice-processing tools. Use it for spoken
recordings, interviews, voiceovers, sound design and videos with several audio
sources. The interface supports English, German, keyboard shortcuts and touch.

[App Store](https://apps.apple.com/app/crispaudio/id6791876962) · [TestFlight](https://testflight.apple.com/join/YpRwC6wF) · [Try the web app](https://crispaudio-psi.vercel.app) · [Download builds](https://github.com/CrispStrobe/crispaudio/releases) · [Roadmap](PLAN.md)

[![CI](https://github.com/CrispStrobe/crispaudio/actions/workflows/ci.yml/badge.svg)](https://github.com/CrispStrobe/crispaudio/actions/workflows/ci.yml)

This guide describes the current source tree. Published builds and the web app
may have fewer features. The App Store currently carries iOS **0.3.0**; the native
Mac editor and iOS **0.13.0 (14)** are in TestFlight; external testing awaits Apple
Beta App Review. See [platform and release status](docs/RELEASE_STATUS.md).

## Start a project

1. Open **File → Sample sessions** to try an audio mix, a video with music and
   titles, or a recording with alternate takes. **Sample walkthroughs** guides
   you through recording, comping, mixing and video editing.
2. Import your recordings into **Timeline**. In the desktop app, drop an MP4 onto
   the window to import linked picture and camera audio. Use the media workspace
   to manage sources and synchronize separate microphones or cameras.
3. Select a clip and enable **Move & trim** to move it or drag its start/end
   handles. Right-click a clip, or hold it on touch, for editing actions.
4. Press **Space** to play or pause. Open **Mixer** to adjust levels and effects,
   or press the red **Record** button to capture a microphone. The arrow beside
   Record opens input, take and recording settings; input meters stay visible
   while the dialog is closed.
5. Save the project to continue editing later. Use **Export** for audio or
   **Delivery** for ranges, regions, stems, video and queued outputs.

On macOS, secondary tools live in the desktop menus. **Find command**
(⌘/Ctrl K) searches the same actions; touch users can use the tabbed ribbon.
**Settings → Playback device** selects speakers or headphones and provides an
output test. On macOS this changes the system output for all apps.

[Sample sessions](docs/SAMPLE_SESSIONS.md) · [Guided walkthroughs](docs/SAMPLE_WALKTHROUGHS.md) · [Timeline controls](docs/TIMELINE_UX.md)

## Edit and organize audio

- Arrange audio clips on multiple tracks. Split, trim, slip, copy, cut and paste;
  use snapping, sample/frame nudges and numeric position or duration fields.
- Select time ranges to audition, loop, export, lift, extract or insert silence.
  Ripple, rolling and slide trims help adjust edits without rebuilding the sequence.
- Link audio with picture, group clips for shared edits, lock tracks and control
  which tracks participate in ripple edits.
- Fit the whole project, zoom to samples or frames, adjust track heights and hide
  optional panels. Choose normalized or mix-level waveforms in View, or override
  the display for one track in its context menu or Track Settings. Built-in segment
  effects refresh the waveform during continuous slider adjustments (clips up to 60 seconds);
  an FX label distinguishes processed, updating and source-only views. Native
  inserts and track/master effects are not included in this display.
- Edit slider readouts with exact numeric entries. On touch screens, drag a number up or down to adjust
  it, or tap to type; Enter confirms and Escape cancels a typed draft.
- Organize tracks in collapsible folders with shared selection, mute and solo.
  Track and clip selection have separate visible highlights.
- Shape clip/track fades and crossfades with live visual feedback. Floating
  inspectors let you listen and adjust while keeping the timeline in view.
- Change speed, reverse audio or video, preserve voice pitch during time changes,
  or transpose pitch. Retained originals allow further changes and restoration.

[Timeline editing](docs/TIMELINE_WORKFLOW.md) · [Precise placement and keyboard editing](docs/FAST_EDITING.md) · [Track folders](docs/TRACK_FOLDERS.md)

## Clean up a source recording

Select a clip and open **Source Editor** for detailed work on its source window.

- Zoom to individual samples, select channels and snap boundaries to zero crossings.
  Make several separate selections and loop them for listening.
- Preview normalization, silence, DC removal and protective fades. Find the useful
  sound within surrounding silence, or keep a selected interval.
- Switch **Original / Preview** beside the play button while listening. A short
  crossfade keeps your position; loop changes, cleanup previews and Reset keep
  playing. The cursor follows your selected ranges. Changing the normalization
  target updates an active normalization preview.
- Apply a preview as one undoable edit. Originals remain available for restoration.
  Source audition plays source audio; timeline FX belong to arrangement playback.
  On Mac, external effects also offer an opt-in **Native · 48 kHz** mode: use the
  same Play/Stop, adjust parameters and compare Original/Preview while listening.
  It supports one contiguous selection (at least 2048 samples) in mono/stereo
  44.1/48-kHz clips up to two minutes. Native converts to 48 kHz for listening;
  Apply retains the source rate. Rendered stays the default; **Render preview** prepares the audio for Apply. Monitor gain
  and output protection affect listening only. FX changes refresh a labelled
  source-rate waveform snapshot after a short pause, within a memory limit;
  playback continues. Analysis and Apply use explicitly prepared audio. [Details and limits](docs/SOURCE_EDITING.md#native-external-effect-preview).
- On Mac, **Render preview** uses the decoded audio shown in the editor for both
  imported and generated sources. It supports mono/stereo clips up to two minutes
  at integer sample rates from 8 to 192 kHz, keeping the source rate and exact clip
  length. It processes the visible clip before applying your selected ranges and
  channels; other samples stay unchanged. Closing or changing the edit discards an
  unfinished preview. [Rendered effect previews](docs/SOURCE_EDITING.md#rendered-external-effect-preview).
- On Mac, revise a saved external effect under **External effects → Edit saved effect**.
  Expand **Ranges & channels** for exact sample boundaries, separate ranges or one channel.
  Render from the retained original and Apply one undoable replacement. Trimmed
  clips keep their earlier FX history. Single effects support bounded mono/stereo
  44.1/48-kHz audio. Verified mixed histories can replay external effects, basic
  audio/channel tools, built-in chains and filters, de-hum, spectral attenuation
  and short-peak declipping in order. Choose the saved external effect to change
  from the dropdown; every other operation keeps its settings and selections.
  Mixed replay currently allows eight operations and a 30-second first window.
  Basic audio/channel stages and full-window sample checks remain cancellable
  during preparation. [Measurement scope](docs/SOURCE_REPLAY_MEASUREMENTS.md).
  Older mixed histories without saved processing windows remain unavailable.
  [Saved-effect editing](docs/SOURCE_EDITING.md#edit-a-saved-external-effect).
- Enable **Live effects**, then press Play to adjust high-pass, low-pass and output
  while listening. Arrange up to six high/low-pass, level and clipper effects, with
  individual bypass and reorder controls. Structural edits stop audition.
  The waveform follows adjustments automatically within its preview
  budget; Original/Preview switches smoothly. **Prepare** creates a fixed preview
  for analysis, loudness matching and Apply; originals remain available.
- Open **Channels & repair** to invert polarity, swap L/R, average stereo into
  both channels, or copy one side to the other. These work on the selected ranges.
- Repair an isolated click by selecting its damaged samples (up to 1 ms). Choose
  the affected channel, turn zero-crossing snapping off, and use **Zoom to selection**.
  Leave two clean samples on either side. Audition adds 100 ms of context.
  Prepare, compare Original/Preview, then
  Apply; the original remains available. Long gaps and clipping need other tools.
- Under **Restoration**, use a logarithmic spectrogram or exact numeric frequency
  bounds to select bands. Prepare de-hum at the measured mains frequency,
  attenuate a frequency band selected in the spectrogram, or estimate short
  hard-clipped peaks. Compare Original/Preview, then Apply. Preparation is cancellable.
  A separate audition level keeps saved audio unchanged; hot sources get monitor headroom.
- Under **CrispASR audio tools** (desktop), separate dialogue from music or keep
  any stem of the selection, split a whole clip into stem tracks, or resynthesise
  damaged speech with a generative model. Models are local files you choose.
- In **Workspace → Text** or a source transcript, transcribe with CrispASR using
  native word timestamps and optional speaker labels. The default Cohere
  Transcribe 2 Nano preset downloads on first use; Cohere, Parakeet, Whisper and
  other backends are selectable. Long recordings are streamed in five-minute
  disk-backed chunks, and the panel requires a lawful-basis/consent affirmation.
  Diarization is per recording only — no 1:n identification, voiceprints or
  speaker database.
- Inspect peak, RMS, DC offset, clipping, loudness and true-peak readings. Open a
  spectrum or spectrogram and adjust its analysis settings.
- Save selections as named regions for later delivery. On macOS, apply supported
  Audio Unit or VST3 effects to the selected source window. Preview compensates
  reported plug-in latency and keeps the clip length; Apply retains the original.

[Source editing and continuous comparison](docs/SOURCE_EDITING.md) · [Restoration tools and limits](docs/RESTORATION.md) · [CrispASR audio tools](docs/CRISPASR_AUDIO.md)

## Record and choose takes

Record directly into an audio track, with device/channel selection and optional
input monitoring. Under **Input → Cue mix**, adjust cue level, pan/mono and, on
Mac, optional native track inserts. Cue changes leave recorded takes dry. In the
default **Compatible** mode, native insert monitoring is buffered (85.3 ms per input rack at 48 kHz, plus plug-in latency); its delay is
shown. The cue uses the current playback output. Add an audible bar-based count-in or project-audio pre-roll,
with both kept outside the published take. Recording options also include punch
ranges, loop takes and simultaneous capture into up to eight armed tracks. Input calibration can
measure a real return path, or you can enter a known correction.

On Mac, **Input → Mode → Native · Preview** uses a native audio clock, explicit
input channels and a separate monitor output. First-use Record asks for microphone
access; device selection does not. The existing Record button and
meters work in either mode. Stop also cancels native helper preparation. During native recording, **Monitor mix** adjusts backing
and output levels, mute and each prepared input cue without changing the project
or dry recordings. Type exact fader values; muted faders remember their level.
Native placement correction is separate from compatible calibration. In recording
settings, expand **Recovery**, find retained recordings, then **Review → Import takes**.
Interrupted takes are labelled incomplete; fully finished recordings are reconciled
separately. **Next** continues a longer search; verification shows progress and can
be cancelled. Converted audio stays in memory until Import; failed preparation
cleans up its owned conversions. Import adds the whole
group with one Undo action and saves a duplicate check with the project. Originals
remain on disk. Hardware timing/load checks are
still pending; keep using Compatible for established workflows until qualification.

Audition an original take or listen to its comp through the project mix. Choose
parts of different takes, edit region boundaries and crossfades, replace or remove
regions, and save named comp versions. Recorded originals remain available.

Choose **Edit → Track Templates…** to add a mono, stereo or speech low-cut track.
Under **Save from track**, name and save your own input/FX setup. Templates keep
level, pan, waveform display, recording timing and saved FX settings; audio,
takes, automation and routing stay in the project. New tracks use the default
input with monitoring and arming off. Check channel and latency before recording.
Your templates stay on this device. On touch, use the Edit ribbon or Track Settings.

[Recording and take review](docs/RECORDING_REVIEW.md) · [Cue mix and native monitoring](docs/RECORDING_CUE.md)

## Mix, automate and compare

- Use track and master faders, pan, mute/solo and stereo peak/RMS meters with
  clipping and peak hold. Monitor volume is separate from the saved master level.
- Add clip, track, bus and master FX: high/low-pass filters, bell/shelf EQ,
  compression, distortion, bit crushing, ring modulation, delay, chorus and reverb.
  EQ has an interactive response graph; dynamics show gain reduction.
- Route tracks through buses and pre/post-fader sends. Use a sidechain source to
  duck another track, and protect the output with the master limiter.
- Automate gain and pan; delay mix/feedback/time; chorus mix/depth/rate; ring
  modulation mix/frequency; and bit-crusher, distortion and reverb mix.
- Shape envelopes with points, Linear/Step curves, easing curves and Bézier handles.
  Copy and stretch compatible envelopes. Read follows existing automation;
  Touch/Latch/Write record passes for review. Clip/master FX have automation inspectors.
- Compare saved **Mix A/B** versions with optional loudness matching. Source
  Original/Preview also offers monitor-only matching for measurable mono/stereo
  selections of 0.4–120 seconds. Measure LUFS
  and estimated true peak, then review a loudness adjustment before applying it.

To reduce track processing, use **Freeze track** in the track’s **…** menu or
**Track Settings**. Choose a tail for delay/reverb. Clips and effects stay available
through **Thaw track**; mixer level/pan/mute/solo remain live. Both actions support
Undo; Mix A/B restores can adjust the live frozen mixer controls.
[Supported tracks, storage and limits](docs/TRACK_FREEZE.md).

On macOS, discover AU/VST3 effects and add them to clip, track, bus or master
racks. **Live** playback keeps native effects running through pause and loops.
Reordering effects rebuilds the processing chain, including effects of the same type.
Adjust faders, pan, mute, solo, sends, plugin parameters and bypass while listening;
track meters and master loudness remain visible. Seeking rebuilds effect history.
Use the compact **Live / Preview** selector beside Play for a rendered fallback.

Use **VST3 folder…** to add effects from another location. The Mac app remembers
up to eight selected folders across launches. If an older selection or an external
drive is unavailable, select its folder again.

The Mac app also remembers selected media and project files. Use **File → Media
Folder Access…** for a folder of linked recordings. Most single-file Mac exports
use just the Save dialog. Exports to other drives and projects saved with separate
audio assets may ask for their output folder once; later work in that folder reuses the selection. After restarting the app, macOS bookmarks can recover renamed or moved sources
when their identity is still available. Existing paths stay unchanged. If a drive
is unavailable or a move cannot be resolved, use the relink picker when opening
the project.

Native inserts include generic parameter controls, saved state and rack copy/paste.
Mac Live playback records track level, pan and built-in effect wet/dry mix
passes in Touch, Latch or Write, with review before applying and one Undo. Mix
passes support delay, chorus, reverb, distortion, ring modulation and bitcrush.
Delay time and feedback, chorus depth and rate, and ring frequency can also be
recorded on tracks, clips and master while retaining effect history and oscillator
phase. Open a clip or master effect’s automation inspector to record a pass there.
The same effect knobs can be adjusted live; Undo keeps playback running.
Built-in clip/master inspectors also let you tap to add points, drag them with a
mouse or finger, and type values in %, ms or Hz. Numeric edits preview on the
graph; Apply saves one Undo. Recording stays in a collapsed section.
For AU/VST3 parameters, expand the insert and use the automation icon beside a
knob. Tap the graph to add a point, drag points or enter time and values in the
plug-in’s units, then choose Linear or Step. Apply saves the draft with one Undo.
For recorded passes, expand Record pass, arm Touch, Latch or Write, play and
adjust, then stop to review and Apply. Dense curves show an overview; the point
index reaches every stored point.
Use the inspector’s **…** menu to select a range, then drag across the graph or
enter its start/end. Copy that curve, paste at the playhead, or fit it to another
range. Select a point and choose **… → Shape segment** for easing presets or
custom Bézier handles. Use shape updates the inspector draft; Apply saves one
Undo. Selecting an interior point reopens an intact saved shape. Track lanes use
the same compact shape controls for gain, pan and effects; their Apply button
commits the shape directly as one Undo. Info contains full names, units and guidance.
Built-in inspectors share clipboards with track lanes. Native copies match
the same plug-in, parameter and range. Paste stays in the draft until Apply and
protects the surrounding curve with one-sample guards. Track-lane paste opens a
compact review: enter time and length, compare the current dashed curve with the
proposed solid curve, then Paste. The info button explains the range and boundaries.
Curves are saved with the project and run in Live, Preview and GUI export.
Clip curves follow moves, nudges, paste and speed changes. Splits, trims and
source slips preserve curves at their existing timeline positions. Ripple edits
retime curves in the selected scope, including master curves when global retiming
is enabled. Clear a curve to return to its static knob. Parameter changes use processing
blocks rather than sample-accurate events.

Structural edits and other built-in effect changes restart live playback. To record
a microphone with native effects in the session, CrispAudio first prepares a fixed wet backing
mix. Backing and capture share one clock; takes stay dry. Cue mix can apply
buffered native track inserts while monitoring.
Live and Preview playback and microphone recording support a monitor-only
metronome with bar accents; switch it on in the musical timing controls. Clicks
follow playback and recording loops, continue after the backing ends, and stay
out of exports, recorded input routing and mix loudness readings. Low-latency native input DSP, wet capture, independent headphone mixes and custom
plug-in windows remain pending. Native playback processes at 48 kHz and converts other source rates
when needed.

[FX and automation](docs/DAW_EFFECTS.md) · [Clip/master recording passes](docs/SCOPED_AUTOMATION_PASSES.md) · [Mix A/B and export review](docs/MIX_REVIEW.md) · [Native playback](docs/NATIVE_PLAYBACK.md) · [Native effect support](docs/MEDIA_FORMATS_AND_LICENSES.md)

## Work with video

- Arrange linked sound and picture on a shared timeline. Add ordered picture
  layers, hide or lock layers, and preview the composition in a larger viewer.
- Trim source In/Out points and insert, overwrite or append footage. Edit
  transitions, color, orientation, position, scale, rotation, crop and opacity;
  keyframes animate supported transforms.
- Add titles, full-frame title cards, lower thirds, still images and reusable
  title presets. Use light, accent, minimal and diagonal-cut lower-third designs,
  centred title/outro cards, any installed font,
  editable colours, opacity and a diagonal cut, and import
  PNG/JPEG/TIFF/SVG/PDF/PPTX/PPT artwork; presentations can fill a whole slide
  sequence. Edit captions,
  import/export SRT or VTT, and choose caption sidecars or burned-in subtitles.
  Preview safe-area guides help place text.
- Synchronize separate recordings and correct offset/drift. For aligned cameras,
  build a multicam scene and switch angles while the independently mixed audio
  continues.

[Media workspace](docs/MEDIA_WORKSPACE.md) · [Picture layers, graphics and multicam](docs/EDITOR_CHECKPOINT.md) · [Title cards and lower thirds](docs/TITLE_CARDS.md) · [Graphics and platform roadmap](docs/GRAPHICS_ROADMAP.md) · [Title templates](docs/TITLE_TEMPLATES.md) · [Video codec licensing](docs/VIDEO_LICENSING.md) · [Color](docs/VIDEO_COLOR.md) · [Orientation](docs/VIDEO_ORIENTATION.md)

## Procedural sound beds for video

Use **Timeline → Tools → Sound Beds…** or the CLI to generate an original
instrumental underscore from 24 curated presets (warm/brand, minimal/studio,
gentle rhythmic, calm/cinematic and stingers). The engine is deterministic DSP +
music-theory (no samples, no model weights, no network) and inserts as a normal
undoable stereo track. See [Sound beds](docs/SOUND_BEDS.md).

```sh
crispaudio sound-bed --preset warm-teal --duration 30 --seed 0 --output bed.wav
```

## Edit speech and voiceovers

Use a transcript to find and select passages, remove timed words across sound and
picture, or paste a shortened transcript and review which passages to keep.
Source transcripts map through trims, repeated clips, speed and reverse. Correct
words and speaker labels, search occurrences and organize named sections.
**Tighten pauses** finds silences between speech with a local voice-activity model
and shortens them across every lane in one reviewed edit, with or without a transcript.

Transcribe in the app with **CrispASR** (Workspace → Text, or Source transcript),
or import JSON, SRT or VTT from CrisperWeaver and other tools. TTS remains in
CrisperWeaver; CrispAudio no longer creates text-to-speech.
Import JSON, SRT or VTT on desktop, mobile or the web. CrisperWeaver’s current standard
JSON export supplies cue times; word cuts require a genuinely word-timed JSON
file. Imported word timing is guarded against later arrangement changes.

[Transcript import and speech editing](docs/SPEECH_EDITING.md) · [Keep-text editing](docs/KEEP_TEXT_EDITING.md) · [Interview walkthrough](docs/INTERVIEW_WALKTHROUGH.md)

## Design sounds, process voices and add notes

**SFX** creates sounds from sine, square, sawtooth and noise sources. Start with a
preset, then adjust envelopes, FM, vibrato, arpeggiation and effects. Lock parameters
while mutating a sound, compare/morph A/B versions, inspect waveforms and spectra,
and export audio or load/save JSON presets. Preset links share settings; **Send to timeline**
adds the sound to a project.

**Voice** loads or records audio for voice presets, pitch/time/formant processing
and effects. Compare source and processed sound or A/B versions, inspect the result,
then export it or return it to a timeline clip.

**Musical tools** add tempo/time-signature settings, a bars/beats ruler, musical
snapping and a metronome. The piano roll supports note editing, velocity,
quantization, basic sine/bell instruments and controller capture alongside timeline
playback. Apply a pattern as an editable audio clip or export a MIDI file. MIDI
file import and full live instrument-track sequencing are not available.

[SFX guide](docs/SFX_WORKFLOW.md) · [Musical time](docs/MUSICAL_TIME.md) · [MIDI and piano roll](docs/MIDI.md)

## Save, export and deliver

Save projects with embedded or linked audio, recover autosaves, relink missing
media and collect portable projects. Import/export track arrangements when reusing
material between projects. Undo/redo covers editing and processing workflows.

Export a whole mix, selected range or clips, named regions, or track/bus stems.
Delivery includes presets, output naming templates, WAV metadata and a cancellable,
restartable queue. Choose solo stems for isolated listening or pre-master summing
stems for supported mixes. Export video with captions. **Review Export** plays
the saved file and shows its audio measurements and file information.

## Exchange a timeline

Use **File → Delivery → Review cut exchange** to check timing, source files
and processing that the receiving editor may omit. Keep the CrispAudio
project for further editing.

| What the recipient needs | Choose | Audio included |
| --- | --- | --- |
| Editable cuts with media supplied separately | [OTIO](docs/DELIVERY.md#otio-cut-exchange), [FCP 7 XML](docs/DELIVERY.md#final-cut-pro-7-xml) or [FCPXML](docs/DELIVERY.md#modern-final-cut-pro-xml) | References to the recordings |
| One file with audio and editable cuts | [OTIOZ](docs/DELIVERY.md#single-file-otioz-audio) | Complete recordings, including unused passages |
| Only the chosen cuts and optional extra audio on either side | Desktop [embedded AAF](docs/DELIVERY.md#embedded-pcm-and-split-mono) or [trimmed WAVs with AAF](docs/DELIVERY.md#trimmed-aaf-packages) | Set handles to **0 s** for just the cuts |
| A processed mix and a separate edit for revisions | Desktop [selective AAF](docs/DELIVERY.md#render-affected-audio-for-aaf) or [XML and loose OTIO folders](docs/DELIVERY.md#render-affected-audio-for-xml-and-loose-otio) | Shared WAVs with complete recordings and rendered effects. Open **Timeline** and **Originals** separately |

**Long recordings.** Under **Import Audio → Browse WAV or RF64**, choose
[Link entire recording to timeline](docs/DELIVERY.md#link-an-entire-recording).
On desktop, **Embed trimmed PCM with handles** accepts up to **8 GiB of
integer PCM** across all cuts, including a single cut over 4 GiB. Select
each linked original again when prompted. CrispAudio verifies the audio
even if you renamed the file. To reopen the AAF, choose **Import embedded
AAF** and **Verify and link extracted WAVs**. Keep those files with your
project. See the [AAF guide](aaf/README.md) for limits and tests.

For OMF 2, the [workstation test files](docs/OMF_QUALIFICATION.md) are
available to developers. CrispAudio cannot yet import or export OMF.

**Picture speed, freeze frames and reverse in OTIO.** With FFmpeg on desktop,
import freezes and **0.25× to 4×** forward or reverse speed changes at **23.976, 24, 25, 29.97, 30,
50, 59.94 or 60 fps**. Match the project rate to the camera and the edit.
CrispAudio uses the exact fractional rates behind the three decimal labels.
The first [216,000 frames of each recording](docs/OTIO_PICTURE_SPEED.md#use-a-later-part-of-a-recording)
are available for these effects. That covers one hour at 60 fps or two
hours at 30 fps. Each cut can use up to 3,600 input and 3,600 output frames.
The default export references silent MP4 copies. Sound follows its own track.
To [return editable speed effects](docs/OTIO_PICTURE_SPEED.md) after
reopening a project, keep the original camera file and its CrispAudio
MP4 in place. Desktop checks both files before referencing the original.
Trim on whole frames in both versions. At half speed, trim in steps of
two output frames. You can trim a freeze by a single output frame or
split it anywhere on the frame grid. Both halves hold the same image.
For [reverse picture](docs/OTIO_PICTURE_SPEED.md#reverse-a-picture-interval),
choose what the source range means when the OTIO file leaves that ambiguous.
Review shows the speed, input/output counts and first and last displayed
camera frames. At faster reverse speeds, the lowest selected frame can be
skipped. A separate buffer limit allows 32 **input** frames at 1920×1080
or eight at 3840×2160, before pictures are repeated or skipped. Shorten a larger
reverse interval before importing. Sound remains independent, and editable
reverse returns still need checking in the receiving editor.

**Editable captions.** When a Final Cut sequence has several subtitle
languages, select one **Caption role** or skip captions. Edit the selected
track in **Titles and captions**. For a flat FCPXML 1.10 return, enable
[Include caption text and timing](docs/DELIVERY.md#editable-fcpxml-captions).
This shares the visible track and its original role. **Save SRT** and
**Save WebVTT** use the same reviewed cues. You can also export both
formats directly from a transcript. Choose WebVTT for literal text like
`<music>` that an SRT player might hide. Check language and appearance
in Final Cut before delivery.

**Editable volume.** For selective FCPXML 1.10 or xmeml v5 delivery, enable
[Keep compatible gain automation editable](docs/DELIVERY.md#editable-xml-gain-automation)
to send clip keyframes. Leave this off for a rendered track if you have
yet to check the receiving editor's volume behavior. The
[verification matrix](docs/TIMELINE_INTERCHANGE.md#verification-matrix)
lists automated checks and pending editor trials.

[Delivery, queue and regions](docs/DELIVERY.md) · [Saved-file review](docs/MIX_REVIEW.md)

## Formats and availability

| Media | Supported formats and routes |
|---|---|
| Audio import | WAV, MP3, M4A/AAC, FLAC, Ogg/Opus, AIFF/AIF and CAF; decoding depends on platform and codec profile |
| Audio export | WAV, FLAC, MP3, AAC and Ogg Opus; eligible Mac timeline delivery also supports M4A |
| Desktop video import | MP4, MOV, MKV, M4V, WebM, AVI, OGV and MPEG/MPG, depending on the backend |
| Desktop video export | MP4/MOV with H.264/AAC; compatible Mac encoders also support ProRes/LPCM in MOV; optional FFmpeg provides WebM paths |
| Projects and exchange | Embedded/linked projects, portable media collection, JSON presets, SRT/VTT captions, MIDI pattern export, OTIO, OTIOZ, FCP 7 XML, FCPXML, CMX 3600 picture EDL, ALE and desktop PCM AAF |

The browser provides audio editing, transcript import, SFX and voice tools.
Video composition and desktop delivery require the app. The native media backend
uses macOS 13+; other desktop media paths may require FFmpeg/FFprobe. Some Mac
transitions require compatible Metal hardware. Codec availability and export scopes
vary by route; the [format matrix](docs/MEDIA_FORMATS_AND_LICENSES.md) lists the details.

AU/VST3 hosting is currently Mac-only. Direct and queued WAV, FLAC and AAC exports
include enabled native racks; video export uses the finished audio mix. Export
stops live native playback before opening offline plugin instances. The standalone
CLI rejects enabled native inserts. GUI audio is decoded into
memory, so long recordings can need substantial RAM. iOS does not yet have desktop
feature parity; newer touch, device and multi-input workflows need device-specific
checks. See [platform status](docs/RELEASE_STATUS.md) for availability.

## Role in the app family

**CrispAudio** records, edits, restores, mixes and finishes audio and sound for video.
**CometBeat** owns composition, beats, instruments and music sequencing.
**CrisperWeaver** owns speech recognition, speech generation and model management.
Exchange rendered audio, stems and timed transcripts through files. Existing
musical utilities remain available, but building another composition environment
is outside CrispAudio's roadmap.

## Run from source

For the web app, use Node.js 22.12+ and npm:

```sh
npm ci
npm run dev
```

For the desktop app, also install a current stable Rust toolchain and the platform
build tools: Xcode Command Line Tools on macOS, Visual Studio C++ Build Tools and
WebView2 on Windows, or the Linux development packages listed in
[CI](.github/workflows/ci.yml).

```sh
npm run tauri dev    # Run the desktop app
npm run tauri build  # Build a desktop bundle
```

The standalone CLI probes and prepares media, analyzes levels/loudness, synchronizes
sources, applies project edit recipes, cleans or retimes audio, transcribes and
renders linked arrangements:

```sh
cargo build --release --manifest-path media/Cargo.toml --bin crispaudio
media/target/release/crispaudio --help
```

[CLI examples](docs/INTERVIEW_EDITING.md) · [Contributor guide](CLAUDE.md) · [Roadmap](PLAN.md) · [Changelog](CHANGELOG.md)

<details>
<summary>Development checks</summary>

```sh
npm run lint
npm run build
npm test
cargo test --manifest-path media/Cargo.toml --features native-engine --locked
cargo test --manifest-path src-tauri/Cargo.toml
```

Frontend code is in `src/`, desktop commands in `src-tauri/`, and native media
processing and the CLI in `media/`. Tests are in `tests/` and `scripts/`.

</details>

## License

MIT. Dependencies, plugins, external tools and ASR models retain their own licenses.
See the app's About view and [third-party licensing](docs/MEDIA_FORMATS_AND_LICENSES.md).

For Mac native recording qualification, `npm run native:preview -- --launch` builds
and opens a separate sandboxed preview with its own settings and recovery data.
The installed app stays separate. See the [qualification protocol](docs/NATIVE_RECORDING_QUALIFICATION.md)
for requirements and the checks still needed.
