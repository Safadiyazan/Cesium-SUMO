import type { ThemeId, VehicleTypeCode } from '../core/types';

export type RgbTuple = [number, number, number];
export type RgbaTuple = [number, number, number, number];

export interface DeltaRamp {
  readonly faster: string;
  readonly neutral: string;
  readonly slower: string;
}

/** Okabe-Ito-derived CVD-safe comparison ramp for delta badges and charts. */
export const DELTA_RAMP: DeltaRamp = {
  faster: '#0072B2',
  neutral: '#8C96A5',
  slower: '#B44B00',
};

/** Speed-ratio stops (v / v_ff) shared across all theme ramps. */
export const SPEED_RAMP_STOPS = [0, 0.4, 0.75, 1] as const;

const SPEED_RAMP_HEX: Record<ThemeId, readonly [string, string, string, string]> = {
  // CVD-safe sequential-diverging flow scale: vermilion -> amber -> bluish-green -> blue
  paper: ['#B44B00', '#D97706', '#009E73', '#0072B2'],
  blueprint: ['#B44B00', '#D97706', '#009E73', '#0072B2'],
  slate: ['#F08C4B', '#F5C451', '#45C4A0', '#56B4E9'],
};

const VEHICLE_CLASS_HEX: Record<ThemeId, Record<VehicleTypeCode, string>> = {
  // "Transit and control the traffic as the heart transports blood and oxygen" — High-Contrast Palette
  paper: {
    0: '#174EA6', // car: Deep Blue
    1: '#B06000', // bus: Transit Amber
    2: '#3C4043', // truck: Architectural Slate
    3: '#137333', // bike: Deep Green
    4: '#0D652D', // pedestrian: Deep Forest Green
    5: '#A50E0E', // rail / tram / metro: Deep Red
  },
  blueprint: {
    0: '#174EA6',
    1: '#B06000',
    2: '#3C4043',
    3: '#137333',
    4: '#0D652D',
    5: '#A50E0E',
  },
  slate: {
    0: '#8AB4F8',
    1: '#FDD663',
    2: '#BDC1C6',
    3: '#81C995',
    4: '#5BB974',
    5: '#F28B82',
  },
};

export interface ThemeMeta {
  readonly id: ThemeId;
  readonly label: string;
  readonly isDark: boolean;
  readonly backgroundHex: string;
  readonly roadHex: string;
  readonly roadRgba: RgbaTuple;
  readonly roadCasingRgba: RgbaTuple;
  readonly laneDividerRgba: RgbaTuple;
  readonly crosswalkRgba: RgbaTuple;
  readonly signalRgba: RgbaTuple;
  readonly parkFillRgba: RgbaTuple;
  readonly gridMinorRgba: RgbaTuple;
  readonly gridMajorRgba: RgbaTuple;
  readonly shadowRgba: RgbaTuple;
  readonly dotStrokeRgba: RgbaTuple;
  readonly hudBgRgba: string;
  readonly hudBorderRgba: string;
  readonly hudTextHex: string;
  readonly hudMutedHex: string;
}

