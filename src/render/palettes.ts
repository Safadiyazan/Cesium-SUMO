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
  paper: ['#B91C1C', '#B45309', '#0F766E', '#1D4ED8'],
  blueprint: ['#B91C1C', '#B45309', '#0F766E', '#1D4ED8'],
  slate: ['#F87171', '#FBBF24', '#2DD4BF', '#60A5FA'],
};

const VEHICLE_CLASS_HEX: Record<ThemeId, Record<VehicleTypeCode, string>> = {
  // High-contrast matte architectural inks (WCAG AA+ on #F7F6F2 / #EDF2F7, zero purple)
  paper: {
    0: '#1E5C8A', // car: steel blue
    1: '#B45309', // bus: transit amber-ochre
    2: '#374151', // truck: charcoal slate
    3: '#0F766E', // bike: deep teal
  },
  blueprint: {
    0: '#1E5C8A',
    1: '#B45309',
    2: '#374151',
    3: '#0F766E',
  },
  // Luminous matte tones (WCAG AA+ on #14181F, zero purple)
  slate: {
    0: '#60A5FA', // car: architectural sky blue
    1: '#FBBF24', // bus: transit gold
    2: '#CBD5E1', // truck: limestone silver
    3: '#2DD4BF', // bike: bright teal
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
    roadHex: '#E2DFD7',
    roadRgba: [216, 212, 202, 240],
    roadCasingRgba: [184, 179, 168, 255],
    laneDividerRgba: [247, 246, 242, 210],
    gridMinorRgba: [148, 163, 184, 58],
    gridMajorRgba: [100, 116, 139, 98],
    shadowRgba: [15, 23, 42, 62],
    dotStrokeRgba: [247, 246, 242, 235],
    hudBgRgba: 'rgba(247, 246, 242, 0.88)',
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
    roadRgba: [42, 50, 64, 240],
    roadCasingRgba: [24, 30, 40, 255],
    laneDividerRgba: [139, 149, 165, 115],
    gridMinorRgba: [100, 116, 139, 55],
    gridMajorRgba: [148, 163, 184, 96],
    shadowRgba: [0, 0, 0, 115],
    dotStrokeRgba: [20, 24, 31, 235],
    hudBgRgba: 'rgba(20, 24, 31, 0.86)',
    hudBorderRgba: 'rgba(148, 163, 184, 0.24)',
    hudTextHex: '#F1F5F9',
    hudMutedHex: '#94A3B8',
  },
  blueprint: {
    id: 'blueprint',
    label: 'Blueprint (Offline)',
    isDark: false,
    backgroundHex: '#EDF2F7',
    roadHex: '#DDE5EE',
    roadRgba: [215, 224, 235, 245],
    roadCasingRgba: [148, 163, 184, 255],
    laneDividerRgba: [255, 255, 255, 220],
    gridMinorRgba: [100, 126, 156, 62],
    gridMajorRgba: [59, 89, 124, 110],
    shadowRgba: [15, 31, 52, 54],
    dotStrokeRgba: [237, 242, 247, 245],
    hudBgRgba: 'rgba(237, 242, 247, 0.90)',
    hudBorderRgba: 'rgba(30, 58, 95, 0.20)',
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
  },
  blueprint: {
    0: hexToRgb(VEHICLE_CLASS_HEX.blueprint[0]),
    1: hexToRgb(VEHICLE_CLASS_HEX.blueprint[1]),
    2: hexToRgb(VEHICLE_CLASS_HEX.blueprint[2]),
    3: hexToRgb(VEHICLE_CLASS_HEX.blueprint[3]),
  },
  slate: {
    0: hexToRgb(VEHICLE_CLASS_HEX.slate[0]),
    1: hexToRgb(VEHICLE_CLASS_HEX.slate[1]),
    2: hexToRgb(VEHICLE_CLASS_HEX.slate[2]),
    3: hexToRgb(VEHICLE_CLASS_HEX.slate[3]),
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
