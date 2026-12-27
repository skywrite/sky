---
created: 2026-12-24
updated: 2026-12-26
---

# Photos, Videos, and Local Face Recognition

Sky treats photos and videos attached to a document as ordinary files beside that document, indexed in YAML frontmatter
and previewed directly under **Files** in the Details rail.

Clicking any thumbnail or filename opens the in-page **MediaViewer**, where you can inspect photos and play videos,
crop and rotate photos, reveal the file in the OS file manager, edit captions, tag people and links (`rel:`), and run
optional local face recognition.

## Architecture and Data Model

### Frontmatter Contract (`attachments:`)

Each photo or video entry in YAML frontmatter uses three plain fields:

```yaml
attachments:
  - file: 2026-06-14_Red-Kite-at-Sunset.jpg
    rel: Jane Doe, Maya Lin
    caption: Flying the red kite over the park hill before sunset.
  - file: 2026-06-14_Kite-Launch.mov
    rel: Jane Doe
```

- `file` is required and stores the relative attachment path beside the document.
- `rel` lists people or other notebook links on both photos and videos.
  The parser reads comma-separated values (`Jane Doe, Maya Lin`), historical semicolon-separated values
  (`Jane Doe; Maya Lin`), and YAML lists.
  The writer emits a compact comma-separated string by default and switches to a YAML list if a value contains a comma
  or the entry already uses a list.
- `caption` is optional plain text displayed inside the viewer (keeping the rail thumbnails compact).
- Unknown keys on existing attachment maps round-trip losslessly.

People linked via `attachments[].rel` appear in People backlinks and **Recent Activity** with an `Attachment` badge,
while leaving a person's `lastInteraction` date driven by actual conversations and meetings rather than old photos.

### UI Surfaces

- **Details rail (`Files`):** Photos and videos render as clickable thumbnails in a responsive 2-up grid (full width for
  a single item or a final odd item) with the filename directly beneath each thumbnail.
  Non-visual files (PDFs, documents, audio) render alongside them as file chips.
- **MediaViewer:** Opens when clicking a thumbnail, its filename, or a local inline image in reading mode.
  Updates `document.title` to `sky · <filename> · <document title>` while open and restores the document title on close.
  OS-specific file reveal (**Show in Finder**, **Show in Explorer**, or **Show in Files**) is shown only inside the full
  viewer and only when browsing directly on the local host (`localhost` / `127.0.0.1` / `::1`).
  Supports EXIF/QuickTime capture prefixes (`YYYY-MM-DD_HH-MM_`), GPS map view with city-level Sky Places tagging,
  automatic captioning and descriptive naming on dropped photos and short videos (sampled across up to 4 keyframes,
  plus a brief speech transcript excerpt from File Transcription when audible audio is present),
  automatic renaming with identified or tagged people's first names (collapsing 4+ people via Sky Groups, shared
  surnames, or `Group`), automatic caption updates on person tagging, one-click suggested renames, manual renaming, and
  inline **Undo** while keeping frontmatter `attachments:`, inline Markdown image links, sibling day notes, and the
  local face store in sync.
  Confirmed face boxes fade out at rest and reveal when mousing near a face, clicking a face card, or hovering a
  **People & Links** chip; background strangers can be ignored locally per photo (`ignored` regions in
  `LocalFaceStore`).
- **Person page (`Recent Photos`):** Person profiles group linked visual media by `Month Year · City` above **Recent
  Activity** and open the cross-document **MediaViewer** with a **From** card and `sky · <file> · <person>` tab title.
- **Personal Moments (`/<ymd>/moments/<slug>`):** Multi-photo and short-video drops onto a Day page auto-import into
  a dedicated Moment document (`actions/moments/<slug>.md`) with isolated attachments under
  `attachments/YYYY/MM/DD/moments/<slug>/`, synthesized titles, closed-menu `moment-tags` enrichment, tilted photo
  stacks on the Day page, verified Source Trash with Undo, and hidden duplicate visual thumbnails in the Details rail.
