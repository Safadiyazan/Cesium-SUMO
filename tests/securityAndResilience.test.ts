import { describe, expect, it } from 'vitest';
import { buildBasemapStyle, sanitizeErrorMessage } from '../src/render/basemapAdapter';
import { decodeSumoVizSync, encodeSumoViz } from '../src/core/sumoviz';
import { getDemoPair } from '../src/core/demos';
import { computeScenarioDelta } from '../src/core/kpis';
import { FcdStreamParser } from '../src/core/xmlStreamParser';
import { SumoLensError } from '../src/core/types';

describe('Security, resilience & boundary hardening', () => {
  it('redacts tokens, Bearer headers, AIza keys, pk.*, sk.*, and %3D-encoded credentials', () => {
    const raw =
      'Failed fetch https://example.com?access_token=secret123&key%3Dabc999 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9 pk.eyJtest123 sk.live999 AIzaSyDummyKeyValue1234567890';
    const clean = sanitizeErrorMessage(raw);
    expect(clean).not.toContain('secret123');
    expect(clean).not.toContain('abc999');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('pk.eyJtest123');
    expect(clean).not.toContain('sk.live999');
    expect(clean).not.toContain('AIzaSyDummyKeyValue1234567890');
    expect(clean).toContain('[REDACTED]');
  });

  it('fails closed to zero-network Blueprint style when BYO config is missing or non-HTTPS', () => {
    const noMapboxKey = buildBasemapStyle('paper', { provider: 'mapbox-byo', apiKey: '' });
    expect(typeof noMapboxKey).toBe('object');
    if (typeof noMapboxKey === 'object') {
      expect(Object.keys(noMapboxKey.sources)).toHaveLength(0);
    }

    const httpCustom = buildBasemapStyle('slate', {
      provider: 'custom-byo',
      customStyleUrl: 'http://insecure.example/style.json',
    });
    expect(typeof httpCustom).toBe('object');
    if (typeof httpCustom === 'object') {
      expect(Object.keys(httpCustom.sources)).toHaveLength(0);
    }

    const badUrl = buildBasemapStyle('paper', {
      provider: 'custom-byo',
      customStyleUrl: 'not-a-url',
    });
    expect(typeof badUrl).toBe('object');
    if (typeof badUrl === 'object') {
      expect(Object.keys(badUrl.sources)).toHaveLength(0);
    }
  });

  it('rejects out-of-bounds origin, invalid network.lanes, and non-monotonic frameTimes in .sumoviz', () => {
    const base = getDemoPair('blueprint-grid').baseline;

    // Out-of-bounds latitude
    const badLat = encodeSumoViz({
      ...base,
      manifest: { ...base.manifest, originLat: 95 },
    });
    expect(() => decodeSumoVizSync(badLat)).toThrowError(SumoLensError);

    // Invalid network lane geometry (odd pts array)
    const badLane = encodeSumoViz({
      ...base,
      manifest: {
        ...base.manifest,
        network: { lanes: [{ id: 'bad', pts: [0, 0, 10] }] },
      },
    });
    expect(() => decodeSumoVizSync(badLane)).toThrowError(SumoLensError);

    // Non-monotonic frameTimes
    const badTimes = Float32Array.from(base.frameTimes);
    badTimes[1] = 0;
    badTimes[2] = -1;
    const badFrameBuf = encodeSumoViz({
      ...base,
      frameTimes: badTimes,
    });
    expect(() => decodeSumoVizSync(badFrameBuf)).toThrowError(SumoLensError);
  });

  it('computes median dt across uneven FCD timesteps', () => {
    const xml = `<fcd-export>
      <timestep time="0"><vehicle id="a" x="0" y="0" speed="5"/></timestep>
      <timestep time="5"><vehicle id="a" x="25" y="0" speed="5"/></timestep>
      <timestep time="6"><vehicle id="a" x="30" y="0" speed="5"/></timestep>
      <timestep time="7"><vehicle id="a" x="35" y="0" speed="5"/></timestep>
    </fcd-export>`;
    const parser = new FcdStreamParser();
    parser.push(xml);
    const bundle = parser.finish();
    expect(bundle.manifest.dt).toBe(1);
  });

  it('reports exposureSymmetric accurately when comparing matched vs mismatched scenarios', () => {
    const pair = getDemoPair('nyc-corridor');
    const matched = computeScenarioDelta(pair.baseline.kpis, pair.intervention!.kpis);
    expect(matched.exposureSymmetric).toBe(true);

    const mismatched = computeScenarioDelta(pair.baseline.kpis, {
      ...pair.intervention!.kpis,
      warmupSec: pair.baseline.kpis.warmupSec + 15,
    });
    expect(mismatched.exposureSymmetric).toBe(false);
  });
});
