import { computeKpis } from './kpis';
import { ParsedNetInfo, assertNoXxe, createDirectWgs84Projector, createIdentityLocalProjector } from './projection';
import {
  MAX_RECORDS,
  encodeHeadingU16,
  encodeSpeedU16,
} from './sumoviz';
import { SumoLensError, SumoVizBundle, VEHICLE_TYPE_NAMES, VehicleTypeCode } from './types';

const MAX_CARRY_BYTES = 1024 * 1024;
const MAX_FRAMES = 500_000;
const INITIAL_CAPACITY = 4096;

export function classifyVehicleType(vTypeAttr: string | null, idAttr: string): VehicleTypeCode {
  const src = (vTypeAttr && vTypeAttr.trim().length > 0 ? vTypeAttr : idAttr).toLowerCase();
  if (/(^|[^a-z])(rail|train|tram|subway|metro|lightrail|s-bahn|u-bahn)/.test(src)) return 5;
  if (/(^|[^a-z])(ped|pedestrian|person|walker|foot)/.test(src)) return 4;
  if (/(^|[^a-z])(bus|coach|transit|shuttle)/.test(src)) return 1;
  if (/(^|[^a-z])(truck|trailer|hgv|delivery|lorry|freight|cargo|semi)/.test(src)) return 2;
  if (/(^|[^a-z])(bike|bicycle|cycle|moped|motor|scooter|ebike)/.test(src)) return 3;
  return 0;
}

const ATTR_REGEX_CACHE = new Map<string, RegExp>();

function getAttr(attrText: string, key: string): string | null {
  let re = ATTR_REGEX_CACHE.get(key);
  if (!re) {
    re = new RegExp(`(?:^|\\s)${key}\\s*=\\s*("([^"]*)"|'([^']*)')`);
    ATTR_REGEX_CACHE.set(key, re);
  }
  const m = re.exec(attrText);
  return m ? (m[2] ?? m[3] ?? '') : null;
}

export interface FcdParserOptions {
  netInfo?: ParsedNetInfo;
  name?: string;
  scenarioTag?: string;
  warmupSec?: number;
  seedCount?: number;
  freeFlowSpeedMps?: number;
  haltingThresholdMps?: number;
  maxRecords?: number;
}

/**
 * Pure, chunk-boundary-safe streaming XML parser for SUMO .fcd.xml files.
 * Zero DOM/WebWorker imports; safe under arbitrary 1-byte chunk splits.
 */
export class FcdStreamParser {
  private readonly options: FcdParserOptions;
  private readonly maxRecords: number;
  private carry = '';
  private checkedHeader = false;
  private skippedNaN = 0;

  private frameTimes: number[] = [];
  private frameOffsets: number[] = [0];
  private inFrame = false;

  private capacity = INITIAL_CAPACITY;
  private count = 0;
  private vehId = new Uint32Array(INITIAL_CAPACITY);
  private dx = new Float32Array(INITIAL_CAPACITY);
  private dy = new Float32Array(INITIAL_CAPACITY);
  private heading = new Uint16Array(INITIAL_CAPACITY);
  private speed = new Uint16Array(INITIAL_CAPACITY);
  private vType = new Uint8Array(INITIAL_CAPACITY);

  private readonly vehIdMap = new Map<string, number>();
  private nextVehId = 1;
  private hasRawLonLat = false;
  private minX = Infinity;
  private maxX = -Infinity;
  private minY = Infinity;
  private maxY = -Infinity;
  private maxSpeedSeen = 0;

  constructor(options: FcdParserOptions = {}) {
    this.options = options;
    this.maxRecords = options.maxRecords ?? MAX_RECORDS;
  }

  get recordCount(): number {
    return this.count;
  }

  get skippedRows(): number {
    return this.skippedNaN;
  }

  private ensureCapacity(): void {
    if (this.count >= this.maxRecords) {
      throw new SumoLensError({
        code: 'OVER_BUDGET_USE_COLAB',
        message: `FCD file exceeded browser memory budget (${this.maxRecords.toLocaleString()} records). Convert locally with tools/sumo_to_sumoviz.py or run in Google Colab.`,
        records: this.count,
      });
    }
    if (this.count < this.capacity) return;

    const nextCap = Math.min(this.maxRecords, this.capacity * 2);
    const growU32 = (old: Uint32Array) => {
      const next = new Uint32Array(nextCap);
      next.set(old);
      return next;
    };
    const growF32 = (old: Float32Array) => {
      const next = new Float32Array(nextCap);
      next.set(old);
      return next;
    };
    const growU16 = (old: Uint16Array) => {
      const next = new Uint16Array(nextCap);
      next.set(old);
      return next;
    };
    const growU8 = (old: Uint8Array) => {
      const next = new Uint8Array(nextCap);
      next.set(old);
      return next;
    };

    this.vehId = growU32(this.vehId);
    this.dx = growF32(this.dx);
    this.dy = growF32(this.dy);
    this.heading = growU16(this.heading);
    this.speed = growU16(this.speed);
    this.vType = growU8(this.vType);
    this.capacity = nextCap;
  }

