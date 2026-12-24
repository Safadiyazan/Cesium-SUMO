# Brand, Aesthetic & UX Specification: SUMO Lens

**Status:** v1 Shipped / Ready for Review  
**Product Name:** **SUMO Lens** *(final locked name; evolved from `Cesium-SUMO`)*  
**Owner:** Yazan Safadi  
**Date:** December 24, 2026  
**Repository:** `Safadiyazan/Cesium-SUMO`

---

## 1. Design North Star (BLUF)

*Architectural scale model meets Swiss transit map—3D clarity that persuades.*

**SUMO Lens** avoids both dated engineering GUIs and noisy cyberpunk "digital twins." The canvas owns **90%+ of viewport area**; floating translucent panels keep live demos and 16:9 exported recordings clean, executive-ready, and high-contrast in both sunlit briefing rooms and darkened auditoriums.

*Naming decision resolved:* **SUMO Lens** selected (retired drafts: *Flowplate*, *LaneLab*, *Stopbar*, *Sumi*).

---

## 2. Voice & Tone

- **Direct & Confident:** Crisp action labels (`Drop Run`, `Export Clip`, `Run Heavy in Colab →`, `Blueprint (Offline)`).
- **Honest Provenance:** Always show seed count (`1 seed` / `N seeds`) and label built-in scenarios as *Illustrative demo*. Never imply statistical significance from single-seed runs.
- **No Hype:** Never call the app an "AI Mobility OS" or "Real-Time Digital Twin Platform."

---

## 3. WCAG AA+ Verified Multi-Theme Token System

All hex values match [`src/styles/main.css`](../src/styles/main.css) and [`src/render/palettes.ts`](../src/render/palettes.ts) directly. Every contrast ratio below was computed via WCAG 2.1 relative luminance.

### Theme Surfaces, Ink & Semantic UI Tokens

| Token | **Paper 3D** (Default Light) | Contrast vs Surface | **Slate 3D** (Muted Dark) | Contrast vs Surface | **Blueprint 3D** (Offline Drafting Floor) | Contrast vs Surface |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `--canvas-bg` | `#F7F6F2` | `16.10:1` (AAA) | `#14181F` | `16.24:1` (AAA) | `#EDF2F7` | `14.27:1` (AAA) |
| `--surface-solid` | `#FFFFFF` | — | `#1B212B` | — | `#FAFCFF` | — |
| `--text-primary` | `#181A1F` | **`17.41:1` (AAA)** | `#F1F5F9` | **`14.76:1` (AAA)** | `#0F2238` | **`15.64:1` (AAA)** |
| `--text-secondary` | `#4C525D` | **`7.86:1` (AAA)** | `#B6C0CE` | **`8.79:1` (AAA)** | `#37506B` | **`8.10:1` (AAA)** |
| `--text-tertiary` | `#666D78` | **`5.22:1` (AA)** | `#8D99AB` | **`5.60:1` (AA)** | `#536B85` | **`5.36:1` (AA)** |
| `--cta-text / --cta-bg` | `#FFFFFF / #1D4ED8` | **`6.70:1` (AA)** | `#0F172A / #3B82F6` | **`4.85:1` (AA)** | `#FFFFFF / #0F4C81` | **`8.86:1` (AAA)** |
| `--accent-text` | `#1E40AF` (on `#E8EEFC`) | **`7.50:1` (AAA)** | `#93C5FD` (on `#1B212B`) | **`8.96:1` (AAA)** | `#0F4C81` (on `#DCEAF7`) | **`7.24:1` (AAA)** |
| `--good-text` | `#0B5D56` (on `#E6F4F1`) | **`6.84:1` (AA)** | `#5EEAD4` (on `#1B212B`) | **`10.93:1` (AAA)** | `#0B5D56` (on `#E1F2EF`) | **`6.69:1` (AA)** |
| `--warn-text` | `#92400E` (on `#FEF3C7`) | **`6.37:1` (AA)** | `#FCD34D` (on `#1B212B`) | **`11.21:1` (AAA)** | `#92400E` (on `#FEF3C7`) | **`6.37:1` (AA)** |
| `--bad-text` | `#991B1B` (on `#FEE2E2`) | **`6.80:1` (AA)** | `#FCA5A5` (on `#1B212B`) | **`8.52:1` (AAA)** | `#991B1B` (on `#FEE2E2`) | **`6.80:1` (AA)** |

*(Zero purple gradients anywhere across all themes; zero raw white `#FFFFFF` glare backgrounds in light mode.)*

### Colorblind-Safe (CVD) Data & Vehicle Scales

- **Sequential Speed Ramp (`v / v_ff` at stops `[0, 0.4, 0.75, 1.0]`):**
  - `Paper` / `Blueprint`: `#B91C1C` (stopped) → `#B45309` (slow) → `#0F766E` (flowing) → `#1D4ED8` (free flow).
  - `Slate`: `#F87171` → `#FBBF24` → `#2DD4BF` → `#60A5FA`.