- **Settings (`Settings → AI → Models → By Task`):** Registers the `photo-description` and `moment-tags` tasks under
  **Documents** and provides switches for local face recognition, ONNX model pack selection and SHA-256-verified
  download, automatic device-default renaming, first names in filenames (`firstNamesInFilenames`), and clearing local
  face data.
- **People profile (`Face Recognition`):** Displays the local example count for a person and offers **Forget this
  person**, which removes local vectors without modifying document `rel:` tags, captions, filenames, or original files.

### Pulled-In Message Images vs. Document Attachments

Sky distinguishes media by how it entered a document (`origin: 'attached' | 'inline' | 'message'`):

- **Document attachments (`attached`):** Photos and videos attached to a journal entry, note, meeting, or project in
  `attachments:`.
  These render as clickable thumbnails under **Files**, support captions, `rel:` tagging, optional local face
  recognition, automatic person-aware renaming (with Undo), and manual rename.
- **Inline-only images (`inline`):** Images embedded via `![...](...)` in a regular document without being listed in
  `attachments:`.
  They stay out of **Files**, open in **MediaViewer** with an inline note, **Show in Finder**, and manual controls,
  and never trigger automatic face recognition or automatic renaming.
- **Pulled-in message media (`message`):** Images and files pulled in automatically by Slack, Email, Signal, or
  iMessage captures under `actions/messages/*.md`.
  On the conversation page (`/<ymd>/messages/<slug>`), they remain inline inside messages (`ImageStrip`) and open in
  the read-only `ImageLightbox` (with OS-specific file reveal on localhost and **Open original**).
  When the same file is opened in Explorer, **Files** renders compact `From message` rows instead of dragged-photo
  cards, **MediaViewer** opens in read-only mode (no face recognition, caption editor, or rename), and the server
  protects archived filenames (`409` on rename, no `autoDescribe` rename, no auto face tagging).

### Editing a Photo in Place

**Edit** in the MediaViewer crops and rotates a photo.
The edited picture takes the photo's place under the same name, so `attachments:`, the caption, `rel:` and every
Markdown link keep working without a rewrite.

- **Every version is kept.**
  The first edit records the photo as it was (`Original`), and each save adds the picture it made.
  **History** in the viewer's Details lists them newest first, and **Restore** puts any of them back.
  Restoring copies a version over the photo and adds nothing.
  The photo is therefore always one of its versions, and **Undo** is "restore what it was before".
- **Versions live in Sky's state, under the photo's own path.**
  A photo at `<data>/attachments/2026/06/14/Kite.jpg` keeps its versions in
  `<data>/state/photo-history/attachments/2026/06/14/Kite.jpg/`, each named `YYYY-MM-DD_HHMMSS_<What>.<ext>`.
  The folder is the whole record: there is no index file and nothing in frontmatter.
  A photo kept inside the notebook uses `photo-history/in-notebook/<its notebook path>/`.
  State was chosen over a folder beside the photo so that a day's files stay the person's own.
  The Day files page and the Add files picker both list that folder.
- **History follows the photo.**
  A rename moves the folder.
  Deleting the photo, or the Moment that owns its folder, sends the history to the Trash with it, and Undo brings
  both back.
  A photo renamed or moved by hand leaves its history under the old path.
- **A change made elsewhere is not lost.**
  Before an edit or a restore replaces the picture, a picture Sky did not make is recorded as `Edited elsewhere`.
- **One edit, one save.**
  Everything done in one visit to the editor travels as a single `PhotoEdit`: clockwise quarter turns, then the
  part to keep as fractions of the turned picture.
  The photo is re-compressed once however many times it was turned or the crop was moved.
- **The photo stays itself.**
  The capture time, GPS position and color profile are kept, and the camera's orientation flag is applied to the
  pixels and cleared.
  JPEG, PNG and WebP are saved back in their own format.
  On a Mac, HEIC is too.
  The image library cannot read or write HEIC, so macOS's `sips` unpacks the photo to a lossless PNG, the usual turn
  and crop run on that, and `sips` packs the result as HEIC again.
  The PNG matters: a TIFF in between loses the capture time and the place.
  `sips` is not used for the crop itself, because its crop goes wrong for a box that starts at a left corner.
  On Windows and Linux a HEIC photo is refused with a reason, as TIFF, GIF and animated pictures are everywhere.
