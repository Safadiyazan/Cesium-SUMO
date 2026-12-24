import { ScenarioDelta, ScenarioKpis, SumoVizBundle } from './types';

export interface KpiOptions {
  warmupSec?: number;
  haltingThresholdMps?: number;
  freeFlowSpeedMps?: number;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const base = Math.floor(pos);
  const rest = pos - base;
  if (base + 1 < sorted.length) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

/**
 * Exact Edie / HCM traffic KPI computation over an identical spatial-temporal box.
 * Space-Mean Speed = VKT / VHT = sum(v_i * dt_i) / sum(dt_i) (never unweighted TMS).
 */
export function computeKpis(bundle: SumoVizBundle, options: KpiOptions = {}): ScenarioKpis {
  const warmupSec = options.warmupSec ?? bundle.manifest.warmupSec ?? 0;
  const haltingThresholdMps = options.haltingThresholdMps ?? bundle.manifest.haltingThresholdMps ?? 0.1;
  const freeFlowSpeedMps =
    options.freeFlowSpeedMps ??
    (bundle.manifest.freeFlowSpeedMps > 0 ? bundle.manifest.freeFlowSpeedMps : 13.89);

  const { frameCount, frameTimes, frameOffsets, vehId, dxMeters, dyMeters, speedU16 } = bundle;
  const defaultDt = bundle.manifest.dt > 0 ? bundle.manifest.dt : 1.0;

  let vkt = 0; // sum(v * dt) in meters
  let vht = 0; // sum(dt) in vehicle-seconds
  let totalDelaySec = 0;
  let totalObs = 0;
  let haltedObs = 0;
  let activeFrames = 0;
  let peakActiveVehicles = 0;
  let teleportJumps = 0;

  const uniqueVeh = new Set<number>();
  const speedsSample: number[] = [];
  const vehDist = new Map<number, number>();
  const vehTime = new Map<number, number>();
  const prevFramePos = new Map<number, { dx: number; dy: number; speed: number; t: number }>();

  // Cap percentile reservoir to avoid excessive sort cost on multi-million-row runs
  const maxSamples = 200_000;
  const totalApprox = Math.max(1, vehId.length);
  const sampleStride = Math.max(1, Math.floor(totalApprox / maxSamples));
  let obsCursor = 0;

  for (let f = 0; f < frameCount; f++) {
    const t = frameTimes[f];
    if (t < warmupSec) continue;

    const dt =
      f + 1 < frameCount
        ? Math.max(1e-3, frameTimes[f + 1] - t)
        : f > 0
          ? Math.max(1e-3, t - frameTimes[f - 1])
          : defaultDt;

    const start = frameOffsets[f];
    const end = frameOffsets[f + 1];
    const count = end - start;

    activeFrames++;
    if (count > peakActiveVehicles) peakActiveVehicles = count;

    for (let i = start; i < end; i++) {
      const id = vehId[i];
      const dx = dxMeters[i];
      const dy = dyMeters[i];
      const v = speedU16[i] / 100;

      uniqueVeh.add(id);
      totalObs++;
      vkt += v * dt;
      vht += dt;

      if (v < haltingThresholdMps) {
        haltedObs++;
      }

      const speedRatio = Math.min(v, freeFlowSpeedMps) / freeFlowSpeedMps;
      totalDelaySec += Math.max(0, 1 - speedRatio) * dt;

      vehDist.set(id, (vehDist.get(id) ?? 0) + v * dt);
      vehTime.set(id, (vehTime.get(id) ?? 0) + dt);

      if (obsCursor % sampleStride === 0) {
        speedsSample.push(v * 3.6);
      }
      obsCursor++;

      const prev = prevFramePos.get(id);
      if (prev) {
        const frameDt = Math.max(dt, t - prev.t, 0.1);
        const jumpDist = Math.hypot(dx - prev.dx, dy - prev.dy);
        const maxPlausible = Math.max(40, 2.5 * Math.max(v, prev.speed, 20) * frameDt);
        if (jumpDist > maxPlausible) {
          teleportJumps++;
        }
      }
      prevFramePos.set(id, { dx, dy, speed: v, t });
    }
  }

  const spaceMeanSpeedMps = vht > 0 ? vkt / vht : 0;
  speedsSample.sort((a, b) => a - b);

  const ttRates: number[] = [];
  for (const [id, timeSec] of vehTime) {
    if (timeSec < defaultDt * 2) continue;
    const dist = vehDist.get(id) ?? 0;
    const vehSms = Math.max(0.25, dist / timeSec);
    ttRates.push(1 / vehSms); // s/m travel time rate
  }
  ttRates.sort((a, b) => a - b);
  const p50Rate = quantile(ttRates, 0.5);
  const p95Rate = quantile(ttRates, 0.95);
  const bufferTimeIndex = p50Rate > 1e-6 ? Math.max(0, (p95Rate - p50Rate) / p50Rate) : 0;

  return {
    spaceMeanSpeedMps,
    spaceMeanSpeedKmh: spaceMeanSpeedMps * 3.6,
    p50SpeedKmh: quantile(speedsSample, 0.5),
    p90SpeedKmh: quantile(speedsSample, 0.9),
    meanDelaySec: uniqueVeh.size > 0 ? totalDelaySec / uniqueVeh.size : 0,
    bufferTimeIndex,
    haltedCountAvg: activeFrames > 0 ? haltedObs / activeFrames : 0,
    haltedSharePct: totalObs > 0 ? (haltedObs / totalObs) * 100 : 0,
    peakActiveVehicles,
    uniqueVehicles: uniqueVeh.size,
    totalSteps: activeFrames,
    warmupSec,
    seedCount: bundle.manifest.seedCount ?? 1,
    teleportJumps,
    freeFlowSpeedMps,
    haltingThresholdMps,
  };
}

export function computeScenarioDelta(baseline: ScenarioKpis, intervention: ScenarioKpis): ScenarioDelta {
  const pct = (base: number, next: number): number => {
    if (!Number.isFinite(base) || Math.abs(base) < 1e-6) return 0;
    return ((next - base) / base) * 100;
  };
  const asymmetryReasons: string[] = [];
  if (Math.abs(baseline.warmupSec - intervention.warmupSec) >= 1e-6) asymmetryReasons.push('warmup');
  if (Math.abs(baseline.haltingThresholdMps - intervention.haltingThresholdMps) >= 1e-6) {
    asymmetryReasons.push('halting-threshold');
  }
  if (Math.abs(baseline.freeFlowSpeedMps - intervention.freeFlowSpeedMps) >= 1e-6) {
    asymmetryReasons.push('free-flow');
  }
  if (baseline.totalSteps !== intervention.totalSteps) asymmetryReasons.push('steps');

  return {
    smsDeltaPct: pct(baseline.spaceMeanSpeedKmh, intervention.spaceMeanSpeedKmh),
    haltedDeltaPct: pct(baseline.haltedSharePct, intervention.haltedSharePct),
    delayDeltaPct: pct(baseline.meanDelaySec, intervention.meanDelaySec),
    p50SpeedDeltaPct: pct(baseline.p50SpeedKmh, intervention.p50SpeedKmh),
    p90SpeedDeltaPct: pct(baseline.p90SpeedKmh, intervention.p90SpeedKmh),
    btiDeltaPct: pct(baseline.bufferTimeIndex, intervention.bufferTimeIndex),
    exposureSymmetric: asymmetryReasons.length === 0,
    asymmetryReasons,
  };
}
