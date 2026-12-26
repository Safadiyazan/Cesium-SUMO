import type { Layer } from '@deck.gl/core';
import { PathLayer, PolygonLayer, ScatterplotLayer } from '@deck.gl/layers';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers';
import maplibregl, { type ErrorEvent as MapErrorEvent, type IControl } from 'maplibre-gl';
import type { InterpolatedVehicle } from '../core/interpolator';
import type { OsmBbox } from '../core/osmWizard';
import { metersToLonLat } from '../core/sumoviz';
import type {
  CameraPreset,
  ColorMode,
  CoordMode,
  RoadColorMode,
  SumoVizBundle,
  ThemeId,
  VehicleTypeCode,
} from '../core/types';
import {
  DEFAULT_MIN_CONFIDENCE,
  type LaneObservation,
} from '../core/trafficTheory';
import {
  buildBasemapStyle,
  createBlueprintStyle,
  sanitizeErrorMessage,
  type BasemapConfig,
} from './basemapAdapter';
import {
  getClosureRoadRgba,
  getNoDataRoadRgba,
  getVehicleClassRgb,
  sampleCalibrationErrorRgb,
  sampleRoadSpeedColorRgb,
  sampleSpeedColorRgb,
  THEME_META,
} from './palettes';
import { loadGlbMesh } from './glbLoader';
import {
  VEHICLE_DOT_RADIUS,
  VEHICLE_LENGTH_M,
  VEHICLE_MESHES,
  VEHICLE_SHADOW_MESHES,
  VEHICLE_WIDTH_M,
  type MeshGeometry,
} from './vehicleMeshes';

export type LodMode = '3d' | 'dots';
export type NoticeLevel = 'info' | 'warning' | 'error';

export interface LaneInspectInfo {
  id: string;
  x: number;
  y: number;
  roadColorMode: RoadColorMode;
  speedLimit?: number;
  simSpeedMps?: number;
  simSampleCount?: number;
  obsSpeedMps?: number;
  obsFreeFlowMps?: number;
  obsConfidence?: number;
  obsClosure?: boolean;
}

export interface SceneControllerOptions {
  container: HTMLElement;
  theme?: ThemeId;
  colorMode?: ColorMode;
  basemapConfig?: BasemapConfig;
  onNotice?: (message: string, level: NoticeLevel) => void;
  onContextLost?: (lost: boolean) => void;
  onLaneInspect?: (info: LaneInspectInfo | null) => void;
  onCameraChange?: (state: {
    zoom: number;
    pitch: number;
    bearing: number;
    lod: LodMode;
  }) => void;
}

interface PositionedVehicle {
  vehId: number;
  lon: number;
  lat: number;
  headingDeg: number;
  speedRatio: number;
  vType: VehicleTypeCode;
}

interface LanePathDatum {
  id: string;
  casingPath: [number, number, number][];
  bedPath: [number, number, number][];
  width: number;
  motorized?: boolean;
  speedLimit?: number;
  simSpeedMps?: number;
  simSampleCount?: number;
  obsSpeedMps?: number;
  obsFreeFlowMps?: number;
  obsConfidence?: number;
  obsClosure?: boolean;
}

interface JunctionDatum {
  casingPolygon: [number, number, number][];
  bedPolygon: [number, number, number][];
}

interface GridLineDatum {
  path: [number, number, number][];
  major: boolean;
}

interface MeterBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const LOD_ENTER_3D_ZOOM = 15.5;
const LOD_EXIT_3D_ZOOM = 15.0;
const TILE_ERROR_THRESHOLD = 6;
const TILE_ERROR_WINDOW_MS = 8000;
const FRAME_WINDOW_SIZE = 60;
const ORBIT_DEG_PER_SEC = 7.5;
const VEHICLE_TYPE_CODES: readonly VehicleTypeCode[] = [0, 1, 2, 3, 4, 5];

interface CrosswalkStripeDatum {
  polygon: [number, number, number][];
}

interface SignalDatum {
  pos: [number, number, number];
}

interface StopLineDatum {
  path: [number, number, number][];
  axis: 0 | 1;
  tlId?: string;
  linkIndex?: number;
}

interface ParkDatum {
  polygon: [number, number, number][];
}

interface GoogleMapsGlobal {
  maps?: {
    importLibrary?: (name: string) => Promise<{
      Map: new (
        el: HTMLElement,
        opts: Record<string, unknown>
      ) => {
        setCenter: (c: { lat: number; lng: number }) => void;
        setZoom: (z: number) => void;
        setHeading?: (h: number) => void;
        setMapTypeId: (id: string) => void;
      };
    }>;
    Map?: new (
      el: HTMLElement,
      opts: Record<string, unknown>
    ) => {
      setCenter: (c: { lat: number; lng: number }) => void;
      setZoom: (z: number) => void;
      setHeading?: (h: number) => void;
      setMapTypeId: (id: string) => void;
    };
  };
}

let gmapsScriptPromise: Promise<void> | null = null;

