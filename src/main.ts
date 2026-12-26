import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/main.css';

import { getDemoPair, resolveDemoParam, type DemoId } from './core/demos';
import { createInterpolatorScratch, interpolateAtTime } from './core/interpolator';
import { computeKpis, computeScenarioDelta } from './core/kpis';
import type {
  CalibrationSummary,
  CameraPreset,
  ColorMode,
  RoadColorMode,
  ScenarioKpis,
  ScenarioPair,
  StructuredParseError,
  SumoVizBundle,
  ThemeId,
} from './core/types';
import {
  DEFAULT_MIN_CONFIDENCE,
  computeCalibrationSummary,
  matchTomTomProbesToLanesDetailed,
  selectStratifiedLaneProbes,
  type LaneObservation,
} from './core/trafficTheory';
import {
  VideoRecorderSession,
  compositeFrameToCanvas,
  exportPngSnapshot,
  probeVideoMimeType,
} from './export/exporter';
import {
  clearByoKey,
  geocodePlaceWithGoogle,
  getEmbeddedGoogleDemoKey,
  loadBasemapConfig,
  sanitizeErrorMessage,
  saveBasemapConfig,
  type BasemapConfig,
} from './render/basemapAdapter';
import { fetchTomTomCorridorProbes, getEmbeddedTomTomKey } from './render/tomtomAdapter';
import {
  CITY_PRESETS,
  type OsmWizardRecipe,
  buildColabSnippet,
  buildWizardCliCommand,
  computeBboxAroundCenter,
  pairSumoVizBundles,
  sanitizeScenarioSlug,
  serializeWizardRecipe,
} from './core/osmWizard';
import { decodeSumoViz } from './core/sumoviz';
import { SceneController } from './render/sceneController';
import { AppShell, type MapLayerId, type WizardDraft } from './ui/appShell';

interface WorkerResponse {
  type: 'progress' | 'done' | 'error';
  pct?: number;
  records?: number;
  stage?: string;
  bundle?: SumoVizBundle;
  error?: StructuredParseError;
}

class SumoLensApp {
  private readonly shell: AppShell;
  private readonly scene: SceneController;
  private readonly scratch = createInterpolatorScratch();

  private pair: ScenarioPair;
  private activeVariant: 'baseline' | 'intervention' = 'baseline';
  private activeBundle: SumoVizBundle;
  private baselineKpis: ScenarioKpis;
  private interventionKpis?: ScenarioKpis;
  private labelA = 'Setup A';
  private labelB = 'Setup B';
  private haltingThresholdMps = 0.1;

  private simTimeSec = 0;
  private recordEndSec: number | null = null;
  private playbackRate = 1;
  private playing = true;
  private theme: ThemeId = 'paper';
  private colorMode: ColorMode = 'speed';
  private roadColorMode: RoadColorMode = 'neutral';
  private activeWorker: Worker | null = null;
  private recorder: VideoRecorderSession | null = null;

  private lastFrameTs = performance.now();
  private lastHudTickTs = 0;
  private liveActive = 0;
  private liveHalted = 0;
  private liveSpeedKmh = 0;
  private rafId = 0;
  private dragDepth = 0;
  private needsRender = true;
  private lockedWizardCenter: [number, number] | null = null;
  private liveLaneObs: Map<string, LaneObservation> | null = null;
  private liveCalSummary: CalibrationSummary | null = null;
  private tomtomAbort: AbortController | null = null;
  private tomtomReqSeq = 0;
  private loadSeq = 0;

  constructor() {
    const root = document.getElementById('app');
    if (!root) throw new Error('Missing #app root element');

    const params = new URLSearchParams(window.location.search);
    const demoId: DemoId = resolveDemoParam(params.get('demo')) ?? 'nyc-corridor';
    this.pair = getDemoPair(demoId);
    this.activeBundle = this.pair.baseline;
    this.baselineKpis = this.pair.baseline.kpis;
    this.interventionKpis = this.pair.intervention?.kpis;
    this.theme = this.pair.defaultTheme;

    const codec = probeVideoMimeType();
    const initialBasemap = loadBasemapConfig();

    this.shell = new AppShell(
      root,
      {
        onSelectVariant: (v) => this.selectVariant(v),
        onThemeChange: (t) => this.setTheme(t),
        onSelectMapLayer: (layer) => this.selectMapLayer(layer),
        onRoadColorModeChange: (mode) => this.setRoadColorMode(mode),
        onFetchLiveTomTom: () => {
          const key = getEmbeddedTomTomKey();
          if (key) void this.refreshTomTomCorridor(key);
        },
        onOpenHeavyRuns: () => this.shell.openLoadModal('heavy'),
        onSelectDimension: (dim) => this.setCameraPreset(dim === '3d' ? 'hero' : 'plan'),
        onToggleFollow: () => this.toggleFollowVehicle(),
        onTogglePlay: () => this.togglePlay(),
        onStep: (delta) => this.stepFrames(delta),
        onScrub: (sec) => this.scrubTo(sec),
        onSpeedChange: (rate) => {
          this.playbackRate = rate;
        },
        onColorModeChange: (mode) => this.setColorMode(mode),
        onCameraPreset: (preset) => this.setCameraPreset(preset),
        onResetCamera: () => this.resetCamera(),
        onHaltingThresholdChange: (mps) => this.setHaltingThreshold(mps),
        onLoadDemo: (id) => this.loadDemo(id),
        onLoadRealSample: () => void this.loadRealSample(),
        onLoadRealNycSample: () => void this.loadRealNycSample(true),
        onWizardToggle: (open) => this.handleWizardToggle(open),
        onWizardCityPreset: (cityId) => this.handleWizardCityPreset(cityId),
        onWizardSearchPlace: (query) => void this.handleWizardSearchPlace(query),
        onWizardChange: () => this.refreshWizardOverlay(),
        onWizardCopyCli: () => void this.copyWizardCli(),
        onWizardDownloadRecipe: () => this.downloadWizardRecipe(),
        onWizardOpenColab: () => void this.openWizardInColab(),
        onFilesSelected: (files) => this.handleFiles(files),
        onFileSlotSelected: (slot, files) => this.handleFiles(files, slot),
        onSwapArms: () => this.swapArms(),
        onClearArmB: () => this.clearArmB(),
        onCancelLoad: () => this.cancelActiveWorker(),
        onSaveBasemapConfig: (cfg) => this.applyBasemapConfig(cfg),
        onClearByoKey: () => {
          clearByoKey();
          this.scene.setBasemapConfig({ provider: 'osm-free' });
          this.shell.showNotice('Cleared API key — using OpenFreeMap 3D.');
        },
        onExportPng: (opts) => void this.handleExportPng(opts),
        onStartRecording: (opts) => this.handleStartRecording(opts),
        onStopRecording: () => void this.handleStopRecording(),
        onCancelRecording: () => this.handleCancelRecording(),
        onReloadContext: () => window.location.reload(),
      },
      codec
    );

    this.shell.setBasemapForm(initialBasemap);
    this.shell.setTheme(this.theme);
    this.shell.setColorMode(this.colorMode);

    this.scene = new SceneController({
      container: this.shell.mapContainer,
      theme: this.theme,
      colorMode: this.colorMode,
      basemapConfig: initialBasemap,
      onNotice: (msg, level) => {
        if (level === 'warning' && msg.toLowerCase().includes('blueprint')) {
          this.theme = 'blueprint';
          this.shell.setTheme('blueprint');
        }
        this.shell.showNotice(sanitizeErrorMessage(msg), 6000);
      },
      onContextLost: (lost) => {
        this.shell.setWebglLost(lost);
      },
      onLaneInspect: (info) => {
        this.shell.setLaneTooltip(info);
      },
      onCameraChange: () => {
        if (this.shell.isWizardDrawerOpen()) {
          this.refreshWizardOverlay();
        }
      },
    });

    this.bindGlobalEvents();
    this.applyScenarioPair(this.pair, true);
    if (initialBasemap.provider === 'google-byo') {
      this.connectGoogleBasemap(initialBasemap, false);
    }
    if (demoId === 'nyc-corridor') {
      void this.loadRealNycSample(false);
    } else if (demoId === 'blueprint-grid') {
      void this.loadRealSample();
    }
    this.startLoop();
  }

