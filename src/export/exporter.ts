import type { ScenarioKpis, ThemeId } from '../core/types';
import { getSpeedRampHex, THEME_META } from '../render/palettes';

const VIDEO_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

export type VideoDurationCap = 5 | 10 | 15 | null;

export interface CompositeFrameOptions {
  theme: ThemeId;
  includeHud?: boolean;
  title?: string;
  scenarioTag?: string;
  seedCount?: number;
  clockSec?: number;
  playbackRate?: number;
  kpis?: ScenarioKpis;
  liveSpeedKmh?: number;
  liveHaltedCount?: number;
  freeFlowSpeedKmh?: number;
  scaleLabel?: string;
  fitMode?: 'crop-16-9' | 'native';
}

export interface VideoRecorderOptions extends CompositeFrameOptions {
  width?: number;
  height?: number;
  fps?: number;
  maxDurationSec?: VideoDurationCap;
  mimeType?: string;
  videoBitsPerSecond?: number;
  filename?: string;
  download?: boolean;
  getDynamicFrameOpts?: () => Partial<CompositeFrameOptions>;
  onProgress?: (elapsedSec: number, maxDurationSec: VideoDurationCap) => void;
  onComplete?: (result: RecordedClipResult) => void;
  onError?: (err: Error) => void;
}

export interface RecordedClipResult {
  blob: Blob;
  mimeType: string;
  filename: string;
  durationSec: number;
}

export function probeVideoMimeType(): string | null {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return null;
  }
  for (const candidate of VIDEO_MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Continue checking remaining codecs
    }
  }
  return null;
}

