export type CoordMode = 'wgs84' | 'local_xy';
export type ThemeId = 'paper' | 'slate' | 'blueprint';
export type ColorMode = 'speed' | 'type';
export type RoadColorMode = 'neutral' | 'sim-speed' | 'tomtom-speed' | 'calibration-error';
export type VehicleTypeCode = 0 | 1 | 2 | 3 | 4 | 5; // 0: car, 1: bus, 2: truck, 3: bike, 4: pedestrian, 5: rail
export type CameraPreset = 'hero' | 'street' | 'plan' | 'orbit';
export type BasemapProvider = 'osm-free' | 'google-byo' | 'mapbox-byo' | 'custom-byo';

export const VEHICLE_TYPE_NAMES: readonly string[] = [
  'car',
  'bus',
  'truck',
  'bike',
  'pedestrian',
  'rail',
] as const;

export interface NetworkCrosswalk {
  pts: number[];
  width?: number;
}

export interface NetworkSignal {
  dx: number;
  dy: number;
}

export interface TlPhase {
  duration: number;
  state: string;
}

export interface NetworkStopLine {
  /** Two endpoints of the stop-line bar in local meters: [x0, y0, x1, y1] */
  pts: number[];
  /** Approach axis group: 0 = N/S, 1 = E/W (alternates signal phases) */
  axis: 0 | 1;
  tlId?: string;
  linkIndex?: number;
}

export interface NetworkPark {
  pts: number[];
}

export interface NetworkJunction {
  pts: number[];
}

export interface NetworkLane {
  id: string;
  /** Interleaved local meter offsets: [dx0, dy0, dx1, dy1, ...] */
  pts: number[];
  width?: number;
  speedLimit?: number;
  motorized?: boolean;
  simSpeedMps?: number;
  simSampleCount?: number;
  obsSpeedMps?: number;
  obsFreeFlowMps?: number;
  obsConfidence?: number;
  obsClosure?: boolean;
}

export interface CalibrationRegimeStats {
  count: number;
  maeKmh: number;
  rmseKmh: number;
  meanBiasKmh: number;
}

export interface CalibrationSummary {
  source: string;
  capturedAt: string;
  split?: 'in_sample' | 'spatial_holdout' | 'temporal_holdout' | 'live_uncalibrated';
  matchedLanes: number;
  motorizedLanes?: number;
  totalLanes: number;
  coveragePct: number;
  probesRequested: number;
  probesMatched: number;
  rmseKmh: number;
  maeKmh: number;
  p50ErrKmh: number;
  p90ErrKmh: number;
  mapePct: number;
  mapeLanes?: number;
  wapePct?: number;
  biasP10Kmh?: number;
  biasP50Kmh?: number;
  biasP90Kmh?: number;
  maeSeKmh?: number;
  rmseCi95LowKmh?: number;
  rmseCi95HighKmh?: number;
  confErrorCorr?: number | null;
  meanObsKmh: number;
  meanSimKmh: number;
  meanConfidence: number;
  byRegime?: {
    free_flow: CalibrationRegimeStats;
    transition: CalibrationRegimeStats;
    congested: CalibrationRegimeStats;
    unknown?: CalibrationRegimeStats;
  };
  halfRunDriftKmh?: number | null;
  halfRunAbsDriftKmh?: number | null;
  rejectionCounts?: Record<string, number>;
  singleSeedWarning?: boolean;
}

export interface ScenarioKpis {
  spaceMeanSpeedMps: number;
  spaceMeanSpeedKmh: number;
  p50SpeedKmh: number;
  p90SpeedKmh: number;
  meanDelaySec: number;
  bufferTimeIndex: number;
  haltedCountAvg: number;
  haltedSharePct: number;
  peakActiveVehicles: number;
  uniqueVehicles: number;
  totalSteps: number;
  warmupSec: number;
  seedCount: number;
  teleportJumps: number;
  freeFlowSpeedMps: number;
  haltingThresholdMps: number;
}

export interface ScenarioDelta {
  smsDeltaPct: number;
  haltedDeltaPct: number;
  delayDeltaPct: number;
  p50SpeedDeltaPct: number;
  p90SpeedDeltaPct: number;
  btiDeltaPct: number;
  exposureSymmetric: boolean;
  asymmetryReasons: string[];
}

export interface SumoVizManifest {
  schemaVersion: 1;
  name: string;
  description?: string;
  scenarioTag?: string;
  coordMode: CoordMode;
  originLon: number;
  originLat: number;
  dt: number;
  duration: number;
  warmupSec: number;
  seedCount: number;
  freeFlowSpeedMps: number;
  haltingThresholdMps: number;
  vTypes: string[];
  kpis?: ScenarioKpis;
  calibration?: CalibrationSummary;
  network?: {
    lanes: NetworkLane[];
    junctions?: NetworkJunction[];
    crosswalks?: NetworkCrosswalk[];
    signals?: NetworkSignal[];
    stopLines?: NetworkStopLine[];
    tlLogics?: Record<string, TlPhase[]>;
    parks?: NetworkPark[];
  };
}

export interface SumoVizBundle {
  manifest: SumoVizManifest;
  frameCount: number;
  frameTimes: Float32Array;
  frameOffsets: Uint32Array;
  vehId: Uint32Array;
  dxMeters: Float32Array;
  dyMeters: Float32Array;
  headingU16: Uint16Array;
  speedU16: Uint16Array;
  vType: Uint8Array;
  kpis: ScenarioKpis;
  subsampled?: boolean;
}

export type ParseErrorCode =
  | 'MALFORMED_XML'
  | 'XXE_FORBIDDEN'
  | 'OVER_BUDGET_USE_COLAB'
  | 'BAD_MAGIC'
  | 'UNSUPPORTED_SCHEMA'
  | 'DECOMPRESSION_BOMB'
  | 'INVALID_DATA';

export interface StructuredParseError {
  code: ParseErrorCode;
  message: string;
  bytes?: number;
  records?: number;
}

export class SumoLensError extends Error {
  readonly code: ParseErrorCode;
  readonly bytes?: number;
  readonly records?: number;

  constructor(err: StructuredParseError) {
    super(err.message);
    this.name = 'SumoLensError';
    this.code = err.code;
    this.bytes = err.bytes;
    this.records = err.records;
  }

  toStructured(): StructuredParseError {
    return {
      code: this.code,
      message: this.message,
      ...(this.bytes !== undefined ? { bytes: this.bytes } : {}),
      ...(this.records !== undefined ? { records: this.records } : {}),
    };
  }
}

export interface ScenarioPair {
  id: string;
  label: string;
  subtitle: string;
  defaultTheme: ThemeId;
  baseline: SumoVizBundle;
  intervention?: SumoVizBundle;
  cameraHint?: {
    zoom: number;
    pitch: number;
    bearing: number;
  };
}
