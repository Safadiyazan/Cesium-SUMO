export interface TomTomLiveFlow {
  currentSpeedKmh: number;
  freeFlowSpeedKmh: number;
  confidence: number;
  roadClosure: boolean;
}

export function getEmbeddedTomTomKey(): string | undefined {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TOMTOM_API_FREE;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 8 ? trimmed : undefined;
}

export function buildTomTomFlowTileUrl(apiKey: string): string {
  return `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?tileSize=256&thickness=4&key=${encodeURIComponent(apiKey.trim())}`;
}

/**
 * Fetches real-world live traffic flow speed at the given WGS84 coordinate
 * for side-by-side calibration against SUMO simulation space-mean speed.
 */
export async function fetchTomTomLiveFlow(
  lat: number,
  lon: number,
  apiKey: string
): Promise<TomTomLiveFlow | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !apiKey.trim()) return null;
  const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json?point=${lat.toFixed(5)},${lon.toFixed(5)}&unit=KMPH&key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) {
    throw new Error(`TomTom Flow API failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    flowSegmentData?: {
      currentSpeed?: number;
      freeFlowSpeed?: number;
      confidence?: number;
      roadClosure?: boolean;
    };
  };
  const seg = data.flowSegmentData;
  if (!seg || typeof seg.currentSpeed !== 'number' || typeof seg.freeFlowSpeed !== 'number') {
    return null;
  }
  return {
    currentSpeedKmh: seg.currentSpeed,
    freeFlowSpeedKmh: seg.freeFlowSpeed,
    confidence: typeof seg.confidence === 'number' ? seg.confidence : 0,
    roadClosure: Boolean(seg.roadClosure),
  };
}
