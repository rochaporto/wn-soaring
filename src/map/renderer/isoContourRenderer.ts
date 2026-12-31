import type { BasemapStyle } from '../../contracts/basemap';
import type {
  QuantizedLayerGrid,
  TerrainElevationGrid,
  ThemeMode,
} from '../../contracts/forecast';
import { LAYER_QUANTIZATION, scaleForLayer } from '../../domain/layers';
import {
  clampOverlayOpacity,
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
} from '../../state/storage';
import { getLayerPalette } from '../../styles/palettes';
import { latLngToScreen, type ViewportMetrics } from './viewportMath';

export const SETTLE_DELAY_MS = 90;
export const PERF_MARK_PAN_FRAME = 'wf2:pan-frame';
export const PERF_MARK_CONTOUR_SETTLE_START = 'wf2:contour-settle-start';
export const PERF_MARK_CONTOUR_SETTLE_END = 'wf2:contour-settle-end';
export const PERF_MEASURE_CONTOUR_SETTLE = 'wf2:contour-settle';
export const OVERLAY_OPACITY_MIN_PERCENT = OVERLAY_OPACITY_MIN;
export const OVERLAY_OPACITY_MAX_PERCENT = OVERLAY_OPACITY_MAX;

export type RenderStage = 'empty' | 'stage1-blit' | 'stage2-crisp';

export interface IsoContourRenderOptions {
  readonly cvd?: boolean;
  readonly terrainGrid?: TerrainElevationGrid | null;
  readonly isEmptyScenario?: boolean;
  readonly alpha?: number;
}

export interface IsoContourFrameOptions extends IsoContourRenderOptions {
  readonly interactive: boolean;
}

export interface IsoContourRenderer {
  renderFrame(
    ctx: CanvasRenderingContext2D,
    grid: QuantizedLayerGrid | null,
    metrics: ViewportMetrics,
    options: IsoContourFrameOptions,
  ): RenderStage;
  scheduleSettle(onSettle: () => void, delayMs?: number): void;
  cancelPendingSettle(): void;
  getLastStage(): RenderStage;
  getTextureBuildCount(): number;
  getStage2PassCount(): number;
  dispose(): void;
}

interface ResolvedHsurf {
  readonly data: Uint16Array;
  readonly width: number;
  readonly height: number;
  readonly sameDimensions: boolean;
}

interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function safePerfMark(name: string): void {
  try {
    if (
      typeof globalThis.performance !== 'undefined' &&
      typeof globalThis.performance.mark === 'function'
    ) {
      globalThis.performance.mark(name);
    }
  } catch {
    // Ignore performance API restrictions in constrained environments.
  }
}

function safePerfMeasure(name: string, startMark: string, endMark: string): void {
  try {
    if (
      typeof globalThis.performance !== 'undefined' &&
      typeof globalThis.performance.measure === 'function'
    ) {
      globalThis.performance.measure(name, startMark, endMark);
    }
  } catch {
    // Ignore measure failures if marks were cleared externally.
  }
}

function validateGrid(grid: QuantizedLayerGrid): void {
  if (!Number.isInteger(grid.width) || !Number.isInteger(grid.height) || grid.width <= 0 || grid.height <= 0) {
    throw new RangeError(`Invalid QuantizedLayerGrid dimensions: ${String(grid.width)}x${String(grid.height)}`);
  }
  const expected = grid.width * grid.height;
  if (grid.values.length < expected) {
    throw new RangeError(
      `QuantizedLayerGrid values length (${grid.values.length}) is smaller than ${expected}`,
    );
  }
}

function resolveAlphaByte(alpha?: number): number {
  if (alpha === undefined) return 255;
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 255) {
    throw new RangeError(`Expected pixel alpha in [0, 255], got ${String(alpha)}`);
  }
  return Math.round(alpha);
}

