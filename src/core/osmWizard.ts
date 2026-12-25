import { SumoVizBundle } from './types';

export interface OsmBbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export type DemandPreset = 'light' | 'medium' | 'heavy';
export type WizardVehicleClass = 'car' | 'bus' | 'truck' | 'bike' | 'pedestrian' | 'rail';

export interface OsmWizardRecipe {
  schemaVersion: 1;
  name: string;
  bbox: OsmBbox;
  durationSec: number;
  stepLengthSec: number;
  demand: DemandPreset;
  vehicles: WizardVehicleClass[];
  abCompare: boolean;
  seed: number;
}

export interface CityPreset {
  id: string;
  label: string;
  lon: number;
  lat: number;
  zoom: number;
  defaultSizeM: number;
}

export const CITY_PRESETS: readonly CityPreset[] = [
  { id: 'zurich', label: 'Zurich, Switzerland (HB / Bahnhofstrasse)', lon: 8.54, lat: 47.3758, zoom: 16.0, defaultSizeM: 750 },
  { id: 'nyc', label: 'Midtown NYC (6th Ave & 42nd St)', lon: -73.9833, lat: 40.7548, zoom: 16.0, defaultSizeM: 650 },
  { id: 'tlv', label: 'Tel Aviv (Azrieli / Ayalon)', lon: 34.7918, lat: 32.0744, zoom: 15.8, defaultSizeM: 750 },
  { id: 'bcn', label: 'Barcelona (Eixample Grid)', lon: 2.1686, lat: 41.3917, zoom: 15.9, defaultSizeM: 700 },
  { id: 'ber', label: 'Berlin (Mitte / Friedrichstr.)', lon: 13.3888, lat: 52.52, zoom: 15.9, defaultSizeM: 700 },
  { id: 'tyo', label: 'Tokyo (Shibuya Crossing)', lon: 139.7016, lat: 35.6595, zoom: 16.1, defaultSizeM: 600 },
] as const;

const WGS84_A = 6378137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const VALID_DEMANDS: ReadonlySet<DemandPreset> = new Set(['light', 'medium', 'heavy']);
const VALID_VEHICLES: ReadonlySet<WizardVehicleClass> = new Set(['car', 'bus', 'truck', 'bike', 'pedestrian', 'rail']);