function formatClock(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const rem = safe - hrs * 3600 - mins * 60;
  const mm = String(mins).padStart(2, '0');
  const ss = rem.toFixed(1).padStart(4, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function drawRoundedPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke: string
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawBroadcastHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: CompositeFrameOptions
): void {
  const meta = THEME_META[opts.theme];
  const scale = Math.max(0.7, Math.min(1.5, width / 1280));
  const safeX = Math.round(width * 0.05);
  const safeY = Math.round(height * 0.05);
  const pad = Math.round(12 * scale);
  const fontMono = `${Math.round(12 * scale)}px "JetBrains Mono", "SFMono-Regular", Menlo, monospace`;
  const fontMonoLg = `600 ${Math.round(16 * scale)}px "JetBrains Mono", "SFMono-Regular", Menlo, monospace`;
  const fontSans = `600 ${Math.round(17 * scale)}px "Inter", system-ui, -apple-system, sans-serif`;
  const fontSansSm = `500 ${Math.round(11 * scale)}px "Inter", system-ui, -apple-system, sans-serif`;

  ctx.save();
  ctx.textBaseline = 'middle';

  // Top-Left: Title + Scenario badge + Seed provenance pill (strictly fillText)
  const title = (opts.title ?? 'SUMO Lens').trim();
  const badge = opts.scenarioTag?.trim();
  const seeds = opts.seedCount ?? opts.kpis?.seedCount;
  const seedLabel =
    typeof seeds === 'number' && Number.isFinite(seeds) && seeds >= 1
      ? `${Math.round(seeds)} seed${Math.round(seeds) === 1 ? '' : 's'}`
      : null;

  const maxPanelW = Math.max(Math.round(180 * scale), width - safeX * 2);
  let displayTitle = title;
  ctx.font = fontSans;
  if (ctx.measureText(displayTitle).width + pad * 2 > maxPanelW) {
    while (displayTitle.length > 4 && ctx.measureText(`${displayTitle}…`).width + pad * 2 > maxPanelW) {
      displayTitle = displayTitle.slice(0, -1);
    }
    displayTitle = `${displayTitle}…`;
  }
  const titleW = ctx.measureText(displayTitle).width;
  ctx.font = fontSansSm;
  const badgeW = badge ? ctx.measureText(badge.toUpperCase()).width + Math.round(14 * scale) : 0;
  const seedW = seedLabel ? ctx.measureText(seedLabel).width + Math.round(14 * scale) : 0;
  const gap = Math.round(8 * scale);

  const pillRowW = (badge ? badgeW : 0) + (badge && seedLabel ? gap : 0) + (seedLabel ? seedW : 0);
  const tlW = Math.min(maxPanelW, Math.max(titleW, pillRowW) + pad * 2);
  const hasPills = Boolean(badge || seedLabel);
  const tlH = Math.round((hasPills ? 54 : 36) * scale);

  drawRoundedPanel(ctx, safeX, safeY, tlW, tlH, Math.round(8 * scale), meta.hudBgRgba, meta.hudBorderRgba);
  ctx.font = fontSans;
  ctx.fillStyle = meta.hudTextHex;
  ctx.fillText(displayTitle, safeX + pad, safeY + Math.round((hasPills ? 19 : 18) * scale));

  if (hasPills) {
    let px = safeX + pad;
    const py = safeY + Math.round(31 * scale);
    const ph = Math.round(16 * scale);
    ctx.font = fontSansSm;
    if (badge) {
      drawRoundedPanel(
        ctx,
        px,
        py,
        badgeW,
        ph,
        Math.round(4 * scale),
        meta.isDark ? 'rgba(96, 165, 250, 0.16)' : 'rgba(29, 78, 216, 0.10)',
        meta.isDark ? 'rgba(96, 165, 250, 0.42)' : 'rgba(29, 78, 216, 0.28)'
      );
      ctx.fillStyle = meta.isDark ? '#93C5FD' : '#1E40AF';
      ctx.fillText(badge.toUpperCase(), px + Math.round(7 * scale), py + ph / 2);
      px += badgeW + gap;
    }
    if (seedLabel) {
      drawRoundedPanel(
        ctx,
        px,
        py,
        seedW,
        ph,
        Math.round(4 * scale),
        meta.isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.06)',
        meta.hudBorderRgba
      );
      ctx.fillStyle = meta.hudMutedHex;
      ctx.fillText(seedLabel, px + Math.round(7 * scale), py + ph / 2);
    }
  }

  // Bottom-Left: 4-stop CVD-safe speed legend + scale label
  const stops = getSpeedRampHex(opts.theme);
  const blW = Math.round(236 * scale);
  const blH = Math.round(52 * scale);
  const blY = height - safeY - blH;
  drawRoundedPanel(ctx, safeX, blY, blW, blH, Math.round(8 * scale), meta.hudBgRgba, meta.hudBorderRgba);

  const barX = safeX + pad;
  const barY = blY + Math.round(21 * scale);
  const barW = blW - pad * 2;
  const barH = Math.round(8 * scale);
  const grad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(0.4, stops[1]);
  grad.addColorStop(0.75, stops[2]);
  grad.addColorStop(1, stops[3]);

  ctx.font = fontSansSm;
  ctx.fillStyle = meta.hudMutedHex;
  ctx.fillText(opts.scaleLabel?.trim() || 'SPEED (% OF FREE-FLOW)', barX, blY + Math.round(12 * scale));

  ctx.fillStyle = grad;
  ctx.fillRect(barX, barY, barW, barH);
  ctx.strokeStyle = meta.hudBorderRgba;
  ctx.lineWidth = 1;
  ctx.strokeRect(barX, barY, barW, barH);

  const ffKmh =
    opts.freeFlowSpeedKmh ??
    (opts.kpis ? opts.kpis.freeFlowSpeedMps * 3.6 : undefined);
  ctx.font = fontMono;
  ctx.fillStyle = meta.hudTextHex;
  const minTxt = '0%';
  const midTxt = '50%';
  const maxTxt = ffKmh && Number.isFinite(ffKmh) ? `${Math.round(ffKmh)} km/h` : '100%';
  const labelY = blY + Math.round(41 * scale);
  ctx.fillText(minTxt, barX, labelY);
  const midW = ctx.measureText(midTxt).width;
  ctx.fillText(midTxt, barX + barW / 2 - midW / 2, labelY);
  const maxW = ctx.measureText(maxTxt).width;
  ctx.fillText(maxTxt, barX + barW - maxW, labelY);

  // Bottom-Right: tabular clock, speed multiplier, SMS km/h, halted count
  const smsKmh = opts.liveSpeedKmh ?? opts.kpis?.spaceMeanSpeedKmh ?? 0;
  const halted = opts.liveHaltedCount ?? Math.round(opts.kpis?.haltedCountAvg ?? 0);
  const rate = opts.playbackRate ?? 1;
  const clockStr = formatClock(opts.clockSec ?? 0);
  const rateStr = `${rate.toFixed(rate % 1 === 0 ? 0 : 1)}x`;
  const smsStr = `${Number.isFinite(smsKmh) ? smsKmh.toFixed(1) : '0.0'} km/h`;
  const haltedStr = `${Math.max(0, Math.round(Number.isFinite(halted) ? halted : 0))}`;

  const brW = Math.round(334 * scale);
  const brH = Math.round(52 * scale);
  const brX = width - safeX - brW;
  const brY = height - safeY - brH;
  drawRoundedPanel(ctx, brX, brY, brW, brH, Math.round(8 * scale), meta.hudBgRgba, meta.hudBorderRgba);

  const col1X = brX + pad;
  const col2X = brX + Math.round(142 * scale);
  const col3X = brX + Math.round(256 * scale);

  ctx.font = fontSansSm;
  ctx.fillStyle = meta.hudMutedHex;
  ctx.fillText('SIM TIME', col1X, brY + Math.round(14 * scale));
  ctx.fillText('SPACE-MEAN', col2X, brY + Math.round(14 * scale));
  ctx.fillText('HALTED', col3X, brY + Math.round(14 * scale));

  ctx.font = fontMonoLg;
  ctx.fillStyle = meta.hudTextHex;
  ctx.fillText(`${clockStr} · ${rateStr}`, col1X, brY + Math.round(35 * scale));
  ctx.fillText(smsStr, col2X, brY + Math.round(35 * scale));
  ctx.fillText(haltedStr, col3X, brY + Math.round(35 * scale));

  ctx.restore();
}

