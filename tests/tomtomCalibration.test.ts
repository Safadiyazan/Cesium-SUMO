import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeCalibrationSummary,
  computeDemandFactorFromSpeed,
  matchTomTomProbesToLanes,
  matchTomTomProbesToLanesDetailed,
  selectStratifiedLaneProbes,
  type TomTomProbeSegment,
} from '../src/core/trafficTheory';
import { decodeSumoViz, metersToLonLat } from '../src/core/sumoviz';
import {
  getClosureRoadRgba,
  getNoDataRoadRgba,
  sampleCalibrationErrorRgb,
  sampleRoadSpeedColorRgb,
} from '../src/render/palettes';
import { sanitizeErrorMessage } from '../src/render/basemapAdapter';
import { fetchTomTomCorridorProbes } from '../src/render/tomtomAdapter';
import type { NetworkLane } from '../src/core/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function buildRawSumoVizBuffer(manifestObj: Record<string, unknown>): Buffer {
  const mBytes = Buffer.from(JSON.stringify(manifestObj), 'utf-8');
  const pad = (4 - (mBytes.length % 4)) % 4;
  const header = Buffer.alloc(16);
  header.write('SVIZ', 0, 'ascii');
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt32LE(mBytes.length, 8);
  header.writeUInt32LE(0, 12);
  return Buffer.concat([header, mBytes, Buffer.alloc(pad), Buffer.alloc(4)]);
}