- **Faces follow the photo.**
  An edit changes the file's digest, which is how the local face store knows a photo.
  Confirmed examples move to the new digest with their boxes turned and cropped the same way, so the same face is
  never counted as a second photo of that person.
  Ignored and rejected regions record only a coarse box key and stay with the earlier version.
  Undoing the latest edit puts the moved examples back exactly.
  Restoring any other version leaves face records alone, and the viewer checks the restored picture again.
- **Addresses stay the same.**
  The browser would keep showing the old picture, so each edit bumps a per-photo revision
  (`web/client/attachments/mediaRevision.ts`) that the address builders add as `v=`.
- Photos pulled in from messages and symlinked attachments cannot be edited.

### Host-Local Face Recognition Storage

Face detection and recognition run inside Sky using `onnxruntime-node`.
No external Python, Docker, or Homebrew face-recognition server is required.

- **Model weights:** Downloaded on demand when enabled and stored in `~/.sky/models/face/<pack>/` (never committed to
  git or synced into your notebook).
- **Face vectors and state:** Stored per notebook in `~/.sky/face-recognition/<notebook-hash>/index.json` with `0700`
  directory and `0600` file permissions.
  Raw embeddings stay on the host and are never returned to the browser or written into Markdown YAML.
- **Confidence gating:** A person must be confirmed in at least 2 distinct photos (`fileDigest`) with high cosine
  similarity and clear margin over the runner-up before Sky auto-tags `rel:` and shows the `"Recognized by Sky"`
  confirmation badge.
  Single-photo or borderline matches ask `"Is this <Name>?"` before writing to YAML.
  Low-confidence detections remain `"Unnamed face"` for manual tagging.

### Model Packs and Licensing

| Model Pack | Detector | Recognizer | Approx. Download | License |
| --- | --- | --- | --- | --- |
| `buffalo_l` (default) | SCRFD 10G (`det_10g.onnx`) | ArcFace ResNet-50 (`w600k_r50.onnx`, 512-d) | ~191 MB | InsightFace non-commercial / personal research weights (code MIT) |
| `auraface_v1` | SCRFD 10G (`scrfd_10g_bnkps.onnx`) | ResNet-100 (`glintr100.onnx`, 512-d) | ~278 MB | Apache 2.0 weights (`fal/AuraFace-v1`) |

`buffalo_l` matches Immich's long-standing default and delivers strong real-world accuracy for personal notebooks.
Choose `auraface_v1` in **Settings → AI → Models → By Task** if you want Apache-2.0 recognition weights for commercial
or organizational use.

---

## Platform Support Guide

Core media viewing, thumbnails, captions, `rel:` tagging, `photo-description`, and **Open original** work across
macOS, Windows, and Linux.
Native file reveal, HEIC decoding, video poster extraction, and local ONNX face recognition vary by OS and CPU
architecture as summarized below.