export function compositeFrameToCanvas(
  ctx: CanvasRenderingContext2D,
  sourceCanvases: readonly HTMLCanvasElement[],
  opts: CompositeFrameOptions
): void {
  const dstW = ctx.canvas.width;
  const dstH = ctx.canvas.height;
  if (dstW <= 0 || dstH <= 0) return;

  ctx.fillStyle = THEME_META[opts.theme].backgroundHex;
  ctx.fillRect(0, 0, dstW, dstH);

  const visible = sourceCanvases.filter((c) => c.width > 0 && c.height > 0);
  const fitMode = opts.fitMode ?? 'crop-16-9';

  for (const src of visible) {
    if (fitMode === 'crop-16-9') {
      const targetAspect = dstW / dstH;
      const srcAspect = src.width / src.height;
      let sx = 0;
      let sy = 0;
      let sw = src.width;
      let sh = src.height;
      if (srcAspect > targetAspect) {
        sw = src.height * targetAspect;
        sx = (src.width - sw) / 2;
      } else if (srcAspect < targetAspect) {
        sh = src.width / targetAspect;
        sy = (src.height - sh) / 2;
      }
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dstW, dstH);
    } else {
      ctx.drawImage(src, 0, 0, src.width, src.height, 0, 0, dstW, dstH);
    }
  }

  if (opts.includeHud !== false) {
    drawBroadcastHud(ctx, dstW, dstH, opts);
  }
}

function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function mimeToExt(mimeType: string): string {
  return mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
}

export async function exportPngSnapshot(
  sourceCanvases: readonly HTMLCanvasElement[],
  opts: CompositeFrameOptions & { width?: number; height?: number },
  filename = 'sumo-lens-snapshot.png'
): Promise<Blob> {
  const fitMode = opts.fitMode ?? 'crop-16-9';
  const first = sourceCanvases.find((c) => c.width > 0 && c.height > 0);
  const width = opts.width ?? (fitMode === 'native' && first ? first.width : 1280);
  const height = opts.height ?? (fitMode === 'native' && first ? first.height : 720);

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for PNG export.');
  }

  compositeFrameToCanvas(ctx, sourceCanvases, { ...opts, fitMode });

  const blob = await new Promise<Blob>((resolve, reject) => {
    offscreen.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Failed to encode PNG snapshot blob.'));
    }, 'image/png');
  });

  const url = URL.createObjectURL(blob);
  try {
    triggerDownload(url, filename.endsWith('.png') ? filename : `${filename}.png`);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return blob;
}

export class VideoRecorderSession {
  private readonly getSourceCanvases: () => HTMLCanvasElement[];
  private readonly opts: VideoRecorderOptions;

  private ctx: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private rafId: number | null = null;
  private startTs = 0;
  private mimeType = '';
  private active = false;
  private stopping = false;
  private stopPromise: Promise<RecordedClipResult | null> | null = null;
  private resolveStop: ((res: RecordedClipResult | null) => void) | null = null;
  private rejectStop: ((err: Error) => void) | null = null;
  private cancelRequested = false;

  constructor(
    getSourceCanvases: () => HTMLCanvasElement[],
    opts: VideoRecorderOptions
  ) {
    this.getSourceCanvases = getSourceCanvases;
    this.opts = opts;
  }

  get isRecording(): boolean {
    return this.active;
  }

