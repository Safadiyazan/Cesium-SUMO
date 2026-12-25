# Brand, Aesthetic & UX Specification: SUMO Lens

**Status:** v1.1 Updated Visual & UX Spec / Ready for Review  
**Product Name:** **SUMO Lens** *(final locked name; open-science successor to `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 25, 2026  
**Repository:** `Safadiyazan/sumo-lens`

---

## 1. Design North Star (BLUF)

*Architectural scale model meets Swiss transit cartography—3D clarity that persuades.*

**SUMO Lens** pairs a Swiss-precision **Zurich HB / Bahnhofstrasse / Limmatquai** flagship experience with a **Figma-style urban network** (sidewalk/curb casings, lane beds/dividers, pedestrian crosswalks, traffic signal dots, and green parks) rendered consistently across **Paper 3D**, **Slate 3D**, and **Blueprint 3D**.

The semantic color architecture is anchored on Yazan Safadi's thesis motif—*"PhD | Transit and control the traffic as the heart transports the blood and oxygen"*:
- **Dark Red (`#A50E0E`)**: Congestion / stopped flow / rail & tram corridors
- **Dark Green (`#137333`)**: Healthy flow / active mobility (bikes & pedestrians) / urban parks
- **Dark Blue (`#174EA6`)**: Free-flow arterials / transit & passenger vehicles

The canvas owns **90%+ of viewport area**; floating translucent panels keep live conference demos and 16:9 exported grant recordings crisp and high-contrast in both sunlit briefing rooms and darkened auditoriums.

*Naming decision resolved:* **SUMO Lens** selected (retired drafts: *Flowplate*, *LaneLab*, *Stopbar*, *Sumi*).

---

## 2. Voice & Tone

- **Direct & Confident:** Crisp action labels (`Control (A)`, `Exp (B)`, `Swap A ↔ B`, `Clear Arm B`, `Export Clip`, `Open Colab`, `Blueprint 3D`).
- **Honest Provenance:** Always show seed count (`1 seed · no CI` vs `N seeds`), exposure symmetry (`Symmetric` / `Asymmetric`), and teleport counts (`A` vs `B`). Never imply statistical significance from single-seed runs.
- **No Hype:** Never call the app an "AI Mobility OS" or "Real-Time Digital Twin Platform."

---

## 3. WCAG AA+ Verified Multi-Theme Token System

All surface and ink ratios below are verified via WCAG 2.1 relative luminance against [`src/styles/main.css`](../src/styles/main.css) and [`src/render/palettes.ts`](../src/render/palettes.ts).

### Theme Surfaces, Ink & Semantic UI Tokens

| Token | **Paper 3D** (Default Light) | Contrast vs Surface | **Slate 3D** (Muted Dark) | Contrast vs Surface | **Blueprint 3D** (Offline Drafting Floor) | Contrast vs Surface |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `--canvas-bg` | `#F7F6F2` | `16.10:1` (AAA) | `#14181F` | `16.24:1` (AAA) | `#EDF2F7` | `14.27:1` (AAA) |
| `--surface-solid` | `#FFFFFF` | — | `#1B212B` | — | `#FAFCFF` | — |
| `--text-primary` | `#181A1F` | **`17.41:1` (AAA)** | `#F1F5F9` | **`14.76:1` (AAA)** | `#0F2238` | **`15.64:1` (AAA)** |
| `--text-secondary` | `#4C525D` | **`7.86:1` (AAA)** | `#B6C0CE` | **`8.79:1` (AAA)** | `#37506B` | **`8.10:1` (AAA)** |
| `--text-tertiary` | `#666D78` | **`5.22:1` (AA)** | `#8D99AB` | **`5.60:1` (AA)** | `#536B85` | **`5.36:1` (AA)** |
| `--cta-text / --cta-bg` | `#FFFFFF / #174EA6` | **`7.85:1` (AAA)** | `#0F172A / #3B82F6` | **`4.85:1` (AA)** | `#FFFFFF / #0F4C81` | **`8.86:1` (AAA)** |
| `--accent-text` | `#174EA6` (on `#E8EEFC`) | **`7.25:1` (AAA)** | `#93C5FD` (on `#1B212B`) | **`8.96:1` (AAA)** | `#0F4C81` (on `#DCEAF7`) | **`7.24:1` (AAA)** |
| `--good-text` | `#137333` (on `#E6F4EA`) | **`5.50:1` (AA)** | `#34D399` (on `#1B212B`) | **`10.02:1` (AAA)** | `#137333` (on `#E6F4EA`) | **`5.50:1` (AA)** |
| `--warn-text` | `#92400E` (on `#FEF3C7`) | **`6.37:1` (AA)** | `#FCD34D` (on `#1B212B`) | **`11.21:1` (AAA)** | `#92400E` (on `#FEF3C7`) | **`6.37:1` (AA)** |
| `--bad-text` | `#A50E0E` (on `#FCE8E6`) | **`7.28:1` (AAA)** | `#F87171` (on `#1B212B`) | **`8.08:1` (AAA)** | `#A50E0E` (on `#FCE8E6`) | **`7.28:1` (AAA)** |

*(Zero purple gradients anywhere across all themes; zero raw `#FFFFFF` glare backgrounds in light mode.)*

### Google Dark Red / Green / Blue Data & 6-Class Agent Scales

- **Sequential Speed Ramp (`v / v_ff` at stops `[0, 0.4, 0.75, 1.0]`):**
  - `Paper` / `Blueprint`: `#A50E0E` (congested / stopped) → `#B06000` (slow) → `#137333` (flowing) → `#174EA6` (free flow).
  - `Slate`: `#F28B82` → `#FDD663` → `#81C995` → `#8AB4F8`.
- **Scenario Delta Ramp (Okabe-Ito-derived `DELTA_RAMP`):**
  - Faster / Improved: `#0072B2` (`5.19:1` AA on white) · Neutral: `#8C96A5` · Slower / Degraded: `#D55E00` (`3.87:1` AA-UI on white; always paired with explicit `±%` text & arrows).
- **6-Class Modular Agent Palette (AA-UI graphical contrast ≥ `3.59:1` on `Paper` road `#E4E2DC` & `Slate` road `#232A36`):**
  - `Paper` / `Blueprint` on `#E4E2DC` (`roadRgba`):
    - `0: Car` `#174EA6` (`6.06:1`) · `1: Bus` `#B06000` (`3.59:1`) · `2: Truck` `#3C4043` (`8.08:1`) · `3: Bike` `#137333` (`4.60:1`) · `4: Pedestrian` `#0D652D` (`5.56:1`, upright silhouette + smaller dot radius) · `5: Rail / Tram` `#A50E0E` (`6.07:1`).
  - `Slate` on `#232A36`:
    - `0: Car` `#8AB4F8` (`6.84:1`) · `1: Bus` `#FDD663` (`10.29:1`) · `2: Truck` `#BDC1C6` (`7.97:1`) · `3: Bike` `#81C995` (`7.36:1`) · `4: Pedestrian` `#5BB974` (`5.93:1`) · `5: Rail / Tram` `#F28B82` (`6.04:1`).
- **Figma-Style Urban Network Layers (Consistent Across `Paper`, `Slate`, & `Blueprint 3D`):**
  - **Sidewalk & Curb Casings:** Recessed stone (`#BDC1C6`, `Paper`), Google Dark Blue drafting outline (`#174EA6` alpha, `Blueprint`), and muted slate (`Slate`) edging around asphalt lane beds.
  - **Lane Beds & Dividers:** Crisp centerline/lane markings (`laneDividerRgba`) over uniform road polygons.
  - **Pedestrian Crosswalks:** Zebra-stripe vector bars (`crosswalkRgba`) at intersection approaches aligned to SUMO crossing/walkingarea geometry.
  - **Traffic Signal Dots:** Compact junction phase markers (`signalRgba`) without visual bloom.
  - **Green Parks:** Soft `#137333`-family park polygons (`parkFillRgba`) in `Paper` / `Blueprint` and `#81C995` tint in `Slate`, rendered on both OSM basemaps and Blueprint 3D.

---

## 4. Typography & Spatial Hierarchy

- **UI & Titles:** `Inter` (`400`, `500`, `600`, `700`) with system geometric sans fallback.
- **Clocks, KPIs & Numeric Badges:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` (`MM:SS.S` / `HH:MM:SS`) so ticking timestamps never jitter horizontally.
- **Chrome Budget:** Top-left identity/scenario pill (`Control (A)` / `Exp (B)`), top-right compact theme + basemap toggle (OpenFreeMap 3D / Google Maps 2D & Satellite) + Wizard (`W`) + Export (`E`) cluster, bottom floating scrubber + Google Earth-style camera presets, right A/B Experiment Scorecard drawer collapsed by default during playback and recording.

---

## 5. 5-State UX Resilience Matrix

| State | Visual Presentation | User Action / Recovery |
| :--- | :--- | :--- |
| **1. Empty / First Run** | Loads built-in **Zurich, Switzerland — Zurich HB / Bahnhofstrasse / Limmatquai** OSM A/B demo (`?demo=zurich-corridor`) with trams/rail and pedestrians, zero login gate; subtle drop-zone hint (*"Drop `.sumoviz` or `.net.xml` + `.fcd.xml` — never uploaded."*). | Watch immediately, switch to **3×3 Grid** (`?demo=blueprint-grid`), or drag local files into `Control (A)` / `Exp (B)`. |
| **2. Loading / Parsing** | Non-blocking progress pill with phase label (`Reading network…`, `Streaming FCD…`, `Decompressing…`) and tabular record counter. | Keep interacting or cancel oversized import. |
| **3. Active Playback** | Smooth 3D LOD playback (`SimpleMeshLayer` ≥ zoom `15.5` ↔ `ScatterplotLayer` < `15.0`) across all 6 agent classes, Figma-style sidewalks/crosswalks/signals/parks, live tabular clock, Google LE-style A/B pill + `seedCount` provenance. | Scrub, adjust speed, toggle Google 2D/Satellite or theme/camera, open scorecard (`I`), export trimmed clip (`E`). |
| **4. Degraded / Fallback** | Offline/blocked tiles or Demo Key cap (`6` errors / `8 s`) → auto-switch to **Blueprint 3D** floor with full urban network geometry intact; WebGL context loss pauses orbit and shows restore prompt; missing `MediaRecorder` switches export CTA to PNG snapshot. | Continue presenting uninterrupted; optionally retry online basemap or download PNG. |
| **5. Error / Guardrail** | Structured human-readable banner (`XXE_FORBIDDEN`, `OVER_BUDGET_USE_COLAB`, `DECOMPRESSION_BOMB`, `BAD_MAGIC`, `UNSUPPORTED_SCHEMA`, `MALFORMED_XML`) with redacted tokens (`[REDACTED]`). | Direct recovery link to offline CLI windowing/subsampling or Form-based Colab runner; previous valid scenario stays intact. |

---

## 6. Broadcast 16:9 5% Safe-Zone HUD Spec (Exported Clips)

Implemented verbatim via Canvas 2D `fillText` in [`src/export/exporter.ts`](../src/export/exporter.ts) (immune to HTML/SVG injection):

- **Safe Margins:** `safeX = round(width * 0.05)`, `safeY = round(height * 0.05)` (`64×36 px` at 720p, `96×54 px` at 1080p), ensuring zero clipping on conference projectors, TVs, and slide embeds.
- **Top-Left Panel:** Scenario title + uppercase arm tag pill (`Control (A)` / `Exp (B)`) + seed provenance pill (`1 seed` / `N seeds`).
- **Bottom-Left Panel:** 4-stop Google Dark Red → Amber → Dark Green → Dark Blue speed gradient bar (`0%`, `50%`, `v_ff km/h`) with label `SPEED (% OF FREE-FLOW)`.
- **Bottom-Right Panel:** Tabular monospace strip — `SIM TIME` (`MM:SS.S` / `HH:MM:SS` + `Nx`), `SPACE-MEAN` (`km/h`), and `HALTED` (count).
- **Trim & Scale Factor:** `Start (s)` / `End (s)` range trim; `clamp(width / 1280, 0.7, 1.5)` keeps text crisp from compact embeds to 4K decks.

---

## 7. Accessibility, ARIA & Keyboard Shortcuts

- **Focus Visibility:** All interactive controls enforce `2px solid var(--cta-bg)` with `outline-offset: 2px` on `:focus-visible`.
- **Screen Readers:** `.sr-only` utility class and `aria-label` landmarks (`aria-label="SUMO Lens 3D traffic visualizer"` on `#app`). Status notices announce non-intrusively; color encodings are always paired with numeric labels, units, or text badges.
- **Keyboard Shortcuts:**

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Step backward / forward one frame (`Shift` jumps ±10 s) |
| `[` / `]` | Decrease / increase playback speed (`0.5×`–`8×`) |
| `1` / `2` | Switch `Control (A)` / `Exp (B)` scenario |
| `C` | Toggle color mode (`Speed` ↔ `Class`) |
| `T` | Cycle theme (`Paper 3D` → `Slate 3D` → `Blueprint 3D`) |
| `E` | Open Export Clip Studio |
| `L` | Open Load Data modal |
| `W` | Toggle OSM Area Wizard drawer |
| `I` | Toggle A/B KPI Scorecard drawer |
| `R` | Reset camera framing |
| `Esc` | Dismiss modal (or open drawer) |

---

## 8. Anti-Patterns Explicitly Avoided

- No spinning globe intros, bloom/lens-flare glare, or neon cyberpunk palettes.
- No mandatory login, telemetry beacon, or hidden server upload.
- No single-seed KPI numbers presented without explicit seed provenance and exposure symmetry checks.
- No untrusted HTML string rendering (`innerHTML`) from user-supplied XML or manifest metadata.
