# SUMO Lens — Turn Raw SUMO Runs Into Executive 3D Clips in Under 2 Minutes

*Evolved cleanly from `Cesium-SUMO` — legacy Cesium/Flask stack preserved at tag `v0-cesium-legacy`.*

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Safadiyazan/sumo-lens/blob/main/colab/sumo_runner.ipynb)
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

### 1. Browser (Zero Install — Two Real Samples & Paired Setup A/B Drop)
1. Open the [live SUMO Lens app](https://safadiyazan.github.io/sumo-lens/) (or run locally with `npm ci && npm run dev`).
2. **Two real samples only:** Frame 1 opens on the real **Eclipse SUMO 1.18 Midtown NYC** OSM A/B simulation ([`public/samples/nyc-baseline.sumoviz`](public/samples/nyc-baseline.sumoviz) vs. [`public/samples/nyc-intervention.sumoviz`](public/samples/nyc-intervention.sumoviz) — `Control (A)` vs. `Experiment (B)`, 180 lanes, WGS84 OpenFreeMap 3D alignment, 0 collisions). Click **Load (`L`)** to launch the **3×3 Grid** (Real SUMO) sample.
3. **Generic A/B Experiment Testing (Google LE style):** Upload any two SUMO runs into **`Control (Arm A)`** and **`Experiment (Arm B)`** (or drop 2 `.sumoviz` files together), flip arms with **`Swap A ↔ B`**, or clear Arm B anytime. Click the live KPI pill (`I`) for the full **A/B Experiment Scorecard** (`SMS`, `P50`, `P90`, `Halted`, `Delay`, `BTI`, `Peak Veh`) with **exposure symmetry**, **seed replicate**, and **teleport** guardrails.
4. **Google Earth-style controls:** Switch floating map style (`Paper` / `Slate` / `Blueprint`) and camera (`3D` / `2D` / `Street` / `Orbit` / `Reset`) icon widgets at bottom-right.
5. **1-hour+ simulation support & clip export:** Run `3600s`–`7200s` simulations in Wizard/CLI/Colab with `HH:MM:SS` clocks, click **OSM Wizard (`W`)** to frame any city/area and copy the injection-safe `--bbox=` CLI command or `.sumolens.json` recipe, and trim exports with **`Start (s)`** and **`End (s)`** inside the simplified **Export (`E`)** modal.

### 2. Local CLI & OSM Area Wizard (Offline-Capable, Zero `pip install`)
Reproduce Eclipse SUMO's `osmWebWizard.py` pipeline from a bounding box or `.sumolens.json` recipe (note the `=` in `--bbox=` for negative longitudes; supports `3600s`–`7200s` runs):

```bash
python3 tools/sumo_osm_wizard.py \
  --bbox=-73.9872,40.7524,-73.9794,40.7572 \
  --vehicles car,bus,truck,bike \
  --demand medium \
  --end 180 \
  --ab-compare \
  --gzip \
  -o nyc.sumoviz
```

Or convert an existing confidential DOT / NDA network completely offline with Python 3.10+ stdlib only (zero network calls; includes pure-stdlib Snyder WGS84 UTM inverse projection for OSM networks when `pyproj` is absent):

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

### 3. Google Colab Companion (OSM Areas & Heavy TraCI Sweeps)
Launch [`colab/sumo_runner.ipynb`](colab/sumo_runner.ipynb) via the **Open in Colab** badge above to:
- Install pinned `eclipse-sumo==1.21.0` + `traci==1.21.0` and pull both [`tools/sumo_to_sumoviz.py`](tools/sumo_to_sumoviz.py) and [`tools/sumo_osm_wizard.py`](tools/sumo_osm_wizard.py).
- Use the **`CLI_COMMAND` paste field** (paste directly from the app's **OSM Area Wizard**), configure any `BBOX` / 1-hour+ simulation (`3600s`–`7200s`), or upload a **`.sumolens.json`** recipe (`RUN_MODE = "osm"`), or run the TraCI actuated priority corridor (`RUN_MODE = "traci"`).
- Export paired gzip-compressed `baseline.sumoviz` and `intervention.sumoviz` bundles ready to drop together into SUMO Lens.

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
| `W` | Toggle OSM Area Wizard drawer |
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
python3 -m py_compile tools/sumo_to_sumoviz.py tools/sumo_osm_wizard.py
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs all of the above plus Colab notebook JSON/AST validation on every PR to `main`. Merges to `main` deploy `dist/` automatically to GitHub Pages ([`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)).

## Contact & License

**Yazan Safadi** — [safadiyazan@gmail.com](mailto:safadiyazan@gmail.com)  
Distributed under the [Apache 2.0 License](LICENSE).

**Third-Party Attributions:** Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL) · Vector tiles & 3D buildings by [OpenFreeMap](https://openfreemap.org/) · Traffic simulation outputs by [Eclipse SUMO](https://eclipse.dev/sumo/) (EPL-2.0).
