# Third-party notices

Lymage includes or depends on third-party software. Those components are not covered by the PolyForm license for Lymage-owned code; their own license terms control.

The production dependency tree must be regenerated and reviewed for every release. At minimum, the Windows v1 distribution contains the following material components:

| Component | License | Purpose / notice |
| --- | --- | --- |
| Node.js | MIT and other bundled notices | JavaScript runtime. The installer carries the runtime's `LICENSE` file. |
| FFmpeg and FFprobe | LGPL-2.1-or-later and component-specific notices | Media probing and preview generation. Lymage packages the BtbN `win64-lgpl-shared` build and rejects builds configured with `--enable-gpl` or `--enable-nonfree`. The corresponding libraries, license files, build configuration, and source links must remain with the distribution. |
| BtbN/FFmpeg-Builds | MIT | Reproducible Windows FFmpeg build scripts and binary packaging. |
| OpenCV YuNet face detector model | MIT; Copyright 2020 Shiqi Yu | Face detection for smart covers. The original model license is distributed beside the model. |
| ONNX Runtime | MIT | Local inference runtime. |
| Sharp / libvips | Apache-2.0 / LGPL-2.1-or-later and bundled notices | Image decoding and thumbnail generation. Preserve the notices shipped with the production package. |
| better-sqlite3 / SQLite | MIT / Public Domain | Local database access and database engine. |
| Fastify and official plugins | MIT | HTTP server and OpenAPI support. |
| Vue, Vue Router, Vite | MIT | Web user interface and build tooling. |
| Drizzle ORM, Pino, minimatch, trash and transitive packages | Their package-declared licenses | Application services and utilities. |

## FFmpeg source and replacement information

- FFmpeg project and source: https://ffmpeg.org/
- FFmpeg legal and compliance information: https://ffmpeg.org/legal.html
- Binary build scripts: https://github.com/BtbN/FFmpeg-Builds
- Pinned binary asset metadata and SHA-256: `packaging/windows/runtime.json`

The shared FFmpeg libraries are kept in the `media-tools` directory next to the executables so recipients can inspect and replace them with a compatible build. Do not remove the license, build-information, source-reference, or DLL files when redistributing an installer.

## Required release action

This summary is not a substitute for the full license texts. The packaging process and release audit must copy all license and notice files included by Node.js, FFmpeg, native modules, models, and production npm packages into the installed distribution. If a dependency's license cannot be identified or its redistribution conditions cannot be met, it must be removed from the release.
