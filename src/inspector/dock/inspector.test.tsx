import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface NodeFsLike {
  readFileSync(path: string | URL, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function readRepoFile(relativePath: string): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), relativePath), 'utf8');
}
import type { Wf2Env } from '../../contracts/env';
import type {
  CycleManifest,
  DomainPeaksRequest,
  DomainPeaksSummary,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  SkewTProfile,
  TerrainElevationGrid,
} from '../../contracts/forecast';
import type { InspectorViewProps, InspectorViewSpec } from '../../contracts/inspector';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS, DOMAIN_BOUNDS, modelForDay } from '../../domain/geo';
import { computeAglM } from '../../domain/layers';
import {
  formatAltitude,
  formatAltitudePair,
  formatLayerValue,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
} from '../../domain/units';
import {
  createPreferencesStorage,
  ForecastStoreProvider,
  useForecastActions,
  useForecastState,
  type StorageLike,
} from '../../state';
import { formatPointAnalysisCsv, formatPointAnalysisJson, type PointExportResult } from '../export';
import { buildMeteogramKpis, MeteogramSvg, meteogramViewSpec } from '../meteogram';
import { InspectorDock } from './InspectorDock';
import { createInspectorViewRegistry, DEFAULT_UPCOMING_VIEW_SLOTS } from './registry';

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeSkewTProfile(hour: number, hsurfM: number, hcritMslM: number): SkewTProfile {
  const p_hpa: number[] = [];
  const alt_m: number[] = [];
  const t_c: number[] = [];
  const td_c: number[] = [];
  const u_ms: number[] = [];
  const v_ms: number[] = [];
  for (let i = 0; i < 25; i += 1) {
    p_hpa.push(Math.round(1000 - (i * 700) / 24));
    alt_m.push(Math.round(hsurfM + i * 320));
    const t = Number((19 - i * 1.85 + (hour - 8) * 0.2).toFixed(1));
    t_c.push(t);
    td_c.push(Number((t - 7.0).toFixed(1)));
    u_ms.push(Number((3.0 + i * 0.35).toFixed(1)));
    v_ms.push(Number((-1.0 + i * 0.1).toFixed(1)));
  }
  return {
    hour,
    p_hpa,
    alt_m,
    t_c,
    td_c,
    u_ms,
    v_ms,
    lcl_m: hcritMslM + 150,
    zero_lvl_m: 3600,
    hcrit_msl_m: hcritMslM,
    bl_wind_kt: 12,
    bl_wind_dir_deg: 240,
  };
}

function makeFakePointAnalysis(req: PointAnalysisRequest): PointAnalysisResponse {
  const airfield = CANONICAL_AIRFIELDS.find(
    (af) => Math.abs(af.lat - req.lat) < 0.05 && Math.abs(af.lng - req.lng) < 0.05,
  );
  const hsurfM = airfield ? airfield.elev_m : 920;
  const insideDomain = req.lat >= DOMAIN_BOUNDS.south && req.lat <= DOMAIN_BOUNDS.north && req.lng >= DOMAIN_BOUNDS.west && req.lng <= DOMAIN_BOUNDS.east;
  const hours = [...DAYLIGHT_HOURS];
  const baseWstar = [0.2, 0.75, 1.45, 2.25, 2.95, 3.25, 3.4, 3.1, 2.45, 1.65, 0.85, 0.25];
  const statFactor = req.stat === 'p10' ? 0.82 : req.stat === 'p90' ? 1.16 : 1.0;
  const wstar = req.scenario === 'empty'
    ? hours.map(() => 0.1)
    : baseWstar.map((v) => Number((v * statFactor).toFixed(2)));
  const wstar_p10 = baseWstar.map((v) => Number((v * 0.82).toFixed(2)));
  const wstar_p90 = baseWstar.map((v) => Number((v * 1.16).toFixed(2)));

  const baseHcritMsl = [1850, 2125, 2475, 2875, 3225, 3450, 3550, 3400, 3150, 2800, 2350, 1950];
  const hcrit_msl = req.scenario === 'empty'
    ? hours.map(() => hsurfM + 125)
    : baseHcritMsl.map((m) => Math.max(hsurfM + 100, Math.round(m + (statFactor - 1) * 900)));
  const hcrit_agl = hcrit_msl.map((m) => computeAglM(m, hsurfM));
  const hcrit_p10_msl = baseHcritMsl.map((m) => Math.max(hsurfM + 50, m - 250));
  const hcrit_p90_msl = baseHcritMsl.map((m) => m + 275);

  const baseXc = [0, 48, 72, 92, 108, 118, 122, 114, 98, 76, 52, 0];
  const xcScale = (f: number) =>
    req.scenario === 'empty'
      ? hours.map(() => 0)
      : baseXc.map((v) => Math.round(v * f * statFactor));

  const skewt_by_hour: Record<number, SkewTProfile> = {};
  if (insideDomain) {
    for (let i = 0; i < hours.length; i += 1) {
      skewt_by_hour[hours[i]!] = makeSkewTProfile(hours[i]!, hsurfM, hcrit_msl[i]!);
    }
  }

  return {
    lat: req.lat,
    lng: req.lng,
    hsurf_m: hsurfM,
    inside_domain: insideDomain,
    model: modelForDay(req.day),
    day: req.day,
    ...(airfield ? { airfield } : {}),
    attribution: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
    hours: insideDomain ? hours : [],
    pfd_by_polar:
      req.scenario === 'empty'
        ? {
            club: { p10: 0, p50: 0, p90: 0 },
            '15m': { p10: 0, p50: 0, p90: 0 },
            '18m': { p10: 0, p50: 0, p90: 0 },
            open: { p10: 0, p50: 0, p90: 0 },
          }
        : {
            club: { p10: 410, p50: 495, p90: 575 },
            '15m': { p10: 480, p50: 575, p90: 660 },
            '18m': { p10: 530, p50: 645, p90: 735 },
            open: { p10: 610, p50: 730, p90: 840 },
          },
    wstar: insideDomain ? wstar : [],
    wstar_p10: insideDomain ? wstar_p10 : undefined,
    wstar_p90: insideDomain ? wstar_p90 : undefined,
    hcrit_msl: insideDomain ? hcrit_msl : [],
    hcrit_agl: insideDomain ? hcrit_agl : [],
    hcrit_p10_msl: insideDomain ? hcrit_p10_msl : undefined,
    hcrit_p90_msl: insideDomain ? hcrit_p90_msl : undefined,
    xc_by_polar: insideDomain
      ? {
          club: xcScale(0.8),
          '15m': xcScale(0.92),
          '18m': xcScale(1.0),
          open: xcScale(1.13),
        }
      : { club: [], '15m': [], '18m': [], open: [] },
    skewt_by_hour,
  };
}

