import { describe, expect, it } from 'vitest';
import type { VehicleTypeCode } from '../src/core/types';
import {
  VEHICLE_LENGTH_M,
  VEHICLE_MESHES,
  VEHICLE_SHADOW_MESHES,
  VEHICLE_WIDTH_M,
} from '../src/render/vehicleMeshes';

function bounds(positions: Float32Array) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

describe('SUMO 1.18 vehicle mesh dimensions & front-bumper origin', () => {
  const codes: VehicleTypeCode[] = [0, 1, 2, 3, 4, 5];

  it('places every vehicle front bumper at local y=0 and extends rearward by exact SUMO default length', () => {
    for (const code of codes) {
      const b = bounds(VEHICLE_MESHES[code].attributes.POSITION.value);
      expect(b.maxY).toBeCloseTo(0, 4);
      expect(b.minY).toBeCloseTo(-VEHICLE_LENGTH_M[code], 4);
      expect(b.minX + b.maxX).toBeCloseTo(0, 4);
      expect(b.maxX - b.minX).toBeCloseTo(VEHICLE_WIDTH_M[code], 4);
      expect(b.minZ).toBeCloseTo(0, 4);
    }
  });

  it('matches Eclipse SUMO 1.18 default vClass body lengths plus pedestrian and rail', () => {
    expect(VEHICLE_LENGTH_M).toEqual({ 0: 5.0, 1: 12.0, 2: 7.1, 3: 1.6, 4: 0.6, 5: 18.0 });
  });

  it('aligns oriented shadow quads directly beneath each vehicle body footprint', () => {
    for (const code of codes) {
      const mb = bounds(VEHICLE_MESHES[code].attributes.POSITION.value);
      const sb = bounds(VEHICLE_SHADOW_MESHES[code].attributes.POSITION.value);
      expect(sb.minY).toBeLessThanOrEqual(mb.minY);
      expect(sb.maxY).toBeGreaterThanOrEqual(mb.maxY);
      expect(sb.minX).toBeLessThanOrEqual(mb.minX);
      expect(sb.maxX).toBeGreaterThanOrEqual(mb.maxX);
      expect(sb.minX + sb.maxX).toBeCloseTo(0, 4);
    }
  });
});
