import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { Wf2Env } from './contracts/env';
import type {
  CycleManifest,
  DemoScenario,
  DomainPeaksRequest,
  DomainPeaksSummary,
  ForecastDataClient,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  TerrainElevationGrid,
} from './contracts/forecast';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS, DOMAIN_BOUNDS, modelForDay } from './domain/geo';
import { createPreferencesStorage, STORAGE_KEY, type StorageLike } from './state';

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

function loadAppSource(): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule("node:fs")');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), 'src/App.tsx'), 'utf8');
}

const DEFAULT_ENV: Wf2Env = {
  dataProvider: 'sample',
  enableLiveTiles: false,
  enableGmapsBasemap: false,
};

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

function createFastFakeClient(): ForecastDataClient {
  return {
    mode: 'sample',
    async getLatestManifest(scenario?: DemoScenario): Promise<CycleManifest> {
      return {
        schema_version: 1,
        data_mode: 'sample',
        updated_utc: '2026-12-30T05:18:00Z',
        models: {
          'icon-ch1': {
            init_time: '2026-12-30T03:00:00Z',
            resolution_km: 1.0,
            members: 11,
            horizon_hours: 33,
            stale: scenario === 'error',
          },
          'icon-ch2': {
            init_time: '2026-12-30T00:00:00Z',
            resolution_km: 2.1,
            members: 21,
            horizon_hours: 120,
            stale: scenario === 'error',
          },
        },
        airfields: CANONICAL_AIRFIELDS,
        title: 'WF-2 Alpine Soaring Forecast',
        source: 'Sample fixture',
        disclaimer: 'Sample forecast data (offline prototype)',
      };
    },

    async getTerrainGrid(): Promise<TerrainElevationGrid> {
      return {
        width: 4,
        height: 4,
        bounds: DOMAIN_BOUNDS,
        hsurf_m: new Uint16Array(16).fill(1100),
      };
    },

    async getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid> {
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
        values: new Uint8Array(16).fill(req.scenario === 'empty' ? 0 : 120),
        hsurf_m: req.layer === 'hcrit' ? new Uint16Array(16).fill(1100) : undefined,
        maxValue: req.scenario === 'empty' ? 0 : 320,
      };
    },

    async getDomainPeaks(req: DomainPeaksRequest): Promise<DomainPeaksSummary> {
      return {
        day: req.day,
        hour: req.hour,
        stat: req.stat,
        polar: req.polar,
        peaks: { pfd: 310, wstar: 2.6, hcrit: 2700, xc: 42 },
        pfdSpreadMaxKm: 90,
        hcritSpreadMaxM: 280,
        highSpread: false,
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
        hsurf_m: airfield?.elev_m ?? 1707,
        inside_domain: true,
        model: modelForDay(req.day),
        day: req.day,
        ...(airfield ? { airfield } : {}),
        attribution: 'Sample forecast data (offline prototype)',
        disclaimer: 'Sample forecast data (offline prototype) · v1 thermal layers only',
        hours: [...DAYLIGHT_HOURS],
        pfd_by_polar: {
          club: { p10: 140, p50: 210, p90: 260 },
          '15m': { p10: 180, p50: 260, p90: 320 },
          '18m': { p10: 210, p50: 300, p90: 365 },
          open: { p10: 240, p50: 340, p90: 410 },
        },
        wstar: DAYLIGHT_HOURS.map(() => 2.1),
        hcrit_msl: DAYLIGHT_HOURS.map(() => 3150),
        hcrit_agl: DAYLIGHT_HOURS.map(() => 1443),
        hcrit_p10_msl: DAYLIGHT_HOURS.map(() => 2900),
        hcrit_p90_msl: DAYLIGHT_HOURS.map(() => 3350),
        xc_by_polar: {
          club: DAYLIGHT_HOURS.map(() => 64),
          '15m': DAYLIGHT_HOURS.map(() => 74),
          '18m': DAYLIGHT_HOURS.map(() => 84),
          open: DAYLIGHT_HOURS.map(() => 94),
        },
        skewt_by_hour: skewtByHour,
      };
    },
  };
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
}

