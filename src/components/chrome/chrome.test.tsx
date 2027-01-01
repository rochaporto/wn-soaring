import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Wf2Env } from '../../contracts/env';
import type {
  CycleManifest,
  DataMode,
  DemoScenario,
  DomainPeaksRequest,
  DomainPeaksSummary,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  TerrainElevationGrid,
} from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS, DOMAIN_BOUNDS, modelForDay } from '../../domain/geo';
import {
  createPreferencesStorage,
  ForecastStoreProvider,
  RAIL_EXPAND_PILL_BOX,
  useForecastStore,
  type ForecastStoreContextValue,
  type StorageLike,
} from '../../state';
import {
  DaylightScrubber,
  LayerRail,
  LayerRailExpandPill,
  MapLayoutPopover,
  SplitHandle,
  TopHeader,
  type LayerRailExpandPillProps,
  type SplitHandleProps,
} from './index';

interface FakeClientOptions {
  readonly mode?: DataMode;
  readonly stale?: boolean;
  readonly highSpread?: boolean;
  readonly pfdSpreadMaxKm?: number;
  readonly hcritSpreadMaxM?: number;
}

function createMemoryStorage(): {
  readonly backing: StorageLike;
  readonly raw: Map<string, string>;
} {
  const raw = new Map<string, string>();
  const backing: StorageLike = {
    getItem(key: string) {
      return raw.has(key) ? raw.get(key)! : null;
    },
    setItem(key: string, value: string) {
      raw.set(key, value);
    },
    removeItem(key: string) {
      raw.delete(key);
    },
  };
  return { backing, raw };
}

function createFakeClient(options: FakeClientOptions = {}): ForecastDataClient {
  const mode: DataMode = options.mode ?? 'sample';
  const stale = options.stale ?? false;
  const highSpread = options.highSpread ?? false;
  const pfdSpreadMaxKm = options.pfdSpreadMaxKm ?? (highSpread ? 195 : 110);
  const hcritSpreadMaxM = options.hcritSpreadMaxM ?? (highSpread ? 720 : 350);

  return {
    mode,
    async getLatestManifest(scenario?: DemoScenario): Promise<CycleManifest> {
      const isStale = stale || scenario === 'error';
      return {
        schema_version: 1,
        data_mode: mode,
        updated_utc: '2026-12-30T05:18:00Z',
        models: {
          'icon-ch1': {
            init_time: '2026-12-30T03:00:00Z',
            resolution_km: 1.0,
            members: 11,
            horizon_hours: 33,
            stale: isStale,
          },
          'icon-ch2': {
            init_time: '2026-12-30T00:00:00Z',
            resolution_km: 2.1,
            members: 21,
            horizon_hours: 120,
            stale: isStale,
          },
        },
        airfields: CANONICAL_AIRFIELDS,
        title: 'WF-2 Alpine Soaring Forecast',
        source: 'Sample fixture',
        disclaimer: 'Sample forecast data (offline prototype) · v1 thermal layers only',
      };
    },

    async getTerrainGrid(): Promise<TerrainElevationGrid> {
      return {
        width: 4,
        height: 4,
        bounds: DOMAIN_BOUNDS,
        hsurf_m: new Uint16Array(16).fill(800),
      };
    },

    async getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid> {
      const values = new Uint8Array(16).fill(req.scenario === 'empty' ? 0 : 120);
      return {
        layer: req.layer,
        stat: req.stat,
        model: modelForDay(req.day),
        day: req.day,
        hour: req.hour,
        polar: req.polar,
        width: 4,
        height: 4,
        bounds: DOMAIN_BOUNDS,
        values,
        hsurf_m: new Uint16Array(16).fill(800),
        maxValue: req.scenario === 'empty' ? 0 : 600,
      };
    },

    async getDomainPeaks(req: DomainPeaksRequest): Promise<DomainPeaksSummary> {
      if (req.scenario === 'empty') {
        return {
          day: req.day,
          hour: req.hour,
          stat: req.stat,
          polar: req.polar,
          peaks: { pfd: 0, wstar: 0.2, hcrit: 1200, xc: 0 },
          pfdSpreadMaxKm: 20,
          hcritSpreadMaxM: 100,
          highSpread: false,
        };
      }
      return {
        day: req.day,
        hour: req.hour,
        stat: req.stat,
        polar: req.polar,
        peaks: {
          pfd: req.polar === 'club' ? 545 : 685,
          wstar: 3.4,
          hcrit: 3450,
          xc: req.polar === 'club' ? 94 : 118,
        },
        pfdSpreadMaxKm,
        hcritSpreadMaxM,
        highSpread,
      };
    },

    async getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse> {
      const airfield = CANONICAL_AIRFIELDS.find(
        (af) => Math.abs(af.lat - req.lat) < 0.05 && Math.abs(af.lng - req.lng) < 0.05,
      );
      const skewtByHour: Record<number, PointAnalysisResponse['skewt_by_hour'][number]> = {};
      for (const h of DAYLIGHT_HOURS) {
        skewtByHour[h] = {
          hour: h,
          p_hpa: [1000, 850, 700, 500, 300],
          alt_m: [110, 1450, 3010, 5570, 9160],
          t_c: [20, 10, 0, -18, -44],
          td_c: [10, 2, -8, -28, -54],
          u_ms: [2, 5, 8, 12, 18],
          v_ms: [1, 2, 3, 4, 5],
          lcl_m: 2600,
          zero_lvl_m: 3100,
          hcrit_msl_m: 3200,
          bl_wind_kt: 12,
          bl_wind_dir_deg: 240,
        };
      }
      return {
        lat: req.lat,
        lng: req.lng,
        hsurf_m: airfield?.elev_m ?? 900,
        inside_domain: true,
        model: modelForDay(req.day),
        day: req.day,
        ...(airfield ? { airfield } : {}),
        attribution: 'Sample forecast data (offline prototype)',
        disclaimer: 'Sample forecast data (offline prototype) · v1 thermal layers only',
        hours: [...DAYLIGHT_HOURS],
        pfd_by_polar: {
          club: { p10: 360, p50: 480, p90: 480 + pfdSpreadMaxKm - 120 },
          '15m': { p10: 420, p50: 560, p90: 560 + pfdSpreadMaxKm - 140 },
          '18m': { p10: 480, p50: 640, p90: 480 + pfdSpreadMaxKm },
          open: { p10: 540, p50: 710, p90: 540 + pfdSpreadMaxKm },
        },
        wstar: DAYLIGHT_HOURS.map(() => 2.5),
        hcrit_msl: DAYLIGHT_HOURS.map(() => 3200),
        hcrit_agl: DAYLIGHT_HOURS.map(() => 1500),
        hcrit_p10_msl: DAYLIGHT_HOURS.map(() => 2900),
        hcrit_p90_msl: DAYLIGHT_HOURS.map(() => 2900 + hcritSpreadMaxM),
        xc_by_polar: {
          club: DAYLIGHT_HOURS.map(() => 84),
          '15m': DAYLIGHT_HOURS.map(() => 98),
          '18m': DAYLIGHT_HOURS.map(() => 112),
          open: DAYLIGHT_HOURS.map(() => 126),
        },
        skewt_by_hour: skewtByHour,
      };
    },
  };
}

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