export const THEME_META: Record<ThemeId, ThemeMeta> = {
  paper: {
    id: 'paper',
    label: 'Architectural Paper',
    isDark: false,
    backgroundHex: '#F7F6F2',
    roadHex: '#E5E3DD',
    roadRgba: [228, 226, 220, 248],
    roadCasingRgba: [189, 193, 198, 255], // crisp curb/sidewalk edge
    laneDividerRgba: [255, 255, 255, 235],
    crosswalkRgba: [255, 255, 255, 240],
    signalRgba: [165, 14, 14, 235], // Deep Red signal node
    parkFillRgba: [19, 115, 51, 38], // Soft Deep Green
    gridMinorRgba: [148, 163, 184, 58],
    gridMajorRgba: [100, 116, 139, 98],
    shadowRgba: [23, 30, 42, 68],
    dotStrokeRgba: [247, 246, 242, 235],
    hudBgRgba: 'rgba(247, 246, 242, 0.90)',
    hudBorderRgba: 'rgba(30, 41, 59, 0.16)',
    hudTextHex: '#181C22',
    hudMutedHex: '#4B5563',
  },
  slate: {
    id: 'slate',
    label: 'Slate Night',
    isDark: true,
    backgroundHex: '#14181F',
    roadHex: '#232A36',
    roadRgba: [42, 50, 64, 245],
    roadCasingRgba: [71, 85, 105, 220],
    laneDividerRgba: [148, 163, 184, 140],
    crosswalkRgba: [226, 232, 240, 200],
    signalRgba: [242, 139, 130, 235],
    parkFillRgba: [129, 201, 149, 42],
    gridMinorRgba: [100, 116, 139, 55],
    gridMajorRgba: [148, 163, 184, 96],
    shadowRgba: [0, 0, 0, 120],
    dotStrokeRgba: [20, 24, 31, 235],
    hudBgRgba: 'rgba(20, 24, 31, 0.88)',
    hudBorderRgba: 'rgba(148, 163, 184, 0.24)',
    hudTextHex: '#F1F5F9',
    hudMutedHex: '#94A3B8',
  },
  blueprint: {
    id: 'blueprint',
    label: 'Blueprint (Offline)',
    isDark: false,
    backgroundHex: '#EDF2F7',
    roadHex: '#E0E8F0',
    roadRgba: [220, 229, 239, 248],
    roadCasingRgba: [23, 78, 166, 120], // Deep Blue drafting outline
    laneDividerRgba: [255, 255, 255, 235],
    crosswalkRgba: [255, 255, 255, 245],
    signalRgba: [165, 14, 14, 230],
    parkFillRgba: [19, 115, 51, 34],
    gridMinorRgba: [23, 78, 166, 36],
    gridMajorRgba: [23, 78, 166, 76],
    shadowRgba: [15, 31, 52, 58],
    dotStrokeRgba: [237, 242, 247, 245],
    hudBgRgba: 'rgba(237, 242, 247, 0.92)',
    hudBorderRgba: 'rgba(23, 78, 166, 0.22)',
    hudTextHex: '#0F172A',
    hudMutedHex: '#475569',
  },
};

