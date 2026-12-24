import { computeKpis } from './kpis';
import { encodeHeadingU16, encodeSpeedU16 } from './sumoviz';
import {
  NetworkLane,
  ScenarioPair,
  SumoVizBundle,
  VEHICLE_TYPE_NAMES,
  VehicleTypeCode,
} from './types';

export const DEMO_IDS = ['nyc-corridor', 'blueprint-grid'] as const;
export type DemoId = (typeof DEMO_IDS)[number];

/**
 * Strict static allowlist resolver for ?demo= query parameters.
 * Rejects arbitrary URLs or unknown values to prevent SSRF/redirect abuse.
 */
export function resolveDemoParam(raw: string | null | undefined): DemoId | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  return (DEMO_IDS as readonly string[]).includes(normalized) ? (normalized as DemoId) : null;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface LaneSimDef {
  id: string;
  ox: number;
  oy: number;
  ux: number; // unit vector X (East)
  uy: number; // unit vector Y (North)
  headingDeg: number; // SUMO clockwise from North
  length: number;
  width: number;
  speedLimit: number;
  stopLines: number[]; // distance along lane from start
  signalGroup: 'main' | 'cross';
  spawnRate: number; // veh/sec
}

interface SimVehicle {
  id: number;
  laneIdx: number;
  s: number;
  v: number;
  length: number;
  vType: VehicleTypeCode;
  maxSpeed: number;
}

