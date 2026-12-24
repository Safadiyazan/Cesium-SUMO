import { describe, expect, it } from 'vitest';
import { getDemoPair, resolveDemoParam } from '../src/core/demos';
import { interpolateAtTime, lerpHeadingDeg } from '../src/core/interpolator';
import { computeKpis, computeScenarioDelta } from '../src/core/kpis';
import { encodeHeadingU16, encodeSpeedU16 } from '../src/core/sumoviz';
import { SumoVizBundle } from '../src/core/types';

describe('Heading interpolation, teleport suppression, KPIs & demo allowlist', () => {
  it('interpolates headings along shortest angular arc across 0/360 boundary', () => {
    expect(lerpHeadingDeg(359, 1, 0.5)).toBeCloseTo(0, 5);
    expect(lerpHeadingDeg(1, 359, 0.5)).toBeCloseTo(0, 5);
    expect(lerpHeadingDeg(350, 10, 0.5)).toBeCloseTo(0, 5);
    expect(lerpHeadingDeg(90, 270, 0)).toBeCloseTo(90, 5);
    expect(lerpHeadingDeg(90, 180, 0.5)).toBeCloseTo(135, 5);
  });

  it('suppresses interpolation across teleport jumps', () => {
    const bundle: SumoVizBundle = {
      manifest: {
        schemaVersion: 1,
        name: 'Teleport Test',
        coordMode: 'local_xy',
        originLon: 0,
        originLat: 0,
        dt: 1,
        duration: 1,
        warmupSec: 0,
        seedCount: 1,
        freeFlowSpeedMps: 15,
        haltingThresholdMps: 0.1,
        vTypes: ['car'],
      },
      frameCount: 2,
      frameTimes: Float32Array.from([0, 1]),
      frameOffsets: Uint32Array.from([0, 1, 2]),
      vehId: Uint32Array.from([1, 1]),
      dxMeters: Float32Array.from([0, 500]), // impossible 500 m/s jump!
      dyMeters: Float32Array.from([0, 0]),
      headingU16: Uint16Array.from([encodeHeadingU16(90), encodeHeadingU16(90)]),
      speedU16: Uint16Array.from([encodeSpeedU16(10), encodeSpeedU16(10)]),
      vType: Uint8Array.from([0, 0]),
      kpis: {
        spaceMeanSpeedMps: 0, spaceMeanSpeedKmh: 0, p50SpeedKmh: 0, p90SpeedKmh: 0,
        meanDelaySec: 0, bufferTimeIndex: 0, haltedCountAvg: 0, haltedSharePct: 0,
        peakActiveVehicles: 0, uniqueVehicles: 0, totalSteps: 0, warmupSec: 0,
        seedCount: 1, teleportJumps: 0, freeFlowSpeedMps: 15, haltingThresholdMps: 0.1,
      },
    };

    const mid = interpolateAtTime(bundle, 0.5);
    expect(mid.length).toBe(1);
    expect(mid[0].dx).toBe(0); // snapped to frame 0 instead of streaking to x=250

    const kpis = computeKpis(bundle);
    expect(kpis.teleportJumps).toBe(1);
  });

  it('computes exact Space-Mean Speed (VKT/VHT) and respects warmup & halting threshold', () => {
    const bundle: SumoVizBundle = {
      manifest: {
        schemaVersion: 1,
        name: 'SMS Test',
        coordMode: 'local_xy',
        originLon: 0,
        originLat: 0,
        dt: 1,
        duration: 3,
        warmupSec: 1,
        seedCount: 1,
        freeFlowSpeedMps: 10,
        haltingThresholdMps: 0.1,
        vTypes: ['car'],
      },
      frameCount: 3,
      // Frame 0 (t=0, excluded by warmupSec=1) has speed 100 m/s
      // Frame 1 (t=1, dt=1): veh1 at 10 m/s, veh2 at 0.5 m/s
      // Frame 2 (t=2, dt=1): veh1 at 10 m/s, veh2 at 0.5 m/s
      frameTimes: Float32Array.from([0, 1, 2]),
      frameOffsets: Uint32Array.from([0, 1, 3, 5]),
      vehId: Uint32Array.from([1, 1, 2, 1, 2]),
      dxMeters: Float32Array.from([0, 0, 0, 10, 0.5]),
      dyMeters: Float32Array.from([0, 0, 0, 0, 0]),
      headingU16: Uint16Array.from([0, 0, 0, 0, 0]),
      speedU16: Uint16Array.from([
        encodeSpeedU16(100),
        encodeSpeedU16(10),
        encodeSpeedU16(0.5),
        encodeSpeedU16(10),
        encodeSpeedU16(0.5),
      ]),
      vType: Uint8Array.from([0, 0, 0, 0, 0]),
      kpis: {
        spaceMeanSpeedMps: 0, spaceMeanSpeedKmh: 0, p50SpeedKmh: 0, p90SpeedKmh: 0,
        meanDelaySec: 0, bufferTimeIndex: 0, haltedCountAvg: 0, haltedSharePct: 0,
        peakActiveVehicles: 0, uniqueVehicles: 0, totalSteps: 0, warmupSec: 1,
        seedCount: 1, teleportJumps: 0, freeFlowSpeedMps: 10, haltingThresholdMps: 0.1,
      },
    };

    const sumoKpis = computeKpis(bundle, { warmupSec: 1, haltingThresholdMps: 0.1 });
    expect(sumoKpis.spaceMeanSpeedMps).toBeCloseTo(5.25, 2);
    expect(sumoKpis.haltedSharePct).toBe(0); // 0.5 m/s is moving under SUMO 0.1 m/s

    const hcmKpis = computeKpis(bundle, { warmupSec: 1, haltingThresholdMps: 1.4 });
    expect(hcmKpis.haltedSharePct).toBeCloseTo(50, 1); // 0.5 m/s is halted under HCM 1.4 m/s
  });

  it('produces meaningful positive speed improvement in built-in NYC corridor demo', () => {
    const pair = getDemoPair('nyc-corridor');
    expect(pair.intervention).toBeDefined();
    const delta = computeScenarioDelta(pair.baseline.kpis, pair.intervention!.kpis);
    expect(delta.smsDeltaPct).toBeGreaterThan(15);
    expect(delta.haltedDeltaPct).toBeLessThan(-10);
    expect(pair.baseline.kpis.teleportJumps).toBe(0);
    expect(pair.intervention!.kpis.teleportJumps).toBe(0);
  });

  it('strictly allowlists ?demo= query parameters', () => {
    expect(resolveDemoParam('nyc-corridor')).toBe('nyc-corridor');
    expect(resolveDemoParam('BLUEPRINT-GRID')).toBe('blueprint-grid');
    expect(resolveDemoParam('https://evil.example/payload.sumoviz')).toBeNull();
    expect(resolveDemoParam('../etc/passwd')).toBeNull();
    expect(resolveDemoParam('')).toBeNull();
  });
});
