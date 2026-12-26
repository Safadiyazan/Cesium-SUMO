import { normalizeConfidence, type TomTomProbeSegment } from '../core/trafficTheory';
import { sanitizeErrorMessage } from './basemapAdapter';

export interface CorridorFetchOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  concurrency?: number;
  timeoutMs?: number;
  deadlineMs?: number;
}

export interface CorridorFetchResult {
  segments: TomTomProbeSegment[];
  failedCount: number;
  abortedReason?: string;
}

const MAX_CACHED_CORRIDORS = 8;
const MAX_PROBES = 24;
const MAX_RESPONSE_BYTES = 512 * 1024;
const DEFAULT_DEADLINE_MS = 25_000;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_PREFIX = 'sumo-lens:tt-corridor:';

/**
 * Returns the optional build-time TomTom key (`VITE_TOMTOM_API_FREE`).
 * SECURITY NOTE: Any `VITE_*` value is embedded in public static JS bundles.
 * Restrict this key in the TomTom developer portal by HTTP referrer and daily free-tier quota.
 */
export function getEmbeddedTomTomKey(): string | undefined {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TOMTOM_API_FREE;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 8 ? trimmed : undefined;
}

function isValidProbeSegment(seg: unknown): seg is TomTomProbeSegment {
  if (!seg || typeof seg !== 'object') return false;
  const s = seg as Record<string, unknown>;
  if (
    typeof s.lat !== 'number' ||
    !Number.isFinite(s.lat) ||
    Math.abs(s.lat) > 90 ||
    typeof s.lon !== 'number' ||
    !Number.isFinite(s.lon) ||
    Math.abs(s.lon) > 180 ||
    typeof s.currentSpeedKmh !== 'number' ||
    !Number.isFinite(s.currentSpeedKmh) ||
    s.currentSpeedKmh < 0 ||
    typeof s.freeFlowSpeedKmh !== 'number' ||
    !Number.isFinite(s.freeFlowSpeedKmh) ||
    s.freeFlowSpeedKmh <= 0 ||
    typeof s.confidence !== 'number' ||
    !Number.isFinite(s.confidence) ||
    s.confidence < 0 ||
    s.confidence > 1 ||
    typeof s.roadClosure !== 'boolean'
  ) {
    return false;
  }
  if (s.coordinates !== undefined) {
    if (!Array.isArray(s.coordinates)) return false;
    for (const item of s.coordinates) {
      if (!item || typeof item !== 'object') return false;
      const c = item as Record<string, unknown>;
      if (
        typeof c.latitude !== 'number' ||
        typeof c.longitude !== 'number' ||
        !Number.isFinite(c.latitude) ||
        !Number.isFinite(c.longitude) ||
        Math.abs(c.latitude) > 90 ||
        Math.abs(c.longitude) > 180
      ) {
        return false;
      }
    }
  }
  return true;
}

function polylineFingerprint(coords: readonly { latitude: number; longitude: number }[]): string {
  const first = coords[0];
  const mid = coords[Math.floor(coords.length / 2)];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first.latitude.toFixed(5)},${first.longitude.toFixed(5)}:${mid.latitude.toFixed(5)},${mid.longitude.toFixed(5)}:${last.latitude.toFixed(5)},${last.longitude.toFixed(5)}`;
}

function buildCacheKey(probes: readonly { lat: number; lon: number }[]): string {
  const rounded = probes.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join('|');
  let h = 2166136261;
  for (let i = 0; i < rounded.length; i++) {
    h ^= rounded.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${CACHE_PREFIX}${(h >>> 0).toString(16)}_${probes.length}`;
}

function readCachedProbes(key: string): TomTomProbeSegment[] | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; segments?: unknown };
    if (
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      Date.now() - parsed.savedAt > CACHE_TTL_MS ||
      !Array.isArray(parsed.segments)
    ) {
      sessionStorage.removeItem(key);
      return null;
    }
    const clean = parsed.segments.filter(isValidProbeSegment);
    if (clean.length !== parsed.segments.length) {
      sessionStorage.removeItem(key);
      return null;
    }
    return clean;
  } catch {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
    return null;
  }
}