function triggerWindowResize(width: number, height: number): void {
  setViewportSize(width, height);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

interface ResizeObserverRecord {
  readonly callback: ResizeObserverCallback;
  readonly targets: Set<Element>;
}

function installControllableResizeObserver(): {
  readonly notify: (target: Element, width: number, height: number) => void;
  readonly restore: () => void;
} {
  const OriginalResizeObserver = globalThis.ResizeObserver;
  const records: ResizeObserverRecord[] = [];

  class MockResizeObserver implements ResizeObserver {
    private readonly record: ResizeObserverRecord;

    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, targets: new Set<Element>() };
      records.push(this.record);
    }

    observe(target: Element): void {
      this.record.targets.add(target);
    }

    unobserve(target: Element): void {
      this.record.targets.delete(target);
    }

    disconnect(): void {
      this.record.targets.clear();
    }
  }

  globalThis.ResizeObserver = MockResizeObserver;

  return {
    notify(target: Element, width: number, height: number) {
      act(() => {
        for (const rec of records) {
          if (rec.targets.has(target)) {
            const entry = {
              target,
              contentRect: {
                x: 0,
                y: 0,
                width,
                height,
                top: 0,
                left: 0,
                right: width,
                bottom: height,
                toJSON: () => ({}),
              },
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            } as unknown as ResizeObserverEntry;
            rec.callback([entry], {} as ResizeObserver);
          }
        }
      });
    },
    restore() {
      globalThis.ResizeObserver = OriginalResizeObserver;
    },
  };
}

