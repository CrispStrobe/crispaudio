# Graphics, artwork and cross-platform video roadmap

## Where we are now

- `graphics` tracks in the video edit JSON are shared by GUI and CLI: `title`
  (live text) and `image` (still PNG/JPEG/TIFF).
- Lower thirds support dark, light, accent and diagonal-cut templates plus user presets.
  Any installed font can be typed; size, colour, background opacity, box width,
  line height and the diagonal cut are editable.
- `prepare-graphic` converts PNG/JPEG/TIFF/SVG/PDF/PPTX/PPT to still PNGs.
  SVG uses `rsvg-convert`, presentations go through LibreOffice → PDF →
  ImageMagick. The GUI can add one artwork or a whole PPTX/PDF slide sequence.
- The native Apple renderer uses CoreImage/CoreText. The optional FFmpeg
  fallback rejects layered graphics; MP4/MOV with graphics is currently
  Apple-backend only.

## Phase 1 — owned artwork and predictable paths

1. Copy imported artwork into a project-owned `assets/` folder (or the
   `<project>.media` sidecar) instead of pointing at app-cache or arbitrary
   desktop paths. Keep original paths as provenance.
2. Resolve artwork relative to the project, report missing assets, and offer
   relink/reconvert. Cache converted PNGs by source hash + page + size.
3. Store a small artwork manifest (`source`, `hash`, `converted`, `page`,
   `license/attribution`) so decks and SVG templates remain reproducible.
4. Keep CLI/GUI parity: every GUI import must be expressible as
   `prepare-graphic` + a `graphics` JSON object.

## Title template layer

See [TITLE_TEMPLATES.md](TITLE_TEMPLATES.md) for the template/instance model,
parameter fields, animation rigs, CLI and GUI APIs. This is the layer that turns
the current raw `graphics` JSON into reusable lower-thirds.

## Phase 2 — proper design editor

Candidate libraries (all permissive; no new dependency added yet):

| Library | Licence | Fit |
|---|---|---|
| Konva + react-konva | MIT | Canvas scene graph, transforms, handles, text, images, export; closest to the current React stack |
| Fabric.js | MIT | Mature object model and SVG import/export; larger bundle |
| Paper.js | MIT | Strong vector/path editing; less React-native |
| SVG.js | MIT | Lightweight SVG editing; weaker hit-testing/UI |
| Moveable + Selecto | MIT | Transform/selection controls on any DOM/SVG/canvas layer |

Preferred spike: **Konva/react-konva** for the canvas model, with a small
selection/transform layer. Avoid tldraw (additional licence terms), paid
editor SDKs and AGPL components. The editor should edit the existing
`GraphicClip` / `TitleStyle` model, not a parallel format, and must export the
same CLI JSON.

Design-editor scope:

- multi-select, group, align/distribute, snapping, safe areas
- text boxes with rich text, font picker, letter/line spacing, outline/shadow
- diagonal/parallelogram and rounded-box shapes with accent bars
- image crop/fit, mask, opacity, keyframes
- reusable project templates and “save as preset”
- undo/redo integrated with the project store
- SVG/PPTX import as *editable* objects where practical, otherwise a linked
  raster fallback with the source retained

## Phase 3 — MP4 and graphics on every platform

Today MP4 encoding works through the Apple backend on macOS and through the
optional FFmpeg compatibility path elsewhere, but layered graphics are
Apple-only. Two clean paths:

1. **Pre-render graphics to RGBA PNG, composite with FFmpeg overlay.**
   - Text is rasterised in Rust with `usvg`/`resvg` + `fontdb` (MPL-2.0/MIT
     components; check notices) or via the existing CoreText helper on macOS.
   - A cross-platform compositor builds an `overlay` filter graph for images
     and pre-rendered title PNGs, with `enable=between(t,…)`, position, scale,
     crop and opacity.
   - MP4 encoded with the platform encoder (VideoToolbox / Media Foundation /
     VA-API) or a licensed FFmpeg build. Note: FFmpeg with libx264 is GPL;
     shipping it needs compliance or a platform-encoder path.
2. **Rust/wgpu compositor.** See [video licensing](VIDEO_LICENSING.md) for the
   permissive codec/container matrix and the FFmpeg GPL boundary.
   - Render planes, text (glyph atlas) and images on GPU, then feed frames to a
     platform encoder. Larger engineering effort but no FFmpeg filter/version
     dependency and consistent output on macOS/Windows/Linux.

Recommended order: Phase 1, then a Konva editor spike, then the PNG/overlay
compositor for cross-platform MP4. Keep the Apple path as the reference
renderer until the FFmpeg/platform path matches colour, alpha, fonts, fades and
frame timing.

## Acceptance gates

- CLI and GUI produce the same PNG/MP4 for the same `graphics` JSON.
- Alpha edges, diagonal cuts, font fallback and letterboxing are pixel-checked.
- Missing artwork fails explicitly; no silent black frames.
- Imported PPTX/SVG keeps its source and can be reconverted after an app update.
- A 30-minute 1080p project exports with graphics without loading the whole
  program into memory.
