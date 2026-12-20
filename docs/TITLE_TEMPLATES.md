# Title templates and lower thirds

The current `graphics` JSON is a **render primitive**: a title style, an image or a
picture/video clip with keyframes. It is flexible, but it is not the right level
for a production lower-third system. State-of-the-art tools use a **template
composition + exposed parameters + instances + one shared renderer**. That is
the model CrispAudio should adopt.

## How established tools do it

| Tool family | Model |
|---|---|
| After Effects + Premiere (MOGRT) | A composition becomes an Essential Graphics template. Text, colours, media and animation are exposed as controls; Premiere places instances and overrides fields. Expressions bind values. |
| Apple Motion / Final Cut | A Motion title is a composition with published parameters. Final Cut places it as a generator, exposes the published controls and renders the same composition. |
| DaVinci Resolve / Fusion | A macro/template is a node graph with Text+, shapes, merge and animation. Instances override controls; Fusion renders preview and deliverable. |
| Broadcast (Vizrt, Chyron, CasparCG) | Data-driven scene/template with named fields, in/out animations and a playout controller. The same template is filled from a rundown or CSV/JSON. |
| Web/Remotion | A component takes typed props, one renderer produces browser preview and CLI/headless video. |

Common pieces:

1. **Template composition** — layers (text, shape, image, video, mask), not one
   flat style object.
2. **Parameters** — `name`, `role`, `title`, `accent`, `logo`, `motion`, font,
   colour, duration.
3. **Instances** — a template + data + start/duration + per-instance overrides on
   the timeline.
4. **Animation rigs** — in/out presets (`slide`, `wipe`, `mask reveal`, `fade`,
   `scale`) with duration-aware timing and easing. The instance duration drives
   the rig.
5. **Data binding** — CSV/JSON/transcript/speaker data fills fields; auto-timing
   from speech is possible.
6. **Asset package** — template JSON, fonts, logos, video bands, preview,
   licence/attribution, version.
7. **Shared renderer** — the GUI preview and the headless/native renderer
   evaluate identical geometry, text layout and animation.
8. **Safe areas and readability** — title-safe, action-safe, contrast, max line
   length, auto-fit, font fallback.

## CrispAudio model

Add a template layer above the existing primitives:

```json
{
  "format": "crispaudio-title-template",
  "version": 1,
  "id": "custom-lower-third",
  "name": "Bauchbinde",
  "size": { "width": 1280, "height": 720 },
  "parameters": [
    { "key": "name", "type": "text", "default": "Vorname Nachname" },
    { "key": "role", "type": "text", "default": "Funktion · Organisation" },
    { "key": "motion", "type": "enum", "values": ["left-right", "right-left", "fade", "none"], "default": "left-right" }
  ],
  "layers": [
    { "type": "video", "path": "bauchbinde-alpha.mov", "fit": "bottom" },
    { "type": "text", "text": "{{name}}\n{{role}}", "box": [0.1, 0.62, 0.62, 0.2] }
  ],
  "animation": {
    "in": { "preset": "slide", "direction": "left", "duration": 0.8, "easing": "ease-out" },
    "out": { "preset": "slide", "direction": "right", "duration": 0.6, "easing": "ease-in" }
  },
  "assets": ["bauchbinde-alpha.mov"],
  "licence": "Project asset supplier"
}
```

On the timeline, an instance is small:

```json
{
  "template": "custom-lower-third",
  "start": 21.26,
  "duration": 6.52,
  "data": { "name": "Tim Florian Siegmund", "role": "Referent · Islamberatung Baden-Württemberg" },
  "motion": "left-right"
}
```

The renderer compiles the template and instance to the existing `graphics`
primitive (title/image) plus a picture/video lane for the band. The low-level
JSON remains the render contract; templates are the authoring contract.

## CLI

Proposed commands:

```sh
crispaudio titles list
crispaudio titles install ./custom-lower-third.crispatitle
crispaudio titles render --template custom-lower-third \
  --data team.json --start 21.26 --duration 6.52 \
  --motion left-right --output lower-third.json
crispaudio titles apply --input project.crispaudio \
  --template custom-lower-third --data team.csv --output project-with-titles.crispaudio
```

`titles render` emits the graphics/picture fragment; `titles apply` and
`titles batch` insert new title tracks on top of existing graphics/backgrounds
so full-frame cards stay visible. `edit-video` can also accept template instances directly and resolve
them before export. One renderer, one geometry/layout implementation.

## GUI

- **Titles library** with thumbnails and categories; drag a template onto the
  graphics lane.
- **Instance inspector**: fields (`name`, `role`, `accent`, …), motion preset,
  duration, in/out timing, safe area.
- **Edit template**: opens the composition editor; instance overrides remain
  local.
- **Data binding**: fill from the current speaker/transcript, import CSV/JSON, or
  auto-create a lower third when a diarized speaker starts.
- **Save as template**: capture layers, fields, motion and assets into a
  portable bundle.
- **Preview/render parity**: the same layout and animation code drives the
  Canvas preview and the native export.

## Renderer requirements

- Scene graph: groups, text, shape paths (including diagonal parallelograms),
  image, video with alpha, masks, opacity, blend modes.
- Text: shaping/fallback (CoreText on macOS; `cosmic-text`/`fontdb`/`resvg` for
  cross-platform), max width, line height, auto-fit, safe areas.
- Animation: parameterised in/out rigs, easing, duration-aware hold, per-layer
  stagger.
- Video: alpha-aware overlays and masks; `<video>` preview and native decode must
  agree.
- Data: template fields, CSV/JSON binding, transcript/speaker binding.
- Packaging: project-owned asset folder, fonts, preview, licence/attribution,
  version, missing-asset/relink handling.

## Migration path

1. Keep the current `graphics`/`TitleStyle` / picture-lane JSON as the render
   primitive and test fixture.
2. Add `TitleTemplate`/`TitleInstance` types and a resolver that compiles them to
   that primitive.
3. Add built-in templates: `lower-third`, `light`, `accent`, `diagonal`.
4. Add `titles render` to the CLI, then `titles apply`.
5. Add the GUI library/inspector, then a scene-graph editor.
6. Add data binding from speaker diarization and transcript.
7. Add cross-platform alpha/video compositing (see [VIDEO_LICENSING.md](VIDEO_LICENSING.md)).

This is the roadmap item that turns the current hand-built JSON into a neat,
repeatable lower-third system for both CLI and GUI.

## Implemented first slice

- Built-in templates live in `media/src/titles.rs` and
  `src/lib/titleTemplates.ts`:
  - `lower-third` (dark box, white text)
  - `light` (light box, dark text)
  - `accent` (high-contrast accent)
  - `diagonal` (light box with `slant 0.12`)
  - `title-card` (centred full-frame card with a dark teal panel, fade in/out)
  - `outro` (centred closing card with accent colour, fade in/out)
- Templates carry a `layout` (`lower-third` or `center`). Centred cards anchor at
  `x: 0, y: 0`; lower thirds keep the standard slide anchor.
- Motion presets: `left-right`, `right-left`, `fade`, `none`, with
  duration-aware in/out timing.
- Title instances accept optional `style` overrides (font, size, align, color,
  background, opacity, box width, line height, slant) and `x`/`y` placement
  overrides in frame fractions. CLI `titles render`/`apply` accept `--style` JSON,
  `--x` and `--y`; JSON batch data and the GUI importer use the same fields.
- CLI:
  - `crispaudio titles list`
  - `crispaudio titles render --template … --name … --role … --start … --duration … --motion … [--style '{...}'] [--x 0] [--y=-0.08]`
  - `crispaudio titles apply --input plan.json …` adds the generated track to an
    existing `edit-video` JSON.
