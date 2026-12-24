import type { LightSpecification, StyleSpecification } from 'maplibre-gl';
import type { BasemapProvider, ThemeId } from '../core/types';

export interface BasemapConfig {
  provider: BasemapProvider;
  apiKey?: string;
  customStyleUrl?: string;
  rememberOnDevice?: boolean;
  googleSessionToken?: string;
}

const STORAGE_KEY = 'sumo-lens.basemap-config.v1';
const OPENFREEMAP_TILES = 'https://tiles.openfreemap.org/planet';
const OPENFREEMAP_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const VALID_PROVIDERS: ReadonlySet<BasemapProvider> = new Set([
  'osm-free',
  'google-byo',
  'mapbox-byo',
  'custom-byo',
]);

/** Optional referrer-restricted Demo Key injected at build time via GitHub Actions Secret. */
export function getEmbeddedGoogleDemoKey(): string | undefined {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const val = env?.VITE_GOOGLE_MAPS_DEMO_KEY?.trim();
  return val && val.length > 0 ? val : undefined;
}

function canPersistToLocalStorage(): boolean {
  if (typeof window === 'undefined' || typeof location === 'undefined') return false;
  return (
    location.protocol === 'https:' ||
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1'
  );
}

function parseStoredConfig(raw: string | null): BasemapConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BasemapConfig>;
    if (!parsed || !parsed.provider || !VALID_PROVIDERS.has(parsed.provider)) {
      return null;
    }
    return {
      provider: parsed.provider,
      ...(typeof parsed.apiKey === 'string' && parsed.apiKey.length > 0
        ? { apiKey: parsed.apiKey }
        : {}),
      ...(typeof parsed.customStyleUrl === 'string' && parsed.customStyleUrl.length > 0
        ? { customStyleUrl: parsed.customStyleUrl }
        : {}),
      rememberOnDevice: parsed.rememberOnDevice === true,
    };
  } catch {
    return null;
  }
}

export function loadBasemapConfig(): BasemapConfig {
  if (typeof window === 'undefined') return { provider: 'osm-free' };
  try {
    const fromSession = parseStoredConfig(window.sessionStorage.getItem(STORAGE_KEY));
    if (fromSession) return fromSession;
  } catch {
    // Ignore storage access errors (private mode / sandboxes)
  }
  if (canPersistToLocalStorage()) {
    try {
      const fromLocal = parseStoredConfig(window.localStorage.getItem(STORAGE_KEY));
      if (fromLocal) return fromLocal;
    } catch {
      // Ignore storage access errors
    }
  }
  return getEmbeddedGoogleDemoKey() ? { provider: 'google-byo' } : { provider: 'osm-free' };
}

export function saveBasemapConfig(cfg: BasemapConfig): void {
  if (typeof window === 'undefined') return;
  const allowLocal = cfg.rememberOnDevice === true && canPersistToLocalStorage();
  const payload = JSON.stringify({
    provider: VALID_PROVIDERS.has(cfg.provider) ? cfg.provider : 'osm-free',
    ...(cfg.apiKey ? { apiKey: cfg.apiKey.trim() } : {}),
    ...(cfg.customStyleUrl ? { customStyleUrl: cfg.customStyleUrl.trim() } : {}),
    rememberOnDevice: allowLocal,
  });

  try {
    window.sessionStorage.setItem(STORAGE_KEY, payload);
  } catch {
    // Ignore storage access errors
  }

  try {
    if (allowLocal) {
      window.localStorage.setItem(STORAGE_KEY, payload);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function clearByoKey(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Redacts tokens, API keys, and Mapbox `pk.*` credentials before surfacing messages in UI/logs.
 */
export function sanitizeErrorMessage(msg: string): string {
  return msg
    .replace(/((?:access_token|token|key)(?:\s*[=:]\s*|%3D))[^&\s#"')]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .replace(/\bpk\.[A-Za-z0-9._-]+/g, '[REDACTED]')
    .replace(/\bsk\.[A-Za-z0-9._-]+/g, '[REDACTED]');
}

function validateHttpsStyleUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || !url.hostname) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** 100% zero-network local drafting style used for Blueprint mode and offline circuit-breaker fallback. */
export function createBlueprintStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'SUMO Lens Blueprint',
    sources: {},
    layers: [
      {
        id: 'blueprint-background',
        type: 'background',
        paint: {
          'background-color': '#EDF2F7',
        },
      },
    ],
  };
}

function buildMinimalArchitecturalStyle(theme: 'paper' | 'slate'): StyleSpecification {
  const isSlate = theme === 'slate';

  const colors = isSlate
    ? {
        bg: '#14181F',
        water: '#0F1A26',
        park: '#17221E',
        roadCasing: '#1A2029',
        road: '#232A36',
        roadMajor: '#2C3544',
        buildingLow: '#222B38',
        buildingHigh: '#2D3849',
        buildingOpacity: 0.9,
        label: '#8B95A5',
        labelHalo: '#14181F',
      }
    : {
        bg: '#F7F6F2',
        water: '#DCE7EE',
        park: '#E6ECE0',
        roadCasing: '#CFCBC0',
        road: '#E2DFD7',
        roadMajor: '#DAD5CA',
        buildingLow: '#EAE6DD',
        buildingHigh: '#E0DBD0',
        buildingOpacity: 0.88,
        label: '#5C646F',
        labelHalo: '#F7F6F2',
      };

  const light: LightSpecification = {
    anchor: 'viewport',
    position: [1.35, 210, 38],
    color: isSlate ? '#DCE7F5' : '#FFFBF2',
    intensity: isSlate ? 0.35 : 0.42,
  };

  return {
    version: 8,
    name: isSlate ? 'SUMO Lens Slate' : 'SUMO Lens Paper',
    glyphs: OPENFREEMAP_GLYPHS,
    light,
    sources: {
      openmaptiles: {
        type: 'vector',
        url: OPENFREEMAP_TILES,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': colors.bg },
      },
      {
        id: 'landcover-green',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['grass', 'wood', 'scrub', 'wetland']]],
        paint: { 'fill-color': colors.park, 'fill-opacity': isSlate ? 0.72 : 0.85 },
      },
      {
        id: 'park',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'park',
        paint: { 'fill-color': colors.park, 'fill-opacity': 0.9 },
      },
      {
        id: 'landuse-green',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landuse',
        filter: ['in', ['get', 'class'], ['literal', ['park', 'cemetery', 'pitch', 'grass']]],
        paint: { 'fill-color': colors.park, 'fill-opacity': 0.75 },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: { 'fill-color': colors.water },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'waterway',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colors.water,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 16, 4.5],
        },
      },
      {
        id: 'road-casing-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 12,
        filter: [
          'in',
          ['get', 'class'],
          ['literal', ['minor', 'service', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway']],
        ],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colors.roadCasing,
          'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 12, 1.5, 16, 9, 19, 24],
        },
      },
      {
        id: 'road-fill-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 11,
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colors.road,
          'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 11, 0.7, 16, 7.2, 19, 20],
        },
      },
      {
        id: 'road-fill-major',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 8,
        filter: ['in', ['get', 'class'], ['literal', ['secondary', 'primary', 'trunk', 'motorway']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colors.roadMajor,
          'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 8, 0.8, 12, 2.2, 16, 10.5, 19, 28],
        },
      },
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': [
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'render_height'], 14],
            0,
            colors.buildingLow,
            60,
            colors.buildingHigh,
          ],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 14],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': colors.buildingOpacity,
        },
      },
      {
        id: 'road-labels',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'transportation_name',
        minzoom: 14,
        layout: {
          'symbol-placement': 'line',
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 14, 9.5, 18, 11.5],
          'text-max-angle': 30,
        },
        paint: {
          'text-color': colors.label,
          'text-halo-color': colors.labelHalo,
          'text-halo-width': 1.2,
          'text-opacity': isSlate ? 0.68 : 0.62,
        },
      },
      {
        id: 'place-labels',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        minzoom: 10,
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'suburb', 'neighbourhood']]],
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 15, 13],
          'text-letter-spacing': 0.04,
        },
        paint: {
          'text-color': colors.label,
          'text-halo-color': colors.labelHalo,
          'text-halo-width': 1.4,
          'text-opacity': isSlate ? 0.65 : 0.58,
        },
      },
    ],
  };
}

