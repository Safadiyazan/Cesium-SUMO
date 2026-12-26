import { computeKpis } from './kpis';
import {
  SumoLensError,
  SumoVizBundle,
  SumoVizManifest,
  VEHICLE_TYPE_NAMES,
} from './types';

export const SUMOVIZ_MAGIC = 'SVIZ';
export const SUMOVIZ_SCHEMA_VERSION = 1;
export const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_DECOMPRESSION_RATIO = 20;
export const MAX_RECORDS = 8_000_000;

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const HEADER_BYTES = 16;

function wgs84Radii(originLatDeg: number): [number, number] {
  const sinLat = Math.sin(originLatDeg * DEG_TO_RAD);
  const w = 1 - WGS84_E2 * sinLat * sinLat;
  const sqrtW = Math.sqrt(w);
  const rn = WGS84_A / sqrtW; // prime-vertical radius (E-W)
  const rm = (WGS84_A * (1 - WGS84_E2)) / (w * sqrtW); // meridional radius (N-S)
  return [rm, rn];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function align2(n: number): number {
  return (n + 1) & ~1;
}

export function encodeHeadingU16(deg: number): number {
  const norm = ((deg % 360) + 360) % 360;
  return Math.round((norm / 360) * 65535) & 0xffff;
}

export function decodeHeadingDeg(u16: number): number {
  return (u16 / 65535) * 360;
}

export function encodeSpeedU16(mps: number): number {
  const clamped = Math.max(0, Math.min(655.35, Number.isFinite(mps) ? mps : 0));
  return Math.round(clamped * 100) & 0xffff;
}

export function decodeSpeedMps(u16: number): number {
  return u16 / 100;
}

export function metersToLonLat(
  dx: number,
  dy: number,
  originLon: number,
  originLat: number
): [number, number] {
  const [rm, rn] = wgs84Radii(originLat);
  const cosLat = Math.max(1e-6, Math.cos(originLat * DEG_TO_RAD));
  const lon = originLon + (dx / (rn * cosLat)) * RAD_TO_DEG;
  const lat = originLat + (dy / rm) * RAD_TO_DEG;
  return [lon, lat];
}

export function lonLatToMeters(
  lon: number,
  lat: number,
  originLon: number,
  originLat: number
): [number, number] {
  const [rm, rn] = wgs84Radii(originLat);
  const cosLat = Math.max(1e-6, Math.cos(originLat * DEG_TO_RAD));
  const dx = (lon - originLon) * DEG_TO_RAD * rn * cosLat;
  const dy = (lat - originLat) * DEG_TO_RAD * rm;
  return [dx, dy];
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Bounded gzip decompression guarding against zip/gzip bombs.
 */
export async function gunzipBounded(
  compressed: Uint8Array,
  maxBytes: number = MAX_UNCOMPRESSED_BYTES,
  maxRatio: number = MAX_DECOMPRESSION_RATIO
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'This environment does not support DecompressionStream("gzip"). Load an uncompressed .sumoviz file.',
    });
  }

  const ratioLimit = Math.max(compressed.byteLength * maxRatio, 64 * 1024);
  const hardLimit = Math.min(maxBytes, ratioLimit);

  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const safeCopy = new Uint8Array(compressed.byteLength);
  safeCopy.set(compressed);
  const writePromise = writer.write(safeCopy).then(() => writer.close()).catch(() => {});

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > hardLimit) {
        await reader.cancel().catch(() => {});
        await writePromise;
        throw new SumoLensError({
          code: 'DECOMPRESSION_BOMB',
          message: `Compressed file exceeded safe expansion limit (${Math.round(hardLimit / (1024 * 1024))} MB / ${maxRatio}x ratio).`,
          bytes: total,
        });
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (err) {
    if (err instanceof SumoLensError) throw err;
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: `Failed to decompress gzip payload: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function encodeSumoViz(bundle: SumoVizBundle): ArrayBuffer {
  const frameCount = bundle.frameCount;
  const totalRecords = bundle.vehId.length;

  if (bundle.frameTimes.length !== frameCount) {
    throw new SumoLensError({ code: 'INVALID_DATA', message: 'frameTimes length does not match frameCount.' });
  }
  if (bundle.frameOffsets.length !== frameCount + 1) {
    throw new SumoLensError({ code: 'INVALID_DATA', message: 'frameOffsets length must equal frameCount + 1.' });
  }
  if (
    bundle.dxMeters.length !== totalRecords ||
    bundle.dyMeters.length !== totalRecords ||
    bundle.headingU16.length !== totalRecords ||
    bundle.speedU16.length !== totalRecords ||
    bundle.vType.length !== totalRecords
  ) {
    throw new SumoLensError({ code: 'INVALID_DATA', message: 'SoA column lengths must match.' });
  }

  const manifest: SumoVizManifest = {
    ...bundle.manifest,
    schemaVersion: SUMOVIZ_SCHEMA_VERSION,
  };
  const encoder = new TextEncoder();
  const manifestBytes = encoder.encode(JSON.stringify(manifest));
  const flags = manifest.network && manifest.network.lanes.length > 0 ? 1 : 0;

  let size = HEADER_BYTES;
  size = align4(size + manifestBytes.byteLength);
  const frameTimesOffset = size;
  size = align4(size + frameCount * 4);
  const frameOffsetsOffset = size;
  size = align4(size + (frameCount + 1) * 4);
  const vehIdOffset = size;
  size = align4(size + totalRecords * 4);
  const dxOffset = size;
  size = align4(size + totalRecords * 4);
  const dyOffset = size;
  size = align4(size + totalRecords * 4);
  const headingOffset = size;
  size = align2(size + totalRecords * 2);
  const speedOffset = size;
  size += totalRecords * 2;
  const vTypeOffset = size;
  size = align4(size + totalRecords);

  const buf = new ArrayBuffer(size);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  u8[0] = SUMOVIZ_MAGIC.charCodeAt(0);
  u8[1] = SUMOVIZ_MAGIC.charCodeAt(1);
  u8[2] = SUMOVIZ_MAGIC.charCodeAt(2);
  u8[3] = SUMOVIZ_MAGIC.charCodeAt(3);
  dv.setUint16(4, SUMOVIZ_SCHEMA_VERSION, true);
  dv.setUint16(6, flags, true);
  dv.setUint32(8, manifestBytes.byteLength, true);
  dv.setUint32(12, frameCount, true);

  u8.set(manifestBytes, HEADER_BYTES);
  new Uint8Array(buf, frameTimesOffset, frameCount * 4).set(
    new Uint8Array(bundle.frameTimes.buffer, bundle.frameTimes.byteOffset, frameCount * 4)
  );
  new Uint8Array(buf, frameOffsetsOffset, (frameCount + 1) * 4).set(
    new Uint8Array(bundle.frameOffsets.buffer, bundle.frameOffsets.byteOffset, (frameCount + 1) * 4)
  );
  new Uint8Array(buf, vehIdOffset, totalRecords * 4).set(
    new Uint8Array(bundle.vehId.buffer, bundle.vehId.byteOffset, totalRecords * 4)
  );
  new Uint8Array(buf, dxOffset, totalRecords * 4).set(
    new Uint8Array(bundle.dxMeters.buffer, bundle.dxMeters.byteOffset, totalRecords * 4)
  );
  new Uint8Array(buf, dyOffset, totalRecords * 4).set(
    new Uint8Array(bundle.dyMeters.buffer, bundle.dyMeters.byteOffset, totalRecords * 4)
  );
  new Uint8Array(buf, headingOffset, totalRecords * 2).set(
    new Uint8Array(bundle.headingU16.buffer, bundle.headingU16.byteOffset, totalRecords * 2)
  );
  new Uint8Array(buf, speedOffset, totalRecords * 2).set(
    new Uint8Array(bundle.speedU16.buffer, bundle.speedU16.byteOffset, totalRecords * 2)
  );
  u8.set(bundle.vType, vTypeOffset);

  return buf;
}

export function decodeSumoVizSync(raw: ArrayBuffer | Uint8Array): SumoVizBundle {
  const src = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (src.byteLength < HEADER_BYTES) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: `Truncated .sumoviz file (${src.byteLength} bytes < ${HEADER_BYTES}-byte header).`,
      bytes: src.byteLength,
    });
  }

  const magic = String.fromCharCode(src[0], src[1], src[2], src[3]);
  if (magic !== SUMOVIZ_MAGIC) {
    throw new SumoLensError({
      code: 'BAD_MAGIC',
      message: `Invalid .sumoviz magic header (expected "${SUMOVIZ_MAGIC}", got "${magic.replace(/[^\x20-\x7e]/g, '?')}").`,
    });
  }

  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const schemaVersion = dv.getUint16(4, true);
  if (schemaVersion !== SUMOVIZ_SCHEMA_VERSION) {
    throw new SumoLensError({
      code: 'UNSUPPORTED_SCHEMA',
      message: `Unsupported .sumoviz schema version ${schemaVersion}. Expected v${SUMOVIZ_SCHEMA_VERSION}.`,
    });
  }

  const manifestByteLen = dv.getUint32(8, true);
  const frameCount = dv.getUint32(12, true);

  if (manifestByteLen > 64 * 1024 * 1024 || HEADER_BYTES + manifestByteLen > src.byteLength) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'Manifest length exceeds file size or 64 MB safety cap.',
    });
  }

  let manifest: SumoVizManifest;
  try {
    const manifestText = new TextDecoder('utf-8', { fatal: true }).decode(
      src.subarray(HEADER_BYTES, HEADER_BYTES + manifestByteLen)
    );
    manifest = JSON.parse(manifestText) as SumoVizManifest;
  } catch (err) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: `Corrupt manifest.json inside .sumoviz: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  if (
    !manifest ||
    manifest.schemaVersion !== SUMOVIZ_SCHEMA_VERSION ||
    typeof manifest.name !== 'string' ||
    (manifest.coordMode !== 'wgs84' && manifest.coordMode !== 'local_xy') ||
    !Number.isFinite(manifest.originLon) ||
    !Number.isFinite(manifest.originLat) ||
    Math.abs(manifest.originLon) > 180 ||
    Math.abs(manifest.originLat) > 90 ||
    !Number.isFinite(manifest.dt) ||
    manifest.dt <= 0
  ) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'manifest.json failed validation (name, coordMode, origin bounds, or dt invalid).',
    });
  }

  if (manifest.network?.lanes !== undefined) {
    if (!Array.isArray(manifest.network.lanes)) {
      throw new SumoLensError({ code: 'INVALID_DATA', message: 'manifest.network.lanes must be an array.' });
    }
    for (let li = 0; li < manifest.network.lanes.length; li++) {
      const lane = manifest.network.lanes[li];
      const badSpeed = (v: unknown) =>
        v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0);
      const badConf = (v: unknown) =>
        v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1);
      const badInt = (v: unknown) =>
        v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < 0);
      if (
        !lane ||
        typeof lane.id !== 'string' ||
        !Array.isArray(lane.pts) ||
        lane.pts.length < 4 ||
        lane.pts.length % 2 !== 0 ||
        lane.pts.some((v) => typeof v !== 'number' || !Number.isFinite(v)) ||
        (lane.width !== undefined && (!Number.isFinite(lane.width) || lane.width <= 0)) ||
        (lane.speedLimit !== undefined &&
          (typeof lane.speedLimit !== 'number' || !Number.isFinite(lane.speedLimit) || lane.speedLimit <= 0)) ||
        (lane.motorized !== undefined && typeof lane.motorized !== 'boolean') ||
        badSpeed(lane.simSpeedMps) ||
        badInt(lane.simSampleCount) ||
        badSpeed(lane.obsSpeedMps) ||
        badSpeed(lane.obsFreeFlowMps) ||
        badConf(lane.obsConfidence) ||
        (lane.obsClosure !== undefined && typeof lane.obsClosure !== 'boolean')
      ) {
        throw new SumoLensError({
          code: 'INVALID_DATA',
          message: `Invalid lane geometry or calibration fields at index ${li} inside manifest.network.lanes.`,
        });
      }
    }
  }

  if (manifest.calibration !== undefined) {
    const cal = manifest.calibration as unknown as Record<string, unknown>;
    const reqNonNeg = [
      'matchedLanes',
      'totalLanes',
      'coveragePct',
      'probesRequested',
      'probesMatched',
      'rmseKmh',
      'maeKmh',
      'p50ErrKmh',
      'p90ErrKmh',
      'mapePct',
      'meanObsKmh',
      'meanSimKmh',
    ];
    const reqNonNegInt = ['matchedLanes', 'totalLanes', 'probesRequested', 'probesMatched'];
    const allowedSplits = new Set(['in_sample', 'spatial_holdout', 'temporal_holdout', 'live_uncalibrated']);
    const allowedRegimes = new Set(['free_flow', 'transition', 'congested', 'unknown']);
    const isNonNegNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    const isNonNegInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
    const isOptFinite = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));

    let badRegime = false;
    if (cal.byRegime !== undefined) {
      if (!cal.byRegime || typeof cal.byRegime !== 'object' || Array.isArray(cal.byRegime)) {
        badRegime = true;
      } else {
        for (const [rk, rv] of Object.entries(cal.byRegime as Record<string, unknown>)) {
          if (!allowedRegimes.has(rk) || !rv || typeof rv !== 'object' || Array.isArray(rv)) {
            badRegime = true;
            break;
          }
          const st = rv as Record<string, unknown>;
          if (
            !isNonNegInt(st.count) ||
            !isNonNegNum(st.maeKmh) ||
            !isNonNegNum(st.rmseKmh) ||
            typeof st.meanBiasKmh !== 'number' ||
            !Number.isFinite(st.meanBiasKmh)
          ) {
            badRegime = true;
            break;
          }
        }
      }
    }

    let badRejections = false;
    if (cal.rejectionCounts !== undefined) {
      if (!cal.rejectionCounts || typeof cal.rejectionCounts !== 'object' || Array.isArray(cal.rejectionCounts)) {
        badRejections = true;
      } else {
        for (const rv of Object.values(cal.rejectionCounts as Record<string, unknown>)) {
          if (!isNonNegInt(rv)) {
            badRejections = true;
            break;
          }
        }
      }
    }

    if (
      !cal ||
      typeof cal !== 'object' ||
      Array.isArray(cal) ||
      typeof cal.source !== 'string' ||
      typeof cal.capturedAt !== 'string' ||
      reqNonNeg.some((k) => !isNonNegNum(cal[k])) ||
      reqNonNegInt.some((k) => !isNonNegInt(cal[k])) ||
      (cal.motorizedLanes !== undefined && !isNonNegInt(cal.motorizedLanes)) ||
      (cal.split !== undefined && (typeof cal.split !== 'string' || !allowedSplits.has(cal.split))) ||
      (cal.singleSeedWarning !== undefined && typeof cal.singleSeedWarning !== 'boolean') ||
      typeof cal.meanConfidence !== 'number' ||
      !Number.isFinite(cal.meanConfidence) ||
      cal.meanConfidence < 0 ||
      cal.meanConfidence > 1 ||
      (cal.mapeLanes !== undefined && !isNonNegInt(cal.mapeLanes)) ||
      (cal.wapePct !== undefined && !isNonNegNum(cal.wapePct)) ||
      !isOptFinite(cal.biasP10Kmh) ||
      !isOptFinite(cal.biasP50Kmh) ||
      !isOptFinite(cal.biasP90Kmh) ||
      !isOptFinite(cal.maeSeKmh) ||
      !isOptFinite(cal.rmseCi95LowKmh) ||
      !isOptFinite(cal.rmseCi95HighKmh) ||
      !isOptFinite(cal.confErrorCorr) ||
      !isOptFinite(cal.halfRunDriftKmh) ||
      !isOptFinite(cal.halfRunAbsDriftKmh) ||
      badRegime ||
      badRejections
    ) {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: 'Invalid manifest.calibration summary fields inside .sumoviz.',
      });
    }
  }

  const frameTimesOffset = align4(HEADER_BYTES + manifestByteLen);
  const frameOffsetsOffset = align4(frameTimesOffset + frameCount * 4);
  const vehIdOffset = align4(frameOffsetsOffset + (frameCount + 1) * 4);

  if (vehIdOffset > src.byteLength) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'Truncated .sumoviz frame index table.',
    });
  }

  // Copy slices into tightly aligned typed arrays so non-aligned input views never throw RangeError
  const copyBytes = (offset: number, length: number): Uint8Array => {
    if (offset < 0 || offset + length > src.byteLength) {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: 'Truncated .sumoviz binary payload.',
      });
    }
    const out = new Uint8Array(length);
    out.set(src.subarray(offset, offset + length));
    return out;
  };

  const frameTimes = new Float32Array(copyBytes(frameTimesOffset, frameCount * 4).buffer);
  for (let i = 0; i < frameCount; i++) {
    if (!Number.isFinite(frameTimes[i]) || (i > 0 && frameTimes[i] < frameTimes[i - 1])) {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: `Invalid frameTimes at frame ${i} (must be finite and monotonically non-decreasing).`,
      });
    }
  }
  const frameOffsets = Uint32Array.from(new Uint32Array(copyBytes(frameOffsetsOffset, (frameCount + 1) * 4).buffer));

  if (frameOffsets[0] !== 0) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'Invalid frameOffsets: first offset must be 0.',
    });
  }
  for (let i = 1; i <= frameCount; i++) {
    if (frameOffsets[i] < frameOffsets[i - 1]) {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: `Invalid frameOffsets: non-monotonic at frame ${i}.`,
      });
    }
  }

  const totalRecords = frameOffsets[frameCount];
  if (totalRecords > MAX_RECORDS) {
    throw new SumoLensError({
      code: 'OVER_BUDGET_USE_COLAB',
      message: `Bundle contains ${totalRecords.toLocaleString()} vehicle records (browser cap: ${MAX_RECORDS.toLocaleString()}). Subsample via CLI/Colab.`,
      records: totalRecords,
    });
  }

  const dxOffset = align4(vehIdOffset + totalRecords * 4);
  const dyOffset = align4(dxOffset + totalRecords * 4);
  const headingOffset = align4(dyOffset + totalRecords * 4);
  const speedOffset = align2(headingOffset + totalRecords * 2);
  const vTypeOffset = speedOffset + totalRecords * 2;

  if (vTypeOffset + totalRecords > src.byteLength) {
    throw new SumoLensError({
      code: 'INVALID_DATA',
      message: 'Truncated .sumoviz SoA column data.',
    });
  }

  const vehId = new Uint32Array(copyBytes(vehIdOffset, totalRecords * 4).buffer);
  const dxMeters = new Float32Array(copyBytes(dxOffset, totalRecords * 4).buffer);
  const dyMeters = new Float32Array(copyBytes(dyOffset, totalRecords * 4).buffer);
  const headingU16 = new Uint16Array(copyBytes(headingOffset, totalRecords * 2).buffer);
  const speedU16 = new Uint16Array(copyBytes(speedOffset, totalRecords * 2).buffer);
  const vType = copyBytes(vTypeOffset, totalRecords);

  // Validate finite coordinates before passing to GPU shaders
  for (let i = 0; i < totalRecords; i++) {
    if (!Number.isFinite(dxMeters[i]) || !Number.isFinite(dyMeters[i])) {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: `Non-finite coordinate detected at record ${i}.`,
      });
    }
    if (vType[i] >= VEHICLE_TYPE_NAMES.length) {
      vType[i] = 0;
    }
  }

  const bundle: SumoVizBundle = {
    manifest: {
      ...manifest,
      warmupSec: Number.isFinite(manifest.warmupSec) ? manifest.warmupSec : 0,
      seedCount: Number.isFinite(manifest.seedCount) && manifest.seedCount >= 1 ? Math.round(manifest.seedCount) : 1,
      freeFlowSpeedMps: Number.isFinite(manifest.freeFlowSpeedMps) && manifest.freeFlowSpeedMps > 0 ? manifest.freeFlowSpeedMps : 13.89,
      haltingThresholdMps: Number.isFinite(manifest.haltingThresholdMps) && manifest.haltingThresholdMps >= 0 ? manifest.haltingThresholdMps : 0.1,
      vTypes: Array.isArray(manifest.vTypes) && manifest.vTypes.length > 0 ? manifest.vTypes : [...VEHICLE_TYPE_NAMES],
    },
    frameCount,
    frameTimes,
    frameOffsets,
    vehId,
    dxMeters,
    dyMeters,
    headingU16,
    speedU16,
    vType,
    kpis: manifest.kpis ?? {
      spaceMeanSpeedMps: 0,
      spaceMeanSpeedKmh: 0,
      p50SpeedKmh: 0,
      p90SpeedKmh: 0,
      meanDelaySec: 0,
      bufferTimeIndex: 0,
      haltedCountAvg: 0,
      haltedSharePct: 0,
      peakActiveVehicles: 0,
      uniqueVehicles: 0,
      totalSteps: frameCount,
      warmupSec: 0,
      seedCount: 1,
      teleportJumps: 0,
      freeFlowSpeedMps: 13.89,
      haltingThresholdMps: 0.1,
    },
  };

  bundle.kpis = computeKpis(bundle);
  return bundle;
}

export async function decodeSumoViz(raw: ArrayBuffer | Uint8Array): Promise<SumoVizBundle> {
  const src = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (isGzipBytes(src)) {
    const decompressed = await gunzipBounded(src);
    return decodeSumoVizSync(decompressed);
  }
  return decodeSumoVizSync(src);
}
