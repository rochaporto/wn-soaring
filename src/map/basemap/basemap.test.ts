import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALPINE_BORDERS,
  ALPINE_CITIES,
  ALPINE_LAKES,
  createAlpineReliefSvgDataUri,
  DEFAULT_RELIEF_HEIGHT,
  DEFAULT_RELIEF_WIDTH,
  generateAlpineReliefAsset,
  getAlpineReliefAsset,
  ICON_CH_OUTLINE_BOUNDS,
  RELIEF_DOMAIN_BOUNDS,
  RELIEF_TILE_EXTENT,
  sampleAlpineSurface,
} from '../../assets/alpine-relief';
import type { BasemapLayoutConfig, ViewportState } from '../../contracts/basemap';
import { readWf2Env } from '../../contracts/env';
import { getStaticTerrainGrid } from '../../data/grids';
import {
  CANONICAL_AIRFIELDS,
  DOMAIN_BOUNDS,
  DOMAIN_CENTER,
  DOMAIN_TILE_BOUNDS,
  DOMAIN_TILE_Z,
  latLngToGridCell,
  latLngToGridUV,
} from '../../domain/geo';
import {
  BasemapConfigError,
  computeViewportMetrics,
  createBasemapProvider,
  DEFAULT_BASEMAP_ENV,
  DEFAULT_BASEMAP_LAYOUT_CONFIG,
  DEFAULT_MAP_FEATURE_OVERLAY_OPTIONS,
  drawMapFeatureOverlays,
  getReliefVisualAdaptation,
  GoogleMapsBasemapProvider,
  latLngToViewportPx,
  OfflineReliefBasemapProvider,
  OsmBasemapProvider,
  overlayOptionsFromLayoutConfig,
  validateBasemapLayoutConfig,
  viewportPxToLatLng,
} from './index';

interface RecordedCall {
  readonly op: string;
  readonly args: readonly unknown[];
}

interface FakeCanvasContextResult {
  readonly ctx: CanvasRenderingContext2D;
  readonly calls: RecordedCall[];
  readonly lastState: () => {
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    font: string;
    filter: string;
    lineDash: number[];
    saveCount: number;
    restoreCount: number;
  };
}

function createFakeCanvasContext(): FakeCanvasContextResult {
  const calls: RecordedCall[] = [];
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let font = '';
  let filter = 'none';
  let lineDash: number[] = [];
  let imageSmoothingEnabled = true;
  let lineCap = 'butt';
  let saveCount = 0;
  let restoreCount = 0;

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get filter() {
      return filter;
    },
    set filter(v: string) {
      filter = v;
    },
    get imageSmoothingEnabled() {
      return imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(v: boolean) {
      imageSmoothingEnabled = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    save() {
      saveCount++;
      calls.push({ op: 'save', args: [] });
    },
    restore() {
      restoreCount++;
      calls.push({ op: 'restore', args: [] });
    },
    setLineDash(segments: number[]) {
      lineDash = [...segments];
      calls.push({ op: 'setLineDash', args: [lineDash] });
    },
    beginPath() {
      calls.push({ op: 'beginPath', args: [] });
    },
    moveTo(x: number, y: number) {
      calls.push({ op: 'moveTo', args: [x, y] });
    },
    lineTo(x: number, y: number) {
      calls.push({ op: 'lineTo', args: [x, y] });
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      calls.push({ op: 'arc', args: [x, y, r, start, end] });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, start: number, end: number) {
      calls.push({ op: 'ellipse', args: [x, y, rx, ry, rot, start, end] });
    },
    fill() {
      calls.push({ op: 'fill', args: [fillStyle] });
    },
    stroke() {
      calls.push({ op: 'stroke', args: [strokeStyle, lineWidth, [...lineDash]] });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: 'fillRect', args: [x, y, w, h, fillStyle] });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: 'strokeRect', args: [x, y, w, h, strokeStyle, lineWidth, [...lineDash]] });
    },
    fillText(text: string, x: number, y: number) {
      calls.push({ op: 'fillText', args: [text, x, y, fillStyle] });
    },
    measureText(text: string) {
      return { width: text.length * 6.5 } as TextMetrics;
    },
    drawImage(image: unknown, x: number, y: number, w: number, h: number) {
      calls.push({ op: 'drawImage', args: [image, x, y, w, h] });
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    calls,
    lastState: () => ({
      fillStyle,
      strokeStyle,
      lineWidth,
      font,
      filter,
      lineDash,
      saveCount,
      restoreCount,
    }),
  };
}

