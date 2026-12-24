# Product Requirements Document (PRD): SUMO Lens

**Status:** v1 Shipped / Ready for Review  
**Product Name:** **SUMO Lens** *(evolved from `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 24, 2026  
**Repository:** `Safadiyazan/Cesium-SUMO` (legacy CesiumJS/Flask baseline tagged at `v0-cesium-legacy`)

---

## 1. Executive Summary (BLUF)

**SUMO Lens** replaces the legacy multi-service `Cesium-SUMO` stack (Node/webpack + Python Flask + mandatory Cesium ion token) with a **zero-backend, static client-side 3D playback, KPI comparison, and clip studio** for Eclipse SUMO simulations—paired with a **zero-dependency offline Python CLI** (`tools/sumo_to_sumoviz.py`) and a **Google Colab Companion** (`colab/sumo_runner.ipynb`).

**Core Falsifiable Hypothesis:**  
If we deliver a zero-install static 3D visualizer accepting both raw SUMO XML and compact `.sumoviz` v1 SoA binary bundles with built-in Edie/HCM KPIs and 16:9 broadcast clip export, then traffic researchers, engineers, and policy makers can move from simulation output to a credible, shareable stakeholder briefing in **≤ 2 minutes** with **\$0 hosting cost** and **0 uploaded files**.

---

## 2. Problem & Competitive Positioning

### Why Legacy `Cesium-SUMO` Needed Replacement

| Dimension | Legacy `Cesium-SUMO` (`v0-cesium-legacy`) | **SUMO Lens (v1)** |
| :--- | :--- | :--- |
| **Runtime** | Node + webpack + Python Flask + `flask_cors` | Pure static Vite bundle (GitHub Pages) |
| **Auth / Cost** | Mandatory Cesium ion token (`token.js`) | 0 mandatory tokens (OpenFreeMap 3D default; optional session-only BYO key) |
| **3D Paradigm** | Heavy globe + terrain overhead | Architectural 3D map (OSM `fill-extrusion` buildings + LOD low-poly meshes) |
| **Heavy Runs** | Local Python/MATLAB environment | Offline CLI (`tools/sumo_to_sumoviz.py`) + free Colab runner (`colab/sumo_runner.ipynb`) |
| **Decision Value** | Visualization prototype only | Edie Space-Mean Speed KPIs, seed provenance badge, 16:9 clip export |

### Target Personas & Jobs-to-be-Done (JTBD)

| Persona | Context | Core JTBD |
| :--- | :--- | :--- |
| **Traffic Researcher / PhD** | Papers, signal optimization, TraCI sweeps | "Convert large sweeps cleanly into `.sumoviz`, inspect exact Edie KPIs with explicit seed count, and export crisp clips for talks." |
| **Transport / Mobility Engineer** | Corridor studies, public consultations, NDA DOT networks | "Convert restricted `.net.xml`/`.fcd.xml` offline with zero upload and show stakeholders queue reductions in 3D." |
| **Policy Maker / Executive** | Briefings, budget reviews | "Watch a clean 15-second 16:9 clip of Baseline vs. Intervention with readable legend and honest metrics—no GIS tools required." |

---

## 3. Goals & Non-Goals

### Goals (v1 Shipped Scope)
- **Zero-install static delivery:** Immediate interactive demo on load (`?demo=nyc-corridor`, `?demo=blueprint-grid` via strict static allowlist).
- **Dual ingestion:** Browser streaming Web Worker for raw `.net.xml` + `.fcd.xml` **and** compact `.sumoviz` v1 binary bundles (raw or gzip).
- **Two-tier + offline CLI workflow:** Browser for small/medium runs; local stdlib-only CLI (`tools/sumo_to_sumoviz.py`) for NDA/DOT networks; Google Colab (`colab/sumo_runner.ipynb`) for public heavy SUMO 1.21.0 / TraCI runs.
- **Architectural 3D minimalism:** `Paper` (light), `Slate` (dark), and `Blueprint` (zero-network local XY drafting floor) with smooth LOD switching (zoom `15.5` enter / `15.0` exit hysteresis).
- **Credible KPI engine:** Edie Space-Mean Speed (`VKT / VHT`), mean delay, P50/P90 speed, Buffer Time Index (BTI), halted share, warm-up exclusion, teleport jump count, and explicit **seed provenance badge** (`n=1 seed` never framed as multi-seed significance).
- **Persuasion-ready export:** 16:9 `MediaRecorder` clip export (MP4 H.264 probe → WebM VP9/VP8 → WebM) + PNG snapshot with 5% broadcast safe-zone HUD.

### Non-Goals (Out of Scope for v1)
- **No backend / real-time IoT digital twin:** No live sensor feeds, auth, database, or server-side XML conversion.
- **No full SUMO-in-WASM engine:** Heavy simulation stays in local SUMO CLI or free Google Colab.
- **No network/signal editor:** Editing `.net.xml` geometry or signal plans stays in `netedit` / TraCI.

---

## 4. Reconciled Scale Math & Browser Budget

All storage and performance claims are reconciled against the frozen **17 B/record** `.sumoviz` v1 SoA payload (`vehId` 4B + `dxMeters` 4B + `dyMeters` 4B + `headingU16` 2B + `speedU16` 2B + `vType` 1B):

| Workload | Vehicle-Steps | Uncompressed SoA Size | v1 Path |
| :--- | ---: | ---: | :--- |
| Fast benchmark / short corridor | `100,000` | `1.7 MB` | Loads directly in browser (target ≤ 3 s) |
| Medium corridor (e.g., 500 veh × 1,800 s, 1 Hz) | `900,000` | `15.3 MB` | Direct browser Web Worker or `.sumoviz` |
| **Browser hard cap (`MAX_RECORDS`)** | **`8,000,000`** | **`~136 MB`** | Enforced in `src/core/sumoviz.ts` & `xmlStreamParser.ts` |
| City-scale ceiling (5,000 veh × 3,600 s, 1 Hz) | `18,000,000` | `~306 MB` | Window or subsample via CLI (`--max-records`) / Colab |

Additional safety bounds: `MAX_FCD_BYTES = 350 MB` (raw `.fcd.xml`), `MAX_NET_BYTES = 128 MB`, `MAX_UNCOMPRESSED_BYTES = 256 MB`, `MAX_DECOMPRESSION_RATIO = 20×`, `MAX_FRAMES = 500,000`, `MAX_LANES = 25,000`, `MAX_LANE_VERTICES = 5,000`, `MAX_MANIFEST_BYTES = 64 MB`.

---

## 5. Analytical Rigor & KPI Standards

- **Space-Mean Speed (Edie / HCM):**
  $$v_{\mathrm{SMS}} = \frac{\mathrm{VKT}}{\mathrm{VHT}} = \frac{\sum_i v_i \cdot \Delta t_i}{\sum_i \Delta t_i}$$
  Never unweighted time-mean speed (TMS), which biases upward under stop-and-go congestion.
- **Warm-up exclusion:** Observations with `t < warmupSec` are excluded from all KPIs.
- **Delay & Halting:** Mean delay sums `max(0, 1 - min(v, v_ff) / v_ff) * dt` normalized per unique vehicle; halting uses `v < haltingThresholdMps` (default `0.1 m/s` SUMO; UI toggle `1.4 m/s` HCM).
- **Reliability & Dispersion:** P50/P90 speed (deterministic stride reservoir capped at `200,000` samples) and Buffer Time Index `(p95_rate - p50_rate) / p50_rate`.
- **Single-seed provenance:** Every visible delta pill, KPI panel, and exported HUD displays `seedCount` (`1 seed · no CI` vs `N seeds`) so single-seed illustrative demos are never mistaken for multi-seed statistically significant findings.

---

## 6. Stakeholder Objection Disarmament

1. **NDA / DOT Privacy:** Zero network upload; sensitive `.net.xml` + `.fcd.xml` convert strictly offline using `tools/sumo_to_sumoviz.py` (Python stdlib only) and stay inside local browser memory.
2. **PowerPoint / Keynote Playback:** Export probes `video/mp4;codecs=avc1.42E01E` and `video/mp4` first for native slide embedding, falling back cleanly to WebM VP9/VP8 or crisp PNG snapshots.
3. **OSM 3D Coverage & Offline Use:** Zero-key OpenFreeMap tiles provide global OSM footprints; synthetic grids and offline environments automatically run on the zero-network **Blueprint 3D** floor (triggered manually or by the tile circuit-breaker).

---

## 7. Prioritized Roadmap (P0–P2)

- **P0 — v1 Shipped:** Dual `.sumoviz` v1 / streaming XML ingestion; MapLibre 3D (`Paper`, `Slate`, `Blueprint`); LOD low-poly vehicles ↔ dots; Edie KPI engine + seed provenance badge; 16:9 `MediaRecorder` MP4/WebM + PNG export; offline Python CLI (`tools/sumo_to_sumoviz.py`); Google Colab runner (`colab/sumo_runner.ipynb`); CI gate + GitHub Pages deploy; fail-closed BYO-key session-only adapter foundation.
- **P1 — Next Iteration:** Synchronized dual-pane A/B split-screen viewport; frame-exact WebCodecs MP4 / GIF export; saved camera keyframe story mode; `Scenario B − A` edge delta heatmap layer; multi-seed mean ± CI aggregation in CLI.
- **P2 — Exploration:** Optional photorealistic 3D Tiles adapter; stripped-down SUMO-in-WASM classroom demo spike.

---

## 8. Success Metrics, Validation Hypotheses, Decider Trade-Off & Kill Criteria

*Note: Time-to-clip and persona targets below are **untested product hypotheses** until validated against real unassisted user artifacts.*

| Metric / Guardrail | Baseline → Target | Verification Protocol |
| :--- | :--- | :--- |
| **Mandatory tokens / backend** | 1 token + Flask server → `0` keys, `0` servers | Fresh static build load |
| **Time to first 3D clip** *(Hypothesis)* | ~2–4 h (`sumo-gui` + Python + screen rec) → ≤ 2 min | 5-user unassisted task test with real `.net.xml`/`.fcd.xml` |
| **Non-perf trust guardrail** | 0 silent projection/building-clip failures | Auto-detect `projParameter="!"` → `Blueprint 3D`; visible `1 seed · no CI` chip |
| **3D playback fluidity** | ≥ 30 FPS with 5,000 vehicles (LOD active) | DevTools 60-frame rolling window (`P95 < 33 ms`) |
| **Fast bundle load** | ≤ 3 s for 100k steps (`1.7 MB` SoA) | Browser decode + render benchmark |
| **Release quality gate** | Green CI + HTTP 200 smoke check | `npm ci`, `py_compile`, notebook AST check, `tsc --noEmit`, `vitest run`, `vite build` |

**5-User Unassisted Task Rubric:** Recruit 3 traffic researchers/engineers + 2 policy stakeholders using their *own* non-sample runs: pass requires (1) load & correct geo/Blueprint mode without help, (2) toggle/explain Baseline vs Intervention without misreading single-seed provenance, and (3) export a playable slide clip or PNG in ≤ 5 minutes.

**Explicit Decider Trade-Off:** We accepted an **`8M`-record (`~136 MB` SoA) browser ceiling** (over unbounded server-side streaming) to guarantee **`$0` hosting cost**, **zero NDA data upload**, and **instant static deployability**—using `tools/sumo_to_sumoviz.py` and `colab/sumo_runner.ipynb` as the zero-server escape hatch.

**Kill / Pivot Criteria:**  
If raw in-browser XML parsing exceeds tab budgets (`> 8M` records, `> 350 MB` `.fcd.xml`, `> 128 MB` `.net.xml`, or `> 256 MB` gzip expansion) or triggers OOM crashes, direct users immediately to `tools/sumo_to_sumoviz.py` (NDA/local) or `colab/sumo_runner.ipynb` (public/cloud) rather than introducing any server backend. If `< 3/5` test users complete an unassisted clip export cleanly, pause P1 features and simplify the load/export UX first.
