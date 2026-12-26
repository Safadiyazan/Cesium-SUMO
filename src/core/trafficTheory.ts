import { lonLatToMeters, metersToLonLat } from './sumoviz';
import type { CalibrationRegimeStats, CalibrationSummary, NetworkLane } from './types';

export const DEFAULT_MIN_CONFIDENCE = 0.5;
export const DEFAULT_MAX_DIST_M = 25.0;
export const DEFAULT_MIN_COS_HEADING = 0.7;
const GRID_CELL_M = 50.0;
const MAX_SEG_CELLS = 256;

export type TrafficRegime = 'free_flow' | 'transition' | 'congested';
export type CalibrationRegimeKey = TrafficRegime | 'unknown';

export interface TomTomProbeSegment {
  lat: number;
  lon: number;
  currentSpeedKmh: number;
  freeFlowSpeedKmh: number;
  confidence: number;
  roadClosure: boolean;
  coordinates?: { latitude: number; longitude: number }[];
}

export interface DemandFactorResult {
  speedRatio: number;
  densityRatio: number;
  regime: TrafficRegime;
  demandFactor: number;
  demandFactorRange: { p10: number; p50: number; p90: number };
}

export interface LaneObservation {
  obsSpeedMps: number;
  obsFreeFlowMps: number;
  obsConfidence: number;
  obsClosure: boolean;
  demandFactor: number;
  regime: TrafficRegime;
  matchDistM: number;
}

export interface MatchOptions {
  minConfidence?: number;
  maxDistM?: number;
  minCosHeading?: number;
  allowPointFallback?: boolean;
}

export interface CalibrationMeta {
  source: string;
  capturedAt: string;
  split?: CalibrationSummary['split'];
  probesRequested: number;
  probesMatched: number;
  minConfidence?: number;
  rejectionCounts?: Record<string, number>;
  halfRunDriftKmh?: number | null;
  halfRunAbsDriftKmh?: number | null;
  singleSeedWarning?: boolean;
}

function roundTo(v: number, digits: number): number {
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
}

export function normalizeConfidence(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw >= 0 && raw <= 1) return raw;
  if (raw >= 2 && raw <= 100 && Number.isInteger(raw)) return raw / 100;
  return null;
}

function fdEval(sr: number, crit: number): { densityRatio: number; demandFactor: number; regime: TrafficRegime } {
  if (sr >= 0.9) {
    const u = (1.15 - sr) / 0.25;
    return {
      densityRatio: 0.08 + 0.2 * u,
      demandFactor: 0.75 + 0.2 * u,
      regime: 'free_flow',
    };
  }
  if (sr >= crit) {
    const t = (0.9 - sr) / Math.max(1e-6, 0.9 - crit);
    return {
      densityRatio: 0.28 + 0.12 * t,
      demandFactor: 0.95 + 0.15 * t,
      regime: 'transition',
    };
  }
  const w = (0.4 * crit) / 0.6;
  const densityRatio = Math.min(1.0, w / Math.max(1e-6, sr + w));
  const depth = Math.max(0, Math.min(1, (densityRatio - 0.4) / 0.6));
  return {
    densityRatio,
    demandFactor: 1.1 + 0.55 * depth,
    regime: 'congested',
  };
}

/**
 * Invert a continuous, strictly monotonic piecewise Newell-Daganzo speed-to-demand heuristic.
 * Mirrors `tools/tomtom_calibrator.py::speed_ratio_to_demand` exactly.
 */
export function computeDemandFactorFromSpeed(
  obsSpeedKmh: number,
  freeFlowKmh: number,
  criticalSpeedRatio = 0.82
): DemandFactorResult {
  if (
    !Number.isFinite(obsSpeedKmh) ||
    !Number.isFinite(freeFlowKmh) ||
    obsSpeedKmh < 0 ||
    freeFlowKmh <= 0
  ) {
    return {
      speedRatio: 1.0,
      densityRatio: 0.25,
      regime: 'free_flow',
      demandFactor: 1.0,
      demandFactorRange: { p10: 1.0, p50: 1.0, p90: 1.0 },
    };
  }

  const sr = Math.max(0.05, Math.min(1.15, obsSpeedKmh / freeFlowKmh));
  const crit = Math.max(0.55, Math.min(0.89, Number.isFinite(criticalSpeedRatio) ? criticalSpeedRatio : 0.82));
  const { densityRatio, demandFactor, regime } = fdEval(sr, crit);
  const sweep = [0.76, crit, 0.88].map((c) => fdEval(sr, c).demandFactor).sort((a, b) => a - b);

  return {
    speedRatio: roundTo(sr, 4),
    densityRatio: roundTo(Math.max(0.05, Math.min(1.0, densityRatio)), 4),
    regime,
    demandFactor: roundTo(Math.max(0.35, Math.min(1.65, demandFactor)), 4),
    demandFactorRange: {
      p10: roundTo(Math.max(0.35, Math.min(1.65, sweep[0])), 4),
      p50: roundTo(maxClamp(sweep[1]), 4),
      p90: roundTo(maxClamp(sweep[2]), 4),
    },
  };
}