const DEFAULT_VIEWPORT: ViewportState = {
  centerLat: DOMAIN_CENTER.lat,
  centerLng: DOMAIN_CENTER.lng,
  zoom: 7.5,
  width: 1280,
  height: 800,
};

function rgbaEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('bundled offline Alpine relief asset', () => {
  it('anchors exact EPSG:3857 z=7 tiles 65..69 x 43..46 and generates deterministic RGBA output with zero randomness', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must never be called');
    });

    expect(RELIEF_TILE_EXTENT).toEqual({
      z: DOMAIN_TILE_Z,
      minX: DOMAIN_TILE_BOUNDS.minX,
      maxX: DOMAIN_TILE_BOUNDS.maxX,
      minY: DOMAIN_TILE_BOUNDS.minY,
      maxY: DOMAIN_TILE_BOUNDS.maxY,
      cols: 5,
      rows: 4,
    });
    expect(RELIEF_DOMAIN_BOUNDS).toEqual(DOMAIN_BOUNDS);

    const a = generateAlpineReliefAsset({ width: 80, height: 64, style: 'terrain', theme: 'light' });
    const b = generateAlpineReliefAsset({ width: 80, height: 64, style: 'terrain', theme: 'light' });

    expect(a.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(a.rgba.length).toBe(80 * 64 * 4);
    expect(rgbaEqual(a.rgba, b.rgba)).toBe(true);

    const cached1 = getAlpineReliefAsset({ style: 'terrain', theme: 'light' });
    const cached2 = getAlpineReliefAsset({ style: 'terrain', theme: 'light' });
    expect(cached1).toBe(cached2);
    expect(cached1.width).toBe(DEFAULT_RELIEF_WIDTH);
    expect(cached1.height).toBe(DEFAULT_RELIEF_HEIGHT);
    expect(randomSpy).not.toHaveBeenCalled();
  });

  it('aligns Alpine lakes and mountain crests with the forecast terrain grid and renders crisp water/elevation contrast', () => {
    const terrainGrid = getStaticTerrainGrid();
    const lightRelief = getAlpineReliefAsset({ width: 160, height: 128, style: 'terrain', theme: 'light' });
    const darkRelief = getAlpineReliefAsset({ width: 160, height: 128, style: 'terrain', theme: 'dark' });

    const pixelAt = (asset: typeof lightRelief, lat: number, lng: number) => {
      const cell = latLngToGridCell(lat, lng, asset.width, asset.height, asset.bounds);
      expect(cell).not.toBeNull();
      const idx = cell!.index * 4;
      return {
        r: asset.rgba[idx],
        g: asset.rgba[idx + 1],
        b: asset.rgba[idx + 2],
        a: asset.rgba[idx + 3],
      };
    };

    // Every major lake center must have strong lakeMask, depressed elevation in #68 terrain grid,
    // and clearly blue-shifted water pixels (b > r) in the relief asset.
    for (const lake of ALPINE_LAKES) {
      const lat = lake.kind === 'ellipse' ? lake.centerLat : (lake.lat1 + lake.lat2) * 0.5;
      const lng = lake.kind === 'ellipse' ? lake.centerLng : (lake.lng1 + lake.lng2) * 0.5;

      const surface = sampleAlpineSurface(lat, lng);
      expect(surface.lakeMask).toBeGreaterThan(0.8);

      const gridCell = latLngToGridCell(lat, lng, terrainGrid.width, terrainGrid.height, terrainGrid.bounds);
      expect(gridCell).not.toBeNull();
      expect(terrainGrid.hsurf_m[gridCell!.index]).toBeLessThan(650);

      const px = pixelAt(lightRelief, lat, lng);
      expect(px.a).toBe(255);
      expect(px.b - px.r).toBeGreaterThan(35);
    }

    // Alpine crests (Engadin & Valais) must exceed Po Valley lowlands in both surface sample and terrain grid.
    const engadin = sampleAlpineSurface(46.53, 9.88);
    const valais = sampleAlpineSurface(46.48, 8.26);
    const poValley = sampleAlpineSurface(45.15, 10.2);
    expect(engadin.elevationM).toBeGreaterThan(1300);
    expect(valais.elevationM).toBeGreaterThan(1200);
    expect(poValley.elevationM).toBeLessThan(350);

    // Dark theme mean luminance must be substantially lower than light theme.
    const meanLuma = (rgba: Uint8ClampedArray): number => {
      let sum = 0;
      const n = rgba.length / 4;
      for (let i = 0; i < rgba.length; i += 4) {
        sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
      }
      return sum / n;
    };
    expect(meanLuma(lightRelief.rgba)).toBeGreaterThan(190);
    expect(meanLuma(darkRelief.rgba)).toBeLessThan(65);
  });

  it('produces a pure offline SVG data URI with zero external URLs or script tags and rejects invalid dimensions', () => {
    const uri = createAlpineReliefSvgDataUri({ style: 'terrain', theme: 'light' });
    const decoded = decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf-8,'.length));

    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decoded).toContain('viewBox="0 0 500 400"');
    expect(decoded).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
    expect(decoded.toLowerCase()).not.toContain('<script');

    expect(() => generateAlpineReliefAsset({ width: 0, height: 64 })).toThrow(RangeError);
    expect(() => generateAlpineReliefAsset({ width: 15, height: 64 })).toThrow(RangeError);
    expect(() => generateAlpineReliefAsset({ width: 2049, height: 64 })).toThrow(RangeError);
    expect(() => generateAlpineReliefAsset({ width: 64.5, height: 64 })).toThrow(RangeError);
    expect(() =>
      generateAlpineReliefAsset({ style: 'hybrid' as unknown as 'terrain' }),
    ).toThrow(RangeError);
  });
});

