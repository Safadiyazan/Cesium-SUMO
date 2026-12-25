# Technical Design Document (TDD): SUMO Lens

**Status:** v1.1 Updated Architecture / Ready for Review  
**Product Name:** **SUMO Lens** *(open-science successor to `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 25, 2026  
**Repository:** `Safadiyazan/sumo-lens` (legacy CesiumJS/Flask baseline tagged `v0-cesium-legacy` and branched at `legacy/v0-cesium`)

---

## 1. Architecture Overview (BLUF)

**SUMO Lens** is a **100% static client-side TypeScript + Vite 3D application** paired with two companion ingestion tools targeting the frozen **`.sumoviz` v1** binary wire format:

```text
TIER 1 — Browser (Private, Zero Install)      OFFLINE CLI (NDA / DOT)              TIER 2 — Colab Form Runner
[Local .net.xml + .fcd.xml]                   [tools/sumo_to_sumoviz.py]           [colab/sumo_runner.ipynb]
        │  ReadableStream (Web Worker)          ├── Python 3.10+ stdlib only         ├── 1. Imports  2. Helpers
        ▼                                       ├── XXE-guarded iterparse + clear    ├── 3. Configure Scenario (Form/CLI)
[src/core/xmlStreamParser.ts]                   ├── WGS84 ellipsoidal (R_M, R_N)     ├── 4. Run (window/slice/TraCI)
        │                                       └── Optional pyproj/sumolib          └── 5. Download (.sumoviz --gzip)
        └──────────────────────────────┬───────────────┴─────────────────────────────────────┘
                                       ▼
                         [.sumoviz v1 SoA Binary Store]
                           ├── 16B header ("SVIZ") + 4B-aligned UTF-8 manifest
                           ├── WGS84 ellipsoidal Float32 offsets (dxMeters, dyMeters; <0.1m / 10km)
                           ├── 6 agent classes (0..5: car, bus, truck, bike, pedestrian, rail)
                           ├── Edie/HCM KPIs + Google LE A/B scorecard + 3 guardrails
                           └── coordMode: "wgs84" (OpenFreeMap 3D / Google 2D+Sat) | "local_xy" (Blueprint 3D)
                                       │
                                       ▼
                         [SceneController: MapLibre + Deck.gl]
                           ├── BasemapAdapter (osm-free default | google-maps 2D/Sat Demo/BYO | mapbox-byo | custom-byo)
                           ├── Figma-style urban layers (sidewalks, lane beds, crosswalks, signals, parks) across ALL themes
                           ├── Tile circuit-breaker (6 errors / 8s -> Blueprint 3D)
                           ├── LOD hysteresis (3D meshes >= 15.5 | Dots < 15.0)
                           └── Shortest-arc heading lerp + teleport jump guard
                                       │
                                       ▼
                         [16:9 Broadcast Exporter & UI]
                           ├── Start/End trim + 5% safe-zone HUD (Canvas fillText only)
                           └── MediaRecorder MP4/WebM MIME probe + PNG fallback
```

---

## 2. Frozen `.sumoviz` v1 Binary Wire Format

Authoritative implementations: [`src/core/sumoviz.ts`](../src/core/sumoviz.ts) and [`tools/sumo_to_sumoviz.py`](../tools/sumo_to_sumoviz.py).  
All multi-byte fields are **strictly Little-Endian**. Alignment helpers: `align4(n) = (n + 3) & ~3`, `align2(n) = (n + 1) & ~1`.

| Offset | Field | Type | Alignment | Description |
| :--- | :--- | :--- | :--- | :--- |
| `0` | `magic` | `char[4]` | 1B | ASCII `"SVIZ"` (`0x53 0x56 0x49 0x5A`) |
| `4` | `schemaVersion` | `uint16` | 2B | Must equal `1` |
| `6` | `flags` | `uint16` | 2B | Bit 0 (`0x0001`) = `hasNetwork` (`lanes.length > 0`) |
| `8` | `manifestByteLen` | `uint32` | 4B | Exact UTF-8 JSON length (`≤ 64 MiB`) |
| `12` | `frameCount` | `uint32` | 4B | Number of timesteps (`F`) |
| `16` | `manifest` | `utf8[manifestByteLen]` + zero-pad | 4B | Padded to `align4(16 + manifestByteLen)` |
| `off_ft` | `frameTimes` | `float32[F]` | 4B | Monotonic frame timestamps (seconds) |
| `off_fo` | `frameOffsets` | `uint32[F + 1]` | 4B | CSR offsets; `frameOffsets[0] === 0`, `frameOffsets[F] === N` |
| `off_id` | `vehId` | `uint32[N]` | 4B | Deterministic compact numeric agent ID (`<vehicle>` or `<person>`) |
| `off_dx` | `dxMeters` | `float32[N]` | 4B | East meters from `originLon` (WGS84 prime-vertical radius $R_N$) |
| `off_dy` | `dyMeters` | `float32[N]` | 4B | North meters from `originLat` (WGS84 meridional radius $R_M$) |
| `off_hd` | `headingU16` | `uint16[N]` | 2B | Quantized clockwise-from-North degrees |
| `off_sp` | `speedU16` | `uint16[N]` | 2B | Quantized speed (`0.01 m/s` resolution) |
| `off_vt` | `vType` | `uint8[N]` + zero-pad | 4B | `0: car`, `1: bus`, `2: truck`, `3: bike`, `4: pedestrian`, `5: rail` |

**Optional Gzip Framing:** Outputs written with `--gzip` carry standard gzip magic (`0x1F 0x8B`). `decodeSumoViz()` auto-detects and expands via `gunzipBounded()` (`DecompressionStream('gzip')`).

**Required Manifest Fields:** `schemaVersion: 1`, `name`, `description?`, `scenarioTag?`, `coordMode` (`"wgs84" | "local_xy"`), `originLon`, `originLat`, `dt` (`> 0`), `duration`, `warmupSec`, `seedCount`, `freeFlowSpeedMps`, `haltingThresholdMps`, `vTypes: ["car","bus","truck","bike","pedestrian","rail"]`, optional `network: { lanes: [{ id, pts: [dx0, dy0, ...], width?, speedLimit? }] }` (capped at `25,000` non-internal lanes).

**Honest City-Scale Reconciliation (17 B/record core SoA):**
- `100,000` records = `1.7 MB`
- `8,000,000` records (`MAX_RECORDS`) = `~136 MB` (browser hard cap)
- `5,000 vehicles × 3,600 s (1 Hz)` = `18,000,000` records (`~306 MB`)
- `1,000,000 vehicles × 3,600 s (1 Hz)` across `10 km × 10 km` = `3,600,000,000` records (`~61.2 GB` SoA) → exceeds browser memory; requires **Colab/CLI time-windowing, temporal/spatial subsampling (`--max-records`, `--step-length`), or OD/corridor slicing** prior to browser load to maintain **60 fps**.

---

## 3. Spatial Math, WGS84 Ellipsoidal Projection & Quantization

### WGS84 Ellipsoidal Local `Float32` Offsets (`< 0.1 m` over `10 km × 10 km`)
Web Mercator / ECEF coordinates lose precision in 32-bit GPU vertex buffers, while naive spherical `R_EARTH` introduces tens of meters of N–S scale drift at mid-latitudes (e.g., Zurich `47.376° N`). Both TypeScript ([`src/core/sumoviz.ts`](../src/core/sumoviz.ts)) and Python ([`tools/sumo_to_sumoviz.py`](../tools/sumo_to_sumoviz.py)) compute exact **WGS84 ellipsoidal meridional ($R_M$) and prime-vertical ($R_N$) radii** at `originLat` ($\phi_0$):

```ts
// WGS84 ellipsoid constants
const WGS84_A = 6378137.0;
const WGS84_E2 = 0.0066943799901413165; // f * (2 - f), f = 1 / 298.257223563

const phi = originLat * DEG_TO_RAD;
const sinPhi = Math.sin(phi);
const denom = Math.sqrt(1 - WGS84_E2 * sinPhi * sinPhi);
const RN = WGS84_A / denom;                                   // prime-vertical radius (East-West)
const RM = (WGS84_A * (1 - WGS84_E2)) / (denom * denom * denom); // meridional radius (North-South)
const cosLat = Math.max(1e-6, Math.cos(phi));

// Forward (lon/lat -> local meters)
dx = (lon - originLon) * DEG_TO_RAD * RN * cosLat;
dy = (lat - originLat) * DEG_TO_RAD * RM;

// Inverse (local meters -> lon/lat)
lon = originLon + (dx / (RN * cosLat)) * RAD_TO_DEG;
lat = originLat + (dy / RM) * RAD_TO_DEG;
```

This keeps `10 km × 10 km` city coordinates accurate to **`< 0.1 m`** against OSM basemaps while preserving sub-millimeter `Float32` GPU precision. In `local_xy` mode, coordinates center on `.net.xml` `convBoundary` midpoint with `originLon = 0, originLat = 0`.

### Quantization (Python CLI Matches JS `Math.round()` Exactly)
Python uses `math.floor(x + 0.5)` so `.5` ties match JavaScript `Math.round()`:
- `headingU16 = round((((deg % 360) + 360) % 360) / 360 * 65535) & 0xFFFF`
- `speedU16   = round(max(0, min(655.35, mps)) * 100) & 0xFFFF`

### Shortest-Arc Heading Wrap & Teleport Jump Guard
From [`src/core/interpolator.ts`](../src/core/interpolator.ts):
```ts
const delta = ((((b - a) % 360) + 540) % 360) - 180;
const heading = (((a + delta * alpha) % 360) + 360) % 360;
```
Prevents `359° → 1°` from spinning `358°` backward. Position/heading interpolation is skipped whenever:
```ts
jumpDist > Math.max(40, 2.5 * Math.max(v0, v1, 20) * Math.max(dt, 0.1))
```
so SUMO spawn/teleport jumps never streak agents through buildings.

---

## 4. Analytical KPI Engine & Google LE-Style A/B Scorecard (`src/core/kpis.ts`)

- **Space-Mean Speed (Edie / HCM):** `v_sms = VKT / VHT = sum(v_i * dt_i) / sum(dt_i)` (strictly post-warmup: `t >= warmupSec`).
- **7 Scorecard Metrics (`Control (A)` vs `Exp (B)`):**
  1. `SMS (km/h)`
  2. `P50 Speed` (deterministic stride reservoir capped at `200,000` samples)
  3. `P90 Speed`
  4. `Halted (%)` (`v < haltingThresholdMps`, default `0.1 m/s`)
  5. `Delay (s)` (per-unique-agent average of `sum(max(0, 1 - min(v, v_ff) / v_ff) * dt)`)
  6. `BTI (%)` (`(p95_rate - p50_rate) / p50_rate` over per-agent travel-time rates, min duration `2 * dt`)
  7. `Peak Veh`
- **3 Experiment Guardrails:** `exposureSymmetric` (`warmup`, `halting-threshold`, `free-flow`, `steps`), `seedCount` (`n=1 seed` vs `n=N seeds`), and `teleportJumps` (`A` vs `B`).

---

## 5. Rendering, 6 Modular Agent Classes, Urban Network & Basemap Adapter

- **MapLibre GL JS 3D & Basemap Adapter** (`src/render/basemapAdapter.ts`):
  - **OpenFreeMap 3D (default):** Unlimited zero-key vector tiles (`https://tiles.openfreemap.org/planet`) with extruded OSM `fill-extrusion` buildings (`Paper`, `Slate`).
  - **Google Maps JS API 2D/Satellite toggle:** Works with the built-in no-billing **Maps Demo Key** (`100` loads/day quota) or user-supplied BYO key for Roadmap / Satellite imagery alongside `Paper` / `Slate`.
  - **BYO Mapbox / Custom HTTPS Style / Blueprint 3D:** `Blueprint 3D` runs 100% offline with zero network requests.
- **Figma-Style Urban Network Layers** (`src/render/sceneController.ts` + `src/render/palettes.ts`):
  - Renders **sidewalk/curb casings**, **lane beds & dividers**, **pedestrian crosswalks**, **traffic signal dots**, and **green parks** consistently across **Paper 3D**, **Slate 3D**, and **Blueprint 3D**.
  - Color architecture derived from *"PhD | Transit and control the traffic as the heart transports the blood and oxygen"*: `#A50E0E` (congestion / rail), `#137333` (flow / active mobility / parks), `#174EA6` (free-flow / transit cars).
- **6 Modular Agent Classes (`0..5`) & Legacy GLB Path** (`src/render/vehicleMeshes.ts`):
  - `MapboxOverlay({ interleaved: true })` running:
    - **Zoom ≥ 15.5 (`3d` mode):** `SimpleMeshLayer` stylized low-poly meshes for all 6 classes (`0: car`, `1: bus`, `2: truck`, `3: bike`, `4: pedestrian`, `5: rail`), front-bumper origin (`local y = 0`, rearward to `-length`) aligned to Eclipse SUMO 1.18 defaults.
    - **Zoom < 15.0 (`dots` mode):** `ScatterplotLayer` scaled circles (0.5-zoom hysteresis prevents thrashing).
  - **Legacy GLB/OBJ upgrade path (P1/P2):** Modular mesh registry supports swapping procedural geometries for custom GLB/OBJ assets from `v0-cesium-legacy/frontend/public/glbs/` (`YS_Car.glb`, `YS_Bus.glb`, `YS_Train.glb`, `YS_Human.glb`, `YS_Drone.glb`, `YS_VTOL.glb`).
  - `preserveDrawingBuffer: true` enabled for clean Canvas snapshots and `MediaRecorder` compositing.

---

## 6. Trust-Boundary & Security Table

| Threat / Boundary | Control Implemented | Location |
| :--- | :--- | :--- |
| **XSS / Script Injection** | Strict CSP (`script-src 'self'; object-src 'none'; base-uri 'none'`), `referrer="no-referrer"`, strictly `textContent` / Canvas `fillText` for manifest titles/tags/errors (zero untrusted `innerHTML`). | [`index.html`](../index.html), [`src/export/exporter.ts`](../src/export/exporter.ts) |
| **XXE / Billion-Laughs XML** | Browser rejects `<!DOCTYPE` and `<!ENTITY` declarations on UTF-8 streams before parsing (`src/core/projection.ts`, `xmlStreamParser.ts`); Python CLI adds UTF-16 null-collapsed + 32 B overlap-window scanning. | [`src/core/projection.ts`](../src/core/projection.ts), [`tools/sumo_to_sumoviz.py`](../tools/sumo_to_sumoviz.py) |
| **Gzip / Decompression Bomb** | `gunzipBounded()`, worker `.net.xml.gz`/`.fcd.xml.gz` streams, and Python CLI `_SafeXmlStream` all enforce `256 MB` max expanded size (`128 MB` for `.net.xml`) **and** `20×` max expansion ratio before cancellation. | `sumoviz.ts`, `parser.worker.ts`, `tools/sumo_to_sumoviz.py` |
| **Memory Exhaustion / OOM** | Hard cap `MAX_RECORDS = 8,000,000`, `MAX_FRAMES = 500,000`, `MAX_MANIFEST_BYTES = 64 MiB`, `MAX_CARRY_BYTES = 1 MiB`, `MAX_LANES = 25,000`, `MAX_LANE_VERTICES = 5,000`, strict `originLon/Lat`, `network.lanes`, and monotonic `frameTimes` checks. | `sumoviz.ts`, `xmlStreamParser.ts`, `projection.ts` |
| **BYO / Demo API Key Exposure** | Keys stored in `sessionStorage` by default (`rememberOnDevice` opt-in to `localStorage` only on `https:` / `localhost` / `127.0.0.1`); HTTPS-only custom style URL validation **failing closed to offline `createBlueprintStyle()`**; `sanitizeErrorMessage()` redacts `pk.*`, `sk.*`, `AIza*`, `Bearer`, `token=`, `key=`, and `%3D`-encoded variants. | [`src/render/basemapAdapter.ts`](../src/render/basemapAdapter.ts) |
| **SSRF / Open Redirect (`?demo=`)** | `resolveDemoParam()` accepts only static allowlist (`zurich-corridor`, `blueprint-grid`); arbitrary URLs rejected. | [`src/core/demos.ts`](../src/core/demos.ts) |
| **Supply Chain / Determinism** | Pinned Eclipse SUMO + `traci` in Form-based Colab (`Imports → Helpers → Configure Scenario → Run → Download`); `npm ci` locked dependencies in CI; zero-dependency stdlib Python CLI with atomic temp-file output replace. | `colab/sumo_runner.ipynb`, `package-lock.json` |

---

## 7. Reliability & Graceful Degradation

| Failure Mode | Trigger | Automatic Recovery |
| :--- | :--- | :--- |
| **Tile CDN Outage / Demo Quota / Offline** | `6` tile errors within `8,000 ms` | Circuit-breaker switches to zero-network `createBlueprintStyle()` (`Blueprint 3D`) with non-blocking notice; sidewalks, lanes, crosswalks, parks, signals, and all 6 agent classes stay live. |
| **WebGL Context Loss** | GPU reset / tab eviction | Calls `ev.preventDefault()`, halts auto-orbit RAF, raises clear paused-state notice, resumes cleanly on `webglcontextrestored`. |
| **Missing Codec / No `MediaRecorder`** | Legacy browser / restricted policy | MIME probe order: `video/mp4;codecs=avc1.42E01E` → `video/mp4` → `video/webm;codecs=vp9` → `video/webm;codecs=vp8` → `video/webm`; falls back cleanly to PNG snapshot export. |
| **Oversized File / Non-Geo Net** | `> 8M` records, `> 350 MB` `.fcd.xml`, or `projParameter="!"` | Structured `OVER_BUDGET_USE_COLAB` error links to CLI/Colab windowing/subsampling; missing/invalid projection warns explicitly and activates `local_xy` Blueprint 3D floor. |
| **Regression / Legacy Need** | Emergency rollback | `git checkout v0-cesium-legacy` or `git checkout legacy/v0-cesium` restores full pre-v1 CesiumJS + Flask repo and GLBs. |

---

## 8. CI Test Gate & Deployment

- **CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** `timeout-minutes: 15`, Node 22 + Python 3.12: `npm ci` → `python3 -m py_compile tools/sumo_to_sumoviz.py tools/sumo_osm_wizard.py` → Colab `nbformat 4` JSON + cell `compile()` check → `npm run typecheck` (`tsc --noEmit`) → `npm test` (`vitest run`) → `npm run build` (`vite build`).
- **Pages Deploy ([`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml)):** Runs full CLI/Colab/typecheck/test/build checks before deploying `dist/` via `actions/deploy-pages@v4`, followed by a retried HTTP 200 smoke check against `page_url` (`timeout-minutes: 10`).

---

## 9. One-Way vs. Two-Way Doors, Alternatives Considered & Scale Physics

### One-Way vs. Two-Way Doors
- **One-Way Door (Frozen Contract):** `.sumoviz` v1 Little-Endian SoA binary header (`SVIZ`, `schemaVersion = 1`), `vType` enum (`0..5`), and `coordMode` (`wgs84` | `local_xy`) — must stay N-1 backwards compatible for external Colab/CLI bundles.
- **Two-Way Doors (Swappable):** `BasemapAdapter` provider (`osm-free` ↔ `google-byo` ↔ `mapbox-byo` ↔ `custom-byo`), modular mesh registry (`vehicleMeshes.ts` procedural meshes ↔ legacy GLBs), and UI theme CSS tokens.

### Alternatives Considered (With Crossover Thresholds)
| Decision | Chosen | Rejected Alternative | Crossover Threshold / Why |
| :--- | :--- | :--- | :--- |
| **Projection Math** | Exact WGS84 ellipsoidal ($R_M$, $R_N$) | Spherical `R_EARTH = 6378137` | Spherical N–S drift reaches tens of meters across `10 km × 10 km` mid-latitude cities (e.g., Zurich); $R_M / R_N$ keeps error `< 0.1 m` at zero runtime cost. |
| **Binary Wire Format** | Custom 17 B/rec SoA (`.sumoviz` v1) | Apache Parquet / Arrow JS | Parquet/Arrow WASM readers add ~1.5–3 MB gzipped bundle weight; custom SoA codec is ~6 KB zero-dependency and reads straight into WebGL typed arrays. |
| **3D Engine** | MapLibre GL JS 5 + Deck.gl 9.4 | CesiumJS 3D Globe | Cesium adds token friction, ~4+ MB assets, and terrain overhead. Switch back (or add P2 adapter) only when true elevation/terrain flythroughs are required. |
| **Compute Tier** | Browser Worker + Offline CLI / Form Colab | Hosted FastAPI/S3 streaming backend | Browser holds up to `8M` records (`~136 MB` SoA) at `$0` hosting cost and zero NDA upload; CLI/Colab slices `10 km × 10 km` / `1M`-vehicle runs cleanly. |

### Scale Physics & Numeric SLOs
- **Bundle Size:** Target `< 1.5 MB` gzipped (main JS ~550–650 kB gzipped + ~14 kB CSS).
- **Peak Browser RAM:** During gzipped `.sumoviz` decode at `256 MB` cap, temporary compressed + expanded + aligned copy buffers peak at ~2–3× raw payload (`~410–770 MB`). Raw `.fcd.xml` streaming avoids holding XML DOM trees in RAM.
- **Frame Budget:** Target **60 fps (`≤ 16.6 ms` P95)** for windowed/sliced city corridor demos and `≥ 30 fps` (`≤ 33.3 ms` P95) at 5,000 active agents under LOD switching; paused `rAF` skips redundant Deck.gl uploads via `needsRender` dirty flag.
- **Availability SLO:** Static site HTTP 200 on deploy smoke check; tile-layer availability decoupled via 6-error/8s circuit breaker to zero-network Blueprint 3D.