function hexToRgb(hex: string): RgbTuple {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = parseInt(clean, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const SPEED_RAMP_RGB: Record<ThemeId, readonly [RgbTuple, RgbTuple, RgbTuple, RgbTuple]> = {
  paper: [
    hexToRgb(SPEED_RAMP_HEX.paper[0]),
    hexToRgb(SPEED_RAMP_HEX.paper[1]),
    hexToRgb(SPEED_RAMP_HEX.paper[2]),
    hexToRgb(SPEED_RAMP_HEX.paper[3]),
  ],
  blueprint: [
    hexToRgb(SPEED_RAMP_HEX.blueprint[0]),
    hexToRgb(SPEED_RAMP_HEX.blueprint[1]),
    hexToRgb(SPEED_RAMP_HEX.blueprint[2]),
    hexToRgb(SPEED_RAMP_HEX.blueprint[3]),
  ],
  slate: [
    hexToRgb(SPEED_RAMP_HEX.slate[0]),
    hexToRgb(SPEED_RAMP_HEX.slate[1]),
    hexToRgb(SPEED_RAMP_HEX.slate[2]),
    hexToRgb(SPEED_RAMP_HEX.slate[3]),
  ],
};

const VEHICLE_CLASS_RGB: Record<ThemeId, Record<VehicleTypeCode, RgbTuple>> = {
  paper: {
    0: hexToRgb(VEHICLE_CLASS_HEX.paper[0]),
    1: hexToRgb(VEHICLE_CLASS_HEX.paper[1]),
    2: hexToRgb(VEHICLE_CLASS_HEX.paper[2]),
    3: hexToRgb(VEHICLE_CLASS_HEX.paper[3]),
    4: hexToRgb(VEHICLE_CLASS_HEX.paper[4]),
    5: hexToRgb(VEHICLE_CLASS_HEX.paper[5]),
  },
  blueprint: {
    0: hexToRgb(VEHICLE_CLASS_HEX.blueprint[0]),
    1: hexToRgb(VEHICLE_CLASS_HEX.blueprint[1]),
    2: hexToRgb(VEHICLE_CLASS_HEX.blueprint[2]),
    3: hexToRgb(VEHICLE_CLASS_HEX.blueprint[3]),
    4: hexToRgb(VEHICLE_CLASS_HEX.blueprint[4]),
    5: hexToRgb(VEHICLE_CLASS_HEX.blueprint[5]),
  },
  slate: {
    0: hexToRgb(VEHICLE_CLASS_HEX.slate[0]),
    1: hexToRgb(VEHICLE_CLASS_HEX.slate[1]),
    2: hexToRgb(VEHICLE_CLASS_HEX.slate[2]),
    3: hexToRgb(VEHICLE_CLASS_HEX.slate[3]),
    4: hexToRgb(VEHICLE_CLASS_HEX.slate[4]),
    5: hexToRgb(VEHICLE_CLASS_HEX.slate[5]),
  },
};

export function getSpeedRampHex(theme: ThemeId): string[] {
  return [...SPEED_RAMP_HEX[theme]];
}

export function sampleSpeedColorRgb(ratio: number, theme: ThemeId): [number, number, number] {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const stops = SPEED_RAMP_STOPS;
  const colors = SPEED_RAMP_RGB[theme];

  if (clamped <= stops[0]) {
    const c = colors[0];
    return [c[0], c[1], c[2]];
  }
  const lastIdx = stops.length - 1;
  if (clamped >= stops[lastIdx]) {
    const c = colors[lastIdx];
    return [c[0], c[1], c[2]];
  }

  for (let i = 0; i < lastIdx; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (clamped >= s0 && clamped <= s1) {
      const t = (clamped - s0) / (s1 - s0);
      const c0 = colors[i];
      const c1 = colors[i + 1];
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
      ];
    }
  }

  const fallback = colors[lastIdx];
  return [fallback[0], fallback[1], fallback[2]];
}

export function getVehicleClassRgb(vType: VehicleTypeCode, theme: ThemeId): [number, number, number] {
  const c = VEHICLE_CLASS_RGB[theme][vType] ?? VEHICLE_CLASS_RGB[theme][0];
  return [c[0], c[1], c[2]];
}

const ROAD_SPEED_RAMP_HEX: Record<ThemeId, readonly [string, string, string, string]> = {
  // CVD-safe sequential-diverging flow scale: vermilion -> amber -> bluish-green -> blue
  paper: ['#B44B00', '#D97706', '#009E73', '#0072B2'],
  blueprint: ['#B44B00', '#D97706', '#009E73', '#0072B2'],
  slate: ['#F08C4B', '#F5C451', '#45C4A0', '#56B4E9'],
};

const ROAD_SPEED_RAMP_RGB: Record<ThemeId, readonly [RgbTuple, RgbTuple, RgbTuple, RgbTuple]> = {
  paper: [
    hexToRgb(ROAD_SPEED_RAMP_HEX.paper[0]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.paper[1]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.paper[2]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.paper[3]),
  ],
  blueprint: [
    hexToRgb(ROAD_SPEED_RAMP_HEX.blueprint[0]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.blueprint[1]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.blueprint[2]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.blueprint[3]),
  ],
  slate: [
    hexToRgb(ROAD_SPEED_RAMP_HEX.slate[0]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.slate[1]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.slate[2]),
    hexToRgb(ROAD_SPEED_RAMP_HEX.slate[3]),
  ],
};

export function getRoadSpeedRampHex(theme: ThemeId): string[] {
  return [...ROAD_SPEED_RAMP_HEX[theme]];
}

export function sampleRoadSpeedColorRgb(ratio: number, theme: ThemeId): RgbTuple {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const stops = SPEED_RAMP_STOPS;
  const colors = ROAD_SPEED_RAMP_RGB[theme];
  if (clamped <= stops[0]) return [colors[0][0], colors[0][1], colors[0][2]];
  const lastIdx = stops.length - 1;
  if (clamped >= stops[lastIdx]) return [colors[lastIdx][0], colors[lastIdx][1], colors[lastIdx][2]];
  for (let i = 0; i < lastIdx; i++) {
    if (clamped >= stops[i] && clamped <= stops[i + 1]) {
      const t = (clamped - stops[i]) / (stops[i + 1] - stops[i]);
      return [
        Math.round(colors[i][0] + (colors[i + 1][0] - colors[i][0]) * t),
        Math.round(colors[i][1] + (colors[i + 1][1] - colors[i][1]) * t),
        Math.round(colors[i][2] + (colors[i + 1][2] - colors[i][2]) * t),
      ];
    }
  }
  return [colors[lastIdx][0], colors[lastIdx][1], colors[lastIdx][2]];
}

// Distinct from 0 km/h exact-match graphite (#475569) / Slate (#E2E8F0) so "No data" never collides visually.
export function getNoDataRoadRgba(theme: ThemeId): RgbaTuple {
  return theme === 'slate' ? [100, 116, 139, 215] : [203, 213, 225, 225];
}

// Distinct deep plum (Paper/Blueprint) & magenta (Slate) verified CVD-safe vs flow & No-data colors.
export function getClosureRoadRgba(theme: ThemeId): RgbaTuple {
  return theme === 'slate' ? [192, 38, 211, 250] : [74, 4, 78, 250];
}

const CALIBRATION_RAMP_HEX: Record<ThemeId, readonly [string, string, string]> = {
  paper: ['#B44B00', '#475569', DELTA_RAMP.faster],
  blueprint: ['#B44B00', '#475569', DELTA_RAMP.faster],
  slate: ['#E69F00', '#E2E8F0', '#56B4E9'],
};

export function getCalibrationRampHex(theme: ThemeId): [string, string, string] {
  const r = CALIBRATION_RAMP_HEX[theme];
  return [r[0], r[1], r[2]];
}

/**
 * Sample CVD-safe diverging color for calibration error (Sim - Obs in km/h).
 * - <= -15 km/h: simulation slower than observed (warm burnt orange / amber)
 * -   0 km/h:    crisp light neutral match (distinct from darker No-data gray)
 * - >= +15 km/h: simulation faster than observed (cool blue)
 */
export function sampleCalibrationErrorRgb(deltaKmh: number, theme: ThemeId): RgbTuple {
  const [slowerHex, midHex, fasterHex] = CALIBRATION_RAMP_HEX[theme];
  const midRgb = hexToRgb(midHex);
  if (!Number.isFinite(deltaKmh)) {
    const nd = getNoDataRoadRgba(theme);
    return [nd[0], nd[1], nd[2]];
  }
  const clamped = Math.max(-15, Math.min(15, deltaKmh));
  if (clamped < 0) {
    const t = Math.abs(clamped) / 15;
    const target = hexToRgb(slowerHex);
    return [
      Math.round(midRgb[0] + (target[0] - midRgb[0]) * t),
      Math.round(midRgb[1] + (target[1] - midRgb[1]) * t),
      Math.round(midRgb[2] + (target[2] - midRgb[2]) * t),
    ];
  }
  const t = clamped / 15;
  const target = hexToRgb(fasterHex);
  return [
    Math.round(midRgb[0] + (target[0] - midRgb[0]) * t),
    Math.round(midRgb[1] + (target[1] - midRgb[1]) * t),
    Math.round(midRgb[2] + (target[2] - midRgb[2]) * t),
  ];
}