function resolveHsurf(
  grid: QuantizedLayerGrid,
  terrainGrid?: TerrainElevationGrid | null,
): ResolvedHsurf | null {
  const expected = grid.width * grid.height;
  if (grid.hsurf_m && grid.hsurf_m.length >= expected) {
    return {
      data: grid.hsurf_m,
      width: grid.width,
      height: grid.height,
      sameDimensions: true,
    };
  }
  if (terrainGrid && terrainGrid.width > 0 && terrainGrid.height > 0) {
    const tExpected = terrainGrid.width * terrainGrid.height;
    if (terrainGrid.hsurf_m.length >= tExpected) {
      return {
        data: terrainGrid.hsurf_m,
        width: terrainGrid.width,
        height: terrainGrid.height,
        sameDimensions: terrainGrid.width === grid.width && terrainGrid.height === grid.height,
      };
    }
  }
  return null;
}

function computeGridScreenRect(grid: QuantizedLayerGrid, metrics: ViewportMetrics): ScreenRect {
  const b = grid.bounds;
  const mb = metrics.bounds;
  if (
    b.west === mb.west &&
    b.east === mb.east &&
    b.north === mb.north &&
    b.south === mb.south
  ) {
    return {
      left: metrics.mosaicLeft,
      top: metrics.mosaicTop,
      width: metrics.mosaicWidth,
      height: metrics.mosaicHeight,
    };
  }
  const nw = latLngToScreen(b.north, b.west, metrics);
  const se = latLngToScreen(b.south, b.east, metrics);
  return {
    left: nw.x,
    top: nw.y,
    width: se.x - nw.x,
    height: se.y - nw.y,
  };
}

export function shouldUseMultiplyBlend(
  theme: ThemeMode,
  basemapStyle: BasemapStyle,
  isEmptyScenario = false,
): boolean {
  return theme === 'light' && basemapStyle !== 'satellite' && !isEmptyScenario;
}

export function normalizeOverlayOpacity(opacityPercent: number): number {
  if (typeof opacityPercent !== 'number' || !Number.isFinite(opacityPercent)) {
    throw new RangeError(`Expected finite overlayOpacity percent, got ${String(opacityPercent)}`);
  }
  return clampOverlayOpacity(opacityPercent) / 100;
}

/**
 * Stage 1 texture builder: converts a quantized uint8 layer grid into an RGBA
 * buffer (grid.width * grid.height * 4) suitable for < 1 ms GPU drawImage blits
 * during active wheel zoom and drag pan.
 */
export function buildStage1TextureBuffer(
  grid: QuantizedLayerGrid,
  options: IsoContourRenderOptions = {},
  targetBuffer?: Uint8ClampedArray,
): Uint8ClampedArray {
  validateGrid(grid);
  const totalCells = grid.width * grid.height;
  const byteLen = totalCells * 4;
  const out =
    targetBuffer && targetBuffer.length === byteLen
      ? targetBuffer
      : new Uint8ClampedArray(byteLen);

  if (options.isEmptyScenario) {
    out.fill(0);
    return out;
  }

  const outAlpha = resolveAlphaByte(options.alpha);
  const palette = getLayerPalette(grid.layer, {
    stat: grid.stat,
    cvd: Boolean(options.cvd),
  });
  const lut = palette.lut;
  const cutoffByte = palette.cutoffByte;
  const values = grid.values;

  const isHcritAgl = grid.layer === 'hcrit' && grid.stat !== 'spread';
  const hsurf = isHcritAgl ? resolveHsurf(grid, options.terrainGrid) : null;
  const hcritScale = isHcritAgl ? scaleForLayer('hcrit', grid.stat) : 0;
  const hcritCutoffM = LAYER_QUANTIZATION.hcrit.cutoff;

  for (let i = 0; i < totalCells; i += 1) {
    const ptr = i * 4;
    const byte = values[i]!;
    if (byte < cutoffByte) {
      out[ptr] = 0;
      out[ptr + 1] = 0;
      out[ptr + 2] = 0;
      out[ptr + 3] = 0;
      continue;
    }

    if (isHcritAgl && hsurf !== null) {
      let hsurfM: number;
      if (hsurf.sameDimensions) {
        hsurfM = hsurf.data[i]!;
      } else {
        const col = i % grid.width;
        const row = (i - col) / grid.width;
        const tCol = Math.min(hsurf.width - 1, Math.floor((col / grid.width) * hsurf.width));
        const tRow = Math.min(hsurf.height - 1, Math.floor((row / grid.height) * hsurf.height));
        hsurfM = hsurf.data[tRow * hsurf.width + tCol]!;
      }
      if (byte * hcritScale - hsurfM < hcritCutoffM) {
        out[ptr] = 0;
        out[ptr + 1] = 0;
        out[ptr + 2] = 0;
        out[ptr + 3] = 0;
        continue;
      }
    }

    const lutOffset = byte * 4;
    const lutAlpha = lut[lutOffset + 3]!;
    if (lutAlpha === 0) {
      out[ptr] = 0;
      out[ptr + 1] = 0;
      out[ptr + 2] = 0;
      out[ptr + 3] = 0;
    } else {
      out[ptr] = lut[lutOffset]!;
      out[ptr + 1] = lut[lutOffset + 1]!;
      out[ptr + 2] = lut[lutOffset + 2]!;
      out[ptr + 3] = outAlpha;
    }
  }

  return out;
}