function writeCachedProbes(key: string, segments: TomTomProbeSegment[]): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const existingKeys: { key: string; savedAt: number }[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) {
        try {
          const obj = JSON.parse(sessionStorage.getItem(k) || '{}') as { savedAt?: number };
          existingKeys.push({ key: k, savedAt: typeof obj.savedAt === 'number' ? obj.savedAt : 0 });
        } catch {
          existingKeys.push({ key: k, savedAt: 0 });
        }
      }
    }
    if (existingKeys.length >= MAX_CACHED_CORRIDORS) {
      existingKeys.sort((a, b) => a.savedAt - b.savedAt);
      for (let i = 0; i <= existingKeys.length - MAX_CACHED_CORRIDORS; i++) {
        sessionStorage.removeItem(existingKeys[i].key);
      }
    }
    sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), segments }));
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}

async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const clHeader = res.headers?.get?.('content-length');
  if (clHeader && Number(clHeader) > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error('TomTom response exceeded size cap.');
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('TomTom response exceeded size cap.');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  const text = await res.text();
  if (text.length > maxBytes) {
    throw new Error('TomTom response exceeded size cap.');
  }
  return text;
}

function combineSignals(
  timeoutMs: number,
  external?: AbortSignal,
  shared?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
  const onExt = () => controller.abort(external?.reason);
  const onShared = () => controller.abort(shared?.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener('abort', onExt, { once: true });
  }
  if (shared) {
    if (shared.aborted) controller.abort(shared.reason);
    else shared.addEventListener('abort', onShared, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExt);
      shared?.removeEventListener('abort', onShared);
    },
  };
}

/**
 * Fetches TomTom Flow Segment Data vector polylines across stratified corridor probes.
 * Enforces probe cap (24), streaming byte cap (512 KB), bounded concurrency (default 4),
 * per-request timeout (8s), shared corridor deadline (25s), HTTP 401/403/429 short-circuit,
 * abort safety, key redaction, and a validated 5-minute sessionStorage cache (max 8 corridors).
 */
