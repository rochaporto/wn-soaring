import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewportState } from '../../contracts/basemap';
import type {
  EnsembleStat,
  QuantizedLayerGrid,
  SoaringLayer,
  TerrainElevationGrid,
} from '../../contracts/forecast';
import {
  CANONICAL_AIRFIELDS,
  DOMAIN_BOUNDS,
  DOMAIN_CENTER,
  gridCellToLatLng,
} from '../../domain/geo';
import { encodeLayerValue } from '../../domain/layers';
import { sampleIsoContourRgba } from '../../styles/palettes';
import {
  buildStage1TextureBuffer,
  createIsoContourRenderer,
  normalizeOverlayOpacity,
  PERF_MARKS,
  renderStage2CrispBuffer,
  SETTLE_DELAY_MS,
  shouldUseMultiplyBlend,
} from './isoContourRenderer';
import {
  clampZoom,
  computeViewportMetrics,
  computeVisibleTiles,
  DEFAULT_MAP_ZOOM,
  latLngToScreen,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  panViewportByPixels,
  screenToLatLng,
  toViewportState,
  zoomViewportAtCursor,
} from './viewportMath';

function makeGrid(
  layer: SoaringLayer,
  width: number,
  height: number,
  fill: (col: number, row: number) => number,
  options?: {
    stat?: EnsembleStat;
    hsurfFill?: (col: number, row: number) => number;
  },
): QuantizedLayerGrid {
  const stat = options?.stat ?? 'p50';
  const values = new Uint8Array(width * height);
  let maxByte = 0;
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const byte = fill(col, row);
      values[row * width + col] = byte;
      if (byte > maxByte) maxByte = byte;
    }
  }
  let hsurf_m: Uint16Array | undefined;
  if (options?.hsurfFill) {
    hsurf_m = new Uint16Array(width * height);
    for (let row = 0; row < height; row += 1) {
      for (let col = 0; col < width; col += 1) {
        hsurf_m[row * width + col] = options.hsurfFill(col, row);
      }
    }
  }
  return {
    layer,
    stat,
    model: 'icon-ch1',
    day: 0,
    hour: 14,
    polar: '18m',
    width,
    height,
    bounds: DOMAIN_BOUNDS,
    values,
    ...(hsurf_m ? { hsurf_m } : {}),
    maxValue: maxByte,
  };
}

function makeFakeCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  drawImageCalls: number;
  putImageDataCalls: number;
  clearRectCalls: number;
} {
  const state = {
    drawImageCalls: 0,
    putImageDataCalls: 0,
    clearRectCalls: 0,
  };
  const ctx = {
    clearRect: () => {
      state.clearRectCalls += 1;
    },
    drawImage: () => {
      state.drawImageCalls += 1;
    },
    putImageData: () => {
      state.putImageDataCalls += 1;
    },
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    save: () => {},
    restore: () => {},
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    get drawImageCalls() {
      return state.drawImageCalls;
    },
    get putImageDataCalls() {
      return state.putImageDataCalls;
    },
    get clearRectCalls() {
      return state.clearRectCalls;
    },
  };
}

