import proj4 from 'proj4';
import { lonLatToMeters } from './sumoviz';
import { CoordMode, NetworkLane, SumoLensError } from './types';

export interface ParsedNetInfo {
  coordMode: CoordMode;
  originLon: number;
  originLat: number;
  netOffsetX: number;
  netOffsetY: number;
  projParameter: string;
  lanes: NetworkLane[];
  projWarning?: string;
  /** Converts raw SUMO (x, y) into local (dxMeters, dyMeters) relative to origin. */
  projectSumoXY: (x: number, y: number) => [number, number] | null;
  /** Converts direct WGS84 (lon, lat) into local (dxMeters, dyMeters) relative to origin. */
  projectLonLat: (lon: number, lat: number) => [number, number];
}

const MAX_LANES = 25_000;

function extractAttr(tag: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return m ? (m[2] ?? m[3] ?? '') : null;
}

export function assertNoXxe(text: string): void {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(text)) {
    throw new SumoLensError({
      code: 'XXE_FORBIDDEN',
      message: 'Rejected XML containing <!DOCTYPE> or <!ENTITY> declaration for browser safety.',
    });
  }
}

export function createIdentityLocalProjector(centerX = 0, centerY = 0): ParsedNetInfo {
  return {
    coordMode: 'local_xy',
    originLon: 0,
    originLat: 0,
    netOffsetX: -centerX,
    netOffsetY: -centerY,
    projParameter: '!',
    lanes: [],
    projectSumoXY: (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return [x - centerX, y - centerY];
    },
    projectLonLat: (lon, lat) => lonLatToMeters(lon, lat, 0, 0),
  };
}

export function createDirectWgs84Projector(originLon: number, originLat: number): ParsedNetInfo {
  return {
    coordMode: 'wgs84',
    originLon,
    originLat,
    netOffsetX: 0,
    netOffsetY: 0,
    projParameter: 'WGS84',
    lanes: [],
    projectSumoXY: (lon, lat) => {
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      return lonLatToMeters(lon, lat, originLon, originLat);
    },
    projectLonLat: (lon, lat) => lonLatToMeters(lon, lat, originLon, originLat),
  };
}

export function parseNetXml(xmlText: string): ParsedNetInfo {
  assertNoXxe(xmlText);

  const locMatch = /<location\b[^>]*\/?>/i.exec(xmlText);
  let netOffsetX = 0;
  let netOffsetY = 0;
  let convMinX = 0;
  let convMinY = 0;
  let convMaxX = 0;
  let convMaxY = 0;
  let hasConv = false;
  let projParameter = '!';

  if (locMatch) {
    const tag = locMatch[0];
    const offsetStr = extractAttr(tag, 'netOffset');
    if (offsetStr) {
      const parts = offsetStr.split(',').map(Number);
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        netOffsetX = parts[0];
        netOffsetY = parts[1];
      }
    }
    const convStr = extractAttr(tag, 'convBoundary');
    if (convStr) {
      const parts = convStr.split(',').map(Number);
      if (parts.length >= 4 && parts.every(Number.isFinite)) {
        [convMinX, convMinY, convMaxX, convMaxY] = parts;
        hasConv = true;
      }
    }
    const projStr = extractAttr(tag, 'projParameter');
    if (projStr !== null) projParameter = projStr.trim();
  }

  const centerX = hasConv ? (convMinX + convMaxX) / 2 : 0;
  const centerY = hasConv ? (convMinY + convMaxY) / 2 : 0;

  let coordMode: CoordMode = 'local_xy';
  let originLon = 0;
  let originLat = 0;
  let projWarning: string | undefined;
  let toWgs84: ((x: number, y: number) => [number, number] | null) | null = null;

  if (projParameter && projParameter !== '!' && projParameter !== 'WGS84') {
    try {
      const converter = proj4(projParameter, 'WGS84');
      const test = converter.forward([centerX - netOffsetX, centerY - netOffsetY]);
      if (
        Number.isFinite(test[0]) &&
        Number.isFinite(test[1]) &&
        Math.abs(test[0]) <= 180 &&
        Math.abs(test[1]) <= 90
      ) {
        coordMode = 'wgs84';
        originLon = test[0];
        originLat = test[1];
        toWgs84 = (x, y) => {
          const out = converter.forward([x - netOffsetX, y - netOffsetY]);
          if (!Number.isFinite(out[0]) || !Number.isFinite(out[1])) return null;
          return [out[0], out[1]];
        };
      }
    } catch (err) {
      coordMode = 'local_xy';
      toWgs84 = null;
      projWarning = `CRS projection failed (${err instanceof Error ? err.message : 'unknown PROJ string'}); using local XY Blueprint mode.`;
    }
  } else if (projParameter === 'WGS84' && hasConv) {
    coordMode = 'wgs84';
    originLon = centerX - netOffsetX;
    originLat = centerY - netOffsetY;
    toWgs84 = (x, y) => [x - netOffsetX, y - netOffsetY];
  }

  const projectSumoXY = (x: number, y: number): [number, number] | null => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (coordMode === 'wgs84' && toWgs84) {
      const ll = toWgs84(x, y);
      if (!ll) return null;
      return lonLatToMeters(ll[0], ll[1], originLon, originLat);
    }
    return [x - centerX, y - centerY];
  };

  const MAX_LANE_VERTICES = 5000;
  const lanes: NetworkLane[] = [];
  const laneRe = /<lane\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = laneRe.exec(xmlText)) !== null && lanes.length < MAX_LANES) {
    const attrs = match[1];
    const id = extractAttr(attrs, 'id');
    const shapeStr = extractAttr(attrs, 'shape');
    if (!id || id.startsWith(':') || !shapeStr) continue;

    const pts: number[] = [];
    const tokens = shapeStr.trim().split(/\s+/);
    const limit = Math.min(tokens.length, MAX_LANE_VERTICES);
    for (let ti = 0; ti < limit; ti++) {
      const tok = tokens[ti];
      const comma = tok.indexOf(',');
      if (comma < 0) continue;
      const sx = Number(tok.slice(0, comma));
      const sy = Number(tok.slice(comma + 1).split(',')[0]);
      const projected = projectSumoXY(sx, sy);
      if (!projected) continue;
      pts.push(projected[0], projected[1]);
    }
    if (pts.length < 4) continue;

    const widthAttr = extractAttr(attrs, 'width');
    const speedAttr = extractAttr(attrs, 'speed');
    const width = widthAttr !== null && Number.isFinite(Number(widthAttr)) ? Number(widthAttr) : undefined;
    const speedLimit = speedAttr !== null && Number.isFinite(Number(speedAttr)) ? Number(speedAttr) : undefined;
    lanes.push({ id, pts, width, speedLimit });
  }

  return {
    coordMode,
    originLon,
    originLat,
    netOffsetX,
    netOffsetY,
    projParameter,
    lanes,
    projWarning,
    projectSumoXY,
    projectLonLat: (lon, lat) => lonLatToMeters(lon, lat, originLon, originLat),
  };
}