describe('trafficTheory & TomTom calibration pipeline', () => {
  const originLon = 8.54;
  const originLat = 47.375;

  it('keeps Newell-Daganzo FD continuous and monotonically non-increasing across sr=0.90 and sr=0.82 boundaries (TS & Python parity)', () => {
    const speeds = [57.5, 50, 45.05, 45.0, 44.95, 41.05, 41.0, 40.95, 30, 15, 5, 2.5];
    let prevDensity = -Infinity;
    let prevDemand = -Infinity;
    for (const v of speeds) {
      const r = computeDemandFactorFromSpeed(v, 50);
      expect(r.densityRatio).toBeGreaterThanOrEqual(prevDensity - 1e-4);
      expect(r.demandFactor).toBeGreaterThanOrEqual(prevDemand - 1e-4);
      expect(r.demandFactorRange.p10).toBeLessThanOrEqual(r.demandFactorRange.p50);
      expect(r.demandFactorRange.p50).toBeLessThanOrEqual(r.demandFactorRange.p90);
      prevDensity = r.densityRatio;
      prevDemand = r.demandFactor;
    }

    // Specific continuity check around sr = 0.90 (45 km/h) and sr = 0.82 (41 km/h)
    const d90 = computeDemandFactorFromSpeed(45.0, 50);
    const d899 = computeDemandFactorFromSpeed(44.95, 50);
    expect(Math.abs(d90.densityRatio - d899.densityRatio)).toBeLessThan(0.01);
    expect(Math.abs(d90.demandFactor - d899.demandFactor)).toBeLessThan(0.01);

    const d82 = computeDemandFactorFromSpeed(41.0, 50);
    const d819 = computeDemandFactorFromSpeed(40.95, 50);
    expect(Math.abs(d82.densityRatio - d819.densityRatio)).toBeLessThan(0.01);
    expect(Math.abs(d82.demandFactor - d819.demandFactor)).toBeLessThan(0.01);

    // Verify Python parity at boundaries + hostile inputs
    const pyOut = execFileSync('python3', [
      '-c',
      `import json, sys; sys.path.insert(0,'tools'); import tomtom_calibrator as tc; print(json.dumps([tc.speed_ratio_to_demand(v, 50) for v in [45.0, 44.95, 41.0, 40.95, float('nan'), -5.0]]))`,
    ]).toString('utf-8');
    const pyRows = JSON.parse(pyOut) as { demandFactor: number; densityRatio: number }[];
    expect(pyRows[0].demandFactor).toBeCloseTo(d90.demandFactor, 3);
    expect(pyRows[1].demandFactor).toBeCloseTo(d899.demandFactor, 3);
    expect(pyRows[2].demandFactor).toBeCloseTo(d82.demandFactor, 3);
    expect(pyRows[3].demandFactor).toBeCloseTo(d819.demandFactor, 3);
    expect(pyRows[4].demandFactor).toBe(1.0);
    expect(pyRows[5].demandFactor).toBe(1.0);
  });

  it('matches polyline probes with 50m spatial grid, abstains on low/missing/ambiguous confidence, skips non-motorized lanes, and blocks heading-less point fallback by default', () => {
    const [lonW, latW] = metersToLonLat(0, 0, originLon, originLat);
    const [lonE, latE] = metersToLonLat(100, 0, originLon, originLat);

    const lanes: NetworkLane[] = [
      { id: 'eb_0', pts: [0, 0, 100, 0], width: 3.2, speedLimit: 13.89, simSpeedMps: 10 },
      { id: 'wb_0', pts: [100, 0, 0, 0], width: 3.2, speedLimit: 13.89, simSpeedMps: 9 },
      { id: 'bike_0', pts: [0, 2, 100, 2], width: 1.5, motorized: false },
      { id: 'far_0', pts: [0, 80, 100, 80], width: 3.2, speedLimit: 13.89, simSpeedMps: 11 },
    ];

    // Confidence < 0.50 abstains
    const lowConf: TomTomProbeSegment = {
      lat: latW,
      lon: lonW,
      currentSpeedKmh: 15,
      freeFlowSpeedKmh: 50,
      confidence: 0.49,
      roadClosure: false,
      coordinates: [{ latitude: latW, longitude: lonW }, { latitude: latE, longitude: lonE }],
    };
    const lowRes = matchTomTomProbesToLanesDetailed(lanes, [lowConf], originLon, originLat);
    expect(lowRes.observations.size).toBe(0);
    expect(lowRes.rejectionCounts.lowConfidence).toBe(1);

    // Ambiguous 1.01 scale rejected as invalidProbe
    const ambigConf: TomTomProbeSegment = { ...lowConf, confidence: 1.01 };
    expect(matchTomTomProbesToLanesDetailed(lanes, [ambigConf], originLon, originLat).rejectionCounts.invalidProbe).toBe(1);

    // Heading-less point-only probe rejected by default
    const pointOnly: TomTomProbeSegment = { ...lowConf, confidence: 0.9, coordinates: [] };
    expect(matchTomTomProbesToLanesDetailed(lanes, [pointOnly], originLon, originLat).rejectionCounts.noGeometry).toBe(1);

    // Valid polyline matches eb_0 only, skipping wb_0 (heading), bike_0 (non-motorized), far_0 (distance)
    const good: TomTomProbeSegment = {
      lat: latW,
      lon: lonW,
      currentSpeedKmh: 28.8,
      freeFlowSpeedKmh: 50,
      confidence: 0.92,
      roadClosure: false,
      coordinates: [{ latitude: latW, longitude: lonW }, { latitude: latE, longitude: lonE }],
    };
    const det = matchTomTomProbesToLanesDetailed(lanes, [good], originLon, originLat);
    expect(det.observations.has('eb_0')).toBe(true);
    expect(det.observations.has('wb_0')).toBe(false);
    expect(det.observations.has('bike_0')).toBe(false);
    expect(det.observations.has('far_0')).toBe(false);
    expect(det.rejectionCounts.nonMotorizedLane).toBe(1);
    expect(det.rejectionCounts.headingMismatch).toBe(1);
    expect(det.rejectionCounts.outOfRangeDist).toBe(1);

    // Integer 0..100 scale accepted
    const obsPct = matchTomTomProbesToLanes(lanes, [{ ...good, confidence: 88 }], originLon, originLat);
    expect(obsPct.get('eb_0')?.obsConfidence).toBeCloseTo(0.88, 2);
  });

  it('computes symmetric scorecard with mapeLanes, wapePct, bias quantiles, SE/CI, byRegime, and abstains on missing confidence', () => {
    const lanes: NetworkLane[] = [
      { id: 'l1', pts: [0, 0, 50, 0], simSpeedMps: 10 }, // 36 vs 26 (+10)
      { id: 'l2', pts: [0, 5, 50, 5], simSpeedMps: 5 }, // 18 vs 38 (-20)
      { id: 'l3', pts: [0, 10, 50, 10], simSpeedMps: 1, obsSpeedMps: 1 / 3.6, obsConfidence: 0.9 }, // obs < 2 km/h -> excluded from MAPE only
      { id: 'l4', pts: [0, 15, 50, 15], simSpeedMps: 10, obsSpeedMps: 10 }, // missing obsConfidence -> ABSTAIN!
      { id: 'l5', pts: [0, 20, 50, 20], motorized: false, simSpeedMps: 3, obsSpeedMps: 10, obsConfidence: 0.9 }, // non-motorized -> excluded
    ];
    const obs = new Map([
      ['l1', { obsSpeedMps: 26 / 3.6, obsFreeFlowMps: 50 / 3.6, obsConfidence: 0.9, obsClosure: false, demandFactor: 1.2, regime: 'congested' as const, matchDistM: 1 }],
      ['l2', { obsSpeedMps: 38 / 3.6, obsFreeFlowMps: 50 / 3.6, obsConfidence: 0.8, obsClosure: false, demandFactor: 1.0, regime: 'congested' as const, matchDistM: 2 }],
    ]);

    const s = computeCalibrationSummary(lanes, obs, {
      source: 'tomtom-live',
      capturedAt: '2026-12-26T12:00:00Z',
      split: 'spatial_holdout',
      probesRequested: 4,
      probesMatched: 3,
    });
    expect(s.matchedLanes).toBe(3); // l1, l2, l3 only
    expect(s.motorizedLanes).toBe(4); // l1, l2, l3, l4 (excludes bike l5)
    expect(s.coveragePct).toBeCloseTo(75.0, 1); // 3/4 motorized lanes
    expect(s.mapeLanes).toBe(2); // l3 excluded from MAPE denominator explicitly
    expect(s.wapePct).toBeGreaterThan(0);
    expect(s.split).toBe('spatial_holdout');
    expect(typeof s.biasP50Kmh).toBe('number');
    expect(s.maeSeKmh).toBeGreaterThan(0);
    expect(s.rmseCi95HighKmh).toBeGreaterThanOrEqual(s.rmseCi95LowKmh ?? 0);
    expect(s.byRegime?.congested.count).toBe(2);
    expect(s.byRegime?.unknown?.count).toBe(1); // l3 missing obsFreeFlowMps -> unknown, NOT free_flow
    expect(s.byRegime?.free_flow.count).toBe(0);
  });

  it('keeps 0 km/h midpoint clearly distinct from No-data gray and road closure color across Paper and Slate', () => {
    const rgbDist = (a: readonly number[], b: readonly number[]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    for (const theme of ['paper', 'slate'] as const) {
      const mid = sampleCalibrationErrorRgb(0, theme);
      const nd = getNoDataRoadRgba(theme);
      const cl = getClosureRoadRgba(theme);
      const congested = sampleRoadSpeedColorRgb(0, theme);
      const freeFlow = sampleRoadSpeedColorRgb(1, theme);
      expect(rgbDist(mid, nd)).toBeGreaterThan(100);
      expect(rgbDist(cl, congested)).toBeGreaterThan(80);
      expect(rgbDist(cl, freeFlow)).toBeGreaterThan(80);
    }

    expect(selectStratifiedLaneProbes([
      { id: 'b', pts: [0, 0, 200, 0], motorized: false },
      { id: 'a', pts: [0, 5, 200, 5], speedLimit: 14 },
      { id: 'c', pts: [400, 0, 600, 0], speedLimit: 14 },
    ], originLon, originLat, 4, 150).length).toBe(2);
    expect(sanitizeErrorMessage('{"key": "MY_SECRET_123"}')).not.toContain('MY_SECRET_123');
  });

  it('handles tomtomAdapter concurrency, 401/429 short-circuit, pre-abort, malformed JSON, and dedup', async () => {
    const probes = Array.from({ length: 6 }, (_, i) => ({ lat: 47.37 + i * 0.002, lon: 8.54 }));

    // 1. Pre-aborted signal throws before hitting fetch
    const preAbort = new AbortController();
    preAbort.abort();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(fetchTomTomCorridorProbes(probes, 'test_key_12345', { signal: preAbort.signal })).rejects.toThrow(/Abort/i);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. HTTP 429 short-circuits remaining probes across workers
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      return new Response('rate limited', { status: 429 });
    }));
    await expect(fetchTomTomCorridorProbes(probes, 'test_key_12345', { concurrency: 2 })).rejects.toThrow(/429/);
    expect(calls).toBeLessThan(probes.length);

    // 3. Deduplicates identical polylines and skips malformed JSON entries cleanly
    let idx = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      idx++;
      if (idx === 1) return new Response('not json', { status: 200 });
      return new Response(
        JSON.stringify({
          flowSegmentData: {
            currentSpeed: 30,
            freeFlowSpeed: 50,
            confidence: 0.85,
            roadClosure: false,
            coordinates: { coordinate: [{ latitude: 47.375, longitude: 8.54 }, { latitude: 47.3755, longitude: 8.541 }, { latitude: 47.376, longitude: 8.542 }] },
          },
        }),
        { status: 200 }
      );
    }));
    const res = await fetchTomTomCorridorProbes(probes.slice(0, 3), 'test_key_12345', { concurrency: 1 });
    expect(res.segments.length).toBe(1);
    expect(res.failedCount).toBe(1);
  });

  it('enforces streaming byte cap, sessionStorage cache validation, terminal HTTP 401 priority, and secret redaction', async () => {
    const probes = [
      { lat: 47.391, lon: 8.551 },
      { lat: 47.392, lon: 8.552 },
    ];

    // 1. Streaming chunked body > 512 KiB cancels reader and fails cleanly
    let canceled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent < 4) {
              sent++;
              controller.enqueue(new Uint8Array(200 * 1024));
            } else {
              controller.close();
            }
          },
          cancel() {
            canceled = true;
          },
        });
        return new Response(stream, { status: 200 });
      })
    );
    await expect(fetchTomTomCorridorProbes(probes.slice(0, 1), 'test_key_12345', { concurrency: 1 })).rejects.toThrow(/size cap/i);
    expect(canceled).toBe(true);

    // 2. Terminal HTTP 401 overwrites earlier transient HTTP 500
    let attempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        attempt++;
        return new Response(attempt === 1 ? 'err' : 'unauth', { status: attempt === 1 ? 500 : 401 });
      })
    );
    await expect(fetchTomTomCorridorProbes(probes, 'test_key_12345', { concurrency: 1 })).rejects.toThrow(/401/);

    // 3. Thrown fetch error containing key=... is redacted
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Network failure fetching https://api.tomtom.com?key=LEAK_ME_999');
      })
    );
    await expect(fetchTomTomCorridorProbes(probes.slice(0, 1), 'LEAK_ME_999')).rejects.toThrow(/\[REDACTED\]/);

    // 4. Corrupt / invalid confidence=1.01 sessionStorage cache is evicted and refetched
    const store = new Map<string, string>();
    const mockStorage = {
      get length() { return store.size; },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    vi.stubGlobal('sessionStorage', mockStorage);
    // Compute key via first valid write, then poison cached confidence to 1.01
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            flowSegmentData: {
              currentSpeed: 30,
              freeFlowSpeed: 50,
              confidence: 0.9,
              roadClosure: 'false', // string must NOT become true
              coordinates: { coordinate: [] },
            },
          }),
          { status: 200 }
        )
      )
    );
    const first = await fetchTomTomCorridorProbes([{ lat: 47.399, lon: 8.559 }], 'test_key_12345');
    expect(first.segments[0]?.roadClosure).toBe(false);
    expect(store.size).toBe(1);
    const cacheKey = Array.from(store.keys())[0];
    const entry = JSON.parse(store.get(cacheKey)!);
    entry.segments[0].confidence = 1.01;
    store.set(cacheKey, JSON.stringify(entry));
    let refetchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        refetchCalls++;
        return new Response(
          JSON.stringify({
            flowSegmentData: { currentSpeed: 40, freeFlowSpeed: 50, confidence: 0.8, roadClosure: false },
          }),
          { status: 200 }
        );
      })
    );
    const refetched = await fetchTomTomCorridorProbes([{ lat: 47.399, lon: 8.559 }], 'test_key_12345');
    expect(refetchCalls).toBe(1);
    expect(refetched.segments[0]?.currentSpeedKmh).toBe(40);
  });

  it('rejects string roadClosure, giant polylines, and excludes obsClosure from calibration summary in TS', () => {
    const [lonW, latW] = metersToLonLat(0, 0, originLon, originLat);
    const [lonE, latE] = metersToLonLat(100, 0, originLon, originLat);
    const lanes: NetworkLane[] = [
      { id: 'l1', pts: [0, 0, 100, 0], width: 3.2, simSpeedMps: 10 },
      { id: 'l2', pts: [0, 80, 100, 80], width: 3.2, simSpeedMps: 0, obsSpeedMps: 0, obsFreeFlowMps: 13.89, obsConfidence: 0.95, obsClosure: true },
    ];
    // String "false" passed via untyped cast must not set obsClosure = true
    const strClosureProbe = {
      lat: latW,
      lon: lonW,
      currentSpeedKmh: 36,
      freeFlowSpeedKmh: 50,
      confidence: 0.9,
      roadClosure: 'false' as unknown as boolean,
      coordinates: [{ latitude: latW, longitude: lonW }, { latitude: latE, longitude: lonE }],
    };
    const m = matchTomTomProbesToLanes(lanes, [strClosureProbe], originLon, originLat);
    expect(m.get('l1')?.obsClosure).toBe(false);

    // Closed lane l2 must be excluded from active speed calibration summary
    const summary = computeCalibrationSummary(lanes, m, {
      source: 'test',
      capturedAt: 't',
      probesRequested: 1,
      probesMatched: 1,
    });
    expect(summary.matchedLanes).toBe(1);

    // Giant 1-degree polyline segment rejected cleanly by MAX_SEG_CELLS without hanging
    const giant = {
      lat: latW,
      lon: lonW,
      currentSpeedKmh: 30,
      freeFlowSpeedKmh: 50,
      confidence: 0.9,
      roadClosure: false,
      coordinates: [
        { latitude: latW, longitude: lonW },
        { latitude: latW + 1.0, longitude: lonW + 1.0 },
      ],
    };
    const detGiant = matchTomTomProbesToLanesDetailed(lanes, [giant], originLon, originLat);
    expect(detGiant.observations.size).toBe(0);
    expect(detGiant.rejectionCounts.invalidProbe).toBe(1);
  });

  it('round-trips Python calibrator (.net.xml.gz, sidewalk exclusion, XXE/GZ, spatial buffer split, closure weight=0 & rerouter, VSS clamp, invalid-conf parity, key redaction)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sumo_lens_tt_'));
    try {
      const [lonE, latN] = metersToLonLat(120, 20, originLon, originLat);
      const netXml = `<?xml version="1.0" encoding="UTF-8"?>
<net version="1.16">
  <location netOffset="-465273.71,-5246940.44" convBoundary="0.00,0.00,120.00,20.00" origBoundary="${originLon},${originLat},${lonE.toFixed(6)},${latN.toFixed(6)}" projParameter="+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs"/>
  <edge id="e1" from="n1" to="n2">
    <lane id="e1_ped" index="0" speed="1.39" length="120.00" allow="pedestrian" shape="0.00,-3.00 120.00,-3.00"/>
    <lane id="e1_0" index="1" speed="13.89" length="120.00" shape="0.00,0.00 120.00,0.00"/>
  </edge>
  <edge id="e2" from="n3" to="n4">
    <lane id="e2_0" index="0" speed="10.00" length="120.00" shape="0.00,15.00 120.00,15.00"/>
  </edge>
</net>`;
      const fcdXml = `<?xml version="1.0" encoding="UTF-8"?>
<fcd-export>
  <timestep time="0.0"><vehicle id="v1" x="10.0" y="0.0" angle="90.0" type="car" speed="8.0" lane="e1_0"/><vehicle id="b1" x="20.0" y="0.0" angle="90.0" type="bicycle" speed="2.0" lane="e1_0"/></timestep>
  <timestep time="1.0"><vehicle id="v1" x="18.0" y="0.0" angle="90.0" type="car" speed="8.0" lane="e1_0"/></timestep>
  <timestep time="2.0"><vehicle id="v1" x="26.0" y="0.0" angle="90.0" type="car" speed="8.0" lane="e1_0"/></timestep>
  <timestep time="3.0"><vehicle id="v1" x="34.0" y="0.0" angle="90.0" type="car" speed="8.0" lane="e1_0"/></timestep>
</fcd-export>`;
      const [, latE2] = metersToLonLat(0, 15, originLon, originLat);
      const snap = {
        schemaVersion: 1,
        source: 'tomtom-flow',
        capturedAt: '2026-12-26T12:00:00Z',
        probesRequested: 2,
        probesMatched: 2,
        segments: [
          {
            lat: originLat,
            lon: originLon,
            currentSpeedKmh: 21.6,
            freeFlowSpeedKmh: 90.0, // > 1.35 * 13.89 -> clamped!
            confidence: 0.9,
            roadClosure: false,
            coordinates: [{ latitude: originLat, longitude: originLon }, { latitude: originLat, longitude: lonE }],
          },
          {
            lat: latE2,
            lon: originLon,
            currentSpeedKmh: 0.0,
            freeFlowSpeedKmh: 36.0,
            confidence: 0.95,
            roadClosure: true,
            coordinates: [{ latitude: latE2, longitude: originLon }, { latitude: latE2, longitude: lonE }],
          },
        ],
      };

      const netGzPath = join(dir, 'test.net.xml.gz');
      const netUpperGzPath = join(dir, 'UPPER.NET.XML.GZ');
      const xxePath = join(dir, 'xxe.net.xml');
      const badSnapPath = join(dir, 'bad_snap.json');
      const emptySnapPath = join(dir, 'empty_snap.json');
      const fcdPath = join(dir, 'test.fcd.xml');
      const snapPath = join(dir, 'snap.json');
      const outPath = join(dir, 'out.sumoviz');
      const weightsPrefix = join(dir, 'w');
      const addPath = join(dir, 'ov.add.xml');

      writeFileSync(netGzPath, gzipSync(Buffer.from(netXml, 'utf-8')));
      writeFileSync(netUpperGzPath, gzipSync(Buffer.from(netXml, 'utf-8')));
      writeFileSync(xxePath, '<?xml version="1.0"?><! DOCTYPE foo [<!ENTITY xxe "bad">]><net/>', 'utf-8');
      writeFileSync(badSnapPath, JSON.stringify({ segments: [{ roadClosure: 'false' }] }), 'utf-8');
      writeFileSync(emptySnapPath, JSON.stringify({ schemaVersion: 1, segments: [] }), 'utf-8');
      writeFileSync(fcdPath, fcdXml, 'utf-8');
      writeFileSync(snapPath, JSON.stringify(snap), 'utf-8');

      execFileSync('python3', [
        'tools/sumo_to_sumoviz.py',
        '--net', netGzPath,
        '--fcd', fcdPath,
        '--warmup', '0',
        '--tomtom-snapshot', snapPath,
        '-o', outPath,
      ]);

      execFileSync('python3', [
        '-c',
        `import sys, urllib.error, json, io
sys.path.insert(0,'tools')
from pathlib import Path
from unittest import mock
import tomtom_calibrator as tc, sumo_to_sumoviz as s2, sumo_osm_wizard as wiz
assert not tc._is_finite_num(True)
assert not tc._is_finite_num(10**400)
assert 'SUPER_SECRET' not in tc._redact_secret('https://api.tomtom.com?key=SUPER_SECRET&x=1')
assert 'JSON_SECRET' not in tc._redact_secret('{"key": "JSON_SECRET"}')
# Uppercase .GZ works, XXE with whitespace is rejected, non-bool roadClosure snapshot rejected
edges_upper = tc.extract_net_edges(Path(${JSON.stringify(netUpperGzPath)}))
assert edges_upper['e1'].lane_count == 1 and edges_upper['e1'].lane_ids == ['e1_0']
assert abs(edges_upper['e1'].osm_speed_mps - 13.89) < 0.01  # sidewalk 1.39 m/s excluded!
try:
    tc.extract_net_edges(Path(${JSON.stringify(xxePath)}))
    raise AssertionError('Expected XXE rejection')
except ValueError:
    pass
try:
    tc.load_tomtom_snapshot(Path(${JSON.stringify(badSnapPath)}))
    raise AssertionError('Expected bad roadClosure rejection')
except ValueError:
    pass
# Spatial block + buffer holdout keeps overlapping corridors out of eval
segs4 = [{'lat':47.37,'lon':8.54+i*0.01,'currentSpeedKmh':30,'freeFlowSpeedKmh':50,'confidence':0.9,'roadClosure':False} for i in range(4)]
tr, ev, lbl = tc.split_tomtom_segments(segs4, 0.25)
assert lbl == 'spatial_holdout' and len(tr) == 3 and len(ev) == 1
nd = s2.parse_net_xml(Path(${JSON.stringify(netGzPath)}))
snap = tc.load_tomtom_snapshot(Path(${JSON.stringify(snapPath)}))
m, rej = tc.match_tomtom_to_lanes_detailed(nd.lanes, snap['segments'], nd.origin_lon, nd.origin_lat)
assert len(m) == 2
edges = tc.extract_net_edges(Path(${JSON.stringify(netGzPath)}))
tc.write_sumo_edge_weights(Path(${JSON.stringify(netGzPath)}), m, Path(${JSON.stringify(weightsPrefix)}), edges=edges)
tc.write_tomtom_additional(Path(${JSON.stringify(netGzPath)}), m, Path(${JSON.stringify(addPath)}), 120, edges=edges)
# Mock 401 short-circuit + invalid confidence (1.01) skipped with failedCount incremented
with mock.patch('urllib.request.urlopen', side_effect=urllib.error.HTTPError('https://x?key=SECRET123', 401, 'Unauth', {}, io.BytesIO(b''))):
    fr = tc.fetch_tomtom_corridor_flow([{'lat':47.37,'lon':8.54},{'lat':47.38,'lon':8.54}], 'SECRET123')
    assert fr['abortedReason'] == 'HTTP 401' and fr['failedCount'] == 1
class _FakeResp:
    status = 200
    def __enter__(self): return self
    def __exit__(self, *a): pass
    def read(self, n): return b'{"flowSegmentData":{"currentSpeed":30,"freeFlowSpeed":50,"confidence":1.01}}'
with mock.patch('urllib.request.urlopen', return_value=_FakeResp()):
    fr2 = tc.fetch_tomtom_corridor_flow([{'lat':47.37,'lon':8.54}], 'SECRET123')
    assert fr2['probesMatched'] == 0 and fr2['failedCount'] == 1
# Verify wizard --require-tomtom exits 2 cleanly even when sumo is mocked (CI runners lack sumo)
with mock.patch('shutil.which', return_value='/usr/bin/true'), mock.patch.object(
    sys, 'argv', ['sumo_osm_wizard.py', '--net', ${JSON.stringify(netGzPath)}, '--end', '30', '--require-tomtom', '--tomtom-snapshot', ${JSON.stringify(emptySnapPath)}, '-o', ${JSON.stringify(join(dir, 'wiz.sumoviz'))}]
):
    assert wiz.main() == 2
# Verify _write_sumocfg preserves tomtom_overrides.add.xml
cfg_path = wiz._write_sumocfg(Path(${JSON.stringify(dir)}), 'osm_baseline.net.xml', ['routes_car.rou.xml'], 60, 1.0, additional_names=['vtypes.add.xml', 'tomtom_overrides.add.xml'])
assert 'tomtom_overrides.add.xml' in cfg_path.read_text(encoding='utf-8')
`,
      ]);

      const srcWeights = readFileSync(`${weightsPrefix}.src.xml`, 'utf-8');
      expect(srcWeights).toContain('<edge id="e2" value="0.000"/>');
      const addXml = readFileSync(addPath, 'utf-8');
      expect(addXml).toContain('<closingReroute id="e2"/>');
      expect(addXml).toContain('lanes="e1_0"'); // sidewalk e1_ped NOT targeted by VSS!
      expect(addXml).toContain('speed="18.75"'); // 1.35 * 13.89 rounded

      const bundle = await decodeSumoViz(readFileSync(outPath));
      const lane = bundle.manifest.network?.lanes.find((l) => l.id === 'e1_0');
      expect(lane?.simSpeedMps).toBeCloseTo(8.0, 2); // bicycle speed=2.0 excluded!
      expect(lane?.simSampleCount).toBe(4);
      expect(lane?.obsSpeedMps).toBeCloseTo(6.0, 2);
      expect(bundle.manifest.calibration?.matchedLanes).toBe(1);
      expect(bundle.manifest.calibration?.rmseKmh).toBeCloseTo((8.0 - 6.0) * 3.6, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects corrupt lane speedLimit/calibration, split enum, byRegime, rejectionCounts, and singleSeedWarning in decodeSumoViz', async () => {
    const baseManifest = {
      schemaVersion: 1,
      name: 'ValTest',
      coordMode: 'wgs84',
      originLon: 8.54,
      originLat: 47.375,
      dt: 1,
      duration: 1,
      warmupSec: 0,
      seedCount: 1,
      freeFlowSpeedMps: 13.89,
      haltingThresholdMps: 0.1,
      vTypes: ['car'],
    };
    const validCal = {
      source: 'x',
      capturedAt: 't',
      split: 'spatial_holdout',
      matchedLanes: 1,
      totalLanes: 1,
      coveragePct: 100,
      probesRequested: 1,
      probesMatched: 1,
      rmseKmh: 0,
      maeKmh: 0,
      p50ErrKmh: 0,
      p90ErrKmh: 0,
      mapePct: 0,
      meanObsKmh: 30,
      meanSimKmh: 30,
      meanConfidence: 0.9,
    };

    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, network: { lanes: [{ id: 'x', pts: [0, 0, 10, 0], obsConfidence: 1.5 }] } }))
    ).rejects.toThrow(/calibration/i);
    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, network: { lanes: [{ id: 'x', pts: [0, 0, 10, 0], speedLimit: -5 }] } }))
    ).rejects.toThrow(/calibration/i);
    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, calibration: { ...validCal, split: 'bogus' } }))
    ).rejects.toThrow(/calibration/i);
    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, calibration: { ...validCal, byRegime: { bad_key: { count: 1, maeKmh: 0, rmseKmh: 0, meanBiasKmh: 0 } } } }))
    ).rejects.toThrow(/calibration/i);
    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, calibration: { ...validCal, rejectionCounts: { invalidProbe: -1 } } }))
    ).rejects.toThrow(/calibration/i);
    await expect(
      decodeSumoViz(buildRawSumoVizBuffer({ ...baseManifest, calibration: { ...validCal, singleSeedWarning: 'yes' } }))
    ).rejects.toThrow(/calibration/i);
  });
});