describe('viewportMath — cover-scale clamping, mosaic-edge pan clamping, and zoom-to-cursor', () => {
  it('clamps zoom strictly to [7.0, 11.0] and rejects non-finite zoom', () => {
    expect(MIN_MAP_ZOOM).toBe(7.0);
    expect(MAX_MAP_ZOOM).toBe(11.0);
    expect(DEFAULT_MAP_ZOOM).toBe(7.0);
    expect(clampZoom(5.0)).toBe(7.0);
    expect(clampZoom(6.99)).toBe(7.0);
    expect(clampZoom(7.0)).toBe(7.0);
    expect(clampZoom(8.6)).toBe(8.6);
    expect(clampZoom(11.0)).toBe(11.0);
    expect(clampZoom(12.5)).toBe(11.0);
    expect(() => clampZoom(Number.NaN)).toThrow(RangeError);
    expect(() => clampZoom(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it.each([
    { label: '1280x800 desktop map stage', width: 644, height: 752 },
    { label: '1920x1080 full-width map stage', width: 1656, height: 1028 },
    { label: '3440x1440 ultra-wide display', width: 3440, height: 1440 },
    { label: '720x430 mobile landscape', width: 720, height: 430 },
    { label: '375x430 narrow mobile', width: 375, height: 430 },
  ])(
    'covers mosaic edge-to-edge with zero blank grey voids on $label across extreme zooms and centers',
    ({ width, height }) => {
      const extremeCases: ViewportState[] = [
        { centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng, zoom: 7.0, width, height },
        { centerLat: 80.0, centerLng: -170.0, zoom: 5.0, width, height },
        { centerLat: -60.0, centerLng: 170.0, zoom: 8.5, width, height },
        { centerLat: DOMAIN_BOUNDS.north + 10, centerLng: DOMAIN_BOUNDS.west - 10, zoom: 11.0, width, height },
        { centerLat: DOMAIN_BOUNDS.south - 10, centerLng: DOMAIN_BOUNDS.east + 10, zoom: 12.0, width, height },
      ];

      for (const vp of extremeCases) {
        const m = computeViewportMetrics(vp);
        expect(m.mosaicLeft).toBeLessThanOrEqual(0);
        expect(m.mosaicTop).toBeLessThanOrEqual(0);
        expect(m.mosaicLeft + m.mosaicWidth).toBeGreaterThanOrEqual(width);
        expect(m.mosaicTop + m.mosaicHeight).toBeGreaterThanOrEqual(height);
        expect(m.tilePx).toBeGreaterThanOrEqual(m.minCoverTilePx);
        expect(m.zoom).toBeGreaterThanOrEqual(MIN_MAP_ZOOM);
        expect(m.zoom).toBeLessThanOrEqual(MAX_MAP_ZOOM);
      }
    },
  );

  it('round-trips latLngToScreen <-> screenToLatLng accurately for all canonical airfields', () => {
    const metrics = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 8.5,
      width: 960,
      height: 640,
    });

    for (const af of CANONICAL_AIRFIELDS) {
      const px = latLngToScreen(af.lat, af.lng, metrics);
      const back = screenToLatLng(px.x, px.y, metrics);
      expect(back.lat).toBeCloseTo(af.lat, 5);
      expect(back.lng).toBeCloseTo(af.lng, 5);
    }
  });

  it('preserves the geographic point under the cursor when zooming in and out', () => {
    const initial: ViewportState = {
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 8.0,
      width: 960,
      height: 640,
    };
    const cursorX = 640;
    const cursorY = 240;

    const before = computeViewportMetrics(initial);
    const anchorBefore = screenToLatLng(cursorX, cursorY, before);

    const zoomedIn = zoomViewportAtCursor(initial, 9.5, cursorX, cursorY);
    expect(zoomedIn.zoom).toBeCloseTo(9.5, 6);
    const anchorAfter = screenToLatLng(cursorX, cursorY, zoomedIn);
    expect(anchorAfter.lat).toBeCloseTo(anchorBefore.lat, 4);
    expect(anchorAfter.lng).toBeCloseTo(anchorBefore.lng, 4);

    expect(zoomedIn.mosaicLeft).toBeLessThanOrEqual(0);
    expect(zoomedIn.mosaicTop).toBeLessThanOrEqual(0);
    expect(zoomedIn.mosaicLeft + zoomedIn.mosaicWidth).toBeGreaterThanOrEqual(initial.width);
    expect(zoomedIn.mosaicTop + zoomedIn.mosaicHeight).toBeGreaterThanOrEqual(initial.height);
  });

  it('clamps extreme pixel pan drags strictly to mosaic edges with zero grey voids', () => {
    const base: ViewportState = {
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 9.0,
      width: 960,
      height: 640,
    };

    for (const [dx, dy] of [
      [50000, 0],
      [-50000, 0],
      [0, 50000],
      [0, -50000],
      [50000, 50000],
      [-50000, -50000],
    ] as const) {
      const panned = panViewportByPixels(base, dx, dy);
      expect(panned.mosaicLeft).toBeLessThanOrEqual(0);
      expect(panned.mosaicTop).toBeLessThanOrEqual(0);
      expect(panned.mosaicLeft + panned.mosaicWidth).toBeGreaterThanOrEqual(base.width);
      expect(panned.mosaicTop + panned.mosaicHeight).toBeGreaterThanOrEqual(base.height);
    }

    const smallPan = panViewportByPixels(base, 100, -60);
    expect(smallPan.centerLng).toBeLessThan(base.centerLng);
    expect(smallPan.centerLat).toBeLessThan(base.centerLat);
  });

  it('computes visible slippy-map tiles covering the viewport', () => {
    const metrics = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 8.2,
      width: 800,
      height: 600,
    });
    const tiles = computeVisibleTiles(metrics);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every((t) => t.z === 8 && t.size > 0)).toBe(true);

    const minLeft = Math.min(...tiles.map((t) => t.left));
    const maxRight = Math.max(...tiles.map((t) => t.left + t.size));
    const minTop = Math.min(...tiles.map((t) => t.top));
    const maxBottom = Math.max(...tiles.map((t) => t.top + t.size));
    expect(minLeft).toBeLessThanOrEqual(0);
    expect(maxRight).toBeGreaterThanOrEqual(800);
    expect(minTop).toBeLessThanOrEqual(0);
    expect(maxBottom).toBeGreaterThanOrEqual(600);

    const vp = toViewportState(metrics);
    expect(vp).toEqual({
      centerLat: metrics.centerLat,
      centerLng: metrics.centerLng,
      zoom: metrics.zoom,
      width: 800,
      height: 600,
    });
  });

  it('elevates effective zoom and minZoom to cover scale when minCoverTilePx > 256 so first zoom-in step immediately scales the map', () => {
    for (const { width, height } of [
      { width: 1656, height: 1028 },
      { width: 3440, height: 1440 },
    ]) {
      const initial: ViewportState = {
        centerLat: DOMAIN_CENTER.lat,
        centerLng: DOMAIN_CENTER.lng,
        zoom: 7.0,
        width,
        height,
      };
      const before = computeViewportMetrics(initial);
      const expectedCoverZoom = Math.min(MAX_MAP_ZOOM, 7 + Math.log2(before.minCoverTilePx / 256));

      expect(before.minZoom).toBeCloseTo(expectedCoverZoom, 6);
      expect(before.zoom).toBeCloseTo(expectedCoverZoom, 6);
      expect(before.zoom).toBeGreaterThan(7.0);
      expect(before.zoomScale).toBeCloseTo(before.tilePx / 256, 6);

      // Stepping +0.5 from effective zoom must immediately increase tilePx (map moves on first click/wheel)
      const after = zoomViewportAtCursor(toViewportState(before), before.zoom + 0.5, width * 0.5, height * 0.5);
      expect(after.zoom).toBeCloseTo(Math.min(MAX_MAP_ZOOM, before.zoom + 0.5), 6);
      expect(after.tilePx).toBeGreaterThan(before.tilePx * 1.35);
      expect(after.zoomScale).toBeCloseTo(after.tilePx / 256, 6);
    }
  });

  it('rejects invalid viewport dimensions or non-finite coordinates', () => {
    expect(() =>
      computeViewportMetrics({
        centerLat: DOMAIN_CENTER.lat,
        centerLng: DOMAIN_CENTER.lng,
        zoom: 7,
        width: 0,
        height: 600,
      }),
    ).toThrow(RangeError);
    expect(() =>
      computeViewportMetrics({
        centerLat: Number.NaN,
        centerLng: DOMAIN_CENTER.lng,
        zoom: 7,
        width: 800,
        height: 600,
      }),
    ).toThrow(RangeError);
  });
});

