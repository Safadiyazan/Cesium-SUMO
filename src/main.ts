import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/main.css';

import { getDemoPair, resolveDemoParam, type DemoId } from './core/demos';
import { createInterpolatorScratch, interpolateAtTime } from './core/interpolator';
import { computeKpis, computeScenarioDelta } from './core/kpis';
import type {
  CameraPreset,
  ColorMode,
  ScenarioKpis,
  ScenarioPair,
  StructuredParseError,
  SumoVizBundle,
  ThemeId,
} from './core/types';
import {
  VideoRecorderSession,
  compositeFrameToCanvas,
  exportPngSnapshot,
  probeVideoMimeType,
  type VideoDurationCap,
} from './export/exporter';
import {
  clearByoKey,
  loadBasemapConfig,
  sanitizeErrorMessage,
  saveBasemapConfig,
  type BasemapConfig,
} from './render/basemapAdapter';
import { SceneController } from './render/sceneController';
import { AppShell } from './ui/appShell';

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
  private haltingThresholdMps = 0.1;

  private simTimeSec = 0;
  private playbackRate = 1;
  private playing = true;
  private theme: ThemeId = 'paper';
  private colorMode: ColorMode = 'speed';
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
        onTogglePlay: () => this.togglePlay(),
        onStep: (delta) => this.stepFrames(delta),
        onScrub: (sec) => this.scrubTo(sec),
        onSpeedChange: (rate) => {
          this.playbackRate = rate;
        },
        onColorModeChange: (mode) => this.setColorMode(mode),
        onCameraPreset: (preset) => this.setCameraPreset(preset),
        onHaltingThresholdChange: (mps) => this.setHaltingThreshold(mps),
        onLoadDemo: (id) => this.loadDemo(id),
        onLoadRealSample: () => void this.loadRealSample(),
        onFilesSelected: (files) => this.handleFiles(files),
        onCancelLoad: () => this.cancelActiveWorker(),
        onSaveBasemapConfig: (cfg) => this.applyBasemapConfig(cfg),
        onClearByoKey: () => {
          clearByoKey();
          this.scene.setBasemapConfig({ provider: 'osm-free' });
          this.shell.showNotice('Cleared saved API key and reverted to zero-key OpenFreeMap 3D.');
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
      onCameraChange: () => {
        // Inspector updates throttled in render loop
      },
    });

    this.bindGlobalEvents();
    this.applyScenarioPair(this.pair, true);
    this.startLoop();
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
        if (!this.recorder?.isRecording) {
          if (this.shell.isAnyModalOpen()) this.shell.closeModals();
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
        case 'r':
        case 'R':
          this.scene.resetView();
          break;
        case 'i':
        case 'I':
          this.shell.toggleInspector();
          break;
      }
    });

    window.addEventListener('beforeunload', () => {
      cancelAnimationFrame(this.rafId);
      this.cancelActiveWorker();
      this.recorder?.cancel();
      this.scene.destroy();
    });
  }

  private applyScenarioPair(pair: ScenarioPair, resetCamera: boolean): void {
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

    const delta =
      this.interventionKpis ? computeScenarioDelta(this.baselineKpis, this.interventionKpis) : undefined;
    this.shell.setScenarioMeta(
      pair.label,
      pair.subtitle,
      Boolean(pair.intervention),
      this.activeVariant,
      delta,
      this.baselineKpis.seedCount
    );

    this.scene.loadBundle(this.activeBundle, resetCamera);
    if (resetCamera && pair.cameraHint) {
      this.scene.setCameraPreset('hero');
    }
    this.needsRender = true;
    this.renderSimulationFrame();
    this.pushInspectorUpdate();
  }

  private selectVariant(variant: 'baseline' | 'intervention'): void {
    const nextBundle = variant === 'intervention' ? this.pair.intervention : this.pair.baseline;
    if (!nextBundle || variant === this.activeVariant) return;
    this.activeVariant = variant;
    this.activeBundle = nextBundle;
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
      nextBundle.kpis.seedCount
    );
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
      const res = await fetch('./samples/real-sumo-grid.sumoviz');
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

  private setTheme(theme: ThemeId): void {
    this.theme = theme;
    this.shell.setTheme(theme);
    this.scene.setTheme(theme);
    this.renderSimulationFrame();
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
    this.scene.setCameraPreset(preset);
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
      this.activeBundle.kpis.seedCount
    );
    this.pushInspectorUpdate();
  }

  private applyBasemapConfig(cfg: BasemapConfig): void {
    saveBasemapConfig(cfg);
    this.scene.setBasemapConfig(cfg);
    this.shell.showNotice('Updated basemap adapter settings.');
  }

  private cancelActiveWorker(): void {
    if (this.activeWorker) {
      this.activeWorker.terminate();
      this.activeWorker = null;
      this.shell.setLoadProgress(false);
    }
  }

  private handleFiles(files: File[]): void {
    this.cancelActiveWorker();
    this.shell.setLoadError(null, false);

    const sumovizFile = files.find((f) => /\.sumoviz(\.gz)?$/i.test(f.name));
    const netFile = files.find((f) => /\.net\.xml(\.gz)?$/i.test(f.name));
    const fcdFile = files.find((f) => f !== netFile && /\.(xml|gz)$/i.test(f.name));

    if (!sumovizFile && !fcdFile) {
      this.shell.setLoadError('Please select a .sumoviz bundle or a SUMO .fcd.xml (+ optional .net.xml) file.');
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
        const pair: ScenarioPair = {
          id: 'local-upload',
          label: bundle.manifest.name,
          subtitle: isLocal
            ? 'Local XY · Blueprint 3D (auto-detected)'
            : `${bundle.frameCount} frames · ${bundle.vehId.length.toLocaleString()} records`,
          defaultTheme: isLocal ? 'blueprint' : this.theme === 'blueprint' ? 'paper' : this.theme,
          baseline: bundle,
        };
        this.applyScenarioPair(pair, true);
        this.shell.closeModals();
        this.shell.showNotice(
          isLocal
            ? 'No geo projection detected — switched cleanly to offline Blueprint 3D floor.'
            : `Loaded ${bundle.manifest.name} locally (${bundle.frameCount} frames).`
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
      scenarioTag: this.activeBundle.manifest.scenarioTag ?? (this.activeVariant === 'intervention' ? 'Intervention' : 'Baseline'),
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
      this.shell.showNotice('Exported high-resolution PNG snapshot.');
    } catch (err) {
      this.shell.showNotice(sanitizeErrorMessage(err instanceof Error ? err.message : 'PNG export failed.'));
    }
  }

  private handleStartRecording(opts: {
    title: string;
    includeHud: boolean;
    fitMode: 'crop-16-9' | 'native';
    durationCap: VideoDurationCap;
  }): void {
    if (this.recorder?.isRecording) return;
    if (!this.playing) {
      this.playing = true;
      this.shell.setPlaying(true);
    }

    const session = new VideoRecorderSession(
      () => this.scene.getCanvases(),
      {
        ...this.getCurrentHudOpts(opts.title, opts.includeHud, opts.fitMode),
        maxDurationSec: opts.durationCap,
        filename: `sumo-lens-${this.activeVariant}`,
        getDynamicFrameOpts: () => this.getCurrentHudOpts(opts.title, opts.includeHud, opts.fitMode),
        onProgress: (elapsed, cap) => {
          const capLabel = cap !== null ? ` / ${cap}s` : '';
          this.shell.setRecordingState(true, `Recording ${elapsed.toFixed(1)}s${capLabel}`);
        },
        onComplete: (res) => {
          this.recorder = null;
          this.shell.setRecordingState(false, `Saved ${res.filename} (${res.durationSec.toFixed(1)}s)`);
          this.shell.showNotice(`Clip saved: ${res.filename}`);
        },
        onError: (err) => {
          this.recorder = null;
          this.shell.setRecordingState(false, sanitizeErrorMessage(err.message));
        },
      }
    );

    try {
      const mime = session.start();
      this.recorder = session;
      this.shell.setRecordingState(true, `Recording (${mime.includes('mp4') ? 'MP4' : 'WebM'})…`);
    } catch (err) {
      this.shell.setRecordingState(false, sanitizeErrorMessage(err instanceof Error ? err.message : 'Recording failed'));
    }
  }

  private async handleStopRecording(): Promise<void> {
    if (!this.recorder) return;
    await this.recorder.stop();
  }

  private handleCancelRecording(): void {
    this.recorder?.cancel();
    this.recorder = null;
    this.shell.setRecordingState(false, 'Recording canceled');
  }

  private renderSimulationFrame(): void {
    const vehicles = interpolateAtTime(this.activeBundle, this.simTimeSec, this.scratch);
    this.scene.renderVehicles(vehicles);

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
        if (this.simTimeSec > maxT) this.simTimeSec = minT;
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
