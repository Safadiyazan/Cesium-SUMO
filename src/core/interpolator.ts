import { SumoVizBundle, VehicleTypeCode } from './types';

export interface InterpolatedVehicle {
  vehId: number;
  dx: number;
  dy: number;
  headingDeg: number;
  speedMps: number;
  vType: VehicleTypeCode;
}

export interface InterpolatorScratch {
  vehicles: InterpolatedVehicle[];
  nextIndexByVeh: Map<number, number>;
}

export function createInterpolatorScratch(): InterpolatorScratch {
  return {
    vehicles: [],
    nextIndexByVeh: new Map<number, number>(),
  };
}

/**
 * Shortest-arc heading interpolation for SUMO clockwise-from-North degrees.
 * Example: lerpHeadingDeg(359, 1, 0.5) === 0 (never spins 358° through 180°).
 */
export function lerpHeadingDeg(a: number, b: number, alpha: number): number {
  const delta = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + delta * alpha) % 360) + 360) % 360;
}

function findBracketFrame(frameTimes: Float32Array, frameCount: number, timeSec: number): number {
  if (frameCount <= 1 || timeSec <= frameTimes[0]) return 0;
  if (timeSec >= frameTimes[frameCount - 1]) return frameCount - 1;

  let lo = 0;
  let hi = frameCount - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frameTimes[mid] <= timeSec) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Interpolates vehicle states smoothly between simulation frames while suppressing
 * teleport/spawn jumps so cars never streak across buildings.
 */
export function interpolateAtTime(
  bundle: SumoVizBundle,
  timeSec: number,
  scratch: InterpolatorScratch = createInterpolatorScratch()
): InterpolatedVehicle[] {
  const { frameCount, frameTimes, frameOffsets, vehId, dxMeters, dyMeters, headingU16, speedU16, vType } = bundle;
  scratch.vehicles.length = 0;
  if (frameCount === 0) return scratch.vehicles;

  const clampedTime = Math.max(frameTimes[0], Math.min(frameTimes[frameCount - 1], timeSec));
  const f0 = findBracketFrame(frameTimes, frameCount, clampedTime);
  const f1 = Math.min(frameCount - 1, f0 + 1);
  const t0 = frameTimes[f0];
  const t1 = frameTimes[f1];
  const dt = Math.max(0, t1 - t0);
  const alpha = f1 > f0 && dt > 1e-6 ? Math.max(0, Math.min(1, (clampedTime - t0) / dt)) : 0;

  const s0 = frameOffsets[f0];
  const e0 = frameOffsets[f0 + 1];

  const nextMap = scratch.nextIndexByVeh;
  nextMap.clear();
  if (alpha > 0 && f1 > f0) {
    const s1 = frameOffsets[f1];
    const e1 = frameOffsets[f1 + 1];
    for (let j = s1; j < e1; j++) {
      nextMap.set(vehId[j], j);
    }
  }

  for (let i = s0; i < e0; i++) {
    const id = vehId[i];
    const dx0 = dxMeters[i];
    const dy0 = dyMeters[i];
    const h0 = (headingU16[i] / 65535) * 360;
    const v0 = speedU16[i] / 100;
    const type = (vType[i] <= 3 ? vType[i] : 0) as VehicleTypeCode;

    let dx = dx0;
    let dy = dy0;
    let headingDeg = h0;
    let speedMps = v0;

    if (alpha > 0) {
      const j = nextMap.get(id);
      if (j !== undefined) {
        const dx1 = dxMeters[j];
        const dy1 = dyMeters[j];
        const v1 = speedU16[j] / 100;
        const jumpDist = Math.hypot(dx1 - dx0, dy1 - dy0);
        const maxPlausible = Math.max(40, 2.5 * Math.max(v0, v1, 20) * Math.max(dt, 0.1));
        if (jumpDist <= maxPlausible) {
          const h1 = (headingU16[j] / 65535) * 360;
          dx = dx0 + (dx1 - dx0) * alpha;
          dy = dy0 + (dy1 - dy0) * alpha;
          headingDeg = lerpHeadingDeg(h0, h1, alpha);
          speedMps = v0 + (v1 - v0) * alpha;
        }
      }
    }

    scratch.vehicles.push({ vehId: id, dx, dy, headingDeg, speedMps, vType: type });
  }

  return scratch.vehicles;
}