function buildScenarioBundle(params: {
  name: string;
  description: string;
  scenarioTag: string;
  coordMode: 'wgs84' | 'local_xy';
  originLon: number;
  originLat: number;
  lanes: LaneSimDef[];
  durationSec: number;
  dt: number;
  warmupSec: number;
  cycleSec: number;
  mainGreenSec: number;
  greenOffsetSec: number;
  transitPriority: boolean;
  seed: number;
  freeFlowSpeedMps: number;
}): SumoVizBundle {
  const {
    name,
    description,
    scenarioTag,
    coordMode,
    originLon,
    originLat,
    lanes,
    durationSec,
    dt,
    warmupSec,
    cycleSec,
    mainGreenSec,
    greenOffsetSec,
    transitPriority,
    seed,
    freeFlowSpeedMps,
  } = params;

  const rng = mulberry32(seed);
  const frameCount = Math.floor(durationSec / dt) + 1;
  const frameTimes = new Float32Array(frameCount);
  const frameOffsets = new Uint32Array(frameCount + 1);

  const recVehId: number[] = [];
  const recDx: number[] = [];
  const recDy: number[] = [];
  const recHeading: number[] = [];
  const recSpeed: number[] = [];
  const recType: number[] = [];

  const vehicles: SimVehicle[] = [];
  let nextId = 1;

  const pickType = (): { vType: VehicleTypeCode; length: number; factor: number } => {
    const r = rng();
    if (r < 0.08) return { vType: 1, length: 11.4, factor: 0.88 }; // bus
    if (r < 0.16) return { vType: 2, length: 8.2, factor: 0.84 }; // truck
    if (r < 0.25) return { vType: 3, length: 2.0, factor: 0.65 }; // bike
    return { vType: 0, length: 4.6, factor: 0.92 + rng() * 0.16 }; // car
  };

  // Pre-seed lanes identically across Baseline & Intervention (no confounding initial density/speed)
  for (let li = 0; li < lanes.length; li++) {
    const lane = lanes[li];
    const spacing = 24;
    for (let s = 12; s < lane.length - 16; s += spacing + rng() * 14) {
      const t = pickType();
      vehicles.push({
        id: nextId++,
        laneIdx: li,
        s,
        v: lane.speedLimit * 0.5 * t.factor,
        length: t.length,
        vType: t.vType,
        maxSpeed: lane.speedLimit * t.factor,
      });
    }
  }

  const isSignalGreen = (lane: LaneSimDef, stopIdx: number, t: number, hasBusApproaching: boolean): boolean => {
    // Strictly mutually-exclusive phase per intersection (3s all-red clearance prevents T-bone collisions).
    // Transit priority only extends main green slightly into the start of the cycle, never causing dual green.
    const coordOffset = stopIdx * greenOffsetSec;
    const phase = (((t - coordOffset) % cycleSec) + cycleSec) % cycleSec;
    const effectiveMainGreen = transitPriority && hasBusApproaching
      ? Math.min(cycleSec - 14, mainGreenSec + 5)
      : mainGreenSec;
    if (lane.signalGroup === 'main') {
      return phase < effectiveMainGreen;
    }
    return phase >= effectiveMainGreen + 3 && phase < cycleSec - 3;
  };

  const laneBuckets: SimVehicle[][] = lanes.map(() => []);
  const minBumperGap = 2.5;

  for (let f = 0; f < frameCount; f++) {
    const t = f * dt;
    frameTimes[f] = t;

    // Group vehicles by lane sorted front-to-back (descending s)
    for (let li = 0; li < lanes.length; li++) laneBuckets[li].length = 0;
    for (let k = 0; k < vehicles.length; k++) {
      laneBuckets[vehicles[k].laneIdx].push(vehicles[k]);
    }

    for (let li = 0; li < lanes.length; li++) {
      const lane = lanes[li];
      const bucket = laneBuckets[li];
      bucket.sort((a, b) => b.s - a.s);

      // Check transit signal priority near stop lines
      const busNearStop = lane.stopLines.map((stopS) =>
        bucket.some((v) => v.vType === 1 && v.s <= stopS + 4 && v.s >= stopS - 55)
      );

      for (let i = 0; i < bucket.length; i++) {
        const veh = bucket[i];
        let targetSpeed = veh.maxSpeed;

        // Car-following headway check against leader
        if (i > 0) {
          const leader = bucket[i - 1];
          const gap = leader.s - veh.s - leader.length * 0.5 - veh.length * 0.5 - minBumperGap;
          if (gap < 1.5) {
            targetSpeed = 0;
          } else if (gap < 24) {
            const safeV = Math.max(0, leader.v * 0.9 + (gap - 1.5) * 0.45);
            targetSpeed = Math.min(targetSpeed, safeV);
          }
        }

        // Traffic signal stop-line check
        for (let si = 0; si < lane.stopLines.length; si++) {
          const stopS = lane.stopLines[si];
          const distToStop = stopS - veh.s;
          if (distToStop >= 0 && distToStop < 40) {
            if (!isSignalGreen(lane, si, t, busNearStop[si])) {
              if (distToStop < 3.6) targetSpeed = 0;
              else targetSpeed = Math.min(targetSpeed, (distToStop - 2.5) * 0.42);
            }
          }
        }

        // Smooth identical acceleration / deceleration kinematics across scenarios
        const accel = targetSpeed > veh.v ? 2.3 : 4.2;
        if (targetSpeed > veh.v) veh.v = Math.min(targetSpeed, veh.v + accel * dt);
        else veh.v = Math.max(targetSpeed, veh.v - accel * dt);
        veh.s += veh.v * dt;

        // Hard SUMO-style non-overlap invariant: never let a follower clip its leader's bumper
        if (i > 0) {
          const leader = bucket[i - 1];
          const maxS = leader.s - leader.length * 0.5 - veh.length * 0.5 - minBumperGap;
          if (veh.s > maxS) {
            veh.s = maxS;
            veh.v = Math.min(veh.v, leader.v);
          }
        }
      }

      // Remove exited vehicles
      for (let i = vehicles.length - 1; i >= 0; i--) {
        if (vehicles[i].laneIdx === li && vehicles[i].s > lane.length) {
          vehicles.splice(i, 1);
        }
      }

      // Spawn new vehicles only if entrance has full length-aware clearance
      const backVeh = bucket.length > 0 ? bucket[bucket.length - 1] : undefined;
      if (rng() < lane.spawnRate * dt) {
        const picked = pickType();
        const requiredClear = (backVeh ? backVeh.length * 0.5 : 0) + picked.length * 0.5 + minBumperGap + 2.0;
        if (!backVeh || backVeh.s - 1 >= requiredClear) {
          vehicles.push({
            id: nextId++,
            laneIdx: li,
            s: 1,
            v: Math.min(lane.speedLimit * 0.65, lane.speedLimit * picked.factor),
            length: picked.length,
            vType: picked.vType,
            maxSpeed: lane.speedLimit * picked.factor,
          });
        }
      }
    }

    // Record frame SoA rows
    for (let k = 0; k < vehicles.length; k++) {
      const veh = vehicles[k];
      const lane = lanes[veh.laneIdx];
      const frontS = veh.s + veh.length * 0.5;
      recVehId.push(veh.id);
      recDx.push(lane.ox + lane.ux * frontS);
      recDy.push(lane.oy + lane.uy * frontS);
      recHeading.push(encodeHeadingU16(lane.headingDeg));
      recSpeed.push(encodeSpeedU16(veh.v));
      recType.push(veh.vType);
    }
    frameOffsets[f + 1] = recVehId.length;
  }

  const networkLanes: NetworkLane[] = lanes.map((l) => ({
    id: l.id,
    pts: [l.ox, l.oy, l.ox + l.ux * l.length, l.oy + l.uy * l.length],
    width: l.width,
    speedLimit: l.speedLimit,
  }));

  const bundle: SumoVizBundle = {
    manifest: {
      schemaVersion: 1,
      name,
      description,
      scenarioTag,
      coordMode,
      originLon,
      originLat,
      dt,
      duration: durationSec,
      warmupSec,
      seedCount: 1,
      freeFlowSpeedMps,
      haltingThresholdMps: 0.1,
      vTypes: [...VEHICLE_TYPE_NAMES],
      network: { lanes: networkLanes },
    },
    frameCount,
    frameTimes,
    frameOffsets,
    vehId: Uint32Array.from(recVehId),
    dxMeters: Float32Array.from(recDx),
    dyMeters: Float32Array.from(recDy),
    headingU16: Uint16Array.from(recHeading),
    speedU16: Uint16Array.from(recSpeed),
    vType: Uint8Array.from(recType),
    kpis: {
      spaceMeanSpeedMps: 0,
      spaceMeanSpeedKmh: 0,
      p50SpeedKmh: 0,
      p90SpeedKmh: 0,
      meanDelaySec: 0,
      bufferTimeIndex: 0,
      haltedCountAvg: 0,
      haltedSharePct: 0,
      peakActiveVehicles: 0,
      uniqueVehicles: 0,
      totalSteps: 0,
      warmupSec,
      seedCount: 1,
      teleportJumps: 0,
      freeFlowSpeedMps,
      haltingThresholdMps: 0.1,
    },
  };

  bundle.kpis = computeKpis(bundle);
  return bundle;
}