describe('viewport projection and edge clamping', () => {
  it('round-trips coordinates and aligns domain bounds mathematically with latLngToGridUV', () => {
    const metrics = computeViewportMetrics(DEFAULT_VIEWPORT);

    for (const af of CANONICAL_AIRFIELDS) {
      const px = latLngToViewportPx(af.lat, af.lng, metrics);
      const back = viewportPxToLatLng(px.x, px.y, metrics);
      expect(back.lat).toBeCloseTo(af.lat, 8);
      expect(back.lng).toBeCloseTo(af.lng, 8);

      const uv = latLngToGridUV(af.lat, af.lng, DOMAIN_BOUNDS);
      expect(metrics.domainLeft + uv.u * metrics.domainWidth).toBeCloseTo(px.x, 6);
      expect(metrics.domainTop + uv.v * metrics.domainHeight).toBeCloseTo(px.y, 6);
    }
  });

  it('enforces minimum cover scaling and edge pan clamping with zero blank voids across aspect ratios', () => {
    const cases: ViewportState[] = [
      { centerLat: 60.0, centerLng: 30.0, zoom: 6.0, width: 1280, height: 800 },
      { centerLat: 35.0, centerLng: -10.0, zoom: 6.5, width: 1920, height: 1080 },
      { centerLat: 47.35, centerLng: 9.65, zoom: 7.0, width: 480, height: 800 },
    ];

    for (const vp of cases) {
      const m = computeViewportMetrics(vp);
      expect(m.domainLeft).toBeLessThanOrEqual(1e-6);
      expect(m.domainTop).toBeLessThanOrEqual(1e-6);
      expect(m.domainLeft + m.domainWidth).toBeGreaterThanOrEqual(vp.width - 1e-6);
      expect(m.domainTop + m.domainHeight).toBeGreaterThanOrEqual(vp.height - 1e-6);
    }

    expect(() => computeViewportMetrics({ ...DEFAULT_VIEWPORT, width: 0 })).toThrow(RangeError);
    expect(() => computeViewportMetrics({ ...DEFAULT_VIEWPORT, zoom: 0 })).toThrow(RangeError);
    expect(() => computeViewportMetrics({ ...DEFAULT_VIEWPORT, centerLat: 90 })).toThrow(RangeError);
    expect(() => computeViewportMetrics({ ...DEFAULT_VIEWPORT, centerLng: 181 })).toThrow(RangeError);
  });
});