/**
 * Stage 2 crisp 1:1 scalar-bilinear iso-contour pass.
 * Interpolates the quantized scalar field (and paired hsurf_m terrain grid for hcrit)
 * at native viewport pixel resolution with zoom-adaptive (1 / zoom, ~1.5 px) smoothstep
 * band edges and exact transparent cutouts.
 */
export function renderStage2CrispBuffer(
  grid: QuantizedLayerGrid,
  metrics: ViewportMetrics,
  options: IsoContourRenderOptions = {},
  targetBuffer?: Uint8ClampedArray,
): Uint8ClampedArray {
  validateGrid(grid);
  const w = Math.max(1, Math.round(metrics.width));
  const h = Math.max(1, Math.round(metrics.height));
  const byteLen = w * h * 4;
  const out =
    targetBuffer && targetBuffer.length === byteLen
      ? targetBuffer
      : new Uint8ClampedArray(byteLen);

  safePerfMark(PERF_MARK_CONTOUR_SETTLE_START);
  try {
    out.fill(0);
    if (options.isEmptyScenario) {
      return out;
    }

    const outAlpha = resolveAlphaByte(options.alpha);
    const rect = computeGridScreenRect(grid, metrics);
    if (rect.width <= 0 || rect.height <= 0) {
      return out;
    }

    const palette = getLayerPalette(grid.layer, {
      stat: grid.stat,
      cvd: Boolean(options.cvd),
    });
    const stops = palette.stops;
    const stopCount = stops.length;
    const stopMinBytes = new Float64Array(stopCount);
    const stopR = new Uint8Array(stopCount);
    const stopG = new Uint8Array(stopCount);
    const stopB = new Uint8Array(stopCount);
    for (let s = 0; s < stopCount; s += 1) {
      const stop = stops[s]!;
      stopMinBytes[s] = stop.minByte;
      stopR[s] = stop.rgba[0];
      stopG[s] = stop.rgba[1];
      stopB[s] = stop.rgba[2];
    }

    const cutoffByte = palette.cutoffByte;
    const scale = scaleForLayer(grid.layer, grid.stat);
    const isHcritAgl = grid.layer === 'hcrit' && grid.stat !== 'spread';
    const hcritCutoffM = LAYER_QUANTIZATION.hcrit.cutoff;
    const hsurf = isHcritAgl ? resolveHsurf(grid, options.terrainGrid) : null;

    const invZ = metrics.zoomScale > 1 ? 1 / metrics.zoomScale : 1;
    const edgeStart = 1 - 0.14 * invZ;
    const invEdgeSpan = 1 / (1 - edgeStart);

    const gw = grid.width;
    const gh = grid.height;
    const gwMax = gw - 1;
    const ghMax = gh - 1;
    const invRectW = gw / rect.width;
    const invRectH = gh / rect.height;
    const values = grid.values;

    const hsurfData = hsurf?.data ?? null;
    const hsurfSame = hsurf?.sameDimensions ?? false;
    const hsurfW = hsurf?.width ?? 0;
    const hsurfH = hsurf?.height ?? 0;
    const hsurfInvRectW = hsurfW / rect.width;
    const hsurfInvRectH = hsurfH / rect.height;
    const hsurfWMax = hsurfW - 1;
    const hsurfHMax = hsurfH - 1;

    const lastStopIdx = stopCount - 1;

    for (let py = 0; py < h; py += 1) {
      const rawGy = (py + 0.5 - rect.top) * invRectH - 0.5;
      if (rawGy < -0.5 || rawGy > gh - 0.5) continue;

      const gy = rawGy < 0 ? 0 : rawGy > ghMax ? ghMax : rawGy;
      const y0 = gy | 0;
      const y1 = y0 < ghMax ? y0 + 1 : y0;
      const fy = gy - y0;
      const row0 = y0 * gw;
      const row1 = y1 * gw;

      let hRow0 = 0;
      let hRow1 = 0;
      let hFy = 0;
      if (hsurfData !== null && !hsurfSame) {
        const rawHy = (py + 0.5 - rect.top) * hsurfInvRectH - 0.5;
        const hy = rawHy < 0 ? 0 : rawHy > hsurfHMax ? hsurfHMax : rawHy;
        const hy0 = hy | 0;
        const hy1 = hy0 < hsurfHMax ? hy0 + 1 : hy0;
        hFy = hy - hy0;
        hRow0 = hy0 * hsurfW;
        hRow1 = hy1 * hsurfW;
      }

      const outRowOffset = py * w * 4;

      for (let px = 0; px < w; px += 1) {
        const rawGx = (px + 0.5 - rect.left) * invRectW - 0.5;
        if (rawGx < -0.5 || rawGx > gw - 0.5) continue;

        const gx = rawGx < 0 ? 0 : rawGx > gwMax ? gwMax : rawGx;
        const x0 = gx | 0;
        const x1 = x0 < gwMax ? x0 + 1 : x0;
        const fx = gx - x0;

        const i00 = row0 + x0;
        const i10 = row0 + x1;
        const i01 = row1 + x0;
        const i11 = row1 + x1;

        const v00 = values[i00]!;
        const v10 = values[i10]!;
        const v01 = values[i01]!;
        const v11 = values[i11]!;

        const vTop = v00 + (v10 - v00) * fx;
        const vBot = v01 + (v11 - v01) * fx;
        const scalarByte = vTop + (vBot - vTop) * fy;

        if (scalarByte < cutoffByte) {
          continue;
        }

        if (isHcritAgl) {
          let hsurfM = 0;
          if (hsurfData !== null) {
            if (hsurfSame) {
              const h00 = hsurfData[i00]!;
              const h10 = hsurfData[i10]!;
              const h01 = hsurfData[i01]!;
              const h11 = hsurfData[i11]!;
              const hTop = h00 + (h10 - h00) * fx;
              const hBot = h01 + (h11 - h01) * fx;
              hsurfM = hTop + (hBot - hTop) * fy;
            } else {
              const rawHx = (px + 0.5 - rect.left) * hsurfInvRectW - 0.5;
              const hx = rawHx < 0 ? 0 : rawHx > hsurfWMax ? hsurfWMax : rawHx;
              const hx0 = hx | 0;
              const hx1 = hx0 < hsurfWMax ? hx0 + 1 : hx0;
              const hFx = hx - hx0;
              const h00 = hsurfData[hRow0 + hx0]!;
              const h10 = hsurfData[hRow0 + hx1]!;
              const h01 = hsurfData[hRow1 + hx0]!;
              const h11 = hsurfData[hRow1 + hx1]!;
              const hTop = h00 + (h10 - h00) * hFx;
              const hBot = h01 + (h11 - h01) * hFx;
              hsurfM = hTop + (hBot - hTop) * hFy;
            }
          }
          if (scalarByte * scale - hsurfM < hcritCutoffM) {
            continue;
          }
        }

        let bandIdx = 1;
        for (let s = lastStopIdx; s >= 1; s -= 1) {
          if (scalarByte >= stopMinBytes[s]!) {
            bandIdx = s;
            break;
          }
        }

        const ptr = outRowOffset + px * 4;
        if (bandIdx === lastStopIdx) {
          out[ptr] = stopR[bandIdx]!;
          out[ptr + 1] = stopG[bandIdx]!;
          out[ptr + 2] = stopB[bandIdx]!;
          out[ptr + 3] = outAlpha;
          continue;
        }

        const currMin = stopMinBytes[bandIdx]!;
        const nextMin = stopMinBytes[bandIdx + 1]!;
        const span = nextMin - currMin;
        const frac = span > 0 ? (scalarByte - currMin) / span : 0;

        if (frac <= edgeStart) {
          out[ptr] = stopR[bandIdx]!;
          out[ptr + 1] = stopG[bandIdx]!;
          out[ptr + 2] = stopB[bandIdx]!;
          out[ptr + 3] = outAlpha;
        } else {
          const rawU = (frac - edgeStart) * invEdgeSpan;
          const u = rawU > 1 ? 1 : rawU < 0 ? 0 : rawU;
          const smooth = u * u * (3 - 2 * u);
          const r0 = stopR[bandIdx]!;
          const g0 = stopG[bandIdx]!;
          const b0 = stopB[bandIdx]!;
          out[ptr] = Math.round(r0 + (stopR[bandIdx + 1]! - r0) * smooth);
          out[ptr + 1] = Math.round(g0 + (stopG[bandIdx + 1]! - g0) * smooth);
          out[ptr + 2] = Math.round(b0 + (stopB[bandIdx + 1]! - b0) * smooth);
          out[ptr + 3] = outAlpha;
        }
      }
    }

    return out;
  } finally {
    safePerfMark(PERF_MARK_CONTOUR_SETTLE_END);
    safePerfMeasure(
      PERF_MEASURE_CONTOUR_SETTLE,
      PERF_MARK_CONTOUR_SETTLE_START,
      PERF_MARK_CONTOUR_SETTLE_END,
    );
  }
}