function wgs84Radii(latDeg: number): [number, number] {
  const sinLat = Math.sin(latDeg * DEG_TO_RAD);
  const w = 1 - WGS84_E2 * sinLat * sinLat;
  const sqrtW = Math.sqrt(w);
  const rn = WGS84_A / sqrtW;
  const rm = (WGS84_A * (1 - WGS84_E2)) / (w * sqrtW);
  return [rm, rn];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function computeBboxAroundCenter(
  lon: number,
  lat: number,
  halfWidthMeters: number,
  halfHeightMeters: number = halfWidthMeters
): OsmBbox {
  const safeLon = Number.isFinite(lon) ? clamp(lon, -179.99, 179.99) : 0;
  const safeLat = Number.isFinite(lat) ? clamp(lat, -84.9, 84.9) : 0;
  const hw = Math.max(50, Math.min(5000, Number.isFinite(halfWidthMeters) ? halfWidthMeters : 325));
  const hh = Math.max(50, Math.min(5000, Number.isFinite(halfHeightMeters) ? halfHeightMeters : hw));

  const [rm, rn] = wgs84Radii(safeLat);
  const cosLat = Math.max(1e-6, Math.cos(safeLat * DEG_TO_RAD));
  const dLon = (hw / (rn * cosLat)) * RAD_TO_DEG;
  const dLat = (hh / rm) * RAD_TO_DEG;

  return {
    west: clamp(safeLon - dLon, -180, 180),
    south: clamp(safeLat - dLat, -85, 85),
    east: clamp(safeLon + dLon, -180, 180),
    north: clamp(safeLat + dLat, -85, 85),
  };
}

export function computeBboxAreaKm2(bbox: OsmBbox): number {
  const midLat = (bbox.south + bbox.north) * 0.5;
  const [rm, rn] = wgs84Radii(midLat);
  const cosLat = Math.max(1e-6, Math.cos(midLat * DEG_TO_RAD));
  const wM = Math.max(0, bbox.east - bbox.west) * DEG_TO_RAD * rn * cosLat;
  const hM = Math.max(0, bbox.north - bbox.south) * DEG_TO_RAD * rm;
  return (wM * hM) / 1_000_000;
}

export function formatBboxParam(bbox: OsmBbox): string {
  return `${bbox.west.toFixed(5)},${bbox.south.toFixed(5)},${bbox.east.toFixed(5)},${bbox.north.toFixed(5)}`;
}

/**
 * Strips all shell metacharacters so copyable CLI/Colab commands are injection-safe.
 */
export function sanitizeScenarioSlug(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'osm-scenario';
}

function sanitizeDisplayName(name: string): string {
  return name.replace(/[^a-zA-Z0-9 ._\-()]/g, '').trim().slice(0, 64) || 'OSM Scenario';
}

function normalizeVehicles(list: readonly string[]): WizardVehicleClass[] {
  const out: WizardVehicleClass[] = [];
  for (const item of list) {
    if (VALID_VEHICLES.has(item as WizardVehicleClass) && !out.includes(item as WizardVehicleClass)) {
      out.push(item as WizardVehicleClass);
    }
  }
  return out.length > 0 ? out : ['car'];
}

export function buildWizardCliCommand(recipe: OsmWizardRecipe): string {
  const bboxStr = formatBboxParam(recipe.bbox);
  const demand: DemandPreset = VALID_DEMANDS.has(recipe.demand) ? recipe.demand : 'medium';
  const vehicles = normalizeVehicles(recipe.vehicles);
  const dur = Math.max(30, Math.min(7200, Math.round(Number.isFinite(recipe.durationSec) ? recipe.durationSec : 180)));
  const step = Math.max(0.1, Math.min(2.0, Number.isFinite(recipe.stepLengthSec) ? recipe.stepLengthSec : 0.5));
  const seed = Math.max(0, Math.round(Number.isFinite(recipe.seed) ? recipe.seed : 42));
  const slug = sanitizeScenarioSlug(recipe.name);
  const safeName = sanitizeDisplayName(recipe.name);

  const parts = [
    'python3 tools/sumo_osm_wizard.py',
    `--bbox=${bboxStr}`,
    `--vehicles ${vehicles.join(',')}`,
    `--demand ${demand}`,
    `--end ${dur}`,
    `--step-length ${step}`,
    `--seed ${seed}`,
    `--name "${safeName}"`,
    ...(recipe.abCompare ? ['--ab-compare'] : []),
    '--gzip',
    `-o ${slug}.sumoviz`,
  ];
  return parts.join(' ');
}

export function buildColabSnippet(recipe: OsmWizardRecipe): string {
  return `!${buildWizardCliCommand(recipe)}`;
}

export function serializeWizardRecipe(recipe: OsmWizardRecipe): string {
  const clean: OsmWizardRecipe = {
    schemaVersion: 1,
    name: sanitizeDisplayName(recipe.name),
    bbox: {
      west: Number(recipe.bbox.west.toFixed(6)),
      south: Number(recipe.bbox.south.toFixed(6)),
      east: Number(recipe.bbox.east.toFixed(6)),
      north: Number(recipe.bbox.north.toFixed(6)),
    },
    durationSec: Math.max(30, Math.min(7200, Math.round(Number.isFinite(recipe.durationSec) ? recipe.durationSec : 180))),
    stepLengthSec: Math.max(0.1, Math.min(2.0, Number.isFinite(recipe.stepLengthSec) ? recipe.stepLengthSec : 0.5)),
    demand: VALID_DEMANDS.has(recipe.demand) ? recipe.demand : 'medium',
    vehicles: normalizeVehicles(recipe.vehicles),
    abCompare: Boolean(recipe.abCompare),
    seed: Math.max(0, Math.round(Number.isFinite(recipe.seed) ? recipe.seed : 42)),
  };
  return JSON.stringify(clean, null, 2);
}

export function parseWizardRecipe(jsonText: string): OsmWizardRecipe {
  const parsed = JSON.parse(jsonText) as Partial<OsmWizardRecipe>;
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1 || !parsed.bbox || typeof parsed.bbox !== 'object') {
    throw new Error('Invalid .sumolens.json recipe (expected schemaVersion: 1 and bbox).');
  }
  const { west, south, east, north } = parsed.bbox;
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    !(west >= -180 && west < east && east <= 180 && south >= -85 && south < north && north <= 85)
  ) {
    throw new Error('Recipe bbox coordinates are invalid or out of bounds.');
  }
  const demand: DemandPreset =
    parsed.demand && VALID_DEMANDS.has(parsed.demand) ? parsed.demand : 'medium';
  return {
    schemaVersion: 1,
    name: sanitizeDisplayName(typeof parsed.name === 'string' ? parsed.name : 'OSM Scenario'),
    bbox: { west, south, east, north },
    durationSec:
      typeof parsed.durationSec === 'number' && Number.isFinite(parsed.durationSec)
        ? Math.max(30, Math.min(7200, Math.round(parsed.durationSec)))
        : 180,
    stepLengthSec:
      typeof parsed.stepLengthSec === 'number' && Number.isFinite(parsed.stepLengthSec)
        ? Math.max(0.1, Math.min(2.0, parsed.stepLengthSec))
        : 0.5,
    demand,
    vehicles: Array.isArray(parsed.vehicles) ? normalizeVehicles(parsed.vehicles) : ['car'],
    abCompare: parsed.abCompare === true || parsed.abCompare === undefined,
    seed: typeof parsed.seed === 'number' && Number.isFinite(parsed.seed) ? Math.max(0, Math.round(parsed.seed)) : 42,
  };
}

const BASELINE_HINT_RE = /\b(baseline|base|static|fixed)\b/i;
const INTERVENTION_HINT_RE = /\b(intervention|actuated|priority|optimized|tsp|after)\b/i;

/**
 * Pairs 1 or 2 decoded .sumoviz bundles into a Baseline / Intervention ScenarioPair.
 */
export function pairSumoVizBundles(bundles: SumoVizBundle[]): {
  baseline: SumoVizBundle;
  intervention?: SumoVizBundle;
} {
  if (bundles.length === 0) {
    throw new Error('Cannot pair zero .sumoviz bundles.');
  }
  if (bundles.length === 1) {
    return { baseline: bundles[0] };
  }

  const [a, b] = bundles;
  const labelA = `${a.manifest.scenarioTag ?? ''} ${a.manifest.name ?? ''}`;
  const labelB = `${b.manifest.scenarioTag ?? ''} ${b.manifest.name ?? ''}`;

  const aLooksIntv = INTERVENTION_HINT_RE.test(labelA) && !BASELINE_HINT_RE.test(labelA);
  const bLooksBase = BASELINE_HINT_RE.test(labelB) && !INTERVENTION_HINT_RE.test(labelB);

  if (aLooksIntv || bLooksBase) {
    return { baseline: b, intervention: a };
  }
  return { baseline: a, intervention: b };
}