describe('App resizable workspace shell wiring (WF-4)', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  let roControl: ReturnType<typeof installControllableResizeObserver> | null = null;

  beforeEach(() => {
    setViewportSize(1280, 800);
    roControl = installControllableResizeObserver();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    roControl?.restore();
    roControl = null;
    setViewportSize(originalInnerWidth, originalInnerHeight);
    vi.restoreAllMocks();
  });

  function renderApp(options?: {
    readonly initialSearch?: string;
    readonly seedPrefs?: Record<string, unknown>;
  }) {
    const mem = createMemoryStorage();
    if (options?.seedPrefs) {
      mem.raw.set(STORAGE_KEY, JSON.stringify({ version: 1, ...options.seedPrefs }));
    }
    const storage = createPreferencesStorage(mem.backing);
    const client = createFastFakeClient();
    const utils = render(
      <App
        env={DEFAULT_ENV}
        client={client}
        initialSearch={options?.initialSearch ?? '?layer=wstar&dock=side&hour=13'}
        storage={storage}
        syncUrl={false}
      />,
    );
    return { ...utils, mem, storage };
  }

  it('mounts both SplitHandles, applies desktop CSS vars, and passes resize/collapse props to IsoContourMapStage at 1280x800', async () => {
    renderApp();

    const workspace = screen.getByTestId('wf2-workspace');
    const railHandle = screen.getByTestId('split-handle-rail');
    const dockHandle = screen.getByTestId('split-handle-dock');
    const mapStage = screen.getByTestId('iso-contour-map-stage');

    expect(railHandle.getAttribute('role')).toBe('separator');
    expect(railHandle.getAttribute('aria-orientation')).toBe('vertical');
    expect(railHandle.getAttribute('aria-valuenow')).toBe('244');
    expect(railHandle.getAttribute('aria-valuemin')).toBe('180');
    expect(railHandle.getAttribute('aria-valuemax')).toBe('340');

    expect(dockHandle.getAttribute('role')).toBe('separator');
    expect(dockHandle.getAttribute('aria-orientation')).toBe('vertical');
    expect(dockHandle.getAttribute('aria-valuenow')).toBe('392');
    expect(dockHandle.getAttribute('aria-valuemin')).toBe('320');

    expect(workspace.style.getPropertyValue('--rail-width')).toBe('244px');
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('392px');
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('300px');
    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();
    expect(workspace.getAttribute('data-resizing')).toBeNull();

    expect(mapStage.getAttribute('data-resizing')).toBe('false');
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('false');
    expect(screen.queryByTestId('layer-rail-expand-btn')).toBeNull();

    await waitFor(() => {
      expect(screen.getByTestId('inspector-title')).toBeTruthy();
    });
  });

  it('mounts MapLayoutPopover inside .wf2-map-pane, closes it on click-outside/Escape/dragStart, and drives isResizing during drag', () => {
    renderApp();

    const workspace = screen.getByTestId('wf2-workspace');
    const mapPane = screen.getByTestId('wf2-map-pane');
    const mapStage = screen.getByTestId('iso-contour-map-stage');
    const dockHandle = screen.getByTestId('split-handle-dock');

    // Open MapLayoutPopover and verify it mounts inside .wf2-map-pane
    fireEvent.click(screen.getByRole('button', { name: 'Map layout' }));
    const popover = within(mapPane).getByRole('dialog', { name: 'Customize map layout' });
    expect(mapPane.contains(popover)).toBe(true);

    // Click inside popover keeps it open
    fireEvent.pointerDown(popover);
    expect(within(mapPane).queryByRole('dialog', { name: 'Customize map layout' })).not.toBeNull();

    // Click outside closes it
    fireEvent.pointerDown(mapStage);
    expect(screen.queryByRole('dialog', { name: 'Customize map layout' })).toBeNull();

    // Reopen and verify Escape closes only MapLayoutPopover, keeping InspectorDock open
    fireEvent.click(screen.getByRole('button', { name: 'Map layout' }));
    expect(within(mapPane).getByRole('dialog', { name: 'Customize map layout' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Customize map layout' })).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Point analysis workbench' })).toBeTruthy();

    // Reopen, then drag rail splitter: popover closes immediately and updates --rail-width
    const railHandle = screen.getByTestId('split-handle-rail');
    fireEvent.click(screen.getByRole('button', { name: 'Map layout' }));
    expect(within(mapPane).getByRole('dialog', { name: 'Customize map layout' })).toBeTruthy();
    fireEvent.pointerDown(railHandle, { pointerId: 10, button: 0, clientX: 244, clientY: 300 });
    expect(screen.queryByRole('dialog', { name: 'Customize map layout' })).toBeNull();
    expect(workspace.getAttribute('data-resizing')).toBe('col');
    expect(mapStage.getAttribute('data-resizing')).toBe('true');
    fireEvent.pointerMove(railHandle, { pointerId: 10, clientX: 284, clientY: 300 });
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('284px');
    fireEvent.pointerUp(railHandle, { pointerId: 10, clientX: 284, clientY: 300 });
    expect(workspace.getAttribute('data-resizing')).toBeNull();
    expect(mapStage.getAttribute('data-resizing')).toBe('false');

    // Reopen, then drag dock splitter: popover closes immediately and isResizing/data-resizing toggle cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Map layout' }));
    expect(within(mapPane).getByRole('dialog', { name: 'Customize map layout' })).toBeTruthy();

    fireEvent.pointerDown(dockHandle, { pointerId: 1, button: 0, clientX: 888, clientY: 300 });
    expect(screen.queryByRole('dialog', { name: 'Customize map layout' })).toBeNull();
    expect(workspace.getAttribute('data-resizing')).toBe('col');
    expect(mapStage.getAttribute('data-resizing')).toBe('true');

    // Drag left by 100px -> deltaSign=-1 widens Side dock from 392 to 492
    fireEvent.pointerMove(dockHandle, { pointerId: 1, clientX: 788, clientY: 300 });
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('492px');
    expect(dockHandle.getAttribute('aria-valuenow')).toBe('492');

    // Pointer release clears drag lock
    fireEvent.pointerUp(dockHandle, { pointerId: 1, clientX: 788, clientY: 300 });
    expect(workspace.getAttribute('data-resizing')).toBeNull();
    expect(mapStage.getAttribute('data-resizing')).toBe('false');

    // Verify pointercancel also clears drag lock
    fireEvent.pointerDown(dockHandle, { pointerId: 2, button: 0, clientX: 788, clientY: 300 });
    expect(workspace.getAttribute('data-resizing')).toBe('col');
    fireEvent.pointerCancel(dockHandle, { pointerId: 2 });
    expect(workspace.getAttribute('data-resizing')).toBeNull();
    expect(mapStage.getAttribute('data-resizing')).toBe('false');
  });

  it('switches dock SplitHandle to horizontal in Bottom dock, drives data-resizing="row", and preserves independent sizes', () => {
    renderApp({ initialSearch: '?layer=wstar&dock=bottom&hour=13' });

    const workspace = screen.getByTestId('wf2-workspace');
    const dockHandle = screen.getByTestId('split-handle-dock');
    const mapStage = screen.getByTestId('iso-contour-map-stage');

    expect(dockHandle.getAttribute('aria-orientation')).toBe('horizontal');
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('300px');

    fireEvent.pointerDown(dockHandle, { pointerId: 3, button: 0, clientX: 600, clientY: 452 });
    expect(workspace.getAttribute('data-resizing')).toBe('row');
    expect(mapStage.getAttribute('data-resizing')).toBe('true');

    // Drag up by 80px -> deltaSign=-1 grows Bottom dock from 300 to 380
    fireEvent.pointerMove(dockHandle, { pointerId: 3, clientX: 600, clientY: 372 });
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('380px');
    expect(dockHandle.getAttribute('aria-valuenow')).toBe('380');

    fireEvent.pointerUp(dockHandle, { pointerId: 3, clientX: 600, clientY: 372 });
    expect(workspace.getAttribute('data-resizing')).toBeNull();
    expect(mapStage.getAttribute('data-resizing')).toBe('false');
  });

  it('isolates focused splitter Arrow/Home keys from global forecast hour scrubbing and announces resets via aria-live="polite"', () => {
    renderApp({ initialSearch: '?layer=wstar&dock=side&hour=13' });

    const workspace = screen.getByTestId('wf2-workspace');
    const railHandle = screen.getByTestId('split-handle-rail');
    const dockHandle = screen.getByTestId('split-handle-dock');
    const announcer = screen.getByTestId('workspace-layout-status');
    const hourSlider = screen.getByRole('slider', { name: 'Local daylight hour' }) as HTMLInputElement;

    expect(announcer.getAttribute('aria-live')).toBe('polite');
    expect(announcer.getAttribute('aria-atomic')).toBe('true');
    expect(hourSlider.value).toBe('13');

    // Focused rail splitter: ArrowRight steps +16px without stepping forecast hour
    railHandle.focus();
    fireEvent.keyDown(railHandle, { key: 'ArrowRight' });
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('260px');
    expect(hourSlider.value).toBe('13');

    // Shift+ArrowRight steps +48px without stepping forecast hour
    fireEvent.keyDown(railHandle, { key: 'ArrowRight', shiftKey: true });
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('308px');
    expect(hourSlider.value).toBe('13');

    // Home resets rail width with zero modal dialogs and polite announcement
    fireEvent.keyDown(railHandle, { key: 'Home' });
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('244px');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(announcer.textContent).toMatch(/reset layer rail/i);

    // Focused dock splitter: ArrowLeft widens Side dock (+16px) without stepping forecast hour
    dockHandle.focus();
    fireEvent.keyDown(dockHandle, { key: 'ArrowLeft' });
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('408px');
    expect(hourSlider.value).toBe('13');

    // Double-click resets dock width with zero modal dialogs and polite announcement
    fireEvent.doubleClick(dockHandle);
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('392px');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(announcer.textContent).toMatch(/reset inspector width/i);

    // Unfocused global ArrowRight still steps forecast hour (13 -> 14)
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(hourSlider.value).toBe('14');
  });

  it('unmounts dock SplitHandle when inspectorOpen is false and keeps rail SplitHandle mounted', () => {
    renderApp();

    expect(screen.getByTestId('split-handle-dock')).toBeTruthy();
    expect(screen.getByTestId('split-handle-rail')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Inspector/ }));

    expect(screen.queryByRole('complementary', { name: 'Point analysis workbench' })).toBeNull();
    expect(screen.queryByTestId('split-handle-dock')).toBeNull();
    expect(screen.getByTestId('split-handle-rail')).toBeTruthy();
  });

  it('handles LayerRail manual collapse/expand with MapStage railCollapsed prop and expand pill inside .wf2-map-pane', () => {
    renderApp();

    const workspace = screen.getByTestId('wf2-workspace');
    const mapPane = screen.getByTestId('wf2-map-pane');
    const mapStage = screen.getByTestId('iso-contour-map-stage');
    const announcer = screen.getByTestId('workspace-layout-status');

    fireEvent.click(screen.getByTestId('layer-rail-collapse-btn'));

    expect(workspace.getAttribute('data-rail-collapsed')).toBe('true');
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('0px');
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('true');
    expect(screen.queryByTestId('split-handle-rail')).toBeNull();
    const expandPill = within(mapPane).getByTestId('layer-rail-expand-btn');
    expect(expandPill).toBeTruthy();
    expect(announcer.textContent).toMatch(/collapsed/i);

    // Click expand restores rail and remounts split handle
    fireEvent.click(expandPill);

    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('244px');
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('false');
    expect(screen.getByTestId('split-handle-rail')).toBeTruthy();
    expect(screen.queryByTestId('layer-rail-expand-btn')).toBeNull();
    expect(announcer.textContent).toMatch(/expanded/i);
  });

  it('auto-collapses LayerRail at 800px with Side dock open and closes InspectorDock if user expands LayerRail', () => {
    setViewportSize(800, 800);
    renderApp({ initialSearch: '?layer=wstar&dock=side&hour=13' });

    const workspace = screen.getByTestId('wf2-workspace');
    const mapPane = screen.getByTestId('wf2-map-pane');
    const mapStage = screen.getByTestId('iso-contour-map-stage');

    expect(workspace.getAttribute('data-rail-collapsed')).toBe('true');
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('0px');
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('true');
    expect(screen.queryByTestId('split-handle-rail')).toBeNull();
    expect(screen.getByTestId('split-handle-dock')).toBeTruthy();

    const expandPill = within(mapPane).getByTestId('layer-rail-expand-btn');
    fireEvent.click(expandPill);

    // Expanding while auto-collapsed closes InspectorDock so LayerRail opens without breaking 400px map floor
    expect(screen.queryByRole('complementary', { name: 'Point analysis workbench' })).toBeNull();
    expect(screen.queryByTestId('split-handle-dock')).toBeNull();
    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('false');
    expect(screen.getByTestId('split-handle-rail')).toBeTruthy();
  });

  it('non-destructively clamps wide persisted preferences on shrink and restores them when viewport widens again', () => {
    setViewportSize(1920, 1080);
    renderApp({ seedPrefs: { sideDockWidthPx: 760, railWidthPx: 300 } });

    const workspace = screen.getByTestId('wf2-workspace');
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('760px');
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('300px');

    // Shrink to 1024x768 -> budget = 1024 - 400 = 624; dock shrinks first to 324 (or 320) preserving 400px map floor
    triggerWindowResize(1024, 768);
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('324px');
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('300px');

    // Restore 1920x1080 -> preferred 760px & 300px restore cleanly without data loss
    triggerWindowResize(1920, 1080);
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('760px');
    expect(workspace.style.getPropertyValue('--rail-width')).toBe('300px');
  });

  it('updates live layout via ResizeObserver measurements on .wf2-workspace', () => {
    renderApp({ initialSearch: '?layer=wstar&dock=side&hour=13' });

    const workspace = screen.getByTestId('wf2-workspace');
    const mapStage = screen.getByTestId('iso-contour-map-stage');
    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();

    // Simulate ResizeObserver reporting narrow 840px workspace width
    roControl?.notify(workspace, 840, 752);

    expect(workspace.getAttribute('data-rail-collapsed')).toBe('true');
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('true');
    expect(screen.queryByTestId('split-handle-rail')).toBeNull();
  });

  it('omits inline sizing overrides and unmounts splitters & expand pill at mobile viewportWidth <= 720', () => {
    setViewportSize(720, 900);
    renderApp({ seedPrefs: { railCollapsed: true, sideDockWidthPx: 640 } });

    const workspace = screen.getByTestId('wf2-workspace');
    const mapStage = screen.getByTestId('iso-contour-map-stage');

    expect(workspace.style.getPropertyValue('--rail-width')).toBe('');
    expect(workspace.style.getPropertyValue('--dock-width')).toBe('');
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('');
    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();
    expect(workspace.getAttribute('data-resizing')).toBeNull();
    expect(screen.queryByTestId('split-handle-rail')).toBeNull();
    expect(screen.queryByTestId('split-handle-dock')).toBeNull();
    expect(screen.queryByTestId('layer-rail-expand-btn')).toBeNull();
    expect(screen.queryByTestId('layer-rail-collapse-btn')).toBeNull();
    expect(mapStage.getAttribute('data-rail-collapsed')).toBe('false');
    expect(mapStage.getAttribute('data-resizing')).toBe('false');

    // Boundary +1 (721px): exits mobile mode, mounts dock splitter & expand pill (railCollapsed persisted)
    triggerWindowResize(721, 900);
    expect(screen.getByTestId('split-handle-dock')).toBeTruthy();
    expect(screen.getByTestId('layer-rail-expand-btn')).toBeTruthy();
    expect(workspace.getAttribute('data-rail-collapsed')).toBe('true');
  });

  it('disables splitters & expand pill, marks .wf2-workspace inert/aria-hidden, and keeps RBAC dialog clickable when showRbacOverlay is active', async () => {
    renderApp({
      initialSearch: '?layer=wstar&dock=side&scenario=rbac',
      seedPrefs: { railCollapsed: true },
    });

    const workspace = screen.getByTestId('wf2-workspace');
    const dockHandle = screen.getByTestId('split-handle-dock');
    const expandPill = screen.getByTestId('layer-rail-expand-btn') as HTMLButtonElement;
    const rbacDialog = screen.getByRole('dialog', { name: /trusted tester access required/i });

    // Workspace is inert & aria-hidden; RBAC dialog is outside the inert workspace so it remains interactive
    expect(workspace.hasAttribute('inert')).toBe(true);
    expect(workspace.getAttribute('aria-hidden')).toBe('true');
    expect(workspace.contains(rbacDialog)).toBe(false);
    expect(rbacDialog.hasAttribute('inert')).toBe(false);

    // Splitters and expand pill are disabled and removed from tab order
    expect(dockHandle.getAttribute('aria-disabled')).toBe('true');
    expect(dockHandle.getAttribute('tabindex')).toBe('-1');
    expect(expandPill.disabled).toBe(true);
    expect(expandPill.getAttribute('tabindex')).toBe('-1');

    // Clicking "Sign in as Trusted Tester" succeeds and restores workspace interactivity
    fireEvent.click(screen.getByRole('button', { name: 'Sign in as Trusted Tester' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /trusted tester access required/i })).toBeNull();
    });
    expect(workspace.hasAttribute('inert')).toBe(false);
    expect(workspace.getAttribute('aria-hidden')).toBeNull();
    expect(screen.getByTestId('split-handle-dock').getAttribute('tabindex')).toBe('0');
    expect((screen.getByTestId('layer-rail-expand-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('isolates horizontal Bottom-dock splitter ArrowLeft/ArrowRight from hour scrubbing and announces height resets', () => {
    renderApp({ initialSearch: '?layer=wstar&dock=bottom&hour=13' });

    const workspace = screen.getByTestId('wf2-workspace');
    const dockHandle = screen.getByTestId('split-handle-dock');
    const announcer = screen.getByTestId('workspace-layout-status');
    const hourSlider = screen.getByRole('slider', { name: 'Local daylight hour' }) as HTMLInputElement;

    dockHandle.focus();
    fireEvent.keyDown(dockHandle, { key: 'ArrowRight' });
    fireEvent.keyDown(dockHandle, { key: 'ArrowLeft' });
    expect(hourSlider.value).toBe('13');

    // ArrowUp grows Bottom dock by +16px (300 -> 316)
    fireEvent.keyDown(dockHandle, { key: 'ArrowUp' });
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('316px');
    expect(hourSlider.value).toBe('13');

    // Home resets Bottom dock height to 300px and announces via aria-live="polite"
    fireEvent.keyDown(dockHandle, { key: 'Home' });
    expect(workspace.style.getPropertyValue('--dock-height')).toBe('300px');
    expect(announcer.textContent).toMatch(/reset inspector height/i);
  });

  it('closes InspectorDock when user clicks expand on a manually-collapsed rail at 800px with Side dock open', () => {
    setViewportSize(800, 800);
    renderApp({
      initialSearch: '?layer=wstar&dock=side&hour=13',
      seedPrefs: { railCollapsed: true },
    });

    const workspace = screen.getByTestId('wf2-workspace');
    const expandPill = screen.getByTestId('layer-rail-expand-btn');
    fireEvent.click(expandPill);

    expect(screen.queryByRole('complementary', { name: 'Point analysis workbench' })).toBeNull();
    expect(workspace.getAttribute('data-rail-collapsed')).toBeNull();
    expect(screen.getByTestId('split-handle-rail')).toBeTruthy();
  });

  it('removes legacy fixed right:176px / right:158px MapLayoutPopover overrides from App.tsx so chrome.css containment applies at 400px MapPane', () => {
    const appSource = loadAppSource();
    expect(appSource).not.toMatch(/right:\s*176px/);
    expect(appSource).not.toMatch(/right:\s*158px/);
    expect(appSource).not.toMatch(/calc\(100%\s*-\s*170px\)/);
  });
});