- **Scenario Delta Ramp (Okabe-Ito-derived `DELTA_RAMP`):**
  - Faster / Improved: `#0072B2` (`5.19:1` AA on white) · Neutral: `#8C96A5` · Slower / Degraded: `#D55E00` (`3.87:1` AA-UI on white; always paired with explicit `±%` text & arrows).
- **Vehicle Class Palette (AA-UI graphical contrast ≥ `3.39:1` on rendered `roadRgba` `#D8D4CA`):**
  - `Paper` / `Blueprint` on rendered `#D8D4CA` (`roadRgba`): Car `#1E5C8A` (`4.80:1`) · Bus `#B45309` (`3.39:1`) · Truck `#374151` (`6.97:1`) · Bike `#0F766E` (`3.70:1`).
  - `Slate` on `#232A36`: Car `#60A5FA` (`5.67:1`) · Bus `#FBBF24` (`8.64:1`) · Truck `#CBD5E1` (`9.71:1`) · Bike `#2DD4BF` (`7.75:1`).

---

## 4. Typography & Spatial Hierarchy

- **UI & Titles:** `Inter` (`400`, `500`, `600`, `700`) with system geometric sans fallback.
- **Clocks, KPIs & Numeric Badges:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` so ticking timestamps never jitter horizontally.
- **Chrome Budget:** Top-left identity/scenario pill, top-right compact theme + export + Colab cluster, bottom floating scrubber + camera presets, right KPI/details drawer collapsed by default during playback and recording.

---

## 5. 5-State UX Resilience Matrix

| State | Visual Presentation | User Action / Recovery |
| :--- | :--- | :--- |
| **1. Empty / First Run** | Loads built-in **Midtown NYC — 6th Ave** demo immediately (`?demo=nyc-corridor`), zero login gate; subtle drop-zone hint (*"Drop `.sumoviz` or `.net.xml` + `.fcd.xml` — never uploaded."*). | Watch immediately, switch demo, or drag local files. |
| **2. Loading / Parsing** | Non-blocking progress pill with phase label (`Reading network…`, `Streaming FCD…`, `Decompressing…`) and tabular record counter. | Keep interacting or cancel oversized import. |
| **3. Active Playback** | Smooth 3D LOD playback (`SimpleMeshLayer` ≥ zoom `15.5` ↔ `ScatterplotLayer` < `15.0`), live tabular clock, Edie SMS + halted count + `seedCount` provenance pill. | Scrub, adjust speed, switch theme/camera, export clip. |
| **4. Degraded / Fallback** | Offline/blocked tiles (6 errors / 8 s) → auto-switch to **Blueprint 3D** floor with amber status pill; WebGL context loss pauses orbit and shows restore prompt; missing `MediaRecorder` switches export CTA to PNG snapshot. | Continue presenting uninterrupted; optionally retry online basemap or download PNG. |
| **5. Error / Guardrail** | Structured human-readable banner (`XXE_FORBIDDEN`, `OVER_BUDGET_USE_COLAB`, `DECOMPRESSION_BOMB`, `BAD_MAGIC`, `UNSUPPORTED_SCHEMA`, `MALFORMED_XML`) with redacted tokens (`[REDACTED]`). | Direct recovery button to offline CLI command or Colab runner link; previous valid scenario stays intact. |

---

## 6. Broadcast 16:9 5% Safe-Zone HUD Spec (Exported Clips)

Implemented verbatim via Canvas 2D `fillText` in [`src/export/exporter.ts`](../src/export/exporter.ts) (immune to HTML/SVG injection):

- **Safe Margins:** `safeX = round(width * 0.05)`, `safeY = round(height * 0.05)` (`64×36 px` at 720p, `96×54 px` at 1080p), ensuring zero clipping on projectors, TVs, and slide embeds.
- **Top-Left Panel:** Scenario title + uppercase scenario tag pill + seed provenance pill (`1 seed` / `N seeds`).
- **Bottom-Left Panel:** 4-stop CVD-safe speed gradient bar (`0%`, `50%`, `v_ff km/h`) with label `SPEED (% OF FREE-FLOW)`.
- **Bottom-Right Panel:** Tabular monospace strip — `SIM TIME` (`MM:SS.S Nx`), `SPACE-MEAN` (`km/h`), and `HALTED` (count).
- **Scale Factor:** `clamp(width / 1280, 0.7, 1.5)` so text remains legible from compact embeds to 4K decks.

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
| `1` / `2` | Switch `Baseline` / `Intervention` scenario |
| `C` | Toggle color mode (`Speed` ↔ `Class`) |
| `T` | Cycle theme (`Paper 3D` → `Slate 3D` → `Blueprint 3D`) |
| `E` | Open Export Clip Studio |
| `L` | Open Load Data modal |
| `I` | Toggle KPI Inspector drawer |
| `R` | Reset camera framing |
| `Esc` | Dismiss modal (or Inspector drawer) |

---

## 8. Anti-Patterns Explicitly Avoided

- No spinning globe intros, bloom/lens-flare glare, or neon cyberpunk palettes.
- No mandatory login, telemetry beacon, or hidden server upload.
- No single-seed KPI numbers presented without explicit seed provenance.
- No untrusted HTML string rendering (`innerHTML`) from user-supplied XML or manifest metadata.
