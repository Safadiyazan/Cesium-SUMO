import type { VehicleTypeCode } from '../core/types';

export interface MeshGeometry {
  attributes: {
    POSITION: { value: Float32Array; size: 3 };
    NORMAL: { value: Float32Array; size: 3 };
  };
  indices: Uint16Array;
}

type Vec3 = [number, number, number];

interface MeshBuilder {
  positions: number[];
  normals: number[];
  indices: number[];
}

function createBuilder(): MeshBuilder {
  return { positions: [], normals: [], indices: [] };
}

function pushQuad(builder: MeshBuilder, p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): void {
  const ax = p1[0] - p0[0];
  const ay = p1[1] - p0[1];
  const az = p1[2] - p0[2];
  const bx = p2[0] - p0[0];
  const by = p2[1] - p0[1];
  const bz = p2[2] - p0[2];

  let nx = ay * bz - az * by;
  let ny = az * bx - ax * bz;
  let nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-8) {
    nx /= len;
    ny /= len;
    nz /= len;
  }

  const base = builder.positions.length / 3;
  // Unshared vertices per face ensure crisp flat-shaded architectural lighting
  builder.positions.push(
    p0[0], p0[1], p0[2],
    p1[0], p1[1], p1[2],
    p2[0], p2[1], p2[2],
    p3[0], p3[1], p3[2]
  );
  builder.normals.push(
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz
  );
  builder.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Adds a right-handed flat-shaded prism (supports optional top taper for cabins/hoods).
 * Coordinates in meters: X = right, Y = forward (nose at +Y), Z = up.
 */
function addPrism(
  builder: MeshBuilder,
  opts: {
    cx: number;
    cy: number;
    z0: number;
    z1: number;
    width: number;
    length: number;
    topWidth?: number;
    topLength?: number;
    topOffsetY?: number;
  }
): void {
  const { cx, cy, z0, z1, width, length } = opts;
  const topWidth = opts.topWidth ?? width;
  const topLength = opts.topLength ?? length;
  const topCy = cy + (opts.topOffsetY ?? 0);

  const bx0 = cx - width / 2;
  const bx1 = cx + width / 2;
  const by0 = cy - length / 2;
  const by1 = cy + length / 2;

  const tx0 = cx - topWidth / 2;
  const tx1 = cx + topWidth / 2;
  const ty0 = topCy - topLength / 2;
  const ty1 = topCy + topLength / 2;

  const b00: Vec3 = [bx0, by0, z0];
  const b10: Vec3 = [bx1, by0, z0];
  const b11: Vec3 = [bx1, by1, z0];
  const b01: Vec3 = [bx0, by1, z0];

  const t00: Vec3 = [tx0, ty0, z1];
  const t10: Vec3 = [tx1, ty0, z1];
  const t11: Vec3 = [tx1, ty1, z1];
  const t01: Vec3 = [tx0, ty1, z1];

  // CCW outward faces
  pushQuad(builder, t00, t10, t11, t01); // +Z top
  pushQuad(builder, b01, b11, b10, b00); // -Z bottom
  pushQuad(builder, b11, b01, t01, t11); // +Y front (nose)
  pushQuad(builder, b00, b10, t10, t00); // -Y rear
  pushQuad(builder, b10, b11, t11, t10); // +X right
  pushQuad(builder, b01, b00, t00, t01); // -X left
}

function finalizeMesh(builder: MeshBuilder): MeshGeometry {
  return {
    attributes: {
      POSITION: { value: new Float32Array(builder.positions), size: 3 },
      NORMAL: { value: new Float32Array(builder.normals), size: 3 },
    },
    indices: new Uint16Array(builder.indices),
  };
}

function buildCarMesh(): MeshGeometry {
  const b = createBuilder();
  // Lower body: 4.5 × 1.85 × 0.72m flush with road (z = 0)
  addPrism(b, { cx: 0, cy: 0, z0: 0, z1: 0.72, width: 1.85, length: 4.5 });
  // Recessed cabin: 2.3 × 1.55 × 0.65m shifted toward -Y with subtle greenhouse taper
  addPrism(b, {
    cx: 0,
    cy: -0.25,
    z0: 0.72,
    z1: 1.37,
    width: 1.55,
    length: 2.3,
    topWidth: 1.36,
    topLength: 1.78,
    topOffsetY: -0.08,
  });
  return finalizeMesh(b); // 24 tris
}

function buildBusMesh(): MeshGeometry {
  const b = createBuilder();
  // Body: 11.2 × 2.5 × 3.0m
  addPrism(b, { cx: 0, cy: 0, z0: 0, z1: 3.0, width: 2.5, length: 11.2 });
  // Roof HVAC pod: 5.2 × 1.55 × 0.3m
  addPrism(b, { cx: 0, cy: -0.35, z0: 3.0, z1: 3.3, width: 1.55, length: 5.2 });
  return finalizeMesh(b); // 24 tris
}

function buildTruckMesh(): MeshGeometry {
  const b = createBuilder();
  // Rear cargo box: 5.8 × 2.48 × 3.1m toward -Y
  addPrism(b, { cx: 0, cy: -1.25, z0: 0, z1: 3.1, width: 2.48, length: 5.8 });
  // Front cab: 2.3 × 2.35 × 2.55m toward +Y (0.2m articulation gap)
  addPrism(b, {
    cx: 0,
    cy: 3.0,
    z0: 0,
    z1: 2.55,
    width: 2.35,
    length: 2.3,
    topWidth: 2.22,
    topLength: 2.02,
    topOffsetY: -0.08,
  });
  return finalizeMesh(b); // 24 tris
}

function buildBikeMesh(): MeshGeometry {
  const b = createBuilder();
  // Slim body/frame: 1.85 × 0.42 × 0.72m
  addPrism(b, { cx: 0, cy: 0, z0: 0, z1: 0.72, width: 0.42, length: 1.85 });
  // Upright rider torso: 0.68m wide shoulders, total silhouette up to z = 1.22m
  addPrism(b, {
    cx: 0,
    cy: -0.1,
    z0: 0.72,
    z1: 1.22,
    width: 0.68,
    length: 0.56,
    topWidth: 0.56,
    topLength: 0.42,
    topOffsetY: 0.04,
  });
  // Rider helmet crown up to z = 1.45m
  addPrism(b, { cx: 0, cy: -0.04, z0: 1.22, z1: 1.45, width: 0.28, length: 0.3 });
  return finalizeMesh(b); // 36 tris
}

export const VEHICLE_MESHES: Record<VehicleTypeCode, MeshGeometry> = {
  0: buildCarMesh(),
  1: buildBusMesh(),
  2: buildTruckMesh(),
  3: buildBikeMesh(),
};

export const VEHICLE_DOT_RADIUS: Record<VehicleTypeCode, number> = {
  0: 2.2,
  1: 4.0,
  2: 3.4,
  3: 1.5,
};