export async function createGoogleTileSession(
  apiKey: string,
  mapType: 'roadmap' | 'satellite' = 'roadmap'
): Promise<string> {
  const res = await fetch(
    `https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey.trim())}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mapType,
        language: 'en-US',
        region: 'US',
      }),
      signal: AbortSignal.timeout(8_000),
    }
  );
  if (!res.ok) {
    throw new Error(`Google Map Tiles session failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { session?: string };
  if (!data.session) {
    throw new Error('Google Map Tiles response missing session token.');
  }
  return data.session;
}

export async function geocodePlaceWithGoogle(
  query: string,
  apiKey: string
): Promise<{ lon: number; lat: number; label: string } | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const res = await fetch(
    `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(trimmed)}&key=${encodeURIComponent(apiKey.trim())}`,
    { signal: AbortSignal.timeout(8_000) }
  );
  if (!res.ok) {
    throw new Error(`Google Geocoding failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    results?: Array<{ formatted_address?: string; geometry?: { location?: { lng: number; lat: number } } }>;
  };
  const first = data.results?.[0];
  const loc = first?.geometry?.location;
  if (!loc || !Number.isFinite(loc.lng) || !Number.isFinite(loc.lat)) return null;
  return {
    lon: loc.lng,
    lat: loc.lat,
    label: first?.formatted_address ?? trimmed,
  };
}

function buildGoogleRasterStyle(apiKey: string, session: string): StyleSpecification {
  return {
    version: 8,
    name: 'Google Maps Raster',
    sources: {
      'google-tiles': {
        type: 'raster',
        tiles: [
          `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(apiKey.trim())}`,
        ],
        tileSize: 256,
        attribution: '© Google Maps',
      },
    },
    layers: [
      {
        id: 'google-raster-layer',
        type: 'raster',
        source: 'google-tiles',
      },
    ],
  };
}

export function buildBasemapStyle(
  theme: ThemeId,
  config?: BasemapConfig
): StyleSpecification | string {
  if (theme === 'blueprint') {
    return createBlueprintStyle();
  }

  const provider = config?.provider ?? 'osm-free';
  if (provider === 'google-byo') {
    const key = config?.apiKey?.trim() || getEmbeddedGoogleDemoKey();
    const session = config?.googleSessionToken?.trim();
    if (!key || !session) {
      return buildMinimalArchitecturalStyle(theme);
    }
    return buildGoogleRasterStyle(key, session);
  }
  if (provider === 'mapbox-byo') {
    const key = config?.apiKey?.trim();
    if (!key) {
      return createBlueprintStyle();
    }
    const styleId = theme === 'slate' ? 'dark-v11' : 'light-v11';
    return `https://api.mapbox.com/styles/v1/mapbox/${styleId}?access_token=${encodeURIComponent(key)}`;
  }
  if (provider === 'custom-byo') {
    const safeUrl = validateHttpsStyleUrl(config?.customStyleUrl);
    if (!safeUrl) {
      return createBlueprintStyle();
    }
    return safeUrl;
  }

  return buildMinimalArchitecturalStyle(theme);
}
