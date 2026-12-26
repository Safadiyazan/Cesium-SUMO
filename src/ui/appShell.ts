import type {
  BasemapProvider,
  CalibrationSummary,
  CameraPreset,
  ColorMode,
  RoadColorMode,
  ScenarioDelta,
  ScenarioKpis,
  ThemeId,
} from '../core/types';
import {
  CITY_PRESETS,
  type DemandPreset,
  type OsmBbox,
  type WizardVehicleClass,
  computeBboxAreaKm2,
  formatBboxParam,
} from '../core/osmWizard';
import {
  getCalibrationRampHex,
  getClosureRoadRgba,
  getNoDataRoadRgba,
  getRoadSpeedRampHex,
  getSpeedRampHex,
} from '../render/palettes';
import { DEFAULT_MIN_CONFIDENCE } from '../core/trafficTheory';
import type { LaneInspectInfo } from '../render/sceneController';
import type { BasemapConfig } from '../render/basemapAdapter';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeSvg(size: number, pathDs: string[], strokeWidth = 1.75): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of pathDs) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export interface WizardDraft {
  name: string;
  sizeM: number;
  durationSec: number;
  stepLengthSec: number;
  demand: DemandPreset;
  vehicles: WizardVehicleClass[];
  abCompare: boolean;
}

export type MapLayerId = 'paper' | 'slate' | 'blueprint' | 'gmaps' | 'satellite';

export interface AppShellCallbacks {
  onSelectVariant: (variant: 'baseline' | 'intervention') => void;
  onThemeChange: (theme: ThemeId) => void;
  onSelectMapLayer: (layer: MapLayerId) => void;
  onRoadColorModeChange: (mode: RoadColorMode) => void;
  onFetchLiveTomTom: () => void;
  onOpenHeavyRuns: () => void;
  onSelectDimension: (dim: '3d' | '2d') => void;
  onToggleFollow: () => void;
  onTogglePlay: () => void;
  onStep: (deltaFrames: number) => void;
  onScrub: (timeSec: number) => void;
  onSpeedChange: (rate: number) => void;
  onColorModeChange: (mode: ColorMode) => void;
  onCameraPreset: (preset: CameraPreset) => void;
  onResetCamera: () => void;
  onHaltingThresholdChange: (mps: number) => void;
  onLoadDemo: (demoId: 'nyc-corridor' | 'blueprint-grid') => void;
  onLoadRealSample: () => void;
  onLoadRealNycSample: () => void;
  onWizardToggle: (open: boolean) => void;
  onWizardCityPreset: (cityId: string) => void;
  onWizardSearchPlace: (query: string) => void;
  onWizardChange: (draft: WizardDraft) => void;
  onWizardCopyCli: () => void;
  onWizardDownloadRecipe: () => void;
  onWizardOpenColab: () => void;
  onFilesSelected: (files: File[]) => void;
  onFileSlotSelected: (slot: 'A' | 'B', files: File[]) => void;
  onSwapArms: () => void;
  onClearArmB: () => void;
  onCancelLoad: () => void;
  onSaveBasemapConfig: (cfg: BasemapConfig) => void;
  onClearByoKey: () => void;
  onExportPng: (opts: { title: string; includeHud: boolean; fitMode: 'crop-16-9' | 'native' }) => void;
  onStartRecording: (opts: {
    title: string;
    includeHud: boolean;
    fitMode: 'crop-16-9' | 'native';
    startSec: number;
    endSec: number;
  }) => void;
  onStopRecording: () => void;
  onCancelRecording: () => void;
  onReloadContext: () => void;
}

export interface InspectorState {
  kpis: ScenarioKpis;
  baselineKpis?: ScenarioKpis;
  interventionKpis?: ScenarioKpis;
  delta?: ScenarioDelta;
  activeVariant: 'baseline' | 'intervention';
  coordMode: 'wgs84' | 'local_xy';
  lod: '3d' | 'dots';
  p95FrameMs: number;
  zoom: number;
  liveActiveVehicles: number;
  liveHaltedVehicles: number;
  liveSpeedKmh: number;
  subsampled?: boolean;
}

export class AppShell {
  readonly root: HTMLElement;
  readonly mapContainer: HTMLDivElement;
  readonly exportPreviewCanvas: HTMLCanvasElement;

  private readonly cb: AppShellCallbacks;
  private readonly liveRegion: HTMLDivElement;
  private readonly noticeBanner: HTMLDivElement;
  private readonly noticeText: HTMLSpanElement;
  private noticeTimer: number | null = null;

  private readonly scenarioNameEl: HTMLSpanElement;
  private readonly scenarioSubEl: HTMLSpanElement;
  private readonly variantGroup: HTMLDivElement;
  private readonly btnBaseline: HTMLButtonElement;
  private readonly btnIntervention: HTMLButtonElement;
  private readonly deltaPill: HTMLDivElement;

  private readonly dimBtns: Map<'3d' | '2d', HTMLButtonElement> = new Map();
  private readonly mapLayerBtns: Map<MapLayerId, HTMLButtonElement> = new Map();
  private activeMapLayer: MapLayerId = 'paper';
  private gmapsActive = false;
  private activeRoadColorMode: RoadColorMode = 'neutral';
  private roadLegendHasData = true;
  private roadLegendStatusText: string | null = null;
  private activeColorMode: ColorMode = 'speed';
  private readonly playBtn: HTMLButtonElement;
  private readonly scrubber: HTMLInputElement;
  private readonly scrubberStart: HTMLSpanElement;
  private readonly scrubberEnd: HTMLSpanElement;
  private readonly clockEl: HTMLSpanElement;
  private readonly speedSelect: HTMLSelectElement;
  private readonly btnColorSpeed: HTMLButtonElement;
  private readonly btnColorType: HTMLButtonElement;
  private readonly roadColorSelect: HTMLSelectElement;
  private readonly presetBtns: Map<CameraPreset, HTMLButtonElement> = new Map();
  private readonly followBtn: HTMLButtonElement;

  private readonly legendStrip: HTMLDivElement;
  private readonly legendSpeedBar: HTMLDivElement;
  private readonly legendSpeedRow: HTMLDivElement;
  private readonly legendTypeRow: HTMLDivElement;
  private readonly legendCalRow: HTMLDivElement;
  private readonly legendCalBarWrap: HTMLDivElement;
  private readonly legendCalBar: HTMLDivElement;
  private readonly legendCalTick: HTMLDivElement;
  private readonly legendCalLeft: HTMLSpanElement;
  private readonly legendCalRight: HTMLSpanElement;
  private readonly legendCalClosureSwatch: HTMLSpanElement;
  private readonly legendCalClosureLbl: HTMLSpanElement;
  private readonly legendCalNoDataSwatch: HTMLSpanElement;
  private readonly legendCalNote: HTMLSpanElement;
  private readonly attributionPill: HTMLDivElement;
  private readonly laneTooltip: HTMLDivElement;

  private readonly liveKpiStrip: HTMLButtonElement;
  private readonly liveKpiText: HTMLSpanElement;
  private readonly inspectorDrawer: HTMLElement;
  private readonly provenanceBadge: HTMLDivElement;
  private readonly kpiSmsVal: HTMLDivElement;
  private readonly kpiSmsSub: HTMLDivElement;
  private readonly kpiHaltedVal: HTMLDivElement;
  private readonly kpiHaltedSub: HTMLDivElement;
  private readonly kpiDelayVal: HTMLDivElement;
  private readonly kpiBtiSub: HTMLDivElement;
  private readonly kpiPeakVal: HTMLDivElement;
  private readonly kpiUniqueSub: HTMLDivElement;
  private readonly haltingSelect: HTMLSelectElement;
  private readonly compareSection: HTMLDivElement;
  private readonly compareColA: HTMLTableCellElement;
  private readonly compareColB: HTMLTableCellElement;
  private readonly compareBody: HTMLTableSectionElement;
  private readonly compareGuardrails: HTMLDivElement;
  private readonly diagCoord: HTMLSpanElement;
  private readonly diagLod: HTMLSpanElement;
  private readonly diagFrameMs: HTMLSpanElement;
  private readonly diagTeleports: HTMLSpanElement;
  private readonly calDl: HTMLDListElement;
  private readonly calSource: HTMLElement;
  private readonly calCoverage: HTMLElement;
  private readonly calRmseMape: HTMLElement;
  private readonly calP50P90: HTMLElement;
  private readonly calBias: HTMLElement;
  private readonly calMeanSpeed: HTMLElement;
  private readonly calConfidence: HTMLElement;
  private readonly calRegime: HTMLElement;
  private readonly calStatusNote: HTMLDivElement;
  private readonly calFetchBtn: HTMLButtonElement;
  private readonly calRetryBtn: HTMLButtonElement;
  private readonly calGuideBtn: HTMLButtonElement;

  private readonly loadModal: HTMLDivElement;
  private readonly loadTabBtns: Map<string, HTMLButtonElement> = new Map();
  private readonly loadTabPanels: Map<string, HTMLDivElement> = new Map();
  private readonly progressBox: HTMLDivElement;
  private readonly progressText: HTMLSpanElement;
  private readonly progressFill: HTMLDivElement;
  private readonly loadErrorBox: HTMLDivElement;
  private readonly loadErrorMsg: HTMLDivElement;
  private readonly loadErrorColabBtn: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private readonly slotASub: HTMLSpanElement;
  private readonly slotBSub: HTMLSpanElement;
  private readonly swapArmsBtn: HTMLButtonElement;
  private readonly clearArmBBtn: HTMLButtonElement;
  private readonly providerSelect: HTMLSelectElement;
  private readonly apiKeyGroup: HTMLDivElement;
  private readonly apiKeyInput: HTMLInputElement;
  private readonly customUrlGroup: HTMLDivElement;
  private readonly customUrlInput: HTMLInputElement;
  private readonly rememberCheck: HTMLInputElement;

  private readonly exportModal: HTMLDivElement;
  private readonly exportTitleInput: HTMLInputElement;
  private readonly exportHudCheck: HTMLInputElement;
  private readonly exportCropCheck: HTMLInputElement;
  private readonly exportStartInput: HTMLInputElement;
  private readonly exportEndInput: HTMLInputElement;
  private readonly exportCodecLabel: HTMLSpanElement;
  private readonly exportRecordBtn: HTMLButtonElement;
  private readonly exportStopBtn: HTMLButtonElement;
  private readonly exportCancelBtn: HTMLButtonElement;
  private readonly exportStatus: HTMLSpanElement;

  private readonly windowDropOverlay: HTMLDivElement;
  private readonly webglFallback: HTMLDivElement;

  private readonly wizardBtn: HTMLButtonElement;
  private readonly wizardDrawer: HTMLElement;
  private readonly wizardCitySelect: HTMLSelectElement;
  private readonly wizardSizeRange: HTMLInputElement;
  private readonly wizardSizeLabel: HTMLSpanElement;
  private readonly wizardBboxReadout: HTMLDivElement;
  private readonly wizardAreaBadge: HTMLSpanElement;
  private readonly wizardNameInput: HTMLInputElement;
  private readonly wizardDurationSelect: HTMLSelectElement;
  private readonly wizardStepSelect: HTMLSelectElement;
  private readonly wizardDemandSelect: HTMLSelectElement;
  private readonly wizardVehicleChecks: Map<WizardVehicleClass, HTMLInputElement> = new Map();
  private readonly wizardAbCheck: HTMLInputElement;
  private readonly wizardLockCheck: HTMLInputElement;
  private readonly wizardCliPreview: HTMLDivElement;

  private currentTheme: ThemeId = 'paper';
  private simBounds: { start: number; end: number } = { start: 0, end: 180 };
  private labelA = 'Setup A';
  private labelB = 'Setup B';
  private supportedMime: string | null = null;
  private isExportOpen = false;
  private isRecording = false;
  private isPlaying = true;
  private isLoadOpen = false;
  private isInspectorOpen = false;
  private isWizardOpen = false;
  private lastFocusedEl: HTMLElement | null = null;