| Platform / Arch | Local ONNX Face Recognition | Execution Providers | File Manager Reveal | HEIC / TIFF Thumbnails | Video Poster Frames |
| --- | --- | --- | --- | --- | --- |
| macOS Apple Silicon (`darwin/arm64`) | Bundled out of the box | `coreml` (fallback `cpu`) | **Show in Finder** (`open -R`) | `sharp` + `sips` fallback | `ffmpeg` + `ffprobe` |
| Windows x64 (`win32/x64`) | Bundled out of the box | `dml` (DirectML), `cpu`, optional `cuda12` | **Show in Explorer** (`explorer.exe /select,`) | `sharp` | `ffmpeg` + `ffprobe` |
| Windows ARM64 (`win32/arm64`) | Bundled out of the box | `dml` (DirectML), `cpu` | **Show in Explorer** (`explorer.exe /select,`) | `sharp` | `ffmpeg` + `ffprobe` |
| Linux x64 (`linux/x64`) | Bundled out of the box | `cpu`, optional `cuda12` | **Show in Files** (`dbus-send` → `xdg-open`) | `sharp` (with libvips/libheif) | `ffmpeg` + `ffprobe` |
| Linux ARM64 (`linux/arm64`) | Bundled out of the box | `cpu` | **Show in Files** (`dbus-send` → `xdg-open`) | `sharp` (with libvips/libheif) | `ffmpeg` + `ffprobe` |
| macOS Intel (`darwin/x64`) | Not bundled in `onnxruntime-node@1.31.1` (graceful degradation) | None bundled (see below) | **Show in Finder** (`open -R`) | `sharp` + `sips` fallback | `ffmpeg` + `ffprobe` |

### macOS Apple Silicon (`darwin/arm64`)

Everything works out of the box with no extra install steps for local face recognition:

- `onnxruntime-node@1.31.1` ships prebuilt native `darwin/arm64` binaries with `coreml`, `webgpu`, and `cpu` execution
  providers directly inside `node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/`.
- Sky runs SCRFD face detection on `cpu` (avoiding CoreML dispatch overhead on small detection graphs) and ArcFace /
  AuraFace recognition on `coreml` with automatic fallback to `cpu`.
- HEIC and TIFF photos convert via `sharp`, falling back to macOS's built-in `sips` utility if `sharp`'s libvips build
  does not include `libheif`.
- Video poster frames and duration metadata require `ffmpeg` and `ffprobe` on `PATH` (for example `brew install
  ffmpeg`).
- **Show in Finder** runs `open -R <path>` and highlights the exact file.

### Windows (`win32/x64` and `win32/arm64`)

Windows x64 and ARM64 are supported natively through bundled `onnxruntime-node` binaries:

- **Face recognition:** `onnxruntime-node@1.31.1` includes prebuilt `win32/x64` and `win32/arm64` binaries with
  DirectML (`dml`) GPU acceleration and `cpu` fallback.
  No postinstall script or Python runtime is needed for DirectML or CPU execution.
- **Optional NVIDIA CUDA 12 on `win32/x64`:** If you have an NVIDIA GPU with CUDA 12 and cuDNN 9 installed and want
  CUDA instead of DirectML, allow `onnxruntime-node`'s install script when installing dependencies:

  ```powershell
  $env:ONNXRUNTIME_NODE_INSTALL = "cuda12"
  bun pm trust onnxruntime-node
  bun install --cwd src
  ```

- **File reveal:** **Show in Explorer** runs `explorer.exe /select,<path>` to open File Explorer with the attachment
  highlighted.
  Windows `explorer.exe` commonly exits with status code `1` even when it successfully opens a window; Sky treats exit
  codes `0` and `1` as success unless `stderr` reports an error.
- **Video posters and metadata:** Install `ffmpeg` (including `ffprobe`) and ensure it is on `PATH` (for example
  `winget install Gyan.FFmpeg`).
- **HEIC images:** Standard JPEG, PNG, WebP, GIF, and AVIF files are handled directly by `sharp`.
  HEIC decoding on Windows depends on your `sharp` / `libvips` prebuild including `libheif`; if a HEIC thumbnail cannot
  be generated, the viewer still offers **Open original** and **Show in Explorer**.

### Linux (`linux/x64` and `linux/arm64`)

Linux x64 (desktop and server) and Linux ARM64 (Raspberry Pi 5, ARM workstations, cloud ARM servers) run local face
recognition natively without external services:

- **Face recognition (CPU):** `onnxruntime-node@1.31.1` bundles prebuilt CPU binaries for both `linux/x64` and
  `linux/arm64` (requiring glibc 2.28+ / standard Linux distributions such as Ubuntu 22.04+, Debian 12+, Fedora, or
  Arch).
  No postinstall script is needed for CPU execution.
