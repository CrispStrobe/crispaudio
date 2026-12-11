# Title cards, lower thirds and imported artwork

CrispAudio's delivery graphics are plain `graphics` tracks in the video edit
JSON, shared by the GUI and the CLI. A graphic is either live text (`type:
"title"`) or a still image (`type: "image"`). Both use the same placement
(`composition`) and become part of the exported picture.

## GUI

**Workspace → Graphics** offers:

- **Title** – full-frame centred card.
- **Lower third** – dark box, left-aligned.
- **Light** – warm light box with dark text.
- **Accent** – teal box with white text.
- **Diagonal** – light box with a diagonal cut.
- **Image** – PNG, JPEG, TIFF, SVG, PDF, PPTX or PPT. SVG/PDF/PPTX/PPT are
  converted to a still PNG first.
- **Slides from PPTX/PDF** – converts every page and adds each as a 4-second
  image clip, in order, starting at the playhead.

The font field is a free-text input with suggestions (Arial, Helvetica, Avenir
Next, Georgia, Times New Roman, Courier New, Menlo, Futura, Gill Sans, Optima,
Baskerville, Palatino, Verdana, Trebuchet MS, Arial Narrow, …). Any font
installed on the system can be typed; Canvas preview uses it directly and the
Apple export renderer asks CoreText for it. If the font is missing, CoreText
substitutes its fallback. Size is a fraction of frame height (0.01–0.30), colours
are `#rrggbb`, and background opacity, box width, line height and the diagonal cut (`slant`, 0–0.45 of the
box width) are editable.

## CLI

Artwork is prepared first:

```sh
# SVG → transparent 1920×1200 PNG
crispaudio prepare-graphic --input lower-third.svg \
  --output-dir cards --width 1920 --height 1200

# PPTX/PDF → every page as PNG (or --page 1 for one page)
crispaudio prepare-graphic --input deck.pptx --output-dir cards \
  --width 1920 --height 1200 --all-pages
```

Then reference the PNG in an `edit-video` JSON:

```json
{
  "path": "recording.mp4",
  "clips": [{"id":"c1","startTime":4,"sourceOffset":4647.8,"duration":240,
    "transition":"cut","transitionDuration":0}],
  "graphics": [{
    "id":"lower","name":"Lower thirds","visible":true,"locked":false,
    "rippleEnabled":true,
    "clips":[{
      "id":"lt1","type":"image","name":"Lower third",
      "startTime":4.4,"duration":6,
      "path":"cards/lower_third.png",
      "composition":{"x":0,"y":0,"scale":1,"rotation":0,"opacity":1,
        "crop":{"left":0,"top":0,"right":0,"bottom":0},"keyframes":[]}
    }]
  }]
}
```

Live text works in the same track with `"type":"title"`, `"text"` and a
`"style"` object:

```json
{"id":"t1","type":"title","name":"Lower third","startTime":4.4,"duration":6,
 "text":"Tim Florian Siegmund\nReferent · Islamberatung Baden-Württemberg",
 "style":{"font":"Avenir Next","size":0.031,"align":"left","color":"#ffffff",
  "background":"#0b2b2b","backgroundOpacity":0.9,"boxWidth":0.66,"lineHeight":1.35,
  "slant":0.12},
 "composition":{"x":-0.14,"y":0.355,"scale":1,"rotation":0,"opacity":1,
  "crop":{"left":0,"top":0,"right":0,"bottom":0},"keyframes":[]}}
```

## Project templates and the funding outro

The asset bundle (`Intros_Extros_Bauchbinden.zip`) contains ProRes 4444
(`yuva444p12le`) intros, an outro and the animated Bauchbinde, plus PNG/JPG
footage and After Effects sources. CrispAudio can use the rendered MOVs as
picture sources or extract frames as PNGs; `.aep` and `.psd` are not rendered
natively. Video-with-alpha *overlays* are not yet a `graphics` clip type: use a
PNG frame or a picture lane, or wait for the animated-overlay roadmap item. The Bauchbinde Alpha is a white parallelogram shape — the
the **Diagonal** template reproduces that shape with live text; save your own
version under **My templates** to keep a reusable house style.

