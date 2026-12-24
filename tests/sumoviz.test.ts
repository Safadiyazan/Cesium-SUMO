import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decodeHeadingDeg,
  decodeSpeedMps,
  decodeSumoViz,
  decodeSumoVizSync,
  encodeHeadingU16,
  encodeSpeedU16,
  encodeSumoViz,
  lonLatToMeters,
  metersToLonLat,
} from '../src/core/sumoviz';
import { getDemoPair } from '../src/core/demos';
import { SumoLensError } from '../src/core/types';

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const safeCopy = new Uint8Array(input.byteLength);
  safeCopy.set(input);
  const done = writer.write(safeCopy).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done: rDone } = await reader.read();
    if (rDone) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await done;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe('.sumoviz v1 SoA binary codec', () => {
  it('round-trips geo coordinates with sub-millimeter local Float32 precision', () => {
    const originLon = -73.98385;
    const originLat = 40.75498;
    const [dx, dy] = lonLatToMeters(-73.98212, 40.75631, originLon, originLat);
    const [lon2, lat2] = metersToLonLat(dx, dy, originLon, originLat);
    expect(Math.abs(lon2 - -73.98212)).toBeLessThan(1e-7);
    expect(Math.abs(lat2 - 40.75631)).toBeLessThan(1e-7);
  });

  it('encodes and decodes demo bundle accurately (raw & gzip)', async () => {
    const pair = getDemoPair('nyc-corridor');
    const raw = encodeSumoViz(pair.baseline);
    const decoded = decodeSumoVizSync(raw);

    expect(decoded.frameCount).toBe(pair.baseline.frameCount);
    expect(decoded.vehId.length).toBe(pair.baseline.vehId.length);
    expect(decoded.manifest.originLon).toBeCloseTo(pair.baseline.manifest.originLon, 6);
    expect(decoded.manifest.network?.lanes.length).toBe(pair.baseline.manifest.network?.lanes.length);
    expect(decoded.dxMeters[0]).toBeCloseTo(pair.baseline.dxMeters[0], 4);
    expect(decoded.dyMeters[0]).toBeCloseTo(pair.baseline.dyMeters[0], 4);
    expect(decoded.kpis.spaceMeanSpeedKmh).toBeCloseTo(pair.baseline.kpis.spaceMeanSpeedKmh, 2);

    const gz = await gzipBytes(new Uint8Array(raw));
    const decodedGz = await decodeSumoViz(gz);
    expect(decodedGz.frameCount).toBe(pair.baseline.frameCount);
    expect(decodedGz.vehId.length).toBe(pair.baseline.vehId.length);
  });

  it('quantizes headings and speeds within tight bounds', () => {
    for (const deg of [0, 28.9, 90, 179.9, 270, 359.5]) {
      const q = encodeHeadingU16(deg);
      expect(Math.abs(decodeHeadingDeg(q) - deg)).toBeLessThan(0.02);
    }
    for (const mps of [0, 0.1, 1.4, 13.89, 33.33]) {
      const q = encodeSpeedU16(mps);
      expect(Math.abs(decodeSpeedMps(q) - mps)).toBeLessThan(0.02);
    }
  });

  it('rejects hostile/corrupt headers (BAD_MAGIC, UNSUPPORTED_SCHEMA, truncated)', () => {
    const badMagic = new Uint8Array(32);
    badMagic.set([66, 65, 68, 33], 0);
    expect(() => decodeSumoVizSync(badMagic)).toThrowError(SumoLensError);
    try {
      decodeSumoVizSync(badMagic);
    } catch (e) {
      expect((e as SumoLensError).code).toBe('BAD_MAGIC');
    }

    const badVer = new Uint8Array(encodeSumoViz(getDemoPair('blueprint-grid').baseline));
    const dv = new DataView(badVer.buffer);
    dv.setUint16(4, 99, true);
    try {
      decodeSumoVizSync(badVer);
      expect.unreachable('should have thrown UNSUPPORTED_SCHEMA');
    } catch (e) {
      expect((e as SumoLensError).code).toBe('UNSUPPORTED_SCHEMA');
    }

    try {
      decodeSumoVizSync(new Uint8Array(6));
      expect.unreachable('should have thrown INVALID_DATA');
    } catch (e) {
      expect((e as SumoLensError).code).toBe('INVALID_DATA');
    }
  });

  it('rejects gzip decompression bombs exceeding 20x ratio', async () => {
    // 256 KB of zeroes compresses to < 1 KB (>250x ratio!)
    const zeros = new Uint8Array(256 * 1024);
    const bomb = await gzipBytes(zeros);
    await expect(decodeSumoViz(bomb)).rejects.toMatchObject({
      code: 'DECOMPRESSION_BOMB',
    });
  });

  it('matches Python CLI tools/sumo_to_sumoviz.py output byte-for-format', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sumoviz-cli-test-'));
    try {
      const netPath = join(dir, 'grid.net.xml');
      const fcdPath = join(dir, 'run.fcd.xml');
      const outPath = join(dir, 'run.sumoviz');

      writeFileSync(
        netPath,
        `<?xml version="1.0" encoding="UTF-8"?>
<net>
  <location netOffset="0.00,0.00" convBoundary="-100.00,-100.00,100.00,100.00" origBoundary="-100.00,-100.00,100.00,100.00" projParameter="!"/>
  <edge id="e1">
    <lane id="e1_0" index="0" speed="13.89" width="3.5" shape="-50.0,0.0 50.0,0.0"/>
  </edge>
</net>`
      );

      writeFileSync(
        fcdPath,
        `<?xml version="1.0" encoding="UTF-8"?>
<fcd-export>
  <timestep time="0.0">
    <vehicle id="v1" x="0.0" y="0.0" angle="90.0" type="car" speed="10.0"/>
    <vehicle id="b1" x="-20.0" y="0.0" angle="359.0" type="bus" speed="0.0"/>
  </timestep>
  <timestep time="1.0">
    <vehicle id="v1" x="10.0" y="0.0" angle="90.0" type="car" speed="10.0"/>
    <vehicle id="b1" x="-18.0" y="0.0" angle="1.0" type="bus" speed="2.0"/>
  </timestep>
</fcd-export>`
      );

      execFileSync('python3', ['tools/sumo_to_sumoviz.py', '--net', netPath, '--fcd', fcdPath, '-o', outPath, '--name', 'CLI Golden']);
      const bin = readFileSync(outPath);
      const bundle = await decodeSumoViz(bin);

      expect(bundle.manifest.name).toBe('CLI Golden');
      expect(bundle.manifest.coordMode).toBe('local_xy');
      expect(bundle.frameCount).toBe(2);
      expect(bundle.vehId.length).toBe(4);
      expect(bundle.manifest.network?.lanes.length).toBe(1);
      expect(bundle.dxMeters[0]).toBeCloseTo(0, 3);
      expect(bundle.dxMeters[2]).toBeCloseTo(10, 3);
      expect(bundle.vType[1]).toBe(1); // bus
      expect(decodeSpeedMps(bundle.speedU16[0])).toBeCloseTo(10.0, 2);
      expect(decodeHeadingDeg(bundle.headingU16[1])).toBeCloseTo(359.0, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