function StoreObserver({ onUpdate }: { readonly onUpdate: (ctx: ForecastStoreContextValue) => void }) {
  const ctx = useForecastStore();
  onUpdate(ctx);
  return null;
}

function renderWithStore(
  ui: ReactNode,
  options: {
    readonly client?: ForecastDataClient;
    readonly env?: Wf2Env;
    readonly initialSearch?: string;
    readonly storage?: ReturnType<typeof createPreferencesStorage>;
    readonly onStore?: (ctx: ForecastStoreContextValue) => void;
  } = {},
) {
  const client = options.client ?? createFakeClient();
  const env = options.env ?? DEFAULT_ENV;
  const mem = createMemoryStorage();
  const storage = options.storage ?? createPreferencesStorage(mem.backing);
  let latestStore: ForecastStoreContextValue | null = null;

  const result = render(
    <ForecastStoreProvider
      client={client}
      env={env}
      initialSearch={options.initialSearch ?? ''}
      storage={storage}
    >
      <StoreObserver
        onUpdate={(ctx) => {
          latestStore = ctx;
          options.onStore?.(ctx);
        }}
      />
      {ui}
    </ForecastStoreProvider>,
  );

  return {
    ...result,
    storage,
    rawStorage: mem.raw,
    getStore: (): ForecastStoreContextValue => {
      if (!latestStore) throw new Error('Store not initialized');
      return latestStore;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-theme');
});

describe('TopHeader', () => {
  it('displays ICON-CH1 on Today and swaps model chip and DD MON YYYY pill across +1..+4', async () => {
    renderWithStore(<TopHeader />);

    const datePill = await waitFor(() => {
      const el = screen.getByTestId('forecast-date-pill');
      expect(el.textContent).toBe('30 DEC 2026');
      return el;
    });

    expect(screen.getByTestId('model-chip').textContent).toContain('ICON-CH1 · 1 km · 11m');
    expect(screen.getByTestId('freshness-pill').textContent).toContain('03Z CH1');
    expect(screen.getByTestId('sample-badge').textContent).toBe('Sample');

    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getByTestId('model-chip').textContent).toContain('ICON-CH2 · 2.1 km · 21m');
    expect(datePill.textContent).toBe('31 DEC 2026');
    expect(screen.getByTestId('freshness-pill').textContent).toContain('00Z CH2');

    fireEvent.click(screen.getByRole('button', { name: '+2' }));
    expect(screen.getByTestId('model-chip').textContent).toContain('ICON-CH2 · 2.1 km · 21m');
    expect(datePill.textContent).toBe('01 JAN 2027');

    fireEvent.click(screen.getByRole('button', { name: '+4' }));
    expect(screen.getByTestId('model-chip').textContent).toContain('ICON-CH2 · 2.1 km · 21m');
    expect(datePill.textContent).toBe('03 JAN 2027');

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByTestId('model-chip').textContent).toContain('ICON-CH1 · 1 km · 11m');
    expect(datePill.textContent).toBe('30 DEC 2026');
  });

  it('hides Sample badge in http mode and shows stale freshness state when cycle is stale', async () => {
    renderWithStore(<TopHeader />, {
      client: createFakeClient({ mode: 'http', stale: true }),
    });

    await waitFor(() => {
      expect(screen.getByTestId('freshness-pill').textContent).toContain('Stale');
    });
    expect(screen.queryByTestId('sample-badge')).toBeNull();
  });

  it('persists glider class, Metric/Aviation units, and Light/Dark theme via ForecastStore', async () => {
    const { getStore, storage } = renderWithStore(<TopHeader />);

    await waitFor(() => {
      expect(screen.getByTestId('forecast-date-pill').textContent).toBe('30 DEC 2026');
    });

    const polarSelect = screen.getByLabelText(/glider class/i) as HTMLSelectElement;
    expect(polarSelect.value).toBe('18m');
    fireEvent.change(polarSelect, { target: { value: 'club' } });
    expect(getStore().state.polar).toBe('club');
    expect(storage.read().polar).toBe('club');

    fireEvent.click(screen.getByRole('button', { name: 'Aviation' }));
    expect(getStore().state.units).toBe('aviation');
    expect(storage.read().units).toBe('aviation');

    const themeBtn = screen.getByTestId('theme-toggle');
    expect(getStore().state.theme).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    fireEvent.click(themeBtn);
    expect(getStore().state.theme).toBe('dark');
    expect(storage.read().theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    fireEvent.click(themeBtn);
    expect(getStore().state.theme).toBe('light');
    expect(storage.read().theme).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('toggles Map layout popover callback and Inspector open state', async () => {
    const onToggleMapLayout = vi.fn();
    const { getStore } = renderWithStore(
      <TopHeader mapLayoutOpen={false} onToggleMapLayout={onToggleMapLayout} />,
    );

    const mapLayoutBtn = screen.getByRole('button', { name: /map layout/i });
    expect(mapLayoutBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(mapLayoutBtn);
    expect(onToggleMapLayout).toHaveBeenCalledTimes(1);

    const inspectorBtn = screen.getByRole('button', { name: /inspector/i });
    expect(getStore().state.inspectorOpen).toBe(true);
    expect(inspectorBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(inspectorBtn);
    expect(getStore().state.inspectorOpen).toBe(false);
    expect(inspectorBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('copies and surfaces the full deep-link URL with confirmation feedback on Share view', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onShareUrl = vi.fn();

    renderWithStore(
      <TopHeader shareBaseUrl="https://soaring.example.test/app" onShareUrl={onShareUrl} />,
      { initialSearch: '?layer=wstar&day=2&hour=15&stat=p90&polar=open' },
    );

    fireEvent.click(screen.getByRole('button', { name: /share view/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });

    const copiedUrl = writeText.mock.calls[0]![0] as string;
    expect(copiedUrl).toContain('https://soaring.example.test/app?');
    expect(copiedUrl).toContain('layer=wstar');
    expect(copiedUrl).toContain('day=2');
    expect(copiedUrl).toContain('hour=15');
    expect(copiedUrl).toContain('stat=p90');
    expect(copiedUrl).toContain('polar=open');
    expect(onShareUrl).toHaveBeenCalledWith(copiedUrl, true);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain(copiedUrl);
  });

  it('still surfaces the full deep-link URL gracefully if clipboard write fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderWithStore(<TopHeader shareBaseUrl="https://soaring.example.test/" />);
    fireEvent.click(screen.getByRole('button', { name: /share view/i }));

    const status = await waitFor(() => screen.getByRole('status'));
    expect(status.textContent).toContain('https://soaring.example.test/?');
    expect(status.textContent).toContain('layer=pfd');
  });
});

describe('LayerRail', () => {
  it('renders 4 single-select layers with active polar label and OD-4 BL-wind/LCL tooltip on PFD and XC', async () => {
    const { getStore } = renderWithStore(<LayerRail />);

    await waitFor(() => {
      expect(screen.getByTestId('layer-btn-pfd').textContent).toContain('685 km');
    });

    const pfdBtn = screen.getByTestId('layer-btn-pfd');
    const wstarBtn = screen.getByTestId('layer-btn-wstar');
    const hcritBtn = screen.getByTestId('layer-btn-hcrit');
    const xcBtn = screen.getByTestId('layer-btn-xc');

    expect(pfdBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pfdBtn.textContent).toContain('18m');
    expect(xcBtn.textContent).toContain('18m');
    expect(pfdBtn.getAttribute('title')).toMatch(/BL.*wind.*LCL|LCL.*BL.*wind/i);
    expect(xcBtn.getAttribute('title')).toMatch(/BL.*wind.*LCL|LCL.*BL.*wind/i);
    expect(wstarBtn.getAttribute('title') ?? '').not.toMatch(/OD-4/);
    expect(hcritBtn.getAttribute('title') ?? '').not.toMatch(/OD-4/);

    fireEvent.click(wstarBtn);
    expect(getStore().state.layer).toBe('wstar');
    expect(wstarBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pfdBtn.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      getStore().actions.setPolar('club');
    });
    await waitFor(() => {
      expect(pfdBtn.textContent).toContain('Club');
      expect(xcBtn.textContent).toContain('Club');
    });
  });

  it('switches ensemble stat via segmented controls and High spread warning pill', async () => {
    const { getStore } = renderWithStore(<LayerRail />, {
      client: createFakeClient({ highSpread: true, pfdSpreadMaxKm: 195 }),
    });

    const highSpreadBtn = await waitFor(() => screen.getByTestId('high-spread-pill'));
    expect(highSpreadBtn.textContent).toMatch(/high spread/i);
    expect(getStore().state.stat).toBe('p50');

    // Clicking High spread switches directly to p10, then toggles to p90 on next click.
    fireEvent.click(highSpreadBtn);
    expect(getStore().state.stat).toBe('p10');

    const updatedHighSpreadBtn = await waitFor(() => {
      const btn = screen.getByTestId('high-spread-pill');
      expect(btn.textContent).toMatch(/viewing p10/i);
      return btn;
    });
    fireEvent.click(updatedHighSpreadBtn);
    expect(getStore().state.stat).toBe('p90');

    fireEvent.click(screen.getByRole('button', { name: 'Spread' }));
    expect(getStore().state.stat).toBe('spread');
  });

  it('formats layer peaks and airfield elevations in Aviation units when toggled', async () => {
    const { getStore } = renderWithStore(<LayerRail />);

    await waitFor(() => {
      expect(screen.getByTestId('layer-btn-wstar').textContent).toContain('3.4 m/s');
      expect(screen.getByTestId('layer-btn-hcrit').textContent).toContain('3,450 m');
      expect(screen.getByTestId('layer-btn-xc').textContent).toContain('118 km/h');
    });

    act(() => {
      getStore().actions.setUnits('aviation');
    });

    await waitFor(() => {
      expect(screen.getByTestId('layer-btn-wstar').textContent).toContain('kt');
      expect(screen.getByTestId('layer-btn-hcrit').textContent).toContain('ft');
      expect(screen.getByTestId('layer-btn-xc').textContent).toContain('kt');
      expect(screen.getByRole('button', { name: /LSZS/ }).textContent).toContain('ft');
    });
  });

  it('hides High spread pill when selectIsHighSpread is false', async () => {
    renderWithStore(<LayerRail />, {
      client: createFakeClient({ highSpread: false, pfdSpreadMaxKm: 90, hcritSpreadMaxM: 300 }),
    });

    await waitFor(() => {
      expect(screen.getByTestId('layer-btn-pfd').textContent).toContain('685 km');
    });
    expect(screen.queryByTestId('high-spread-pill')).toBeNull();
  });

  it('renders Iter 2/3 roadmap badges, all 7 canonical airfields, and removable localPins', async () => {
    const mem = createMemoryStorage();
    const storage = createPreferencesStorage(mem.backing);
    storage.addLocalPin({ id: 'pin-bernina', label: 'Bernina Pass', lat: 46.41, lng: 10.02 });

    const { getStore } = renderWithStore(<LayerRail />, { storage });

    expect(screen.getByText(/Iter 2/i)).toBeTruthy();
    expect(screen.getByText(/Iter 3/i)).toBeTruthy();

    for (const af of CANONICAL_AIRFIELDS) {
      expect(screen.getByRole('button', { name: new RegExp(af.id) })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('button', { name: /LOWI/ }));
    expect(getStore().state.selectedPoint).toEqual({
      kind: 'airfield',
      id: 'LOWI',
      lat: 47.26,
      lng: 11.34,
    });

    const pinJumpBtn = screen.getByRole('button', { name: /^★ Bernina Pass/ });
    fireEvent.click(pinJumpBtn);
    expect(getStore().state.selectedPoint).toEqual({
      kind: 'coords',
      lat: 46.41,
      lng: 10.02,
    });

    const removeBtn = screen.getByRole('button', { name: /Remove pin Bernina Pass/i });
    fireEvent.click(removeBtn);
    expect(getStore().state.localPins).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^★ Bernina Pass/ })).toBeNull();
  });

  it('omits the desktop collapse toggle when onToggleCollapse is not supplied', () => {
    renderWithStore(<LayerRail />);
    expect(screen.queryByTestId('layer-rail-collapse-btn')).toBeNull();
  });

  it('exposes the collapse toggle with aria-expanded state and obeys disableCollapseControls', () => {
    const onToggleCollapse = vi.fn();
    renderWithStore(
      <LayerRail collapsed={false} onToggleCollapse={onToggleCollapse} />,
    );

    const collapseBtn = screen.getByTestId('layer-rail-collapse-btn') as HTMLButtonElement;
    expect(collapseBtn.getAttribute('aria-label')).toBe('Collapse layers panel');
    expect(collapseBtn.getAttribute('aria-expanded')).toBe('true');
    expect(collapseBtn.disabled).toBe(false);
    expect(collapseBtn.getAttribute('tabindex')).toBeNull();

    fireEvent.click(collapseBtn);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);

    cleanup();
    renderWithStore(
      <LayerRail collapsed={true} onToggleCollapse={onToggleCollapse} />,
    );
    const collapsedBtn = screen.getByTestId('layer-rail-collapse-btn') as HTMLButtonElement;
    expect(collapsedBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByLabelText('Soaring layers and uncertainty').getAttribute('data-collapsed')).toBe('true');

    cleanup();
    onToggleCollapse.mockClear();
    renderWithStore(
      <LayerRail
        collapsed={false}
        onToggleCollapse={onToggleCollapse}
        disableCollapseControls={true}
      />,
    );
    const disabledBtn = screen.getByTestId('layer-rail-collapse-btn') as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    expect(disabledBtn.tabIndex).toBe(-1);
    fireEvent.click(disabledBtn);
    expect(onToggleCollapse).not.toHaveBeenCalled();
  });
});

describe('LayerRailExpandPill', () => {
  it('exposes aria-expanded="false", default accessible label, and calls onExpand on click', () => {
    const onExpand = vi.fn();
    const props: LayerRailExpandPillProps = { onExpand };
    render(<LayerRailExpandPill {...props} />);

    const btn = screen.getByTestId('layer-rail-expand-btn') as HTMLButtonElement;
    expect(btn.classList.contains('wf2-rail-expand-pill')).toBe(true);
    expect(btn.getAttribute('aria-label')).toBe('Expand layers panel');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.textContent).toContain('Layers');
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute('tabindex')).toBeNull();

    fireEvent.click(btn);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('obeys disabled (RBAC inertness) and custom ariaLabel', () => {
    const onExpand = vi.fn();
    render(
      <LayerRailExpandPill
        onExpand={onExpand}
        disabled={true}
        ariaLabel="Show soaring layers panel"
      />,
    );

    const btn = screen.getByTestId('layer-rail-expand-btn') as HTMLButtonElement;
    expect(btn.getAttribute('aria-label')).toBe('Show soaring layers panel');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.disabled).toBe(true);
    expect(btn.tabIndex).toBe(-1);

    fireEvent.click(btn);
    expect(onExpand).not.toHaveBeenCalled();
  });
});

describe('DaylightScrubber', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('disables strictly via selectIsScrubberDisabled on pfd + meteogram/closed, and re-enables on skewt/split or hourly layer', () => {
    const { getStore } = renderWithStore(<DaylightScrubber />);

    const slider = screen.getByRole('slider', { name: /daylight hour/i }) as HTMLInputElement;
    const playBtn = screen.getByRole('button', { name: /play daylight animation/i }) as HTMLButtonElement;
    const prevBtn = screen.getByRole('button', { name: /previous hour/i }) as HTMLButtonElement;
    const nextBtn = screen.getByRole('button', { name: /next hour/i }) as HTMLButtonElement;
    const region = screen.getByRole('region', { name: /daylight hour scrubber/i });

    // Default: layer='pfd', inspectorOpen=true, inspectorView='meteogram' -> DISABLED
    expect(slider.disabled).toBe(true);
    expect(playBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(true);
    expect(region.getAttribute('title')).toMatch(/PFD|Skew-T|Split/i);

    // Closed inspector on pfd -> still DISABLED
    act(() => {
      getStore().actions.setInspectorOpen(false);
    });
    expect(slider.disabled).toBe(true);

    // Open inspector + Skew-T on pfd -> RE-ENABLED
    act(() => {
      getStore().actions.setInspectorOpen(true);
      getStore().actions.setInspectorView('skewt');
    });
    expect(slider.disabled).toBe(false);
    expect(playBtn.disabled).toBe(false);
    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(false);

    // Split view on pfd -> RE-ENABLED
    act(() => {
      getStore().actions.setInspectorView('split');
    });
    expect(slider.disabled).toBe(false);

    // Back to meteogram on pfd -> DISABLED again
    act(() => {
      getStore().actions.setInspectorView('meteogram');
    });
    expect(slider.disabled).toBe(true);

    // Hourly layer (wstar) with closed inspector -> ENABLED
    act(() => {
      getStore().actions.setInspectorOpen(false);
      getStore().actions.setLayer('wstar');
    });
    expect(slider.disabled).toBe(false);
  });

  it('scrubs 08:00-19:00 via slider, prev/next, keyboard arrows, and play/pause loop', () => {
    const { getStore } = renderWithStore(<DaylightScrubber playIntervalMs={500} />, {
      initialSearch: '?layer=wstar&hour=18',
    });

    const slider = screen.getByRole('slider', { name: /daylight hour/i }) as HTMLInputElement;
    const prevBtn = screen.getByRole('button', { name: /previous hour/i }) as HTMLButtonElement;
    const nextBtn = screen.getByRole('button', { name: /next hour/i }) as HTMLButtonElement;
    const playBtn = screen.getByRole('button', { name: /play daylight animation/i }) as HTMLButtonElement;

    expect(slider.min).toBe('8');
    expect(slider.max).toBe('19');
    expect(getStore().state.hour).toBe(18);

    // Next to 19 -> Next becomes disabled at upper bound
    fireEvent.click(nextBtn);
    expect(getStore().state.hour).toBe(19);
    expect(nextBtn.disabled).toBe(true);

    // Slider to 8 -> Prev becomes disabled at lower bound
    fireEvent.change(slider, { target: { value: '8' } });
    expect(getStore().state.hour).toBe(8);
    expect(prevBtn.disabled).toBe(true);

    // Keyboard ArrowRight advances hour
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(getStore().state.hour).toBe(9);

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(getStore().state.hour).toBe(8);

    // Play animation advances hour and wraps 19 -> 8
    act(() => {
      getStore().actions.setHour(18);
    });
    fireEvent.click(playBtn);
    expect(screen.getByRole('button', { name: /pause daylight animation/i })).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(getStore().state.hour).toBe(19);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(getStore().state.hour).toBe(8);

    // Switching to disabled state (pfd + meteogram) halts playback cleanly
    act(() => {
      getStore().actions.setLayer('pfd');
      getStore().actions.setInspectorView('meteogram');
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(getStore().state.hour).toBe(8);

    // Keyboard ArrowRight does nothing when scrubber is disabled
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(getStore().state.hour).toBe(8);
  });
});

describe('MapLayoutPopover', () => {
  it('shows offline fallback notice when URL requests osm while ENABLE_LIVE_TILES is off and closes on Done click', () => {
    const onClose = vi.fn();
    renderWithStore(<MapLayoutPopover open={true} onClose={onClose} />, {
      initialSearch: '?basemap=osm',
    });

    const dialog = screen.getByRole('dialog', { name: /customize map layout/i });
    expect(within(dialog).getByTestId('basemap-optin-note').textContent).toMatch(/offline fallback/i);
    expect(
      within(dialog).getByRole('button', { name: /offline relief/i }).getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(within(dialog).getByRole('button', { name: /done/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('renders nothing when closed and shows offline relief default with disabled OSM/Google Maps opt-in hints when env flags are off', () => {
    const onClose = vi.fn();
    const { rerender } = renderWithStore(<MapLayoutPopover open={false} onClose={onClose} />);
    expect(screen.queryByRole('dialog', { name: /customize map layout/i })).toBeNull();

    cleanup();
    const { getStore } = renderWithStore(<MapLayoutPopover open={true} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: /customize map layout/i });

    const offlineBtn = within(dialog).getByRole('button', { name: /offline relief/i }) as HTMLButtonElement;
    const osmBtn = within(dialog).getByRole('button', { name: /osm/i }) as HTMLButtonElement;
    const gmapsBtn = within(dialog).getByRole('button', { name: /google maps/i }) as HTMLButtonElement;

    expect(offlineBtn.disabled).toBe(false);
    expect(offlineBtn.getAttribute('aria-pressed')).toBe('true');
    expect(osmBtn.disabled).toBe(true);
    expect(gmapsBtn.disabled).toBe(true);
    expect(dialog.textContent).toContain('ENABLE_LIVE_TILES');
    expect(dialog.textContent).toContain('ENABLE_GMAPS_BASEMAP');

    // Feature toggles, opacity slider (30-95%), and CVD toggle update ForecastStore
    const airfieldsChk = within(dialog).getByLabelText(/airfields/i) as HTMLInputElement;
    const labelsChk = within(dialog).getByLabelText(/borders & labels/i) as HTMLInputElement;
    const boundaryChk = within(dialog).getByLabelText(/icon-ch domain/i) as HTMLInputElement;
    const opacitySlider = within(dialog).getByRole('slider', { name: /overlay opacity/i }) as HTMLInputElement;
    const cvdChk = within(dialog).getByLabelText(/cvd|colorblind/i) as HTMLInputElement;

    expect(opacitySlider.min).toBe('30');
    expect(opacitySlider.max).toBe('95');

    fireEvent.click(airfieldsChk);
    expect(getStore().state.basemapLayout.showAirfields).toBe(false);

    fireEvent.click(labelsChk);
    expect(getStore().state.basemapLayout.showLabels).toBe(true);

    fireEvent.click(boundaryChk);
    expect(getStore().state.basemapLayout.showBoundary).toBe(true);

    fireEvent.change(opacitySlider, { target: { value: '62' } });
    expect(getStore().state.basemapLayout.overlayOpacity).toBe(62);
    expect(dialog.textContent).toContain('62%');

    fireEvent.click(cvdChk);
    expect(getStore().state.basemapLayout.cvdSafe).toBe(true);

    // Style selection
    fireEvent.click(within(dialog).getByRole('button', { name: /satellite/i }));
    expect(getStore().state.basemapLayout.style).toBe('satellite');

    // Escape closes popover
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Ensure rerender ref was not unused
    expect(rerender).toBeDefined();
  });

  it('enables OSM and Google Maps backends when ENABLE_LIVE_TILES and ENABLE_GMAPS_BASEMAP are on', () => {
    const onClose = vi.fn();
    const { getStore } = renderWithStore(<MapLayoutPopover open={true} onClose={onClose} />, {
      env: {
        dataProvider: 'sample',
        enableLiveTiles: true,
        enableGmapsBasemap: true,
      },
    });

    const dialog = screen.getByRole('dialog', { name: /customize map layout/i });
    const osmBtn = within(dialog).getByRole('button', { name: /osm/i }) as HTMLButtonElement;
    const gmapsBtn = within(dialog).getByRole('button', { name: /google maps/i }) as HTMLButtonElement;

    expect(osmBtn.disabled).toBe(false);
    expect(gmapsBtn.disabled).toBe(false);

    fireEvent.click(osmBtn);
    expect(getStore().state.basemapLayout.backend).toBe('osm');

    fireEvent.click(gmapsBtn);
    expect(getStore().state.basemapLayout.backend).toBe('gmaps');
    // Middle style switches label to Hybrid when Google Maps is active
    expect(within(dialog).getByRole('button', { name: /hybrid/i })).toBeTruthy();
  });

  it('keeps Google Maps disabled when ENABLE_LIVE_TILES is true but ENABLE_GMAPS_BASEMAP is false', () => {
    renderWithStore(<MapLayoutPopover open={true} onClose={() => {}} />, {
      env: {
        dataProvider: 'sample',
        enableLiveTiles: true,
        enableGmapsBasemap: false,
      },
    });

    const dialog = screen.getByRole('dialog', { name: /customize map layout/i });
    const osmBtn = within(dialog).getByRole('button', { name: /osm/i }) as HTMLButtonElement;
    const gmapsBtn = within(dialog).getByRole('button', { name: /google maps/i }) as HTMLButtonElement;

    expect(osmBtn.disabled).toBe(false);
    expect(gmapsBtn.disabled).toBe(true);
    expect(dialog.textContent).toContain('ENABLE_GMAPS_BASEMAP');
  });
});

interface NodeFsLike {
  readdirSync(dir: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function loadChromeFile(relativeFile: string): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), 'src/components/chrome', relativeFile), 'utf8');
}

describe('chrome barrel exports', () => {
  it('re-exports SplitHandle, SplitHandleProps, and LayerRailExpandPill from src/components/chrome/index.ts', () => {
    const props: SplitHandleProps = {
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
      label: 'Resize layers panel',
      testId: 'barrel-split-handle',
      onChange: vi.fn(),
      onReset: vi.fn(),
    };
    render(<SplitHandle {...props} />);
    expect(screen.getByTestId('barrel-split-handle').getAttribute('role')).toBe('separator');
    expect(typeof LayerRailExpandPill).toBe('function');
  });
});

describe('chrome.css — LayerRail expand pill, 180px density & MapLayoutPopover containment', () => {
  const chromeCss = loadChromeFile('chrome.css');

  it('positions .wf2-rail-expand-pill at exact RAIL_EXPAND_PILL_BOX geometry and hides collapse/expand controls at <=720px', () => {
    const pillBlockMatch = chromeCss.match(/\.wf2-rail-expand-pill\s*\{([^}]+)\}/);
    expect(pillBlockMatch, 'Expected .wf2-rail-expand-pill rule in chrome.css').not.toBeNull();
    const pillDecls = pillBlockMatch![1];

    expect(pillDecls).toMatch(/position:\s*absolute;/);
    expect(pillDecls).toMatch(new RegExp(`top:\\s*${RAIL_EXPAND_PILL_BOX.top}px;`));
    expect(pillDecls).toMatch(new RegExp(`left:\\s*${RAIL_EXPAND_PILL_BOX.left}px;`));
    expect(pillDecls).toMatch(new RegExp(`height:\\s*${RAIL_EXPAND_PILL_BOX.height}px;`));
    expect(pillDecls).toMatch(/box-sizing:\s*border-box;/);
    expect(pillDecls).toMatch(/z-index:\s*20;/);
    expect(pillDecls).toMatch(/white-space:\s*nowrap;/);

    const mobileBlockMatch = chromeCss.match(/@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*)\}\s*$/);
    expect(mobileBlockMatch, 'Expected @media (max-width: 720px) block in chrome.css').not.toBeNull();
    const mobileBlock = mobileBlockMatch![1];
    expect(mobileBlock).toMatch(/\.wn-rail-collapse-btn[\s\S]*?display:\s*none;/);
    expect(mobileBlock).toMatch(/\.wf2-rail-expand-pill[\s\S]*?display:\s*none;/);
  });

  it('hardens LayerRail segmented controls and layer peaks for 180px narrow width without overflow collisions', () => {
    expect(chromeCss).toMatch(/\.wn-layer-rail\s*\{[^}]*min-width:\s*0;[^}]*overflow-x:\s*hidden;/s);
    expect(chromeCss).toMatch(/\.wn-seg-group\.is-full\s+\.wn-seg-btn\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);
    expect(chromeCss).toMatch(/\.wn-layer-peak\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s);
    expect(chromeCss).toMatch(/\.wn-layer-name\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);
  });

  it('constrains .wn-map-layout-popover strictly inside .wf2-map-pane with zero legacy fixed/right:176px/@media overrides', () => {
    const popoverBlockMatch = chromeCss.match(/\.wn-map-layout-popover\s*\{([^}]+)\}/);
    expect(popoverBlockMatch, 'Expected .wn-map-layout-popover rule in chrome.css').not.toBeNull();
    const popoverDecls = popoverBlockMatch![1];

    expect(popoverDecls).toMatch(/position:\s*absolute;/);
    expect(popoverDecls).toMatch(/top:\s*12px;/);
    expect(popoverDecls).toMatch(/right:\s*12px;/);
    expect(popoverDecls).toMatch(/left:\s*auto;/);
    expect(popoverDecls).toMatch(/width:\s*min\(268px,\s*calc\(100%\s*-\s*24px\)\);/);
    expect(popoverDecls).toMatch(/max-width:\s*calc\(100%\s*-\s*24px\);/);
    expect(popoverDecls).toMatch(/max-height:\s*calc\(100%\s*-\s*24px\);/);
    expect(popoverDecls).toMatch(/overflow-y:\s*auto;/);
    expect(popoverDecls).toMatch(/box-sizing:\s*border-box;/);
    expect(popoverDecls).toMatch(/z-index:\s*var\(--z-popover,\s*24\);/);
    expect(popoverDecls).not.toMatch(/z-index:\s*40;/);

    // Audit EVERY rule and @media query in chrome.css and MapLayoutPopover.tsx for legacy overrides.
    expect(chromeCss).not.toMatch(/position:\s*fixed/);
    expect(chromeCss).not.toMatch(/right:\s*176px/);
    expect(chromeCss).not.toMatch(/\.wn-map-layout-popover\s*\{[^}]*100vw/s);

    const mediaBlocks = chromeCss.match(/@media\s*[^{]+\{[\s\S]*?\n\}/g) ?? [];
    expect(mediaBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of mediaBlocks) {
      expect(block, 'No @media block in chrome.css may override .wn-map-layout-popover').not.toMatch(
        /\.wn-map-layout-popover/,
      );
    }

    const popoverTsx = loadChromeFile('MapLayoutPopover.tsx');
    expect(popoverTsx).not.toMatch(/position:\s*['"]?fixed/);
    expect(popoverTsx).not.toMatch(/176px/);
  });
});

describe('Module isolation boundary', () => {
  it('chrome source files contain zero imports from src/data/ or src/map/', () => {
    const proc = (globalThis as { process?: NodeProcessLike }).process;
    const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
    const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
    if (!proc || !fs || !path) {
      throw new Error('Expected Node.js runtime with process.getBuiltinModule');
    }
    const chromeDir = path.resolve(proc.cwd(), 'src/components/chrome');
    const files = fs.readdirSync(chromeDir).filter((f) => /\.(ts|tsx)$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const content = fs.readFileSync(path.join(chromeDir, file), 'utf8');
      expect(content, `${file} must not import from src/data/`).not.toMatch(/from\s+['"][^'"]*\/data(?:\/|['"])/);
      expect(content, `${file} must not import from src/map/`).not.toMatch(/from\s+['"][^'"]*\/map(?:\/|['"])/);
    }
  });
});