function createNycCorridorPair(): ScenarioPair {
  // Midtown Manhattan grid alignment (~28.9 deg CW from North for Avenues, ~118.9 deg for Cross-Streets)
  const aveAngleRad = (28.9 * Math.PI) / 180;
  const uxA = Math.sin(aveAngleRad);
  const uyA = Math.cos(aveAngleRad);
  const uxC = Math.cos(aveAngleRad);
  const uyC = -Math.sin(aveAngleRad);

  const lanes: LaneSimDef[] = [];

  // 6th Ave (Avenue of the Americas) Northbound 3 lanes + bike lane
  const aveOffsets = [-4.2, -0.6, 3.0];
  for (let i = 0; i < aveOffsets.length; i++) {
    const off = aveOffsets[i];
    lanes.push({
      id: `6th_ave_nb_${i}`,
      ox: uxC * off - uxA * 220,
      oy: uyC * off - uyA * 220,
      ux: uxA,
      uy: uyA,
      headingDeg: 28.9,
      length: 440,
      width: 3.3,
      speedLimit: 12.5,
      stopLines: [185, 295], // W 42nd St & W 43rd St stop bars
      signalGroup: 'main',
      spawnRate: 0.34,
    });
  }

  // 6th Ave Southbound bus/mixed lane to give rich bi-directional corridor depth
  lanes.push({
    id: '6th_ave_bus_nb',
    ox: uxC * 6.4 - uxA * 220,
    oy: uyC * 6.4 - uyA * 220,
    ux: uxA,
    uy: uyA,
    headingDeg: 28.9,
    length: 440,
    width: 3.1,
    speedLimit: 11.2,
    stopLines: [185, 295],
    signalGroup: 'main',
    spawnRate: 0.22,
  });

  // W 42nd St Eastbound (2 lanes) & Westbound (2 lanes)
  const crossOffsetsEB = [-4.8, -1.6];
  for (let i = 0; i < crossOffsetsEB.length; i++) {
    const off = crossOffsetsEB[i];
    lanes.push({
      id: `w42_eb_${i}`,
      ox: uxA * (-35 + off) - uxC * 195,
      oy: uyA * (-35 + off) - uyC * 195,
      ux: uxC,
      uy: uyC,
      headingDeg: 118.9,
      length: 390,
      width: 3.2,
      speedLimit: 11.1,
      stopLines: [175],
      signalGroup: 'cross',
      spawnRate: 0.25,
    });
  }
  const crossOffsetsWB = [1.8, 5.0];
  for (let i = 0; i < crossOffsetsWB.length; i++) {
    const off = crossOffsetsWB[i];
    lanes.push({
      id: `w42_wb_${i}`,
      ox: uxA * (-35 + off) + uxC * 195,
      oy: uyA * (-35 + off) + uyC * 195,
      ux: -uxC,
      uy: -uyC,
      headingDeg: 298.9,
      length: 390,
      width: 3.2,
      speedLimit: 11.1,
      stopLines: [175],
      signalGroup: 'cross',
      spawnRate: 0.25,
    });
  }

  // W 43rd St Westbound (2 lanes)
  for (let i = 0; i < 2; i++) {
    const off = -2 + i * 3.2;
    lanes.push({
      id: `w43_wb_${i}`,
      ox: uxA * (75 + off) + uxC * 180,
      oy: uyA * (75 + off) + uyC * 180,
      ux: -uxC,
      uy: -uyC,
      headingDeg: 298.9,
      length: 360,
      width: 3.0,
      speedLimit: 10.5,
      stopLines: [165],
      signalGroup: 'cross',
      spawnRate: 0.16,
    });
  }

  const originLon = -73.98385;
  const originLat = 40.75498;

  const baseline = buildScenarioBundle({
    name: 'Midtown NYC — 6th Ave Corridor',
    description: 'Out-of-sync 60s fixed-time signals causing northbound spillback at W 42nd St.',
    scenarioTag: 'Baseline · Fixed-Time',
    coordMode: 'wgs84',
    originLon,
    originLat,
    lanes,
    durationSec: 120,
    dt: 0.5,
    warmupSec: 10,
    cycleSec: 60,
    mainGreenSec: 21,
    greenOffsetSec: 26, // intentionally misaligned offset creates red-light stopping
    transitPriority: false,
    seed: 2026042,
    freeFlowSpeedMps: 12.5,
  });

  const intervention = buildScenarioBundle({
    name: 'Midtown NYC — 6th Ave Corridor',
    description: 'Coordinated green-wave progression with transit signal priority along 6th Ave.',
    scenarioTag: 'Intervention · Green Wave + TSP',
    coordMode: 'wgs84',
    originLon,
    originLat,
    lanes,
    durationSec: 120,
    dt: 0.5,
    warmupSec: 10,
    cycleSec: 46,
    mainGreenSec: 22,
    greenOffsetSec: 9, // matched progression speed
    transitPriority: true,
    seed: 2026042,
    freeFlowSpeedMps: 12.5,
  });

  return {
    id: 'nyc-corridor',
    label: 'Midtown NYC — 6th Ave Signal Retiming',
    subtitle: 'Illustrative demo · OpenFreeMap 3D buildings · 6th Ave & W 42nd St',
    defaultTheme: 'paper',
    baseline,
    intervention,
    cameraHint: { zoom: 16.45, pitch: 56, bearing: -18 },
  };
}

