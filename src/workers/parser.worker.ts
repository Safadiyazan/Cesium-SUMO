import { parseNetXml } from '../core/projection';
import {
  MAX_DECOMPRESSION_RATIO,
  MAX_UNCOMPRESSED_BYTES,
  decodeSumoViz,
  gunzipBounded,
  isGzipBytes,
} from '../core/sumoviz';
import { StructuredParseError, SumoLensError, SumoVizBundle } from '../core/types';
import { FcdStreamParser } from '../core/xmlStreamParser';

type WorkerRequest =
  | { type: 'parse-sumoviz'; buffer: ArrayBuffer; fileName: string }
  | { type: 'parse-xml'; fcdFile: File; netFile?: File };

type WorkerResponse =
  | { type: 'progress'; pct: number; records: number; stage: string }
  | { type: 'done'; bundle: SumoVizBundle }
  | { type: 'error'; error: StructuredParseError };

const MAX_NET_BYTES = 128 * 1024 * 1024;
const MAX_FCD_BYTES = 350 * 1024 * 1024;

function post(msg: WorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
  } else {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
  }
}

async function readFileAsTextSafe(file: File): Promise<string> {
  if (file.size > MAX_NET_BYTES) {
    throw new SumoLensError({
      code: 'OVER_BUDGET_USE_COLAB',
      message: `${file.name} is ${(file.size / (1024 * 1024)).toFixed(0)} MB (limit: 128 MB). Convert locally via tools/sumo_to_sumoviz.py.`,
      bytes: file.size,
    });
  }
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  if (isGzipBytes(rawBytes)) {
    const expanded = await gunzipBounded(rawBytes, MAX_NET_BYTES, MAX_DECOMPRESSION_RATIO);
    return new TextDecoder('utf-8').decode(expanded);
  }
  return new TextDecoder('utf-8').decode(rawBytes);
}

async function handleXml(fcdFile: File, netFile?: File): Promise<void> {
  if (fcdFile.size > MAX_FCD_BYTES) {
    throw new SumoLensError({
      code: 'OVER_BUDGET_USE_COLAB',
      message: `${fcdFile.name} is ${(fcdFile.size / (1024 * 1024)).toFixed(0)} MB. Raw XML above 350 MB should be converted to .sumoviz via tools/sumo_to_sumoviz.py or Google Colab.`,
      bytes: fcdFile.size,
    });
  }

  let netInfo = undefined;
  if (netFile) {
    post({ type: 'progress', pct: 5, records: 0, stage: `Parsing network (${netFile.name})…` });
    const netText = await readFileAsTextSafe(netFile);
    netInfo = parseNetXml(netText);
  }

  const parser = new FcdStreamParser({
    netInfo,
    name: fcdFile.name.replace(/\.(xml|gz|fcd)+$/gi, '') || 'SUMO Run',
    scenarioTag: 'Local Upload',
  });

  post({ type: 'progress', pct: 12, records: 0, stage: `Streaming ${fcdFile.name}…` });

  const headerSlice = new Uint8Array(await fcdFile.slice(0, 2).arrayBuffer());
  const gz = fcdFile.name.toLowerCase().endsWith('.gz') || isGzipBytes(headerSlice);
  const hardExpandedLimit = gz
    ? Math.min(MAX_UNCOMPRESSED_BYTES, Math.max(fcdFile.size * MAX_DECOMPRESSION_RATIO, 64 * 1024))
    : MAX_FCD_BYTES;

  let stream: ReadableStream<Uint8Array> = fcdFile.stream();
  if (gz) {
    if (typeof DecompressionStream === 'undefined') {
      throw new SumoLensError({
        code: 'INVALID_DATA',
        message: 'Cannot stream .xml.gz in this browser. Convert via local CLI or decompress first.',
      });
    }
    stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let expandedBytesRead = 0;
  let lastReport = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    expandedBytesRead += value.byteLength;
    if (expandedBytesRead > hardExpandedLimit) {
      await reader.cancel().catch(() => {});
      throw new SumoLensError({
        code: gz ? 'DECOMPRESSION_BOMB' : 'OVER_BUDGET_USE_COLAB',
        message: gz
          ? `Compressed XML exceeded safe expansion cap (${Math.round(hardExpandedLimit / (1024 * 1024))} MB / ${MAX_DECOMPRESSION_RATIO}x ratio).`
          : `XML stream exceeded browser size cap (${Math.round(hardExpandedLimit / (1024 * 1024))} MB).`,
        bytes: expandedBytesRead,
      });
    }
    const textChunk = decoder.decode(value, { stream: true });
    parser.push(textChunk);

    const now = performance.now();
    if (now - lastReport > 90) {
      lastReport = now;
      const denom = gz ? Math.max(1, fcdFile.size * 4) : Math.max(1, fcdFile.size);
      const pct = Math.min(92, Math.max(12, Math.round((expandedBytesRead / denom) * 85) + 10));
      post({
        type: 'progress',
        pct,
        records: parser.recordCount,
        stage: `Streaming ${fcdFile.name} (${parser.recordCount.toLocaleString()} records)…`,
      });
    }
  }
  parser.push(decoder.decode());

  post({ type: 'progress', pct: 95, records: parser.recordCount, stage: 'Computing Edie/HCM KPIs…' });
  const bundle = parser.finish();
  if (bundle.frameCount === 0) {
    throw new SumoLensError({
      code: 'MALFORMED_XML',
      message: 'No <timestep> frames found in the uploaded XML file.',
    });
  }

  post(
    { type: 'done', bundle },
    [
      bundle.frameTimes.buffer,
      bundle.frameOffsets.buffer,
      bundle.vehId.buffer,
      bundle.dxMeters.buffer,
      bundle.dyMeters.buffer,
      bundle.headingU16.buffer,
      bundle.speedU16.buffer,
      bundle.vType.buffer,
    ]
  );
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  try {
    const req = ev.data;
    if (req.type === 'parse-sumoviz') {
      post({ type: 'progress', pct: 25, records: 0, stage: `Decoding ${req.fileName}…` });
      const bundle = await decodeSumoViz(req.buffer);
      post(
        { type: 'done', bundle },
        [
          bundle.frameTimes.buffer,
          bundle.frameOffsets.buffer,
          bundle.vehId.buffer,
          bundle.dxMeters.buffer,
          bundle.dyMeters.buffer,
          bundle.headingU16.buffer,
          bundle.speedU16.buffer,
          bundle.vType.buffer,
        ]
      );
      return;
    }

    if (req.type === 'parse-xml') {
      await handleXml(req.fcdFile, req.netFile);
      return;
    }
  } catch (err) {
    if (err instanceof SumoLensError) {
      post({ type: 'error', error: err.toStructured() });
    } else {
      post({
        type: 'error',
        error: {
          code: 'INVALID_DATA',
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
};
