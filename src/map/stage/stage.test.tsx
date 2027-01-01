import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BasemapProvider, BasemapStyle, ViewportState } from '../../contracts/basemap';
import type { Wf2Env } from '../../contracts/env';
import type {
  CycleManifest,
  DataMode,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  TerrainElevationGrid,
  ThemeMode,
} from '../../contracts/forecast';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  isInsideDomain,
} from '../../domain/geo';
import { encodeLayerValue } from '../../domain/layers';
import {
  formatAltitudePair,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
  SAMPLE_ATTRIBUTION,
} from '../../domain/units';
import {
  createPreferencesStorage,
  ForecastStoreProvider,
  useForecastStore,
  type ForecastStoreContextValue,
} from '../../state';
import { PERF_MARKS } from '../renderer/isoContourRenderer';
import { computeViewportMetrics, latLngToScreen } from '../renderer/viewportMath';
import { computeHudBoundingBoxes, computeHudLayout, rectsOverlap } from './hudLayout';
import { IsoContourMapStage } from './IsoContourMapStage';
import { SAFETY_DISCLAIMER_TEXT } from './MapAttributionFooter';

interface NodeFsLike {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

function makeFake2DContext(): CanvasRenderingContext2D {
  return {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    save: vi.fn(),
    restore: vi.fn(),
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  } as unknown as CanvasRenderingContext2D;
}

function makeFakeBasemapProvider(options?: {
  withTiles?: boolean;
  available?: boolean;
}): {
  provider: BasemapProvider;
  renderSpy: ReturnType<typeof vi.fn>;
  tileUrlSpy: ReturnType<typeof vi.fn>;
} {
  const renderSpy = vi.fn(
    (
      _ctx: CanvasRenderingContext2D,
      _viewport: ViewportState,
      _style: BasemapStyle,
      _theme: ThemeMode,
    ) => {},
  );
  const tileUrlSpy = vi.fn((z: number, x: number, y: number, style: BasemapStyle) =>
    options?.withTiles ? `https://tiles.example.test/${style}/${z}/${x}/${y}.png` : null,
  );

  const provider: BasemapProvider = {
    id: options?.withTiles ? 'osm' : 'offline-relief',
    label: options?.withTiles ? 'OpenStreetMap' : 'Offline Alpine Relief',
    requiresNetwork: Boolean(options?.withTiles),
    supportedStyles: ['terrain', 'roads', 'satellite'],
    isAvailable: (env) => (options?.available !== undefined ? options.available : !options?.withTiles || env.enableLiveTiles),
    render: renderSpy,
    ...(options?.withTiles ? { getTileUrl: tileUrlSpy } : {}),
  };

  return { provider, renderSpy, tileUrlSpy };
}

function makeMockForecastClient(options?: {
  mode?: DataMode;
  hcritMslM?: number;
  hsurfM?: number;
}): ForecastDataClient {
  const mode = options?.mode ?? 'sample';
  const gridW = 24;
  const gridH = 18;
  const hsurfVal = options?.hsurfM ?? 1700;
  const hcritVal = options?.hcritMslM ?? 3400;

  const hsurfArr = new Uint16Array(gridW * gridH);
  hsurfArr.fill(hsurfVal);

  const manifest: CycleManifest = {
    schema_version: 1,
    data_mode: mode,
    updated_utc: '2026-12-30T05:18:00Z',
    models: {
      'icon-ch1': {
        init_time: '2026-12-30T03:00:00Z',
        resolution_km: 1.0,
        members: 11,
        horizon_hours: 33,
        stale: false,
      },
      'icon-ch2': {
        init_time: '2026-12-30T00:00:00Z',
        resolution_km: 2.1,
        members: 21,
        horizon_hours: 120,
        stale: false,
      },
    },
    airfields: CANONICAL_AIRFIELDS,
    title: 'WF-2 Alpine Soaring Forecast',
    source: 'Source: MeteoSwiss OGD (CC-BY)',
    disclaimer: SAFETY_DISCLAIMER_TEXT,
  };

  const terrainGrid: TerrainElevationGrid = {
    width: gridW,
    height: gridH,
    bounds: DOMAIN_BOUNDS,
    hsurf_m: hsurfArr,
  };

  return {
    mode,
    async getLatestManifest(): Promise<CycleManifest> {
      return manifest;
    },
    async getTerrainGrid(): Promise<TerrainElevationGrid> {
      return terrainGrid;
    },
    async getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid> {
      const values = new Uint8Array(gridW * gridH);
      let byte = 0;
      if (req.layer === 'pfd') {
        byte = encodeLayerValue('pfd', req.stat === 'spread' ? 160 : 620, req.stat);
      } else if (req.layer === 'wstar') {
        byte = encodeLayerValue('wstar', req.stat === 'spread' ? 1.0 : 2.8, req.stat);
      } else if (req.layer === 'hcrit') {
        byte = encodeLayerValue('hcrit', req.stat === 'spread' ? 650 : hcritVal, req.stat);
      } else {
        byte = encodeLayerValue('xc', req.stat === 'spread' ? 35 : 108, req.stat);
      }
      values.fill(byte);
      return {
        layer: req.layer,
        stat: req.stat,
        model: req.day === 0 ? 'icon-ch1' : 'icon-ch2',
        day: req.day,
        hour: req.hour,
        polar: req.polar,
        width: gridW,
        height: gridH,
        bounds: DOMAIN_BOUNDS,
        values,
        hsurf_m: hsurfArr,
        maxValue: byte,
      };
    },
    async getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse> {
      const inside = isInsideDomain(req.lat, req.lng, DOMAIN_BOUNDS);
      const airfield = CANONICAL_AIRFIELDS.find(
        (af) => Math.abs(af.lat - req.lat) < 0.05 && Math.abs(af.lng - req.lng) < 0.05,
      );
      const hsurf_m = airfield?.elev_m ?? hsurfVal;
      const agl = Math.max(0, hcritVal - hsurf_m);
      return {
        lat: req.lat,
        lng: req.lng,
        hsurf_m,
        inside_domain: inside,
        model: req.day === 0 ? 'icon-ch1' : 'icon-ch2',
        day: req.day,
        ...(airfield ? { airfield } : {}),
        attribution: SAMPLE_ATTRIBUTION,
        disclaimer: SAFETY_DISCLAIMER_TEXT,
        hours: DAYLIGHT_HOURS,
        pfd_by_polar: {
          club: { p10: 360, p50: 495, p90: 610 },
          '15m': { p10: 420, p50: 570, p90: 690 },
          '18m': { p10: 460, p50: 620, p90: 760 },
          open: { p10: 520, p50: 700, p90: 850 },
        },
        wstar: DAYLIGHT_HOURS.map(() => 2.8),
        hcrit_msl: DAYLIGHT_HOURS.map(() => hcritVal),
        hcrit_agl: DAYLIGHT_HOURS.map(() => agl),
        xc_by_polar: {
          club: DAYLIGHT_HOURS.map(() => 86),
          '15m': DAYLIGHT_HOURS.map(() => 99),
          '18m': DAYLIGHT_HOURS.map(() => 108),
          open: DAYLIGHT_HOURS.map(() => 122),
        },
        skewt_by_hour: {},
      };
    },
  };
}

function StoreHarness({
  onStore,
}: {
  readonly onStore: (store: ForecastStoreContextValue) => void;
}) {
  const store = useForecastStore();
  onStore(store);
  return null;
}

function renderStage(options?: {
  client?: ForecastDataClient;
  basemapProvider?: BasemapProvider;
  env?: Wf2Env;
  initialSearch?: string;
  settleDelayMs?: number;
  width?: number;
  height?: number;
  isResizing?: boolean;
  railCollapsed?: boolean;
}) {
  let latestStore: ForecastStoreContextValue | null = null;
  const storage = createPreferencesStorage(null);
  const client = options?.client ?? makeMockForecastClient();
  const fakeBase = makeFakeBasemapProvider();
  const basemapProvider = options?.basemapProvider ?? fakeBase.provider;
  const env = options?.env ?? DEFAULT_ENV;

  const renderTree = (overrides?: {
    readonly isResizing?: boolean;
    readonly railCollapsed?: boolean;
  }) => (
    <ForecastStoreProvider
      client={client}
      env={env}
      storage={storage}
      initialSearch={options?.initialSearch ?? ''}
    >
      <StoreHarness
        onStore={(s) => {
          latestStore = s;
        }}
      />
      <IsoContourMapStage
        basemapProvider={basemapProvider}
        settleDelayMs={options?.settleDelayMs ?? 90}
        defaultWidth={options?.width ?? 960}
        defaultHeight={options?.height ?? 640}
        isResizing={overrides?.isResizing ?? options?.isResizing}
        railCollapsed={overrides?.railCollapsed ?? options?.railCollapsed}
      />
    </ForecastStoreProvider>
  );

  const result = render(renderTree());

  return {
    ...result,
    rerenderStage: (overrides: { readonly isResizing?: boolean; readonly railCollapsed?: boolean }) =>
      result.rerender(renderTree(overrides)),
    getStore: () => {
      if (!latestStore) throw new Error('Store not initialized');
      return latestStore;
    },
    fakeBase,
  };
}

describe('IsoContourMapStage & single-owner Map HUD', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeFake2DContext());
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('enforces strict import isolation: zero imports from src/data/ or src/map/basemap/', () => {
    const proc = (globalThis as { process?: NodeProcessLike }).process;
    const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
    const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
    if (!proc || !fs || !path) {
      throw new Error('Expected Node.js runtime with process.getBuiltinModule');
    }

    const dirs = [
      path.resolve(proc.cwd(), 'src/map/renderer'),
      path.resolve(proc.cwd(), 'src/map/stage'),
    ];
    const forbiddenRe = /from\s+['"][^'"]*(?:\/data\/|\/map\/basemap\/|src\/data|src\/map\/basemap)/;

    for (const dir of dirs) {
      const entries = fs.readdirSync(dir);
      for (const file of entries) {
        if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
        const content = fs.readFileSync(path.resolve(dir, file), 'utf8');
        expect(content, `${file} must not import from src/data/ or src/map/basemap/`).not.toMatch(
          forbiddenRe,
        );
      }
    }
  });

  it('renders canonical airfield markers + localPins and supports click-to-inspect selection', async () => {
    const { getStore, fakeBase } = renderStage();

    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
      expect(getStore().state.selectedAnalysis).not.toBeNull();
    });

    // BasemapProvider render invoked strictly via BasemapProvider contract
    expect(fakeBase.renderSpy).toHaveBeenCalled();

    // All 7 canonical airfields rendered
    for (const af of CANONICAL_AIRFIELDS) {
      expect(screen.getByTestId(`airfield-marker-${af.id}`)).toBeTruthy();
    }

    // Add a custom local pin via store and verify it renders and selects on click
    act(() => {
      getStore().actions.addLocalPin({
        id: 'pin-engadin',
        label: 'Maloja Ridge',
        lat: 46.4,
        lng: 9.7,
      });
    });

    const pinBtn = screen.getByTestId('local-pin-marker-pin-engadin');
    expect(pinBtn.textContent).toContain('Maloja Ridge');

    fireEvent.click(pinBtn);
    await waitFor(() => {
      expect(getStore().state.selectedPoint?.kind).toBe('coords');
      expect(getStore().state.selectedPoint?.lat).toBeCloseTo(46.4, 3);
      expect(getStore().state.selectedPoint?.lng).toBeCloseTo(9.7, 3);
    });
    expect(screen.getByTestId('selected-coords-reticle')).toBeTruthy();

    // Clicking an airfield marker selects that airfield
    fireEvent.click(screen.getByTestId('airfield-marker-LOWI'));
    await waitFor(() => {
      const sel = getStore().state.selectedPoint;
      expect(sel?.kind).toBe('airfield');
      if (sel && sel.kind === 'airfield') {
        expect(sel.id).toBe('LOWI');
      }
    });

    // Clicking directly on the map interaction surface selects coordinates
    const surface = screen.getByTestId('map-interaction-surface');
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: 480, clientY: 320 });
    fireEvent.pointerUp(surface, { button: 0, pointerId: 1, clientX: 480, clientY: 320 });
    await waitFor(() => {
      expect(getStore().state.selectedPoint?.kind).toBe('coords');
    });
  });

  it('shows both MSL and AGL in hover readout for hcrit and flags < 300 m AGL cutout (zero drift vs units.ts)', async () => {
    // High alpine terrain 2,500 m with hcrit 2,750 m MSL => 250 m AGL (< 300 m cutout!)
    const client = makeMockForecastClient({ hcritMslM: 2750, hsurfM: 2500 });
    const { getStore } = renderStage({
      client,
      initialSearch: '?layer=hcrit&stat=p50',
    });

    await waitFor(() => {
      expect(getStore().state.layerGrid?.layer).toBe('hcrit');
    });

    // Hover over the center of the map
    const surface = screen.getByTestId('map-interaction-surface');
    fireEvent.pointerMove(surface, { clientX: 480, clientY: 320 });

    await waitFor(() => {
      expect(getStore().state.hoveredPoint).not.toBeNull();
    });

    const hoverValue = screen.getByTestId('hover-active-value').textContent ?? '';
    expect(hoverValue).toBe(formatAltitudePair(2750, 250, 'metric'));
    expect(hoverValue).toContain('MSL');
    expect(hoverValue).toContain('AGL');
    expect(screen.getByTestId('hover-cutoff-note').textContent).toContain('300 m AGL');

    // Switching to aviation units updates MSL + AGL to ft via units.ts SSOT
    act(() => {
      getStore().actions.setUnits('aviation');
    });
    expect(screen.getByTestId('hover-active-value').textContent).toBe(
      formatAltitudePair(2750, 250, 'aviation'),
    );
  });

  it('displays active polar label on PFD and XC hover readout and legend', async () => {
    const { getStore } = renderStage({ initialSearch: '?layer=pfd&polar=club' });

    await waitFor(() => {
      expect(getStore().state.selectedAnalysis).not.toBeNull();
    });

    const hover = screen.getByTestId('map-hover-readout');
    expect(hover.textContent).toContain(GLIDER_POLARS.club.label);
    expect(screen.getByTestId('legend-context-label').textContent).toBe(GLIDER_POLARS.club.shortLabel);

    act(() => {
      getStore().actions.setPolar('open');
      getStore().actions.setLayer('xc');
    });

    await waitFor(() => {
      expect(getStore().state.layerGrid?.layer).toBe('xc');
    });

    const surface = screen.getByTestId('map-interaction-surface');
    fireEvent.pointerMove(surface, { clientX: 480, clientY: 320 });
    expect(screen.getByTestId('map-hover-readout').textContent).toContain(GLIDER_POLARS.open.label);
    expect(screen.getByTestId('legend-context-label').textContent).toBe(GLIDER_POLARS.open.shortLabel);
  });

  it('shifts legend and zoom controls cleanly above Bottom Inspector dock with zero overlap', async () => {
    // Pure layout geometry verification across key desktop/tablet/mobile dimensions
    const sizes = [
      { w: 1280, h: 454 }, // 1280x800 with Bottom dock open
      { w: 1920, h: 668 }, // 1920x1080 with Bottom dock open
      { w: 1024, h: 440 }, // Tablet with Bottom dock open
      { w: 720, h: 430 },  // Mobile stage height
    ];

    for (const { w, h } of sizes) {
      const sideLayout = computeHudLayout({
        stageWidth: w,
        stageHeight: h,
        inspectorOpen: true,
        inspectorDock: 'side',
      });
      const bottomLayout = computeHudLayout({
        stageWidth: w,
        stageHeight: h,
        inspectorOpen: true,
        inspectorDock: 'bottom',
      });

      const bottomBoxes = computeHudBoundingBoxes(w, h, bottomLayout);
      expect(rectsOverlap(bottomBoxes.legend, bottomBoxes.zoomControls)).toBe(false);
      expect(rectsOverlap(bottomBoxes.attribution, bottomBoxes.zoomControls)).toBe(false);
      expect(rectsOverlap(bottomBoxes.legend, bottomBoxes.hoverCard)).toBe(false);
      expect(bottomLayout.zoomBottomPx).toBeGreaterThan(sideLayout.zoomBottomPx);
      expect(bottomLayout.legendRightPx).toBeGreaterThan(12);
    }

    // Rendered DOM verification on dock switch side -> bottom
    const { getStore } = renderStage({ width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    const legendSide = screen.getByTestId('map-legend');
    const zoomSide = screen.getByTestId('map-zoom-controls');
    const sideLegendRight = Number.parseFloat(legendSide.style.right);
    const sideZoomBottom = Number.parseFloat(zoomSide.style.bottom);
    expect(legendSide.getAttribute('data-dock-layout')).toBe('side');

    act(() => {
      getStore().actions.setInspectorDock('bottom');
    });

    const legendBottom = screen.getByTestId('map-legend');
    const zoomBottom = screen.getByTestId('map-zoom-controls');
    expect(legendBottom.getAttribute('data-dock-layout')).toBe('bottom');
    expect(zoomBottom.getAttribute('data-dock-layout')).toBe('bottom');
    expect(Number.parseFloat(legendBottom.style.right)).toBeGreaterThan(sideLegendRight);
    expect(Number.parseFloat(zoomBottom.style.bottom)).toBeGreaterThan(sideZoomBottom);
  });

  it('emits wf2:pan-frame on wheel zoom and wf2:contour-settle-start/end after settle, updating zX.X pill', async () => {
    const { getStore } = renderStage({ settleDelayMs: 60 });

    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const markSpy = vi.spyOn(performance, 'mark');

    const pill = screen.getByTestId('zoom-level-pill');
    expect(pill.textContent).toBe('z7.0');

    const surface = screen.getByTestId('map-interaction-surface');
    fireEvent.wheel(surface, { deltaY: -200, clientX: 520, clientY: 300 });

    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.PAN_FRAME);
    expect(Number.parseFloat(pill.textContent!.slice(1))).toBeGreaterThan(7.0);
    expect(markSpy).not.toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_START);

    act(() => {
      vi.advanceTimersByTime(60);
    });

    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_START);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_END);

    // Zoom controls (+, −, reset ⌖)
    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' });
    const resetBtn = screen.getByRole('button', { name: 'Reset map view' });
    fireEvent.click(zoomInBtn);
    expect(Number.parseFloat(pill.textContent!.slice(1))).toBeGreaterThan(7.5);

    fireEvent.click(resetBtn);
    expect(pill.textContent).toBe('z7.0');

    // Keyboard shortcuts (+, -, 0)
    const stageEl = screen.getByTestId('iso-contour-map-stage');
    fireEvent.keyDown(stageEl, { key: '+' });
    expect(pill.textContent).toBe('z7.5');
    fireEvent.keyDown(stageEl, { key: '-' });
    expect(pill.textContent).toBe('z7.0');
    fireEvent.keyDown(stageEl, { key: '+' });
    fireEvent.keyDown(stageEl, { key: '0' });
    expect(pill.textContent).toBe('z7.0');

    // Extreme drag pan clamps cleanly without drifting into grey voids
    fireEvent.pointerDown(surface, { button: 0, pointerId: 2, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(surface, { button: 0, pointerId: 2, clientX: 400 + 20000, clientY: 300 + 20000 });
    fireEvent.pointerUp(surface, { button: 0, pointerId: 2, clientX: 400 + 20000, clientY: 300 + 20000 });

    const clampedMetrics = computeViewportMetrics({
      centerLat: getStore().state.centerLat,
      centerLng: getStore().state.centerLng,
      zoom: getStore().state.zoom,
      width: 960,
      height: 640,
    });
    expect(clampedMetrics.mosaicLeft).toBeLessThanOrEqual(0);
    expect(clampedMetrics.mosaicTop).toBeLessThanOrEqual(0);
    expect(clampedMetrics.mosaicLeft + clampedMetrics.mosaicWidth).toBeGreaterThanOrEqual(960);
    expect(clampedMetrics.mosaicTop + clampedMetrics.mosaicHeight).toBeGreaterThanOrEqual(640);
    // Airfields remain within finite screen coordinates
    const lszsPos = latLngToScreen(CANONICAL_AIRFIELDS[0]!.lat, CANONICAL_AIRFIELDS[0]!.lng, clampedMetrics);
    expect(Number.isFinite(lszsPos.x)).toBe(true);
    expect(Number.isFinite(lszsPos.y)).toBe(true);
  });

  it('detects outside-domain selected points and renders outside-domain feedback', async () => {
    const { getStore } = renderStage();

    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    act(() => {
      getStore().actions.selectCoords(35.0, 25.0);
    });

    await waitFor(() => {
      expect(getStore().state.outsideDomain).toBe(true);
    });

    expect(screen.getByTestId('outside-domain-banner').textContent).toContain('Outside ICON-CH domain');
    expect(screen.getByTestId('map-hover-readout').textContent).toContain('Outside ICON-CH domain');
  });

  it('renders sample badge, safety disclaimer, OD-4 tooltip, opacity slider, CVD toggle, and optional tiles', async () => {
    const { getStore } = renderStage();

    await waitFor(() => {
      expect(getStore().state.manifest).not.toBeNull();
    });

    // Attribution footer assertions in sample mode
    expect(screen.getByTestId('sample-mode-badge').textContent).toBe(SAMPLE_ATTRIBUTION);
    expect(screen.getByTestId('map-attribution-footer').textContent).toContain(SAFETY_DISCLAIMER_TEXT);

    // OD-4 BL-wind / LCL formula tooltip
    const od4Btn = screen.getByTestId('od4-tooltip-trigger');
    expect(screen.queryByTestId('od4-tooltip-content')).toBeNull();
    fireEvent.click(od4Btn);
    expect(screen.getByTestId('od4-tooltip-content').textContent).toBe(OD4_FORMULA_TOOLTIP);

    // Opacity slider (30..95%) + CVD toggle + multiply blend
    const overlayCanvas = screen.getByTestId('overlay-canvas');
    expect(overlayCanvas.getAttribute('data-blend-mode')).toBe('multiply');
    expect(overlayCanvas.style.opacity).toBe('0.78');

    fireEvent.change(screen.getByLabelText('Overlay opacity'), { target: { value: '55' } });
    expect(screen.getByTestId('opacity-value').textContent).toBe('55%');
    expect(overlayCanvas.style.opacity).toBe('0.55');

    fireEvent.click(screen.getByLabelText('Colorblind-safe ramp'));
    expect(getStore().state.basemapLayout.cvdSafe).toBe(true);

    // Dark theme disables multiply blend; spread stat shows Spread badge; boundary & labels render vector SVG
    act(() => {
      getStore().actions.setTheme('dark');
      getStore().actions.setStat('spread');
      getStore().actions.setBasemapLayout({ showBoundary: true, showLabels: true });
    });
    expect(screen.getByTestId('overlay-canvas').getAttribute('data-blend-mode')).toBe('normal');
    expect(screen.getByTestId('legend-spread-badge').textContent).toContain('Spread (p90 − p10)');
    expect(screen.getByTestId('map-vector-layer')).toBeTruthy();

    cleanup();

    // Unavailable tile provider renders zero tile images (offline CSP hygiene)
    const offlineTileBase = makeFakeBasemapProvider({ withTiles: true, available: false });
    renderStage({
      basemapProvider: offlineTileBase.provider,
      env: DEFAULT_ENV,
    });
    await waitFor(() => {
      expect(screen.getByTestId('map-attribution-footer')).toBeTruthy();
    });
    expect(screen.queryByTestId('basemap-tiles-layer')).toBeNull();

    cleanup();

    // HTTP mode omits sample badge, and enabled tile provider renders slippy tiles
    const httpClient = makeMockForecastClient({ mode: 'http' });
    const tileBase = makeFakeBasemapProvider({ withTiles: true, available: true });
    renderStage({
      client: httpClient,
      basemapProvider: tileBase.provider,
      env: { dataProvider: 'http', enableLiveTiles: true, enableGmapsBasemap: false },
    });

    await waitFor(() => {
      expect(screen.getByTestId('map-attribution-footer')).toBeTruthy();
    });
    expect(screen.queryByTestId('sample-mode-badge')).toBeNull();
    expect(screen.getByTestId('basemap-tiles-layer').querySelectorAll('img').length).toBeGreaterThan(0);
  });

  it('disables zoom-out at effective cover minimum on wide stages and zooms immediately on first + click', async () => {
    const { getStore, fakeBase } = renderStage({ width: 1656, height: 1028 });

    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    const pill = screen.getByTestId('zoom-level-pill');
    const initialZoom = Number.parseFloat((pill.textContent ?? '').slice(1));
    expect(initialZoom).toBeGreaterThan(7.0);

    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' }) as HTMLButtonElement;
    expect(zoomOutBtn.disabled).toBe(true);

    const zoomInBtn = screen.getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement;
    expect(zoomInBtn.disabled).toBe(false);

    fakeBase.renderSpy.mockClear();
    fireEvent.click(zoomInBtn);

    const nextZoom = Number.parseFloat((pill.textContent ?? '').slice(1));
    expect(nextZoom).toBeGreaterThan(initialZoom);
    expect(zoomOutBtn.disabled).toBe(false);

    // Basemap received the increased zoom immediately so rendered tile scale grew on first click
    const lastRenderCall = fakeBase.renderSpy.mock.calls.at(-1);
    expect(lastRenderCall).toBeDefined();
    const renderedViewport = lastRenderCall![1] as ViewportState;
    expect(renderedViewport.zoom).toBeGreaterThan(initialZoom + 0.35);
  });

  it('attaches non-passive wheel listener on interaction surface, calls preventDefault, and removes it on unmount', async () => {
    const addSpy = vi.spyOn(HTMLDivElement.prototype, 'addEventListener');
    const removeSpy = vi.spyOn(HTMLDivElement.prototype, 'removeEventListener');

    const { getStore, unmount } = renderStage({ width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    const surface = screen.getByTestId('map-interaction-surface');
    const wheelAddCall = addSpy.mock.calls.find(
      ([type, , options]) =>
        type === 'wheel' &&
        typeof options === 'object' &&
        options !== null &&
        (options as AddEventListenerOptions).passive === false,
    );
    expect(wheelAddCall).toBeDefined();

    const wheelEvt = new WheelEvent('wheel', {
      deltaY: -200,
      clientX: 480,
      clientY: 320,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      surface.dispatchEvent(wheelEvt);
    });
    expect(wheelEvt.defaultPrevented).toBe(true);
    expect(getStore().state.zoom).toBeGreaterThan(7.0);

    const registeredHandler = wheelAddCall![1];
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('wheel', registeredHandler);
  });

  it('paints the iso-contour overlay after React.StrictMode mount -> cleanup -> remount', async () => {
    const overlayCtx = makeFake2DContext();
    const basemapCtx = makeFake2DContext();
    const offscreenCtx = makeFake2DContext();

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const testId = this.getAttribute('data-testid');
      if (testId === 'overlay-canvas') return overlayCtx;
      if (testId === 'basemap-canvas') return basemapCtx;
      return offscreenCtx;
    });

    const markSpy = vi.spyOn(performance, 'mark');
    let latestStore: ForecastStoreContextValue | null = null;
    const storage = createPreferencesStorage(null);
    const client = makeMockForecastClient();
    const fakeBase = makeFakeBasemapProvider();

    render(
      <StrictMode>
        <ForecastStoreProvider client={client} env={DEFAULT_ENV} storage={storage} initialSearch="">
          <StoreHarness
            onStore={(s) => {
              latestStore = s;
            }}
          />
          <IsoContourMapStage
            basemapProvider={fakeBase.provider}
            settleDelayMs={60}
            defaultWidth={960}
            defaultHeight={640}
          />
        </ForecastStoreProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(latestStore?.state.layerGrid).not.toBeNull();
    });

    // After StrictMode's mount -> cleanup -> remount cycle, the live renderer must paint the overlay
    const overlayDrawCalls = (overlayCtx.drawImage as ReturnType<typeof vi.fn>).mock.calls.length;
    const overlayPutCalls = (overlayCtx.putImageData as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(overlayDrawCalls + overlayPutCalls).toBeGreaterThan(0);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_START);
    expect(markSpy).toHaveBeenCalledWith(PERF_MARKS.CONTOUR_SETTLE_END);
  });

  it('ignores keyboard zoom shortcuts when ctrlKey, metaKey, or altKey is pressed', async () => {
    const { getStore } = renderStage({ width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    const stageEl = screen.getByTestId('iso-contour-map-stage');
    const pill = screen.getByTestId('zoom-level-pill');
    expect(pill.textContent).toBe('z7.0');

    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      const evt = new KeyboardEvent('keydown', {
        key: '+',
        bubbles: true,
        cancelable: true,
        ...modifier,
      });
      act(() => {
        stageEl.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(false);
      expect(pill.textContent).toBe('z7.0');
    }

    // Zoom in once cleanly without modifiers, then verify Ctrl+0 / Cmd+- do not hijack browser zoom
    fireEvent.keyDown(stageEl, { key: '+' });
    expect(pill.textContent).toBe('z7.5');

    fireEvent.keyDown(stageEl, { key: '-', metaKey: true });
    fireEvent.keyDown(stageEl, { key: '0', ctrlKey: true });
    fireEvent.keyDown(stageEl, { key: '0', altKey: true });
    expect(pill.textContent).toBe('z7.5');
  });

  it('keeps markers and vector layers synchronized via affine transform during multi-tick wheel zoom and clears on settle', async () => {
    const { getStore } = renderStage({ settleDelayMs: 60, width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    // Enable domain outline so vector layer is mounted too
    act(() => {
      getStore().actions.setBasemapLayout({ showBoundary: true });
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const surface = screen.getByTestId('map-interaction-surface');
    const markersLayer = screen.getByTestId('map-markers-layer');
    const vectorLayer = screen.getByTestId('map-vector-layer');
    const pill = screen.getByTestId('zoom-level-pill');

    // Fire 3 rapid wheel ticks within settle window (first commits to store, ticks 2-3 coalesce)
    fireEvent.wheel(surface, { deltaY: -200, clientX: 520, clientY: 320 });
    fireEvent.wheel(surface, { deltaY: -200, clientX: 520, clientY: 320 });
    fireEvent.wheel(surface, { deltaY: -200, clientX: 520, clientY: 320 });

    // Before settle, markers & vectors must already reflect the extra zoom via scale(...) transform
    expect(markersLayer.style.transform).toMatch(/scale\(/);
    expect(vectorLayer.style.transform).toMatch(/scale\(/);
    const scaleMatch = markersLayer.style.transform.match(/scale\(([\d.]+)\)/);
    expect(scaleMatch).not.toBeNull();
    expect(Number.parseFloat(scaleMatch![1]!)).toBeGreaterThan(1.2);
    expect(Number.parseFloat(pill.textContent!.slice(1))).toBeGreaterThan(8.0);

    // After settle, store commits final zoom and imperative transform clears cleanly
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(getStore().state.zoom).toBeGreaterThan(8.0);
    expect(markersLayer.style.transform).toBe('');
    expect(vectorLayer.style.transform).toBe('');
  });

  it('treats external viewport changes before wheel settle as authoritative, cancelling stale settle and redrawing', async () => {
    const { getStore, fakeBase } = renderStage({ settleDelayMs: 60, width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const surface = screen.getByTestId('map-interaction-surface');
    const markersLayer = screen.getByTestId('map-markers-layer');
    const pill = screen.getByTestId('zoom-level-pill');

    // Wheel-zoom two rapid ticks (schedules 60 ms settle at ~z8.0)
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });
    expect(Number.parseFloat(pill.textContent!.slice(1))).toBeGreaterThan(7.8);

    const rendersBeforeExternalReset = fakeBase.renderSpy.mock.calls.length;

    // External viewport reset (e.g. App global '0' shortcut with focus outside stage) BEFORE settle
    act(() => {
      getStore().actions.setViewport({
        zoom: 7.0,
        centerLat: 46.75,
        centerLng: 8.6,
      });
    });

    // Immediately redraws at z7.0, clears overlay transform, and syncs zoom pill
    expect(fakeBase.renderSpy.mock.calls.length).toBeGreaterThan(rendersBeforeExternalReset);
    const lastRenderArgs = fakeBase.renderSpy.mock.calls[fakeBase.renderSpy.mock.calls.length - 1]!;
    expect(lastRenderArgs[1].zoom).toBeCloseTo(7.0, 2);
    expect(pill.textContent).toBe('z7.0');
    expect(markersLayer.style.transform).toBe('');

    // Advancing past the old wheel settle deadline must NOT revert the external reset
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(getStore().state.zoom).toBeCloseTo(7.0, 2);
    expect(pill.textContent).toBe('z7.0');
    expect(markersLayer.style.transform).toBe('');
  });

  it('cancels pending wheel settle when drag starts within 90 ms and avoids double-shifting markers', async () => {
    const { getStore } = renderStage({ settleDelayMs: 60, width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const surface = screen.getByTestId('map-interaction-surface');
    const markersLayer = screen.getByTestId('map-markers-layer');

    // Wheel-zoom two rapid ticks to schedule a 60 ms settle timer at ~z8.0
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });

    const zoomBeforeDrag = getStore().state.zoom;

    // Start dragging within 20 ms (before wheel settle fires)
    act(() => {
      vi.advanceTimersByTime(20);
    });
    fireEvent.pointerDown(surface, { button: 0, pointerId: 3, clientX: 480, clientY: 320 });
    fireEvent.pointerMove(surface, { button: 0, pointerId: 3, clientX: 520, clientY: 340 });

    const transformDuringDrag = markersLayer.style.transform;
    expect(transformDuringDrag).not.toBe('');

    // Advance past the original wheel settle window while STILL dragging
    act(() => {
      vi.advanceTimersByTime(100);
    });

    // Pending wheel settle must have been cancelled — no mid-drag store commit or transform corruption
    expect(getStore().state.zoom).toBe(zoomBeforeDrag);
    expect(markersLayer.style.transform).toBe(transformDuringDrag);

    // Release drag and let settle complete
    fireEvent.pointerUp(surface, { button: 0, pointerId: 3, clientX: 520, clientY: 340 });
    act(() => {
      vi.advanceTimersByTime(80);
    });

    expect(getStore().state.zoom).toBeGreaterThan(7.8);
    expect(markersLayer.style.transform).toBe('');
  });

  it('preserves live viewport and overlay transform when layerGrid, theme, or CVD changes mid-drag or before wheel settle', async () => {
    const { getStore, fakeBase } = renderStage({ settleDelayMs: 60, width: 960, height: 640 });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    // Switch to hourly W* layer and zoom in so drag has room to pan
    act(() => {
      getStore().actions.setLayer('wstar');
      getStore().actions.setViewport({ zoom: 8.6, centerLat: 46.75, centerLng: 8.6 });
    });
    await waitFor(() => {
      expect(getStore().state.layerGrid?.layer).toBe('wstar');
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const surface = screen.getByTestId('map-interaction-surface');
    const markersLayer = screen.getByTestId('map-markers-layer');
    const pill = screen.getByTestId('zoom-level-pill');

    // (a) Drag the map and, while holding the pointer button, trigger a non-viewport state change
    // (toggling theme + CVD + stepping hour) — must redraw at the live dragged viewport, NOT snap back.
    const initialCenterLng = getStore().state.centerLng;
    fireEvent.pointerDown(surface, { button: 0, pointerId: 7, clientX: 480, clientY: 320 });
    fireEvent.pointerMove(surface, { button: 0, pointerId: 7, clientX: 560, clientY: 350 });

    const transformWhileDragging = markersLayer.style.transform;
    expect(transformWhileDragging).toMatch(/translate3d\(/);
    const draggedViewport = fakeBase.renderSpy.mock.calls.at(-1)![1] as ViewportState;
    expect(Math.abs(draggedViewport.centerLng - initialCenterLng)).toBeGreaterThan(0.05);

    fakeBase.renderSpy.mockClear();
    act(() => {
      getStore().actions.setTheme('dark');
      getStore().actions.setBasemapLayout({ cvdSafe: true });
      getStore().actions.stepHour(1);
    });
    // Flush async layerGrid replacement promise for the stepped hour while STILL holding pointer
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Redrew with new hour/layerGrid/theme/CVD at the LIVE dragged viewport and kept markers translated
    expect(fakeBase.renderSpy).toHaveBeenCalled();
    const midDragRedrawViewport = fakeBase.renderSpy.mock.calls.at(-1)![1] as ViewportState;
    expect(midDragRedrawViewport.centerLng).toBeCloseTo(draggedViewport.centerLng, 4);
    expect(midDragRedrawViewport.centerLat).toBeCloseTo(draggedViewport.centerLat, 4);
    expect(markersLayer.style.transform).toBe(transformWhileDragging);

    // Finish drag and settle
    fireEvent.pointerUp(surface, { button: 0, pointerId: 7, clientX: 560, clientY: 350 });
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(markersLayer.style.transform).toBe('');

    // (b) Multi-tick wheel zoom followed by theme/CVD toggle inside the 60 ms settle window
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });
    fireEvent.wheel(surface, { deltaY: -200, clientX: 480, clientY: 320 });
    const liveZoomBeforeToggle = Number.parseFloat(pill.textContent!.slice(1));
    expect(liveZoomBeforeToggle).toBeGreaterThan(9.3);
    expect(markersLayer.style.transform).toMatch(/scale\(/);

    fakeBase.renderSpy.mockClear();
    act(() => {
      getStore().actions.setTheme('light');
      getStore().actions.setBasemapLayout({ cvdSafe: false });
    });

    // Must keep live wheel-zoomed viewport, zoom pill, and scale transform until settle
    expect(fakeBase.renderSpy).toHaveBeenCalled();
    const midWheelRedrawViewport = fakeBase.renderSpy.mock.calls.at(-1)![1] as ViewportState;
    expect(midWheelRedrawViewport.zoom).toBeCloseTo(liveZoomBeforeToggle, 1);
    expect(Number.parseFloat(pill.textContent!.slice(1))).toBeCloseTo(liveZoomBeforeToggle, 1);
    expect(markersLayer.style.transform).toMatch(/scale\(/);

    // After settle, final zoom commits cleanly and transform clears
    act(() => {
      vi.advanceTimersByTime(80);
    });
    expect(getStore().state.zoom).toBeCloseTo(liveZoomBeforeToggle, 1);
    expect(markersLayer.style.transform).toBe('');
  });

  it('offsets hoverCard cleanly below collapsed LayerRail expand pill with zero overlap across all 5 HUD boxes', () => {
    const cases: readonly {
      readonly label: string;
      readonly w: number;
      readonly h: number;
      readonly inspectorOpen: boolean;
      readonly inspectorDock: 'side' | 'bottom';
    }[] = [
      { label: '400x260 bottom floor', w: 400, h: 260, inspectorOpen: true, inspectorDock: 'bottom' },
      { label: '400x260 side', w: 400, h: 260, inspectorOpen: true, inspectorDock: 'side' },
      { label: '400x260 closed', w: 400, h: 260, inspectorOpen: false, inspectorDock: 'side' },
      { label: '400x600 narrow-desktop auto-collapse', w: 400, h: 600, inspectorOpen: true, inspectorDock: 'side' },
      { label: '400x600 bottom', w: 400, h: 600, inspectorOpen: true, inspectorDock: 'bottom' },
      { label: '480x800 narrow-desktop auto-collapse', w: 480, h: 800, inspectorOpen: true, inspectorDock: 'side' },
      { label: '480x800 bottom', w: 480, h: 800, inspectorOpen: true, inspectorDock: 'bottom' },
      { label: '1280x800 desktop side', w: 1280, h: 800, inspectorOpen: true, inspectorDock: 'side' },
      { label: '1280x800 desktop bottom', w: 1280, h: 800, inspectorOpen: true, inspectorDock: 'bottom' },
    ];

    for (const c of cases) {
      const collapsedLayout = computeHudLayout({
        stageWidth: c.w,
        stageHeight: c.h,
        inspectorOpen: c.inspectorOpen,
        inspectorDock: c.inspectorDock,
        railCollapsed: true,
      });
      expect(collapsedLayout.hoverTopPx, `${c.label}: hoverTopPx`).toBeGreaterThanOrEqual(54);

      const boxes = computeHudBoundingBoxes(c.w, c.h, collapsedLayout);
      expect(boxes.expandPill, `${c.label}: expandPill defined`).toEqual({
        left: 12,
        top: 12,
        right: 120,
        bottom: 46,
      });

      const entries = [
        ['expandPill', boxes.expandPill!],
        ['hoverCard', boxes.hoverCard],
        ['legend', boxes.legend],
        ['zoomControls', boxes.zoomControls],
        ['attribution', boxes.attribution],
      ] as const;

      for (const [name, rect] of entries) {
        expect(rect.left, `${c.label} ${name}.left`).toBeGreaterThanOrEqual(0);
        expect(rect.top, `${c.label} ${name}.top`).toBeGreaterThanOrEqual(0);
        expect(rect.right, `${c.label} ${name}.right`).toBeLessThanOrEqual(c.w);
        expect(rect.bottom, `${c.label} ${name}.bottom`).toBeLessThanOrEqual(c.h);
      }

      for (let i = 0; i < entries.length; i += 1) {
        for (let j = i + 1; j < entries.length; j += 1) {
          const [nameA, rectA] = entries[i]!;
          const [nameB, rectB] = entries[j]!;
          expect(
            rectsOverlap(rectA, rectB),
            `${c.label}: ${nameA} ${JSON.stringify(rectA)} overlaps ${nameB} ${JSON.stringify(rectB)}`,
          ).toBe(false);
        }
      }

      // Expanded rail keeps hoverTopPx at edge padding (12px) and omits expandPill
      const expandedLayout = computeHudLayout({
        stageWidth: c.w,
        stageHeight: c.h,
        inspectorOpen: c.inspectorOpen,
        inspectorDock: c.inspectorDock,
        railCollapsed: false,
      });
      expect(expandedLayout.hoverTopPx, `${c.label}: expanded hoverTopPx`).toBe(12);
      const expandedBoxes = computeHudBoundingBoxes(c.w, c.h, expandedLayout);
      expect(expandedBoxes.expandPill).toBeUndefined();
    }

    // Custom 32px-tall expand pill (matching paneLayout.RAIL_EXPAND_PILL_BOX) offsets hoverTopPx to 52px
    const customLayout = computeHudLayout({
      stageWidth: 400,
      stageHeight: 260,
      inspectorOpen: true,
      inspectorDock: 'bottom',
      railCollapsed: true,
      railExpandPillBox: { left: 12, top: 12, width: 108, height: 32 },
    });
    expect(customLayout.hoverTopPx).toBe(52);
    const customBoxes = computeHudBoundingBoxes(400, 260, customLayout);
    expect(customBoxes.expandPill).toEqual({ left: 12, top: 12, right: 120, bottom: 44 });
    expect(rectsOverlap(customBoxes.expandPill!, customBoxes.hoverCard)).toBe(false);
    expect(rectsOverlap(customBoxes.hoverCard, customBoxes.attribution)).toBe(false);

    // Invalid custom railExpandPillBox fails closed with RangeError
    expect(() =>
      computeHudLayout({
        stageWidth: 400,
        stageHeight: 260,
        inspectorOpen: true,
        inspectorDock: 'side',
        railCollapsed: true,
        railExpandPillBox: { left: -1, top: 12, width: 108, height: 34 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      computeHudLayout({
        stageWidth: 400,
        stageHeight: 260,
        inspectorOpen: true,
        inspectorDock: 'side',
        railCollapsed: true,
        railExpandPillBox: { left: 12, top: 12, width: 0, height: 34 },
      }),
    ).toThrow(RangeError);
  });

  it('applies computed hoverTopPx in MapHoverReadout when railCollapsed toggles and avoids hardcoded top in MapStage.css', async () => {
    const { getStore, rerenderStage } = renderStage({
      width: 400,
      height: 600,
      railCollapsed: false,
    });
    await waitFor(() => {
      expect(getStore().state.selectedAnalysis).not.toBeNull();
    });

    const hoverExpanded = screen.getByTestId('map-hover-readout');
    expect(hoverExpanded.style.top).toBe('12px');
    expect(screen.getByTestId('iso-contour-map-stage').getAttribute('data-rail-collapsed')).toBe('false');

    rerenderStage({ railCollapsed: true });

    const hoverCollapsed = screen.getByTestId('map-hover-readout');
    expect(Number.parseFloat(hoverCollapsed.style.top)).toBeGreaterThanOrEqual(54);
    expect(screen.getByTestId('iso-contour-map-stage').getAttribute('data-rail-collapsed')).toBe('true');

    // Static CSS guard: .wf2-hover-card must never hardcode top: and .wf2-map-stage must allow 260px bottom floor
    const proc = (globalThis as { process?: NodeProcessLike }).process;
    const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
    const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
    if (proc && fs && path) {
      const css = fs.readFileSync(path.resolve(proc.cwd(), 'src/map/stage/MapStage.css'), 'utf8');
      const hoverRuleMatch = css.match(/\.wf2-hover-card\s*\{[^}]*\}/);
      expect(hoverRuleMatch).not.toBeNull();
      expect(hoverRuleMatch![0]).not.toMatch(/\btop\s*:/);
      const stageRuleMatch = css.match(/\.wf2-map-stage\s*\{[^}]*\}/);
      expect(stageRuleMatch).not.toBeNull();
      expect(stageRuleMatch![0]).toMatch(/min-height:\s*260px/);
      expect(stageRuleMatch![0]).not.toMatch(/\bz-index\s*:/);
    }
  });

  it('uses Stage 1 cached blits with anchored center while isResizing={true} and settles crisp Stage 2 within <= 100 ms', async () => {
    const observers: Array<{
      callback: ResizeObserverCallback;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeResizeObserver {
      readonly callback: ResizeObserverCallback;
      readonly observe = vi.fn();
      readonly unobserve = vi.fn();
      readonly disconnect = vi.fn();
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        observers.push({ callback: cb, disconnect: this.disconnect });
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const triggerResize = (width: number, height: number) => {
      const entry = {
        contentRect: { width, height } as DOMRectReadOnly,
      } as ResizeObserverEntry;
      act(() => {
        for (const obs of observers) {
          obs.callback([entry], {} as ResizeObserver);
        }
      });
    };

    const { getStore, fakeBase, rerenderStage } = renderStage({
      width: 960,
      height: 640,
      isResizing: false,
    });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    // Zoom in slightly and center at a non-default Alpine point to prove center anchoring during resize
    act(() => {
      getStore().actions.setViewport({ zoom: 8.5, centerLat: 46.65, centerLng: 9.1 });
    });

    const initialRenderCall = fakeBase.renderSpy.mock.calls.at(-1)!;
    const anchoredViewport = initialRenderCall[1] as ViewportState;
    expect(anchoredViewport.centerLat).toBeCloseTo(46.65, 3);
    expect(anchoredViewport.centerLng).toBeCloseTo(9.1, 3);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const markSpy = vi.spyOn(performance, 'mark');
    markSpy.mockClear();
    fakeBase.renderSpy.mockClear();

    // Begin drag-resizing: emit 4 rapid ResizeObserver dimension updates
    rerenderStage({ isResizing: true });
    expect(screen.getByTestId('iso-contour-map-stage').getAttribute('data-resizing')).toBe('true');

    for (const nextW of [840, 720, 560, 440]) {
      triggerResize(nextW, 640);
      const rendered = fakeBase.renderSpy.mock.calls.at(-1)![1] as ViewportState;
      expect(rendered.width).toBe(nextW);
      expect(rendered.height).toBe(640);
      expect(rendered.centerLat).toBeCloseTo(anchoredViewport.centerLat, 3);
      expect(rendered.centerLng).toBeCloseTo(anchoredViewport.centerLng, 3);
    }

    const overlayCanvas = screen.getByTestId('overlay-canvas') as HTMLCanvasElement;
    expect(overlayCanvas.width).toBe(440);
    expect(overlayCanvas.height).toBe(640);

    // Stage 1 fast blits MUST run during drag, and Stage 2 MUST NOT run during drag
    const panMarks = markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.PAN_FRAME);
    const settleStartsDuringDrag = markSpy.mock.calls.filter(
      ([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START,
    );
    expect(panMarks.length).toBeGreaterThanOrEqual(4);
    expect(settleStartsDuringDrag.length).toBe(0);

    // Transition isResizing true -> false: must settle crisp Stage 2 within <= 100 ms
    rerenderStage({ isResizing: false });
    expect(screen.getByTestId('iso-contour-map-stage').getAttribute('data-resizing')).toBe('false');
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(0);

    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(1);
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_END).length,
    ).toBe(1);
  });

  it('cancels pending resize settle timers cleanly on renewed drag and component unmount, and settles discrete resizes', async () => {
    const observers: Array<{
      callback: ResizeObserverCallback;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeResizeObserver {
      readonly callback: ResizeObserverCallback;
      readonly observe = vi.fn();
      readonly unobserve = vi.fn();
      readonly disconnect = vi.fn();
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        observers.push({ callback: cb, disconnect: this.disconnect });
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const triggerResize = (width: number, height: number) => {
      const entry = {
        contentRect: { width, height } as DOMRectReadOnly,
      } as ResizeObserverEntry;
      act(() => {
        for (const obs of observers) {
          obs.callback([entry], {} as ResizeObserver);
        }
      });
    };

    const { getStore, rerenderStage, unmount } = renderStage({
      width: 960,
      height: 640,
      isResizing: false,
    });
    await waitFor(() => {
      expect(getStore().state.layerGrid).not.toBeNull();
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const markSpy = vi.spyOn(performance, 'mark');
    markSpy.mockClear();

    // 1. Renewed drag cancels pending settle timer from previous drag release
    rerenderStage({ isResizing: true });
    triggerResize(700, 640);
    rerenderStage({ isResizing: false });

    act(() => {
      vi.advanceTimersByTime(25);
    });
    // Start a renewed drag before the settle timer fires
    rerenderStage({ isResizing: true });
    triggerResize(620, 640);

    // Advance well past 100 ms while renewed drag is active: ZERO Stage 2 passes may fire
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(0);

    // Release renewed drag and verify crisp Stage 2 settles once within <= 100 ms
    rerenderStage({ isResizing: false });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(1);

    // 2. Discrete resize steps (e.g. keyboard Arrow resize with isResizing={false}) coalesce to 1 Stage 2 settle
    markSpy.mockClear();
    triggerResize(604, 640);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    triggerResize(588, 640);
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.PAN_FRAME).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(0);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(1);

    // 3. Starting isResizing while a wheel settle is pending cancels the wheel settle without
    //    blocking the subsequent resize-end Stage 2 settle.
    markSpy.mockClear();
    const surface = screen.getByTestId('map-interaction-surface');
    fireEvent.wheel(surface, { deltaY: -200, clientX: 290, clientY: 320 });
    rerenderStage({ isResizing: true });
    triggerResize(540, 640);
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(0);
    rerenderStage({ isResizing: false });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(1);

    // 4. Unmount while a settle timer is pending cancels timer & disconnects ResizeObserver cleanly
    markSpy.mockClear();
    rerenderStage({ isResizing: true });
    triggerResize(520, 640);
    rerenderStage({ isResizing: false });
    unmount();

    for (const obs of observers) {
      expect(obs.disconnect).toHaveBeenCalled();
    }
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(
      markSpy.mock.calls.filter(([name]) => name === PERF_MARKS.CONTOUR_SETTLE_START).length,
    ).toBe(0);
  });
});