function createBlueprintGridPair(): ScenarioPair {
  const lanes: LaneSimDef[] = [
    // Northbound (2 lanes)
    { id: 'nb_0', ox: 1.8, oy: -220, ux: 0, uy: 1, headingDeg: 0, length: 440, width: 3.4, speedLimit: 13.89, stopLines: [204], signalGroup: 'main', spawnRate: 0.34 },
    { id: 'nb_1', ox: 5.4, oy: -220, ux: 0, uy: 1, headingDeg: 0, length: 440, width: 3.4, speedLimit: 13.89, stopLines: [204], signalGroup: 'main', spawnRate: 0.30 },
    // Southbound (2 lanes)
    { id: 'sb_0', ox: -1.8, oy: 220, ux: 0, uy: -1, headingDeg: 180, length: 440, width: 3.4, speedLimit: 13.89, stopLines: [204], signalGroup: 'main', spawnRate: 0.32 },
    { id: 'sb_1', ox: -5.4, oy: 220, ux: 0, uy: -1, headingDeg: 180, length: 440, width: 3.4, speedLimit: 13.89, stopLines: [204], signalGroup: 'main', spawnRate: 0.28 },
    // Eastbound (2 lanes)
    { id: 'eb_0', ox: -220, oy: -1.8, ux: 1, uy: 0, headingDeg: 90, length: 440, width: 3.4, speedLimit: 12.5, stopLines: [204], signalGroup: 'cross', spawnRate: 0.26 },
    { id: 'eb_1', ox: -220, oy: -5.4, ux: 1, uy: 0, headingDeg: 90, length: 440, width: 3.4, speedLimit: 12.5, stopLines: [204], signalGroup: 'cross', spawnRate: 0.22 },
    // Westbound (2 lanes)
    { id: 'wb_0', ox: 220, oy: 1.8, ux: -1, uy: 0, headingDeg: 270, length: 440, width: 3.4, speedLimit: 12.5, stopLines: [204], signalGroup: 'cross', spawnRate: 0.26 },
    { id: 'wb_1', ox: 220, oy: 5.4, ux: -1, uy: 0, headingDeg: 270, length: 440, width: 3.4, speedLimit: 12.5, stopLines: [204], signalGroup: 'cross', spawnRate: 0.22 },
  ];

  const baseline = buildScenarioBundle({
    name: 'Synthetic 4-Way Grid',
    description: 'Zero-egress academic intersection running 60s fixed-time split.',
    scenarioTag: 'Baseline · Fixed 60s',
    coordMode: 'local_xy',
    originLon: 0,
    originLat: 0,
    lanes,
    durationSec: 120,
    dt: 0.5,
    warmupSec: 10,
    cycleSec: 60,
    mainGreenSec: 20,
    greenOffsetSec: 0,
    transitPriority: false,
    seed: 9001,
    freeFlowSpeedMps: 13.89,
  });

  const intervention = buildScenarioBundle({
    name: 'Synthetic 4-Way Grid',
    description: 'Actuated demand-responsive phase split prioritizing heavy arterial demand.',
    scenarioTag: 'Intervention · Actuated Split',
    coordMode: 'local_xy',
    originLon: 0,
    originLat: 0,
    lanes,
    durationSec: 120,
    dt: 0.5,
    warmupSec: 10,
    cycleSec: 45,
    mainGreenSec: 28,
    greenOffsetSec: 0,
    transitPriority: true,
    seed: 9001,
    freeFlowSpeedMps: 13.89,
  });

  return {
    id: 'blueprint-grid',
    label: 'Synthetic 4-Way Grid (Blueprint 3D)',
    subtitle: 'Zero-egress local XY academic benchmark · Offline drafting floor',
    defaultTheme: 'blueprint',
    baseline,
    intervention,
    cameraHint: { zoom: 16.5, pitch: 52, bearing: -26 },
  };
}

const DEMO_CACHE = new Map<DemoId, ScenarioPair>();

export function getDemoPair(id: DemoId): ScenarioPair {
  const cached = DEMO_CACHE.get(id);
  if (cached) return cached;
  const pair = id === 'blueprint-grid' ? createBlueprintGridPair() : createNycCorridorPair();
  DEMO_CACHE.set(id, pair);
  return pair;
}
