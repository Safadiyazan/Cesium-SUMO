# SUMO Lens — Turn Raw SUMO Runs Into Executive 3D Clips in Under 2 Minutes

*Evolved cleanly from `Cesium-SUMO` — legacy Cesium/Flask stack preserved at tag `v0-cesium-legacy`.*

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Safadiyazan/Cesium-SUMO/blob/main/colab/sumo_runner.ipynb)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-1D4ED8.svg)](LICENSE)

Built for **traffic researchers, mobility engineers, and policy makers**: **SUMO Lens** turns [Eclipse SUMO](https://eclipse.dev/sumo/) outputs into crisp, architectural 3D playbacks, Edie/HCM KPI comparisons, and slide-ready 16:9 video clips—cutting setup-to-briefing time from hours of `sumo-gui`/screen-recording/scripts to **under 2 minutes** with **zero backend servers, zero mandatory API keys, and zero file uploads**.

> **Rollback safety:** Need the original CesiumJS + Flask implementation? Run `git checkout v0-cesium-legacy` at any time.

---

## Why SUMO Lens Beats Desktop GUIs and Heavy 3D Globes

| Dimension | **SUMO Lens (v1)** | `sumo-gui` | Legacy `Cesium-SUMO` (`v0-cesium-legacy`) | `Kepler.gl` |
| :--- | :--- | :--- | :--- | :--- |
| **Install & Runtime** | Static web app (0 backend, 0 install) | Local C++ desktop binary | Node + webpack + Python Flask + `flask_cors` | Static web app |
| **API Keys / Cost** | **$0** default (OpenFreeMap 3D tiles); optional BYO key | $0 | Mandatory Cesium ion token (`token.js`) | Mapbox token for full basemaps |
| **3D Visual Fidelity** | MapLibre extruded OSM 3D buildings + LOD low-poly vehicles (`Paper`, `Slate`, `Blueprint`) | 2D / basic geometry | Heavy 3D globe & terrain | Extruded arcs/hex/points (no SUMO native vehicle meshes) |
| **SUMO Format Support** | Drag-and-drop `.net.xml` + `.fcd.xml` + `.sumoviz` v1 SoA binary | Native SUMO configs | Custom Flask pipeline | Requires CSV/GeoJSON preprocessing |
| **A/B KPI Comparison** | Built-in Edie Space-Mean Speed (`VKT/VHT`), Delay, P50/P90, BTI, Halted Share, seed provenance badge | Manual post-processing | None | Manual |
| **Presentation Clip Export** | Native 16:9 `MediaRecorder` MP4/WebM + PNG with 5% safe-zone HUD | Screen recorder needed | Screen recorder needed | Screenshot / external recorder |
| **NDA / DOT Privacy** | 100% browser memory + local offline CLI (`tools/sumo_to_sumoviz.py`) | Local | Local Flask server | Browser memory |

---

## Start in 30 Seconds: Browser, Offline CLI, or Free Colab

### 1. Browser (Zero Install — Instant Demo or Local Drop)
1. Open the deployed static site (or run locally with `npm ci && npm run dev`).
2. Explore the built-in **Midtown NYC — 6th Ave Signal Retiming** (`?demo=nyc-corridor`) or **Synthetic 4-Way Grid** (`?demo=blueprint-grid`) demo immediately.
3. Drag and drop:
   - Compact **`.sumoviz`** bundles (raw or gzip-compressed, auto-detected), **or**
   - Raw **`.net.xml` + `.fcd.xml`** files (parsed in a Web Worker via streaming `ReadableStream`; zero data leaves your tab).

### 2. Local CLI for NDA / DOT Networks (Offline, Zero Dependencies)
For confidential agency networks or large local `.fcd.xml(.gz)` files, convert offline with Python 3.10+ stdlib only (no `pip install` required; zero network calls):

```bash
python3 tools/sumo_to_sumoviz.py \
  --net corridor.net.xml \
  --fcd baseline.fcd.xml.gz \
  -o baseline.sumoviz \
  --name "Corridor Retiming" \
  --scenario-tag "Baseline · Fixed-Time" \
  --warmup 30 \
  --seed-count 1 \
  --free-flow-speed 13.89 \
  --halting-threshold 0.1 \
  --gzip
```

Optional: if `pyproj` or `sumolib` is installed locally and `<location projParameter="..."/>` is valid (`!= "!"`), coordinates auto-project to `wgs84`; otherwise the tool warns on `stderr` and falls back cleanly to centered `local_xy` for **Blueprint 3D** mode.

### 3. Google Colab Companion (Heavy Runs & TraCI Sweeps)
Launch [`colab/sumo_runner.ipynb`](colab/sumo_runner.ipynb) via the **Open in Colab** badge above to:
- Install pinned `eclipse-sumo==1.21.0` + `traci==1.21.0`.
- Run a self-contained 4-way corridor **Baseline (Fixed-Time)** vs **Intervention (TraCI Actuated Priority)** simulation (or upload non-NDA `.net.xml` / `.rou.xml`).
- Export compact gzip-compressed `baseline.sumoviz` and `intervention.sumoviz` ready for drag-and-drop into SUMO Lens.

> **NDA Warning:** Never upload restricted DOT or proprietary networks to Colab. Use the local CLI above instead.

---

## Frozen `.sumoviz` v1 Keeps Payloads Compact at 17 B/Record

Little-Endian Structure-of-Arrays (SoA) format matching [`src/core/sumoviz.ts`](src/core/sumoviz.ts) and [`tools/sumo_to_sumoviz.py`](tools/sumo_to_sumoviz.py) byte-for-byte (**16 B header + manifest + 17 B/record**):

| Section | Type / Alignment | Size | Notes |
| :--- | :--- | :--- | :--- |
| **Header** | `<4sHHII` | 16 B | `magic="SVIZ"`, `schemaVersion=1`, `flags` (bit 0 = hasNetwork), `manifestByteLen`, `frameCount` |
| **Manifest** | UTF-8 JSON + 4B zero-pad | `align4(manifestByteLen)` | `coordMode` (`"wgs84"` \| `"local_xy"`), `originLon`, `originLat`, `dt`, `duration`, `warmupSec`, `seedCount`, `freeFlowSpeedMps`, `haltingThresholdMps`, `vTypes`, optional `network.lanes` (max 25,000) |
| **`frameTimes`** | `float32[frameCount]` (4B) | `4 × F` B | Monotonic simulation timestamps (s) |
| **`frameOffsets`** | `uint32[frameCount + 1]` (4B) | `4 × (F+1)` B | Monotonic CSR offsets (`[0]=0`, `[F]=N`) |
| **`vehId`** | `uint32[N]` (4B) | `4 × N` B | Deterministic compact numeric vehicle ID |
| **`dxMeters`** | `float32[N]` (4B) | `4 × N` B | East offset in meters from `originLon` (`R_EARTH = 6378137`) |
| **`dyMeters`** | `float32[N]` (4B) | `4 × N` B | North offset in meters from `originLat` (`R_EARTH = 6378137`) |
| **`headingU16`** | `uint16[N]` (2B) | `2 × N` B | Clockwise-from-North heading quantized (`round(normDeg / 360 * 65535)`) |
| **`speedU16`** | `uint16[N]` (2B) | `2 × N` B | Speed in cm/s quantized (`round(clamp(mps, 0, 655.35) * 100)`) |
| **`vType`** | `uint8[N]` + 4B zero-pad | `align4(N)` | `0: car`, `1: bus`, `2: truck`, `3: bike` |

**Scale math:** `100,000` vehicle-steps ≈ **1.7 MB** SoA. Browser hard caps: **`8,000,000` records (~136 MB SoA)**, **`500,000` frames**, **`350 MB` raw `.fcd.xml`**, **`128 MB` `.net.xml`**, and **`256 MB` / `20×` gzip** expansion limit. A city-scale `5,000 vehicles × 3,600 s = 18M steps` (~306 MB raw SoA) should be windowed or subsampled via CLI/Colab before loading.

---

## Keyboard Shortcuts Match Live Controls One-for-One

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause simulation |
| `←` / `→` | Step backward / forward one frame (`Shift` jumps ±10 s) |
| `[` / `]` | Decrease / increase playback speed (`0.5×`–`8×`) |
| `1` / `2` | Switch `Baseline` / `Intervention` scenario |
| `C` | Toggle color encoding (`Speed` ↔ `Class`) |
| `T` | Cycle theme (`Paper 3D` → `Slate 3D` → `Blueprint 3D`) |
| `E` | Open Export Clip Studio |
| `L` | Open Load Data modal |
| `I` | Toggle KPI Inspector drawer |
| `R` | Reset camera to corridor framing |
| `Esc` | Close active modal (or Inspector drawer) |

*(Focus outlines are always visible via `:focus-visible`, and interactive map dragging cancels auto-orbit immediately.)*

---

## Common Objections, Answered Directly

- **“We can’t upload DOT / NDA networks to a third-party server or Colab.”**  
  You don’t have to. SUMO Lens is a static HTML/JS/CSS bundle with zero upload endpoints. For large files, run the zero-dependency offline CLI [`tools/sumo_to_sumoviz.py`](tools/sumo_to_sumoviz.py) on your own workstation and drop the resulting `.sumoviz` into a local or air-gapped browser tab.
- **“Does the video actually play inside PowerPoint / Keynote?”**  
  Export probes codecs in compatibility order (`video/mp4;codecs=avc1.42E01E` → `video/mp4` → `video/webm;codecs=vp9` → `video/webm;codecs=vp8` → `video/webm`), composites a 16:9 5% safe-zone HUD (title, scenario tag, seed provenance, speed ramp, tabular clock), and offers crisp PNG snapshots as a fallback on browsers without `MediaRecorder`.
- **“What if OpenFreeMap 3D building coverage is sparse or offline?”**  
  OpenFreeMap provides zero-key global OSM `fill-extrusion` footprints where mapped. If vector tile requests fail (6 errors in 8 s), a circuit breaker automatically switches to the zero-network **Blueprint 3D** drafting floor—your road geometry and vehicles keep playing cleanly with zero crash.

---

## Development & Verification

```bash
npm ci
npm run typecheck
npm test
npm run build
python3 -m py_compile tools/sumo_to_sumoviz.py
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs all of the above plus Colab notebook JSON/AST validation on every PR to `main`. Merges to `main` deploy `dist/` automatically to GitHub Pages ([`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)).

## Contact & License

**Yazan Safadi** — [safadiyazan@gmail.com](mailto:safadiyazan@gmail.com)  
Distributed under the [Apache 2.0 License](LICENSE).