describe('isoContourRenderer — 2-stage rendering, transparent cutoffs, CVD, blend, and perf marks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('enforces multiply blend in light non-satellite mode and clamps opacity to 30..95%', () => {
    expect(shouldUseMultiplyBlend('light', 'terrain', false)).toBe(true);
    expect(shouldUseMultiplyBlend('light', 'roads', false)).toBe(true);
    expect(shouldUseMultiplyBlend('light', 'satellite', false)).toBe(false);
    expect(shouldUseMultiplyBlend('dark', 'terrain', false)).toBe(false);
    expect(shouldUseMultiplyBlend('light', 'terrain', true)).toBe(false);

    expect(normalizeOverlayOpacity(10)).toBeCloseTo(0.3, 4);
    expect(normalizeOverlayOpacity(30)).toBeCloseTo(0.3, 4);
    expect(normalizeOverlayOpacity(78)).toBeCloseTo(0.78, 4);
    expect(normalizeOverlayOpacity(95)).toBeCloseTo(0.95, 4);
    expect(normalizeOverlayOpacity(120)).toBeCloseTo(0.95, 4);
    expect(() => normalizeOverlayOpacity(Number.NaN)).toThrow(RangeError);
  });

  it.each([
    { layer: 'wstar' as const, stat: 'p50' as const, belowVal: 0.45, aboveVal: 2.2 },
    { layer: 'pfd' as const, stat: 'p50' as const, belowVal: 75, aboveVal: 420 },
    { layer: 'xc' as const, stat: 'p50' as const, belowVal: 39, aboveVal: 95 },
    { layer: 'wstar' as const, stat: 'spread' as const, belowVal: 0.2, aboveVal: 1.2 },
    { layer: 'pfd' as const, stat: 'spread' as const, belowVal: 35, aboveVal: 180 },
    { layer: 'hcrit' as const, stat: 'spread' as const, belowVal: 125, aboveVal: 650 },
    { layer: 'xc' as const, stat: 'spread' as const, belowVal: 9, aboveVal: 40 },
  ])(
    'produces transparent cutout pixels (alpha === 0) below cutoff and opaque color above for $layer ($stat)',
    ({ layer, stat, belowVal, aboveVal }) => {
      const belowByte = encodeLayerValue(layer, belowVal, stat);
      const aboveByte = encodeLayerValue(layer, aboveVal, stat);

      const grid = makeGrid(
        layer,
        20,
        16,
        (col) => (col < 10 ? belowByte : aboveByte),
        { stat },
      );

      // Stage 1 texture buffer
      const tex = buildStage1TextureBuffer(grid);
      expect(tex[(8 * 20 + 2) * 4 + 3]).toBe(0);
      expect(tex[(8 * 20 + 17) * 4 + 3]).toBe(255);

      // Stage 2 crisp 1:1 viewport pass
      const metrics = computeViewportMetrics({
        centerLat: DOMAIN_CENTER.lat,
        centerLng: DOMAIN_CENTER.lng,
        zoom: 7.0,
        width: 100,
        height: 80,
      });
      const crisp = renderStage2CrispBuffer(grid, metrics);
      // Left side (well inside col < 10) must be transparent
      expect(crisp[(40 * 100 + 15) * 4 + 3]).toBe(0);
      // Right side (well inside col >= 10) must be opaque
      expect(crisp[(40 * 100 + 85) * 4 + 3]).toBe(255);
    },
  );

  it('outputs transparent cutout pixels (alpha === 0) for hcrit where hcrit_msl - hsurf_m < 300 m using paired hsurf_m grid and fallback terrainGrid', () => {
    // High terrain (2,500 m) with Hcrit MSL = 2,750 m -> 250 m AGL (< 300 m -> transparent!)
    // Low valley (500 m) with Hcrit MSL = 2,750 m -> 2,250 m AGL (>= 300 m -> opaque!)
    const hcritByte = encodeLayerValue('hcrit', 2750, 'p50');
    const pairedGrid = makeGrid(
      'hcrit',
      20,
      16,
      () => hcritByte,
      {
        hsurfFill: (col) => (col < 10 ? 2500 : 500),
      },
    );

    const metrics = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 7.0,
      width: 100,
      height: 80,
    });

    // Paired grid hsurf_m
    const stage1 = buildStage1TextureBuffer(pairedGrid);
    expect(stage1[(8 * 20 + 2) * 4 + 3]).toBe(0);
    expect(stage1[(8 * 20 + 17) * 4 + 3]).toBe(255);

    const stage2 = renderStage2CrispBuffer(pairedGrid, metrics);
    expect(stage2[(40 * 100 + 15) * 4 + 3]).toBe(0);
    expect(stage2[(40 * 100 + 85) * 4 + 3]).toBe(255);

    // Fallback terrainGrid when grid.hsurf_m is absent
    const unpairedGrid = makeGrid('hcrit', 20, 16, () => hcritByte);
    const terrainGrid: TerrainElevationGrid = {
      width: 20,
      height: 16,
      bounds: DOMAIN_BOUNDS,
      hsurf_m: pairedGrid.hsurf_m!,
    };
    const stage2Fallback = renderStage2CrispBuffer(unpairedGrid, metrics, { terrainGrid });
    expect(stage2Fallback[(40 * 100 + 15) * 4 + 3]).toBe(0);
    expect(stage2Fallback[(40 * 100 + 85) * 4 + 3]).toBe(255);
  });

  it('matches sampleIsoContourRgba across zoom levels and supports CVD-safe palettes', () => {
    // Horizontal linear ramp from byte 40 to 200 on PFD
    const grid = makeGrid('pfd', 40, 32, (col) => Math.round(40 + (col / 39) * 160));
    const metricsZ7 = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 7.0,
      width: 120,
      height: 96,
    });
    const metricsZ10 = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 10.0,
      width: 120,
      height: 96,
    });

    const stdBuf = renderStage2CrispBuffer(grid, metricsZ7, { cvd: false });
    const cvdBuf = renderStage2CrispBuffer(grid, metricsZ7, { cvd: true });
    // Center pixel must differ between standard SkySight and CVD-safe palette
    const midIdx = (48 * 120 + 60) * 4;
    expect(stdBuf[midIdx + 3]).toBe(255);
    expect(cvdBuf[midIdx + 3]).toBe(255);
    const stdRgb = [stdBuf[midIdx], stdBuf[midIdx + 1], stdBuf[midIdx + 2]];
    const cvdRgb = [cvdBuf[midIdx], cvdBuf[midIdx + 1], cvdBuf[midIdx + 2]];
    expect(stdRgb).not.toEqual(cvdRgb);

    // Exact parity check on uniform scalar field against sampleIsoContourRgba
    const uniformByte = encodeLayerValue('wstar', 2.95, 'p50');
    const uniformGrid = makeGrid('wstar', 10, 8, () => uniformByte);
    const crispZ10 = renderStage2CrispBuffer(uniformGrid, metricsZ10, { cvd: false });
    const expected = sampleIsoContourRgba('wstar', uniformByte, {
      stat: 'p50',
      cvd: false,
      zoomScale: metricsZ10.zoomScale,
      opacity: 1,
    });
    expect([crispZ10[midIdx], crispZ10[midIdx + 1], crispZ10[midIdx + 2], crispZ10[midIdx + 3]]).toEqual(
      expected,
    );
  });

  it('narrows iso-contour band transition proportionally to 1 / zoom for crisp edges at high zoom', () => {
    // Center a smooth PFD gradient directly on the 300 km (byte 60) band boundary at cell (10, 5)
    const grid = makeGrid('pfd', 20, 10, (col) =>
      Math.min(255, Math.max(16, 60 + (col - 10) * 12)),
    );
    const boundaryCenter = gridCellToLatLng(10, 5, 20, 10, DOMAIN_BOUNDS);
    const mLow = computeViewportMetrics({
      centerLat: boundaryCenter.lat,
      centerLng: boundaryCenter.lng,
      zoom: 7.0,
      width: 240,
      height: 40,
    });
    const mHigh = computeViewportMetrics({
      centerLat: boundaryCenter.lat,
      centerLng: boundaryCenter.lng,
      zoom: 10.0,
      width: 240,
      height: 40,
    });

    const bufLow = renderStage2CrispBuffer(grid, mLow, { cvd: false });
    const bufHigh = renderStage2CrispBuffer(grid, mHigh, { cvd: false });

    // Count pixels on the center row whose RGB differs from the flat left/right band colors (i.e. blended edge pixels).
    // At z=10 (8x spatial scale), 1/zoom edge narrowing keeps physical transition width bounded (~crisp edge, not 8x blur).
    const countEdgePixels = (buf: Uint8ClampedArray) => {
      const rowOff = 20 * 240 * 4;
      const leftRgb = `${buf[rowOff]},${buf[rowOff + 1]},${buf[rowOff + 2]}`;
      const rightOff = rowOff + 239 * 4;
      const rightRgb = `${buf[rightOff]},${buf[rightOff + 1]},${buf[rightOff + 2]}`;
      expect(leftRgb).not.toBe(rightRgb);
      let blended = 0;
      for (let x = 0; x < 240; x += 1) {
        const p = rowOff + x * 4;
        const rgb = `${buf[p]},${buf[p + 1]},${buf[p + 2]}`;
        if (rgb !== leftRgb && rgb !== rightRgb) {
          blended += 1;
        }
      }
      return blended;
    };

    const lowEdgePx = countEdgePixels(bufLow);
    const highEdgePx = countEdgePixels(bufHigh);
    expect(lowEdgePx).toBeGreaterThan(0);
    // Without 1/zoom narrowing, highEdgePx would inflate ~8x; with 1/zoom it stays nearly constant in screen pixels.
    expect(highEdgePx).toBeLessThanOrEqual(lowEdgePx + 4);
  });

  it('caches Stage 1 texture across pan/zoom frames, emits performance marks, and settles in <= 90 ms', () => {
    vi.useFakeTimers();
    const markSpy = vi.spyOn(performance, 'mark');
    const fake = makeFakeCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fake.ctx);
    const renderer = createIsoContourRenderer();

    const grid = makeGrid('pfd', 120, 90, (col, row) => Math.min(255, 20 + col + row));
    const m1 = computeViewportMetrics({
      centerLat: DOMAIN_CENTER.lat,
      centerLng: DOMAIN_CENTER.lng,
      zoom: 7.5,
      width: 640,
      height: 480,
    });
    const m2 = zoomViewportAtCursor(toViewportState(m1), 9.0, 320, 240);

    // Frame 1 (interactive pan/zoom): builds Stage 1 texture once, blits via drawImage, emits wf2:pan-frame
    expect(renderer.renderFrame(fake.ctx, grid, m1, { interactive: true, cvd: false })).toBe('stage1-blit');
    expect(renderer.getTextureBuildCount()).toBe(1);
    expect(fake.drawImageCalls).toBe(1);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.PAN_FRAME);

    // Frame 2 (interactive zoom): reuses cached Stage 1 texture (buildCount stays 1!)
    expect(renderer.renderFrame(fake.ctx, grid, m2, { interactive: true, cvd: false })).toBe('stage1-blit');
    expect(renderer.getTextureBuildCount()).toBe(1);
    expect(fake.drawImageCalls).toBe(2);

    // Debounced settle fires once after SETTLE_DELAY_MS
    let settled = 0;
    renderer.scheduleSettle(() => {
      settled += 1;
      renderer.renderFrame(fake.ctx, grid, m2, { interactive: false, cvd: false });
    });
    renderer.scheduleSettle(() => {
      settled += 1;
      renderer.renderFrame(fake.ctx, grid, m2, { interactive: false, cvd: false });
    });
    vi.advanceTimersByTime(SETTLE_DELAY_MS - 1);
    expect(settled).toBe(0);
    vi.advanceTimersByTime(1);
    expect(settled).toBe(1);
    expect(renderer.getLastStage()).toBe('stage2-crisp');
    expect(renderer.getStage2PassCount()).toBe(1);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_START);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_END);

    // Switching CVD palette invalidates Stage 1 cache on next interactive frame
    renderer.renderFrame(fake.ctx, grid, m2, { interactive: true, cvd: true });
    expect(renderer.getTextureBuildCount()).toBe(2);

    // Real-time settle performance check (must be <= 90 ms for a 640x480 viewport)
    vi.useRealTimers();
    const t0 = performance.now();
    renderStage2CrispBuffer(grid, m2, { cvd: false });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(90);

    renderer.dispose();
  });
});