function maxClamp(v: number): number {
  return Math.max(0.35, Math.min(1.65, v));
}

function laneMidpointAndDir(
  pts: readonly number[]
): { mx: number; my: number; ux: number; uy: number; lengthM: number } | null {
  if (pts.length < 4 || pts.length % 2 !== 0) return null;
  for (let i = 0; i < pts.length; i++) {
    if (!Number.isFinite(pts[i])) return null;
  }
  const nPts = Math.floor(pts.length / 2);
  let totalLen = 0;
  const segLens: number[] = new Array(nPts - 1);
  for (let i = 0; i < nPts - 1; i++) {
    const d = Math.hypot(pts[(i + 1) * 2] - pts[i * 2], pts[(i + 1) * 2 + 1] - pts[i * 2 + 1]);
    segLens[i] = d;
    totalLen += d;
  }
  if (totalLen < 1e-4) return null;
  const half = totalLen * 0.5;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const d = segLens[i];
    if (acc + d >= half || i === segLens.length - 1) {
      const frac = d > 0 ? Math.max(0, Math.min(1, (half - acc) / d)) : 0;
      const x0 = pts[i * 2];
      const y0 = pts[i * 2 + 1];
      const x1 = pts[(i + 1) * 2];
      const y1 = pts[(i + 1) * 2 + 1];
      const denom = Math.max(1e-6, d);
      return {
        mx: x0 + frac * (x1 - x0),
        my: y0 + frac * (y1 - y0),
        ux: (x1 - x0) / denom,
        uy: (y1 - y0) / denom,
        lengthM: totalLen,
      };
    }
    acc += d;
  }
  return null;
}

function pointToSegmentDistAndDir(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { dist: number; ux: number; uy: number } {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const segLenSq = vx * vx + vy * vy;
  if (segLenSq < 1e-8) {
    return { dist: Math.hypot(px - x0, py - y0), ux: 0, uy: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - x0) * vx + (py - y0) * vy) / segLenSq));
  const cx = x0 + t * vx;
  const cy = y0 + t * vy;
  const segLen = Math.sqrt(segLenSq);
  return {
    dist: Math.hypot(px - cx, py - cy),
    ux: vx / segLen,
    uy: vy / segLen,
  };
}

/**
 * Select spatially stratified WGS84 corridor probe coordinates across motorized arterial lanes.
 */
export function selectStratifiedLaneProbes(
  lanes: readonly NetworkLane[],
  originLon: number,
  originLat: number,
  maxProbes = 16,
  minSpacingM = 150
): { lat: number; lon: number }[] {
  if (!Number.isFinite(originLon) || !Number.isFinite(originLat) || maxProbes <= 0) {
    return [];
  }

  const candidates: { score: number; mx: number; my: number }[] = [];
  for (const lane of lanes) {
    if (lane.motorized === false) continue;
    const mid = laneMidpointAndDir(lane.pts);
    if (!mid) continue;
    const spd = lane.speedLimit && Number.isFinite(lane.speedLimit) && lane.speedLimit > 0 ? lane.speedLimit : 13.89;
    candidates.push({ score: mid.lengthM * Math.max(1, spd), mx: mid.mx, my: mid.my });
  }

  candidates.sort((a, b) => b.score - a.score);
  const chosen: { mx: number; my: number }[] = [];
  const probes: { lat: number; lon: number }[] = [];

  for (const c of candidates) {
    if (chosen.some((p) => Math.hypot(c.mx - p.mx, c.my - p.my) < minSpacingM)) {
      continue;
    }
    chosen.push({ mx: c.mx, my: c.my });
    const [lon, lat] = metersToLonLat(c.mx, c.my, originLon, originLat);
    probes.push({
      lat: roundTo(lat, 6),
      lon: roundTo(lon, 6),
    });
    if (probes.length >= maxProbes) break;
  }

  return probes;
}