  constructor(root: HTMLElement, cb: AppShellCallbacks, initialCodec: string | null) {
    this.root = root;
    this.cb = cb;
    this.supportedMime = initialCodec;

    // Polite ARIA live announcer for screen readers
    this.liveRegion = el('div', 'sr-only');
    this.liveRegion.setAttribute('aria-live', 'polite');

    // Full-bleed viewport & map container
    const viewport = el('div', 'viewport');
    this.mapContainer = el('div', 'map-container');
    this.mapContainer.setAttribute('role', 'region');
    this.mapContainer.setAttribute('aria-label', '3D SUMO traffic simulation canvas');
    viewport.appendChild(this.mapContainer);

    // Top-Left brand + active scenario + dynamic Setup A / Setup B toggle
    const hudTopLeft = el('div', 'hud-top-left');
    const brandBar = el('div', 'brand-bar float-surface');
    const brandMark = el('div', 'brand-mark');
    const logo = el('div', 'brand-logo');
    logo.appendChild(
      makeSvg(
        18,
        [
          'M7.2 9.9a4.3 4.3 0 1 0 0 8.6a4.3 4.3 0 1 0 0-8.6z',
          'M16.8 9.9a4.3 4.3 0 1 0 0 8.6a4.3 4.3 0 1 0 0-8.6z',
          'M11.5 14.0Q12 13.3 12.5 14.0',
          'M2.9 13.6L4.1 6.8C4.25 6.0 5.0 6.0 5.1 6.7',
          'M21.1 13.6L19.9 6.8C19.75 6.0 19.0 6.0 18.9 6.7',
        ],
        1.75
      )
    );
    logo.setAttribute('aria-hidden', 'true');
    const h1 = el('h1', 'brand-title', 'SUMO Lens');
    brandMark.append(logo, h1);

    const scenarioMeta = el('div', 'scenario-meta');
    this.scenarioNameEl = el('span', 'scenario-name', 'Zurich, Switzerland');
    this.scenarioSubEl = el('span', 'scenario-sub', 'Loading real OSM run…');
    scenarioMeta.append(this.scenarioNameEl, this.scenarioSubEl);

    this.variantGroup = el('div', 'segmented');
    this.variantGroup.setAttribute('role', 'group');
    this.variantGroup.setAttribute('aria-label', 'Scenario comparison switch');
    this.btnBaseline = el('button', 'segmented-btn', 'Setup A');
    this.btnBaseline.id = 'btn-variant-baseline';
    this.btnBaseline.type = 'button';
    this.btnBaseline.setAttribute('aria-pressed', 'true');
    this.btnBaseline.addEventListener('click', () => this.cb.onSelectVariant('baseline'));

    this.btnIntervention = el('button', 'segmented-btn', 'Setup B');
    this.btnIntervention.id = 'btn-variant-intervention';
    this.btnIntervention.type = 'button';
    this.btnIntervention.setAttribute('aria-pressed', 'false');
    this.btnIntervention.addEventListener('click', () => this.cb.onSelectVariant('intervention'));
    this.variantGroup.append(this.btnBaseline, this.btnIntervention);

    brandBar.append(brandMark, scenarioMeta, this.variantGroup);

    // Compact live KPI pill (click to open details drawer)
    this.liveKpiStrip = el('button', 'live-kpi-strip float-surface');
    this.liveKpiStrip.id = 'btn-live-kpi';
    this.liveKpiStrip.type = 'button';
    this.liveKpiStrip.setAttribute('aria-expanded', 'false');
    this.liveKpiStrip.title = 'Open KPI details (I)';
    this.liveKpiStrip.addEventListener('click', () => this.toggleInspector());
    this.liveKpiText = el('span', 'mono', 'SMS — · Halted — · Delay —');
    this.deltaPill = el('div');
    this.deltaPill.style.display = 'inline-flex';
    this.deltaPill.style.alignItems = 'center';
    this.deltaPill.style.gap = '6px';
    this.deltaPill.hidden = true;
    this.liveKpiStrip.append(this.liveKpiText, this.deltaPill);

    hudTopLeft.append(brandBar, this.liveKpiStrip);

    // Top-Right Compact Tools Pill (3 clean actions)
    const hudTopRight = el('div', 'hud-top-right');
    const actionBar = el('div', 'action-bar float-surface');

    const loadBtn = el('button', 'btn btn-outline', 'Load');
    loadBtn.id = 'btn-load-data';
    loadBtn.type = 'button';
    loadBtn.title = 'Load or compare SUMO runs (L)';
    loadBtn.prepend(makeSvg(14, ['M12 3v12', 'm7 10 5 5 5-5', 'M5 21h14']));
    loadBtn.addEventListener('click', () => this.openLoadModal('files'));

    this.wizardBtn = el('button', 'btn btn-outline', 'OSM Wizard');
    this.wizardBtn.id = 'btn-osm-wizard';
    this.wizardBtn.type = 'button';
    this.wizardBtn.title = 'Select area on OSM (W)';
    this.wizardBtn.setAttribute('aria-expanded', 'false');
    this.wizardBtn.prepend(makeSvg(14, ['M3 7l6-3 6 3 6-3v13l-6 3-6-3-6 3V7z', 'M9 4v13', 'M15 7v13']));
    this.wizardBtn.addEventListener('click', () => this.toggleWizard());

    const exportBtn = el('button', 'btn btn-primary', 'Export');
    exportBtn.id = 'btn-export-clip';
    exportBtn.type = 'button';
    exportBtn.title = 'Export video clip or PNG (E)';
    exportBtn.prepend(makeSvg(14, ['M15 10l4.5-2.5v9L15 14', 'M4 6h11v12H4z']));
    exportBtn.addEventListener('click', () => this.openExportModal());

    actionBar.append(loadBtn, this.wizardBtn, exportBtn);
    hudTopRight.appendChild(actionBar);

    // Status Notice Banner
    this.noticeBanner = el('div', 'notice-banner float-surface');
    this.noticeBanner.setAttribute('role', 'status');
    this.noticeBanner.hidden = true;
    this.noticeText = el('span');
    const noticeClose = el('button', 'btn btn-icon', '×');
    noticeClose.type = 'button';
    noticeClose.setAttribute('aria-label', 'Dismiss notice');
    noticeClose.addEventListener('click', () => {
      this.noticeBanner.hidden = true;
    });
    this.noticeBanner.append(this.noticeText, noticeClose);

    // Compact Legend Strip
    this.legendStrip = el('div', 'legend-strip float-surface');
    this.legendSpeedRow = el('div');
    this.legendSpeedRow.style.display = 'inline-flex';
    this.legendSpeedRow.style.alignItems = 'center';
    this.legendSpeedRow.style.gap = '7px';
    const lblStop = el('span', 'mono', '0');
    this.legendSpeedBar = el('div', 'speed-gradient-bar');
    this.legendSpeedBar.setAttribute('role', 'img');
    this.legendSpeedBar.setAttribute('aria-label', 'Speed scale from halted (0) to free-flow');
    const lblFree = el('span', 'mono', 'Free-flow');
    this.legendSpeedRow.append(lblStop, this.legendSpeedBar, lblFree);

    this.legendTypeRow = el('div', 'class-dots');
    this.legendTypeRow.style.display = 'none';

    this.legendCalRow = el('div');
    this.legendCalRow.style.display = 'none';
    this.legendCalRow.style.alignItems = 'center';
    this.legendCalRow.style.gap = '7px';
    this.legendCalRow.style.flexWrap = 'wrap';
    this.legendCalLeft = el('span', 'mono', 'Sim Slower (-15)');
    this.legendCalBarWrap = el('div', 'cal-bar-wrap');
    this.legendCalBar = el('div', 'speed-gradient-bar');
    this.legendCalBar.setAttribute('role', 'img');
    this.legendCalBar.setAttribute('aria-label', 'Road speed and calibration legend bar');
    this.legendCalTick = el('div', 'cal-bar-tick');
    this.legendCalBarWrap.append(this.legendCalBar, this.legendCalTick);
    this.legendCalRight = el('span', 'mono', 'Sim Faster (+15)');
    this.legendCalClosureSwatch = el('span', 'swatch-sq');
    this.legendCalClosureLbl = el('span', 'mono', 'Closed');
    this.legendCalNoDataSwatch = el('span', 'swatch-sq');
    this.legendCalNote = el('span', 'mono', 'No data (<50%)');
    this.legendCalNote.style.color = 'var(--text-secondary)';
    this.legendCalRow.append(
      this.legendCalLeft,
      this.legendCalBarWrap,
      this.legendCalRight,
      this.legendCalClosureSwatch,
      this.legendCalClosureLbl,
      this.legendCalNoDataSwatch,
      this.legendCalNote
    );

    this.legendStrip.append(this.legendSpeedRow, this.legendTypeRow, this.legendCalRow);

    this.laneTooltip = el('div', 'lane-tooltip float-surface mono');
    this.laneTooltip.id = 'lane-provenance-tooltip';
    this.laneTooltip.setAttribute('role', 'tooltip');
    this.laneTooltip.hidden = true;

    // Compact Attribution Pill
    this.attributionPill = el('div', 'attribution-pill float-surface');
    const ofmLink = el('a', undefined, 'OpenFreeMap');
    ofmLink.href = 'https://openfreemap.org';
    ofmLink.target = '_blank';
    ofmLink.rel = 'noopener noreferrer';
    const osmLink = el('a', undefined, '© OSM');
    osmLink.href = 'https://www.openstreetmap.org/copyright';
    osmLink.target = '_blank';
    osmLink.rel = 'noopener noreferrer';
    this.attributionPill.append(ofmLink, document.createTextNode(' · '), osmLink);

    // Bottom Playback Scrubber Capsule
    const hudBottom = el('div', 'hud-bottom float-surface');
    const stepBackBtn = el('button', 'btn btn-icon');
    stepBackBtn.type = 'button';
    stepBackBtn.setAttribute('aria-label', 'Step backward');
    stepBackBtn.appendChild(makeSvg(15, ['M19 20L9 12l10-8v16z', 'M5 19V5']));
    stepBackBtn.addEventListener('click', () => this.cb.onStep(-1));

    this.playBtn = el('button', 'btn btn-primary btn-icon');
    this.playBtn.id = 'btn-play-pause';
    this.playBtn.type = 'button';
    this.playBtn.setAttribute('aria-label', 'Pause simulation');
    this.playBtn.appendChild(makeSvg(15, ['M7 5h3v14H7z', 'M14 5h3v14h-3z']));
    this.playBtn.addEventListener('click', () => this.cb.onTogglePlay());

    const stepFwdBtn = el('button', 'btn btn-icon');
    stepFwdBtn.type = 'button';
    stepFwdBtn.setAttribute('aria-label', 'Step forward');
    stepFwdBtn.appendChild(makeSvg(15, ['M5 4l10 8-10 8V4z', 'M19 5v14']));
    stepFwdBtn.addEventListener('click', () => this.cb.onStep(1));

    const scrubberWrap = el('div', 'scrubber-wrap');
    this.scrubber = el('input', 'scrubber-range');
    this.scrubber.id = 'timeline-scrubber';
    this.scrubber.type = 'range';
    this.scrubber.min = '0';
    this.scrubber.max = '120';
    this.scrubber.step = '0.1';
    this.scrubber.value = '0';
    this.scrubber.setAttribute('aria-label', 'Simulation timeline');
    this.scrubber.addEventListener('input', () => this.cb.onScrub(Number(this.scrubber.value)));
    const scrubMeta = el('div', 'scrubber-meta mono');
    this.scrubberStart = el('span', undefined, '00:00');
    this.scrubberEnd = el('span', undefined, '03:00');
    scrubMeta.append(this.scrubberStart, this.scrubberEnd);
    scrubberWrap.append(this.scrubber, scrubMeta);

    this.clockEl = el('span', 'clock-readout mono', '00:00.0');

    this.speedSelect = el('select', 'select-compact mono');
    this.speedSelect.id = 'select-speed';
    this.speedSelect.setAttribute('aria-label', 'Playback speed multiplier');
    for (const r of [0.5, 1, 2, 4, 8]) {
      const opt = el('option', undefined, `${r}×`);
      opt.value = String(r);
      if (r === 1) opt.selected = true;
      this.speedSelect.appendChild(opt);
    }
    this.speedSelect.addEventListener('change', () => this.cb.onSpeedChange(Number(this.speedSelect.value)));

    const colorGroup = el('div', 'segmented');
    colorGroup.setAttribute('role', 'group');
    colorGroup.setAttribute('aria-label', 'Vehicle color encoding');
    this.btnColorSpeed = el('button', 'segmented-btn', 'Speed');
    this.btnColorSpeed.type = 'button';
    this.btnColorSpeed.setAttribute('aria-pressed', 'true');
    this.btnColorSpeed.addEventListener('click', () => this.cb.onColorModeChange('speed'));
    this.btnColorType = el('button', 'segmented-btn', 'Class');
    this.btnColorType.type = 'button';
    this.btnColorType.setAttribute('aria-pressed', 'false');
    this.btnColorType.addEventListener('click', () => this.cb.onColorModeChange('type'));
    colorGroup.append(this.btnColorSpeed, this.btnColorType);

    hudBottom.append(
      stepBackBtn,
      this.playBtn,
      stepFwdBtn,
      scrubberWrap,
      this.clockEl,
      this.speedSelect,
      el('div', 'divider-v'),
      colorGroup
    );

    // Bottom-Right Spatial Layers, View & Camera Widget Stack
    const geControls = el('div', 'ge-controls');
    const stylePillBtn = (btn: HTMLButtonElement) => {
      btn.style.width = 'auto';
      btn.style.padding = '0 8px';
      btn.style.fontSize = '10px';
      btn.style.fontWeight = '600';
      btn.style.whiteSpace = 'nowrap';
    };

    // Road segment coloring pill (co-located with spatial map layers)
    const roadPill = el('div', 'ge-pill float-surface');
    this.roadColorSelect = el('select', 'ge-select');
    this.roadColorSelect.id = 'select-road-color';
    this.roadColorSelect.setAttribute('aria-label', 'Road segment coloring');
    for (const [val, label] of [
      ['neutral', 'Roads: Asphalt'],
      ['sim-speed', 'Roads: Sim Flow'],
      ['tomtom-speed', 'Roads: TomTom'],
      ['calibration-error', 'Roads: Sim−Obs'],
    ] as [RoadColorMode, string][]) {
      const opt = el('option', undefined, label);
      opt.value = val;
      if (val === 'neutral') opt.selected = true;
      this.roadColorSelect.appendChild(opt);
    }
    this.roadColorSelect.addEventListener('change', () => {
      this.cb.onRoadColorModeChange(this.roadColorSelect.value as RoadColorMode);
    });
    roadPill.appendChild(this.roadColorSelect);

    // 1. Dimension pill (3D | 2D)
    const dimPill = el('div', 'ge-pill float-surface');
    dimPill.setAttribute('role', 'group');
    dimPill.setAttribute('aria-label', 'View dimension');
    for (const [dim, label, title] of [
      ['3d', '3D', '3D perspective'],
      ['2d', '2D', 'Top-down 2D plan'],
    ] as ['3d' | '2d', string, string][]) {
      const b = el('button', 'ge-btn', label);
      b.id = `btn-dim-${dim}`;
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('aria-pressed', dim === '3d' ? 'true' : 'false');
      stylePillBtn(b);
      b.addEventListener('click', () => this.cb.onSelectDimension(dim));
      this.dimBtns.set(dim, b);
      dimPill.appendChild(b);
    }

    // 2. Map Layer pill (Paper | Slate | Blueprint | Google | Sat)
    const stylePill = el('div', 'ge-pill float-surface');
    stylePill.setAttribute('role', 'group');
    stylePill.setAttribute('aria-label', 'Map layer');
    for (const [layer, id, label, title] of [
      ['paper', 'btn-theme-paper', 'Paper', 'Paper 3D (light)'],
      ['slate', 'btn-theme-slate', 'Slate', 'Slate 3D (dark)'],
      ['blueprint', 'btn-theme-blueprint', 'Blueprint', 'Blueprint 3D (offline)'],
      ['gmaps', 'btn-layer-gmaps', 'Google', 'Google Maps (2D)'],
      ['satellite', 'btn-layer-satellite', 'Sat', 'Google Satellite (2D)'],
    ] as [MapLayerId, string, string, string][]) {
      const b = el('button', 'ge-btn', label);
      b.id = id;
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('aria-pressed', layer === 'paper' ? 'true' : 'false');
      stylePillBtn(b);
      b.addEventListener('click', () => this.cb.onSelectMapLayer(layer));
      this.mapLayerBtns.set(layer, b);
      stylePill.appendChild(b);
    }

    // 3. Camera pill (Street | Orbit | Follow | Reset)
    const camPill = el('div', 'ge-pill float-surface');
    camPill.setAttribute('role', 'group');
    camPill.setAttribute('aria-label', 'Camera view');

    const streetBtn = el('button', 'ge-btn', 'Street');
    streetBtn.id = 'btn-cam-street';
    streetBtn.type = 'button';
    streetBtn.title = 'Street level';
    streetBtn.setAttribute('aria-label', 'Street level');
    streetBtn.setAttribute('aria-pressed', 'false');
    stylePillBtn(streetBtn);
    streetBtn.addEventListener('click', () => this.cb.onCameraPreset('street'));
    this.presetBtns.set('street', streetBtn);

    const orbitBtn = el('button', 'ge-btn', 'Orbit');
    orbitBtn.id = 'btn-cam-orbit';
    orbitBtn.type = 'button';
    orbitBtn.title = 'Auto orbit';
    orbitBtn.setAttribute('aria-label', 'Auto orbit');
    orbitBtn.setAttribute('aria-pressed', 'false');
    stylePillBtn(orbitBtn);
    orbitBtn.addEventListener('click', () => this.cb.onCameraPreset('orbit'));
    this.presetBtns.set('orbit', orbitBtn);

    this.followBtn = el('button', 'ge-btn', 'Follow');
    this.followBtn.id = 'btn-cam-follow';
    this.followBtn.type = 'button';
    this.followBtn.title = 'Follow random vehicle (F)';
    this.followBtn.setAttribute('aria-label', 'Follow random vehicle (F)');
    this.followBtn.setAttribute('aria-pressed', 'false');
    stylePillBtn(this.followBtn);
    this.followBtn.addEventListener('click', () => this.cb.onToggleFollow());

    const resetCamBtn = el('button', 'ge-btn', 'Reset');
    resetCamBtn.id = 'btn-cam-reset';
    resetCamBtn.type = 'button';
    resetCamBtn.title = 'Reset view (R)';
    resetCamBtn.setAttribute('aria-label', 'Reset camera view');
    stylePillBtn(resetCamBtn);
    resetCamBtn.addEventListener('click', () => this.cb.onResetCamera());

    camPill.append(streetBtn, orbitBtn, this.followBtn, resetCamBtn);

    geControls.append(roadPill, dimPill, stylePill, camPill);

    // Collapsible Right KPI Details Drawer (opened by clicking live KPI pill or pressing I)
    this.inspectorDrawer = el('aside', 'inspector-drawer float-surface');
    this.inspectorDrawer.id = 'inspector-drawer';
    this.inspectorDrawer.setAttribute('aria-label', 'KPI details');
    this.inspectorDrawer.hidden = true;

    const drawerHeader = el('div', 'drawer-header');
    drawerHeader.appendChild(el('h2', 'drawer-title', 'KPI Details'));
    const drawerClose = el('button', 'btn btn-icon', '×');
    drawerClose.type = 'button';
    drawerClose.setAttribute('aria-label', 'Close KPI details');
    drawerClose.addEventListener('click', () => this.toggleInspector(false));
    drawerHeader.appendChild(drawerClose);

    const drawerBody = el('div', 'drawer-body');
    this.provenanceBadge = el('div', 'provenance-badge', '1 seed · no CI');

    const kpiGrid = el('div', 'kpi-grid');
    const makeKpiCell = (label: string) => {
      const cell = el('div', 'kpi-cell');
      cell.appendChild(el('span', 'kpi-label', label));
      const val = el('div', 'kpi-val mono', '—');
      const sub = el('div', 'kpi-sub mono', '');
      cell.append(val, sub);
      kpiGrid.appendChild(cell);
      return { val, sub };
    };
    const sms = makeKpiCell('Space-Mean Speed');
    this.kpiSmsVal = sms.val;
    this.kpiSmsSub = sms.sub;
    const halted = makeKpiCell('Halted Share');
    this.kpiHaltedVal = halted.val;
    this.kpiHaltedSub = halted.sub;
    const delay = makeKpiCell('Mean Delay');
    this.kpiDelayVal = delay.val;
    this.kpiBtiSub = delay.sub;
    const peak = makeKpiCell('Peak Active');
    this.kpiPeakVal = peak.val;
    this.kpiUniqueSub = peak.sub;

    const haltGroup = el('div', 'field-group');
    const haltLbl = el('label', 'field-label', 'Halting Threshold');
    haltLbl.htmlFor = 'select-halting';
    this.haltingSelect = el('select', 'select-compact mono');
    this.haltingSelect.id = 'select-halting';
    for (const [val, txt] of [
      ['0.1', 'SUMO (< 0.1 m/s)'],
      ['1.4', 'HCM (< 1.4 m/s)'],
    ]) {
      const o = el('option', undefined, txt);
      o.value = val;
      this.haltingSelect.appendChild(o);
    }
    this.haltingSelect.addEventListener('change', () => {
      this.cb.onHaltingThresholdChange(Number(this.haltingSelect.value));
    });
    haltGroup.append(haltLbl, this.haltingSelect);

    this.compareSection = el('div');
    this.compareSection.appendChild(el('h3', 'section-label', 'A/B Experiment Scorecard (B vs. A)'));
    const cmpTable = el('table', 'compare-table mono');
    const thead = el('thead');
    const hRow = el('tr');
    hRow.appendChild(el('th', undefined, 'Metric'));
    this.compareColA = el('th', undefined, 'Control (A)');
    this.compareColB = el('th', undefined, 'Exp (B)');
    hRow.append(this.compareColA, this.compareColB, el('th', undefined, 'Δ'));
    thead.appendChild(hRow);
    this.compareBody = el('tbody');
    cmpTable.append(thead, this.compareBody);
    this.compareGuardrails = el('div', 'kpi-sub mono');
    this.compareGuardrails.style.marginTop = '8px';
    this.compareGuardrails.style.display = 'flex';
    this.compareGuardrails.style.flexDirection = 'column';
    this.compareGuardrails.style.gap = '3px';
    this.compareSection.append(cmpTable, this.compareGuardrails);

    const calSection = el('div');
    calSection.appendChild(el('h3', 'section-label', 'Calibration (TomTom vs. SUMO)'));
    this.calDl = el('dl', 'cal-dl mono');
    const makeCalRow = (k: string) => {
      const row = el('div', 'cal-dl-row');
      row.appendChild(el('dt', undefined, k));
      const v = el('dd', undefined, '—');
      row.appendChild(v);
      this.calDl.appendChild(row);
      return v;
    };
    this.calSource = makeCalRow('Source / Split');
    this.calCoverage = makeCalRow('Coverage');
    this.calRmseMape = makeCalRow('RMSE / WAPE');
    this.calP50P90 = makeCalRow('P50 / P90 Err');
    this.calBias = makeCalRow('Bias (P50)');
    this.calMeanSpeed = makeCalRow('Mean Obs / Sim');
    this.calConfidence = makeCalRow('Confidence');
    this.calRegime = makeCalRow('Regimes / Drift');

    this.calStatusNote = el('div', 'kpi-sub mono', 'Hover or click a colored road lane for per-segment provenance.');
    this.calStatusNote.setAttribute('aria-live', 'polite');
    this.calStatusNote.style.marginTop = '5px';

    const calActions = el('div', 'cal-actions');
    this.calFetchBtn = el('button', 'btn btn-outline', 'Query TomTom API (≤16)');
    this.calFetchBtn.id = 'btn-cal-fetch-live';
    this.calFetchBtn.type = 'button';
    this.calFetchBtn.title = 'Requests up to 16 corridor flow segments from TomTom API';
    this.calFetchBtn.hidden = true;
    this.calFetchBtn.addEventListener('click', () => this.cb.onFetchLiveTomTom());

    this.calRetryBtn = el('button', 'btn btn-outline', 'Retry');
    this.calRetryBtn.id = 'btn-cal-retry';
    this.calRetryBtn.type = 'button';
    this.calRetryBtn.hidden = true;
    this.calRetryBtn.addEventListener('click', () => this.cb.onFetchLiveTomTom());

    this.calGuideBtn = el('button', 'btn btn-outline', 'Calibration Guide');
    this.calGuideBtn.id = 'btn-cal-guide';
    this.calGuideBtn.type = 'button';
    this.calGuideBtn.hidden = true;
    this.calGuideBtn.addEventListener('click', () => this.cb.onOpenHeavyRuns());

    calActions.append(this.calFetchBtn, this.calRetryBtn, this.calGuideBtn);
    calSection.append(this.calDl, this.calStatusNote, calActions);

    const diagSection = el('div');
    diagSection.appendChild(el('h3', 'section-label', 'Diagnostics'));
    const makeDiagRow = (k: string) => {
      const r = el('div', 'diag-row mono');
      r.appendChild(el('span', undefined, k));
      const v = el('span', undefined, '—');
      r.appendChild(v);
      diagSection.appendChild(r);
      return v;
    };
    this.diagCoord = makeDiagRow('Coords');
    this.diagLod = makeDiagRow('LOD');
    this.diagFrameMs = makeDiagRow('P95 Frame');
    this.diagTeleports = makeDiagRow('Teleports');

    drawerBody.append(this.provenanceBadge, kpiGrid, haltGroup, this.compareSection, calSection, diagSection);
    this.inspectorDrawer.append(drawerHeader, drawerBody);

    // Build Load Data Modal
    this.loadModal = el('div', 'modal-backdrop');
    this.loadModal.id = 'modal-load-data';
    this.loadModal.setAttribute('role', 'dialog');
    this.loadModal.setAttribute('aria-modal', 'true');
    this.loadModal.setAttribute('aria-label', 'Load SUMO data');
    this.loadModal.hidden = true;
    this.loadModal.addEventListener('click', (e) => {
      if (e.target === this.loadModal) this.closeModals();
    });

    const loadCard = el('div', 'modal-card');
    const loadHdr = el('div', 'modal-header');
    const loadTitleGrp = el('div', 'modal-title-group');
    loadTitleGrp.append(
      el('h2', 'modal-title', 'Load Simulation Data'),
      el('span', 'trust-badge', 'Sim Files Local · Zero Upload')
    );
    const loadClose = el('button', 'btn btn-icon', '×');
    loadClose.type = 'button';
    loadClose.setAttribute('aria-label', 'Close load dialog');
    loadClose.addEventListener('click', () => this.closeModals());
    loadHdr.append(loadTitleGrp, loadClose);

    const loadTabs = el('div', 'tab-bar');
    loadTabs.setAttribute('role', 'tablist');
    for (const [id, label] of [
      ['files', 'Files & Demos'],
      ['heavy', 'Heavy Runs (CLI & Colab)'],
      ['basemap', 'Map Style'],
    ]) {
      const tb = el('button', 'tab-btn', label);
      tb.type = 'button';
      tb.setAttribute('role', 'tab');
      tb.setAttribute('aria-selected', id === 'files' ? 'true' : 'false');
      tb.addEventListener('click', () => this.switchLoadTab(id));
      this.loadTabBtns.set(id, tb);
      loadTabs.appendChild(tb);
    }

    const loadBody = el('div', 'modal-body');

    // Tab 1: Files & Samples (2 real samples only + Setup A / Setup B slots)
    const tabFiles = el('div');
    tabFiles.style.display = 'flex';
    tabFiles.style.flexDirection = 'column';
    tabFiles.style.gap = '12px';

    const dropzone = el('div', 'dropzone');
    dropzone.append(
      makeSvg(24, ['M12 16V4', 'm7 9 5-5 5 5', 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2'], 1.7),
      el('p', 'dropzone-title', 'Drop 1–2 .sumoviz or .net.xml + .fcd.xml'),
      el(
        'p',
        'dropzone-hint',
        'Simulation files stay local in browser memory (map tiles & optional TomTom queries use viewport coordinates).'
      )
    );
    this.fileInput = el('input');
    this.fileInput.type = 'file';
    this.fileInput.multiple = true;
    this.fileInput.accept = '.sumoviz,.gz,.xml';
    this.fileInput.hidden = true;
    this.fileInput.addEventListener('change', () => {
      if (this.fileInput.files && this.fileInput.files.length > 0) {
        this.cb.onFilesSelected(Array.from(this.fileInput.files));
      }
      this.fileInput.value = '';
    });
    const browseBtn = el('button', 'btn btn-primary', 'Browse Files');
    browseBtn.type = 'button';
    browseBtn.addEventListener('click', () => this.fileInput.click());
    dropzone.append(browseBtn, this.fileInput);

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      if (e.dataTransfer?.files.length) {
        this.cb.onFilesSelected(Array.from(e.dataTransfer.files));
      }
    });

    // Dedicated Control (Arm A) / Experiment (Arm B) A/B pickers
    const slotsGrid = el('div', 'compare-slots');
    const makeSlotCard = (slot: 'A' | 'B', title: string, defaultSub: string) => {
      const card = el('div', 'slot-card');
      const sub = el('span', 'slot-card-sub mono', defaultSub);
      const input = el('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '.sumoviz,.gz,.xml';
      input.hidden = true;
      input.addEventListener('change', () => {
        if (input.files && input.files.length > 0) {
          this.cb.onFileSlotSelected(slot, Array.from(input.files));
        }
        input.value = '';
      });
      const btn = el('button', 'btn btn-outline', slot === 'A' ? 'Load Control (A)' : 'Load Experiment (B)');
      btn.id = `btn-slot-${slot.toLowerCase()}`;
      btn.type = 'button';
      btn.addEventListener('click', () => input.click());
      card.append(el('span', 'slot-card-title', title), sub, btn, input);
      return { card, sub };
    };
    const slotA = makeSlotCard('A', 'Control (Arm A)', 'Any .sumoviz or .net + .fcd');
    const slotB = makeSlotCard('B', 'Experiment (Arm B)', 'Optional comparison run');
    this.slotASub = slotA.sub;
    this.slotBSub = slotB.sub;
    slotsGrid.append(slotA.card, slotB.card);

    const armActions = el('div');
    armActions.style.display = 'flex';
    armActions.style.gap = '8px';
    armActions.style.justifyContent = 'flex-end';
    this.swapArmsBtn = el('button', 'btn btn-outline', 'Swap A ↔ B');
    this.swapArmsBtn.id = 'btn-swap-arms';
    this.swapArmsBtn.type = 'button';
    this.swapArmsBtn.disabled = true;
    this.swapArmsBtn.addEventListener('click', () => this.cb.onSwapArms());
    this.clearArmBBtn = el('button', 'btn btn-outline', 'Clear B');
    this.clearArmBBtn.id = 'btn-clear-arm-b';
    this.clearArmBBtn.type = 'button';
    this.clearArmBBtn.disabled = true;
    this.clearArmBBtn.addEventListener('click', () => this.cb.onClearArmB());
    armActions.append(this.swapArmsBtn, this.clearArmBBtn);

    this.progressBox = el('div', 'progress-box');
    this.progressBox.hidden = true;
    const progRow = el('div');
    progRow.style.display = 'flex';
    progRow.style.justifyContent = 'space-between';
    progRow.style.alignItems = 'center';
    this.progressText = el('span', 'mono', 'Loading…');
    this.progressText.style.fontSize = '11px';
    const cancelLoadBtn = el('button', 'btn btn-outline', 'Cancel');
    cancelLoadBtn.type = 'button';
    cancelLoadBtn.addEventListener('click', () => this.cb.onCancelLoad());
    progRow.append(this.progressText, cancelLoadBtn);
    const track = el('div', 'progress-bar-track');
    this.progressFill = el('div', 'progress-bar-fill');
    track.appendChild(this.progressFill);
    this.progressBox.append(progRow, track);

    this.loadErrorBox = el('div', 'error-box');
    this.loadErrorBox.hidden = true;
    this.loadErrorMsg = el('div');
    this.loadErrorColabBtn = el('button', 'btn btn-outline', 'Open CLI & Colab');
    this.loadErrorColabBtn.type = 'button';
    this.loadErrorColabBtn.hidden = true;
    this.loadErrorColabBtn.addEventListener('click', () => this.switchLoadTab('heavy'));
    this.loadErrorBox.append(this.loadErrorMsg, this.loadErrorColabBtn);

    const demoHeader = el('h3', 'section-label', 'Samples');
    const demoGrid = el('div', 'demo-grid');

    const realNycCard = el('button', 'demo-card');
    realNycCard.id = 'btn-load-real-nyc';
    realNycCard.type = 'button';
    realNycCard.append(
      el('span', 'demo-card-title', 'Zurich, Switzerland (1h Peak · Real OSM A/B)'),
      el('span', 'demo-card-sub', '3,600s · 7.7K agents · 4.7M records · 12 real TLS')
    );
    realNycCard.addEventListener('click', () => {
      this.cb.onLoadRealNycSample();
    });

    const realSumoCard = el('button', 'demo-card');
    realSumoCard.id = 'btn-load-real-sumo';
    realSumoCard.type = 'button';
    realSumoCard.append(
      el('span', 'demo-card-title', '3×3 Grid (Real SUMO)'),
      el('span', 'demo-card-sub', '48 lanes · 120 vehicles · Blueprint 3D · 84 KB')
    );
    realSumoCard.addEventListener('click', () => {
      this.cb.onLoadRealSample();
    });
    demoGrid.append(realNycCard, realSumoCard);

    tabFiles.append(dropzone, slotsGrid, armActions, this.progressBox, this.loadErrorBox, demoHeader, demoGrid);
    this.loadTabPanels.set('files', tabFiles);

    // Tab 2: Heavy Runs (Local CLI for NDA + Google Colab + TomTom Calibration)
    const tabHeavy = el('div');
    tabHeavy.style.display = 'none';
    tabHeavy.style.flexDirection = 'column';
    tabHeavy.style.gap = '12px';

    const cliCmd = 'python3 tools/sumo_to_sumoviz.py --net osm.net.xml --fcd fcd.xml -o run.sumoviz --gzip';
    const cliCode = el('div', 'code-block', cliCmd);
    const copyCliBtn = el('button', 'btn btn-outline', 'Copy CLI Command');
    copyCliBtn.type = 'button';
    copyCliBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(cliCmd);
        this.showNotice('Copied local CLI command to clipboard.');
      } catch {
        this.showNotice('Select and copy the CLI command manually.');
      }
    });

    const calCmd =
      'TOMTOM_API_FREE=<key> python3 tools/sumo_osm_wizard.py --bbox=8.5345,47.3720,8.5455,47.3795 --ab-compare --calibrate-tomtom --eval-baseline --gzip -o zurich.sumoviz';
    const calCode = el('div', 'code-block', calCmd);
    const copyCalBtn = el('button', 'btn btn-outline', 'Copy Calibration Command');
    copyCalBtn.type = 'button';
    copyCalBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(calCmd);
        this.showNotice('Copied TomTom calibration command to clipboard.');
      } catch {
        this.showNotice('Select and copy the calibration command manually.');
      }
    });

    const colabLink = el('a', 'btn btn-primary', 'Open sumo_runner.ipynb in Google Colab');
    colabLink.href = 'https://colab.research.google.com/github/Safadiyazan/sumo-lens/blob/main/colab/sumo_runner.ipynb';
    colabLink.target = '_blank';
    colabLink.rel = 'noopener noreferrer';
    colabLink.style.textDecoration = 'none';
    colabLink.style.width = 'fit-content';

    tabHeavy.append(
      el('h3', 'section-label', 'Option A — Local Python CLI (NDA / City DOT Networks)'),
      el(
        'p',
        'dropzone-hint',
        'Keep confidential data completely offline. Streams multi-GB .fcd.xml files with zero external Python dependencies into a compact 17 B/record .sumoviz v1 binary bundle.'
      ),
      cliCode,
      copyCliBtn,
      el('h3', 'section-label', 'Option B — Free Google Colab Companion (Cloud SUMO + TraCI)'),
      el(
        'p',
        'dropzone-hint',
        'No local SUMO installed? Run heavy simulations and TraCI A/B sweeps inside Colab, then download baseline.sumoviz and intervention.sumoviz to inspect and record here.'
      ),
      colabLink,
      el('h3', 'section-label', 'Option C — TomTom Traffic Calibration (CLI & GitHub Actions)'),
      el(
        'p',
        'dropzone-hint',
        'Fit demand weights, speed overrides, and closures on a spatial training split and score on held-out lanes. Or trigger the "Calibrate Zurich Sample (TomTom)" GitHub Action (calibrate-zurich.yml) using secrets.TOMTOM_API_FREE.'
      ),
      calCode,
      copyCalBtn
    );
    this.loadTabPanels.set('heavy', tabHeavy);

    // Tab 3: Basemap Adapter (BYO Key with session-only default)
    const tabBasemap = el('div');
    tabBasemap.style.display = 'none';
    tabBasemap.style.flexDirection = 'column';
    tabBasemap.style.gap = '12px';

    const provGroup = el('div', 'field-group');
    const provLbl = el('label', 'field-label', 'Map Provider');
    provLbl.htmlFor = 'select-provider';
    this.providerSelect = el('select', 'text-input');
    this.providerSelect.id = 'select-provider';
    for (const [val, txt] of [
      ['osm-free', 'OpenFreeMap 3D (Default · Zero API Key)'],
      ['google-byo', 'Google Maps (BYO / Demo Key)'],
      ['mapbox-byo', 'Mapbox GL Style (BYO Public Token)'],
      ['custom-byo', 'Custom HTTPS Vector Style URL'],
    ]) {
      const o = el('option', undefined, txt);
      o.value = val;
      this.providerSelect.appendChild(o);
    }
    provGroup.append(provLbl, this.providerSelect);

    this.apiKeyGroup = el('div', 'field-group');
    const keyLbl = el('label', 'field-label', 'API Key / Public Token');
    keyLbl.htmlFor = 'input-api-key';
    this.apiKeyInput = el('input', 'text-input mono');
    this.apiKeyInput.id = 'input-api-key';
    this.apiKeyInput.type = 'password';
    this.apiKeyInput.autocomplete = 'off';
    this.apiKeyInput.placeholder = 'pk.eyJ…';
    this.apiKeyGroup.append(keyLbl, this.apiKeyInput);

    this.customUrlGroup = el('div', 'field-group');
    const urlLbl = el('label', 'field-label', 'Style JSON URL (HTTPS only)');
    urlLbl.htmlFor = 'input-style-url';
    this.customUrlInput = el('input', 'text-input mono');
    this.customUrlInput.id = 'input-style-url';
    this.customUrlInput.type = 'url';
    this.customUrlInput.placeholder = 'https://example.com/style.json';
    this.customUrlGroup.append(urlLbl, this.customUrlInput);

    const remRow = el('label', 'checkbox-row');
    this.rememberCheck = el('input');
    this.rememberCheck.type = 'checkbox';
    remRow.append(this.rememberCheck, document.createTextNode('Remember on this device (HTTPS/localhost only; defaults to session-only)'));

    const privacyNote = el(
      'p',
      'dropzone-hint',
      'Privacy note: When using external map tiles, your browser fetches tiles for the visible viewport coordinates. Use Blueprint 3D mode for zero network egress.'
    );

    const adapterBtns = el('div');
    adapterBtns.style.display = 'flex';
    adapterBtns.style.gap = '8px';
    const applyAdapterBtn = el('button', 'btn btn-primary', 'Apply Adapter');
    applyAdapterBtn.type = 'button';
    applyAdapterBtn.addEventListener('click', () => {
      this.cb.onSaveBasemapConfig({
        provider: this.providerSelect.value as BasemapProvider,
        apiKey: this.apiKeyInput.value.trim() || undefined,
        customStyleUrl: this.customUrlInput.value.trim() || undefined,
        rememberOnDevice: this.rememberCheck.checked,
      });
      this.closeModals();
    });
    const clearKeyBtn = el('button', 'btn btn-danger', 'Clear Key');
    clearKeyBtn.type = 'button';
    clearKeyBtn.addEventListener('click', () => {
      this.apiKeyInput.value = '';
      this.customUrlInput.value = '';
      this.providerSelect.value = 'osm-free';
      this.rememberCheck.checked = false;
      this.syncAdapterFields();
      this.cb.onClearByoKey();
    });
    adapterBtns.append(applyAdapterBtn, clearKeyBtn);

    this.providerSelect.addEventListener('change', () => this.syncAdapterFields());
    this.syncAdapterFields();
    tabBasemap.append(provGroup, this.apiKeyGroup, this.customUrlGroup, remRow, privacyNote, adapterBtns);
    this.loadTabPanels.set('basemap', tabBasemap);

    loadBody.append(tabFiles, tabHeavy, tabBasemap);
    loadCard.append(loadHdr, loadTabs, loadBody);
    this.loadModal.appendChild(loadCard);

    // Export Clip Studio Modal
    this.exportModal = el('div', 'modal-backdrop');
    this.exportModal.id = 'modal-export-clip';
    this.exportModal.setAttribute('role', 'dialog');
    this.exportModal.setAttribute('aria-modal', 'true');
    this.exportModal.setAttribute('aria-label', 'Export presentation clip or snapshot');
    this.exportModal.hidden = true;
    this.exportModal.addEventListener('click', (e) => {
      if (e.target === this.exportModal && !this.isRecording) this.closeModals();
    });

    const expCard = el('div', 'modal-card');
    const expHdr = el('div', 'modal-header');
    const expTitleGrp = el('div', 'modal-title-group');
    this.exportCodecLabel = el('span', 'trust-badge mono', this.describeCodec(initialCodec));
    expTitleGrp.append(el('h2', 'modal-title', 'Export Clip Studio'), this.exportCodecLabel);
    const expClose = el('button', 'btn btn-icon', '×');
    expClose.type = 'button';
    expClose.setAttribute('aria-label', 'Close export studio');
    expClose.addEventListener('click', () => {
      if (!this.isRecording) this.closeModals();
    });
    expHdr.append(expTitleGrp, expClose);

    const expBody = el('div', 'modal-body');
    const previewWrap = el('div', 'export-preview-wrap');
    this.exportPreviewCanvas = el('canvas', 'export-preview-canvas');
    this.exportPreviewCanvas.width = 640;
    this.exportPreviewCanvas.height = 360;
    previewWrap.appendChild(this.exportPreviewCanvas);

    const titleGroup = el('div', 'field-group');
    const titleLbl = el('label', 'field-label', 'Title');
    titleLbl.htmlFor = 'input-export-title';
    this.exportTitleInput = el('input', 'text-input');
    this.exportTitleInput.id = 'input-export-title';
    this.exportTitleInput.value = 'Zurich, Switzerland';
    titleGroup.append(titleLbl, this.exportTitleInput);

    const timeGrid = el('div', 'form-grid-2');
    const startGroup = el('div', 'field-group');
    const startLbl = el('label', 'field-label', 'Start (s)');
    startLbl.htmlFor = 'input-export-start';
    this.exportStartInput = el('input', 'text-input mono');
    this.exportStartInput.id = 'input-export-start';
    this.exportStartInput.type = 'number';
    this.exportStartInput.min = '0';
    this.exportStartInput.step = '1';
    this.exportStartInput.value = '0';
    startGroup.append(startLbl, this.exportStartInput);

    const endGroup = el('div', 'field-group');
    const endLbl = el('label', 'field-label', 'End (s)');
    endLbl.htmlFor = 'input-export-end';
    this.exportEndInput = el('input', 'text-input mono');
    this.exportEndInput.id = 'input-export-end';
    this.exportEndInput.type = 'number';
    this.exportEndInput.min = '1';
    this.exportEndInput.step = '1';
    this.exportEndInput.value = '15';
    endGroup.append(endLbl, this.exportEndInput);
    timeGrid.append(startGroup, endGroup);

    const optsRow = el('div');
    optsRow.style.display = 'flex';
    optsRow.style.flexWrap = 'wrap';
    optsRow.style.gap = '14px';
    const hudRow = el('label', 'checkbox-row');
    this.exportHudCheck = el('input');
    this.exportHudCheck.type = 'checkbox';
    this.exportHudCheck.checked = true;
    hudRow.append(this.exportHudCheck, document.createTextNode('Show HUD overlay'));

    const cropRow = el('label', 'checkbox-row');
    this.exportCropCheck = el('input');
    this.exportCropCheck.type = 'checkbox';
    this.exportCropCheck.checked = true;
    cropRow.append(this.exportCropCheck, document.createTextNode('16:9 frame'));
    optsRow.append(hudRow, cropRow);

    expBody.append(previewWrap, titleGroup, timeGrid, optsRow);

    const expFooter = el('div', 'modal-footer');
    this.exportStatus = el('span', 'mono', 'Ready');
    this.exportStatus.style.fontSize = '11px';
    this.exportStatus.style.color = 'var(--text-secondary)';
    const expActions = el('div');
    expActions.style.display = 'flex';
    expActions.style.gap = '8px';

    const pngBtn = el('button', 'btn btn-outline', 'PNG');
    pngBtn.id = 'btn-export-png';
    pngBtn.type = 'button';
    pngBtn.addEventListener('click', () => {
      this.cb.onExportPng({
        title: this.exportTitleInput.value.trim() || 'SUMO Lens',
        includeHud: this.exportHudCheck.checked,
        fitMode: this.exportCropCheck.checked ? 'crop-16-9' : 'native',
      });
    });

    this.exportRecordBtn = el('button', 'btn btn-primary', 'Export Clip');
    this.exportRecordBtn.id = 'btn-export-record';
    this.exportRecordBtn.type = 'button';
    this.exportRecordBtn.disabled = !initialCodec;
    this.exportRecordBtn.addEventListener('click', () => {
      const startSec = Number(this.exportStartInput.value);
      const endSec = Number(this.exportEndInput.value);
      this.cb.onStartRecording({
        title: this.exportTitleInput.value.trim() || 'SUMO Lens',
        includeHud: this.exportHudCheck.checked,
        fitMode: this.exportCropCheck.checked ? 'crop-16-9' : 'native',
        startSec: Number.isFinite(startSec) ? startSec : this.simBounds.start,
        endSec: Number.isFinite(endSec) ? endSec : Math.min(this.simBounds.end, this.simBounds.start + 15),
      });
    });

    this.exportStopBtn = el('button', 'btn btn-primary', 'Stop & Save');
    this.exportStopBtn.type = 'button';
    this.exportStopBtn.hidden = true;
    this.exportStopBtn.addEventListener('click', () => this.cb.onStopRecording());

    this.exportCancelBtn = el('button', 'btn btn-danger', 'Cancel');
    this.exportCancelBtn.type = 'button';
    this.exportCancelBtn.hidden = true;
    this.exportCancelBtn.addEventListener('click', () => this.cb.onCancelRecording());

    expActions.append(pngBtn, this.exportRecordBtn, this.exportStopBtn, this.exportCancelBtn);
    expFooter.append(this.exportStatus, expActions);
    expCard.append(expHdr, expBody, expFooter);
    this.exportModal.appendChild(expCard);

    // Full-window drag overlay
    this.windowDropOverlay = el('div', 'window-drop-overlay');
    this.windowDropOverlay.hidden = true;
    this.windowDropOverlay.appendChild(el('div', 'window-drop-label', 'Drop .sumoviz or .net.xml + .fcd.xml to load locally'));

    // WebGL Context Loss Fallback
    this.webglFallback = el('div', 'webgl-fallback');
    this.webglFallback.hidden = true;
    const reloadBtn = el('button', 'btn btn-primary', 'Reload 3D View');
    reloadBtn.type = 'button';
    reloadBtn.addEventListener('click', () => this.cb.onReloadContext());
    this.webglFallback.append(
      el('h2', 'modal-title', 'WebGL rendering context interrupted'),
      el('p', 'dropzone-hint', 'Your browser reclaimed the GPU context. Reload to resume 3D playback.'),
      reloadBtn
    );

    // Floating OSM Area Wizard Drawer (reuses glass inspector-drawer layout, mutually exclusive with Inspector)
    this.wizardDrawer = el('aside', 'inspector-drawer float-surface');
    this.wizardDrawer.id = 'osm-wizard-drawer';
    this.wizardDrawer.setAttribute('aria-label', 'OSM area simulation wizard');
    this.wizardDrawer.hidden = true;

    const wizHeader = el('div', 'drawer-header');
    wizHeader.appendChild(el('h2', 'drawer-title', 'OSM Area Wizard'));
    const wizClose = el('button', 'btn btn-icon', '×');
    wizClose.type = 'button';
    wizClose.setAttribute('aria-label', 'Close OSM Wizard');
    wizClose.addEventListener('click', () => this.toggleWizard(false));
    wizHeader.appendChild(wizClose);

    const wizBody = el('div', 'drawer-body');

    const searchGroup = el('div', 'field-group');
    const searchLbl = el('label', 'field-label', 'Search Place (Google Geocoding)');
    searchLbl.htmlFor = 'input-wizard-search';
    const searchRow = el('div');
    searchRow.style.display = 'flex';
    searchRow.style.gap = '6px';
    const searchInput = el('input', 'text-input');
    searchInput.id = 'input-wizard-search';
    searchInput.type = 'search';
    searchInput.placeholder = 'e.g. Azrieli Center, Tel Aviv';
    searchInput.style.flex = '1';
    searchInput.style.minWidth = '0';
    const searchBtn = el('button', 'btn btn-outline', 'Go');
    searchBtn.id = 'btn-wizard-search';
    searchBtn.type = 'button';
    const runSearch = () => {
      const q = searchInput.value.trim();
      if (q) this.cb.onWizardSearchPlace(q);
    };
    searchBtn.addEventListener('click', runSearch);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSearch();
      }
    });
    searchRow.append(searchInput, searchBtn);
    searchGroup.append(searchLbl, searchRow);

    const cityGroup = el('div', 'field-group');
    const cityLbl = el('label', 'field-label', 'Jump to City');
    cityLbl.htmlFor = 'select-wizard-city';
    this.wizardCitySelect = el('select', 'select-compact');
    this.wizardCitySelect.id = 'select-wizard-city';
    for (const c of CITY_PRESETS) {
      const opt = el('option', undefined, c.label);
      opt.value = c.id;
      this.wizardCitySelect.appendChild(opt);
    }
    this.wizardCitySelect.addEventListener('change', () => {
      this.cb.onWizardCityPreset(this.wizardCitySelect.value);
    });
    cityGroup.append(cityLbl, this.wizardCitySelect, el('span', 'kpi-sub', 'Pan the map anywhere on Earth to frame your study box.'));

    const sizeGroup = el('div', 'field-group');
    const sizeHdr = el('div');
    sizeHdr.style.display = 'flex';
    sizeHdr.style.justifyContent = 'space-between';
    sizeHdr.style.alignItems = 'center';
    const sizeLbl = el('label', 'field-label', 'Area Side Length');
    sizeLbl.htmlFor = 'range-wizard-size';
    this.wizardSizeLabel = el('span', 'mono kpi-sub', '750 m');
    sizeHdr.append(sizeLbl, this.wizardSizeLabel);
    this.wizardSizeRange = el('input', 'scrubber-range');
    this.wizardSizeRange.id = 'range-wizard-size';
    this.wizardSizeRange.type = 'range';
    this.wizardSizeRange.min = '300';
    this.wizardSizeRange.max = '1400';
    this.wizardSizeRange.step = '50';
    this.wizardSizeRange.value = '750';
    this.wizardSizeRange.addEventListener('input', () => {
      this.wizardSizeLabel.textContent = `${this.wizardSizeRange.value} m`;
      this.cb.onWizardChange(this.getWizardDraft());
    });
    const bboxRow = el('div');
    bboxRow.style.display = 'flex';
    bboxRow.style.justifyContent = 'space-between';
    bboxRow.style.alignItems = 'center';
    bboxRow.style.gap = '6px';
    this.wizardBboxReadout = el('div', 'mono kpi-sub', '—');
    this.wizardBboxReadout.id = 'wizard-bbox-readout';
    this.wizardBboxReadout.style.minWidth = '0';
    this.wizardBboxReadout.style.overflowWrap = 'anywhere';
    this.wizardAreaBadge = el('span', 'seed-chip mono', '0.56 km²');
    this.wizardAreaBadge.id = 'wizard-area-badge';
    this.wizardAreaBadge.style.whiteSpace = 'nowrap';
    this.wizardAreaBadge.style.flexShrink = '0';
    bboxRow.append(this.wizardBboxReadout, this.wizardAreaBadge);
    const lockBar = el('div');
    lockBar.style.display = 'flex';
    lockBar.style.alignItems = 'center';
    lockBar.style.justifyContent = 'space-between';
    lockBar.style.gap = '8px';
    const lockRow = el('label', 'checkbox-row');
    lockRow.style.fontSize = '11px';
    this.wizardLockCheck = el('input');
    this.wizardLockCheck.id = 'chk-wizard-lock';
    this.wizardLockCheck.type = 'checkbox';
    this.wizardLockCheck.checked = true;
    this.wizardLockCheck.addEventListener('change', () => this.cb.onWizardChange(this.getWizardDraft()));
    lockRow.append(this.wizardLockCheck, document.createTextNode('Lock box position'));
    const centerBtn = el('button', 'btn btn-outline', 'Center Here');
    centerBtn.id = 'btn-wizard-center';
    centerBtn.type = 'button';
    centerBtn.style.padding = '3px 8px';
    centerBtn.style.fontSize = '10px';
    centerBtn.addEventListener('click', () => {
      const wasLocked = this.wizardLockCheck.checked;
      this.wizardLockCheck.checked = false;
      this.cb.onWizardChange(this.getWizardDraft());
      this.wizardLockCheck.checked = wasLocked;
      if (wasLocked) this.cb.onWizardChange(this.getWizardDraft());
    });
    lockBar.append(lockRow, centerBtn);
    sizeGroup.append(sizeHdr, this.wizardSizeRange, bboxRow, lockBar);

    const wizNameGroup = el('div', 'field-group');
    const wizNameLbl = el('label', 'field-label', 'Scenario Name');
    wizNameLbl.htmlFor = 'input-wizard-name';
    this.wizardNameInput = el('input', 'text-input');
    this.wizardNameInput.id = 'input-wizard-name';
    this.wizardNameInput.value = 'Zurich OSM Study';
    this.wizardNameInput.addEventListener('input', () => this.cb.onWizardChange(this.getWizardDraft()));
    wizNameGroup.append(wizNameLbl, this.wizardNameInput);

    const wizGrid = el('div', 'form-grid-2');
    const durG = el('div', 'field-group');
    const durL = el('label', 'field-label', 'Duration');
    durL.htmlFor = 'select-wizard-duration';
    this.wizardDurationSelect = el('select', 'select-compact mono');
    this.wizardDurationSelect.id = 'select-wizard-duration';
    for (const [sec, txt] of [
      ['180', '3m (180s)'],
      ['300', '5m (300s)'],
      ['600', '10m (600s)'],
      ['1800', '30m (1800s)'],
      ['3600', '1h (3600s)'],
    ]) {
      const o = el('option', undefined, txt);
      o.value = sec;
      if (sec === '180') o.selected = true;
      this.wizardDurationSelect.appendChild(o);
    }
    this.wizardDurationSelect.addEventListener('change', () => this.cb.onWizardChange(this.getWizardDraft()));
    durG.append(durL, this.wizardDurationSelect);

    const stepG = el('div', 'field-group');
    const stepL = el('label', 'field-label', 'Step (s)');
    stepL.htmlFor = 'select-wizard-step';
    this.wizardStepSelect = el('select', 'select-compact mono');
    this.wizardStepSelect.id = 'select-wizard-step';
    for (const s of ['0.5', '1.0', '2.0']) {
      const o = el('option', undefined, `${s}s`);
      o.value = s;
      if (s === '0.5') o.selected = true;
      this.wizardStepSelect.appendChild(o);
    }
    this.wizardStepSelect.addEventListener('change', () => this.cb.onWizardChange(this.getWizardDraft()));
    stepG.append(stepL, this.wizardStepSelect);

    const demG = el('div', 'field-group');
    const demL = el('label', 'field-label', 'Demand');
    demL.htmlFor = 'select-wizard-demand';
    this.wizardDemandSelect = el('select', 'select-compact');
    this.wizardDemandSelect.id = 'select-wizard-demand';
    for (const [val, txt] of [
      ['light', 'Light'],
      ['medium', 'Medium'],
      ['heavy', 'Heavy'],
    ]) {
      const o = el('option', undefined, txt);
      o.value = val;
      if (val === 'medium') o.selected = true;
      this.wizardDemandSelect.appendChild(o);
    }
    this.wizardDemandSelect.addEventListener('change', () => this.cb.onWizardChange(this.getWizardDraft()));
    demG.append(demL, this.wizardDemandSelect);
    wizGrid.append(durG, stepG);

    const vehGroup = el('div', 'field-group');
    vehGroup.appendChild(el('span', 'field-label', 'Agent Classes'));
    const vehRow = el('div');
    vehRow.style.display = 'flex';
    vehRow.style.flexWrap = 'wrap';
    vehRow.style.gap = '10px';
    for (const [cls, label] of [
      ['car', 'Cars'],
      ['bus', 'Buses'],
      ['truck', 'Trucks'],
      ['bike', 'Bikes'],
      ['pedestrian', 'Peds'],
      ['rail', 'Rail'],
    ] as [WizardVehicleClass, string][]) {
      const lbl = el('label', 'checkbox-row');
      lbl.style.fontSize = '11px';
      const chk = el('input');
      chk.type = 'checkbox';
      chk.checked = true;
      chk.addEventListener('change', () => {
        const anyChecked = Array.from(this.wizardVehicleChecks.values()).some((c) => c.checked);
        if (!anyChecked) {
          chk.checked = true;
          this.showNotice('At least one vehicle class is required.');
          return;
        }
        this.cb.onWizardChange(this.getWizardDraft());
      });
      this.wizardVehicleChecks.set(cls, chk);
      lbl.append(chk, document.createTextNode(label));
      vehRow.appendChild(lbl);
    }
    vehGroup.appendChild(vehRow);

    const abRow = el('label', 'checkbox-row');
    abRow.style.fontSize = '11px';
    this.wizardAbCheck = el('input');
    this.wizardAbCheck.type = 'checkbox';
    this.wizardAbCheck.checked = false;
    this.wizardAbCheck.addEventListener('change', () => this.cb.onWizardChange(this.getWizardDraft()));
    abRow.append(this.wizardAbCheck, document.createTextNode('Export A/B pair (Control vs. Experiment)'));

    const cmdGroup = el('div', 'field-group');
    cmdGroup.appendChild(el('span', 'field-label', 'CLI Command (paste in terminal or Colab)'));
    this.wizardCliPreview = el('div', 'code-block');
    this.wizardCliPreview.id = 'wizard-cli-preview';
    this.wizardCliPreview.style.fontSize = '10px';
    this.wizardCliPreview.style.maxHeight = '86px';
    this.wizardCliPreview.style.overflowY = 'auto';
    cmdGroup.appendChild(this.wizardCliPreview);

    const wizBtns = el('div');
    wizBtns.style.display = 'flex';
    wizBtns.style.flexDirection = 'column';
    wizBtns.style.gap = '6px';
    const copyBtn = el('button', 'btn btn-primary', 'Copy CLI Command');
    copyBtn.id = 'btn-wizard-copy-cli';
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => this.cb.onWizardCopyCli());

    const secondaryRow = el('div');
    secondaryRow.style.display = 'grid';
    secondaryRow.style.gridTemplateColumns = '1fr 1fr';
    secondaryRow.style.gap = '6px';
    const recipeBtn = el('button', 'btn btn-outline', 'Save Recipe');
    recipeBtn.type = 'button';
    recipeBtn.addEventListener('click', () => this.cb.onWizardDownloadRecipe());
    const colabBtn = el('button', 'btn btn-outline', 'Open Colab');
    colabBtn.type = 'button';
    colabBtn.addEventListener('click', () => this.cb.onWizardOpenColab());
    secondaryRow.append(recipeBtn, colabBtn);
    wizBtns.append(copyBtn, secondaryRow);

    wizBody.append(
      searchGroup,
      cityGroup,
      sizeGroup,
      wizNameGroup,
      wizGrid,
      demG,
      vehGroup,
      abRow,
      cmdGroup,
      wizBtns
    );
    this.wizardDrawer.append(wizHeader, wizBody);

    this.root.append(
      viewport,
      hudTopLeft,
      hudTopRight,
      this.noticeBanner,
      this.legendStrip,
      this.attributionPill,
      hudBottom,
      geControls,
      this.inspectorDrawer,
      this.wizardDrawer,
      this.loadModal,
      this.exportModal,
      this.windowDropOverlay,
      this.webglFallback,
      this.laneTooltip,
      this.liveRegion
    );

    this.syncThemeLegend('paper');
  }

  private describeCodec(mime: string | null): string {
    if (!mime) return 'PNG Only (No MediaRecorder)';
    if (mime.includes('mp4')) return 'MP4 (H.264 Ready)';
    if (mime.includes('vp9')) return 'WebM (VP9)';
    return 'WebM Video';
  }

  private syncAdapterFields(): void {
    const p = this.providerSelect.value as BasemapProvider;
    this.apiKeyGroup.style.display = p === 'mapbox-byo' || p === 'google-byo' ? 'flex' : 'none';
    this.customUrlGroup.style.display = p === 'custom-byo' ? 'flex' : 'none';
  }

  private syncThemeLegend(theme: ThemeId): void {
    const stops = getSpeedRampHex(theme);
    this.legendSpeedBar.style.background = `linear-gradient(90deg, ${stops[0]} 0%, ${stops[1]} 40%, ${stops[2]} 75%, ${stops[3]} 100%)`;

    const nd = getNoDataRoadRgba(theme);
    this.legendCalNoDataSwatch.style.background = `rgba(${nd[0]}, ${nd[1]}, ${nd[2]}, 1)`;
    const cl = getClosureRoadRgba(theme);
    this.legendCalClosureSwatch.style.background = `rgba(${cl[0]}, ${cl[1]}, ${cl[2]}, 1)`;

    while (this.legendTypeRow.firstChild) this.legendTypeRow.removeChild(this.legendTypeRow.firstChild);
    const items: [string, string][] =
      theme === 'slate'
        ? [
            ['#8AB4F8', 'Car'],
            ['#FDD663', 'Bus'],
            ['#BDC1C6', 'Truck'],
            ['#81C995', 'Bike'],
            ['#5BB974', 'Ped'],
            ['#F28B82', 'Rail'],
          ]
        : [
            ['#174EA6', 'Car'],
            ['#B06000', 'Bus'],
            ['#3C4043', 'Truck'],
            ['#137333', 'Bike'],
            ['#0D652D', 'Ped'],
            ['#A50E0E', 'Rail'],
          ];
    for (const [hex, name] of items) {
      const span = el('span', 'class-dot-item');
      const sw = el('span', 'swatch');
      sw.style.background = hex;
      span.append(sw, document.createTextNode(name));
      this.legendTypeRow.appendChild(span);
    }
    this.syncLegendRows();
  }

  private syncLegendRows(): void {
    const mode = this.activeRoadColorMode;
    if (mode === 'neutral') {
      this.legendCalRow.style.display = 'none';
      this.legendSpeedRow.style.display = this.activeColorMode === 'speed' ? 'inline-flex' : 'none';
      this.legendTypeRow.style.display = this.activeColorMode === 'type' ? 'inline-flex' : 'none';
      return;
    }

    this.legendSpeedRow.style.display = 'none';
    this.legendTypeRow.style.display = 'none';
    this.legendCalRow.style.display = 'inline-flex';

    if (this.roadLegendStatusText) {
      this.legendCalLeft.textContent = this.roadLegendStatusText;
      this.legendCalBarWrap.style.display = 'none';
      this.legendCalRight.style.display = 'none';
      this.legendCalClosureSwatch.style.display = 'none';
      this.legendCalClosureLbl.style.display = 'none';
      this.legendCalNoDataSwatch.style.display = 'none';
      this.legendCalNote.style.display = 'none';
      return;
    }

    if (!this.roadLegendHasData) {
      this.legendCalLeft.textContent =
        mode === 'sim-speed'
          ? 'No per-lane simulated speeds in bundle — showing asphalt'
          : 'No TomTom data loaded — showing asphalt';
      this.legendCalBarWrap.style.display = 'none';
      this.legendCalRight.style.display = 'none';
      this.legendCalClosureSwatch.style.display = 'none';
      this.legendCalClosureLbl.style.display = 'none';
      this.legendCalNoDataSwatch.style.display = 'inline-block';
      this.legendCalNote.style.display = 'inline';
      this.legendCalNote.textContent = 'No data';
      return;
    }

    this.legendCalBarWrap.style.display = 'inline-flex';
    this.legendCalRight.style.display = 'inline';
    this.legendCalNoDataSwatch.style.display = 'inline-block';
    this.legendCalNote.style.display = 'inline';

    if (mode === 'calibration-error') {
      const calStops = getCalibrationRampHex(this.currentTheme);
      this.legendCalBar.style.background = `linear-gradient(90deg, ${calStops[0]} 0%, ${calStops[1]} 50%, ${calStops[2]} 100%)`;
      this.legendCalBar.setAttribute(
        'aria-label',
        'Diverging calibration error scale: -15 km/h simulation slower, 0 exact match, +15 km/h simulation faster'
      );
      this.legendCalTick.style.display = 'block';
      this.legendCalLeft.textContent = 'Sim Slower (-15)';
      this.legendCalRight.textContent = 'Sim Faster (+15)';
      this.legendCalClosureSwatch.style.display = 'none';
      this.legendCalClosureLbl.style.display = 'none';
      this.legendCalNote.textContent = 'No data (<50%)';
      return;
    }

    const rStops = getRoadSpeedRampHex(this.currentTheme);
    this.legendCalBar.style.background = `linear-gradient(90deg, ${rStops[0]} 0%, ${rStops[1]} 40%, ${rStops[2]} 75%, ${rStops[3]} 100%)`;
    this.legendCalTick.style.display = 'none';

    if (mode === 'sim-speed') {
      this.legendCalBar.setAttribute('aria-label', 'Simulated road speed ratio from congested (0) to free-flow');
      this.legendCalLeft.textContent = 'Road Sim: 0';
      this.legendCalRight.textContent = 'Free-flow';
      this.legendCalClosureSwatch.style.display = 'none';
      this.legendCalClosureLbl.style.display = 'none';
      this.legendCalNote.textContent = 'No data';
    } else {
      this.legendCalBar.setAttribute('aria-label', 'Observed TomTom road speed ratio from congested (0) to free-flow');
      this.legendCalLeft.textContent = 'TomTom: 0';
      this.legendCalRight.textContent = 'Free-flow';
      this.legendCalClosureSwatch.style.display = 'inline-block';
      this.legendCalClosureLbl.style.display = 'inline';
      this.legendCalNote.textContent = 'No data (<50%)';
    }
  }

  setDimensionActive(dim: '3d' | '2d'): void {
    for (const [k, btn] of this.dimBtns) {
      btn.setAttribute('aria-pressed', k === dim ? 'true' : 'false');
    }
  }

  setMapLayerActive(layer: MapLayerId): void {
    this.activeMapLayer = layer;
    this.gmapsActive = layer === 'gmaps' || layer === 'satellite';
    for (const [k, btn] of this.mapLayerBtns) {
      btn.setAttribute('aria-pressed', k === layer ? 'true' : 'false');
    }
  }

  setFollowActive(active: boolean): void {
    this.followBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) {
      for (const btn of this.presetBtns.values()) {
        btn.setAttribute('aria-pressed', 'false');
      }
    }
  }

  setTheme(theme: ThemeId): void {
    this.currentTheme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    if (!this.gmapsActive) {
      this.setMapLayerActive(theme);
    }
    this.syncThemeLegend(theme);
  }

  setGoogleMapsActive(active: boolean): void {
    this.gmapsActive = active;
    if (active) {
      this.setMapLayerActive(this.activeMapLayer === 'satellite' ? 'satellite' : 'gmaps');
    } else {
      this.setMapLayerActive(this.currentTheme);
    }
  }

  setRoadColorMode(mode: RoadColorMode, hasData = true): void {
    this.activeRoadColorMode = mode;
    this.roadLegendHasData = hasData;
    this.roadLegendStatusText = null;
    this.roadColorSelect.value = mode;
    this.syncLegendRows();
  }

  setCalibrationLoading(loading: boolean, message?: string): void {
    this.roadColorSelect.setAttribute('aria-busy', loading ? 'true' : 'false');
    this.calDl.classList.toggle('cal-dimmed', loading);
    this.calFetchBtn.disabled = loading;
    this.calRetryBtn.disabled = loading;
    this.roadLegendStatusText = loading ? (message ?? 'Fetching TomTom corridor…') : null;
    if (loading && message) {
      this.calStatusNote.textContent = message;
    }
    this.syncLegendRows();
  }

  setCalibrationActions(opts: { showFetchLive: boolean; showRetry: boolean; showGuide: boolean }): void {
    this.calFetchBtn.hidden = !opts.showFetchLive;
    this.calRetryBtn.hidden = !opts.showRetry;
    this.calGuideBtn.hidden = !opts.showGuide;
  }

  setCalibrationSummary(summary: CalibrationSummary | null, statusNote?: string): void {
    if (!summary) {
      this.calSource.textContent = '—';
      this.calCoverage.textContent = '—';
      this.calRmseMape.textContent = '—';
      this.calP50P90.textContent = '—';
      this.calBias.textContent = '—';
      this.calMeanSpeed.textContent = '—';
      this.calConfidence.textContent = '—';
      this.calRegime.textContent = '—';
      this.calStatusNote.textContent =
        statusNote ?? 'Hover or click a colored road lane for per-segment provenance.';
      return;
    }
    const splitTag = summary.split ? ` · ${summary.split}` : '';
    this.calSource.textContent = `${summary.source}${splitTag} (${summary.probesMatched}/${summary.probesRequested})`;
    const covDenom = summary.motorizedLanes ?? summary.totalLanes;
    this.calCoverage.textContent = `${summary.matchedLanes}/${covDenom} (${summary.coveragePct.toFixed(1)}%)`;

    if (summary.matchedLanes === 0) {
      this.calRmseMape.textContent = '—';
      this.calP50P90.textContent = '—';
      this.calBias.textContent = '—';
      this.calMeanSpeed.textContent = '—';
      this.calConfidence.textContent = '—';
      this.calRegime.textContent = '—';
    } else {
      const ciStr =
        typeof summary.rmseCi95LowKmh === 'number' &&
        typeof summary.rmseCi95HighKmh === 'number' &&
        summary.rmseCi95HighKmh > summary.rmseCi95LowKmh
          ? ` [${summary.rmseCi95LowKmh.toFixed(1)}–${summary.rmseCi95HighKmh.toFixed(1)}]`
          : '';
      const errPctStr =
        typeof summary.wapePct === 'number'
          ? `${summary.wapePct.toFixed(1)}% WAPE`
          : `${summary.mapePct.toFixed(1)}% MAPE${typeof summary.mapeLanes === 'number' ? ` (n=${summary.mapeLanes})` : ''}`;
      this.calRmseMape.textContent = `${summary.rmseKmh.toFixed(1)}${ciStr} km/h · ${errPctStr}`;
      this.calP50P90.textContent = `${summary.p50ErrKmh.toFixed(1)} / ${summary.p90ErrKmh.toFixed(1)} km/h`;
      const seStr =
        typeof summary.maeSeKmh === 'number' && summary.maeSeKmh > 0
          ? ` (±${summary.maeSeKmh.toFixed(1)} SE)`
          : '';
      this.calBias.textContent =
        typeof summary.biasP50Kmh === 'number'
          ? `${summary.biasP50Kmh >= 0 ? '+' : ''}${summary.biasP50Kmh.toFixed(1)} km/h${seStr}`
          : '—';
      this.calMeanSpeed.textContent = `${summary.meanObsKmh.toFixed(1)} / ${summary.meanSimKmh.toFixed(1)} km/h`;
      this.calConfidence.textContent = `${Math.round(summary.meanConfidence * 100)}%`;

      const regParts: string[] = [];
      if (summary.byRegime) {
        if (summary.byRegime.free_flow.count > 0) regParts.push(`FF ${summary.byRegime.free_flow.count}`);
        if (summary.byRegime.transition.count > 0) regParts.push(`Tr ${summary.byRegime.transition.count}`);
        if (summary.byRegime.congested.count > 0) regParts.push(`Cg ${summary.byRegime.congested.count}`);
        if (summary.byRegime.unknown && summary.byRegime.unknown.count > 0) {
          regParts.push(`Unk ${summary.byRegime.unknown.count}`);
        }
      }
      const driftVal =
        typeof summary.halfRunAbsDriftKmh === 'number'
          ? `|Δ| ${summary.halfRunAbsDriftKmh.toFixed(1)} km/h`
          : typeof summary.halfRunDriftKmh === 'number'
            ? `Δ ${summary.halfRunDriftKmh >= 0 ? '+' : ''}${summary.halfRunDriftKmh.toFixed(1)} km/h`
            : '';
      this.calRegime.textContent = [regParts.join(' · '), driftVal].filter(Boolean).join(' · ') || '—';
    }
    const seedNote = summary.singleSeedWarning ? ' · 1 seed' : '';
    this.calStatusNote.textContent = `${statusNote ?? `Captured ${summary.capturedAt}`}${seedNote}`;
  }

  setLaneTooltip(info: LaneInspectInfo | null): void {
    if (!info) {
      this.laneTooltip.hidden = true;
      return;
    }
    while (this.laneTooltip.firstChild) this.laneTooltip.removeChild(this.laneTooltip.firstChild);
    const title = el('div', undefined, `Lane ${info.id}`);
    title.style.fontWeight = '700';
    this.laneTooltip.appendChild(title);

    const simTxt =
      typeof info.simSpeedMps === 'number'
        ? `Sim: ${(info.simSpeedMps * 3.6).toFixed(1)} km/h${info.simSampleCount ? ` (n=${info.simSampleCount})` : ''}`
        : 'Sim: No motorized samples';
    this.laneTooltip.appendChild(el('div', undefined, simTxt));

    const validObs =
      typeof info.obsSpeedMps === 'number' &&
      typeof info.obsConfidence === 'number' &&
      Number.isFinite(info.obsConfidence) &&
      info.obsConfidence >= DEFAULT_MIN_CONFIDENCE;
    if (validObs) {
      const obsKmh = (info.obsSpeedMps as number) * 3.6;
      const confPct = Math.round((info.obsConfidence as number) * 100);
      const clsTag = info.obsClosure ? ' · CLOSED' : '';
      this.laneTooltip.appendChild(el('div', undefined, `TomTom: ${obsKmh.toFixed(1)} km/h (${confPct}% conf)${clsTag}`));
      if (typeof info.simSpeedMps === 'number') {
        const d = (info.simSpeedMps - (info.obsSpeedMps as number)) * 3.6;
        this.laneTooltip.appendChild(el('div', undefined, `Sim − Obs: ${d >= 0 ? '+' : ''}${d.toFixed(1)} km/h`));
      }
    } else if (info.roadColorMode !== 'sim-speed') {
      this.laneTooltip.appendChild(el('div', undefined, 'TomTom: No data (unmatched or <50% conf)'));
    }

    const left = Math.min(window.innerWidth - 276, Math.max(12, info.x + 14));
    const top = Math.min(window.innerHeight - 96, Math.max(12, info.y + 14));
    this.laneTooltip.style.left = `${left}px`;
    this.laneTooltip.style.top = `${top}px`;
    this.laneTooltip.hidden = false;
  }

  setColorMode(mode: ColorMode): void {
    this.activeColorMode = mode;
    this.btnColorSpeed.setAttribute('aria-pressed', mode === 'speed' ? 'true' : 'false');
    this.btnColorType.setAttribute('aria-pressed', mode === 'type' ? 'true' : 'false');
    this.syncLegendRows();
  }

  setCameraPresetActive(preset: CameraPreset): void {
    for (const [k, btn] of this.presetBtns) {
      btn.setAttribute('aria-pressed', k === preset ? 'true' : 'false');
    }
    this.followBtn.setAttribute('aria-pressed', 'false');
  }

  setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    this.playBtn.setAttribute('aria-label', playing ? 'Pause simulation' : 'Play simulation');
    while (this.playBtn.firstChild) this.playBtn.removeChild(this.playBtn.firstChild);
    this.playBtn.appendChild(
      playing ? makeSvg(15, ['M7 5h3v14H7z', 'M14 5h3v14h-3z']) : makeSvg(15, ['M7 4l12 8-12 8V4z'])
    );
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  setSpeedSelect(rate: number): void {
    this.speedSelect.value = String(rate);
  }

  setSlotLabels(subA: string, subB?: string): void {
    this.slotASub.textContent = subA;
    this.slotASub.title = subA;
    this.slotBSub.textContent = subB ?? 'Optional comparison run';
    this.slotBSub.title = subB ?? '';
    const hasB = Boolean(subB);
    this.swapArmsBtn.disabled = !hasB;
    this.clearArmBBtn.disabled = !hasB;
  }

  setScenarioMeta(
    name: string,
    subtitle: string,
    hasPair: boolean,
    variant: 'baseline' | 'intervention',
    delta?: ScenarioDelta,
    seedCount = 1,
    labelA = 'Control (A)',
    labelB = 'Exp (B)'
  ): void {
    this.labelA = labelA;
    this.labelB = labelB;
    this.scenarioNameEl.textContent = name;
    this.scenarioSubEl.textContent = subtitle;
    this.exportTitleInput.value = name;
    this.variantGroup.style.display = hasPair ? 'inline-flex' : 'none';
    this.btnBaseline.textContent = labelA;
    this.btnIntervention.textContent = labelB;
    this.btnBaseline.setAttribute('aria-pressed', variant === 'baseline' ? 'true' : 'false');
    this.btnIntervention.setAttribute('aria-pressed', variant === 'intervention' ? 'true' : 'false');
    this.compareColA.textContent = labelA;
    this.compareColB.textContent = labelB;

    if (hasPair && delta) {
      this.deltaPill.hidden = false;
      while (this.deltaPill.firstChild) this.deltaPill.removeChild(this.deltaPill.firstChild);
      const smsSign = delta.smsDeltaPct >= 0 ? '+' : '';
      const haltSign = delta.haltedDeltaPct >= 0 ? '+' : '';
      const polarityClass =
        seedCount < 3
          ? 'delta-neutral'
          : delta.smsDeltaPct >= 5
            ? 'delta-good'
            : delta.smsDeltaPct <= -5
              ? 'delta-bad'
              : 'delta-neutral';
      const badge = el(
        'span',
        `${polarityClass} mono`,
        `${smsSign}${delta.smsDeltaPct.toFixed(0)}% spd · ${haltSign}${delta.haltedDeltaPct.toFixed(0)}% halt`
      );
      this.deltaPill.append(el('span', 'kpi-dot-sep', '|'), badge);
      if (!delta.exposureSymmetric) {
        this.deltaPill.appendChild(el('span', 'compare-warn mono', 'Asymmetric'));
      }
      if (seedCount <= 1) {
        this.deltaPill.appendChild(el('span', 'seed-chip mono', '1 seed'));
      }
    } else {
      this.deltaPill.hidden = true;
    }
  }

  setTimelineBounds(startSec: number, endSec: number): void {
    const safeEnd = Math.max(startSec + 0.1, endSec);
    this.simBounds = { start: startSec, end: safeEnd };
    this.scrubber.min = String(startSec);
    this.scrubber.max = String(safeEnd);
    this.scrubberStart.textContent = this.formatShortClock(startSec);
    this.scrubberEnd.textContent = this.formatShortClock(safeEnd);
    this.exportStartInput.min = String(Math.floor(startSec));
    this.exportStartInput.max = String(Math.ceil(safeEnd));
    this.exportEndInput.min = String(Math.floor(startSec));
    this.exportEndInput.max = String(Math.ceil(safeEnd));
    this.exportStartInput.value = String(Math.floor(startSec));
    this.exportEndInput.value = String(Math.min(Math.ceil(safeEnd), Math.floor(startSec) + 15));
  }

  setClock(sec: number): void {
    this.scrubber.value = String(sec);
    const safe = Math.max(0, sec);
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const rem = safe - hrs * 3600 - mins * 60;
    const mm = String(mins).padStart(2, '0');
    const ss = rem.toFixed(1).padStart(4, '0');
    this.clockEl.textContent = hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  private formatShortClock(sec: number): string {
    const s = Math.max(0, Math.round(sec));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    return hrs > 0
      ? `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
      : `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  updateInspector(state: InspectorState): void {
    const { kpis } = state;
    this.liveKpiText.textContent = `SMS ${kpis.spaceMeanSpeedKmh.toFixed(1)} km/h · Halted ${kpis.haltedSharePct.toFixed(0)}% · Delay ${kpis.meanDelaySec.toFixed(0)}s · Veh ${state.liveActiveVehicles}`;

    if (kpis.seedCount <= 1) {
      this.provenanceBadge.textContent = '1 seed · no CI';
      this.provenanceBadge.classList.remove('multi-seed');
    } else {
      this.provenanceBadge.textContent = `${kpis.seedCount} seeds`;
      this.provenanceBadge.classList.add('multi-seed');
    }

    this.kpiSmsVal.textContent = `${kpis.spaceMeanSpeedKmh.toFixed(1)} km/h`;
    this.kpiSmsSub.textContent = `P50 ${kpis.p50SpeedKmh.toFixed(1)} · P90 ${kpis.p90SpeedKmh.toFixed(1)}`;
    this.kpiHaltedVal.textContent = `${kpis.haltedSharePct.toFixed(1)}%`;
    this.kpiHaltedSub.textContent = `${kpis.haltedCountAvg.toFixed(1)} avg · ${state.liveHaltedVehicles} now`;
    this.kpiDelayVal.textContent = `${kpis.meanDelaySec.toFixed(1)} s`;
    this.kpiBtiSub.textContent = `BTI ${(kpis.bufferTimeIndex * 100).toFixed(0)}% · warmup ${kpis.warmupSec}s`;
    this.kpiPeakVal.textContent = String(kpis.peakActiveVehicles);
    this.kpiUniqueSub.textContent = `${kpis.uniqueVehicles} unique · ${state.liveActiveVehicles} now`;

    this.diagCoord.textContent = state.coordMode === 'wgs84' ? 'WGS84' : 'Local XY';
    this.diagLod.textContent = `${state.lod === '3d' ? '3D' : 'Dots'} (z${state.zoom.toFixed(1)})`;
    this.diagFrameMs.textContent = state.p95FrameMs > 0 ? `${state.p95FrameMs.toFixed(1)} ms` : '—';
    this.diagTeleports.textContent = `${kpis.teleportJumps}${state.subsampled ? ' (sub)' : ''}`;

    if (state.baselineKpis && state.interventionKpis && state.delta) {
      const a = state.baselineKpis;
      const b = state.interventionKpis;
      const d = state.delta;
      const fmtDelta = (val: number) => `${val >= 0 ? '+' : ''}${val.toFixed(0)}%`;
      const peakDelta = a.peakActiveVehicles > 0 ? ((b.peakActiveVehicles - a.peakActiveVehicles) / a.peakActiveVehicles) * 100 : 0;

      this.compareSection.style.display = 'block';
      while (this.compareBody.firstChild) this.compareBody.removeChild(this.compareBody.firstChild);
      const rows: [string, string, string, string][] = [
        ['SMS (km/h)', a.spaceMeanSpeedKmh.toFixed(1), b.spaceMeanSpeedKmh.toFixed(1), fmtDelta(d.smsDeltaPct)],
        ['P50 Speed', a.p50SpeedKmh.toFixed(1), b.p50SpeedKmh.toFixed(1), fmtDelta(d.p50SpeedDeltaPct)],
        ['P90 Speed', a.p90SpeedKmh.toFixed(1), b.p90SpeedKmh.toFixed(1), fmtDelta(d.p90SpeedDeltaPct)],
        ['Halted (%)', a.haltedSharePct.toFixed(1), b.haltedSharePct.toFixed(1), fmtDelta(d.haltedDeltaPct)],
        ['Delay (s)', a.meanDelaySec.toFixed(1), b.meanDelaySec.toFixed(1), fmtDelta(d.delayDeltaPct)],
        ['BTI (%)', (a.bufferTimeIndex * 100).toFixed(0), (b.bufferTimeIndex * 100).toFixed(0), fmtDelta(d.btiDeltaPct)],
        ['Peak Veh', String(a.peakActiveVehicles), String(b.peakActiveVehicles), fmtDelta(peakDelta)],
      ];
      for (const vals of rows) {
        const tr = el('tr');
        for (const v of vals) tr.appendChild(el('td', undefined, v));
        this.compareBody.appendChild(tr);
      }

      while (this.compareGuardrails.firstChild) {
        this.compareGuardrails.removeChild(this.compareGuardrails.firstChild);
      }
      const expText = d.exposureSymmetric
        ? 'Exposure: Symmetric'
        : `Exposure: Asymmetric (${d.asymmetryReasons.join(', ')})`;
      const expLine = el('div', d.exposureSymmetric ? undefined : 'compare-warn', expText);
      const minSeeds = Math.min(a.seedCount, b.seedCount);
      const seedLine = el(
        'div',
        undefined,
        minSeeds <= 1 ? 'Replicates: n=1 seed (observational · no CI)' : `Replicates: n=${minSeeds} seeds`
      );
      const tpLine = el('div', undefined, `Teleports: A=${a.teleportJumps} · B=${b.teleportJumps}`);
      this.compareGuardrails.append(expLine, seedLine, tpLine);
      this.compareColA.title = this.slotASub.title || this.labelA;
      this.compareColB.title = this.slotBSub.title || this.labelB;
    } else {
      this.compareSection.style.display = 'none';
    }
  }

  getExportOptions(): {
    title: string;
    includeHud: boolean;
    fitMode: 'crop-16-9' | 'native';
  } {
    return {
      title: this.exportTitleInput.value.trim() || 'SUMO Lens',
      includeHud: this.exportHudCheck.checked,
      fitMode: this.exportCropCheck.checked ? 'crop-16-9' : 'native',
    };
  }

  isExportModalOpen(): boolean {
    return this.isExportOpen;
  }

  isAnyModalOpen(): boolean {
    return this.isLoadOpen || this.isExportOpen;
  }

  getTheme(): ThemeId {
    return this.currentTheme;
  }

  toggleInspector(force?: boolean): void {
    this.isInspectorOpen = force ?? !this.isInspectorOpen;
    if (this.isInspectorOpen && this.isWizardOpen) {
      this.isWizardOpen = false;
      this.wizardDrawer.hidden = true;
      this.wizardBtn.setAttribute('aria-expanded', 'false');
      this.cb.onWizardToggle(false);
    }
    this.inspectorDrawer.hidden = !this.isInspectorOpen;
    this.liveKpiStrip.setAttribute('aria-expanded', this.isInspectorOpen ? 'true' : 'false');
  }

  isInspectorDrawerOpen(): boolean {
    return this.isInspectorOpen;
  }

  toggleWizard(force?: boolean): void {
    const next = force ?? !this.isWizardOpen;
    if (next === this.isWizardOpen) return;
    this.isWizardOpen = next;
    if (next && this.isInspectorOpen) {
      this.isInspectorOpen = false;
      this.inspectorDrawer.hidden = true;
      this.liveKpiStrip.setAttribute('aria-expanded', 'false');
    }
    this.wizardDrawer.hidden = !next;
    this.wizardBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    this.cb.onWizardToggle(next);
  }

  isWizardDrawerOpen(): boolean {
    return this.isWizardOpen;
  }

  isWizardBoxLocked(): boolean {
    return this.wizardLockCheck.checked;
  }

  getWizardDraft(): WizardDraft {
    const vehicles: WizardVehicleClass[] = [];
    for (const [cls, chk] of this.wizardVehicleChecks) {
      if (chk.checked) vehicles.push(cls);
    }
    if (vehicles.length === 0) vehicles.push('car');
    return {
      name: this.wizardNameInput.value.trim() || 'OSM Scenario',
      sizeM: Number(this.wizardSizeRange.value) || 650,
      durationSec: Number(this.wizardDurationSelect.value) || 180,
      stepLengthSec: Number(this.wizardStepSelect.value) || 0.5,
      demand: (this.wizardDemandSelect.value as DemandPreset) || 'medium',
      vehicles,
      abCompare: this.wizardAbCheck.checked,
    };
  }

  setWizardPresetFields(name: string, sizeM: number): void {
    this.wizardNameInput.value = name;
    this.wizardSizeRange.value = String(sizeM);
    this.wizardSizeLabel.textContent = `${sizeM} m`;
  }

  updateWizardView(bbox: OsmBbox, cliCommand: string): void {
    this.wizardBboxReadout.textContent = formatBboxParam(bbox);
    const area = computeBboxAreaKm2(bbox);
    const speedTag = area <= 0.6 ? 'Fast' : area <= 2.0 ? 'Medium' : 'Heavy';
    this.wizardAreaBadge.textContent = `${area.toFixed(2)} km² · ${speedTag}`;
    this.wizardCliPreview.textContent = cliCommand;
  }

  openLoadModal(tab: 'files' | 'heavy' | 'basemap' = 'files'): void {
    if (!this.isAnyModalOpen()) {
      this.lastFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.exportModal.hidden = true;
    this.isExportOpen = false;
    this.loadModal.hidden = false;
    this.isLoadOpen = true;
    this.switchLoadTab(tab);
    this.loadModal.querySelector<HTMLElement>('button')?.focus();
  }

  openExportModal(): void {
    if (!this.isAnyModalOpen()) {
      this.lastFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.loadModal.hidden = true;
    this.isLoadOpen = false;
    this.exportModal.hidden = false;
    this.isExportOpen = true;
    this.exportModal.querySelector<HTMLElement>('button')?.focus();
  }

  closeModals(): void {
    if (this.isRecording) return;
    const wasOpen = this.isAnyModalOpen();
    this.loadModal.hidden = true;
    this.exportModal.hidden = true;
    this.isLoadOpen = false;
    this.isExportOpen = false;
    if (wasOpen && this.lastFocusedEl) {
      this.lastFocusedEl.focus();
      this.lastFocusedEl = null;
    }
  }

  switchLoadTab(tabId: string): void {
    for (const [id, btn] of this.loadTabBtns) {
      btn.setAttribute('aria-selected', id === tabId ? 'true' : 'false');
    }
    for (const [id, panel] of this.loadTabPanels) {
      panel.style.display = id === tabId ? 'flex' : 'none';
    }
  }

  setBasemapForm(cfg: BasemapConfig): void {
    this.providerSelect.value = cfg.provider;
    this.apiKeyInput.value = cfg.apiKey ?? '';
    this.customUrlInput.value = cfg.customStyleUrl ?? '';
    this.rememberCheck.checked = cfg.rememberOnDevice === true;
    this.syncAdapterFields();
  }

  setLoadProgress(active: boolean, pct = 0, stage = ''): void {
    this.progressBox.hidden = !active;
    if (active) {
      this.progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      this.progressText.textContent = stage;
    }
  }

  setLoadError(message: string | null, showHeavyLink = false): void {
    this.loadErrorBox.hidden = !message;
    this.loadErrorMsg.textContent = message ?? '';
    this.loadErrorColabBtn.hidden = !showHeavyLink;
  }

  setRecordingState(recording: boolean, statusText: string): void {
    this.isRecording = recording;
    this.exportRecordBtn.hidden = recording;
    this.exportRecordBtn.disabled = recording || !this.supportedMime;
    this.exportStopBtn.hidden = !recording;
    this.exportCancelBtn.hidden = !recording;
    this.exportStatus.textContent = statusText;
    this.announce(statusText);
  }

  setWindowDropVisible(visible: boolean): void {
    this.windowDropOverlay.hidden = !visible;
  }

  setWebglLost(lost: boolean): void {
    this.webglFallback.hidden = !lost;
  }

  showNotice(message: string, timeoutMs = 4500): void {
    this.noticeText.textContent = message;
    this.noticeBanner.hidden = false;
    this.announce(message);
    if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
    if (timeoutMs > 0) {
      this.noticeTimer = window.setTimeout(() => {
        this.noticeBanner.hidden = true;
      }, timeoutMs);
    }
  }

  private announce(msg: string): void {
    this.liveRegion.textContent = '';
    window.setTimeout(() => {
      this.liveRegion.textContent = msg;
    }, 20);
  }
}