- **Optional NVIDIA CUDA 12 on `linux/x64`:** If you have CUDA 12 and cuDNN 9 installed and want GPU inference on
  `linux/x64`, trust `onnxruntime-node`'s postinstall script so it fetches the CUDA execution provider libraries:

  ```bash
  cd src
  ONNXRUNTIME_NODE_INSTALL=cuda12 bun pm trust onnxruntime-node
  bun install
  ```

  Sky attempts the `cuda` provider first on `linux/x64` and automatically falls back to `cpu` if CUDA libraries are not
  present.
- **File reveal:** **Show in Files** first calls the freedesktop.org DBus interface
  `org.freedesktop.FileManager1.ShowItems` via `dbus-send` so Nautilus (GNOME Files), Dolphin (KDE), Thunar, and other
  conforming file managers highlight the exact file.
  If `dbus-send` is unavailable or fails (for example in minimal window managers), Sky falls back to `xdg-open` on the
  parent directory.
  On headless Linux servers accessed over Tailscale or SSH port forwarding, **Show in Files** is automatically hidden
  for remote requests (`canReveal: false`).
- **Video posters and HEIC:** Install `ffmpeg` via your package manager (for example `sudo apt install ffmpeg`) for
  video poster frames and duration metadata.
  For HEIC decoding with `sharp`, ensure your system or prebuilt `libvips` includes `libheif` (or install
  `libheif-dev` if building `sharp` from source).

### macOS Intel (`darwin/x64`, Non-Apple-Silicon)

Upstream `onnxruntime-node@1.31.1` stopped bundling prebuilt `darwin/x64` binaries.
Sky detects `darwin/x64` dynamically and degrades gracefully without crashing `sky-service`:

- **What works fully on Intel Mac:**
  - Unified **Files** photo and video thumbnails (including HEIC via `sharp` + `sips` fallback and video posters via
    `ffmpeg`).
  - Full-screen **MediaViewer** with zoom, video playback, keyboard navigation, and browser tab titles.
  - **Show in Finder** (`open -R`) and **Open original**.
  - Captions, manual `rel:` people tagging, People backlinks, and **Photo & video descriptions** / **Suggest caption**
    (via any configured vision model in **Settings → AI → Models → By Task**).
- **What is unavailable by default on Intel Mac:**
  - Local ONNX face detection and recognition (`Settings → AI → Models → By Task` and the viewer's Face Recognition
    section display an informative message explaining why local ONNX inference is unavailable on `darwin/x64`).
- **Options if you want local face recognition on an Intel Mac:**
  1. **Run `sky-service` on another host** (Apple Silicon Mac, Linux x64/ARM64 machine, or Windows PC) and browse Sky
     from your Intel Mac over Tailscale; face detection runs on the Sky host while your browser views results normally.
  2. **Build `onnxruntime-node` from source for `darwin/x64`** (advanced): compile ONNX Runtime for `x86_64-apple-darwin`
     and place the built `onnxruntime_binding.node` and `libonnxruntime.dylib` under
     `src/node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/`, or pin an older `onnxruntime-node` release that still
     shipped `darwin/x64` binaries (such as `1.20.x`) in a local branch.

## Troubleshooting

- **Thumbnails missing for videos:** Verify `ffmpeg` and `ffprobe` are installed and reachable on `PATH`.
- **HEIC photo displays a fallback icon on Linux or Windows:** Your `sharp` binary may lack `libheif`; click **Open
  original** or install a `libheif`-enabled `libvips` build.
- **Model download fails or stalls:** Sky streams model files into `.partial` files inside
  `~/.sky/models/face/<pack>/` and verifies SHA-256 digests before moving them into place.
  Re-clicking **Download model** safely resumes any missing file without leaving partial weights behind.
  You can also inspect or delete `~/.sky/models/face/` manually at any time.
- **Resetting face recognition:** Use **Clear recognition data** in **Settings → AI → Models → By Task**, or **Forget
  this person** on a Person profile.
  Neither action modifies Markdown files, `rel:` tags, captions, filenames, or original photos.