- GUI: **Graphics → Vorlage**, name, function, motion and duration create the
  same resolved title clip; the template picker also selects the template's
  default motion, and JSON batch import forwards style and placement overrides.
- The resolver emits the existing `graphics`/`TitleStyle` primitives, so current
  projects and the native exporter remain compatible.

Still open: the full scene-graph editor, portable video-template bundles
(fonts/logos/band + licence), and transcript/speaker data binding. A project
band can still be used in a delivered plan as a video overlay; the template
package folds it into one instance.

### Batch / data binding

`titles batch` accepts a JSON array (or `{ "titles": [...] }`) and applies all
instances in one pass:

```json
[
  { "template": "diagonal", "name": "Ibrahim Selek",
    "role": "Moderation · Islamberatung Baden-Württemberg",
    "start": 10, "duration": 6, "motion": "left-right" },
  { "template": "diagonal", "name": "Tim Florian Siegmund",
    "role": "Referent · Islamberatung Baden-Württemberg",
    "start": 20, "duration": 6, "motion": "right-left" }
]
```

```sh
crispaudio titles batch --data titles.json --output lower-thirds.json
crispaudio titles batch --input plan.json --data titles.json --output plan-with-titles.json
```

This is the first data-binding path; CSV and transcript/speaker binding can use
the same instance list.

## Portable `.crispatitle` packages

A package is a folder with:

```
custom-band/
  template.json
  band.png          # alpha band used by GUI/native graphics
  band.mov          # original/reference animation (optional)
  LICENCE.txt
```

`template.json` uses the same `TitleTemplate` fields (`kind: "image"`,
`image: "band.png"`, `defaultDuration`, `defaultMotion`, `style`). Install it:

```sh
crispaudio titles install --input ./custom-band
crispaudio titles list
```

Installed packages live under:

`~/Library/Application Support/CrispAudio/titles/<id>/`

The GUI asks the `title_templates` Tauri command for installed packages and
shows them in the template picker. For an image package it adds the packaged
band image plus the text clip, so preview and native export use the same
graphics primitives. The original `.mov` travels with the package for reference
or a future video-overlay renderer.

An example package **`custom-band`** carries a transparent band PNG and the
reference animation. Its CLI render is:

```sh
crispaudio titles render --template custom-band \
  --name "Tim Florian Siegmund" \
  --role "Referent · Islamberatung Baden-Württemberg" \
  --start 20 --duration 6.52 --motion left-right \
  --output band-title.json
```

### Install and bind from the GUI

In **Graphics → Vorlage**:

- **Vorlage installieren …** opens a folder picker and installs any
  `.crispatitle` package into the same user library as the CLI.
- **Bauchbinden aus JSON …** imports the same instance list accepted by
  `titles batch`, for example:

```json
[
  {
    "template": "custom-band",
    "name": "Tim Florian Siegmund",
    "role": "Referent · Islamberatung Baden-Württemberg",
    "start": 2,
    "duration": 6.52,
    "motion": "left-right"
  }
]
```

The importer accepts a bare array or `{ "titles": [...] }`, resolves built-in and
installed templates, registers packaged image assets for preview, and adds all
clips to the graphics track as one undoable edit.

### User presets and house styles

The template picker always starts with neutral built-ins (`lower-third`,
`light`, `accent`, `diagonal`). Nothing brand-specific is compiled into the
app. To create a reusable house style:

1. Add or select a title clip.
2. Set text, font, colours, box width, line height, diagonal cut and position.
3. Choose **Als Vorlage speichern** / **Save as template**.
4. The saved style appears under **Meine Vorlagen** / **My templates** in the
   template picker, with its own animation and duration.
5. Reuse it with a new name/role, or delete it from **Vorlagen verwalten**.

A packaged `.crispatitle` folder is the other reuse path: it can carry a band
image (or reference animation), a preview, fonts and licence metadata. Installed
packages appear under **Installiert** and are merged with text the same way as
built-in templates.