function makeFakeClient(options?: { failPoint?: boolean }): ForecastDataClient {
  const manifest: CycleManifest = {
    schema_version: 1,
    data_mode: 'sample',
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
    title: 'Alpine Soaring Forecast',
    source: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
  };

  return {
    mode: 'sample',
    getLatestManifest: async () => manifest,
    getTerrainGrid: async (): Promise<TerrainElevationGrid> => ({
      width: 4,
      height: 4,
      bounds: DOMAIN_BOUNDS,
      hsurf_m: new Uint16Array(16).fill(1707),
    }),
    getLayerGrid: async (req: LayerGridRequest): Promise<QuantizedLayerGrid> => ({
      layer: req.layer,
      stat: req.stat,
      model: modelForDay(req.day),
      day: req.day,
      hour: req.hour,
      polar: req.polar,
      width: 4,
      height: 4,
      bounds: DOMAIN_BOUNDS,
      values: new Uint8Array(16).fill(60),
      maxValue: 3.0,
    }),
    getPointAnalysis: async (req: PointAnalysisRequest) => {
      if (options?.failPoint) {
        throw new Error('Synthetic point analysis error');
      }
      return makeFakePointAnalysis(req);
    },
    getDomainPeaks: async (req: DomainPeaksRequest): Promise<DomainPeaksSummary> => ({
      day: req.day,
      hour: req.hour,
      stat: req.stat,
      polar: req.polar,
      peaks: { pfd: 645, wstar: 3.4, hcrit: 3550, xc: 122 },
      pfdSpreadMaxKm: 205,
      hcritSpreadMaxM: 525,
      highSpread: true,
    }),
  };
}

/** Fake decoupled Skew-T view spec (zero imports from src/inspector/skewt/). */
const fakeSkewTViewSpec: InspectorViewSpec = {
  id: 'skewt',
  label: 'Skew-T',
  description: 'Fake Skew-T sounding view for decoupled registry tests',
  supportsHourScrub: true,
  render: (props: InspectorViewProps) => (
    <div
      data-testid="fake-skewt-pane"
      data-hour={props.hour}
      data-dock={props.dockMode}
      data-theme={props.theme}
      data-units={props.units}
    >
      Skew-T sounding at {String(props.hour).padStart(2, '0')}:00
    </div>
  ),
};