export async function fetchTomTomCorridorProbes(
  probes: readonly { lat: number; lon: number }[],
  apiKey: string,
  opts: CorridorFetchOptions = {}
): Promise<CorridorFetchResult> {
  if (opts.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const key = apiKey.trim();
  if (!key || probes.length === 0) {
    return { segments: [], failedCount: 0 };
  }

  const capped = probes.slice(0, MAX_PROBES);
  const cacheKey = buildCacheKey(capped);
  const cached = readCachedProbes(cacheKey);
  if (cached) {
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    opts.onProgress?.(capped.length, capped.length);
    return { segments: cached, failedCount: 0 };
  }

  const concurrency = Math.max(1, Math.min(6, opts.concurrency ?? 4));
  const timeoutMs = Math.max(1000, Math.min(15_000, opts.timeoutMs ?? 8_000));
  const deadlineMs = Math.max(2_000, Math.min(45_000, opts.deadlineMs ?? DEFAULT_DEADLINE_MS));
  const deadlineAt = Date.now() + deadlineMs;
  const sharedAbort = new AbortController();
  const results: TomTomProbeSegment[] = [];
  const seenPolylines = new Set<string>();

  let nextIdx = 0;
  let doneCount = 0;
  let failedCount = 0;
  let abortedReason: string | undefined;
  let firstError: Error | null = null;

  const runWorker = async () => {
    while (nextIdx < capped.length) {
      if (opts.signal?.aborted || sharedAbort.signal.aborted) return;
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        const dErr = new Error('Corridor timeout');
        abortedReason = 'Corridor timeout';
        firstError = firstError ?? dErr;
        sharedAbort.abort(dErr);
        return;
      }

      const idx = nextIdx++;
      const probe = capped[idx];
      if (
        !Number.isFinite(probe.lat) ||
        !Number.isFinite(probe.lon) ||
        Math.abs(probe.lat) > 90 ||
        Math.abs(probe.lon) > 180
      ) {
        failedCount++;
        doneCount++;
        if (!opts.signal?.aborted && !sharedAbort.signal.aborted) {
          opts.onProgress?.(doneCount, capped.length);
        }
        continue;
      }

      const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json?point=${probe.lat.toFixed(5)},${probe.lon.toFixed(5)}&unit=KMPH&key=${encodeURIComponent(key)}`;
      const { signal, cleanup } = combineSignals(Math.min(timeoutMs, remainingMs), opts.signal, sharedAbort.signal);
      try {
        const res = await fetch(url, { signal });
        if (!res.ok) {
          failedCount++;
          await res.body?.cancel?.().catch(() => {});
          const err = new Error(`TomTom Flow API failed (HTTP ${res.status})`);
          if (res.status === 401 || res.status === 403 || res.status === 429) {
            firstError = err;
            abortedReason = `HTTP ${res.status}`;
            sharedAbort.abort(err);
          } else {
            firstError = firstError ?? err;
          }
          continue;
        }
        const text = await readResponseTextBounded(res, MAX_RESPONSE_BYTES);
        const payload = JSON.parse(text) as {
          flowSegmentData?: {
            currentSpeed?: unknown;
            freeFlowSpeed?: unknown;
            confidence?: unknown;
            roadClosure?: unknown;
            coordinates?: { coordinate?: unknown };
          };
        };
        const seg = payload?.flowSegmentData;
        if (!seg || typeof seg !== 'object') {
          failedCount++;
          continue;
        }
        const cur = seg.currentSpeed;
        const ff = seg.freeFlowSpeed;
        if (
          typeof cur !== 'number' ||
          !Number.isFinite(cur) ||
          cur < 0 ||
          typeof ff !== 'number' ||
          !Number.isFinite(ff) ||
          ff <= 0
        ) {
          failedCount++;
          continue;
        }
        const conf = normalizeConfidence(seg.confidence);
        if (conf === null) {
          failedCount++;
          continue;
        }
        const rawCoords = seg.coordinates && Array.isArray(seg.coordinates.coordinate) ? seg.coordinates.coordinate : [];
        const coords: { latitude: number; longitude: number }[] = [];
        for (const item of rawCoords) {
          const c = item as { latitude?: unknown; longitude?: unknown };
          if (
            typeof c?.latitude === 'number' &&
            typeof c?.longitude === 'number' &&
            Number.isFinite(c.latitude) &&
            Number.isFinite(c.longitude) &&
            Math.abs(c.latitude) <= 90 &&
            Math.abs(c.longitude) <= 180
          ) {
            coords.push({ latitude: c.latitude, longitude: c.longitude });
          }
        }
        if (coords.length >= 2) {
          const fp = polylineFingerprint(coords);
          if (seenPolylines.has(fp)) continue;
          seenPolylines.add(fp);
        }
        results.push({
          lat: probe.lat,
          lon: probe.lon,
          currentSpeedKmh: cur,
          freeFlowSpeedKmh: ff,
          confidence: conf,
          roadClosure: seg.roadClosure === true,
          coordinates: coords,
        });
      } catch (err) {
        if (opts.signal?.aborted || sharedAbort.signal.aborted) return;
        failedCount++;
        const safeMsg = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
        firstError = firstError ?? new Error(safeMsg);
      } finally {
        cleanup();
        doneCount++;
        if (!opts.signal?.aborted && !sharedAbort.signal.aborted) {
          opts.onProgress?.(doneCount, capped.length);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, capped.length) }, () => runWorker()));

  if (opts.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const fatalErr = firstError as Error | null;
  if (results.length === 0 && fatalErr) {
    throw new Error(sanitizeErrorMessage(fatalErr.message));
  }
  if (results.length > 0 && !abortedReason) {
    writeCachedProbes(cacheKey, results);
  }
  return {
    segments: results,
    failedCount,
    ...(abortedReason ? { abortedReason } : {}),
  };
}