The official Zoom backgrounds (`Zoom Hintergründe.zip` / `.pdf`) include the
`Gefördert durch … Ministerium für Soziales, Arbeit und Gesundheit` block and the
Landtag funding line. The five 2026 Bestattungen videos use that official
thank-you slide (`5.jpg`) as the 5-second outro, so the funding information is
part of every delivered clip.

## Conversion and limits

- `prepare-graphic` needs `rsvg-convert` for SVG, `magick` for raster/PDF, and
  `soffice` for PPTX/PPT. Missing tools fail explicitly.
- PPTX pages are rendered through LibreOffice → PDF → ImageMagick at 150 dpi and
  letterboxed into the requested canvas. Text is rasterised; it is not editable
  in CrispAudio afterwards.
- Raster images keep alpha (PNG/SVG); use transparent artwork for lower thirds.
- The native Apple renderer decodes PNG/JPEG/TIFF. SVG/PPTX/PDF must be converted
  first; the GUI does this automatically.
- Image graphics are clipped to the frame by the shared composition rules and
  obey opacity, scale, rotation, crop and keyframes.
- Graphics require the Apple MP4/MOV export backend, as documented in the CLI
  compatibility path. WebM/VP9/AV1 layered exports are not supported.

## Official animated Bauchbinde

`Bauchbinde Alpha.mov` is a 6.52 s ProRes 4444 clip with alpha and the white
parallelogram. It carries no text; overlay a `title` clip with the name/role and
keyframes that follow the band. The picture lanes are ordered **top to bottom**,
so the overlay track must come first:

```json
"tracks": [
  {"id":"overlay","name":"Bauchbinde","visible":true,"locked":false,"rippleEnabled":true},
  {"id":"picture","name":"Picture","visible":true,"locked":false,"rippleEnabled":true}
]
```

- **Left → right:** use the MOV as-is. The band enters from the left and exits to
  the right. Text keyframes: `x=-1.1` at 0 s, `x=-0.14` at 2.0 s, hold to 4.4 s,
  `x=1.1` at 6.2 s.
- **Right → left:** add
  `"transform":{"rotation":0,"flipHorizontal":true,"flipVertical":false}` to the
  MOV clip and reverse the text keyframes (`x=1.1 → -0.14 → -1.1`).

The generator `work/make_official_plans.py` and the demos
`output/Graphics/bauchbinde_right_to_left.mp4` / `bauchbinde_left_to_right.mp4`
show both directions. The official intro `Intro Hohenheim .mov` is used as a
normal picture clip at the start of each delivered video.

## Crop a region and fill the frame

Picture and image clips accept fractional `crop` bounds and `fillCrop`:

```json
"composition": {
  "crop": { "left": 0.25, "top": 0.5, "right": 0.25, "bottom": 0 },
  "fillCrop": true,
  "x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1,
  "keyframes": []
}
```

`fillCrop: true` scales and centres the cropped region to fill the output,
instead of keeping the original picture geometry. The GUI exposes the same
four crop values and a **Fill frame from crop** checkbox.

Useful gallery crops (`Recording_gvo_1280x720.mp4`, 2×2 layout):

| Person | Tile | left | top | right | bottom |
|---|---|---:|---:|---:|---:|
| Ibrahim Selek | bottom centre | 0.25 | 0.50 | 0.25 | 0 |
| Andreas Pattar | top right | 0.50 | 0 | 0 | 0.50 |
| Tim Siegmund | top left | 0 | 0 | 0.50 | 0.50 |

The 2026 Bestattungen plans use the gallery crop only while the active-speaker
recording shows a different person; when the active speaker feed matches the
voice, the native 720p feed is used. This avoids showing Tim while Ibrahim or
Andreas is speaking.
