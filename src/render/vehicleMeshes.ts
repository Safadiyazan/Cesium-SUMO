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
  // Tapered lower skirt: z ∈ [0, 0.28], slightly inset for crisp floating shadow look
  addPrism(b, {
    cx: 0,
    cy: -2.5,
    z0: 0,
    z1: 0.28,
    width: 1.66,
    length: 4.82,
    topWidth: 1.8,
    topLength: 5.0,
  });
  // Main sculpted body beltline: z ∈ [0.28, 0.78], subtle chamfered hood & trunk
  addPrism(b, {
    cx: 0,
    cy: -2.5,
    z0: 0.28,
    z1: 0.78,
    width: 1.8,
    length: 5.0,
    topWidth: 1.68,
    topLength: 4.66,
    topOffsetY: -0.05,
  });
  // Sleek greenhouse cabin with sloped windshield & fastback rear: z ∈ [0.78, 1.44]
  addPrism(b, {
    cx: 0,
    cy: -2.72,
    z0: 0.78,
    z1: 1.44,
    width: 1.54,
    length: 2.55,
    topWidth: 1.24,
    topLength: 1.65,
    topOffsetY: -0.14,
  });
  return finalizeMesh(b); // 36 tris
}

function buildBusMesh(): MeshGeometry {
  const b = createBuilder();
  // Lower chassis skirt: z ∈ [0, 0.35]
  addPrism(b, {
    cx: 0,
    cy: -6.0,
    z0: 0,
    z1: 0.35,
    width: 2.34,
    length: 11.82,
    topWidth: 2.5,
    topLength: 12.0,
  });
  // Main transit body: z ∈ [0.35, 2.75], gently tapered front windshield
  addPrism(b, {
    cx: 0,
    cy: -6.0,
    z0: 0.35,
    z1: 2.75,
    width: 2.5,
    length: 12.0,
    topWidth: 2.42,
    topLength: 11.78,
    topOffsetY: -0.06,
  });
  // Chamfered roof crown: z ∈ [2.75, 3.05]
  addPrism(b, {
    cx: 0,
    cy: -6.06,
    z0: 2.75,
    z1: 3.05,
    width: 2.42,
    length: 11.78,
    topWidth: 2.08,
    topLength: 11.2,
  });
  // Minimalist roof HVAC pod: z ∈ [3.05, 3.32]
  addPrism(b, {
    cx: 0,
    cy: -6.35,
    z0: 3.05,
    z1: 3.32,
    width: 1.42,
    length: 4.8,
    topWidth: 1.24,
    topLength: 4.3,
  });
  return finalizeMesh(b); // 48 tris
}

function buildTruckMesh(): MeshGeometry {
  const b = createBuilder();
  // Aerodynamic front cab: z ∈ [0, 2.55], front bumper at y = 0
  addPrism(b, {
    cx: 0,
    cy: -1.05,
    z0: 0,
    z1: 1.15,
    width: 2.26,
    length: 2.1,
    topWidth: 2.3,
    topLength: 2.1,
  });
  addPrism(b, {
    cx: 0,
    cy: -1.05,
    z0: 1.15,
    z1: 2.55,
    width: 2.3,
    length: 2.1,
    topWidth: 2.04,
    topLength: 1.72,
    topOffsetY: -0.12,
  });
  // Clean chamfered cargo box: y ∈ [-7.1, -2.3]
  addPrism(b, {
    cx: 0,
    cy: -4.7,
    z0: 0,
    z1: 2.85,
    width: 2.4,
    length: 4.8,
    topWidth: 2.38,
    topLength: 4.78,
  });
  addPrism(b, {
    cx: 0,
    cy: -4.7,
    z0: 2.85,
    z1: 3.12,
    width: 2.38,
    length: 4.78,
    topWidth: 2.16,
    topLength: 4.56,
  });
  return finalizeMesh(b); // 48 tris
}