  push(chunk: string): void {
    if (chunk.length === 0) return;

    const combined = this.carry + chunk;
    if (!this.checkedHeader) {
      assertNoXxe(combined);
      if (combined.length > 2048 || /<(?:fcd-export|timestep)\b/i.test(combined)) {
        this.checkedHeader = true;
      }
    } else if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(combined)) {
      assertNoXxe(combined);
    }

    const lastGt = combined.lastIndexOf('>');
    if (lastGt < 0) {
      if (combined.length > MAX_CARRY_BYTES) {
        throw new SumoLensError({
          code: 'MALFORMED_XML',
          message: 'XML stream exceeded 1 MiB unclosed-tag safety cap.',
        });
      }
      this.carry = combined;
      return;
    }

    const complete = combined.slice(0, lastGt + 1);
    const tail = combined.slice(lastGt + 1);
    if (tail.length > MAX_CARRY_BYTES) {
      throw new SumoLensError({
        code: 'MALFORMED_XML',
        message: 'XML trailing buffer exceeded 1 MiB safety cap.',
      });
    }
    this.carry = tail;

    this.processCompleteTags(complete);
  }

  private processCompleteTags(text: string): void {
    const tagRe = /<(\/?)(timestep|vehicle|person)\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(text)) !== null) {
      const closing = m[1] === '/';
      const tagName = m[2].toLowerCase();
      const attrs = m[3];

      if (tagName === 'timestep') {
        if (closing) {
          this.closeFrame();
        } else {
          if (this.inFrame) this.closeFrame();
          const timeStr = getAttr(attrs, 'time');
          const timeVal = timeStr !== null ? Number(timeStr) : NaN;
          if (Number.isFinite(timeVal)) {
            if (this.frameTimes.length >= MAX_FRAMES) {
              throw new SumoLensError({
                code: 'OVER_BUDGET_USE_COLAB',
                message: `XML exceeded browser frame cap (${MAX_FRAMES.toLocaleString()} timesteps). Convert via CLI or Colab.`,
                records: this.count,
              });
            }
            this.frameTimes.push(timeVal);
            this.inFrame = true;
          }
          if (attrs.trimEnd().endsWith('/')) {
            this.closeFrame();
          }
        }
        continue;
      }

      if (closing || !this.inFrame) continue;
      if (tagName === 'vehicle' || tagName === 'person') {
        this.ingestAgent(attrs);
      }
    }
  }

  private ingestAgent(attrs: string): void {
    const idStr = getAttr(attrs, 'id');
    const xStr = getAttr(attrs, 'x');
    const yStr = getAttr(attrs, 'y');
    const lonStr = getAttr(attrs, 'lon');
    const latStr = getAttr(attrs, 'lat');
    if (!idStr) {
      this.skippedNaN++;
      return;
    }

    const angleStr = getAttr(attrs, 'angle');
    const speedStr = getAttr(attrs, 'speed');
    const typeStr = getAttr(attrs, 'type');

    const hasExplicitLonLat = lonStr !== null && latStr !== null;
    const rawX = hasExplicitLonLat ? Number(lonStr) : xStr !== null ? Number(xStr) : NaN;
    const rawY = hasExplicitLonLat ? Number(latStr) : yStr !== null ? Number(yStr) : NaN;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      this.skippedNaN++;
      return;
    }

    const angle = angleStr !== null && Number.isFinite(Number(angleStr)) ? Number(angleStr) : 0;
    const speed = speedStr !== null && Number.isFinite(Number(speedStr)) ? Math.max(0, Number(speedStr)) : 0;
    if (speed > this.maxSpeedSeen) this.maxSpeedSeen = speed;

    this.ensureCapacity();

    let numericId = this.vehIdMap.get(idStr);
    if (numericId === undefined) {
      numericId = this.nextVehId++;
      this.vehIdMap.set(idStr, numericId);
    }

    const idx = this.count++;
    this.vehId[idx] = numericId;

    if (this.options.netInfo) {
      const pt = hasExplicitLonLat
        ? this.options.netInfo.projectLonLat(rawX, rawY)
        : this.options.netInfo.projectSumoXY(rawX, rawY);
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        this.count--;
        this.skippedNaN++;
        return;
      }
      this.dx[idx] = pt[0];
      this.dy[idx] = pt[1];
    } else {
      if (hasExplicitLonLat) {
        this.hasRawLonLat = true;
      }
      this.dx[idx] = rawX;
      this.dy[idx] = rawY;
      if (rawX < this.minX) this.minX = rawX;
      if (rawX > this.maxX) this.maxX = rawX;
      if (rawY < this.minY) this.minY = rawY;
      if (rawY > this.maxY) this.maxY = rawY;
    }

    this.heading[idx] = encodeHeadingU16(angle);
    this.speed[idx] = encodeSpeedU16(speed);
    this.vType[idx] = classifyVehicleType(typeStr, idStr);
  }

  private closeFrame(): void {
    if (!this.inFrame) return;
    this.frameOffsets.push(this.count);
    this.inFrame = false;
  }

  finish(): SumoVizBundle {
    if (this.carry.trim().length > 0 && /<!\s*(DOCTYPE|ENTITY)\b/i.test(this.carry)) {
      assertNoXxe(this.carry);
    }
    if (this.inFrame) this.closeFrame();

    const frameCount = this.frameTimes.length;
    const total = this.count;

    const vehId = this.vehId.slice(0, total);
    const dxMeters = this.dx.slice(0, total);
    const dyMeters = this.dy.slice(0, total);
    const headingU16 = this.heading.slice(0, total);
    const speedU16 = this.speed.slice(0, total);
    const vType = this.vType.slice(0, total);

    let netInfo = this.options.netInfo;
    if (!netInfo) {
      if (
        this.hasRawLonLat &&
        Number.isFinite(this.minX) &&
        Math.abs(this.minX) <= 180 &&
        Math.abs(this.maxX) <= 180 &&
        Math.abs(this.minY) <= 90 &&
        Math.abs(this.maxY) <= 90
      ) {
        const oLon = (this.minX + this.maxX) / 2;
        const oLat = (this.minY + this.maxY) / 2;
        netInfo = createDirectWgs84Projector(oLon, oLat);
        for (let i = 0; i < total; i++) {
          const m = netInfo.projectLonLat(dxMeters[i], dyMeters[i]);
          dxMeters[i] = m[0];
          dyMeters[i] = m[1];
        }
      } else {
        const cx = Number.isFinite(this.minX) ? (this.minX + this.maxX) / 2 : 0;
        const cy = Number.isFinite(this.minY) ? (this.minY + this.maxY) / 2 : 0;
        netInfo = createIdentityLocalProjector(cx, cy);
        for (let i = 0; i < total; i++) {
          dxMeters[i] = dxMeters[i] - cx;
          dyMeters[i] = dyMeters[i] - cy;
        }
      }
    }

    const frameTimes = Float32Array.from(this.frameTimes);
    const frameOffsets = Uint32Array.from(this.frameOffsets);

    let dt = 1.0;
    if (frameCount >= 2) {
      const deltas: number[] = [];
      for (let i = 1; i < frameCount; i++) {
        const d = frameTimes[i] - frameTimes[i - 1];
        if (Number.isFinite(d) && d > 0) deltas.push(d);
      }
      if (deltas.length > 0) {
        deltas.sort((a, b) => a - b);
        const mid = Math.floor(deltas.length / 2);
        dt = deltas.length % 2 === 1 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
      }
    }
    const duration =
      frameCount >= 2 ? Math.max(dt, frameTimes[frameCount - 1] - frameTimes[0]) : frameCount * dt;

    const freeFlowSpeedMps =
      this.options.freeFlowSpeedMps && this.options.freeFlowSpeedMps > 0
        ? this.options.freeFlowSpeedMps
        : Math.max(13.89, Math.min(36, this.maxSpeedSeen * 1.05));

    const bundle: SumoVizBundle = {
      manifest: {
        schemaVersion: 1,
        name: this.options.name ?? 'SUMO Simulation Run',
        scenarioTag: this.options.scenarioTag,
        coordMode: netInfo.coordMode,
        originLon: netInfo.originLon,
        originLat: netInfo.originLat,
        dt,
        duration,
        warmupSec: this.options.warmupSec ?? 0,
        seedCount: this.options.seedCount ?? 1,
        freeFlowSpeedMps,
        haltingThresholdMps: this.options.haltingThresholdMps ?? 0.1,
        vTypes: [...VEHICLE_TYPE_NAMES],
        ...(netInfo.lanes.length > 0 ? { network: { lanes: netInfo.lanes } } : {}),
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
      kpis: {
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
        totalSteps: 0,
        warmupSec: 0,
        seedCount: 1,
        teleportJumps: 0,
        freeFlowSpeedMps,
        haltingThresholdMps: 0.1,
      },
    };

    bundle.kpis = computeKpis(bundle);
    return bundle;
  }
}

export function parseFcdXmlString(xml: string, options: FcdParserOptions = {}): SumoVizBundle {
  const parser = new FcdStreamParser(options);
  parser.push(xml);
  return parser.finish();
}
