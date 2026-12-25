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

/**
 * Exact Eclipse SUMO 1.18 default vClass body lengths/widths (meters).
 * SUMO `fcd-output` reports the FRONT BUMPER center at (x, y) with `angle` CW from North.
 * Therefore every mesh below places its front bumper at local y = 0 and extends rearward to y = -length.
 */
export const VEHICLE_LENGTH_M: Record<VehicleTypeCode, number> = {
  0: 5.0,  // passenger
  1: 12.0, // bus
  2: 7.1,  // truck
  3: 1.6,  // bicycle
  4: 0.6,  // pedestrian
  5: 18.0, // rail / tram / metro
};

export const VEHICLE_WIDTH_M: Record<VehicleTypeCode, number> = {
  0: 1.8,
  1: 2.5,
  2: 2.4,
  3: 0.65,
  4: 0.55,
  5: 2.65,
};

function buildCarMesh(): MeshGeometry {
  const b = createBuilder();
  // Lower body: 5.0 × 1.8 × 0.72m, front bumper at y = 0, rear at y = -5.0
  addPrism(b, { cx: 0, cy: -2.5, z0: 0, z1: 0.72, width: 1.8, length: 5.0 });
  // Recessed cabin: 2.45 × 1.52 × 0.70m shifted slightly rear of midpoint
  addPrism(b, {
    cx: 0,
    cy: -2.75,
    z0: 0.72,
    z1: 1.42,
    width: 1.52,
    length: 2.45,
    topWidth: 1.34,
    topLength: 1.9,
    topOffsetY: -0.08,
  });
  return finalizeMesh(b); // 24 tris
}

function buildBusMesh(): MeshGeometry {
  const b = createBuilder();
  // Transit bus body: 12.0 × 2.5 × 3.0m, front bumper at y = 0, rear at y = -12.0
  addPrism(b, { cx: 0, cy: -6.0, z0: 0, z1: 3.0, width: 2.5, length: 12.0 });
  // Roof HVAC pod: 5.4 × 1.55 × 0.3m centered around y = -6.35
  addPrism(b, { cx: 0, cy: -6.35, z0: 3.0, z1: 3.3, width: 1.55, length: 5.4 });
  return finalizeMesh(b); // 24 tris
}

function buildTruckMesh(): MeshGeometry {
  const b = createBuilder();
  // Front cab: 2.1 × 2.3 × 2.55m, front bumper at y = 0, rear of cab at y = -2.1
  addPrism(b, {
    cx: 0,
    cy: -1.05,
    z0: 0,
    z1: 2.55,
    width: 2.3,
    length: 2.1,
    topWidth: 2.16,
    topLength: 1.85,
    topOffsetY: -0.08,
  });
  // Rear cargo box: 4.8 × 2.4 × 3.1m, y ∈ [-7.1, -2.3] (0.2m cab/box gap)
  addPrism(b, { cx: 0, cy: -4.7, z0: 0, z1: 3.1, width: 2.4, length: 4.8 });
  return finalizeMesh(b); // 24 tris
}

function buildBikeMesh(): MeshGeometry {
  const b = createBuilder();
  // Slim frame: 1.6 × 0.38 × 0.72m, front wheel at y = 0, rear at y = -1.6
  addPrism(b, { cx: 0, cy: -0.8, z0: 0, z1: 0.72, width: 0.38, length: 1.6 });
  // Rider torso: 0.65m wide shoulders matching SUMO bicycle width
  addPrism(b, {
    cx: 0,
    cy: -0.85,
    z0: 0.72,
    z1: 1.22,
    width: 0.65,
    length: 0.5,
    topWidth: 0.52,
    topLength: 0.38,
    topOffsetY: 0.04,
  });
  // Rider helmet crown up to z = 1.45m
  addPrism(b, { cx: 0, cy: -0.8, z0: 1.22, z1: 1.45, width: 0.26, length: 0.28 });
  return finalizeMesh(b); // 36 tris
}

function buildPedestrianMesh(): MeshGeometry {
  const b = createBuilder();
  // Legs / lower stride: 0.6 × 0.38 × 0.85m, front at y = 0, rear at y = -0.6
  addPrism(b, { cx: 0, cy: -0.3, z0: 0, z1: 0.85, width: 0.38, length: 0.6 });
  // Torso: 0.55m shoulder width
  addPrism(b, {
    cx: 0,
    cy: -0.3,
    z0: 0.85,
    z1: 1.42,
    width: 0.55,
    length: 0.34,
    topWidth: 0.48,
    topLength: 0.28,
  });
  // Head: up to z = 1.72m
  addPrism(b, { cx: 0, cy: -0.28, z0: 1.42, z1: 1.72, width: 0.24, length: 0.24 });
  return finalizeMesh(b); // 36 tris
}

function buildRailMesh(): MeshGeometry {
  const b = createBuilder();
  // Sleek Zurich-style tram / rail car: 18.0 × 2.65 × 3.2m, front bumper at y = 0
  addPrism(b, {
    cx: 0,
    cy: -9.0,
    z0: 0,
    z1: 3.1,
    width: 2.65,
    length: 18.0,
    topWidth: 2.48,
    topLength: 17.2,
  });
  // Roof equipment pods & pantograph base up to z = 3.65m
  addPrism(b, { cx: 0, cy: -5.0, z0: 3.1, z1: 3.45, width: 1.5, length: 3.4 });
  addPrism(b, { cx: 0, cy: -12.5, z0: 3.1, z1: 3.45, width: 1.5, length: 3.4 });
  addPrism(b, { cx: 0, cy: -8.8, z0: 3.1, z1: 3.68, width: 0.9, length: 1.2 });
  return finalizeMesh(b); // 48 tris
}

function buildShadowQuad(length: number, width: number): MeshGeometry {
  const b = createBuilder();
  const hw = width * 0.55;
  const padFront = 0.12;
  const padRear = 0.18;
  pushQuad(
    b,
    [-hw, -length - padRear, 0],
    [hw, -length - padRear, 0],
    [hw, padFront, 0],
    [-hw, padFront, 0]
  );
  return finalizeMesh(b); // 2 tris
}

export const VEHICLE_MESHES: Record<VehicleTypeCode, MeshGeometry> = {
  0: buildCarMesh(),
  1: buildBusMesh(),
  2: buildTruckMesh(),
  3: buildBikeMesh(),
  4: buildPedestrianMesh(),
  5: buildRailMesh(),
};

export const VEHICLE_SHADOW_MESHES: Record<VehicleTypeCode, MeshGeometry> = {
  0: buildShadowQuad(VEHICLE_LENGTH_M[0], VEHICLE_WIDTH_M[0]),
  1: buildShadowQuad(VEHICLE_LENGTH_M[1], VEHICLE_WIDTH_M[1]),
  2: buildShadowQuad(VEHICLE_LENGTH_M[2], VEHICLE_WIDTH_M[2]),
  3: buildShadowQuad(VEHICLE_LENGTH_M[3], VEHICLE_WIDTH_M[3]),
  4: buildShadowQuad(VEHICLE_LENGTH_M[4], VEHICLE_WIDTH_M[4]),
  5: buildShadowQuad(VEHICLE_LENGTH_M[5], VEHICLE_WIDTH_M[5]),
};

export const VEHICLE_DOT_RADIUS: Record<VehicleTypeCode, number> = {
  0: 2.2,
  1: 4.0,
  2: 3.1,
  3: 1.4,
  4: 0.9,
  5: 5.5,
};