function buildBikeMesh(): MeshGeometry {
  const b = createBuilder();
  // Slim frame: 1.6 × 0.34 × 0.72m, front wheel at y = 0, rear at y = -1.6
  addPrism(b, { cx: 0, cy: -0.8, z0: 0, z1: 0.72, width: 0.34, length: 1.6, topWidth: 0.28, topLength: 1.48 });
  // Rider torso: 0.65m wide shoulders matching SUMO bicycle width
  addPrism(b, {
    cx: 0,
    cy: -0.85,
    z0: 0.72,
    z1: 1.24,
    width: 0.65,
    length: 0.48,
    topWidth: 0.5,
    topLength: 0.36,
    topOffsetY: 0.05,
  });
  // Rider helmet crown up to z = 1.48m
  addPrism(b, { cx: 0, cy: -0.78, z0: 1.24, z1: 1.48, width: 0.24, length: 0.26, topWidth: 0.18, topLength: 0.2 });
  return finalizeMesh(b); // 36 tris
}

function buildPedestrianMesh(): MeshGeometry {
  const b = createBuilder();
  // Clean minimalist figure: lower stride y ∈ [-0.6, 0], z ∈ [0, 0.88]
  addPrism(b, {
    cx: 0,
    cy: -0.3,
    z0: 0,
    z1: 0.88,
    width: 0.36,
    length: 0.6,
    topWidth: 0.44,
    topLength: 0.36,
  });
  // Tapered torso: 0.55m shoulder width, z ∈ [0.88, 1.44]
  addPrism(b, {
    cx: 0,
    cy: -0.3,
    z0: 0.88,
    z1: 1.44,
    width: 0.55,
    length: 0.32,
    topWidth: 0.46,
    topLength: 0.26,
  });
  // Head crown: z ∈ [1.44, 1.72]
  addPrism(b, {
    cx: 0,
    cy: -0.29,
    z0: 1.44,
    z1: 1.72,
    width: 0.24,
    length: 0.24,
    topWidth: 0.18,
    topLength: 0.18,
  });
  return finalizeMesh(b); // 36 tris
}

function buildRailMesh(): MeshGeometry {
  const b = createBuilder();
  // 2-car articulated Swiss tram / metro: total 18.0 × 2.65m, front bumper at y = 0, rear at y = -18.0
  // Front carriage: y ∈ [-8.5, 0] with tapered aerodynamic nose
  addPrism(b, {
    cx: 0,
    cy: -4.25,
    z0: 0,
    z1: 2.95,
    width: 2.65,
    length: 8.5,
    topWidth: 2.46,
    topLength: 8.1,
    topOffsetY: -0.15,
  });
  // Recessed articulation bellows joint: y ∈ [-9.5, -8.5] (distinct visual waist vs single-body bus)
  addPrism(b, {
    cx: 0,
    cy: -9.0,
    z0: 0.25,
    z1: 2.7,
    width: 1.92,
    length: 1.0,
  });
  // Rear carriage: y ∈ [-18.0, -9.5]
  addPrism(b, {
    cx: 0,
    cy: -13.75,
    z0: 0,
    z1: 2.95,
    width: 2.65,
    length: 8.5,
    topWidth: 2.46,
    topLength: 8.1,
    topOffsetY: 0.15,
  });
  // Roof equipment pods on both carriages
  addPrism(b, { cx: 0, cy: -4.6, z0: 2.95, z1: 3.3, width: 1.35, length: 3.2, topWidth: 1.15, topLength: 2.8 });
  addPrism(b, { cx: 0, cy: -13.4, z0: 2.95, z1: 3.3, width: 1.35, length: 3.2, topWidth: 1.15, topLength: 2.8 });
  // Tall raised overhead pantograph mast + collector bar on front carriage (z up to 4.35m)
  addPrism(b, { cx: 0, cy: -2.6, z0: 3.3, z1: 4.15, width: 0.35, length: 0.9, topWidth: 0.22, topLength: 0.45 });
  addPrism(b, { cx: 0, cy: -2.6, z0: 4.15, z1: 4.35, width: 1.65, length: 0.22 });
  return finalizeMesh(b); // 84 tris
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