function loadGoogleMapsJsScript(apiKey: string): Promise<void> {
  const gm = (window as unknown as { google?: GoogleMapsGlobal }).google?.maps;
  if (gm?.Map || gm?.importLibrary) return Promise.resolve();
  if (gmapsScriptPromise) return gmapsScriptPromise;
  gmapsScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey.trim())}&v=weekly&loading=async`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gmapsScriptPromise = null;
      reject(new Error('Failed to load Google Maps JavaScript API.'));
    };
    document.head.appendChild(script);
  });
  return gmapsScriptPromise;
}

export class SceneController {
  private readonly map: maplibregl.Map;
  private readonly overlay: MapboxOverlay;
  private readonly containerEl: HTMLElement;
  private readonly onNotice?: (message: string, level: NoticeLevel) => void;
  private readonly onContextLost?: (lost: boolean) => void;
  private readonly onLaneInspect?: (info: LaneInspectInfo | null) => void;
  private readonly onCameraChange?: (state: {
    zoom: number;
    pitch: number;
    bearing: number;
    lod: LodMode;
  }) => void;

  private theme: ThemeId;
  private colorMode: ColorMode;
  private basemapConfig: BasemapConfig;
  private coordMode: CoordMode = 'wgs84';
  private anchorLon = 0;
  private anchorLat = 0;
  private freeFlowSpeedMps = 13.89;
  private boundsMeters: MeterBounds = { minX: -250, maxX: 250, minY: -250, maxY: 250 };

  private currentLod: LodMode = '3d';
  private vehicles: InterpolatedVehicle[] = [];
  private selectionBbox: OsmBbox | null = null;
  private frameSeq = 0;

  private lanePaths: LanePathDatum[] = [];
  private junctionPolygons: JunctionDatum[] = [];
  private crosswalkStripes: CrosswalkStripeDatum[] = [];
  private signalPoints: SignalDatum[] = [];
  private stopLines: StopLineDatum[] = [];
  private parkPolygons: ParkDatum[] = [];
  private gridLines: GridLineDatum[] = [];
  private staticLayers: Layer[] = [];
  private activeMeshes: Record<VehicleTypeCode, MeshGeometry> = { ...VEHICLE_MESHES };
  private tlLogics: Record<string, { duration: number; state: string }[]> = {};
  private simTimeSec = 0;

  private gmapsDiv: HTMLDivElement | null = null;
  private gmapsMap: {
    setCenter: (c: { lat: number; lng: number }) => void;
    setZoom: (z: number) => void;
    setHeading?: (h: number) => void;
    setMapTypeId: (id: string) => void;
  } | null = null;
  private gmapsEnabled = false;
  private roadColorMode: RoadColorMode = 'neutral';
  private liveLaneObservations: Map<string, LaneObservation> | null = null;
  private obsSeq = 0;
  private pinnedLaneId: string | null = null;

  private readonly frameDeltasMs: number[] = [];
  private lastFrameTimestamp = 0;

  private tileErrorTimes: number[] = [];
  private circuitTripped = false;
  private orbitRafId: number | null = null;
  private lastOrbitTs = 0;
  private followedVehId: number | null = null;
  private followEaseUntil = 0;
  private destroyed = false;

  private readonly handleMapErrorBound: (ev: MapErrorEvent) => void;
  private readonly handleCameraBound: () => void;
  private readonly handleUserInteractBound: () => void;
  private readonly handleContextLostBound: (ev: Event) => void;
  private readonly handleContextRestoredBound: () => void;

  constructor(options: SceneControllerOptions) {
    this.containerEl = options.container;
    this.theme = options.theme ?? 'paper';
    this.colorMode = options.colorMode ?? 'speed';
    this.basemapConfig = options.basemapConfig ?? { provider: 'osm-free' };
    this.onNotice = options.onNotice;
    this.onContextLost = options.onContextLost;
    this.onLaneInspect = options.onLaneInspect;
    this.onCameraChange = options.onCameraChange;

    this.map = new maplibregl.Map({
      container: options.container,
      style: buildBasemapStyle(this.theme, this.basemapConfig),
      center: [0, 0],
      zoom: 16.2,
      pitch: 56,
      bearing: -28,
      maxPitch: 75,
      attributionControl: false,
      canvasContextAttributes: {
        preserveDrawingBuffer: true,
        antialias: true,
      },
    });

    this.overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
    });
    this.map.addControl(this.overlay as unknown as IControl);

    this.currentLod = this.map.getZoom() >= LOD_ENTER_3D_ZOOM ? '3d' : 'dots';

    this.handleMapErrorBound = (ev) => this.handleMapError(ev);
    this.handleCameraBound = () => this.handleCameraMove();
    this.handleUserInteractBound = () => {
      this.stopOrbit();
      this.followedVehId = null;
    };
    this.handleContextLostBound = (ev) => {
      ev.preventDefault();
      this.stopOrbit();
      this.onContextLost?.(true);
      this.onNotice?.('WebGL context lost — rendering paused until restored.', 'error');
    };
    this.handleContextRestoredBound = () => {
      this.onContextLost?.(false);
      this.onNotice?.('WebGL context restored.', 'info');
      this.rebuildStaticLayers();
      this.pushLayers();
      this.map.triggerRepaint();
    };

    this.map.on('error', this.handleMapErrorBound);
    this.map.on('zoom', this.handleCameraBound);
    this.map.on('move', this.handleCameraBound);
    this.map.on('dragstart', this.handleUserInteractBound);
    this.map.on('wheel', this.handleUserInteractBound);
    this.map.on('touchstart', this.handleUserInteractBound);
    this.map.on('rotatestart', this.handleUserInteractBound);

    const canvas = this.map.getCanvas();
    canvas.addEventListener('webglcontextlost', this.handleContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestoredBound, false);
  }

  /** Optional hook to swap in external GLB v2 models per agent class at runtime. */
  async loadCustomGlbModel(code: VehicleTypeCode, url: string): Promise<boolean> {
    const mesh = await loadGlbMesh(url, VEHICLE_LENGTH_M[code], VEHICLE_WIDTH_M[code]);
    if (mesh && !this.destroyed) {
      this.activeMeshes[code] = mesh;
      this.frameSeq++;
      this.pushLayers();
      return true;
    }
    return false;
  }

  setTheme(theme: ThemeId): void {
    if (this.destroyed) return;
    const changed = theme !== this.theme || this.circuitTripped;
    this.theme = theme;
    if (theme !== 'blueprint') {
      this.circuitTripped = false;
      this.tileErrorTimes = [];
    }
    if (changed) {
      if (this.gmapsEnabled && this.gmapsMap) {
        this.gmapsMap.setMapTypeId(this.theme === 'slate' ? 'satellite' : 'roadmap');
      } else {
        this.map.setStyle(buildBasemapStyle(this.theme, this.basemapConfig));
      }
    }
    this.rebuildStaticLayers();
    this.pushLayers();
  }

  setColorMode(colorMode: ColorMode): void {
    if (this.destroyed || this.colorMode === colorMode) return;
    this.colorMode = colorMode;
    this.pushLayers();
  }

  setBasemapConfig(config: BasemapConfig): void {
    if (this.destroyed) return;
    this.basemapConfig = { ...config };
    this.circuitTripped = false;
    this.tileErrorTimes = [];
    if (this.theme !== 'blueprint') {
      this.map.setStyle(buildBasemapStyle(this.theme, this.basemapConfig));
    }
    this.rebuildStaticLayers();
    this.pushLayers();
  }

  async setGoogleMapsJsEnabled(
    enabled: boolean,
    apiKey?: string,
    mapType: 'roadmap' | 'satellite' = 'roadmap'
  ): Promise<boolean> {
    if (this.destroyed) return false;
    if (!enabled) {
      this.gmapsEnabled = false;
      if (this.gmapsDiv) this.gmapsDiv.style.display = 'none';
      this.containerEl.style.background = '';
      this.containerEl.style.zIndex = '';
      this.map.setMaxPitch(75);
      this.map.dragRotate.enable();
      this.map.touchPitch.enable();
      this.map.setStyle(buildBasemapStyle(this.theme, this.basemapConfig));
      this.rebuildStaticLayers();
      this.pushLayers();
      return false;
    }
    const key = apiKey?.trim();
    if (!key) {
      this.onNotice?.('Add a Google Maps API key (or VITE_GOOGLE_MAPS_DEMO_KEY) to toggle Google Maps.', 'warning');
      return false;
    }
    await loadGoogleMapsJsScript(key);
    if (!this.gmapsDiv) {
      this.gmapsDiv = document.createElement('div');
      this.gmapsDiv.style.position = 'absolute';
      this.gmapsDiv.style.inset = '0';
      this.gmapsDiv.style.zIndex = '0';
      this.gmapsDiv.style.pointerEvents = 'none';
      this.containerEl.parentElement?.insertBefore(this.gmapsDiv, this.containerEl);
    }
    this.containerEl.style.zIndex = '1';
    this.containerEl.style.background = 'transparent';
    this.gmapsDiv.style.display = 'block';
    const gm = (window as unknown as { google?: GoogleMapsGlobal }).google?.maps;
    const MapCtor = gm?.importLibrary
      ? (await gm.importLibrary('maps')).Map
      : gm?.Map;
    if (!this.gmapsMap && MapCtor) {
      const c = this.map.getCenter();
      this.gmapsMap = new MapCtor(this.gmapsDiv, {
        center: { lat: c.lat, lng: c.lng },
        zoom: this.map.getZoom() + 1,
        isFractionalZoomEnabled: true,
        mapTypeId: mapType,
        disableDefaultUI: true,
        gestureHandling: 'none',
        keyboardShortcuts: false,
      });
    }
    this.gmapsMap?.setMapTypeId(mapType);
    this.gmapsEnabled = true;
    this.stopOrbit();
    // Lock to strict 2D top-down plan view so raster/roadmap tiles align 1:1 with overlay layers
    this.map.setStyle({ version: 8, name: 'Transparent Overlay', sources: {}, layers: [] });
    this.map.setPitch(0);
    this.map.setBearing(0);
    this.map.setMaxPitch(0);
    this.map.dragRotate.disable();
    this.map.touchPitch.disable();
    this.syncGoogleMapsCamera();
    this.rebuildStaticLayers();
    this.pushLayers();
    return true;
  }

  isGoogleMapsEnabled(): boolean {
    return this.gmapsEnabled;
  }

  private syncGoogleMapsCamera(): void {
    if (!this.gmapsEnabled || !this.gmapsMap) return;
    const c = this.map.getCenter();
    this.gmapsMap.setCenter({ lat: c.lat, lng: c.lng });
    // Google Maps JS API zoom level is +1 relative to MapLibre 512px tile zoom
    this.gmapsMap.setZoom(this.map.getZoom() + 1);
    this.gmapsMap.setHeading?.(this.map.getBearing());
  }

  setRoadColorMode(mode: RoadColorMode): void {
    if (this.destroyed || this.roadColorMode === mode) return;
    this.roadColorMode = mode;
    if (mode === 'neutral') {
      this.pinnedLaneId = null;
      this.onLaneInspect?.(null);
    }
    this.rebuildStaticLayers();
    this.pushLayers();
  }

  clearPinnedLaneInspect(): void {
    if (this.pinnedLaneId !== null) {
      this.pinnedLaneId = null;
      this.onLaneInspect?.(null);
    }
  }

  setLiveLaneObservations(obs: Map<string, LaneObservation> | null): void {
    if (this.destroyed) return;
    this.liveLaneObservations = obs;
    this.obsSeq++;
    this.rebuildStaticLayers();
    this.pushLayers();
  }

  loadBundle(bundle: SumoVizBundle, fitCamera = true): void {
    if (this.destroyed) return;
    this.pinnedLaneId = null;
    this.onLaneInspect?.(null);
    this.coordMode = bundle.manifest.coordMode;
    // Map local_xy onto the (0, 0) equator anchor so meter projection & Blueprint grid share one code path
    if (this.coordMode === 'local_xy') {
      this.anchorLon = 0;
      this.anchorLat = 0;
    } else {
      this.anchorLon = bundle.manifest.originLon;
      this.anchorLat = bundle.manifest.originLat;
    }
    this.freeFlowSpeedMps =
      Number.isFinite(bundle.manifest.freeFlowSpeedMps) && bundle.manifest.freeFlowSpeedMps > 0
        ? bundle.manifest.freeFlowSpeedMps
        : 13.89;

    const networkExt = bundle.manifest.network as
      | (NonNullable<SumoVizBundle['manifest']['network']> & {
          tlLogics?: Record<string, { duration: number; state: string }[]>;
        })
      | undefined;
    this.tlLogics = networkExt?.tlLogics ?? {};
    this.followedVehId = null;

    this.boundsMeters = this.computeMeterBounds(bundle);
    this.lanePaths = this.buildLanePathData(bundle);
    this.junctionPolygons = this.buildJunctionData(bundle);
    this.crosswalkStripes = this.buildCrosswalkStripes(bundle);
    this.signalPoints = this.buildSignalData(bundle);
    this.stopLines = this.buildStopLineData(bundle);
    this.parkPolygons = this.buildParkData(bundle);
    this.gridLines = this.buildGridLineData(this.boundsMeters);
    this.vehicles = [];
    this.frameSeq++;

    this.rebuildStaticLayers();
    this.pushLayers();

    if (fitCamera) {
      this.setCameraPreset(this.gmapsEnabled ? 'plan' : 'hero');
    }
  }

  renderVehicles(vehicles: InterpolatedVehicle[], simTimeSec?: number): void {
    if (this.destroyed) return;
    if (simTimeSec !== undefined && Number.isFinite(simTimeSec)) {
      this.simTimeSec = simTimeSec;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.lastFrameTimestamp > 0) {
      const delta = now - this.lastFrameTimestamp;
      if (delta > 0 && delta < 1000) {
        this.frameDeltasMs.push(delta);
        if (this.frameDeltasMs.length > FRAME_WINDOW_SIZE) {
          this.frameDeltasMs.shift();
        }
      }
    }
    this.lastFrameTimestamp = now;

    this.vehicles = vehicles;
    if (this.followedVehId !== null && vehicles.length > 0) {
      let target = vehicles.find((v) => v.vehId === this.followedVehId);
      if (!target) {
        const moving = vehicles.filter((v) => v.speedMps > 0.5);
        const pool = moving.length > 0 ? moving : vehicles;
        target = pool[Math.floor(Math.random() * pool.length)];
        this.followedVehId = target.vehId;
      }
      if (now >= this.followEaseUntil) {
        const [lon, lat] = metersToLonLat(target.dx, target.dy, this.anchorLon, this.anchorLat);
        this.map.jumpTo({
          center: [lon, lat],
          bearing: this.gmapsEnabled ? 0 : target.headingDeg * 0.25,
        });
      }
    }
    this.frameSeq++;
    this.pushLayers();
  }

  toggleFollowRandomVehicle(): { active: boolean; vehId: number | null } {
    if (this.destroyed) return { active: false, vehId: null };
    if (this.followedVehId !== null) {
      this.followedVehId = null;
      return { active: false, vehId: null };
    }
    const moving = this.vehicles.filter((v) => v.speedMps > 0.5);
    const pool = moving.length > 0 ? moving : this.vehicles;
    if (pool.length === 0) {
      return { active: false, vehId: null };
    }
    const picked = pool[Math.floor(Math.random() * pool.length)];
    this.followedVehId = picked.vehId;
    this.stopOrbit();
    const [lon, lat] = metersToLonLat(picked.dx, picked.dy, this.anchorLon, this.anchorLat);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.followEaseUntil = now + 450;
    if (!this.gmapsEnabled) {
      this.map.easeTo({
        center: [lon, lat],
        zoom: 17.5,
        pitch: 58,
        bearing: picked.headingDeg * 0.25,
        duration: 450,
      });
    } else {
      this.map.easeTo({
        center: [lon, lat],
        duration: 350,
      });
    }
    return { active: true, vehId: picked.vehId };
  }

  setCameraPreset(preset: CameraPreset): void {
    if (this.destroyed) return;
    this.followedVehId = null;
    if (this.gmapsEnabled && preset !== 'plan') {
      void this.setGoogleMapsJsEnabled(false);
      this.onNotice?.('Switched to OpenFreeMap 3D for tilted 3D view (Google Maps is 2D plan-only).', 'info');
    }
    if (preset !== 'orbit') {
      this.stopOrbit();
    }

    const cx = (this.boundsMeters.minX + this.boundsMeters.maxX) / 2;
    const cy = (this.boundsMeters.minY + this.boundsMeters.maxY) / 2;
    const center = metersToLonLat(cx, cy, this.anchorLon, this.anchorLat);
    const fitZoom = this.estimateFitZoom(this.boundsMeters);

    if (preset === 'hero') {
      this.map.easeTo({
        center,
        zoom: fitZoom,
        pitch: 56,
        bearing: -28,
        duration: 650,
      });
    } else if (preset === 'street') {
      this.map.easeTo({
        center,
        zoom: Math.min(18.5, fitZoom + 1.25),
        pitch: 70,
        bearing: 32,
        duration: 650,
      });
    } else if (preset === 'plan') {
      this.map.easeTo({
        center,
        zoom: Math.max(13, fitZoom - 0.3),
        pitch: 0,
        bearing: 0,
        duration: 550,
      });
    } else if (preset === 'orbit') {
      this.map.easeTo({
        center,
        zoom: fitZoom,
        pitch: 52,
        duration: 450,
      });
      this.startOrbit();
    }
  }

  resetView(): void {
    this.setCameraPreset('hero');
  }

  startOrbit(): void {
    if (this.destroyed || this.orbitRafId !== null) return;
    this.lastOrbitTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      if (this.destroyed || this.orbitRafId === null) return;
      const dtSec = Math.max(0, Math.min(0.1, (now - this.lastOrbitTs) / 1000));
      this.lastOrbitTs = now;
      this.map.setBearing(this.map.getBearing() + ORBIT_DEG_PER_SEC * dtSec);
      this.orbitRafId = requestAnimationFrame(tick);
    };
    this.orbitRafId = requestAnimationFrame(tick);
  }

  stopOrbit(): void {
    if (this.orbitRafId !== null) {
      cancelAnimationFrame(this.orbitRafId);
      this.orbitRafId = null;
    }
  }

  getCanvases(): HTMLCanvasElement[] {
    const mapCanvas = this.map.getCanvas();
    const overlayCanvas = this.overlay.getCanvas();
    if (overlayCanvas && overlayCanvas !== mapCanvas) {
      return [mapCanvas, overlayCanvas];
    }
    return [mapCanvas];
  }

  getCurrentLod(): LodMode {
    return this.currentLod;
  }

  getZoom(): number {
    return this.map.getZoom();
  }

  getCenter(): [number, number] {
    const c = this.map.getCenter();
    return [c.lng, c.lat];
  }

  flyToLngLat(lon: number, lat: number, zoom = 15.8, pitch = 18): void {
    this.stopOrbit();
    this.followedVehId = null;
    this.map.easeTo({
      center: [lon, lat],
      zoom,
      pitch,
      bearing: 0,
      duration: 600,
    });
  }

  setSelectionBbox(bbox: OsmBbox | null): void {
    this.selectionBbox = bbox;
    this.pushLayers();
  }

  getP95FrameMs(): number {
    if (this.frameDeltasMs.length === 0) return 0;
    const sorted = [...this.frameDeltasMs].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return sorted[Math.max(0, idx)];
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopOrbit();
    this.followedVehId = null;

    const canvas = this.map.getCanvas();
    canvas.removeEventListener('webglcontextlost', this.handleContextLostBound, false);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestoredBound, false);

    this.map.off('error', this.handleMapErrorBound);
    this.map.off('zoom', this.handleCameraBound);
    this.map.off('move', this.handleCameraBound);
    this.map.off('dragstart', this.handleUserInteractBound);
    this.map.off('wheel', this.handleUserInteractBound);
    this.map.off('touchstart', this.handleUserInteractBound);
    this.map.off('rotatestart', this.handleUserInteractBound);

    this.overlay.finalize();
    this.map.remove();
    this.vehicles = [];
    this.staticLayers = [];
  }

  private handleCameraMove(): void {
    if (this.destroyed) return;
    const zoom = this.map.getZoom();
    let lodChanged = false;
    if (this.currentLod === 'dots' && zoom >= LOD_ENTER_3D_ZOOM) {
      this.currentLod = '3d';
      lodChanged = true;
    } else if (this.currentLod === '3d' && zoom < LOD_EXIT_3D_ZOOM) {
      this.currentLod = 'dots';
      lodChanged = true;
    }
    if (lodChanged) {
      this.pushLayers();
    }
    this.syncGoogleMapsCamera();
    this.onCameraChange?.({
      zoom,
      pitch: this.map.getPitch(),
      bearing: this.map.getBearing(),
      lod: this.currentLod,
    });
  }

  private handleMapError(ev: MapErrorEvent): void {
    if (this.destroyed || this.circuitTripped || this.theme === 'blueprint') return;
    const rawMsg = ev.error?.message ?? 'Tile request error';
    const isTileOrNetwork =
      Boolean((ev as { sourceId?: string }).sourceId) ||
      /tile|fetch|network|failed to load|http|401|403|404|429|5\d\d|cors/i.test(rawMsg);

    if (!isTileOrNetwork) return;

    const now = Date.now();
    this.tileErrorTimes = this.tileErrorTimes.filter((ts) => now - ts <= TILE_ERROR_WINDOW_MS);
    this.tileErrorTimes.push(now);

    if (this.tileErrorTimes.length >= TILE_ERROR_THRESHOLD) {
      this.circuitTripped = true;
      this.theme = 'blueprint';
      this.map.setStyle(createBlueprintStyle());
      this.rebuildStaticLayers();
      this.pushLayers();
      this.onNotice?.(
        `Basemap tiles unreachable (${sanitizeErrorMessage(rawMsg)}) — switched to offline Blueprint drafting mode.`,
        'warning'
      );
    }
  }

  private computeMeterBounds(bundle: SumoVizBundle): MeterBounds {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const lanes = bundle.manifest.network?.lanes;
    if (lanes && lanes.length > 0) {
      for (const lane of lanes) {
        const pts = lane.pts;
        for (let i = 0; i + 1 < pts.length; i += 2) {
          const x = pts[i];
          const y = pts[i + 1];
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (!Number.isFinite(minX)) {
      const n = bundle.dxMeters.length;
      const step = Math.max(1, Math.floor(n / 4000));
      for (let i = 0; i < n; i += step) {
        const x = bundle.dxMeters[i];
        const y = bundle.dyMeters[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    if (!Number.isFinite(minX)) {
      return { minX: -250, maxX: 250, minY: -250, maxY: 250 };
    }

    const spanX = Math.max(80, maxX - minX);
    const spanY = Math.max(80, maxY - minY);
    const padX = Math.max(30, spanX * 0.08);
    const padY = Math.max(30, spanY * 0.08);
    return {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
    };
  }

  private estimateFitZoom(bounds: MeterBounds): number {
    const span = Math.max(120, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    const container = this.map.getContainer();
    const minPx = Math.max(320, Math.min(container.clientWidth || 960, container.clientHeight || 640));
    const metersPerPixel = (span * 1.15) / minPx;
    const cosLat = Math.max(0.15, Math.cos((this.anchorLat * Math.PI) / 180));
    const worldMpp = (156543.03392 * cosLat) / metersPerPixel;
    const zoom = Math.log2(worldMpp);
    if (!Number.isFinite(zoom)) return 16.2;
    return Math.max(13.0, Math.min(18.2, zoom));
  }

  private smoothLanePts(pts: number[]): number[] {
    const n = Math.floor(pts.length / 2);
    if (n < 3) return pts;
    // Endpoint-preserving Chaikin subdivision removes jagged OSM kinks while keeping exact intersection connectors
    const out: number[] = [pts[0], pts[1]];
    for (let i = 0; i < n - 1; i++) {
      const x0 = pts[i * 2];
      const y0 = pts[i * 2 + 1];
      const x1 = pts[(i + 1) * 2];
      const y1 = pts[(i + 1) * 2 + 1];
      if (i > 0) {
        out.push(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1);
      }
      if (i < n - 2) {
        out.push(0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1);
      }
    }
    out.push(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
    return out;
  }

  private buildLanePathData(bundle: SumoVizBundle): LanePathDatum[] {
    const lanes = bundle.manifest.network?.lanes;
    if (!lanes || lanes.length === 0) return [];
    const out: LanePathDatum[] = [];
    for (const lane of lanes) {
      if (lane.pts.length < 4) continue;
      const pts = this.smoothLanePts(lane.pts);
      const casingPath: [number, number, number][] = [];
      const bedPath: [number, number, number][] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const [lon, lat] = metersToLonLat(pts[i], pts[i + 1], this.anchorLon, this.anchorLat);
        casingPath.push([lon, lat, 0.12]);
        bedPath.push([lon, lat, 0.28]);
      }
      if (bedPath.length >= 2) {
        out.push({
          id: lane.id,
          casingPath,
          bedPath,
          width: lane.width && Number.isFinite(lane.width) && lane.width > 0 ? lane.width : 3.2,
          motorized: lane.motorized,
          speedLimit: lane.speedLimit,
          simSpeedMps: lane.simSpeedMps,
          simSampleCount: lane.simSampleCount,
          obsSpeedMps: lane.obsSpeedMps,
          obsFreeFlowMps: lane.obsFreeFlowMps,
          obsConfidence: lane.obsConfidence,
          obsClosure: lane.obsClosure,
        });
      }
    }
    return out;
  }

  private buildJunctionData(bundle: SumoVizBundle): JunctionDatum[] {
    const junctions = bundle.manifest.network?.junctions;
    if (!junctions || junctions.length === 0) return [];
    const out: JunctionDatum[] = [];
    for (const j of junctions) {
      const pts = j.pts;
      if (pts.length < 6) continue;
      const casingPolygon: [number, number, number][] = [];
      const bedPolygon: [number, number, number][] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const [lon, lat] = metersToLonLat(pts[i], pts[i + 1], this.anchorLon, this.anchorLat);
        casingPolygon.push([lon, lat, 0.12]);
        bedPolygon.push([lon, lat, 0.28]);
      }
      if (bedPolygon.length >= 3) {
        out.push({ casingPolygon, bedPolygon });
      }
    }
    return out;
  }

  private buildCrosswalkStripes(bundle: SumoVizBundle): CrosswalkStripeDatum[] {
    const crosswalks = bundle.manifest.network?.crosswalks;
    if (!crosswalks || crosswalks.length === 0) return [];
    const stripes: CrosswalkStripeDatum[] = [];
    const stripeWidthM = 0.45;
    const stripePitchM = 0.95;

    for (const cw of crosswalks) {
      const pts = cw.pts;
      if (pts.length < 4) continue;
      const halfBarLen = (cw.width && Number.isFinite(cw.width) && cw.width > 0 ? cw.width : 2.6) * 0.46;

      for (let i = 0; i + 3 < pts.length; i += 2) {
        const x0 = pts[i];
        const y0 = pts[i + 1];
        const x1 = pts[i + 2];
        const y1 = pts[i + 3];
        const dx = x1 - x0;
        const dy = y1 - y0;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 1.2) continue;

        const ux = dx / segLen;
        const uy = dy / segLen;
        const nx = -uy * halfBarLen;
        const ny = ux * halfBarLen;
        const halfSw = stripeWidthM * 0.5;

        for (let d = 0.5; d <= segLen - 0.5; d += stripePitchM) {
          const cx = x0 + ux * d;
          const cy = y0 + uy * d;
          const ax = ux * halfSw;
          const ay = uy * halfSw;
          const c0 = metersToLonLat(cx - ax - nx, cy - ay - ny, this.anchorLon, this.anchorLat);
          const c1 = metersToLonLat(cx + ax - nx, cy + ay - ny, this.anchorLon, this.anchorLat);
          const c2 = metersToLonLat(cx + ax + nx, cy + ay + ny, this.anchorLon, this.anchorLat);
          const c3 = metersToLonLat(cx - ax + nx, cy - ay + ny, this.anchorLon, this.anchorLat);
          stripes.push({
            polygon: [
              [c0[0], c0[1], 0.36],
              [c1[0], c1[1], 0.36],
              [c2[0], c2[1], 0.36],
              [c3[0], c3[1], 0.36],
            ],
          });
          if (stripes.length >= 6000) return stripes;
        }
      }
    }
    return stripes;
  }

  private buildSignalData(bundle: SumoVizBundle): SignalDatum[] {
    const signals = bundle.manifest.network?.signals;
    if (!signals || signals.length === 0) return [];
    const out: SignalDatum[] = [];
    for (const sig of signals) {
      if (!Number.isFinite(sig.dx) || !Number.isFinite(sig.dy)) continue;
      const [lon, lat] = metersToLonLat(sig.dx, sig.dy, this.anchorLon, this.anchorLat);
      out.push({ pos: [lon, lat, 0.48] });
    }
    return out;
  }

  private buildStopLineData(bundle: SumoVizBundle): StopLineDatum[] {
    const stopLines = bundle.manifest.network?.stopLines;
    if (!stopLines || stopLines.length === 0) return [];
    const out: StopLineDatum[] = [];
    for (const sl of stopLines) {
      const pts = sl.pts;
      if (pts.length < 4) continue;
      const p0 = metersToLonLat(pts[0], pts[1], this.anchorLon, this.anchorLat);
      const p1 = metersToLonLat(pts[2], pts[3], this.anchorLon, this.anchorLat);
      const slExt = sl as typeof sl & { tlId?: string; linkIndex?: number };
      out.push({
        path: [
          [p0[0], p0[1], 0.4],
          [p1[0], p1[1], 0.4],
        ],
        axis: sl.axis === 1 ? 1 : 0,
        tlId: slExt.tlId,
        linkIndex: slExt.linkIndex,
      });
    }
    return out;
  }

  private buildParkData(bundle: SumoVizBundle): ParkDatum[] {
    const parks = bundle.manifest.network?.parks;
    if (!parks || parks.length === 0) return [];
    const out: ParkDatum[] = [];
    for (const park of parks) {
      const pts = park.pts;
      if (pts.length < 6) continue;
      const polygon: [number, number, number][] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const [lon, lat] = metersToLonLat(pts[i], pts[i + 1], this.anchorLon, this.anchorLat);
        polygon.push([lon, lat, 0.05]);
      }
      if (polygon.length >= 3) {
        out.push({ polygon });
      }
    }
    return out;
  }

  private buildGridLineData(bounds: MeterBounds): GridLineDatum[] {
    const minorStep = 25;
    const majorStep = 100;
    const xStart = Math.floor(Math.min(bounds.minX, -300) / majorStep) * majorStep;
    const xEnd = Math.ceil(Math.max(bounds.maxX, 300) / majorStep) * majorStep;
    const yStart = Math.floor(Math.min(bounds.minY, -300) / majorStep) * majorStep;
    const yEnd = Math.ceil(Math.max(bounds.maxY, 300) / majorStep) * majorStep;

    // Guard against huge extents flooding PathLayer
    const maxSpan = 2400;
    const clampedXStart = Math.max(xStart, Math.floor((bounds.minX + bounds.maxX) / 2 - maxSpan / 2));
    const clampedXEnd = Math.min(xEnd, Math.ceil((bounds.minX + bounds.maxX) / 2 + maxSpan / 2));
    const clampedYStart = Math.max(yStart, Math.floor((bounds.minY + bounds.maxY) / 2 - maxSpan / 2));
    const clampedYEnd = Math.min(yEnd, Math.ceil((bounds.minY + bounds.maxY) / 2 + maxSpan / 2));

    const lines: GridLineDatum[] = [];
    for (let x = clampedXStart; x <= clampedXEnd; x += minorStep) {
      const p0 = metersToLonLat(x, clampedYStart, this.anchorLon, this.anchorLat);
      const p1 = metersToLonLat(x, clampedYEnd, this.anchorLon, this.anchorLat);
      lines.push({
        path: [
          [p0[0], p0[1], 0.08],
          [p1[0], p1[1], 0.08],
        ],
        major: Math.abs(x % majorStep) < 1e-6,
      });
    }
    for (let y = clampedYStart; y <= clampedYEnd; y += minorStep) {
      const p0 = metersToLonLat(clampedXStart, y, this.anchorLon, this.anchorLat);
      const p1 = metersToLonLat(clampedXEnd, y, this.anchorLon, this.anchorLat);
      lines.push({
        path: [
          [p0[0], p0[1], 0.08],
          [p1[0], p1[1], 0.08],
        ],
        major: Math.abs(y % majorStep) < 1e-6,
      });
    }
    return lines;
  }

  private getMergedLaneObs(d: LanePathDatum): {
    obsSpeedMps?: number;
    obsFreeFlowMps?: number;
    obsConfidence?: number;
    obsClosure: boolean;
  } {
    const live = this.liveLaneObservations?.get(d.id);
    if (live) {
      return {
        obsSpeedMps: live.obsSpeedMps,
        obsFreeFlowMps: live.obsFreeFlowMps,
        obsConfidence: live.obsConfidence,
        obsClosure: live.obsClosure,
      };
    }
    return {
      obsSpeedMps: d.obsSpeedMps,
      obsFreeFlowMps: d.obsFreeFlowMps,
      obsConfidence: d.obsConfidence,
      obsClosure: Boolean(d.obsClosure),
    };
  }

  private buildLaneInspect(d: LanePathDatum, x: number, y: number): LaneInspectInfo {
    const merged = this.getMergedLaneObs(d);
    return {
      id: d.id,
      x,
      y,
      roadColorMode: this.roadColorMode,
      speedLimit: d.speedLimit,
      simSpeedMps: d.simSpeedMps,
      simSampleCount: d.simSampleCount,
      obsSpeedMps: merged.obsSpeedMps,
      obsFreeFlowMps: merged.obsFreeFlowMps,
      obsConfidence: merged.obsConfidence,
      obsClosure: merged.obsClosure,
    };
  }

  private resolveLaneBedColor(d: LanePathDatum): [number, number, number, number] {
    const meta = THEME_META[this.theme];
    if (this.roadColorMode === 'neutral') {
      return meta.roadRgba;
    }

    const noDataRgba = getNoDataRoadRgba(this.theme);
    if (d.motorized === false) {
      return noDataRgba;
    }

    if (this.roadColorMode === 'sim-speed') {
      if (typeof d.simSpeedMps !== 'number' || !Number.isFinite(d.simSpeedMps)) {
        return noDataRgba;
      }
      const ref =
        typeof d.speedLimit === 'number' && Number.isFinite(d.speedLimit) && d.speedLimit > 0
          ? d.speedLimit
          : this.freeFlowSpeedMps;
      const [r, g, b] = sampleRoadSpeedColorRgb(d.simSpeedMps / Math.max(1, ref), this.theme);
      return [r, g, b, 248];
    }

    const { obsSpeedMps, obsFreeFlowMps, obsConfidence, obsClosure } = this.getMergedLaneObs(d);

    // Strict confidence abstention: never tint unmatched, missing, NaN, or low-confidence segments
    if (
      typeof obsSpeedMps !== 'number' ||
      !Number.isFinite(obsSpeedMps) ||
      typeof obsConfidence !== 'number' ||
      !Number.isFinite(obsConfidence) ||
      obsConfidence < DEFAULT_MIN_CONFIDENCE
    ) {
      return noDataRgba;
    }

    if (this.roadColorMode === 'tomtom-speed') {
      if (obsClosure) {
        return getClosureRoadRgba(this.theme);
      }
      const refFf =
        typeof obsFreeFlowMps === 'number' && Number.isFinite(obsFreeFlowMps) && obsFreeFlowMps > 0
          ? obsFreeFlowMps
          : this.freeFlowSpeedMps;
      const [r, g, b] = sampleRoadSpeedColorRgb(obsSpeedMps / Math.max(1, refFf), this.theme);
      return [r, g, b, 248];
    }

    // calibration-error: diverging Sim - Obs (km/h) over matched motorized active segments only
    if (obsClosure || typeof d.simSpeedMps !== 'number' || !Number.isFinite(d.simSpeedMps)) {
      return noDataRgba;
    }
    const deltaKmh = (d.simSpeedMps - obsSpeedMps) * 3.6;
    const [r, g, b] = sampleCalibrationErrorRgb(deltaKmh, this.theme);
    return [r, g, b, 248];
  }

  private rebuildStaticLayers(): void {
    const meta = THEME_META[this.theme];
    const layers: Layer[] = [];

    if ((this.theme === 'blueprint' || this.coordMode === 'local_xy') && this.gridLines.length > 0) {
      layers.push(
        new PathLayer<GridLineDatum>({
          id: 'sumo-blueprint-grid',
          data: this.gridLines,
          getPath: (d) => d.path,
          getColor: (d) => (d.major ? meta.gridMajorRgba : meta.gridMinorRgba),
          getWidth: (d) => (d.major ? 1.5 : 0.75),
          widthUnits: 'pixels',
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getColor: [this.theme] },
        })
      );
    }

    if (this.parkPolygons.length > 0) {
      layers.push(
        new PolygonLayer<ParkDatum>({
          id: 'sumo-parks',
          data: this.parkPolygons,
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: false,
          getFillColor: meta.parkFillRgba,
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getFillColor: [this.theme] },
        })
      );
    }

    if (this.lanePaths.length > 0) {
      layers.push(
        new PathLayer<LanePathDatum>({
          id: 'sumo-lane-casings',
          data: this.lanePaths,
          getPath: (d) => d.casingPath,
          getColor: meta.roadCasingRgba,
          getWidth: (d) => d.width + 1.4,
          widthUnits: 'meters',
          capRounded: true,
          jointRounded: true,
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getColor: [this.theme] },
        })
      );
    }

    if (this.junctionPolygons.length > 0) {
      layers.push(
        new PolygonLayer<JunctionDatum>({
          id: 'sumo-junction-casings',
          data: this.junctionPolygons,
          getPolygon: (d) => d.casingPolygon,
          filled: true,
          stroked: true,
          getFillColor: meta.roadCasingRgba,
          getLineColor: meta.roadCasingRgba,
          getLineWidth: 1.4,
          lineWidthUnits: 'meters',
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getFillColor: [this.theme], getLineColor: [this.theme] },
        })
      );
    }

    if (this.lanePaths.length > 0) {
      layers.push(
        new PathLayer<LanePathDatum>({
          id: 'sumo-lane-beds',
          data: this.lanePaths,
          getPath: (d) => d.bedPath,
          getColor: (d) => this.resolveLaneBedColor(d),
          getWidth: (d) => d.width + 0.15,
          widthUnits: 'meters',
          capRounded: true,
          jointRounded: true,
          pickable: this.roadColorMode !== 'neutral',
          onHover: (info) => {
            if (this.pinnedLaneId !== null) return;
            if (this.roadColorMode === 'neutral' || !info?.object) {
              this.onLaneInspect?.(null);
              return;
            }
            this.onLaneInspect?.(this.buildLaneInspect(info.object as LanePathDatum, info.x, info.y));
          },
          onClick: (info) => {
            if (this.roadColorMode === 'neutral' || !info?.object) {
              this.clearPinnedLaneInspect();
              return;
            }
            const d = info.object as LanePathDatum;
            if (this.pinnedLaneId === d.id) {
              this.clearPinnedLaneInspect();
              return;
            }
            this.pinnedLaneId = d.id;
            this.onLaneInspect?.(this.buildLaneInspect(d, info.x, info.y));
          },
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getColor: [this.theme, this.roadColorMode, this.obsSeq] },
        })
      );

      if (this.roadColorMode === 'tomtom-speed') {
        const closedLanes = this.lanePaths.filter((d) => {
          if (d.motorized === false) return false;
          const m = this.getMergedLaneObs(d);
          return (
            m.obsClosure &&
            typeof m.obsConfidence === 'number' &&
            Number.isFinite(m.obsConfidence) &&
            m.obsConfidence >= DEFAULT_MIN_CONFIDENCE
          );
        });
        if (closedLanes.length > 0) {
          layers.push(
            new PathLayer<LanePathDatum>({
              id: 'sumo-closure-stripes',
              data: closedLanes,
              getPath: (d) => d.bedPath.map(([lon, lat, z]) => [lon, lat, z + 0.04] as [number, number, number]),
              getColor: this.theme === 'slate' ? [15, 23, 42, 235] : [255, 255, 255, 235],
              getWidth: (d) => Math.max(0.8, d.width * 0.28),
              widthUnits: 'meters',
              capRounded: false,
              pickable: false,
              parameters: { depthWriteEnabled: false },
              updateTriggers: { getColor: [this.theme] },
            })
          );
        }
      }
    }

    if (this.junctionPolygons.length > 0) {
      layers.push(
        new PolygonLayer<JunctionDatum>({
          id: 'sumo-junction-beds',
          data: this.junctionPolygons,
          getPolygon: (d) => d.bedPolygon,
          filled: true,
          stroked: false,
          getFillColor: meta.roadRgba,
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getFillColor: [this.theme] },
        })
      );
    }

    if (this.crosswalkStripes.length > 0) {
      layers.push(
        new PolygonLayer<CrosswalkStripeDatum>({
          id: 'sumo-crosswalk-stripes',
          data: this.crosswalkStripes,
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: false,
          getFillColor: meta.crosswalkRgba,
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: { getFillColor: [this.theme] },
        })
      );
    }

    if (this.signalPoints.length > 0 && this.stopLines.length === 0) {
      layers.push(
        new ScatterplotLayer<SignalDatum>({
          id: 'sumo-signals',
          data: this.signalPoints,
          getPosition: (d) => d.pos,
          getRadius: 2.2,
          radiusUnits: 'meters',
          radiusMinPixels: 2,
          radiusMaxPixels: 6,
          getFillColor: meta.signalRgba,
          getLineColor: meta.crosswalkRgba,
          getLineWidth: 1.0,
          lineWidthUnits: 'pixels',
          stroked: true,
          filled: true,
          pickable: false,
          updateTriggers: { getFillColor: [this.theme], getLineColor: [this.theme] },
        })
      );
    }

    this.staticLayers = layers;
  }

  private pushLayers(): void {
    if (this.destroyed) return;
    const meta = THEME_META[this.theme];
    const layers: Layer[] = [...this.staticLayers];

    if (this.stopLines.length > 0) {
      // 64s fallback cycle: 28s Green -> 4s Amber -> 32s Red (orthogonal phases)
      const cycle = ((this.simTimeSec % 64) + 64) % 64;
      const greenRgba: [number, number, number, number] = meta.isDark ? [129, 201, 149, 245] : [19, 115, 51, 245];
      const amberRgba: [number, number, number, number] = meta.isDark ? [253, 214, 99, 245] : [227, 116, 0, 245];
      const redRgba: [number, number, number, number] = meta.isDark ? [242, 139, 130, 245] : [165, 14, 14, 245];
      const resolveStopLineColor = (d: StopLineDatum): [number, number, number, number] => {
        const phases = d.tlId ? this.tlLogics[d.tlId] : undefined;
        if (d.tlId && d.linkIndex !== undefined && phases && phases.length > 0) {
          let totalDur = 0;
          for (let i = 0; i < phases.length; i++) {
            totalDur += phases[i].duration;
          }
          if (totalDur > 0) {
            const t = ((this.simTimeSec % totalDur) + totalDur) % totalDur;
            let acc = 0;
            let activePhase = phases[phases.length - 1];
            for (let i = 0; i < phases.length; i++) {
              acc += phases[i].duration;
              if (t < acc) {
                activePhase = phases[i];
                break;
              }
            }
            const ch = activePhase.state[d.linkIndex];
            if (ch === 'G' || ch === 'g') return greenRgba;
            if (ch === 'y' || ch === 'Y') return amberRgba;
            return redRgba;
          }
        }
        const t = d.axis === 0 ? cycle : (cycle + 32) % 64;
        if (t < 28) return greenRgba;
        if (t < 32) return amberRgba;
        return redRgba;
      };
      const phaseBucket = Math.floor(this.simTimeSec * 2);
      layers.push(
        new PathLayer<StopLineDatum>({
          id: 'sumo-stop-lines',
          data: this.stopLines,
          getPath: (d) => d.path,
          getColor: resolveStopLineColor,
          getWidth: 0.72,
          widthUnits: 'meters',
          widthMinPixels: 2.5,
          capRounded: false,
          pickable: false,
          updateTriggers: { getColor: [phaseBucket, this.theme] },
        })
      );
    }

    const positioned: PositionedVehicle[] = new Array(this.vehicles.length);
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const [lon, lat] = metersToLonLat(v.dx, v.dy, this.anchorLon, this.anchorLat);
      positioned[i] = {
        vehId: v.vehId,
        lon,
        lat,
        headingDeg: v.headingDeg,
        speedRatio: this.freeFlowSpeedMps > 0 ? v.speedMps / this.freeFlowSpeedMps : 0,
        vType: v.vType,
      };
    }

    const resolveColor = (d: PositionedVehicle): [number, number, number] => {
      if (d.vType === 4) {
        return meta.isDark ? [91, 185, 116] : [13, 101, 45];
      }
      if (d.vType === 5) {
        return this.colorMode === 'type'
          ? (meta.isDark ? [242, 139, 130] : [165, 14, 14])
          : sampleSpeedColorRgb(d.speedRatio, this.theme);
      }
      return this.colorMode === 'speed'
        ? sampleSpeedColorRgb(d.speedRatio, this.theme)
        : getVehicleClassRgb(d.vType, this.theme);
    };

    if (this.currentLod === '3d') {
      const buckets: Record<VehicleTypeCode, PositionedVehicle[]> = {
        0: [],
        1: [],
        2: [],
        3: [],
        4: [],
        5: [],
      };
      for (const p of positioned) {
        if (buckets[p.vType]) buckets[p.vType].push(p);
      }

      const meshMaterial = {
        ambient: 0.55,
        diffuse: 0.65,
        shininess: 24,
        specularColor: (meta.isDark ? [42, 42, 42] : [28, 28, 28]) as [number, number, number],
      };

      const shadowColor: [number, number, number, number] = [
        meta.shadowRgba[0],
        meta.shadowRgba[1],
        meta.shadowRgba[2],
        meta.shadowRgba[3],
      ];

      for (const code of VEHICLE_TYPE_CODES) {
        const meshScale = code === 4 ? 1.45 : 1;
        if (buckets[code].length > 0) {
          layers.push(
            new SimpleMeshLayer<PositionedVehicle>({
              id: `sumo-vehicle-shadows-${code}`,
              data: buckets[code],
              mesh: VEHICLE_SHADOW_MESHES[code] as unknown as SimpleMeshLayerProps<PositionedVehicle>['mesh'],
              sizeScale: meshScale,
              getPosition: (d) => [d.lon, d.lat, 0.44],
              getOrientation: (d) => [0, -d.headingDeg, 0],
              getColor: shadowColor,
              material: false,
              pickable: false,
              parameters: { depthWriteEnabled: false },
              updateTriggers: {
                getPosition: [this.frameSeq],
                getOrientation: [this.frameSeq],
                getColor: [this.theme],
              },
            })
          );
        }
        layers.push(
          new SimpleMeshLayer<PositionedVehicle>({
            id: `sumo-vehicles-${code}`,
            data: buckets[code],
            // Geometry wrapper expects MeshAttribute typing
            mesh: this.activeMeshes[code] as unknown as SimpleMeshLayerProps<PositionedVehicle>['mesh'],
            sizeScale: meshScale,
            getPosition: (d) => [d.lon, d.lat, 0.48],
            getOrientation: (d) => [0, -d.headingDeg, 0],
            getColor: resolveColor,
            material: meshMaterial,
            pickable: false,
            updateTriggers: {
              getPosition: [this.frameSeq],
              getOrientation: [this.frameSeq],
              getColor: [this.frameSeq, this.theme, this.colorMode],
            },
          })
        );
      }
    } else if (positioned.length > 0) {
      const centeredDots = positioned.map((d) => {
        const halfLen = VEHICLE_LENGTH_M[d.vType] * 0.5;
        const rad = (d.headingDeg * Math.PI) / 180;
        const [clon, clat] = metersToLonLat(
          -halfLen * Math.sin(rad),
          -halfLen * Math.cos(rad),
          d.lon,
          d.lat
        );
        return { ...d, lon: clon, lat: clat };
      });
      layers.push(
        new ScatterplotLayer<PositionedVehicle>({
          id: 'sumo-vehicle-dots',
          data: centeredDots,
          getPosition: (d) => [d.lon, d.lat, 0.45],
          getRadius: (d) => (d.vType === 4 ? VEHICLE_DOT_RADIUS[d.vType] * 1.45 : VEHICLE_DOT_RADIUS[d.vType]),
          radiusUnits: 'meters',
          radiusMinPixels: 2.5,
          radiusMaxPixels: 14,
          getFillColor: resolveColor,
          getLineColor: meta.dotStrokeRgba,
          getLineWidth: 1.25,
          lineWidthUnits: 'pixels',
          stroked: true,
          filled: true,
          pickable: false,
          updateTriggers: {
            getPosition: [this.frameSeq],
            getRadius: [this.frameSeq],
            getFillColor: [this.frameSeq, this.theme, this.colorMode],
            getLineColor: [this.theme],
          },
        })
      );
    }

    if (this.selectionBbox) {
      const b = this.selectionBbox;
      const ring: [number, number, number][] = [
        [b.west, b.south, 1.5],
        [b.east, b.south, 1.5],
        [b.east, b.north, 1.5],
        [b.west, b.north, 1.5],
        [b.west, b.south, 1.5],
      ];
      layers.push(
        new PolygonLayer<{ polygon: [number, number, number][] }>({
          id: 'osm-selection-bbox',
          data: [{ polygon: ring }],
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: true,
          getFillColor: meta.isDark ? [96, 165, 250, 32] : [29, 78, 216, 26],
          getLineColor: meta.isDark ? [96, 165, 250, 235] : [29, 78, 216, 235],
          lineWidthMinPixels: 2.5,
          getLineWidth: 2.5,
          lineWidthUnits: 'pixels',
          pickable: false,
          parameters: { depthWriteEnabled: false },
          updateTriggers: {
            getPolygon: [b.west, b.south, b.east, b.north],
            getFillColor: [this.theme],
            getLineColor: [this.theme],
          },
        })
      );
    }

    this.overlay.setProps({ layers });
  }
}
