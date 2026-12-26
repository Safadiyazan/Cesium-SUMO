import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CITY_PRESETS,
  buildColabSnippet,
  buildWizardCliCommand,
  computeBboxAreaKm2,
  computeBboxAroundCenter,
  pairSumoVizBundles,
  parseWizardRecipe,
  sanitizeScenarioSlug,
  serializeWizardRecipe,
} from '../src/core/osmWizard';
import { computeScenarioDelta } from '../src/core/kpis';
import { decodeSumoViz } from '../src/core/sumoviz';

describe('osmWizard core module & real Midtown NYC OSM samples', () => {
  it('computes accurate bounding box and area around a WGS84 center', () => {
    const nyc = CITY_PRESETS[0];
    const bbox = computeBboxAroundCenter(nyc.lon, nyc.lat, 325, 265);
    expect(bbox.west).toBeLessThan(nyc.lon);
    expect(bbox.east).toBeGreaterThan(nyc.lon);
    expect(bbox.south).toBeLessThan(nyc.lat);
    expect(bbox.north).toBeGreaterThan(nyc.lat);
    const area = computeBboxAreaKm2(bbox);
    expect(area).toBeCloseTo((0.65 * 0.53), 2);
  });

  it('sanitizes scenario slugs and blocks shell injection in generated CLI/Colab commands', () => {
    expect(sanitizeScenarioSlug('My Area; rm -rf / && $(id)')).toBe('my-area-rm-rf-id');
    const cmd = buildWizardCliCommand({
      schemaVersion: 1,
      name: 'NYC $(whoami); rm -rf /',
      bbox: { west: -73.9872, south: 40.7524, east: -73.9794, north: 40.7572 },
      durationSec: 180,
      stepLengthSec: 0.5,
      demand: 'medium',
      vehicles: ['car', 'bus'],
      abCompare: true,
      seed: 42,
    });
    // Uses --bbox= so negative longitudes never confuse argparse
    expect(cmd).toContain('--bbox=-73.98720,40.75240,-73.97940,40.75720');
    expect(cmd).not.toContain('$(');
    expect(cmd).not.toContain(';');
    expect(cmd).not.toContain('&&');
    expect(buildColabSnippet({
      schemaVersion: 1,
      name: 'NYC',
      bbox: { west: -73.9872, south: 40.7524, east: -73.9794, north: 40.7572 },
      durationSec: 120,
      stepLengthSec: 0.5,
      demand: 'light',
      vehicles: ['car'],
      abCompare: false,
      seed: 7,
    }).startsWith('!python3 tools/sumo_osm_wizard.py ')).toBe(true);
  });

  it('round-trips .sumolens.json recipes cleanly', () => {
    const recipe = {
      schemaVersion: 1 as const,
      name: 'Tel Aviv Ayalon',
      bbox: { west: 34.788, south: 32.071, east: 34.796, north: 32.078 },
      durationSec: 300,
      stepLengthSec: 0.5,
      demand: 'heavy' as const,
      vehicles: ['car' as const, 'bus' as const],
      abCompare: true,
      seed: 99,
    };
    const parsed = parseWizardRecipe(serializeWizardRecipe(recipe));
    expect(parsed).toEqual(recipe);
  });

  it('decodes precalculated real Eclipse SUMO 1.18 Zurich A/B samples with WGS84 alignment', async () => {
    const baseRaw = readFileSync('public/samples/zurich-baseline.sumoviz');
    const intvRaw = readFileSync('public/samples/zurich-intervention.sumoviz');

    const base = await decodeSumoViz(baseRaw);
    const intv = await decodeSumoViz(intvRaw);

    expect(base.manifest.coordMode).toBe('wgs84');
    expect(intv.manifest.coordMode).toBe('wgs84');
    expect(base.manifest.originLon).toBeCloseTo(8.545, 2);
    expect(base.manifest.originLat).toBeCloseTo(47.388, 2);
    expect(base.manifest.network?.lanes.length).toBeGreaterThan(100);
    expect(base.manifest.network?.crosswalks?.length).toBeGreaterThan(0);
    expect(base.manifest.network?.signals?.length).toBeGreaterThan(0);
    expect(base.manifest.network?.stopLines?.length).toBeGreaterThan(0);
    expect(Object.keys(base.manifest.network?.tlLogics ?? {}).length).toBeGreaterThan(0);
    expect(base.manifest.network?.parks?.length).toBeGreaterThan(0);
    let hasPed = false;
    let hasRail = false;
    for (let i = 0; i < base.vType.length; i++) {
      if (base.vType[i] === 4) hasPed = true;
      else if (base.vType[i] === 5) hasRail = true;
      if (hasPed && hasRail) break;
    }
    expect(hasPed).toBe(true);
    expect(hasRail).toBe(true);
    expect(base.manifest.network?.lanes.some((l) => typeof l.simSpeedMps === 'number' && l.simSpeedMps >= 0 && (l.simSampleCount ?? 0) >= 3)).toBe(true);
    expect(intv.manifest.network?.lanes.some((l) => typeof l.simSpeedMps === 'number' && l.simSpeedMps >= 0 && (l.simSampleCount ?? 0) >= 3)).toBe(true);
    expect(base.frameCount).toBe(1800);
    expect(intv.frameCount).toBe(1800);

    // Smart pairing orders Baseline first even when dropped reversed
    const paired = pairSumoVizBundles([intv, base]);
    expect(paired.baseline.manifest.scenarioTag).toMatch(/baseline/i);
    expect(paired.intervention?.manifest.scenarioTag).toMatch(/intervention/i);

    const delta = computeScenarioDelta(paired.baseline.kpis, paired.intervention!.kpis);
    expect(paired.baseline.manifest.freeFlowSpeedMps).toBeCloseTo(13.89, 2);
    expect(paired.intervention!.manifest.freeFlowSpeedMps).toBeCloseTo(13.89, 2);
    expect(delta.exposureSymmetric).toBe(true);
    expect(delta.asymmetryReasons).toEqual([]);
    expect(Number.isFinite(delta.p50SpeedDeltaPct)).toBe(true);
    expect(Number.isFinite(delta.btiDeltaPct)).toBe(true);
    expect(Number.isFinite(delta.smsDeltaPct)).toBe(true);
  }, 20_000);

  it('rejects malformed or hostile recipe JSON and clamps extreme numeric fields', () => {
    expect(() => parseWizardRecipe('{not json')).toThrow();
    expect(() => parseWizardRecipe(JSON.stringify({ schemaVersion: 1, bbox: 'bad' }))).toThrow();
    expect(() =>
      parseWizardRecipe(
        JSON.stringify({
          schemaVersion: 1,
          bbox: { west: 10, south: 0, east: 5, north: 1 },
        })
      )
    ).toThrow();
    expect(() => pairSumoVizBundles([])).toThrow();

    const clamped = parseWizardRecipe(
      JSON.stringify({
        schemaVersion: 1,
        name: 'Stress',
        bbox: { west: -73.99, south: 40.75, east: -73.98, north: 40.76 },
        durationSec: -50,
        stepLengthSec: 99,
        vehicles: [],
        abCompare: 'false',
        seed: -7,
      })
    );
    expect(clamped.durationSec).toBe(30);
    expect(clamped.stepLengthSec).toBe(2.0);
    expect(clamped.vehicles).toEqual(['car']);
    expect(clamped.abCompare).toBe(false);
    expect(clamped.seed).toBe(0);

    const oneHour = parseWizardRecipe(
      JSON.stringify({
        schemaVersion: 1,
        name: 'One Hour Run',
        bbox: { west: -73.99, south: 40.75, east: -73.98, north: 40.76 },
        durationSec: 3600,
        stepLengthSec: 1.0,
        demand: 'medium',
        vehicles: ['car', 'bus'],
        abCompare: true,
        seed: 42,
      })
    );
    expect(oneHour.durationSec).toBe(3600);
    expect(buildWizardCliCommand(oneHour)).toContain('--end 3600');
    expect(buildWizardCliCommand(oneHour)).toContain('--step-length 1');

    const capped = parseWizardRecipe(
      JSON.stringify({
        schemaVersion: 1,
        name: 'Over Two Hours',
        bbox: { west: -73.99, south: 40.75, east: -73.98, north: 40.76 },
        durationSec: 99999,
      })
    );
    expect(capped.durationSec).toBe(7200);
  });
});
