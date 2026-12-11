# Video codecs, FFmpeg and licensing

CrispAudio is MIT-licensed. This note records the boundary between what we ship
and what users install separately, and the permissively licensed alternatives for
a future cross-platform MP4 path.

## Current position

- The macOS app ships the MIT Swift helper and uses **AVFoundation / CoreImage /
  VideoToolbox**. No FFmpeg binary or FFmpeg-linked library is bundled.
- The optional FFmpeg backend calls a **separately installed** `ffmpeg`/`ffprobe`.
  That is an external tool, not a linked or bundled dependency. It is never used
  by the App Store/Apple-mode export.
- The media crate links no GPL codec. Its Rust dependencies are MIT/Apache/BSD.
- `prepare-graphic` optionally calls external `rsvg-convert` (LGPL-2.1),
  ImageMagick (Apache-2.0) and LibreOffice (MPL-2.0). None is bundled.

### FFmpeg is not one licence

- FFmpeg core is **LGPL-2.1-or-later** when built without `--enable-gpl`.
- A build with `--enable-gpl` (the common Homebrew/default full build, libx264,
  libx265, libxvid, etc.) is **GPL-2.0-or-later**.
- Shipping such a binary with an MIT app would impose GPL obligations on the
  combined distribution. **Do not bundle a GPL FFmpeg build.**
- Calling a user-installed GPL binary at runtime is a different case from
  distributing it, but we should not present it as the default or bundle it.
- Even an LGPL FFmpeg build has relinking/source/notice obligations if shipped.
  The clean default is platform codecs; FFmpeg stays an optional compatibility
  tool.

## Permissively licensed building blocks

| Job | Permissive option | Licence | Notes |
|---|---|---|---|
| H.264 decode/encode | Apple VideoToolbox, Windows Media Foundation, VA-API | OS APIs | Preferred; hardware and OS licensing |
| H.264 software | OpenH264 | BSD-2-Clause | Cisco binary patent grant; source BSD |
| AV1 decode | dav1d | BSD-2-Clause | Fast, widely used |
| AV1 encode | rav1e / SVT-AV1 | BSD-2-Clause / BSD-3-Clause | rav1e Rust; SVT-AV1 C |
| VP8/VP9 | libvpx | BSD-3-Clause | Encode/decode |
| AAC | platform encoder | OS API | Avoid fdk-aac/faac for permissive distribution |
| Opus | libopus | BSD-3-Clause | |
| FLAC | libFLAC / claxon | BSD-3-Clause / Apache-2.0 | |
| MP4 mux/demux | `mp4` crate | MIT | Rust; enough for H.264/AAC |
| MP4 parsing | `mp4parse-rust` | MPL-2.0 | File-level copyleft; keep notices/source |
| Audio decode/resample | `symphonia` / `rubato` | MPL-2.0 / MIT | Symphonia is file-level copyleft |
| Image decode/encode | `image`, `png`, `jpeg-decoder` | MIT/Apache-2.0 | |
| Vector/raster | `resvg`/`usvg`, `tiny-skia`, `fontdb` | MPL-2.0 / BSD-3-Clause / MIT | SVG + text to PNG |
| Text shaping | `cosmic-text` | MIT/Apache-2.0 | Complex scripts, fallback fonts |
| GPU compositing | `wgpu` | MIT/Apache-2.0 | Cross-platform render graph |
| Audio output | `cpal` | Apache-2.0/MIT | Not a codec |

MPL-2.0 is file-level copyleft and can be combined with an MIT application if
the MPL files, notices and source are made available. It is not GPL. LGPL
external tools are acceptable when invoked as separate programs but need care if
linked or bundled.

## Recommended path

1. Keep the Apple path as the reference renderer.
2. Add a **platform-codec** path: VideoToolbox, Media Foundation, VA-API. Encode
   H.264/AAC with the OS; mux with the MIT `mp4` crate.
3. Composite in **wgpu**: decode frames to textures, render picture layers,
   PNG/SVG/text graphics, then hand frames to the platform encoder.
4. For software fallbacks, use OpenH264/dav1d/rav1e/libvpx, not a GPL FFmpeg.
5. Keep FFmpeg as an optional, separately installed compatibility tool. Add a
   license notice and never include it in the app bundle or installer.
6. Audit third-party notices for MPL/LGPL components and include source/notice
   obligations where required.

## Patent note

Copyright licences do not grant patent rights. H.264/AVC patent licensing is
separate; platform encoders are covered by the OS vendor's arrangements, and
OpenH264 binaries carry Cisco's patent grant. AV1 is designed as royalty-free
under the AOMedia patent licence, but this is not legal advice. A commercial
distribution should get counsel review for codec patent exposure.