function StoreHarnessControls() {
  const state = useForecastState();
  const actions = useForecastActions();
  return (
    <div data-testid="store-probe">
      <span data-testid="probe-pins-count">{state.localPins.length}</span>
      <span data-testid="probe-pins-ids">{state.localPins.map((p) => p.id).join(',')}</span>
      <span data-testid="probe-hour">{state.hour}</span>
      <span data-testid="probe-dock">{state.inspectorDock}</span>
      <span data-testid="probe-view">{state.inspectorView}</span>
      <span data-testid="probe-open">{String(state.inspectorOpen)}</span>
      <button type="button" onClick={() => actions.setUnits('aviation')}>
        Switch Aviation
      </button>
      <button type="button" onClick={() => actions.setPolar('club')}>
        Switch Club
      </button>
      <button type="button" onClick={() => actions.setTheme('dark')}>
        Switch Dark
      </button>
      <button type="button" onClick={() => actions.setStat('spread')}>
        Switch Spread
      </button>
      <button type="button" onClick={() => actions.selectCoords(47.12, 8.75)}>
        Select Coords
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('InspectorViewRegistry decoupling', () => {
  it('registers views by id, provides 4 Iter 2/3 upcoming slots, and rejects duplicate view ids', () => {
    const registry = createInspectorViewRegistry([meteogramViewSpec, fakeSkewTViewSpec]);
    expect(registry.views).toHaveLength(2);
    expect(registry.getView('meteogram')).toBe(meteogramViewSpec);
    expect(registry.getView('skewt')).toBe(fakeSkewTViewSpec);
    expect(registry.getView('split')).toBeUndefined();

    expect(registry.upcomingSlots).toEqual(DEFAULT_UPCOMING_VIEW_SLOTS);
    expect(registry.upcomingSlots.map((s) => s.label)).toEqual([
      'Ensemble Plumes',
      'Route Cross-Section',
      'Wind Hodograph',
      'Airspace Brief',
    ]);
    for (const slot of registry.upcomingSlots) {
      expect(slot.disabled).toBe(true);
      expect(['Iter 2', 'Iter 3']).toContain(slot.targetIteration);
    }

    expect(() =>
      createInspectorViewRegistry([meteogramViewSpec, meteogramViewSpec]),
    ).toThrow(RangeError);
  });

  it('enforces zero imports from src/data/ or src/inspector/skewt/ across owned inspector files', () => {
    const ownedFiles = [
      'src/inspector/dock/InspectorDock.tsx',
      'src/inspector/dock/registry.ts',
      'src/inspector/dock/index.ts',
      'src/inspector/meteogram/MeteogramSvg.tsx',
      'src/inspector/meteogram/index.ts',
      'src/inspector/export/pointExport.ts',
      'src/inspector/export/index.ts',
    ];
    for (const file of ownedFiles) {
      const src = readRepoFile(file);
      expect(src, `${file} must not import src/data/`).not.toMatch(/from\s+['"][^'"]*\/data(\/|['"])/);
      expect(src, `${file} must not import src/inspector/skewt/`).not.toMatch(
        /from\s+['"][^'"]*skewt(\/|['"])/,
      );
    }

    // Verify dock CSS keeps Inspector in-flow (zero map overlay overlap), does not clip upward popovers,
    // and switches Split to 2-column grid in Bottom mode.
    const dockCss = readRepoFile('src/inspector/dock/inspectorDock.css');
    expect(dockCss).toMatch(/\.inspector-dock\s*\{[^}]*position:\s*relative;/s);
    expect(dockCss).toMatch(/\.inspector-dock\s*\{[^}]*overflow:\s*visible;/s);
    expect(dockCss).not.toMatch(/\.inspector-dock\s*\{[^}]*overflow:\s*hidden;/s);
    expect(dockCss).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__more-pop\s*\{[^}]*top:\s*auto;[^}]*bottom:\s*calc\(100%\s*\+\s*4px\);/s,
    );
    expect(dockCss).toMatch(
      /\.inspector-dock__more-pop\s*\{[^}]*max-height:[^;]+;[^}]*overflow-y:\s*auto;/s,
    );
    expect(dockCss).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/);
  });
});

