# Technical Design Document (TDD): SUMO Lens

**Status:** v1 Shipped / Ready for Review  
**Product Name:** **SUMO Lens** *(evolved from `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 24, 2026  
**Repository:** `Safadiyazan/Cesium-SUMO` (legacy commit tagged `v0-cesium-legacy`)

---

## 1. Architecture Overview (BLUF)

**SUMO Lens** is a **100% static client-side TypeScript + Vite 3D application** paired with two companion ingestion tools targeting the exact same frozen **`.sumoviz` v1** binary wire format:

```text
TIER 1 — Browser (Private, Zero Install)      OFFLINE CLI (NDA / DOT)              TIER 2 — Colab (Heavy / TraCI)
[Local .net.xml + .fcd.xml]                   [tools/sumo_to_sumoviz.py]           [colab/sumo_runner.ipynb]
        │  ReadableStream (Web Worker)          ├── Python 3.10+ stdlib only         ├── eclipse-sumo==1.21.0 + traci
        ▼                                       ├── XXE-guarded iterparse + clear    ├── Baseline vs TraCI Priority
[src/core/xmlStreamParser.ts]                   └── Optional pyproj/sumolib          └── Calls sumo_to_sumoviz.py --gzip
        │                                              │                                     │
        └──────────────────────────────┬───────────────┴─────────────────────────────────────┘
                                       ▼
                         [.sumoviz v1 SoA Binary Store]
                           ├── 16B header ("SVIZ") + 4B-aligned UTF-8 manifest
                           ├── Local Float32 meter offsets (dxMeters, dyMeters)
                           ├── Edie/HCM KPIs + seedCount provenance + teleport count
                           └── coordMode: "wgs84" (OpenFreeMap 3D) | "local_xy" (Blueprint 3D)
                                       │
                                       ▼
                         [SceneController: MapLibre + Deck.gl]
                           ├── BasemapAdapter (osm-free default | mapbox-byo | custom-byo)
                           ├── Tile circuit-breaker (6 errors / 8s -> Blueprint 3D)
                           ├── LOD hysteresis (3D meshes ≥ 15.5 | Dots < 15.0)
                           └── Shortest-arc heading lerp + teleport jump guard
                                       │
                                       ▼
                         [16:9 Broadcast Exporter & UI]
                           ├── 5% safe-zone HUD (Canvas fillText only)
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
| `8` | `manifestByteLen` | `uint32` | 4B | Exact UTF-8 JSON length (≤ `64 MiB`) |
| `12` | `frameCount` | `uint32` | 4B | Number of timesteps (`F`) |
| `16` | `manifest` | `utf8[manifestByteLen]` + zero-pad | 4B | Padded to `align4(16 + manifestByteLen)` |
| `off_ft` | `frameTimes` | `float32[F]` | 4B | Monotonic frame timestamps (seconds) |
| `off_fo` | `frameOffsets` | `uint32[F + 1]` | 4B | CSR offsets; `frameOffsets[0] === 0`, `frameOffsets[F] === N` |
| `off_id` | `vehId` | `uint32[N]` | 4B | Deterministic compact numeric vehicle ID |
| `off_dx` | `dxMeters` | `float32[N]` | 4B | East meters from `originLon` |
| `off_dy` | `dyMeters` | `float32[N]` | 4B | North meters from `originLat` |
| `off_hd` | `headingU16` | `uint16[N]` | 2B | Quantized clockwise-from-North degrees |
| `off_sp` | `speedU16` | `uint16[N]` | 2B | Quantized speed (`0.01 m/s` resolution) |
| `off_vt` | `vType` | `uint8[N]` + zero-pad | 4B | `0: car`, `1: bus`, `2: truck`, `3: bike` |

**Optional Gzip Framing:** Outputs written with `--gzip` carry standard gzip magic (`0x1F 0x8B`). `decodeSumoViz()` auto-detects and expands via `gunzipBounded()` (`DecompressionStream('gzip')`).

**Required Manifest Fields:** `schemaVersion: 1`, `name`, `description?`, `scenarioTag?`, `coordMode` (`"wgs84" | "local_xy"`), `originLon`, `originLat`, `dt` (`> 0`), `duration`, `warmupSec`, `seedCount`, `freeFlowSpeedMps`, `haltingThresholdMps`, `vTypes: ["car","bus","truck","bike"]`, optional `network: { lanes: [{ id, pts: [dx0, dy0, ...], width?, speedLimit? }] }` (capped at `25,000` non-internal lanes).

**Scale Reconciliation (17 B/record core SoA):**
- `100,000` records = `1.7 MB`
- `8,000,000` records (`MAX_RECORDS`) = `~136 MB`
- `5,000 vehicles × 3,600 s (1 Hz) = 18,000,000` records (`~306 MB`) → clip or subsample via CLI/Colab before browser load.

---

## 3. Spatial Math, Quantization & Interpolation

### Local `Float32` Meter Offsets (Jitter-Free GPU Precision)
Web Mercator / ECEF coordinates lose precision in 32-bit GPU vertex buffers. SUMO Lens anchors every simulation to `(originLon, originLat)` using equirectangular local meter offsets (`R_EARTH = 6378137` m):

```ts
cosLat = Math.max(1e-6, Math.cos(originLat * Math.PI / 180));
dx = (lon - originLon) * (Math.PI / 180) * 6378137 * cosLat;
dy = (lat - originLat) * (Math.PI / 180) * 6378137;
```

In `local_xy` mode, coordinates center on `.net.xml` `convBoundary` midpoint (or FCD mean center) with `originLon = 0, originLat = 0`, keeping `Float32` accuracy sub-millimeter within tens of kilometers.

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
so SUMO spawn/teleport jumps never streak vehicles through buildings.

---

## 4. Analytical KPI Engine (`src/core/kpis.ts`)

- **Space-Mean Speed (Edie / HCM):** `v_sms = VKT / VHT = sum(v_i * dt_i) / sum(dt_i)` (strictly post-warmup: `t >= warmupSec`).
- **Mean Delay:** Per-unique-vehicle average of `sum(max(0, 1 - min(v, v_ff) / v_ff) * dt)`.
- **Halting:** Count & share of vehicle-seconds with `v < haltingThresholdMps` (default `0.1 m/s`).
- **Percentiles:** `p50SpeedKmh` / `p90SpeedKmh` via deterministic stride reservoir capped at `200,000` observations.
- **Buffer Time Index (BTI):** `(p95_rate - p50_rate) / p50_rate` over per-vehicle travel-time rates (`1 / vehSms`, min duration `2 * dt`).
- **Teleport Jumps & Seed Provenance:** Tracks `teleportJumps` using the same `maxPlausible` guard and propagates `seedCount` (default `1`) into UI badges and exported HUDs.

---

## 5. Rendering, LOD & Basemap Adapter

- **MapLibre GL JS 3D** (`src/render/basemapAdapter.ts`): Zero-key OpenFreeMap vector tiles (`https://tiles.openfreemap.org/planet`) with extruded OSM `fill-extrusion` buildings and minimal architectural themes (`Paper`, `Slate`, `Blueprint`).
- **Deck.gl Interleaved Overlay** (`src/render/sceneController.ts`): `MapboxOverlay({ interleaved: true })` running:
  - **Zoom ≥ 15.5 (`3d` mode):** `SimpleMeshLayer` stylized low-poly meshes (`car`, `bus`, `truck`, `bike`).
  - **Zoom < 15.0 (`dots` mode):** `ScatterplotLayer` extruded dots/capsules (0.5-zoom hysteresis prevents thrashing at threshold).
  - `preserveDrawingBuffer: true` enabled for clean Canvas snapshots and `MediaRecorder` compositing.

---

## 6. Trust-Boundary & Security Table

| Threat / Boundary | Control Implemented | Location |
| :--- | :--- | :--- |
| **XSS / Script Injection** | Strict CSP (`script-src 'self'; object-src 'none'; base-uri 'none'`), `referrer="no-referrer"`, strictly `textContent` / Canvas `fillText` for manifest titles/tags/errors (zero untrusted `innerHTML`). | [`index.html`](../index.html), [`src/export/exporter.ts`](../src/export/exporter.ts) |
| **XXE / Billion-Laughs XML** | Browser rejects `<!DOCTYPE` and `<!ENTITY` declarations on UTF-8 streams before parsing (`src/core/projection.ts`, `xmlStreamParser.ts`); Python CLI adds UTF-16 null-collapsed + 32 B overlap-window scanning. | [`src/core/projection.ts`](../src/core/projection.ts), [`tools/sumo_to_sumoviz.py`](../tools/sumo_to_sumoviz.py) |
| **Gzip / Decompression Bomb** | `gunzipBounded()`, worker `.net.xml.gz`/`.fcd.xml.gz` streams, and Python CLI `_SafeXmlStream` all enforce `256 MB` max expanded size (`128 MB` for `.net.xml`) **and** `20×` max expansion ratio before cancellation. | `sumoviz.ts`, `parser.worker.ts`, `tools/sumo_to_sumoviz.py` |
| **Memory Exhaustion / OOM** | Hard cap `MAX_RECORDS = 8,000,000`, `MAX_FRAMES = 500,000`, `MAX_MANIFEST_BYTES = 64 MiB`, `MAX_CARRY_BYTES = 1 MiB`, `MAX_LANES = 25,000`, `MAX_LANE_VERTICES = 5,000`, strict `originLon/Lat`, `network.lanes`, and monotonic `frameTimes` checks. | `sumoviz.ts`, `xmlStreamParser.ts`, `projection.ts` |
| **BYO API Key Exposure** | Keys stored in `sessionStorage` by default (`rememberOnDevice` opt-in to `localStorage` only on `https:` / `localhost` / `127.0.0.1`); HTTPS-only custom style URL validation **failing closed to offline `createBlueprintStyle()`**; `sanitizeErrorMessage()` redacts `pk.*`, `sk.*`, `AIza*`, `Bearer`, `token=`, `key=`, and `%3D`-encoded variants. | [`src/render/basemapAdapter.ts`](../src/render/basemapAdapter.ts) |
| **SSRF / Open Redirect (`?demo=`)** | `resolveDemoParam()` accepts only static allowlist `['nyc-corridor', 'blueprint-grid']`; arbitrary URLs rejected. | [`src/core/demos.ts`](../src/core/demos.ts) |
| **Supply Chain / Determinism** | Pinned `eclipse-sumo==1.21.0`, `traci==1.21.0` in Colab; `npm ci` locked dependencies in CI; zero-dependency stdlib Python CLI with atomic temp-file output replace. | `colab/sumo_runner.ipynb`, `package-lock.json` |

---

## 7. Reliability & Graceful Degradation

| Failure Mode | Trigger | Automatic Recovery |
| :--- | :--- | :--- |
| **Tile CDN Outage / Offline / Blocked** | `6` tile errors within `8,000 ms` | Circuit-breaker switches to zero-network `createBlueprintStyle()` (`Blueprint (Offline)`) with non-blocking notice; vehicles & lanes stay live. |
| **WebGL Context Loss** | GPU reset / tab eviction | Calls `ev.preventDefault()`, halts auto-orbit RAF, raises clear paused-state notice, resumes cleanly on `webglcontextrestored`. |
| **Missing Codec / No `MediaRecorder`** | Legacy browser / restricted policy | MIME probe order: `video/mp4;codecs=avc1.42E01E` → `video/mp4` → `video/webm;codecs=vp9` → `video/webm;codecs=vp8` → `video/webm`; falls back cleanly to PNG snapshot export. |
| **Oversized File / Non-Geo Net** | `> 8M` records, `> 350 MB` `.fcd.xml`, or `projParameter="!"` | Structured `OVER_BUDGET_USE_COLAB` error links to CLI/Colab; missing/invalid projection warns explicitly and activates `local_xy` Blueprint 3D floor. |
| **Regression / Legacy Need** | Emergency rollback | `git checkout v0-cesium-legacy` restores full pre-v1 CesiumJS + Flask repo. |

---

## 8. CI Test Gate & Deployment

- **CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):** `timeout-minutes: 15`, Node 22 + Python 3.12: `npm ci` → `python3 -m py_compile tools/sumo_to_sumoviz.py` → Colab `nbformat 4` JSON + cell `compile()` check → `npm run typecheck` (`tsc --noEmit`) → `npm test` (`vitest run`) → `npm run build` (`vite build`).
- **Pages Deploy ([`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml)):** Runs full CLI/Colab/typecheck/test/build checks before deploying `dist/` via `actions/deploy-pages@v4`, followed by a retried HTTP 200 smoke check against `page_url` (`timeout-minutes: 10`).

---

## 9. One-Way vs. Two-Way Doors, Alternatives Considered & Scale Physics

### One-Way vs. Two-Way Doors
- **One-Way Door (Frozen Contract):** `.sumoviz` v1 Little-Endian SoA binary header (`SVIZ`, `schemaVersion = 1`) and `coordMode` (`wgs84` | `local_xy`) — must stay N-1 backwards compatible for external Colab/CLI bundles.
- **Two-Way Doors (Swappable):** `BasemapAdapter` provider (`osm-free` ↔ `mapbox-byo` ↔ `custom-byo`), vehicle mesh geometry (`vehicleMeshes.ts`), and UI theme CSS tokens.

### Alternatives Considered (With Crossover Thresholds)
| Decision | Chosen | Rejected Alternative | Crossover Threshold / Why |
| :--- | :--- | :--- | :--- |
| **Binary Wire Format** | Custom 17 B/rec SoA (`.sumoviz` v1) | Apache Parquet / Arrow JS | Parquet/Arrow WASM readers add ~1.5–3 MB gzipped bundle weight; custom SoA codec is ~6 KB zero-dependency and reads straight into WebGL typed arrays. Revisit if external DuckDB/Polars querying becomes a P1 requirement. |
| **3D Engine** | MapLibre GL JS 5 + Deck.gl 9.4 | CesiumJS 3D Globe | Cesium adds token friction, ~4+ MB assets, and terrain overhead. Switch back (or add P2 adapter) only when true elevation/terrain flythroughs are required. |
| **Compute Tier** | Browser Worker + Offline CLI / Colab | Hosted FastAPI/S3 streaming backend | Browser holds up to `8M` records (`~136 MB` SoA) at `$0` hosting cost and zero NDA upload. |

### Scale Physics & Numeric SLOs
- **Bundle Size:** `~548 kB` gzipped main JS + `~13.5 kB` gzipped CSS (target `< 1.5 MB` gzipped).
- **Peak Browser RAM:** During gzipped `.sumoviz` decode at `256 MB` cap, temporary compressed + expanded + aligned copy buffers peak at ~2–3× raw payload (`~410–770 MB`). Raw `.fcd.xml` streaming avoids holding XML DOM trees in RAM.
- **Frame Budget:** Target `≤ 33.3 ms` P95 (30 FPS) for 5,000 vehicles under LOD switching (`16.6 ms` target for 60 FPS corridor demos); paused `rAF` skips redundant Deck.gl uploads via `needsRender` dirty flag.
- **Availability SLO:** Static site HTTP 200 on deploy smoke check; tile-layer availability decoupled via 6-error/8s circuit breaker to zero-network Blueprint 3D.