describe('createBasemapProvider default offline gating and explicit opt-in', () => {
  it('forces bundled offline Alpine relief and performs zero network/script calls under default env even for osm/gmaps', () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('fetch must never be called in offline mode');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const xhrSpy = vi.fn(() => {
      throw new Error('XMLHttpRequest must never be called in offline mode');
    });
    vi.stubGlobal('XMLHttpRequest', xhrSpy);

    const imageSpy = vi.fn(() => {
      throw new Error('Image constructor must never be called in offline mode');
    });
    vi.stubGlobal('Image', imageSpy);

    const createdTags: string[] = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      createdTags.push(tagName.toLowerCase());
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    const defaultEnv = readWf2Env({});
    expect(defaultEnv.enableLiveTiles).toBe(false);
    expect(defaultEnv.enableGmapsBasemap).toBe(false);

    for (const requestedBackend of ['offline-relief', 'osm', 'gmaps'] as const) {
      const resolved = createBasemapProvider({ backend: requestedBackend, style: 'terrain' }, defaultEnv);

      expect(resolved.provider).toBeInstanceOf(OfflineReliefBasemapProvider);
      expect(resolved.provider.id).toBe('offline-relief');
      expect(resolved.provider.requiresNetwork).toBe(false);
      expect(resolved.activeBackend).toBe('offline-relief');
      expect(resolved.requestedBackend).toBe(requestedBackend);
      expect(resolved.fallbackApplied).toBe(requestedBackend !== 'offline-relief');
      expect(resolved.liveTilesEnabled).toBe(false);
      expect(resolved.gmapsEnabled).toBe(false);
      expect(resolved.capabilities.availableBackends).toEqual(['offline-relief']);
      expect(resolved.capabilities.disabledReasons.osm).toMatch(/ENABLE_LIVE_TILES/);
      expect(resolved.capabilities.disabledReasons.gmaps).toMatch(/ENABLE_GMAPS_BASEMAP/);
      expect(resolved.provider.getTileUrl?.(7, 67, 44, 'terrain', 'light')).toBeNull();
      expect(resolved.provider.getTileUrl?.(7, 67, 44, 'roads', 'dark')).toBeNull();

      if (requestedBackend === 'offline-relief') {
        expect(resolved.notice).toBeNull();
      } else {
        expect(resolved.notice).toBeTruthy();
      }

      const fake = createFakeCanvasContext();
      resolved.provider.render?.(fake.ctx, DEFAULT_VIEWPORT, 'terrain', 'light');
      expect(fake.calls.some((c) => c.op === 'fillRect')).toBe(true);
      expect(fake.lastState().saveCount).toBe(fake.lastState().restoreCount);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrSpy).not.toHaveBeenCalled();
    expect(imageSpy).not.toHaveBeenCalled();
    expect(createdTags).not.toContain('script');
    expect(createdTags).not.toContain('img');
  });

  it('blits cached offscreen relief raster with drawImage when 2D offscreen canvas is available', () => {
    const putImageDataSpy = vi.fn();
    const fakeOffscreenCtx = {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: putImageDataSpy,
    };
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue(
          fakeOffscreenCtx as unknown as CanvasRenderingContext2D,
        );
      }
      return el;
    }) as typeof document.createElement);

    const provider = new OfflineReliefBasemapProvider();
    const fake = createFakeCanvasContext();
    (fake.ctx as unknown as { createImageData: typeof fakeOffscreenCtx.createImageData }).createImageData =
      fakeOffscreenCtx.createImageData;
    const metrics = computeViewportMetrics(DEFAULT_VIEWPORT);

    provider.render(fake.ctx, DEFAULT_VIEWPORT, 'terrain', 'light');
    provider.render(fake.ctx, DEFAULT_VIEWPORT, 'terrain', 'light');

    // Offscreen raster is populated once and cached across subsequent renders.
    expect(putImageDataSpy).toHaveBeenCalledTimes(1);
    const drawImageCalls = fake.calls.filter((c) => c.op === 'drawImage');
    expect(drawImageCalls).toHaveLength(2);
    expect(drawImageCalls[0].args.slice(1)).toEqual([
      metrics.domainLeft,
      metrics.domainTop,
      metrics.domainWidth,
      metrics.domainHeight,
    ]);
  });

  it('exposes clean HTTPS OSM tile URLs without injecting script tags when enableLiveTiles is true', () => {
    const createdTags: string[] = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      createdTags.push(tagName.toLowerCase());
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    const env = { enableLiveTiles: true, enableGmapsBasemap: false };
    const resolved = createBasemapProvider({ backend: 'osm', style: 'terrain' }, env);

    expect(resolved.provider).toBeInstanceOf(OsmBasemapProvider);
    expect(resolved.activeBackend).toBe('osm');
    expect(resolved.fallbackApplied).toBe(false);
    expect(resolved.liveTilesEnabled).toBe(true);
    expect(resolved.gmapsEnabled).toBe(false);
    expect(resolved.capabilities.availableBackends).toEqual(['offline-relief', 'osm']);
    expect(resolved.capabilities.disabledReasons.osm).toBeUndefined();
    expect(resolved.capabilities.disabledReasons.gmaps).toMatch(/ENABLE_GMAPS_BASEMAP/);
    expect(resolved.notice).toBeNull();

    expect(resolved.provider.isAvailable(env)).toBe(true);
    expect(resolved.provider.isAvailable(DEFAULT_BASEMAP_ENV)).toBe(false);

    expect(resolved.provider.getTileUrl?.(7, 67, 44, 'terrain', 'light')).toBe(
      'https://tile.opentopomap.org/7/67/44.png',
    );
    expect(resolved.provider.getTileUrl?.(7, 67, 44, 'roads', 'dark')).toBe(
      'https://tile.openstreetmap.org/7/67/44.png',
    );
    expect(resolved.provider.getTileUrl?.(7, 67, 44, 'satellite', 'light')).toBeNull();

    // BVA on tile coordinates (min=0, max=2^z-1, out-of-range, non-integer)
    expect(resolved.provider.getTileUrl?.(0, 0, 0, 'roads', 'light')).toBe(
      'https://tile.openstreetmap.org/0/0/0.png',
    );
    expect(resolved.provider.getTileUrl?.(7, 127, 127, 'roads', 'light')).toBe(
      'https://tile.openstreetmap.org/7/127/127.png',
    );
    expect(resolved.provider.getTileUrl?.(19, 524287, 0, 'roads', 'light')).toBe(
      'https://tile.openstreetmap.org/19/524287/0.png',
    );
    expect(resolved.provider.getTileUrl?.(-1, 0, 0, 'roads', 'light')).toBeNull();
    expect(resolved.provider.getTileUrl?.(20, 0, 0, 'roads', 'light')).toBeNull();
    expect(resolved.provider.getTileUrl?.(7, -1, 44, 'roads', 'light')).toBeNull();
    expect(resolved.provider.getTileUrl?.(7, 128, 44, 'roads', 'light')).toBeNull();
    expect(resolved.provider.getTileUrl?.(7, 67, 128, 'roads', 'light')).toBeNull();
    expect(resolved.provider.getTileUrl?.(7, 67.5, 44, 'roads', 'light')).toBeNull();

    // Requesting unsupported satellite style on OSM normalizes effectiveStyle cleanly.
    const satRequested = createBasemapProvider({ backend: 'osm', style: 'satellite' }, env);
    expect(satRequested.activeBackend).toBe('osm');
    expect(satRequested.effectiveStyle).toBe('terrain');
    expect(satRequested.notice).toMatch(/satellite/i);

    // Direct OsmBasemapProvider instantiation defaults to disabled (fail-closed).
    const directDisabled = new OsmBasemapProvider();
    expect(directDisabled.getTileUrl(7, 67, 44, 'terrain', 'light')).toBeNull();

    expect(createdTags).not.toContain('script');
  });

  it('gates GoogleMapsBasemapProvider behind enableGmapsBasemap and builds Map Tiles API URLs without scripts', () => {
    const disabledDirect = new GoogleMapsBasemapProvider({ apiKey: 'test-key', sessionToken: 'test-session' });
    expect(disabledDirect.getTileUrl(7, 67, 44, 'terrain', 'light')).toBeNull();
    expect(disabledDirect.isAvailable(DEFAULT_BASEMAP_ENV)).toBe(false);

    const env = { enableLiveTiles: false, enableGmapsBasemap: true };
    const noCreds = createBasemapProvider({ backend: 'gmaps', style: 'satellite' }, env);
    expect(noCreds.provider).toBeInstanceOf(GoogleMapsBasemapProvider);
    expect(noCreds.activeBackend).toBe('gmaps');
    expect(noCreds.gmapsEnabled).toBe(true);
    expect(noCreds.liveTilesEnabled).toBe(false);
    expect(noCreds.provider.getTileUrl?.(7, 67, 44, 'satellite', 'light')).toBeNull();
    expect(noCreds.notice).toMatch(/session token/i);

    const withCreds = createBasemapProvider(
      {
        backend: 'gmaps',
        style: 'satellite',
        gmapsApiKey: 'ref-restricted-key',
        gmapsSessionToken: 'sess/abc+1',
      },
      env,
    );
    expect(withCreds.notice).toBeNull();
    expect(withCreds.provider.getTileUrl?.(7, 67, 44, 'satellite', 'light')).toBe(
      'https://tile.googleapis.com/v1/2dtiles/7/67/44?session=sess%2Fabc%2B1&key=ref-restricted-key',
    );
    expect(withCreds.provider.getTileUrl?.(23, 0, 0, 'satellite', 'light')).toBeNull();
    expect((withCreds.provider as GoogleMapsBasemapProvider).getMapType('roads')).toBe('roadmap');
    expect((withCreds.provider as GoogleMapsBasemapProvider).getMapType('terrain')).toBe('terrain');
    expect((withCreds.provider as GoogleMapsBasemapProvider).getMapType('satellite')).toBe('satellite');
  });

  it('strictly validates BasemapLayoutConfig and createBasemapProvider config, rejecting unknown keys and bad values', () => {
    const valid: BasemapLayoutConfig = { ...DEFAULT_BASEMAP_LAYOUT_CONFIG };
    expect(validateBasemapLayoutConfig(valid)).toEqual(valid);

    expect(() => validateBasemapLayoutConfig(null)).toThrow(BasemapConfigError);
    expect(() => validateBasemapLayoutConfig([])).toThrow(BasemapConfigError);
    expect(() => validateBasemapLayoutConfig({ ...valid, extraKey: true })).toThrow(/unknown key "extraKey"/);
    expect(() => validateBasemapLayoutConfig({ ...valid, backend: 'mapbox' })).toThrow(/backend/);
    expect(() => validateBasemapLayoutConfig({ ...valid, style: 'hybrid' })).toThrow(/style/);
    expect(() => validateBasemapLayoutConfig({ ...valid, showLabels: 'true' })).toThrow(/showLabels/);
    expect(() => validateBasemapLayoutConfig({ ...valid, overlayOpacity: 1.01 })).toThrow(/overlayOpacity/);
    expect(() => validateBasemapLayoutConfig({ ...valid, overlayOpacity: -0.01 })).toThrow(/overlayOpacity/);
    expect(() => validateBasemapLayoutConfig({ ...valid, overlayOpacity: Number.NaN })).toThrow(/overlayOpacity/);

    expect(() =>
      createBasemapProvider({ backend: 'offline-relief', unknownFlag: 1 } as unknown as BasemapLayoutConfig),
    ).toThrow(/unknown key "unknownFlag"/);
  });
});