  private deriveLabel(_tag: string | undefined, fallback: string): string {
    return fallback;
  }

  private swapArms(): void {
    if (!this.pair.intervention) return;
    const swapped: ScenarioPair = {
      ...this.pair,
      baseline: this.pair.intervention,
      intervention: this.pair.baseline,
    };
    this.applyScenarioPair(swapped, false);
    this.shell.showNotice('Swapped Control (A) ↔ Experiment (B).');
  }

  private clearArmB(): void {
    if (!this.pair.intervention) return;
    const single: ScenarioPair = {
      ...this.pair,
      id: 'local-upload',
      subtitle: `${this.pair.baseline.frameCount} frames · single run`,
      intervention: undefined,
    };
    this.applyScenarioPair(single, false);
    this.shell.showNotice('Cleared Experiment (B) — showing Control (A) only.');
  }

  private bindGlobalEvents(): void {
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      this.dragDepth++;
      this.shell.setWindowDropVisible(true);
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) this.shell.setWindowDropVisible(false);
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dragDepth = 0;
      this.shell.setWindowDropVisible(false);
      if (e.dataTransfer?.files.length) {
        this.shell.openLoadModal('files');
        this.handleFiles(Array.from(e.dataTransfer.files));
      }
    });

    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      const inField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        this.scene.clearPinnedLaneInspect();
        this.shell.setLaneTooltip(null);
        if (!this.recorder?.isRecording) {
          if (this.shell.isAnyModalOpen()) this.shell.closeModals();
          else if (this.shell.isWizardDrawerOpen()) this.shell.toggleWizard(false);
          else if (this.shell.isInspectorDrawerOpen()) this.shell.toggleInspector(false);
        }
        return;
      }
      if (inField) return;

      switch (e.key) {
        case ' ':
          e.preventDefault();
          this.togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          this.stepFrames(e.shiftKey ? -Math.round(10 / (this.activeBundle.manifest.dt || 0.5)) : -1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          this.stepFrames(e.shiftKey ? Math.round(10 / (this.activeBundle.manifest.dt || 0.5)) : 1);
          break;
        case '[':
          this.playbackRate = Math.max(0.5, this.playbackRate / 2);
          this.shell.setSpeedSelect(this.playbackRate);
          break;
        case ']':
          this.playbackRate = Math.min(8, this.playbackRate * 2);
          this.shell.setSpeedSelect(this.playbackRate);
          break;
        case '1':
          this.selectVariant('baseline');
          break;
        case '2':
          if (this.pair.intervention) this.selectVariant('intervention');
          break;
        case 'c':
        case 'C':
          this.setColorMode(this.colorMode === 'speed' ? 'type' : 'speed');
          break;
        case 't':
        case 'T':
          this.cycleTheme();
          break;
        case 'e':
        case 'E':
          this.shell.openExportModal();
          break;
        case 'l':
        case 'L':
          this.shell.openLoadModal('files');
          break;
        case 'f':
        case 'F':
          this.toggleFollowVehicle();
          break;
        case 'r':
        case 'R':
          this.resetCamera();
          break;
        case 'i':
        case 'I':
          this.shell.toggleInspector();
          break;
        case 'w':
        case 'W':
          this.shell.toggleWizard();
          break;
      }
    });

    window.addEventListener('beforeunload', () => {
      cancelAnimationFrame(this.rafId);
      this.clearTomTomRequest();
      this.cancelActiveWorker();
      this.recorder?.cancel();
      this.scene.destroy();
    });
  }

  private applyScenarioPair(pair: ScenarioPair, resetCamera: boolean): void {
    this.clearTomTomRequest();
    this.liveLaneObs = null;
    this.liveCalSummary = null;
    this.scene.setLiveLaneObservations(null);
    this.shell.setLaneTooltip(null);
    this.shell.setCalibrationLoading(false);

    this.pair = pair;
    this.activeVariant = 'baseline';
    this.activeBundle = pair.baseline;
    this.baselineKpis = computeKpis(pair.baseline, { haltingThresholdMps: this.haltingThresholdMps });
    this.interventionKpis = pair.intervention
      ? computeKpis(pair.intervention, { haltingThresholdMps: this.haltingThresholdMps })
      : undefined;

    this.simTimeSec = pair.baseline.frameCount > 0 ? pair.baseline.frameTimes[0] : 0;
    const endSec =
      pair.baseline.frameCount > 0
        ? pair.baseline.frameTimes[pair.baseline.frameCount - 1]
        : pair.baseline.manifest.duration;

    this.shell.setTimelineBounds(this.simTimeSec, endSec);
    this.shell.setClock(this.simTimeSec);

    const targetTheme: ThemeId =
      pair.baseline.manifest.coordMode === 'local_xy' ? 'blueprint' : pair.defaultTheme;
    this.theme = targetTheme;
    this.shell.setTheme(targetTheme);
    this.scene.setTheme(targetTheme);

    this.labelA = this.deriveLabel(pair.baseline.manifest.scenarioTag, 'Control (A)');
    this.labelB = this.deriveLabel(pair.intervention?.manifest.scenarioTag, 'Exp (B)');
    this.shell.setSlotLabels(
      pair.baseline.manifest.scenarioTag || pair.baseline.manifest.name,
      pair.intervention ? (pair.intervention.manifest.scenarioTag || pair.intervention.manifest.name) : undefined
    );
    const delta =
      this.interventionKpis ? computeScenarioDelta(this.baselineKpis, this.interventionKpis) : undefined;
    this.shell.setScenarioMeta(
      pair.label,
      pair.subtitle,
      Boolean(pair.intervention),
      this.activeVariant,
      delta,
      this.baselineKpis.seedCount,
      this.labelA,
      this.labelB
    );

    this.loadSeq++;
    const missingPrecalc =
      (this.roadColorMode === 'tomtom-speed' || this.roadColorMode === 'calibration-error') &&
      !this.bundleHasPrecalcObs(this.activeBundle);
    const missingSim =
      this.roadColorMode === 'sim-speed' && !this.bundleHasSimSpeeds(this.activeBundle);
    if (missingPrecalc || missingSim) {
      this.roadColorMode = 'neutral';
      this.shell.setRoadColorMode('neutral', true);
      this.scene.setRoadColorMode('neutral');
      this.shell.showNotice(
        missingSim
          ? 'Road coloring reset to Asphalt for new scenario (no per-lane simulated speeds).'
          : 'Road coloring reset to Asphalt for new scenario (no embedded traffic data).'
      );
    } else if (this.roadColorMode !== 'neutral') {
      this.shell.setRoadColorMode(this.roadColorMode, true);
    }

    this.scene.loadBundle(this.activeBundle, resetCamera);
    if (resetCamera) {
      if (pair.cameraHint) {
        this.scene.setCameraPreset('hero');
      }
      const in2d = this.scene.isGoogleMapsEnabled();
      this.shell.setDimensionActive(in2d ? '2d' : '3d');
      this.shell.setCameraPresetActive(in2d ? 'plan' : 'hero');
      this.shell.setFollowActive(false);
    }
    this.syncCalibrationUi();
    this.needsRender = true;
    this.renderSimulationFrame();
    this.pushInspectorUpdate();
  }

  private selectVariant(variant: 'baseline' | 'intervention'): void {
    const nextBundle = variant === 'intervention' ? this.pair.intervention : this.pair.baseline;
    if (!nextBundle || variant === this.activeVariant) return;
    this.clearTomTomRequest();
    this.shell.setCalibrationLoading(false);
    this.scene.clearPinnedLaneInspect();
    this.shell.setLaneTooltip(null);
    this.activeVariant = variant;
    this.activeBundle = nextBundle;
    if (this.bundleHasPrecalcObs(nextBundle)) {
      this.liveLaneObs = null;
      this.liveCalSummary = null;
      this.scene.setLiveLaneObservations(null);
    }
    // Keep exact camera & timeline clock for unmistakable side-by-side policy comparison
    this.scene.loadBundle(this.activeBundle, false);
    const delta =
      this.interventionKpis ? computeScenarioDelta(this.baselineKpis, this.interventionKpis) : undefined;
    this.shell.setScenarioMeta(
      this.pair.label,
      nextBundle.manifest.scenarioTag ?? this.pair.subtitle,
      Boolean(this.pair.intervention),
      variant,
      delta,
      nextBundle.kpis.seedCount,
      this.labelA,
      this.labelB
    );
    if (this.roadColorMode === 'sim-speed') {
      this.shell.setRoadColorMode('sim-speed', this.bundleHasSimSpeeds(this.activeBundle));
    } else if (this.roadColorMode === 'tomtom-speed' || this.roadColorMode === 'calibration-error') {
      const hasObs =
        this.bundleHasPrecalcObs(this.activeBundle) || (this.liveCalSummary?.matchedLanes ?? 0) > 0;
      this.shell.setRoadColorMode(this.roadColorMode, hasObs);
    }
    this.syncCalibrationUi();
    this.needsRender = true;
    this.renderSimulationFrame();
    this.pushInspectorUpdate();
  }

  private loadDemo(id: DemoId): void {
    const pair = getDemoPair(id);
    this.applyScenarioPair(pair, true);
    this.shell.showNotice(`Loaded demo: ${pair.label}`);
  }

  private async loadRealSample(): Promise<void> {
    try {
      this.shell.setLoadError(null, false);
      this.shell.setLoadProgress(true, 15, 'Fetching verified SUMO 1.18 sample (84 KB)…');
      const res = await fetch('./samples/real-sumo-grid.sumoviz', { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} loading real-sumo-grid.sumoviz`);
      const blob = await res.blob();
      const file = new File([blob], 'real-sumo-grid.sumoviz', { type: 'application/octet-stream' });
      this.handleFiles([file]);
    } catch (err) {
      this.shell.setLoadProgress(false);
      this.shell.setLoadError(
        sanitizeErrorMessage(err instanceof Error ? err.message : 'Failed to load real SUMO sample.')
      );
    }
  }

  private async loadRealNycSample(explicit: boolean): Promise<void> {
    try {
      if (explicit) {
        this.shell.setLoadError(null, false);
        this.shell.setLoadProgress(true, 20, 'Fetching Real Eclipse SUMO 1.18 Zurich A/B…');
      }
      const [baseRes, intvRes] = await Promise.all([
        fetch('./samples/zurich-baseline.sumoviz', { signal: AbortSignal.timeout(10_000) }),
        fetch('./samples/zurich-intervention.sumoviz', { signal: AbortSignal.timeout(10_000) }),
      ]);
      if (!baseRes.ok || !intvRes.ok) {
        throw new Error(`HTTP ${baseRes.status}/${intvRes.status} loading Zurich OSM samples`);
      }
      const [baseBuf, intvBuf] = await Promise.all([baseRes.arrayBuffer(), intvRes.arrayBuffer()]);
      const [baseBundle, intvBundle] = await Promise.all([
        decodeSumoViz(baseBuf),
        decodeSumoViz(intvBuf),
      ]);
      const paired = pairSumoVizBundles([baseBundle, intvBundle]);
      const pair: ScenarioPair = {
        id: 'zurich-real-osm',
        label: 'Zurich, Switzerland — 1h Peak (Real OSM)',
        subtitle: '3,600s · 7.7K agents · 4.7M records · 12 real TLS',
        defaultTheme: 'paper',
        baseline: paired.baseline,
        intervention: paired.intervention,
        cameraHint: { zoom: 16.0, pitch: 56, bearing: -18 },
      };
      this.shell.setLoadProgress(false);
      if (explicit) this.shell.closeModals();
      // Only silently upgrade Frame 1 if user hasn't already loaded a different dataset
      if (explicit || this.pair.id === 'nyc-corridor') {
        this.applyScenarioPair(pair, true);
        if (explicit) this.shell.showNotice('Loaded real Eclipse SUMO 1.18 Zurich A/B.');
      }
    } catch (err) {
      if (explicit) {
        this.shell.setLoadProgress(false);
        this.shell.setLoadError(
          sanitizeErrorMessage(err instanceof Error ? err.message : 'Failed to load real Zurich OSM sample.')
        );
      } else {
        console.warn('[sumo-lens] zurich sample auto-load skipped:', err);
      }
    }
  }

  private buildCurrentWizardRecipe(draft?: WizardDraft): OsmWizardRecipe {
    const d = draft ?? this.shell.getWizardDraft();
    const locked = this.shell.isWizardBoxLocked();
    if (locked && !this.lockedWizardCenter) {
      this.lockedWizardCenter = this.scene.getCenter();
    } else if (!locked) {
      this.lockedWizardCenter = null;
    }
    const [lon, lat] = this.lockedWizardCenter ?? this.scene.getCenter();
    const half = d.sizeM * 0.5;
    return {
      schemaVersion: 1,
      name: d.name,
      bbox: computeBboxAroundCenter(lon, lat, half, half),
      durationSec: d.durationSec,
      stepLengthSec: d.stepLengthSec,
      demand: d.demand,
      vehicles: d.vehicles,
      abCompare: d.abCompare,
      seed: 42,
    };
  }

  private refreshWizardOverlay(): void {
    if (!this.shell.isWizardDrawerOpen()) return;
    const recipe = this.buildCurrentWizardRecipe();
    this.scene.setSelectionBbox(recipe.bbox);
    this.shell.updateWizardView(recipe.bbox, buildWizardCliCommand(recipe));
  }

  private handleWizardToggle(open: boolean): void {
    if (!open) {
      this.lockedWizardCenter = null;
      this.scene.setSelectionBbox(null);
      if (this.activeBundle.manifest.coordMode === 'wgs84') {
        this.setCameraPreset('hero');
      }
      return;
    }
    if (this.theme === 'blueprint' && this.activeBundle.manifest.coordMode === 'local_xy') {
      this.setTheme('paper');
      const preset = CITY_PRESETS[0];
      this.scene.flyToLngLat(preset.lon, preset.lat, 15.8, 18);
    } else {
      const [lon, lat] = this.scene.getCenter();
      if (Math.abs(lon) < 0.01 && Math.abs(lat) < 0.01) {
        const preset = CITY_PRESETS[0];
        this.scene.flyToLngLat(preset.lon, preset.lat, 15.8, 18);
      } else {
        this.scene.flyToLngLat(lon, lat, Math.min(16.0, this.scene.getZoom()), 18);
      }
    }
    window.setTimeout(() => this.refreshWizardOverlay(), 60);
    this.refreshWizardOverlay();
  }

  private handleWizardCityPreset(cityId: string): void {
    const city = CITY_PRESETS.find((c) => c.id === cityId) ?? CITY_PRESETS[0];
    if (this.theme === 'blueprint') this.setTheme('paper');
    this.lockedWizardCenter = this.shell.isWizardBoxLocked() ? [city.lon, city.lat] : null;
    this.shell.setWizardPresetFields(city.label.split('(')[0].trim() + ' OSM Study', city.defaultSizeM);
    this.scene.flyToLngLat(city.lon, city.lat, city.zoom, 18);
    window.setTimeout(() => this.refreshWizardOverlay(), 640);
  }

  private async handleWizardSearchPlace(query: string): Promise<void> {
    const key = loadBasemapConfig().apiKey?.trim() || getEmbeddedGoogleDemoKey();
    if (!key) {
      this.shell.showNotice('Add a Google Maps key in Load → Map Style (or set VITE_GOOGLE_MAPS_DEMO_KEY).');
      return;
    }
    try {
      const result = await geocodePlaceWithGoogle(query, key);
      if (!result) {
        this.shell.showNotice(`No location found for "${query}".`);
        return;
      }
      if (this.theme === 'blueprint') this.setTheme('paper');
      const shortName = result.label.split(',')[0].trim() || query;
      this.lockedWizardCenter = this.shell.isWizardBoxLocked() ? [result.lon, result.lat] : null;
      this.shell.setWizardPresetFields(`${shortName} OSM Study`, this.shell.getWizardDraft().sizeM);
      this.scene.flyToLngLat(result.lon, result.lat, 15.8, 18);
      window.setTimeout(() => this.refreshWizardOverlay(), 640);
      this.shell.showNotice(`Jumped to ${result.label}`);
    } catch (err) {
      this.shell.showNotice(
        sanitizeErrorMessage(err instanceof Error ? err.message : 'Google Geocoding search failed.')
      );
    }
  }

  private async copyWizardCli(): Promise<void> {
    const cmd = buildWizardCliCommand(this.buildCurrentWizardRecipe());
    try {
      await navigator.clipboard.writeText(cmd);
      this.shell.showNotice('Copied OSM Wizard CLI command to clipboard.');
    } catch {
      this.shell.showNotice('Select and copy the CLI command manually.');
    }
  }

  private downloadWizardRecipe(): void {
    const recipe = this.buildCurrentWizardRecipe();
    const json = serializeWizardRecipe(recipe);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeScenarioSlug(recipe.name)}.sumolens.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.shell.showNotice(`Saved ${a.download} for CLI --recipe or Colab.`);
  }

  private async openWizardInColab(): Promise<void> {
    const snippet = buildColabSnippet(this.buildCurrentWizardRecipe());
    try {
      await navigator.clipboard.writeText(snippet);
      this.shell.showNotice('Copied Colab command — run it after Cell 1 in sumo_runner.ipynb (or upload .sumolens.json).');
    } catch {
      this.shell.showNotice('Opening Colab notebook (copy CLI command manually if needed).');
    }
    window.open(
      'https://colab.research.google.com/github/Safadiyazan/sumo-lens/blob/main/colab/sumo_runner.ipynb',
      '_blank',
      'noopener,noreferrer'
    );
  }

  private setTheme(theme: ThemeId): void {
    this.theme = theme;
    this.shell.setTheme(theme);
    this.scene.setTheme(theme);
    this.renderSimulationFrame();
  }

  private selectMapLayer(layer: MapLayerId): void {
    if (layer === 'paper' || layer === 'slate' || layer === 'blueprint') {
      if (this.scene.isGoogleMapsEnabled()) {
        void this.scene.setGoogleMapsJsEnabled(false);
      }
      this.setTheme(layer);
      this.shell.setMapLayerActive(layer);
      return;
    }

    const key = loadBasemapConfig().apiKey?.trim() || getEmbeddedGoogleDemoKey();
    const mapType = layer === 'satellite' ? 'satellite' : 'roadmap';
    void this.scene
      .setGoogleMapsJsEnabled(true, key, mapType)
      .then((ok) => {
        if (ok) {
          this.shell.setDimensionActive('2d');
          this.shell.setMapLayerActive(layer);
          this.shell.showNotice(
            layer === 'satellite'
              ? 'Google Satellite (2D) underlay enabled.'
              : 'Google Maps (2D) underlay enabled.'
          );
        } else {
          this.shell.setMapLayerActive(this.theme);
        }
      })
      .catch((err) => {
        this.shell.setMapLayerActive(this.theme);
        this.shell.showNotice(
          sanitizeErrorMessage(err instanceof Error ? err.message : 'Google Maps underlay failed.')
        );
      });
  }

  private clearTomTomRequest(): void {
    this.tomtomAbort?.abort();
    this.tomtomAbort = null;
    this.tomtomReqSeq++;
  }

  private bundleHasPrecalcObs(bundle: SumoVizBundle): boolean {
    const lanes = bundle.manifest.network?.lanes;
    if (!lanes) return false;
    return lanes.some(
      (ln) =>
        typeof ln.obsSpeedMps === 'number' &&
        Number.isFinite(ln.obsSpeedMps) &&
        typeof ln.obsConfidence === 'number' &&
        Number.isFinite(ln.obsConfidence) &&
        ln.obsConfidence >= DEFAULT_MIN_CONFIDENCE
    );
  }

  private bundleHasSimSpeeds(bundle: SumoVizBundle): boolean {
    const lanes = bundle.manifest.network?.lanes;
    if (!lanes) return false;
    return lanes.some((ln) => typeof ln.simSpeedMps === 'number' && Number.isFinite(ln.simSpeedMps));
  }

  private syncCalibrationUi(statusNote?: string, showRetry = false): void {
    const lanes = this.activeBundle.manifest.network?.lanes ?? [];
    const variantLabel = this.activeVariant === 'intervention' ? this.labelB : this.labelA;
    const isWgs84 = this.activeBundle.manifest.coordMode === 'wgs84';
    const hasLiveKey = Boolean(getEmbeddedTomTomKey());
    const hasPrecalc = this.bundleHasPrecalcObs(this.activeBundle);

    if (this.liveLaneObs && this.liveLaneObs.size > 0 && this.liveCalSummary) {
      const recomputed = computeCalibrationSummary(lanes, this.liveLaneObs, {
        source: this.liveCalSummary.source,
        capturedAt: this.liveCalSummary.capturedAt,
        split: 'live_uncalibrated',
        probesRequested: this.liveCalSummary.probesRequested,
        probesMatched: this.liveCalSummary.probesMatched,
        rejectionCounts: this.liveCalSummary.rejectionCounts,
        singleSeedWarning: this.liveCalSummary.singleSeedWarning,
      });
      this.liveCalSummary = recomputed;
      this.shell.setCalibrationSummary(
        recomputed,
        statusNote ?? `Live corridor matched vs ${variantLabel} · ${recomputed.capturedAt}`
      );
      this.shell.setCalibrationActions({ showFetchLive: isWgs84 && hasLiveKey, showRetry, showGuide: false });
      return;
    }

    if (this.activeBundle.manifest.calibration) {
      const cal = this.activeBundle.manifest.calibration;
      this.shell.setCalibrationSummary(
        cal,
        statusNote ?? `Embedded (${cal.split ?? 'in_sample'}) · ${variantLabel} · ${cal.capturedAt}`
      );
      this.shell.setCalibrationActions({ showFetchLive: false, showRetry: false, showGuide: false });
      return;
    }

    this.shell.setCalibrationSummary(null, statusNote);
    this.shell.setCalibrationActions({
      showFetchLive: !hasPrecalc && isWgs84 && hasLiveKey,
      showRetry,
      showGuide: !hasPrecalc,
    });
  }

  private setRoadColorMode(mode: RoadColorMode): void {
    this.roadColorMode = mode;
    this.scene.setRoadColorMode(mode);

    if (mode === 'neutral') {
      this.clearTomTomRequest();
      this.shell.setCalibrationLoading(false);
      this.shell.setRoadColorMode('neutral', true);
      this.syncCalibrationUi();
      return;
    }

    if (mode === 'sim-speed') {
      this.clearTomTomRequest();
      this.shell.setCalibrationLoading(false);
      const hasSim = this.bundleHasSimSpeeds(this.activeBundle);
      this.shell.setRoadColorMode('sim-speed', hasSim);
      if (!hasSim) {
        this.shell.showNotice('No precalculated per-lane sim speeds in this bundle — showing asphalt.');
      }
      this.syncCalibrationUi(
        hasSim ? 'Showing motorized per-lane simulated speeds.' : 'No per-lane simulated speeds in this bundle.'
      );
      return;
    }

    // Open scorecard drawer immediately so calibration provenance and actions are visible
    this.shell.toggleInspector(true);

    if (this.bundleHasPrecalcObs(this.activeBundle)) {
      this.clearTomTomRequest();
      this.shell.setCalibrationLoading(false);
      this.shell.setRoadColorMode(mode, true);
      this.syncCalibrationUi();
      return;
    }

    if ((this.liveCalSummary?.matchedLanes ?? 0) > 0) {
      this.shell.setRoadColorMode(mode, true);
      this.syncCalibrationUi();
      return;
    }

    // Never trigger external api.tomtom.com egress silently; show explicit consent CTA instead
    this.shell.setRoadColorMode(mode, false);
    if (this.activeBundle.manifest.coordMode !== 'wgs84') {
      this.syncCalibrationUi('Local XY scenario has no WGS84 coordinates for external traffic matching.');
      this.shell.showNotice('External traffic matching requires a WGS84 scenario — showing asphalt.');
      return;
    }

    const hasKey = Boolean(getEmbeddedTomTomKey());
    if (hasKey) {
      this.syncCalibrationUi(
        'No embedded traffic snapshot. Click "Query TomTom API (≤16)" to request external corridor probes.'
      );
    } else {
      this.syncCalibrationUi(
        'No embedded traffic snapshot in this scenario. Open Calibration Guide to build a calibrated bundle.'
      );
    }
  }

  private async refreshTomTomCorridor(apiKey: string): Promise<void> {
    this.clearTomTomRequest();
    const reqSeq = ++this.tomtomReqSeq;
    const abort = new AbortController();
    this.tomtomAbort = abort;

    const lanes = this.activeBundle.manifest.network?.lanes ?? [];
    const { originLon, originLat } = this.activeBundle.manifest;
    const variantLabel = this.activeVariant === 'intervention' ? this.labelB : this.labelA;
    const probes = selectStratifiedLaneProbes(lanes, originLon, originLat, 16, 150);
    if (probes.length === 0) {
      this.shell.setCalibrationLoading(false);
      this.shell.setRoadColorMode(this.roadColorMode, false);
      this.syncCalibrationUi('No motorized road lanes available for corridor probes.');
      return;
    }

    this.shell.setCalibrationLoading(true, `Fetching TomTom corridor (0/${probes.length})…`);
    try {
      const fetchRes = await fetchTomTomCorridorProbes(probes, apiKey, {
        signal: abort.signal,
        concurrency: 4,
        timeoutMs: 8_000,
        onProgress: (done, total) => {
          if (reqSeq === this.tomtomReqSeq) {
            this.shell.setCalibrationLoading(true, `Fetching TomTom corridor (${done}/${total})…`);
          }
        },
      });
      if (reqSeq !== this.tomtomReqSeq) return;

      const segments = fetchRes.segments;
      const { observations: obsMap, rejectionCounts } = matchTomTomProbesToLanesDetailed(
        lanes,
        segments,
        originLon,
        originLat
      );
      this.liveLaneObs = obsMap;
      this.scene.setLiveLaneObservations(obsMap);

      const summary = computeCalibrationSummary(lanes, obsMap, {
        source: 'tomtom-live',
        capturedAt: new Date().toISOString().slice(0, 19) + 'Z',
        split: 'live_uncalibrated',
        probesRequested: probes.length,
        probesMatched: segments.length,
        rejectionCounts,
        singleSeedWarning: this.activeBundle.kpis.seedCount <= 1,
      });
      this.liveCalSummary = summary;
      this.shell.setCalibrationLoading(false);
      this.shell.setRoadColorMode(this.roadColorMode, summary.matchedLanes > 0);

      const partialWarn =
        fetchRes.abortedReason
          ? ` (stopped: ${fetchRes.abortedReason})`
          : fetchRes.failedCount > 0
            ? ` (${fetchRes.failedCount} failed)`
            : '';
      const covDenom = summary.motorizedLanes ?? summary.totalLanes;
      const note =
        summary.matchedLanes > 0
          ? `Live corridor matched ${summary.matchedLanes}/${covDenom} motorized lanes vs ${variantLabel}${partialWarn}.`
          : `No high-confidence (≥50%) TomTom matches found${partialWarn}.`;
      this.shell.setCalibrationSummary(summary, note);
      this.shell.setCalibrationActions({
        showFetchLive: true,
        showRetry: Boolean(fetchRes.abortedReason || fetchRes.failedCount > 0),
        showGuide: false,
      });
      this.shell.showNotice(
        summary.matchedLanes > 0
          ? `TomTom matched ${summary.matchedLanes} lanes · RMSE ${summary.rmseKmh.toFixed(1)} km/h${partialWarn}`
          : `No high-confidence TomTom lane matches${partialWarn}.`,
        6000
      );
    } catch (err) {
      if (reqSeq !== this.tomtomReqSeq || (err instanceof DOMException && err.name === 'AbortError')) return;
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'TomTom corridor fetch failed');
      this.shell.setCalibrationLoading(false);
      const stillHasData =
        this.bundleHasPrecalcObs(this.activeBundle) || (this.liveCalSummary?.matchedLanes ?? 0) > 0;
      this.shell.setRoadColorMode(this.roadColorMode, stillHasData);
      this.syncCalibrationUi(`Live corridor unavailable (${msg}). Unmatched lanes stay neutral.`, true);
      this.shell.showNotice(`TomTom corridor unavailable (${msg}).`);
    } finally {
      if (this.tomtomAbort === abort) {
        this.tomtomAbort = null;
      }
    }
  }

  private cycleTheme(): void {
    const order: ThemeId[] = ['paper', 'slate', 'blueprint'];
    const next = order[(order.indexOf(this.theme) + 1) % order.length];
    this.setTheme(next);
  }

  private setColorMode(mode: ColorMode): void {
    this.colorMode = mode;
    this.shell.setColorMode(mode);
    this.scene.setColorMode(mode);
    this.renderSimulationFrame();
  }

  private setCameraPreset(preset: CameraPreset): void {
    this.shell.setCameraPresetActive(preset);
    this.shell.setDimensionActive(preset === 'plan' ? '2d' : '3d');
    this.scene.setCameraPreset(preset);
    this.shell.setGoogleMapsActive(this.scene.isGoogleMapsEnabled());
  }

  private resetCamera(): void {
    this.scene.resetView();
    this.shell.setDimensionActive('3d');
    this.shell.setCameraPresetActive('hero');
    this.shell.setFollowActive(false);
    this.shell.setGoogleMapsActive(this.scene.isGoogleMapsEnabled());
  }

  private toggleFollowVehicle(): void {
    const { active, vehId } = this.scene.toggleFollowRandomVehicle();
    this.shell.setFollowActive(active);
    if (active) {
      if (!this.scene.isGoogleMapsEnabled()) {
        this.shell.setDimensionActive('3d');
      }
      this.shell.showNotice(vehId !== null ? `Following vehicle #${vehId}` : 'Following random vehicle');
    } else {
      this.shell.showNotice('Stopped following vehicle');
    }
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    this.shell.setPlaying(this.playing);
  }

  private stepFrames(delta: number): void {
    this.playing = false;
    this.shell.setPlaying(false);
    const dt = this.activeBundle.manifest.dt || 0.5;
    const minT = this.activeBundle.frameCount > 0 ? this.activeBundle.frameTimes[0] : 0;
    const maxT =
      this.activeBundle.frameCount > 0
        ? this.activeBundle.frameTimes[this.activeBundle.frameCount - 1]
        : 0;
    this.simTimeSec = Math.max(minT, Math.min(maxT, this.simTimeSec + delta * dt));
    this.shell.setClock(this.simTimeSec);
    this.renderSimulationFrame();
    this.pushInspectorUpdate();
  }

  private scrubTo(sec: number): void {
    this.simTimeSec = sec;
    this.shell.setClock(sec);
    this.renderSimulationFrame();
    this.pushInspectorUpdate();
  }

  private setHaltingThreshold(mps: number): void {
    this.haltingThresholdMps = mps;
    this.baselineKpis = computeKpis(this.pair.baseline, { haltingThresholdMps: mps });
    this.interventionKpis = this.pair.intervention
      ? computeKpis(this.pair.intervention, { haltingThresholdMps: mps })
      : undefined;
    const delta =
      this.interventionKpis ? computeScenarioDelta(this.baselineKpis, this.interventionKpis) : undefined;
    this.shell.setScenarioMeta(
      this.pair.label,
      this.activeBundle.manifest.scenarioTag ?? this.pair.subtitle,
      Boolean(this.pair.intervention),
      this.activeVariant,
      delta,
      this.activeBundle.kpis.seedCount,
      this.labelA,
      this.labelB
    );
    this.pushInspectorUpdate();
  }

  private connectGoogleBasemap(cfg: BasemapConfig, notify: boolean): void {
    const key = cfg.apiKey?.trim() || getEmbeddedGoogleDemoKey();
    if (!key) {
      if (notify) {
        this.shell.showNotice('Enter a Google Maps key (or set VITE_GOOGLE_MAPS_DEMO_KEY in GitHub Secrets).');
      }
      return;
    }
    void this.scene
      .setGoogleMapsJsEnabled(true, key)
      .then((ok) => {
        this.shell.setGoogleMapsActive(ok);
        if (ok) {
          this.shell.setDimensionActive('2d');
          if (notify) {
            this.shell.showNotice('Connected Google Maps JS underlay.');
          }
        }
      })
      .catch((err) => {
        this.shell.setGoogleMapsActive(false);
        this.scene.setBasemapConfig({ provider: 'osm-free' });
        if (notify) {
          this.shell.showNotice(
            sanitizeErrorMessage(err instanceof Error ? err.message : 'Google Maps failed — using OpenFreeMap 3D.')
          );
        }
      });
  }

  private applyBasemapConfig(cfg: BasemapConfig): void {
    saveBasemapConfig(cfg);
    if (cfg.provider === 'google-byo') {
      this.connectGoogleBasemap(cfg, true);
      return;
    }
    this.scene.setBasemapConfig(cfg);
    this.shell.showNotice('Updated basemap adapter settings.');
  }

  private cancelActiveWorker(): void {
    this.loadSeq++;
    if (this.activeWorker) {
      this.activeWorker.terminate();
      this.activeWorker = null;
      this.shell.setLoadProgress(false);
    }
  }

  private async handlePairedSumoViz(files: File[]): Promise<void> {
    const seq = ++this.loadSeq;
    try {
      this.shell.setLoadProgress(true, 20, `Decoding ${files[0].name} & ${files[1].name}…`);
      const [bufA, bufB] = await Promise.all([files[0].arrayBuffer(), files[1].arrayBuffer()]);
      if (seq !== this.loadSeq) return;
      this.shell.setLoadProgress(true, 65, 'Pairing Setup A & Setup B…');
      const [bundleA, bundleB] = await Promise.all([decodeSumoViz(bufA), decodeSumoViz(bufB)]);
      if (seq !== this.loadSeq) return;
      const paired = pairSumoVizBundles([bundleA, bundleB]);
      const isLocal = paired.baseline.manifest.coordMode === 'local_xy';
      const pair: ScenarioPair = {
        id: 'local-pair',
        label: paired.baseline.manifest.name,
        subtitle: isLocal
          ? 'Paired · Local XY Blueprint 3D'
          : `Paired · ${paired.baseline.frameCount} frames`,
        defaultTheme: isLocal ? 'blueprint' : this.theme === 'blueprint' ? 'paper' : this.theme,
        baseline: paired.baseline,
        intervention: paired.intervention,
      };
      this.shell.setLoadProgress(false);
      this.applyScenarioPair(pair, true);
      this.shell.closeModals();
      this.shell.showNotice(`Comparing ${files[0].name} vs. ${files[1].name}`);
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.shell.setLoadProgress(false);
      this.shell.setLoadError(
        sanitizeErrorMessage(err instanceof Error ? err.message : 'Failed to decode paired .sumoviz files.'),
        true
      );
    }
  }

  private handleFiles(files: File[], slot?: 'A' | 'B'): void {
    this.cancelActiveWorker();
    this.shell.setLoadError(null, false);

    const sumovizFiles = files.filter((f) => /\.sumoviz(\.gz)?$/i.test(f.name));
    if (!slot && sumovizFiles.length >= 2) {
      void this.handlePairedSumoViz(sumovizFiles.slice(0, 2));
      return;
    }
    const sumovizFile = sumovizFiles[0];
    const netFile = files.find((f) => /\.net\.xml(\.gz)?$/i.test(f.name));
    const fcdFile = files.find((f) => f !== netFile && /\.(xml|gz)$/i.test(f.name));

    if (!sumovizFile && !fcdFile) {
      this.shell.setLoadProgress(false);
      this.shell.setLoadError('Select a .sumoviz bundle or a SUMO .fcd.xml (+ optional .net.xml).');
      return;
    }

    const worker = new Worker(new URL('./workers/parser.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.activeWorker = worker;
    this.shell.setLoadProgress(true, 4, 'Initializing local Web Worker…');

    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        this.shell.setLoadProgress(true, msg.pct ?? 10, msg.stage ?? 'Parsing…');
        return;
      }
      if (msg.type === 'error') {
        this.cancelActiveWorker();
        const err = msg.error;
        this.shell.setLoadError(
          sanitizeErrorMessage(err?.message ?? 'Failed to parse file.'),
          err?.code === 'OVER_BUDGET_USE_COLAB' || err?.code === 'DECOMPRESSION_BOMB'
        );
        return;
      }
      if (msg.type === 'done' && msg.bundle) {
        const bundle = msg.bundle;
        this.cancelActiveWorker();
        const isLocal = bundle.manifest.coordMode === 'local_xy';
        if (slot === 'B') {
          const pair: ScenarioPair = {
            ...this.pair,
            id: 'local-pair',
            subtitle: `${this.pair.baseline.frameCount} frames · comparing 2 setups`,
            intervention: bundle,
          };
          this.applyScenarioPair(pair, false);
          this.selectVariant('intervention');
          this.shell.closeModals();
          this.shell.showNotice(`Added Setup B: ${bundle.manifest.name}`);
          return;
        }
        const pair: ScenarioPair = {
          id: 'local-upload',
          label: bundle.manifest.name,
          subtitle: isLocal
            ? 'Local XY · Blueprint 3D'
            : `${bundle.frameCount} frames · ${bundle.vehId.length.toLocaleString()} records`,
          defaultTheme: isLocal ? 'blueprint' : this.theme === 'blueprint' ? 'paper' : this.theme,
          baseline: bundle,
          intervention: slot === 'A' ? this.pair.intervention : undefined,
        };
        this.applyScenarioPair(pair, true);
        this.shell.closeModals();
        this.shell.showNotice(
          isLocal
            ? 'No geo projection detected — switched to Blueprint 3D.'
            : `Loaded ${bundle.manifest.name} (${bundle.frameCount} frames).`
        );
      }
    };

    worker.onerror = (err) => {
      this.cancelActiveWorker();
      this.shell.setLoadError(sanitizeErrorMessage(err.message || 'Web Worker crashed while parsing file.'));
    };

    if (sumovizFile) {
      void sumovizFile
        .arrayBuffer()
        .then((buffer) => {
          if (this.activeWorker !== worker) return;
          worker.postMessage({ type: 'parse-sumoviz', buffer, fileName: sumovizFile.name }, [buffer]);
        })
        .catch((err) => {
          this.cancelActiveWorker();
          this.shell.setLoadError(
            sanitizeErrorMessage(err instanceof Error ? err.message : 'Failed to read local file.')
          );
        });
    } else if (fcdFile) {
      worker.postMessage({ type: 'parse-xml', fcdFile, netFile });
    }
  }

  private getCurrentHudOpts(title: string, includeHud: boolean, fitMode: 'crop-16-9' | 'native') {
    const kpis = this.activeVariant === 'intervention' && this.interventionKpis ? this.interventionKpis : this.baselineKpis;
    return {
      theme: this.theme,
      includeHud,
      fitMode,
      title,
      scenarioTag: this.activeBundle.manifest.scenarioTag ?? (this.activeVariant === 'intervention' ? this.labelB : this.labelA),
      seedCount: kpis.seedCount,
      clockSec: this.simTimeSec,
      playbackRate: this.playbackRate,
      kpis,
      liveSpeedKmh: this.liveSpeedKmh,
      liveHaltedCount: this.liveHalted,
      freeFlowSpeedKmh: this.activeBundle.manifest.freeFlowSpeedMps * 3.6,
    };
  }

  private async handleExportPng(opts: { title: string; includeHud: boolean; fitMode: 'crop-16-9' | 'native' }): Promise<void> {
    try {
      await exportPngSnapshot(
        this.scene.getCanvases(),
        this.getCurrentHudOpts(opts.title, opts.includeHud, opts.fitMode),
        `sumo-lens-${this.activeVariant}.png`
      );
      this.shell.showNotice('Exported PNG snapshot.');
    } catch (err) {
      this.shell.showNotice(sanitizeErrorMessage(err instanceof Error ? err.message : 'PNG export failed.'));
    }
  }

  private handleStartRecording(opts: {
    title: string;
    includeHud: boolean;
    fitMode: 'crop-16-9' | 'native';
    startSec: number;
    endSec: number;
  }): void {
    if (this.recorder?.isRecording) return;
    const minT = this.activeBundle.frameCount > 0 ? this.activeBundle.frameTimes[0] : 0;
    const maxT =
      this.activeBundle.frameCount > 0
        ? this.activeBundle.frameTimes[this.activeBundle.frameCount - 1]
        : this.activeBundle.manifest.duration;
    const startSec = Math.max(minT, Math.min(maxT - 0.5, opts.startSec));
    const endSec = Math.max(startSec + 0.5, Math.min(maxT, opts.endSec));

    this.simTimeSec = startSec;
    this.recordEndSec = endSec;
    this.shell.setClock(startSec);
    this.renderSimulationFrame();
    if (!this.playing) {
      this.playing = true;
      this.shell.setPlaying(true);
    }

    const session = new VideoRecorderSession(
      () => this.scene.getCanvases(),
      {
        ...this.getCurrentHudOpts(opts.title, opts.includeHud, opts.fitMode),
        maxDurationSec: null,
        filename: `sumo-lens-${this.activeVariant}`,
        getDynamicFrameOpts: () => this.getCurrentHudOpts(opts.title, opts.includeHud, opts.fitMode),
        onProgress: (elapsed) => {
          this.shell.setRecordingState(
            true,
            `Recording ${elapsed.toFixed(1)}s (${this.simTimeSec.toFixed(0)}s / ${endSec.toFixed(0)}s)`
          );
        },
        onComplete: (res) => {
          this.recorder = null;
          this.recordEndSec = null;
          this.shell.setRecordingState(false, `Saved ${res.filename} (${res.durationSec.toFixed(1)}s)`);
          this.shell.showNotice(`Clip saved: ${res.filename}`);
        },
        onError: (err) => {
          this.recorder = null;
          this.recordEndSec = null;
          this.shell.setRecordingState(false, sanitizeErrorMessage(err.message));
        },
      }
    );

    try {
      const mime = session.start();
      this.recorder = session;
      this.shell.setRecordingState(
        true,
        `Recording ${startSec.toFixed(0)}s→${endSec.toFixed(0)}s (${mime.includes('mp4') ? 'MP4' : 'WebM'})…`
      );
    } catch (err) {
      this.recordEndSec = null;
      this.shell.setRecordingState(false, sanitizeErrorMessage(err instanceof Error ? err.message : 'Recording failed'));
    }
  }

  private async handleStopRecording(): Promise<void> {
    if (!this.recorder) return;
    this.recordEndSec = null;
    await this.recorder.stop();
  }

  private handleCancelRecording(): void {
    this.recordEndSec = null;
    this.recorder?.cancel();
    this.recorder = null;
    this.shell.setRecordingState(false, 'Canceled');
  }

  private renderSimulationFrame(): void {
    const vehicles = interpolateAtTime(this.activeBundle, this.simTimeSec, this.scratch);
    this.scene.renderVehicles(vehicles, this.simTimeSec);

    let halted = 0;
    let speedSum = 0;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i].speedMps;
      speedSum += v;
      if (v < this.haltingThresholdMps) halted++;
    }
    this.liveActive = vehicles.length;
    this.liveHalted = halted;
    this.liveSpeedKmh = vehicles.length > 0 ? (speedSum / vehicles.length) * 3.6 : 0;

    if (this.shell.isExportModalOpen()) {
      const ctx = this.shell.exportPreviewCanvas.getContext('2d');
      if (ctx) {
        const expOpts = this.shell.getExportOptions();
        compositeFrameToCanvas(
          ctx,
          this.scene.getCanvases(),
          this.getCurrentHudOpts(expOpts.title, expOpts.includeHud, expOpts.fitMode)
        );
      }
    }
  }

  private pushInspectorUpdate(): void {
    const activeKpis =
      this.activeVariant === 'intervention' && this.interventionKpis ? this.interventionKpis : this.baselineKpis;
    const delta =
      this.interventionKpis ? computeScenarioDelta(this.baselineKpis, this.interventionKpis) : undefined;
    this.shell.updateInspector({
      kpis: activeKpis,
      baselineKpis: this.interventionKpis ? this.baselineKpis : undefined,
      interventionKpis: this.interventionKpis,
      delta,
      activeVariant: this.activeVariant,
      coordMode: this.activeBundle.manifest.coordMode,
      lod: this.scene.getCurrentLod(),
      p95FrameMs: this.scene.getP95FrameMs(),
      zoom: this.scene.getZoom(),
      liveActiveVehicles: this.liveActive,
      liveHaltedVehicles: this.liveHalted,
      liveSpeedKmh: this.liveSpeedKmh,
      subsampled: this.activeBundle.subsampled,
    });
  }

  private startLoop(): void {
    const tick = (now: number) => {
      const dtSec = Math.min(0.1, Math.max(0, (now - this.lastFrameTs) / 1000));
      this.lastFrameTs = now;

      if (this.playing && this.activeBundle.frameCount > 1) {
        const minT = this.activeBundle.frameTimes[0];
        const maxT = this.activeBundle.frameTimes[this.activeBundle.frameCount - 1];
        this.simTimeSec += dtSec * this.playbackRate;
        if (this.recordEndSec !== null && this.recorder?.isRecording && this.simTimeSec >= this.recordEndSec) {
          this.simTimeSec = this.recordEndSec;
          this.shell.setClock(this.simTimeSec);
          this.renderSimulationFrame();
          void this.handleStopRecording();
        } else if (this.simTimeSec > maxT) {
          this.simTimeSec = minT;
        }
        this.shell.setClock(this.simTimeSec);
        this.needsRender = true;
      }

      if (this.needsRender || this.shell.isExportModalOpen()) {
        this.renderSimulationFrame();
        this.needsRender = false;
      }

      if (now - this.lastHudTickTs > 250) {
        this.lastHudTickTs = now;
        this.pushInspectorUpdate();
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }
}

new SumoLensApp();
