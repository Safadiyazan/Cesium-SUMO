# SUMO Lens — Turn Raw SUMO Runs Into Executive 3D Clips in Under 2 Minutes

*Open-science, zero-backend successor to `Cesium-SUMO` — legacy CesiumJS/Flask stack preserved at tag `v0-cesium-legacy` and branch `legacy/v0-cesium`.*

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Safadiyazan/sumo-lens/blob/main/colab/sumo_runner.ipynb)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-174EA6.svg)](LICENSE)

Built for **traffic researchers, mobility engineers, and policy makers**: **SUMO Lens** turns [Eclipse SUMO](https://eclipse.dev/sumo/) outputs into crisp, Figma-styled 3D urban playbacks, Google LE-style A/B experiment scorecards, and slide-ready 16:9 video clips—enabling conference presentations and grant briefings in **under 2 minutes** with **zero backend servers, zero mandatory API keys, and zero file uploads**.

> **Rollback safety:** Need the original `Cesium-SUMO` stack (Cesium ion `token.js`, Node + webpack, Python Flask + `flask_cors`, MATLAB-compatible Python 3.7, and custom GLB assets in `frontend/public/glbs/`)? Run `git checkout v0-cesium-legacy` or `git checkout legacy/v0-cesium` at any time.

---

## Why SUMO Lens Beats Desktop GUIs and Heavy 3D Globes

| Dimension | **SUMO Lens (v1)** | `sumo-gui` | Legacy `Cesium-SUMO` (`v0-cesium-legacy`) | `Kepler.gl` |
| :--- | :--- | :--- | :--- | :--- |
| **Install & Runtime** | Static web app (0 backend, 0 install) | Local C++ desktop binary | Node + webpack + Python Flask + `flask_cors` (Python 3.7) | Static web app |
| **API Keys / Cost** | **$0** default (unlimited zero-key OpenFreeMap 3D); optional Google Maps 2D/Satellite toggle (Demo Key, 100 loads/day) or BYO key | $0 | Mandatory Cesium ion token (`token.js`) | Mapbox token for full basemaps |
| **3D Visual Fidelity** | Extruded OSM 3D buildings + Figma-style urban network (sidewalk/curb casings, lane beds/dividers, crosswalks, signal dots, parks) across `Paper`, `Slate`, & `Blueprint` 3D + 6 modular agent classes (`car`, `bus`, `truck`, `bike`, `pedestrian`, `rail`) | 2D / basic geometry | Heavy 3D globe + custom GLBs (`YS_Car.glb`, `YS_Bus.glb`, `YS_Train.glb`, `YS_Human.glb`, `YS_Drone.glb`, `YS_VTOL.glb`) | Extruded arcs/hex/points (no SUMO native meshes) |
| **SUMO Format Support** | Drag-and-drop `.net.xml` + `.fcd.xml` + `.sumoviz` v1 SoA binary | Native SUMO configs | Custom Flask pipeline | Requires CSV/GeoJSON preprocessing |
| **A/B KPI Comparison** | Google LE-style A/B Experiment Scorecard (`Control (A)` vs `Exp (B)`, 7 metrics, exposure/seed/teleport guardrails) | Manual post-processing | None | Manual |
| **Presentation Clip Export** | Native 16:9 `MediaRecorder` MP4/WebM + PNG with 5% safe-zone HUD | Screen recorder needed | Screen recorder needed | Screenshot / external recorder |
| **NDA / DOT Privacy** | 100% browser memory + local offline CLI (`tools/sumo_to_sumoviz.py`) | Local | Local Flask server | Browser memory |

---

## Start in 30 Seconds: Browser, Offline CLI, or Form-Based Colab

### 1. Browser (Zero Install — Zurich Flagship Demo & Paired A/B Drop)
1. Open the [live SUMO Lens app](https://safadiyazan.github.io/sumo-lens/) (or run locally with `npm ci && npm run dev`).
2. **Zurich flagship demo + 3×3 Grid:** Frame 1 opens on the real **Eclipse SUMO 1.18 Zurich, Switzerland** OSM A/B simulation (centered on **Zurich HB / Bahnhofstrasse / Limmatquai**, featuring **trams/rail** and **pedestrians** with WGS84 ellipsoidal alignment). Click **Load (`L`)** to switch to the **3×3 Grid** (Real SUMO) sample or drop your own files.
3. **Google LE-style A/B Experiment Scorecard:** Upload any two SUMO runs into **`Control (A)`** and **`Exp (B)`** (or drop 2 `.sumoviz` files together), flip arms with **`Swap A ↔ B`**, or clear Arm B anytime. Click the live KPI pill (`I`) for the 7-metric **A/B Experiment Scorecard** (`SMS`, `P50 Speed`, `P90 Speed`, `Halted`, `Delay`, `BTI`, `Peak Veh`) with **exposure symmetry**, **seed replicate**, and **teleport** guardrails.
4. **Basemaps, themes & Google Earth-style controls:** Run unlimited zero-key **OpenFreeMap 3D** by default, or toggle **Google Maps JS API 2D/Satellite** (works with the no-billing Maps Demo Key, `100` loads/day). Switch map themes (`Paper` / `Slate` / `Blueprint` 3D) and camera presets (`3D` / `2D` / `Street` / `Orbit` / `Reset`) at bottom-right.
5. **1-hour+ simulation support & clip export:** Run `3600s`–`7200s` simulations in Wizard/CLI/Colab with `HH:MM:SS` clocks, click **OSM Wizard (`W`)** to frame any city/area and copy the injection-safe `--bbox=` CLI command or `.sumolens.json` recipe, and trim exports with **`Start (s)`** and **`End (s)`** inside **Export (`E`)**.

### 2. Local CLI & OSM Area Wizard (Offline-Capable, Zero `pip install`)
Reproduce Eclipse SUMO's `osmWebWizard.py` pipeline from a bounding box or `.sumolens.json` recipe (note the `=` in `--bbox=` for negative longitudes; supports `3600s`–`7200s` runs):

```bash
python3 tools/sumo_osm_wizard.py \
  --bbox=8.5345,47.3720,8.5445,47.3795 \
  --vehicles car,bus,truck,bike,pedestrian,rail \
  --demand medium \
  --end 180 \
  --ab-compare \
  --gzip \
  -o zurich.sumoviz
```

Or convert an existing confidential DOT / NDA network completely offline with Python 3.10+ stdlib only (zero network calls; includes pure-stdlib Snyder WGS84 UTM inverse projection for OSM networks when `pyproj` is absent):

```bash
python3 tools/sumo_to_sumoviz.py \
  --net corridor.net.xml \
  --fcd baseline.fcd.xml.gz \
  -o baseline.sumoviz \
  --name "Corridor Retiming" \
  --scenario-tag "Control (A) · Fixed-Time" \
  --warmup 30 \
  --seed-count 1 \
  --free-flow-speed 13.89 \
  --halting-threshold 0.1 \
  --gzip
```

### 3. Easy Form-Based Google Colab Companion (OSM Areas & Heavy TraCI Sweeps)
Launch [`colab/sumo_runner.ipynb`](colab/sumo_runner.ipynb) via the **Open in Colab** badge above. Organized into five linear steps—**`Imports`** → **`Helpers`** → **`Configure Scenario`** (Colab Form `# @param`, `CLI_COMMAND` paste, `.sumolens.json` recipe, or TraCI) → **`Run`** → **`Download`**—the notebook:
- Installs pinned `eclipse-sumo` + `traci` and pulls [`tools/sumo_to_sumoviz.py`](tools/sumo_to_sumoviz.py) and [`tools/sumo_osm_wizard.py`](tools/sumo_osm_wizard.py).
- Runs any OSM `BBOX` (`3600s`–`7200s`), windowing/subsampling, or TraCI priority sweep without local setup.
- Exports paired gzip-compressed `baseline.sumoviz` (`Control (A)`) and `intervention.sumoviz` (`Exp (B)`) bundles ready to drop into SUMO Lens.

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
| **`vehId`** | `uint32[N]` (4B) | `4 × N` B | Deterministic compact numeric agent ID |
| **`dxMeters`** | `float32[N]` (4B) | `4 × N` B | East offset in meters from `originLon` using exact WGS84 prime-vertical radius $R_N$ (`< 0.1 m` error over `10 km × 10 km`) |
| **`dyMeters`** | `float32[N]` (4B) | `4 × N` B | North offset in meters from `originLat` using exact WGS84 meridional radius $R_M$ (`< 0.1 m` error over `10 km × 10 km`) |
| **`headingU16`** | `uint16[N]` (2B) | `2 × N` B | Clockwise-from-North heading quantized (`round(normDeg / 360 * 65535)`) |
| **`speedU16`** | `uint16[N]` (2B) | `2 × N` B | Speed in cm/s quantized (`round(clamp(mps, 0, 655.35) * 100)`) |
| **`vType`** | `uint8[N]` + 4B zero-pad | `align4(N)` | **6 modular agent classes (`0..5`):** `0: car`, `1: bus`, `2: truck`, `3: bike`, `4: pedestrian` (`<person>`), `5: rail` (tram/train/metro/subway) |

**Agent geometry & legacy GLB path:** Modular low-poly meshes in [`src/render/vehicleMeshes.ts`](src/render/vehicleMeshes.ts) align their front-bumper origin (`local y = 0`) to Eclipse SUMO 1.18 defaults across all 6 classes, with a future P1/P2 adapter path to load custom GLB/OBJ assets from `v0-cesium-legacy/frontend/public/glbs/` (`YS_Car.glb`, `YS_Bus.glb`, `YS_Train.glb`, `YS_Human.glb`, `YS_Drone.glb`, `YS_VTOL.glb`).

**Honest 10 km × 10 km / 1M-vehicle city-scale math:** `100,000` agent-steps ≈ **1.7 MB** SoA. Browser hard caps: **`MAX_RECORDS = 8,000,000` (~136 MB SoA)**, **`500,000` frames**, **`350 MB` raw `.fcd.xml`**, **`128 MB` `.net.xml`**, and **`256 MB` / `20×` gzip** expansion limit. A full city-scale `1,000,000 vehicles × 3,600 s` (1 Hz) run produces **`3.6 billion` records (~61.2 GB SoA)**—and even `5,000 vehicles × 3,600 s` reaches `18M` records (~`306 MB` SoA)—exceeding browser tab RAM. To keep `10 km × 10 km` city runs smooth at **60 fps**, use Colab or the local CLI for **time-windowing, temporal/spatial subsampling (`--max-records`, `--step-length`), or OD/corridor slicing** before loading into the browser.

---

## Keyboard Shortcuts Match Live Controls One-for-One

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause simulation |
| `←` / `→` | Step backward / forward one frame (`Shift` jumps ±10 s) |
| `[` / `]` | Decrease / increase playback speed (`0.5×`–`8×`) |
| `1` / `2` | Switch `Control (A)` / `Exp (B)` scenario |
| `C` | Toggle color encoding (`Speed` ↔ `Class`) |
| `T` | Cycle theme (`Paper 3D` → `Slate 3D` → `Blueprint 3D`) |
| `E` | Open Export Clip Studio |
| `L` | Open Load Data modal |
| `W` | Toggle OSM Area Wizard drawer |
| `I` | Toggle A/B KPI Scorecard drawer |
| `R` | Reset camera to corridor framing |
| `Esc` | Close active modal (or open drawer) |

*(Focus outlines are always visible via `:focus-visible`, and interactive map dragging cancels auto-orbit immediately.)*

---

## Common Objections, Answered Directly

- **“We can’t upload DOT / NDA networks to a third-party server or Colab.”**  
  You don’t have to. SUMO Lens is a static HTML/JS/CSS bundle with zero upload endpoints. For large files, run the zero-dependency offline CLI [`tools/sumo_to_sumoviz.py`](tools/sumo_to_sumoviz.py) on your own workstation and drop the resulting `.sumoviz` into a local or air-gapped browser tab.
- **“Does the video actually play inside PowerPoint / Keynote?”**  
  Export probes codecs in compatibility order (`video/mp4;codecs=avc1.42E01E` → `video/mp4` → `video/webm;codecs=vp9` → `video/webm;codecs=vp8` → `video/webm`), composites a 16:9 5% safe-zone HUD (title, scenario tag, seed provenance, speed ramp, tabular clock), and offers crisp PNG snapshots as a fallback on browsers without `MediaRecorder`.
- **“What if OpenFreeMap 3D building coverage is sparse, offline, or Google Demo Key hits its daily cap?”**  
  OpenFreeMap provides unlimited zero-key global OSM `fill-extrusion` footprints, and optional Google Maps 2D/Satellite works via the built-in no-billing Maps Demo Key (`100` loads/day). If tile requests fail (`6` errors in `8 s`), a circuit breaker switches automatically to the zero-network **Blueprint 3D** drafting floor—preserving sidewalks, lane beds, crosswalks, signal dots, parks, and all 6 agent classes with zero crash.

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

**Third-Party Attributions:** Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL) · Vector tiles & 3D buildings by [OpenFreeMap](https://openfreemap.org/) · Traffic simulation outputs by [Eclipse SUMO](https://eclipse.dev/sumo/) (EPL-2.0) · Optional 2D/Satellite basemap tiles © Google Maps when toggled.