describe('independent map feature overlays and light/dark relief adaptation', () => {
  it('draws nothing when all overlay toggles are disabled (clean relief default)', () => {
    const fake = createFakeCanvasContext();
    drawMapFeatureOverlays(fake.ctx, DEFAULT_VIEWPORT, DEFAULT_MAP_FEATURE_OVERLAY_OPTIONS);
    expect(fake.calls).toHaveLength(0);
  });

  it('toggles showBorders independently of showDomainOutline', () => {
    const bordersOnly = createFakeCanvasContext();
    drawMapFeatureOverlays(bordersOnly.ctx, DEFAULT_VIEWPORT, {
      showBorders: true,
      showDomainOutline: false,
      theme: 'light',
      style: 'terrain',
    });

    const strokeCalls = bordersOnly.calls.filter((c) => c.op === 'stroke');
    const textCalls = bordersOnly.calls.filter((c) => c.op === 'fillText');
    const rectCalls = bordersOnly.calls.filter((c) => c.op === 'strokeRect');

    expect(strokeCalls).toHaveLength(ALPINE_BORDERS.length);
    expect(textCalls.map((c) => c.args[0])).toEqual(ALPINE_CITIES.map((city) => city.name));
    expect(rectCalls).toHaveLength(0);
    expect(bordersOnly.lastState().saveCount).toBe(bordersOnly.lastState().restoreCount);

    const outlineOnly = createFakeCanvasContext();
    drawMapFeatureOverlays(outlineOnly.ctx, DEFAULT_VIEWPORT, {
      showBorders: false,
      showDomainOutline: true,
      theme: 'dark',
    });

    const outlineRects = outlineOnly.calls.filter((c) => c.op === 'strokeRect');
    expect(outlineRects).toHaveLength(1);
    expect(outlineOnly.calls.filter((c) => c.op === 'fillText')).toHaveLength(0);
    expect(outlineOnly.calls.filter((c) => c.op === 'stroke')).toHaveLength(0);

    const metrics = computeViewportMetrics(DEFAULT_VIEWPORT);
    const nw = latLngToViewportPx(RELIEF_DOMAIN_BOUNDS.north, RELIEF_DOMAIN_BOUNDS.west, metrics);
    const se = latLngToViewportPx(RELIEF_DOMAIN_BOUNDS.south, RELIEF_DOMAIN_BOUNDS.east, metrics);
    const halfStroke = 0.75;
    expect(outlineRects[0].args[0]).toBeCloseTo(nw.x + halfStroke, 6);
    expect(outlineRects[0].args[1]).toBeCloseTo(nw.y + halfStroke, 6);
    expect(outlineRects[0].args[2]).toBeCloseTo(se.x - nw.x - halfStroke * 2, 6);
    expect(outlineRects[0].args[3]).toBeCloseTo(se.y - nw.y - halfStroke * 2, 6);
    expect(outlineRects[0].args[4]).toBe('#93c5fd');
    expect(outlineOnly.lastState().saveCount).toBe(outlineOnly.lastState().restoreCount);
  });

  it('draws visible domain outline edges inside [0,width] x [0,height] across cover viewports and all 4 panned edges', () => {
    const hasVisibleEdge = (
      x: number,
      y: number,
      w: number,
      h: number,
      vpW: number,
      vpH: number,
    ): boolean => {
      const right = x + w;
      const bottom = y + h;
      const overlapsY = bottom >= 0 && y <= vpH;
      const overlapsX = right >= 0 && x <= vpW;
      const leftVisible = x >= 0 && x <= vpW && overlapsY;
      const rightVisible = right >= 0 && right <= vpW && overlapsY;
      const topVisible = y >= 0 && y <= vpH && overlapsX;
      const bottomVisible = bottom >= 0 && bottom <= vpH && overlapsX;
      return leftVisible || rightVisible || topVisible || bottomVisible;
    };

    const viewports: readonly { readonly label: string; readonly vp: ViewportState }[] = [
      { label: '1280x800 cover zoom', vp: { centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng, zoom: 7, width: 1280, height: 800 } },
      { label: '1920x1080 cover zoom', vp: { centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng, zoom: 7, width: 1920, height: 1080 } },
      { label: '480x800 portrait cover zoom', vp: { centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng, zoom: 6.5, width: 480, height: 800 } },
      { label: 'zoomed panned west', vp: { centerLat: 47.0, centerLng: DOMAIN_BOUNDS.west, zoom: 8.0, width: 1280, height: 800 } },
      { label: 'zoomed panned east', vp: { centerLat: 47.0, centerLng: DOMAIN_BOUNDS.east, zoom: 8.0, width: 1280, height: 800 } },
      { label: 'zoomed panned north', vp: { centerLat: DOMAIN_BOUNDS.north, centerLng: 9.65, zoom: 8.0, width: 1280, height: 800 } },
      { label: 'zoomed panned south', vp: { centerLat: DOMAIN_BOUNDS.south, centerLng: 9.65, zoom: 8.0, width: 1280, height: 800 } },
    ];

    for (const { label, vp } of viewports) {
      const fake = createFakeCanvasContext();
      drawMapFeatureOverlays(fake.ctx, vp, {
        showBorders: false,
        showDomainOutline: true,
        theme: 'light',
      });
      const rects = fake.calls.filter((c) => c.op === 'strokeRect');
      expect(rects, `${label}: expected 1 strokeRect`).toHaveLength(1);
      const [x, y, w, h] = rects[0].args as [number, number, number, number];
      expect(w, `${label}: positive width`).toBeGreaterThan(0);
      expect(h, `${label}: positive height`).toBeGreaterThan(0);
      expect(hasVisibleEdge(x, y, w, h, vp.width, vp.height), `${label}: at least one stroked edge inside [0,width]x[0,height]`).toBe(true);
    }

    // Explicit ICON_CH_OUTLINE_BOUNDS also clips cleanly against RELIEF_DOMAIN_BOUNDS so edges remain visible.
    const coverVp: ViewportState = { centerLat: DOMAIN_CENTER.lat, centerLng: DOMAIN_CENTER.lng, zoom: 7, width: 1280, height: 800 };
    const iconChCtx = createFakeCanvasContext();
    drawMapFeatureOverlays(iconChCtx.ctx, coverVp, {
      showBorders: false,
      showDomainOutline: true,
      theme: 'dark',
      domainOutlineBounds: ICON_CH_OUTLINE_BOUNDS,
    });
    const iconChRects = iconChCtx.calls.filter((c) => c.op === 'strokeRect');
    expect(iconChRects).toHaveLength(1);
    const [ix, iy, iw, ih] = iconChRects[0].args as [number, number, number, number];
    expect(hasVisibleEdge(ix, iy, iw, ih, coverVp.width, coverVp.height)).toBe(true);

    // Completely disjoint out-of-domain bounds skip drawing cleanly without inverting strokeRect.
    const disjointCtx = createFakeCanvasContext();
    drawMapFeatureOverlays(disjointCtx.ctx, coverVp, {
      showBorders: false,
      showDomainOutline: true,
      theme: 'light',
      domainOutlineBounds: { west: -20, east: -10, south: -50, north: -40 },
    });
    expect(disjointCtx.calls.filter((c) => c.op === 'strokeRect')).toHaveLength(0);
  });

  it('draws both borders, domain outline, and airfields cleanly when enabled and maps BasemapLayoutConfig', () => {
    const mapped = overlayOptionsFromLayoutConfig(
      {
        backend: 'offline-relief',
        style: 'terrain',
        showAirfields: true,
        showLabels: true,
        showBoundary: true,
        overlayOpacity: 0.78,
      },
      'light',
      'LSZS',
    );
    expect(mapped).toEqual({
      showBorders: true,
      showDomainOutline: true,
      showAirfields: true,
      selectedAirfieldId: 'LSZS',
      theme: 'light',
      style: 'terrain',
    });

    const combined = createFakeCanvasContext();
    drawMapFeatureOverlays(combined.ctx, DEFAULT_VIEWPORT, mapped);

    const labels = combined.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]);
    for (const city of ALPINE_CITIES) {
      expect(labels).toContain(city.name);
    }
    for (const af of CANONICAL_AIRFIELDS) {
      expect(labels).toContain(af.id);
    }
    expect(combined.calls.filter((c) => c.op === 'strokeRect')).toHaveLength(1);
    expect(combined.calls.filter((c) => c.op === 'strokeRect')[0].args[4]).toBe('#1e3a8a');
    // Selected airfield LSZS uses radius 7 while unselected airfields use radius 5.
    const selectedArc = combined.calls.find((c) => c.op === 'arc' && c.args[2] === 7);
    expect(selectedArc).toBeDefined();
    expect(combined.lastState().saveCount).toBe(combined.lastState().restoreCount);
  });

  it('adapts clean terrain relief multiply-blend and filters accurately across light/dark themes and backends', () => {
    const lightOffline = getReliefVisualAdaptation('offline-relief', 'terrain', 'light');
    expect(lightOffline.useMultiplyBlend).toBe(true);
    expect(lightOffline.onDarkSurface).toBe(false);
    expect(lightOffline.cssFilter).toContain('contrast(1.05)');

    const darkOffline = getReliefVisualAdaptation('offline-relief', 'terrain', 'dark');
    expect(darkOffline.useMultiplyBlend).toBe(false);
    expect(darkOffline.onDarkSurface).toBe(true);
    expect(darkOffline.cssFilter).toBe('none');
    expect(darkOffline.canvasBackground).toBe('#111827');

    const satLight = getReliefVisualAdaptation('offline-relief', 'satellite', 'light');
    expect(satLight.useMultiplyBlend).toBe(false);
    expect(satLight.onDarkSurface).toBe(true);

    const darkOsm = getReliefVisualAdaptation('osm', 'terrain', 'dark');
    expect(darkOsm.cssFilter).toContain('invert(0.90)');
    expect(darkOsm.useMultiplyBlend).toBe(false);

    const lightGmaps = getReliefVisualAdaptation('gmaps', 'terrain', 'light');
    expect(lightGmaps.cssFilter).toContain('sepia(0.22)');
    expect(lightGmaps.useMultiplyBlend).toBe(true);
  });
});