/**
 * Map TomTom Flow Segment Data probes onto motorized SUMO lanes using a 50m spatial grid index,
 * strict distance (<= 25m), heading alignment (cos >= 0.70), and confidence abstention (>= 0.50).
 */
export function matchTomTomProbesToLanesDetailed(
  lanes: readonly NetworkLane[],
  probes: readonly TomTomProbeSegment[],
  originLon: number,
  originLat: number,
  opts: MatchOptions = {}
): { observations: Map<string, LaneObservation>; rejectionCounts: Record<string, number> } {
  const minConfidence = opts.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const maxDistM = opts.maxDistM ?? DEFAULT_MAX_DIST_M;
  const minCosHeading = opts.minCosHeading ?? DEFAULT_MIN_COS_HEADING;
  const allowPointFallback = opts.allowPointFallback ?? false;

  const rejectionCounts: Record<string, number> = {
    invalidProbe: 0,
    lowConfidence: 0,
    noGeometry: 0,
    nonMotorizedLane: 0,
    outOfRangeDist: 0,
    headingMismatch: 0,
  };
  const observations = new Map<string, LaneObservation>();
  if (!Number.isFinite(originLon) || !Number.isFinite(originLat) || lanes.length === 0 || probes.length === 0) {
    return { observations, rejectionCounts };
  }

  interface PreparedProbe {
    curKmh: number;
    ffKmh: number;
    conf: number;
    closure: boolean;
    segs: [number, number, number, number][];
    midPt: [number, number] | null;
  }

  const validProbes: PreparedProbe[] = [];
  for (const p of probes) {
    if (!p || !Number.isFinite(p.currentSpeedKmh) || !Number.isFinite(p.freeFlowSpeedKmh)) {
      rejectionCounts.invalidProbe++;
      continue;
    }
    if (p.currentSpeedKmh < 0 || p.freeFlowSpeedKmh <= 0) {
      rejectionCounts.invalidProbe++;
      continue;
    }
    const normConf = normalizeConfidence(p.confidence);
    if (normConf === null) {
      rejectionCounts.invalidProbe++;
      continue;
    }
    if (normConf < minConfidence) {
      rejectionCounts.lowConfidence++;
      continue;
    }

    const localPts: [number, number][] = [];
    if (Array.isArray(p.coordinates)) {
      for (const pt of p.coordinates) {
        if (
          pt &&
          Number.isFinite(pt.latitude) &&
          Number.isFinite(pt.longitude) &&
          Math.abs(pt.latitude) <= 90 &&
          Math.abs(pt.longitude) <= 180
        ) {
          localPts.push(lonLatToMeters(pt.longitude, pt.latitude, originLon, originLat));
        }
      }
    }
    const segs: [number, number, number, number][] = [];
    for (let i = 0; i + 1 < localPts.length; i++) {
      const [x0, y0] = localPts[i];
      const [x1, y1] = localPts[i + 1];
      if (Math.hypot(x1 - x0, y1 - y0) > 0.1) {
        segs.push([x0, y0, x1, y1]);
      }
    }

    const midPt: [number, number] | null =
      allowPointFallback &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lon) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lon) <= 180
        ? lonLatToMeters(p.lon, p.lat, originLon, originLat)
        : null;

    if (segs.length === 0 && midPt === null) {
      rejectionCounts.noGeometry++;
      continue;
    }
    validProbes.push({
      curKmh: p.currentSpeedKmh,
      ffKmh: p.freeFlowSpeedKmh,
      conf: normConf,
      closure: p.roadClosure === true,
      segs,
      midPt,
    });
  }

  if (validProbes.length === 0) {
    return { observations, rejectionCounts };
  }

  const grid = new Map<string, [number, number][]>();
  const addCell = (cx: number, cy: number, pIdx: number, sIdx: number) => {
    const key = `${cx},${cy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push([pIdx, sIdx]);
  };

  for (let pIdx = 0; pIdx < validProbes.length; pIdx++) {
    const p = validProbes[pIdx];
    if (p.segs.length > 0) {
      for (let sIdx = 0; sIdx < p.segs.length; sIdx++) {
        const [x0, y0, x1, y1] = p.segs[sIdx];
        const cx0 = Math.floor((Math.min(x0, x1) - maxDistM) / GRID_CELL_M);
        const cx1 = Math.floor((Math.max(x0, x1) + maxDistM) / GRID_CELL_M);
        const cy0 = Math.floor((Math.min(y0, y1) - maxDistM) / GRID_CELL_M);
        const cy1 = Math.floor((Math.max(y0, y1) + maxDistM) / GRID_CELL_M);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_SEG_CELLS) {
          rejectionCounts.invalidProbe++;
          continue;
        }
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cy = cy0; cy <= cy1; cy++) {
            addCell(cx, cy, pIdx, sIdx);
          }
        }
      }
    } else if (p.midPt) {
      const [mx, my] = p.midPt;
      const cx0 = Math.floor((mx - maxDistM) / GRID_CELL_M);
      const cx1 = Math.floor((mx + maxDistM) / GRID_CELL_M);
      const cy0 = Math.floor((my - maxDistM) / GRID_CELL_M);
      const cy1 = Math.floor((my + maxDistM) / GRID_CELL_M);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          addCell(cx, cy, pIdx, -1);
        }
      }
    }
  }

  for (const lane of lanes) {
    if (lane.motorized === false) {
      rejectionCounts.nonMotorizedLane++;
      continue;
    }
    const mid = laneMidpointAndDir(lane.pts);
    if (!mid) continue;
    const candidates = grid.get(`${Math.floor(mid.mx / GRID_CELL_M)},${Math.floor(mid.my / GRID_CELL_M)}`);
    if (!candidates) {
      rejectionCounts.outOfRangeDist++;
      continue;
    }

    let sawNear = false;
    let sawHeadingReject = false;
    const probeBest = new Map<number, [number, number]>();
    const pointBest = new Map<number, number>();

    for (const [pIdx, sIdx] of candidates) {
      const p = validProbes[pIdx];
      if (sIdx >= 0) {
        const [x0, y0, x1, y1] = p.segs[sIdx];
        const { dist, ux, uy } = pointToSegmentDistAndDir(mid.mx, mid.my, x0, y0, x1, y1);
        if (dist > maxDistM) continue;
        sawNear = true;
        const cosH = mid.ux * ux + mid.uy * uy;
        if (cosH < minCosHeading) {
          sawHeadingReject = true;
          continue;
        }
        const prev = probeBest.get(pIdx);
        if (!prev || dist < prev[0]) {
          probeBest.set(pIdx, [dist, cosH]);
        }
      } else if (p.midPt) {
        const dist = Math.hypot(mid.mx - p.midPt[0], mid.my - p.midPt[1]);
        if (dist <= maxDistM) {
          sawNear = true;
          const prev = pointBest.get(pIdx);
          if (prev === undefined || dist < prev) {
            pointBest.set(pIdx, dist);
          }
        }
      }
    }

    let bestScore = Infinity;
    let bestObs: LaneObservation | null = null;

    for (const [pIdx, [bestD, bestCos]] of probeBest) {
      const p = validProbes[pIdx];
      const score = bestD - 4.0 * bestCos - 2.0 * p.conf;
      if (score < bestScore) {
        bestScore = score;
        const fd = computeDemandFactorFromSpeed(p.curKmh, p.ffKmh);
        bestObs = {
          obsSpeedMps: roundTo(p.curKmh / 3.6, 3),
          obsFreeFlowMps: roundTo(p.ffKmh / 3.6, 3),
          obsConfidence: roundTo(p.conf, 3),
          obsClosure: p.closure,
          demandFactor: fd.demandFactor,
          regime: fd.regime,
          matchDistM: roundTo(bestD, 2),
        };
      }
    }

    if (!bestObs && pointBest.size > 0) {
      for (const [pIdx, dist] of pointBest) {
        const p = validProbes[pIdx];
        const score = dist - 2.0 * p.conf;
        if (score < bestScore) {
          bestScore = score;
          const fd = computeDemandFactorFromSpeed(p.curKmh, p.ffKmh);
          bestObs = {
            obsSpeedMps: roundTo(p.curKmh / 3.6, 3),
            obsFreeFlowMps: roundTo(p.ffKmh / 3.6, 3),
            obsConfidence: roundTo(p.conf, 3),
            obsClosure: p.closure,
            demandFactor: fd.demandFactor,
            regime: fd.regime,
            matchDistM: roundTo(dist, 2),
          };
        }
      }
    }

    if (bestObs) {
      observations.set(lane.id, bestObs);
    } else if (sawNear && sawHeadingReject) {
      rejectionCounts.headingMismatch++;
    } else {
      rejectionCounts.outOfRangeDist++;
    }
  }

  return { observations, rejectionCounts };
}

export function matchTomTomProbesToLanes(
  lanes: readonly NetworkLane[],
  probes: readonly TomTomProbeSegment[],
  originLon: number,
  originLat: number,
  opts: MatchOptions = {}
): Map<string, LaneObservation> {
  return matchTomTomProbesToLanesDetailed(lanes, probes, originLon, originLat, opts).observations;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function pearsonCorr(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx <= 1e-12 || dy <= 1e-12) return null;
  return roundTo(num / Math.sqrt(dx * dy), 3);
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

/**
 * Compute symmetric lane-level calibration scorecard strictly over motorized active lanes having
 * finite `simSpeedMps >= 0`, finite `obsSpeedMps >= 0`, and finite `obsConfidence` in `[minConf, 1]`.
 */
export function computeCalibrationSummary(
  lanes: readonly NetworkLane[],
  obsByLane: Map<string, LaneObservation> | null,
  meta: CalibrationMeta
): CalibrationSummary {
  const minConf = meta.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const totalLanes = lanes.length;
  let motorizedLanes = 0;
  const absErrs: number[] = [];
  const signedErrs: number[] = [];
  const sqErrs: number[] = [];
  let pctErrSum = 0;
  let pctErrCount = 0;
  let obsSum = 0;
  let simSum = 0;
  let confSum = 0;
  const confVals: number[] = [];
  const clusterSq = new Map<string, { sum: number; count: number }>();

  const regimeBuckets: Record<CalibrationRegimeKey, { err: number; abs: number }[]> = {
    free_flow: [],
    transition: [],
    congested: [],
    unknown: [],
  };

  for (const lane of lanes) {
    if (lane.motorized === false) continue;
    motorizedLanes++;
    const live = obsByLane?.get(lane.id);
    const closure = live ? live.obsClosure : lane.obsClosure === true;
    if (closure) continue;

    const simMps = lane.simSpeedMps;
    if (typeof simMps !== 'number' || !Number.isFinite(simMps) || simMps < 0) continue;

    const obsMps = live ? live.obsSpeedMps : lane.obsSpeedMps;
    const ffMps = live ? live.obsFreeFlowMps : lane.obsFreeFlowMps;
    const conf = live ? live.obsConfidence : lane.obsConfidence;
    if (
      typeof obsMps !== 'number' ||
      !Number.isFinite(obsMps) ||
      obsMps < 0 ||
      typeof conf !== 'number' ||
      !Number.isFinite(conf) ||
      conf < 0 ||
      conf > 1 ||
      conf < minConf
    ) {
      continue;
    }

    const simKmh = simMps * 3.6;
    const obsKmh = obsMps * 3.6;
    const err = simKmh - obsKmh;
    const absE = Math.abs(err);
    const sqE = err * err;
    absErrs.push(absE);
    signedErrs.push(err);
    sqErrs.push(sqE);
    if (obsKmh >= 2.0) {
      pctErrSum += (absE / obsKmh) * 100;
      pctErrCount++;
    }
    obsSum += obsKmh;
    simSum += simKmh;
    confSum += conf;
    confVals.push(conf);

    const hasFf = typeof ffMps === 'number' && Number.isFinite(ffMps) && ffMps > 0;
    const regime: CalibrationRegimeKey = hasFf
      ? computeDemandFactorFromSpeed(obsKmh, (ffMps as number) * 3.6).regime
      : 'unknown';
    const ckey = `${roundTo(obsMps, 3)}:${hasFf ? roundTo(ffMps as number, 3) : -1}`;
    const prevCluster = clusterSq.get(ckey);
    if (prevCluster) {
      prevCluster.sum += sqE;
      prevCluster.count++;
    } else {
      clusterSq.set(ckey, { sum: sqE, count: 1 });
    }
    regimeBuckets[regime].push({ err, abs: absE });
  }

  const n = absErrs.length;
  const absSorted = [...absErrs].sort((a, b) => a - b);
  const signedSorted = [...signedErrs].sort((a, b) => a - b);
  const sqSum = sqErrs.reduce((s, v) => s + v, 0);
  const rmse = n > 0 ? Math.sqrt(sqSum / n) : 0;
  const mae = n > 0 ? absErrs.reduce((s, v) => s + v, 0) / n : 0;
  const wape = obsSum > 0 ? (absErrs.reduce((s, v) => s + v, 0) / obsSum) * 100 : 0;

  let maeSe = 0;
  if (n >= 2) {
    const varAbs = absErrs.reduce((s, v) => s + (v - mae) * (v - mae), 0) / (n - 1);
    maeSe = Math.sqrt(varAbs / n);
  }

  const clusters = Array.from(clusterSq.values());
  let ciLow = rmse;
  let ciHigh = rmse;
  if (clusters.length >= 3) {
    const rng = mulberry32(42);
    const k = clusters.length;
    const bootRmses: number[] = new Array(1000);
    for (let b = 0; b < 1000; b++) {
      let s = 0;
      let cnt = 0;
      for (let j = 0; j < k; j++) {
        const cl = clusters[Math.floor(rng() * k)];
        s += cl.sum;
        cnt += cl.count;
      }
      bootRmses[b] = cnt > 0 ? Math.sqrt(s / cnt) : 0;
    }
    bootRmses.sort((a, b) => a - b);
    ciLow = percentile(bootRmses, 2.5);
    ciHigh = percentile(bootRmses, 97.5);
  }

  const buildRegime = (rk: CalibrationRegimeKey): CalibrationRegimeStats => {
    const arr = regimeBuckets[rk];
    if (arr.length === 0) return { count: 0, maeKmh: 0, rmseKmh: 0, meanBiasKmh: 0 };
    return {
      count: arr.length,
      maeKmh: roundTo(arr.reduce((s, x) => s + x.abs, 0) / arr.length, 2),
      rmseKmh: roundTo(Math.sqrt(arr.reduce((s, x) => s + x.err * x.err, 0) / arr.length), 2),
      meanBiasKmh: roundTo(arr.reduce((s, x) => s + x.err, 0) / arr.length, 2),
    };
  };

  const out: CalibrationSummary = {
    source: meta.source,
    capturedAt: meta.capturedAt,
    split: meta.split ?? 'in_sample',
    matchedLanes: n,
    motorizedLanes,
    totalLanes,
    coveragePct: motorizedLanes > 0 ? roundTo((n / motorizedLanes) * 100, 1) : 0,
    probesRequested: Math.max(0, Math.round(meta.probesRequested)),
    probesMatched: Math.max(0, Math.round(meta.probesMatched)),
    rmseKmh: roundTo(rmse, 2),
    maeKmh: roundTo(mae, 2),
    p50ErrKmh: roundTo(percentile(absSorted, 50), 2),
    p90ErrKmh: roundTo(percentile(absSorted, 90), 2),
    mapePct: pctErrCount > 0 ? roundTo(pctErrSum / pctErrCount, 1) : 0,
    mapeLanes: pctErrCount,
    wapePct: roundTo(wape, 1),
    biasP10Kmh: roundTo(percentile(signedSorted, 10), 2),
    biasP50Kmh: roundTo(percentile(signedSorted, 50), 2),
    biasP90Kmh: roundTo(percentile(signedSorted, 90), 2),
    maeSeKmh: roundTo(maeSe, 2),
    rmseCi95LowKmh: roundTo(ciLow, 2),
    rmseCi95HighKmh: roundTo(ciHigh, 2),
    confErrorCorr: pearsonCorr(confVals, absErrs),
    meanObsKmh: n > 0 ? roundTo(obsSum / n, 2) : 0,
    meanSimKmh: n > 0 ? roundTo(simSum / n, 2) : 0,
    meanConfidence: n > 0 ? roundTo(confSum / n, 3) : 0,
    byRegime: {
      free_flow: buildRegime('free_flow'),
      transition: buildRegime('transition'),
      congested: buildRegime('congested'),
      unknown: buildRegime('unknown'),
    },
    ...(meta.rejectionCounts ? { rejectionCounts: { ...meta.rejectionCounts } } : {}),
    singleSeedWarning: meta.singleSeedWarning ?? true,
  };
  if (typeof meta.halfRunDriftKmh === 'number' && Number.isFinite(meta.halfRunDriftKmh)) {
    out.halfRunDriftKmh = roundTo(meta.halfRunDriftKmh, 2);
  }
  if (typeof meta.halfRunAbsDriftKmh === 'number' && Number.isFinite(meta.halfRunAbsDriftKmh)) {
    out.halfRunAbsDriftKmh = roundTo(meta.halfRunAbsDriftKmh, 2);
  }
  return out;
}
