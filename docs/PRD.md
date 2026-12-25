# Product Requirements Document (PRD): SUMO Lens

**Status:** v1.1 Updated Scope / Ready for Review  
**Product Name:** **SUMO Lens** *(open-science successor to `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 25, 2026  
**Repository:** `Safadiyazan/sumo-lens` (legacy CesiumJS/Flask baseline preserved at tag `v0-cesium-legacy` and branch `legacy/v0-cesium`)

---

## 1. Executive Summary (BLUF)

**SUMO Lens** is the open-science, zero-backend, zero-barrier successor to `Cesium-SUMO` (which required a Cesium ion `token.js`, Node + webpack, Python Flask + `flask_cors`, MATLAB-compatible Python 3.7, and custom GLBs). It turns raw [Eclipse SUMO](https://eclipse.dev/sumo/) simulations into architectural 3D playbacks, **Google LE-style A/B experiment scorecards**, and **16:9 conference- and grant-ready video clips** inside a static client-side app—paired with a **zero-dependency offline Python CLI** (`tools/sumo_to_sumoviz.py`) and an **easy Form-based Google Colab companion** (`colab/sumo_runner.ipynb`).

**Core Falsifiable Hypothesis:**  
If we deliver a zero-install static 3D visualizer accepting both raw SUMO XML and compact `.sumoviz` v1 SoA binary bundles with exact WGS84 ellipsoidal alignment, 6 multimodal agent classes, Google LE-style A/B guardrails, and 16:9 broadcast clip export, then traffic researchers, engineers, and policy makers can move from simulation output to a credible conference demo or grant briefing in **≤ 2 minutes** with **\$0 hosting cost** and **0 uploaded files**.

---

## 2. Problem & Competitive Positioning

### Why Legacy `Cesium-SUMO` Needed Evolution

| Dimension | Legacy `Cesium-SUMO` (`v0-cesium-legacy`) | **SUMO Lens (v1.1)** |
| :--- | :--- | :--- |
| **Runtime** | Node + webpack + Python Flask + `flask_cors` (Python 3.7) | Pure static Vite bundle (GitHub Pages) |
| **Auth / Cost** | Mandatory Cesium ion token (`token.js`) | `$0` unlimited OpenFreeMap 3D default + optional Google Maps JS API 2D/Satellite toggle (no-billing Demo Key, 100 loads/day) or BYO key |
| **3D Paradigm & Assets** | Heavy globe + terrain overhead + custom GLBs (`YS_Car.glb`, `YS_Bus.glb`, `YS_Train.glb`, `YS_Human.glb`, `YS_Drone.glb`, `YS_VTOL.glb`) | MapLibre OSM 3D + Figma-style urban network (sidewalks, lane beds, crosswalks, signal dots, parks) + 6 modular agent classes (`0..5`), with future legacy GLB/OBJ loader path |
| **Heavy Runs** | Local Python/MATLAB environment | Offline stdlib CLI (`tools/sumo_to_sumoviz.py`) + 5-step Form-based Colab runner (`colab/sumo_runner.ipynb`) |
| **Decision Value** | Visualization prototype only | Google LE-style A/B Experiment Scorecard (7 metrics + 3 guardrails), 16:9 clip export |

### Target Personas & Jobs-to-be-Done (JTBD)

| Persona | Context | Core JTBD |
| :--- | :--- | :--- |
| **Traffic Researcher / PhD** | Conference presentations, grant proposals, TraCI sweeps | "Convert multimodal runs (cars, transit, rail, bikes, pedestrians) into `.sumoviz`, inspect exact Edie KPIs with explicit seed/exposure guardrails, and export crisp 16:9 clips." |
| **Transport / Mobility Engineer** | Corridor studies, public consultations, NDA DOT networks | "Convert restricted `.net.xml`/`.fcd.xml` offline with zero upload and show stakeholders queue and signal-priority impacts in 3D." |
| **Policy Maker / Executive** | Grant reviews, transit boards, city briefings | "Compare `Control (A)` vs. `Exp (B)` on real city geometry (e.g., Zurich HB) with readable legends and honest metrics—no GIS tools required." |

---

## 3. Goals & Non-Goals

### Goals (Shipped & Updated Scope)
- **Zero-install static delivery with Zurich flagship demo:** Immediate interactive playback on load centered on **Zurich, Switzerland** (**Zurich HB / Bahnhofstrasse / Limmatquai**, real Eclipse SUMO 1.18 OSM A/B with **trams/rail** and **pedestrians**), alongside the **3×3 Grid** (Real SUMO) sample via strict static `?demo=` allowlist (`zurich-corridor`, `blueprint-grid`).
- **Dual ingestion & 6 multimodal agent classes (`0..5`):** Streaming Web Worker for raw `.net.xml` + `.fcd.xml` and compact `.sumoviz` v1 SoA binary bundles supporting `0: car`, `1: bus`, `2: truck`, `3: bike`, `4: pedestrian` (`<person>`), and `5: rail` (tram/train/metro/subway), front-bumper origin aligned to Eclipse SUMO 1.18 defaults.
- **Exact WGS84 ellipsoidal projection (`< 0.1 m` city-scale accuracy):** Shared meridional ($R_M$) and prime-vertical ($R_N$) projection across TypeScript (`src/core/sumoviz.ts`) and Python (`tools/sumo_to_sumoviz.py`) so `10 km × 10 km` urban networks align cleanly without spherical drift.
- **Figma-style urban network & Google Dark Green / Blue / Red palette:** Sidewalk/curb casings, lane beds/dividers, pedestrian crosswalks, traffic signal dots, and green parks rendered consistently across **Paper 3D**, **Slate 3D**, and **Blueprint 3D**—anchored on *"PhD | Transit and control the traffic as the heart transports the blood and oxygen"* (`#A50E0E` congestion/rail, `#137333` flow/active mobility/parks, `#174EA6` free-flow/transit cars).
- **Dual basemap flexibility:** Unlimited zero-key **OpenFreeMap 3D** default plus **Google Maps JS API 2D/Satellite toggle** (works with the no-billing Maps Demo Key, 100 loads/day) and fail-closed BYO key support.
- **Generic Google LE-style A/B Experiment Scorecard:** `Control (A)` vs. `Exp (B)` comparison table (`SMS`, `P50 Speed`, `P90 Speed`, `Halted`, `Delay`, `BTI`, `Peak Veh`) with `Swap A ↔ B`, `Clear Arm B`, **exposure symmetry**, **seed replicate**, and **teleport** guardrails.
- **Form-based Colab & offline CLI workflow:** 5-step Colab notebook (`Imports`, `Helpers`, `Configure Scenario` Form/CLI, `Run`, `Download`) for public OSM/TraCI runs; stdlib-only CLI (`tools/sumo_to_sumoviz.py`) for NDA/DOT networks.
- **Persuasion-ready export:** 16:9 `MediaRecorder` clip export (MP4 H.264 probe → WebM VP9/VP8 → WebM) + PNG snapshot with `Start (s)`/`End (s)` trimming and 5% broadcast safe-zone HUD.

### Non-Goals (Out of Scope for v1.x)
- **No backend / real-time IoT digital twin:** No live sensor feeds, auth, database, or server-side XML conversion.
- **No full SUMO-in-WASM engine:** Heavy simulation stays in local SUMO CLI or free Google Colab.
- **No network/signal editor:** Editing `.net.xml` geometry or signal plans stays in `netedit` / TraCI.

---

## 4. Reconciled Scale Math & 10 km × 10 km / 1M-Vehicle Strategy

All storage and performance claims are reconciled against the frozen **17 B/record** `.sumoviz` v1 SoA payload (`vehId` 4B + `dxMeters` 4B + `dyMeters` 4B + `headingU16` 2B + `speedU16` 2B + `vType` 1B):

| Workload | Agent-Steps | Uncompressed SoA Size | Strategy / Path |
| :--- | ---: | ---: | :--- |
| Fast benchmark / Zurich corridor (`180s`, `0.5s` step) | `~100,000` | `1.7 MB` | Loads directly in browser (`≤ 3 s`), 60 fps |
| Medium corridor (500 veh × 1,800 s, 1 Hz) | `900,000` | `15.3 MB` | Direct browser Web Worker or `.sumoviz` |
| **Browser hard cap (`MAX_RECORDS`)** | **`8,000,000`** | **`~136 MB`** | Enforced in `src/core/sumoviz.ts` & `xmlStreamParser.ts` |
| Multi-hour arterial (5,000 veh × 3,600 s, 1 Hz) | `18,000,000` | `~306 MB` | Time-window or subsample via CLI/Colab |
| **10 km × 10 km / 1M-vehicle city ceiling** (1M veh × 3,600 s, 1 Hz) | **`3,600,000,000`** | **`~61.2 GB`** | Exceeds browser RAM by ~450×; **must** use Colab/CLI windowing, temporal/spatial subsampling, or OD/corridor slicing to stay `≤ 8M` records and **60 fps** |

Additional safety bounds: `MAX_FCD_BYTES = 350 MB` (raw `.fcd.xml`), `MAX_NET_BYTES = 128 MB`, `MAX_UNCOMPRESSED_BYTES = 256 MB`, `MAX_DECOMPRESSION_RATIO = 20×`, `MAX_FRAMES = 500,000`, `MAX_LANES = 25,000`, `MAX_LANE_VERTICES = 5,000`, `MAX_MANIFEST_BYTES = 64 MB`.

---

## 5. Analytical Rigor & Google LE-Style A/B Scorecard

- **Space-Mean Speed (Edie / HCM):**
  $$v_{\mathrm{SMS}} = \frac{\mathrm{VKT}}{\mathrm{VHT}} = \frac{\sum_i v_i \cdot \Delta t_i}{\sum_i \Delta t_i}$$
  Never unweighted time-mean speed (TMS), which biases upward under stop-and-go congestion.
- **Warm-up exclusion:** Observations with `t < warmupSec` are excluded from all KPIs.
- **7 Scorecard Metrics (`Control (A)` vs `Exp (B)`):** `SMS (km/h)`, `P50 Speed`, `P90 Speed`, `Halted (%)` (`v < haltingThresholdMps`, `0.1 m/s` SUMO or `1.4 m/s` HCM), `Delay (s)`, `BTI (%)` (`(p95_rate - p50_rate) / p50_rate`), and `Peak Veh`.
- **3 Experiment Guardrails:**
  1. **Exposure symmetry:** Flags mismatched `warmupSec`, `haltingThresholdMps`, `freeFlowSpeedMps`, or active frame counts (`Asymmetric`).
  2. **Seed provenance:** Surfaces `n=1 seed (observational · no CI)` vs. `n=N seeds` on every pill, scorecard, and exported HUD.
  3. **Teleport jump audit:** Counts SUMO spawn/teleport discontinuities per arm (`A` vs `B`) using identical plausibility bounds.

---

## 6. Stakeholder Objection Disarmament

1. **NDA / DOT Privacy:** Zero network upload; sensitive `.net.xml` + `.fcd.xml` convert strictly offline using `tools/sumo_to_sumoviz.py` (Python stdlib only) and stay inside local browser memory.
2. **PowerPoint / Keynote Playback:** Export probes `video/mp4;codecs=avc1.42E01E` and `video/mp4` first for native slide embedding, falling back cleanly to WebM VP9/VP8 or crisp PNG snapshots.
3. **OSM 3D Coverage, Google Maps Quota & Offline Use:** Unlimited zero-key OpenFreeMap tiles provide global OSM footprints; optional Google Maps 2D/Satellite uses the built-in Demo Key (`100` loads/day); offline environments or tripped tile circuit-breakers (`6` errors in `8 s`) fall back cleanly to **Blueprint 3D** with full sidewalk/lane/crosswalk/signal geometry intact.

---

## 7. Prioritized Roadmap (P0–P2)

- **P0 — Shipped Core:** Dual `.sumoviz` v1 / streaming XML ingestion; Zurich flagship + 3×3 Grid demos; WGS84 ellipsoidal ($R_M$, $R_N$) projection; 6 agent classes (`car`, `bus`, `truck`, `bike`, `pedestrian`, `rail`); Figma-style urban network across `Paper`, `Slate`, & `Blueprint` 3D; OpenFreeMap 3D + Google Maps 2D/Satellite toggle; Google LE-style A/B scorecard; 16:9 `MediaRecorder` MP4/WebM + PNG export; offline Python CLI; 5-step Form-based Google Colab runner; CI gate + GitHub Pages deploy.
- **P1 — Next Iteration:** Optional custom GLB/OBJ mesh loader referencing legacy assets from `v0-cesium-legacy/frontend/public/glbs/` (`YS_Car.glb`, `YS_Bus.glb`, `YS_Train.glb`, `YS_Human.glb`, `YS_Drone.glb`, `YS_VTOL.glb`); synchronized dual-pane A/B split-screen viewport; frame-exact WebCodecs MP4 / GIF export; saved camera keyframe story mode; `Exp (B) − Control (A)` edge delta heatmap; multi-seed mean ± CI aggregation in CLI.
- **P2 — Exploration:** Optional photorealistic 3D Tiles adapter; stripped-down SUMO-in-WASM classroom demo spike.

---

## 8. Success Metrics, Validation Hypotheses, Decider Trade-Off & Kill Criteria

*Note: Time-to-clip and persona targets below are **untested product hypotheses** until validated against real unassisted user artifacts.*

| Metric / Guardrail | Baseline → Target | Verification Protocol |
| :--- | :--- | :--- |
| **Mandatory tokens / backend** | 1 token + Flask server → `0` keys, `0` servers | Fresh static build load |
| **Time to first 3D clip** *(Hypothesis)* | ~2–4 h (`sumo-gui` + Python + screen rec) → ≤ 2 min | 5-user unassisted task test with real `.net.xml`/`.fcd.xml` |
| **City-scale spatial accuracy** | Spherical drift over 10 km → `< 0.1 m` (`R_M`, `R_N`) | TS/Python WGS84 ellipsoidal cross-check unit tests |
| **Non-perf trust guardrail** | 0 silent projection/asymmetry failures | Auto-detect `projParameter="!"` → `Blueprint 3D`; visible `1 seed · no CI` + exposure symmetry guardrails |
| **3D playback fluidity** | **60 fps** (`≤ 16.6 ms` P95) for windowed/sliced demos; `≥ 30 fps` (`P95 < 33.3 ms`) at 5,000 active agents | DevTools 60-frame rolling window |
| **Release quality gate** | Green CI + HTTP 200 smoke check | `npm ci`, `py_compile`, notebook AST check, `tsc --noEmit`, `vitest run`, `vite build` |

**5-User Unassisted Task Rubric:** Recruit 3 traffic researchers/engineers + 2 policy stakeholders using their *own* non-sample runs: pass requires (1) load & correct geo/Blueprint mode without help, (2) toggle/explain `Control (A)` vs `Exp (B)` without misreading single-seed provenance or exposure guardrails, and (3) export a playable slide clip or PNG in ≤ 5 minutes.

**Explicit Decider Trade-Off:** We enforce an **`8M`-record (`~136 MB` SoA) browser ceiling** (rather than unbounded server-side streaming) to guarantee **`$0` hosting cost**, **zero NDA data upload**, and **60 fps static playback**—relying on `tools/sumo_to_sumoviz.py` and `colab/sumo_runner.ipynb` for windowing, subsampling, or OD/corridor slicing on `10 km × 10 km` / `1M`-vehicle studies.

**Kill / Pivot Criteria:**  
If raw in-browser XML parsing exceeds tab budgets (`> 8M` records, `> 350 MB` `.fcd.xml`, `> 128 MB` `.net.xml`, or `> 256 MB` gzip expansion) or triggers OOM crashes, direct users immediately to `tools/sumo_to_sumoviz.py` (NDA/local) or `colab/sumo_runner.ipynb` (public/cloud) rather than introducing any server backend. If `< 3/5` test users complete an unassisted clip export cleanly, pause P1 features and simplify the load/export UX first.