interface OffscreenSurface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  imageData: ImageData | null;
}

function createOffscreenSurface(width: number, height: number): OffscreenSurface | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  let imageData: ImageData | null = null;
  if (ctx && typeof ctx.createImageData === 'function') {
    try {
      imageData = ctx.createImageData(width, height);
    } catch {
      imageData = null;
    }
  }
  return { canvas, ctx, imageData };
}

function ensureOffscreenSurface(
  existing: OffscreenSurface | null,
  width: number,
  height: number,
): OffscreenSurface | null {
  if (existing && existing.canvas.width === width && existing.canvas.height === height) {
    return existing;
  }
  return createOffscreenSurface(width, height);
}

export function createIsoContourRenderer(): IsoContourRenderer {
  let stage1Surface: OffscreenSurface | null = null;
  let stage1Buffer: Uint8ClampedArray | null = null;
  let stage1GridRef: QuantizedLayerGrid | null = null;
  let stage1TerrainRef: TerrainElevationGrid | null = null;
  let stage1Cvd = false;
  let stage1Empty = false;

  let stage2Surface: OffscreenSurface | null = null;
  let stage2Buffer: Uint8ClampedArray | null = null;

  let lastStage: RenderStage = 'empty';
  let textureBuildCount = 0;
  let stage2PassCount = 0;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function ensureStage1Texture(
    grid: QuantizedLayerGrid,
    options: IsoContourRenderOptions,
  ): void {
    const cvd = Boolean(options.cvd);
    const isEmpty = Boolean(options.isEmptyScenario);
    const terrainRef = options.terrainGrid ?? null;

    const cacheHit =
      stage1Buffer !== null &&
      stage1GridRef === grid &&
      stage1TerrainRef === terrainRef &&
      stage1Cvd === cvd &&
      stage1Empty === isEmpty;

    if (cacheHit) {
      return;
    }

    stage1Surface = ensureOffscreenSurface(stage1Surface, grid.width, grid.height);
    const targetBuf = stage1Surface?.imageData?.data ?? stage1Buffer ?? undefined;
    stage1Buffer = buildStage1TextureBuffer(grid, options, targetBuf);

    if (stage1Surface?.ctx && stage1Surface.imageData) {
      if (stage1Surface.imageData.data !== stage1Buffer) {
        stage1Surface.imageData.data.set(stage1Buffer);
      }
      stage1Surface.ctx.putImageData(stage1Surface.imageData, 0, 0);
    }

    stage1GridRef = grid;
    stage1TerrainRef = terrainRef;
    stage1Cvd = cvd;
    stage1Empty = isEmpty;
    textureBuildCount += 1;
  }

  function renderFrame(
    ctx: CanvasRenderingContext2D,
    grid: QuantizedLayerGrid | null,
    metrics: ViewportMetrics,
    options: IsoContourFrameOptions,
  ): RenderStage {
    if (disposed) return 'empty';
    const w = Math.max(1, Math.round(metrics.width));
    const h = Math.max(1, Math.round(metrics.height));

    ctx.clearRect(0, 0, w, h);

    if (grid === null) {
      lastStage = 'empty';
      return lastStage;
    }

    if (options.interactive) {
      ensureStage1Texture(grid, options);
      const rect = computeGridScreenRect(grid, metrics);
      if (stage1Surface && stage1Surface.ctx) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(stage1Surface.canvas, rect.left, rect.top, rect.width, rect.height);
        ctx.restore();
      }
      safePerfMark(PERF_MARK_PAN_FRAME);
      lastStage = 'stage1-blit';
      return lastStage;
    }

    stage2Surface = ensureOffscreenSurface(stage2Surface, w, h);
    const targetBuf = stage2Surface?.imageData?.data ?? stage2Buffer ?? undefined;
    stage2Buffer = renderStage2CrispBuffer(grid, metrics, options, targetBuf);
    stage2PassCount += 1;

    if (stage2Surface?.ctx && stage2Surface.imageData) {
      if (stage2Surface.imageData.data !== stage2Buffer) {
        stage2Surface.imageData.data.set(stage2Buffer);
      }
      stage2Surface.ctx.putImageData(stage2Surface.imageData, 0, 0);
      ctx.drawImage(stage2Surface.canvas, 0, 0, w, h);
    } else if (typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function') {
      const img = ctx.createImageData(w, h);
      img.data.set(stage2Buffer);
      ctx.putImageData(img, 0, 0);
    }

    lastStage = 'stage2-crisp';
    return lastStage;
  }

  function cancelPendingSettle(): void {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  }

  function scheduleSettle(onSettle: () => void, delayMs = SETTLE_DELAY_MS): void {
    if (disposed) return;
    cancelPendingSettle();
    const clampedDelay = Math.max(0, Math.round(delayMs));
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (!disposed) {
        onSettle();
      }
    }, clampedDelay);
  }

  function dispose(): void {
    disposed = true;
    cancelPendingSettle();
    stage1Surface = null;
    stage1Buffer = null;
    stage1GridRef = null;
    stage1TerrainRef = null;
    stage2Surface = null;
    stage2Buffer = null;
  }

  return {
    renderFrame,
    scheduleSettle,
    cancelPendingSettle,
    getLastStage: () => lastStage,
    getTextureBuildCount: () => textureBuildCount,
    getStage2PassCount: () => stage2PassCount,
    dispose,
  };
}
