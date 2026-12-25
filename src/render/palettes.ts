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
  slower: '#D55E00',
};

/** Speed-ratio stops (v / v_ff) shared across all theme ramps. */
export const SPEED_RAMP_STOPS = [0, 0.4, 0.75, 1] as const;

const SPEED_RAMP_HEX: Record<ThemeId, readonly [string, string, string, string]> = {
  // Google Dark Red (congestion) -> Amber -> Dark Green (flow/oxygen) -> Dark Blue (free-flow)
  paper: ['#A50E0E', '#B06000', '#137333', '#174EA6'],
  blueprint: ['#A50E0E', '#B06000', '#137333', '#174EA6'],
  slate: ['#F28B82', '#FDD663', '#81C995', '#8AB4F8'],
};

const VEHICLE_CLASS_HEX: Record<ThemeId, Record<VehicleTypeCode, string>> = {
  // "Transit and control the traffic as the heart transports blood and oxygen" — Google Deep Palette
  paper: {
    0: '#174EA6', // car: Google Dark Blue
    1: '#B06000', // bus: Transit Amber
    2: '#3C4043', // truck: Architectural Slate
    3: '#137333', // bike: Google Dark Green
    4: '#0D652D', // pedestrian: Deep Forest Green
    5: '#A50E0E', // rail / tram / metro: Google Dark Red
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
    roadCasingRgba: [189, 193, 198, 255], // crisp Figma curb/sidewalk edge
    laneDividerRgba: [255, 255, 255, 235],
    crosswalkRgba: [255, 255, 255, 240],
    signalRgba: [165, 14, 14, 235], // Dark Red signal node
    parkFillRgba: [19, 115, 51, 38], // Soft Google Dark Green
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
    roadCasingRgba: [23, 78, 166, 120], // Google Dark Blue drafting outline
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