describe('InspectorDock & TopTherm MeteogramSvg', () => {
  it('renders KPI values matching src/domain/units.ts with zero rounding drift across Metric and Aviation units, polar labels, and OD-4 BL-wind/LCL tooltip', async () => {
    const registry = createInspectorViewRegistry([meteogramViewSpec, fakeSkewTViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=LSZS&hour=14&polar=18m&stat=p50&view=meteogram&dock=side"
      >
        <StoreHarnessControls />
        <InspectorDock registry={registry} />
      </ForecastStoreProvider>,
    );

    // Wait for PointAnalysisResponse for Samedan (LSZS) to resolve.
    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    const dock = screen.getByRole('complementary', { name: /point analysis workbench/i });
    expect(dock.textContent).toContain('Samedan (LSZS)');
    expect(dock.textContent).toContain(`HSURF ${formatAltitude(1707, 'metric')}`);

    // Exact zero-drift match against src/domain/units.ts formatLayerValue:
    const expectedPfd = formatLayerValue('pfd', 645, 'metric', { stat: 'p50' });
    const expectedWstar = formatLayerValue('wstar', 3.4, 'metric', { stat: 'p50' });
    const expectedHcritMsl = `${formatAltitude(3550, 'metric')} MSL`;
    const expectedHcritAgl = `${formatAltitude(3550 - 1707, 'metric')} AGL`;
    const expectedXc = formatLayerValue('xc', 122, 'metric', { stat: 'p50' });

    expect(screen.getByTestId('kpi-pfd-value').textContent).toBe(expectedPfd);
    expect(screen.getByTestId('kpi-wstar-value').textContent).toBe(expectedWstar);
    expect(screen.getByTestId('kpi-hcrit-msl').textContent).toBe(expectedHcritMsl);
    expect(screen.getByTestId('kpi-hcrit-agl').textContent).toBe(expectedHcritAgl);
    expect(screen.getByTestId('kpi-xc-value').textContent).toBe(expectedXc);

    // Verify PFD & XC label the active glider polar and expose OD-4 BL-wind/LCL tooltip.
    const pfdTile = dock.querySelector('[data-kpi="pfd"]') as HTMLElement;
    const xcTile = dock.querySelector('[data-kpi="xc"]') as HTMLElement;
    expect(pfdTile.textContent).toContain(GLIDER_POLARS['18m'].shortLabel);
    expect(xcTile.textContent).toContain(GLIDER_POLARS['18m'].shortLabel);
    expect(pfdTile.getAttribute('title')).toBe(OD4_FORMULA_TOOLTIP);
    expect(xcTile.getAttribute('title')).toBe(OD4_FORMULA_TOOLTIP);
    expect(pfdTile.getAttribute('title')).toContain('BL');
    expect(pfdTile.getAttribute('title')).toContain('LCL');

    // Switch to Aviation units + Club polar + Dark theme and re-verify zero rounding drift.
    fireEvent.click(screen.getByRole('button', { name: 'Switch Aviation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch Club' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch Dark' }));

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value').textContent).toBe(
        formatLayerValue('pfd', 495, 'aviation', { stat: 'p50' }),
      );
    });

    expect(screen.getByTestId('kpi-wstar-value').textContent).toBe(
      formatLayerValue('wstar', 3.4, 'aviation', { stat: 'p50' }),
    );
    expect(screen.getByTestId('kpi-hcrit-msl').textContent).toBe(
      `${formatAltitude(3550, 'aviation')} MSL`,
    );
    expect(screen.getByTestId('kpi-hcrit-agl').textContent).toBe(
      `${formatAltitude(3550 - 1707, 'aviation')} AGL`,
    );
    expect(screen.getByTestId('kpi-xc-value').textContent).toBe(
      formatLayerValue('xc', Math.round(122 * 0.8), 'aviation', { stat: 'p50' }),
    );
    expect(pfdTile.textContent).toContain(GLIDER_POLARS.club.shortLabel);
    expect(xcTile.textContent).toContain(GLIDER_POLARS.club.shortLabel);
    expect(screen.getByTestId('meteogram-unit-hint').textContent).toBe('ft MSL & kt');
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-theme')).toBe('dark');
    expect(dock.getAttribute('data-theme')).toBe('dark');

    // Click an hour column (16:00) on the interactive SVG and confirm store sync.
    fireEvent.click(screen.getByTestId('meteogram-hour-col-16'));
    expect(screen.getByTestId('probe-hour').textContent).toBe('16');
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('16');
  });

  it('switches Split view cleanly between Side (stacked) and Bottom (side-by-side) dock modes and toggles + More Iter 2/3 drawer', async () => {
    const registry = createInspectorViewRegistry([meteogramViewSpec, fakeSkewTViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=LSZS&hour=14&view=split&dock=side"
      >
        <StoreHarnessControls />
        <InspectorDock registry={registry} />
      </ForecastStoreProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    const dock = screen.getByRole('complementary', { name: /point analysis workbench/i });
    expect(dock.getAttribute('data-dock')).toBe('side');
    expect(dock.getAttribute('data-view')).toBe('split');
    expect(dock.getAttribute('data-split-layout')).toBe('stacked');

    const splitContainer = screen.getByTestId('inspector-split-container');
    expect(splitContainer.getAttribute('data-layout')).toBe('stacked');
    expect(screen.getByTestId('fake-skewt-pane').getAttribute('data-dock')).toBe('side');

    // Toggle to Bottom dock -> Split becomes side-by-side cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Bottom' }));
    expect(screen.getByTestId('probe-dock').textContent).toBe('bottom');
    expect(dock.getAttribute('data-dock')).toBe('bottom');
    expect(dock.getAttribute('data-split-layout')).toBe('side-by-side');
    expect(splitContainer.getAttribute('data-layout')).toBe('side-by-side');
    expect(screen.getByTestId('fake-skewt-pane').getAttribute('data-dock')).toBe('bottom');
    // Both MSL and AGL remain visible in Bottom dock mode.
    expect(screen.getByTestId('kpi-hcrit-msl').textContent).toContain('MSL');
    expect(screen.getByTestId('kpi-hcrit-agl').textContent).toContain('AGL');

    // Open + More popover in Bottom dock mode -> anchors upward (data-placement="top") with all 4 Iter 2/3 slots.
    const moreBtn = screen.getByRole('button', { name: /\+ More/i });
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(moreBtn);
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true');

    const bottomMoreDrawer = screen.getByRole('dialog', { name: /upcoming pluggable displays/i });
    expect(bottomMoreDrawer.getAttribute('data-placement')).toBe('top');
    expect(within(bottomMoreDrawer).getByText('Ensemble Plumes')).toBeTruthy();
    expect(within(bottomMoreDrawer).getByText('Route Cross-Section')).toBeTruthy();
    expect(within(bottomMoreDrawer).getByText('Wind Hodograph')).toBeTruthy();
    expect(within(bottomMoreDrawer).getByText('Airspace Brief')).toBeTruthy();

    // Toggle back to Side dock (closes popover cleanly), then open + More downward (data-placement="bottom").
    fireEvent.click(screen.getByRole('button', { name: 'Side' }));
    expect(dock.getAttribute('data-dock')).toBe('side');
    expect(splitContainer.getAttribute('data-layout')).toBe('stacked');
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(moreBtn);
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true');

    const moreDrawer = screen.getByRole('dialog', { name: /upcoming pluggable displays/i });
    expect(moreDrawer.getAttribute('data-placement')).toBe('bottom');
    expect(within(moreDrawer).getByText('Ensemble Plumes')).toBeTruthy();
    expect(within(moreDrawer).getByText('Route Cross-Section')).toBeTruthy();
    expect(within(moreDrawer).getByText('Wind Hodograph')).toBeTruthy();
    expect(within(moreDrawer).getByText('Airspace Brief')).toBeTruthy();

    // Switching tabs closes + More drawer cleanly.
    fireEvent.click(screen.getByRole('tab', { name: 'Skew-T' }));
    expect(screen.getByTestId('probe-view').textContent).toBe('skewt');
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('fake-skewt-pane')).toBeTruthy();
  });

  it('updates ForecastStore localPins on Save/Remove pin and generates schema-valid CSV & JSON on export', async () => {
    const createObjectURL = vi.fn(() => 'blob:dock-export');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const exports: PointExportResult[] = [];
    const registry = createInspectorViewRegistry([meteogramViewSpec, fakeSkewTViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=LSZS&hour=14&polar=18m&view=meteogram"
      >
        <StoreHarnessControls />
        <InspectorDock
          registry={registry}
          onExport={(_fmt, res) => {
            exports.push(res);
          }}
        />
      </ForecastStoreProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    // Save pin -> updates ForecastStore localPins.
    const pinBtn = screen.getByTestId('inspector-pin-btn');
    expect(pinBtn.textContent).toBe('Save pin');
    expect(screen.getByTestId('probe-pins-count').textContent).toBe('0');

    fireEvent.click(pinBtn);
    expect(screen.getByTestId('probe-pins-count').textContent).toBe('1');
    expect(screen.getByTestId('probe-pins-ids').textContent).toBe('LSZS');
    expect(pinBtn.textContent).toBe('Remove pin');
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');

    // Remove pin -> clears from ForecastStore localPins.
    fireEvent.click(pinBtn);
    expect(screen.getByTestId('probe-pins-count').textContent).toBe('0');
    expect(pinBtn.textContent).toBe('Save pin');
    expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

    // Export CSV and JSON -> verify deterministic schema-valid outputs matching pure formatters.
    fireEvent.click(screen.getByTestId('inspector-export-csv'));
    fireEvent.click(screen.getByTestId('inspector-export-json'));

    expect(exports).toHaveLength(2);
    const expectedAnalysis = makeFakePointAnalysis({
      lat: CANONICAL_AIRFIELDS[0]!.lat,
      lng: CANONICAL_AIRFIELDS[0]!.lng,
      day: 0,
      stat: 'p50',
      polar: '18m',
      scenario: 'populated',
    });
    expect(exports[0]!.format).toBe('csv');
    expect(exports[0]!.content).toBe(formatPointAnalysisCsv(expectedAnalysis, '18m', 'metric'));
    expect(exports[1]!.format).toBe('json');
    expect(exports[1]!.content).toBe(formatPointAnalysisJson(expectedAnalysis, '18m', 'metric'));

    const parsedJson = JSON.parse(exports[1]!.content) as {
      metadata: { hsurf_m: number; attribution: string; disclaimer: string };
      hourly: unknown[];
      skewt_by_hour: Record<string, { p_hpa: number[] }>;
    };
    expect(parsedJson.metadata.hsurf_m).toBe(1707);
    expect(parsedJson.metadata.attribution).toBe(SAMPLE_ATTRIBUTION);
    expect(parsedJson.metadata.disclaimer).toBe(SAMPLE_DISCLAIMER);
    expect(parsedJson.hourly).toHaveLength(12);
    expect(parsedJson.skewt_by_hour['14']!.p_hpa).toHaveLength(25);

    // Close button collapses dock cleanly via ForecastStore.
    fireEvent.click(screen.getByRole('button', { name: /close inspector/i }));
    expect(screen.getByTestId('probe-open').textContent).toBe('false');
    expect(screen.queryByRole('complementary', { name: /point analysis workbench/i })).toBeNull();
  });

  it('renders snapped coordinates for non-airfield points, spread KPIs, and error/outside-domain states cleanly', async () => {
    const registry = createInspectorViewRegistry([meteogramViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=LSZS&hour=14&view=meteogram"
      >
        <StoreHarnessControls />
        <InspectorDock registry={registry} />
      </ForecastStoreProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    // Switch to arbitrary non-airfield coordinates.
    fireEvent.click(screen.getByRole('button', { name: 'Select Coords' }));
    await waitFor(() => {
      const dock = screen.getByRole('complementary', { name: /point analysis workbench/i });
      expect(dock.textContent).toContain('47.12°N, 8.75°E');
      expect(dock.textContent).toContain(`HSURF ${formatAltitude(920, 'metric')}`);
    });

    // Switch to spread stat and verify Hcrit shows spread + MSL/AGL pair.
    fireEvent.click(screen.getByRole('button', { name: 'Switch Spread' }));
    await waitFor(() => {
      expect(screen.getByTestId('kpi-hcrit-msl').textContent).toContain('spread');
    });
    const expectedPair = formatAltitudePair(3550, 3550 - 920, 'metric');
    expect(screen.getByTestId('kpi-hcrit-agl').textContent).toBe(expectedPair);

    // Direct MeteogramSvg outside-domain and error states.
    const outsideAnalysis = makeFakePointAnalysis({ lat: 10, lng: 10, day: 0 });
    const { rerender } = render(
      <MeteogramSvg
        analysis={outsideAnalysis}
        loading={false}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="light"
        dockMode="side"
      />,
    );
    expect(screen.getByText(/Outside ICON-CH forecast domain/i)).toBeTruthy();

    const onRetry = vi.fn();
    rerender(
      <MeteogramSvg
        analysis={null}
        loading={false}
        error="Synthetic point failure"
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="light"
        dockMode="side"
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText('Synthetic point failure')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Verify pure buildMeteogramKpis helper parity for empty non-soarable scenario.
    const emptyAnalysis = makeFakePointAnalysis({
      lat: CANONICAL_AIRFIELDS[0]!.lat,
      lng: CANONICAL_AIRFIELDS[0]!.lng,
      day: 0,
      scenario: 'empty',
    });
    const emptyKpis = buildMeteogramKpis(emptyAnalysis, 14, '18m', 'p50', 'metric');
    expect(emptyKpis.pfdFormatted).toBe('0 km');
    expect(emptyKpis.pfdNote).toBe('Non-soarable conditions');
    expect(emptyKpis.convectiveWindow).toBeNull();
  });

  it('supports keyboard Escape collapse (+ More then dock), keyboard hour stepping, coordinate pinning, and graceful unregistered view fallback', async () => {
    // Registry intentionally omits skewt to verify graceful fallback.
    const minimalRegistry = createInspectorViewRegistry([meteogramViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=47.12,8.75&hour=14&view=meteogram&dock=side"
      >
        <StoreHarnessControls />
        <InspectorDock registry={minimalRegistry} />
      </ForecastStoreProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    // Keyboard ArrowRight on active hour column advances hour to 15.
    const col14 = screen.getByTestId('meteogram-hour-col-14');
    fireEvent.keyDown(col14, { key: 'ArrowRight' });
    expect(screen.getByTestId('probe-hour').textContent).toBe('15');
    const col15 = screen.getByTestId('meteogram-hour-col-15');
    fireEvent.keyDown(col15, { key: 'ArrowLeft' });
    expect(screen.getByTestId('probe-hour').textContent).toBe('14');

    // Pin & unpin non-airfield coordinate point.
    const pinBtn = screen.getByTestId('inspector-pin-btn');
    fireEvent.click(pinBtn);
    expect(screen.getByTestId('probe-pins-count').textContent).toBe('1');
    expect(pinBtn.textContent).toBe('Remove pin');
    fireEvent.click(pinBtn);
    expect(screen.getByTestId('probe-pins-count').textContent).toBe('0');

    // Switch to unregistered Skew-T view -> graceful fallback without throwing.
    fireEvent.click(screen.getByRole('tab', { name: 'Skew-T' }));
    expect(screen.getByText(/Skew-T view is not registered/i)).toBeTruthy();

    // Open + More popover; first Escape closes popover, second Escape closes dock.
    const moreBtn = screen.getByRole('button', { name: /\+ More/i });
    fireEvent.click(moreBtn);
    expect(screen.getByRole('dialog', { name: /upcoming pluggable displays/i })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /upcoming pluggable displays/i })).toBeNull();
    expect(screen.getByTestId('probe-open').textContent).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('probe-open').textContent).toBe('false');
    expect(screen.queryByRole('complementary', { name: /point analysis workbench/i })).toBeNull();
  });

  it('wraps single views in .inspector-dock__single and split views in .inspector-dock__pane across Side and Bottom dock modes', async () => {
    const registry = createInspectorViewRegistry([meteogramViewSpec, fakeSkewTViewSpec]);
    const storage = createPreferencesStorage(makeMemoryStorage());

    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={storage}
        initialSearch="?pt=LSZS&hour=14&view=meteogram&dock=side"
      >
        <InspectorDock registry={registry} />
      </ForecastStoreProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-pfd-value')).toBeTruthy();
    });

    const dock = screen.getByRole('complementary', { name: /point analysis workbench/i });
    expect(dock.classList.contains('inspector-dock')).toBe(true);
    expect(dock.getAttribute('data-dock')).toBe('side');

    // Single Meteogram mode: wrapped in .inspector-dock__single, zero split panes.
    let singleWrappers = dock.querySelectorAll('.inspector-dock__single');
    expect(singleWrappers).toHaveLength(1);
    expect(singleWrappers[0]!.getAttribute('data-pane')).toBe('meteogram');
    expect(dock.querySelectorAll('.inspector-dock__pane')).toHaveLength(0);

    // Switch to Single Skew-T mode: still wrapped in .inspector-dock__single.
    fireEvent.click(screen.getByRole('tab', { name: 'Skew-T' }));
    singleWrappers = dock.querySelectorAll('.inspector-dock__single');
    expect(singleWrappers).toHaveLength(1);
    expect(singleWrappers[0]!.getAttribute('data-pane')).toBe('skewt');
    expect(dock.querySelectorAll('.inspector-dock__pane')).toHaveLength(0);

    // Switch to Split mode in Side dock: two .inspector-dock__pane containers inside .inspector-dock__split.
    fireEvent.click(screen.getByRole('tab', { name: 'Split' }));
    expect(dock.querySelectorAll('.inspector-dock__single')).toHaveLength(0);
    const panes = dock.querySelectorAll('.inspector-dock__split > .inspector-dock__pane');
    expect(panes).toHaveLength(2);
    expect(panes[0]!.getAttribute('data-pane')).toBe('meteogram');
    expect(panes[1]!.getAttribute('data-pane')).toBe('skewt');

    // Switch to Bottom dock mode: data-dock updates to "bottom" and split panes stay wrapped.
    fireEvent.click(screen.getByRole('button', { name: 'Bottom' }));
    expect(dock.getAttribute('data-dock')).toBe('bottom');
    expect(dock.querySelectorAll('.inspector-dock__split > .inspector-dock__pane')).toHaveLength(2);

    // Switch back to Meteogram in Bottom dock mode: wrapped in .inspector-dock__single.
    fireEvent.click(screen.getByRole('tab', { name: 'Meteogram' }));
    singleWrappers = dock.querySelectorAll('.inspector-dock__single');
    expect(singleWrappers).toHaveLength(1);
    expect(singleWrappers[0]!.getAttribute('data-pane')).toBe('meteogram');
    expect(dock.querySelectorAll('.inspector-dock__pane')).toHaveLength(0);

    // Explicit custom Split view spec also renders inside .inspector-dock__single with data-pane="split".
    cleanup();
    const customSplitSpec: InspectorViewSpec = {
      id: 'split',
      label: 'Split',
      description: 'Custom split view',
      supportsHourScrub: true,
      render: () => <div data-testid="custom-split-view">Custom Split</div>,
    };
    const customRegistry = createInspectorViewRegistry([
      meteogramViewSpec,
      fakeSkewTViewSpec,
      customSplitSpec,
    ]);
    render(
      <ForecastStoreProvider
        client={makeFakeClient()}
        env={DEFAULT_ENV}
        storage={createPreferencesStorage(makeMemoryStorage())}
        initialSearch="?pt=LSZS&hour=14&view=split&dock=side"
      >
        <InspectorDock registry={customRegistry} />
      </ForecastStoreProvider>,
    );
    const customDock = screen.getByRole('complementary', { name: /point analysis workbench/i });
    const customSingle = customDock.querySelectorAll('.inspector-dock__single');
    expect(customSingle).toHaveLength(1);
    expect(customSingle[0]!.getAttribute('data-pane')).toBe('split');
    expect(screen.getByTestId('custom-split-view')).toBeTruthy();
  });

  it('declares scoped inline-size container queries (OD-3, Replan Collision #2) and Bottom dock height chain (OD-5) in inspectorDock.css', () => {
    const rawCss = readRepoFile('src/inspector/dock/inspectorDock.css');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // 1. Named inline-size container on .inspector-dock root (preserving overflow: visible and zero stacking-context z-index).
    const dockRule = css.match(/(?:^|\n)\.inspector-dock\s*\{([^}]*)\}/);
    expect(dockRule, 'expected .inspector-dock rule').not.toBeNull();
    expect(dockRule![1]).toMatch(/container-name:\s*inspector-dock\s*;/);
    expect(dockRule![1]).toMatch(/container-type:\s*inline-size\s*;/);
    expect(dockRule![1]).toMatch(/overflow:\s*visible\s*;/);
    expect(dockRule![1]).not.toMatch(/\bz-index\s*:/);
    expect(dockRule![1]).not.toMatch(/\bisolation\s*:/);

    const morePopRule = css.match(/(?:^|\n)\.inspector-dock__more-pop\s*\{([^}]*)\}/);
    expect(morePopRule, 'expected .inspector-dock__more-pop rule').not.toBeNull();
    expect(morePopRule![1]).toMatch(/z-index:\s*var\(--z-popover,\s*24\)\s*;/);

    // 2. Named @container inspector-dock (min-width: 720px) switches Side Split to 2 columns.
    const wideSplitContainer = css.match(
      /@container\s+inspector-dock\s*\(\s*min-width:\s*720px\s*\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(
      wideSplitContainer,
      'expected @container inspector-dock (min-width: 720px) block',
    ).not.toBeNull();
    const wideSideSplitRule = wideSplitContainer![1]!.match(
      /\.inspector-dock\[data-dock="side"\]\s+\.inspector-dock__split\s*\{([^}]*)\}/,
    );
    expect(
      wideSideSplitRule,
      'expected .inspector-dock[data-dock="side"] .inspector-dock__split inside @container',
    ).not.toBeNull();
    expect(wideSideSplitRule![1]).toMatch(/display:\s*grid\s*;/);
    expect(wideSideSplitRule![1]).toMatch(
      /grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)\s*;/,
    );
    expect(wideSideSplitRule![1]).toMatch(/gap:\s*(?:12px|var\(--space-3,\s*12px\))\s*;/);
    expect(wideSideSplitRule![1]).toMatch(/align-items:\s*start\s*;/);

    // 3. Per-pane unnamed inline-size containers on BOTH .inspector-dock__pane and .inspector-dock__single
    // so meteogram.css unnamed @container (min-width: 580px) measures each pane independently.
    const singleRule = css.match(/(?:^|\n)\.inspector-dock__single\s*\{([^}]*)\}/);
    expect(singleRule, 'expected .inspector-dock__single rule').not.toBeNull();
    expect(singleRule![1]).toMatch(/container-type:\s*inline-size\s*;/);
    expect(singleRule![1]).toMatch(/min-width:\s*0\s*;/);
    expect(singleRule![1]).toMatch(/width:\s*100%\s*;/);
    expect(singleRule![1]).not.toMatch(/container-name:/);

    const paneRule = css.match(/(?:^|\n)\.inspector-dock__pane\s*\{([^}]*)\}/);
    expect(paneRule, 'expected .inspector-dock__pane rule').not.toBeNull();
    expect(paneRule![1]).toMatch(/container-type:\s*inline-size\s*;/);
    expect(paneRule![1]).toMatch(/min-width:\s*0\s*;/);
    expect(paneRule![1]).toMatch(/width:\s*100%\s*;/);
    expect(paneRule![1]).not.toMatch(/container-name:/);

    // 4. Height-bounded flex chain under .inspector-dock[data-dock="bottom"] (OD-5).
    const bottomDockRule = css.match(/(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s*\{([^}]*)\}/);
    expect(bottomDockRule, 'expected .inspector-dock[data-dock="bottom"] rule').not.toBeNull();
    expect(bottomDockRule![1]).toMatch(/height:\s*var\(--dock-height(?:,\s*320px)?\)\s*;/);
    expect(bottomDockRule![1]).toMatch(/min-height:\s*0\s*;/);
    expect(bottomDockRule![1]).toMatch(/display:\s*flex\s*;/);
    expect(bottomDockRule![1]).toMatch(/flex-direction:\s*column\s*;/);

    const bottomBodyRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__body\s*\{([^}]*)\}/,
    );
    expect(bottomBodyRule, 'expected bottom dock body rule').not.toBeNull();
    expect(bottomBodyRule![1]).toMatch(/flex:\s*1\s+1\s+0\s*;/);
    expect(bottomBodyRule![1]).toMatch(/min-height:\s*0\s*;/);
    expect(bottomBodyRule![1]).toMatch(/display:\s*flex\s*;/);
    expect(bottomBodyRule![1]).toMatch(/flex-direction:\s*column\s*;/);
    expect(bottomBodyRule![1]).toMatch(/overflow-y:\s*auto\s*;/);
    expect(bottomBodyRule![1]).toMatch(/padding:\s*6px\s+10px\s*;/);

    // Compact Bottom-dock outer chrome rules strictly scoped under .inspector-dock[data-dock="bottom"].
    const bottomHeaderRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__header\s*\{([^}]*)\}/,
    );
    expect(bottomHeaderRule, 'expected compact bottom dock header rule').not.toBeNull();
    expect(bottomHeaderRule![1]).toMatch(/padding:\s*4px\s+10px\s*;/);

    const bottomTabsRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__tabs-bar\s*\{([^}]*)\}/,
    );
    expect(bottomTabsRule, 'expected compact bottom dock tabs-bar rule').not.toBeNull();
    expect(bottomTabsRule![1]).toMatch(/padding:\s*3px\s+10px\s*;/);

    const bottomFooterRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__footer\s*\{([^}]*)\}/,
    );
    expect(bottomFooterRule, 'expected compact bottom dock footer rule').not.toBeNull();
    expect(bottomFooterRule![1]).toMatch(/padding:\s*4px\s+10px\s*;/);

    const bottomSingleRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__single\s*\{([^}]*)\}/,
    );
    expect(bottomSingleRule, 'expected bottom dock single rule').not.toBeNull();
    expect(bottomSingleRule![1]).toMatch(/flex:\s*1\s+1\s+0\s*;/);
    expect(bottomSingleRule![1]).toMatch(/min-height:\s*0\s*;/);

    const bottomSplitRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__split\s*\{([^}]*)\}/,
    );
    expect(bottomSplitRule, 'expected bottom dock split height-chain rule').not.toBeNull();
    expect(bottomSplitRule![1]).toMatch(/flex:\s*1\s+1\s+0\s*;/);
    expect(bottomSplitRule![1]).toMatch(/min-height:\s*0\s*;/);
    expect(bottomSplitRule![1]).toMatch(/grid-template-rows:\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*;/);
    expect(bottomSplitRule![1]).toMatch(/align-items:\s*stretch\s*;/);

    const bottomPaneRule = css.match(
      /(?:^|\n)\.inspector-dock\[data-dock="bottom"\]\s+\.inspector-dock__pane\s*\{([^}]*)\}/,
    );
    expect(bottomPaneRule, 'expected bottom dock pane height-chain rule').not.toBeNull();
    expect(bottomPaneRule![1]).toMatch(/flex:\s*1\s+1\s+0\s*;/);
    expect(bottomPaneRule![1]).toMatch(/min-height:\s*0\s*;/);
    expect(bottomPaneRule![1]).toMatch(/height:\s*100%\s*;/);

    // 5. Mobile <= 720px media query follows @container and prevents side split 2-col or flex: 1 1 0 collapse.
    const containerIdx = css.indexOf('@container inspector-dock (min-width: 720px)');
    const mobileIdx = css.indexOf('@media (max-width: 720px)');
    expect(containerIdx).toBeGreaterThan(-1);
    expect(mobileIdx).toBeGreaterThan(containerIdx);
    const mobileSection = css.slice(mobileIdx);
    expect(mobileSection).toMatch(/\.inspector-dock\[data-dock="side"\]\s+\.inspector-dock__split/);
    expect(mobileSection).toMatch(/flex:\s*0\s+1\s+auto\s*;/);
  });
});