  start(): string {
    if (this.active) {
      throw new Error('A recording session is already active.');
    }

    const mimeType = this.opts.mimeType ?? probeVideoMimeType();
    if (!mimeType) {
      throw new Error('MediaRecorder is unavailable or supports no compatible MP4/WebM codec.');
    }

    const width = this.opts.width ?? 1280;
    const height = this.opts.height ?? 720;
    const fps = this.opts.fps ?? 30;

    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize offscreen 2D canvas for video export.');
    }
    if (typeof offscreen.captureStream !== 'function') {
      throw new Error('HTMLCanvasElement.captureStream is not supported in this browser.');
    }

    this.ctx = ctx;
    this.mimeType = mimeType;
    this.chunks = [];
    this.cancelRequested = false;
    this.stopping = false;

    this.compositeCurrentFrame();

    const stream = offscreen.captureStream(fps);
    this.stream = stream;

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: this.opts.videoBitsPerSecond ?? 6_000_000,
      });
    } catch (err) {
      this.teardown();
      throw err instanceof Error ? err : new Error(String(err));
    }

    this.recorder = recorder;
    this.active = true;
    this.startTs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      const error = new Error('Video recording failed due to a MediaRecorder error.');
      this.opts.onError?.(error);
      this.finishWithError(error);
    };

    recorder.onstop = () => {
      this.finalizeRecording();
    };

    recorder.start(250);
    this.scheduleNextFrame();
    return mimeType;
  }

  stop(): Promise<RecordedClipResult | null> {
    if (this.stopPromise) return this.stopPromise;
    if (!this.active || !this.recorder) {
      this.teardown();
      return Promise.resolve(null);
    }

    this.stopping = true;
    this.stopRaf();

    this.stopPromise = new Promise<RecordedClipResult | null>((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
    });

    try {
      if (this.recorder.state !== 'inactive') {
        this.recorder.stop();
      } else {
        this.finalizeRecording();
      }
    } catch (err) {
      this.finishWithError(err instanceof Error ? err : new Error(String(err)));
    }

    return this.stopPromise;
  }

  cancel(): void {
    this.cancelRequested = true;
    if (this.active) {
      void this.stop();
    } else {
      this.teardown();
    }
  }

  private compositeCurrentFrame(): void {
    if (!this.ctx) return;
    const dynamic = this.opts.getDynamicFrameOpts?.() ?? {};
    compositeFrameToCanvas(this.ctx, this.getSourceCanvases(), {
      ...this.opts,
      ...dynamic,
    });
  }

  private scheduleNextFrame(): void {
    this.rafId = requestAnimationFrame((now) => {
      if (!this.active || this.stopping) return;
      this.compositeCurrentFrame();
      const elapsedSec = Math.max(0, (now - this.startTs) / 1000);
      const maxCap = this.opts.maxDurationSec ?? null;
      this.opts.onProgress?.(elapsedSec, maxCap);
      if (maxCap !== null && elapsedSec >= maxCap) {
        void this.stop();
        return;
      }
      this.scheduleNextFrame();
    });
  }

  private finalizeRecording(): void {
    const durationSec = Math.max(
      0,
      ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - this.startTs) / 1000
    );
    let url: string | null = null;
    try {
      if (this.cancelRequested) {
        this.resolveStop?.(null);
        return;
      }

      const blob = new Blob(this.chunks, { type: this.mimeType });
      const ext = mimeToExt(this.mimeType);
      const baseName = this.opts.filename ?? `sumo-lens-clip.${ext}`;
      const filename = baseName.endsWith(`.${ext}`) ? baseName : `${baseName}.${ext}`;

      if (this.opts.download !== false) {
        url = URL.createObjectURL(blob);
        triggerDownload(url, filename);
      }

      const result: RecordedClipResult = {
        blob,
        mimeType: this.mimeType,
        filename,
        durationSec,
      };
      this.opts.onComplete?.(result);
      this.resolveStop?.(result);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.opts.onError?.(error);
      this.rejectStop?.(error);
    } finally {
      if (url) {
        const revokeTarget = url;
        window.setTimeout(() => URL.revokeObjectURL(revokeTarget), 1000);
      }
      this.teardown();
    }
  }

  private finishWithError(err: Error): void {
    try {
      this.rejectStop?.(err);
    } finally {
      this.teardown();
    }
  }

  private stopRaf(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private teardown(): void {
    this.stopRaf();
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during teardown
        }
      }
      this.stream = null;
    }
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onerror = null;
      this.recorder.onstop = null;
      this.recorder = null;
    }
    this.chunks = [];
    this.ctx = null;
    this.active = false;
    this.stopping = false;
    this.resolveStop = null;
    this.rejectStop = null;
    this.stopPromise = null;
  }
}
