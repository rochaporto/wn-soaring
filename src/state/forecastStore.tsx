import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Wf2Env } from '../contracts/env';
import type {
  CycleManifest,
  DataMode,
  DemoScenario,
  DomainPeaksSummary,
  EnsembleStat,
  ForecastDataClient,
  GliderPolar,
  LocalPin,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  SoaringLayer,
  TerrainElevationGrid,
  ThemeMode,
  UnitSystem,
} from '../contracts/forecast';
import type { InspectorDockMode, InspectorViewId } from '../contracts/inspector';
import { validateCycleManifest } from '../contracts/validation';
import {
  CANONICAL_AIRFIELDS,
  DAYLIGHT_HOURS,
  DOMAIN_CENTER,
  isInsideDomain,
  latLngToGridCell,
  modelForDay,
} from '../domain/geo';
import { computeAglM, decodeLayerValue, isBelowCutoff } from '../domain/layers';
import {
  BOTTOM_DOCK_MIN_PX,
  BOTTOM_DOCK_PERSIST_MAX_PX,
  RAIL_MAX_PX,
  RAIL_MIN_PX,
  SIDE_DOCK_MIN_PX,
  SIDE_DOCK_PERSIST_MAX_PX,
  type PaneId,
} from './paneLayout';
import {
  selectActiveModel,
  selectActiveModelInfo,
  selectEffectiveBasemapBackend,
  selectEffectivePaneLayout,
  selectForecastDate,
  selectIsHighSpread,
  selectIsScrubberDisabled,
  selectUrlState,
} from './selectors';
import {
  clampOverlayOpacity,
  createPreferencesStorage,
  sanitizeBasemapPrefs,
  type NewLocalPinInput,
  type PersistedBasemapPrefs,
  type PreferencesStorage,
} from './storage';
import {
  DEFAULT_URL_POINT,
  isValidLatLng,
  isValidUrlZoom,
  parseUrlStateDetailed,
  serializeUrlState,
  URL_DAY_MAX,
  URL_DAY_MIN,
  type UrlPointTarget,
} from './urlCodec';

export {
  selectActiveModel,
  selectActiveModelInfo,
  selectEffectiveBasemapBackend,
  selectEffectivePaneLayout,
  selectForecastDate,
  selectIsHighSpread,
  selectIsScrubberDisabled,
  selectUrlState,
};

export interface HoveredPointState {
  readonly lat: number;
  readonly lng: number;
  readonly insideDomain: boolean;
  readonly value: number | null;
  readonly hsurfM: number | null;
  readonly aglM: number | null;
  readonly belowCutoff: boolean;
  readonly airfieldId?: string;
}

export interface ForecastState {
  readonly env: Wf2Env;
  readonly dataMode: DataMode;
  readonly layer: SoaringLayer;
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly units: UnitSystem;
  readonly theme: ThemeMode;
  readonly scenario: DemoScenario;
  readonly stale: boolean;
  readonly outsideDomain: boolean;
  readonly inspectorOpen: boolean;
  readonly inspectorView: InspectorViewId;
  readonly inspectorDock: InspectorDockMode;
  readonly railWidthPx: number | undefined;
  readonly sideDockWidthPx: number | undefined;
  readonly bottomDockHeightPx: number | undefined;
  readonly railCollapsed: boolean;
  readonly zoom: number;
  readonly centerLat: number;
  readonly centerLng: number;
  readonly basemapLayout: PersistedBasemapPrefs;
  readonly localPins: readonly LocalPin[];
  readonly storageAvailable: boolean;
  readonly manifest: CycleManifest | null;
  readonly manifestLoading: boolean;
  readonly manifestError: string | null;
  readonly terrainGrid: TerrainElevationGrid | null;
  readonly terrainError: string | null;
  readonly layerGrid: QuantizedLayerGrid | null;
  readonly layerLoading: boolean;
  readonly layerError: string | null;
  readonly domainPeaks: DomainPeaksSummary | null;
  readonly selectedPoint: UrlPointTarget | null;
  readonly selectedAnalysis: PointAnalysisResponse | null;
  readonly pointLoading: boolean;
  readonly pointError: string | null;
  readonly hoveredPoint: HoveredPointState | null;
}

export interface ViewportPatch {
  readonly zoom?: number;
  readonly centerLat?: number;
  readonly centerLng?: number;
}

export interface ForecastStoreActions {
  setLayer(layer: SoaringLayer): void;
  setDay(day: number): void;
  setHour(hour: number): void;
  stepHour(delta: number): void;
  setStat(stat: EnsembleStat): void;
  setPolar(polar: GliderPolar): void;
  setUnits(units: UnitSystem): void;
  setTheme(theme: ThemeMode): void;
  setScenario(scenario: DemoScenario): void;
  setStaleOverride(stale: boolean | null): void;
  setInspectorOpen(open: boolean): void;
  toggleInspector(): void;
  setInspectorView(view: InspectorViewId): void;
  setInspectorDock(dock: InspectorDockMode): void;
  setRailWidthPx(px: number): void;
  setSideDockWidthPx(px: number): void;
  setBottomDockHeightPx(px: number): void;
  setRailCollapsed(collapsed: boolean): void;
  resetPaneSize(pane: PaneId): void;
  setBasemapLayout(patch: Partial<PersistedBasemapPrefs>): void;
  setViewport(patch: ViewportPatch): void;
  selectAirfield(airfieldId: string): void;
  selectCoords(lat: number, lng: number): void;
  clearSelectedPoint(): void;
  setHoveredCoords(lat: number, lng: number): void;
  clearHover(): void;
  addLocalPin(input: NewLocalPinInput): LocalPin;
  removeLocalPin(id: string): boolean;
  shareUrl(baseUrl?: string): string;
  retry(): void;
}

export interface ForecastStoreContextValue {
  readonly state: ForecastState;
  readonly actions: ForecastStoreActions;
}

export interface ForecastStoreProviderProps {
  readonly client: ForecastDataClient;
  readonly initialSearch?: string;
  readonly env: Wf2Env;
  readonly storage?: PreferencesStorage;
  readonly syncUrl?: boolean;
  readonly children: ReactNode;
}

const VALID_HOURS_SET = new Set<number>(DAYLIGHT_HOURS);

function safePerfMark(name: string): void {
  try {
    if (typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.mark === 'function') {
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
    // Ignore performance measure failures if marks were cleared.
  }
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.length > 0) return err.message;
  return String(err);
}

function readWindowSearch(): string {
  try {
    return typeof window !== 'undefined' && typeof window.location?.search === 'string'
      ? window.location.search
      : '';
  } catch {
    return '';
  }
}

function computeHoveredPoint(
  lat: number,
  lng: number,
  layerGrid: QuantizedLayerGrid | null,
  terrainGrid: TerrainElevationGrid | null,
  manifest: CycleManifest | null,
): HoveredPointState {
  const insideDomain = isInsideDomain(lat, lng, layerGrid?.bounds);
  if (!insideDomain) {
    return {
      lat,
      lng,
      insideDomain: false,
      value: null,
      hsurfM: null,
      aglM: null,
      belowCutoff: false,
    };
  }

  let hsurfM: number | null = null;
  const hsurfSource = layerGrid?.hsurf_m ?? terrainGrid?.hsurf_m;
  const hsurfWidth = layerGrid?.hsurf_m ? layerGrid.width : terrainGrid?.width;
  const hsurfHeight = layerGrid?.hsurf_m ? layerGrid.height : terrainGrid?.height;
  const hsurfBounds = layerGrid?.hsurf_m ? layerGrid.bounds : terrainGrid?.bounds;

  if (hsurfSource && hsurfWidth && hsurfHeight && hsurfBounds) {
    const cell = latLngToGridCell(lat, lng, hsurfWidth, hsurfHeight, hsurfBounds);
    if (cell && cell.index < hsurfSource.length) {
      hsurfM = hsurfSource[cell.index]!;
    }
  }

  let value: number | null = null;
  let aglM: number | null = null;
  let belowCutoff = false;

  if (layerGrid) {
    const cell = latLngToGridCell(lat, lng, layerGrid.width, layerGrid.height, layerGrid.bounds);
    if (cell && cell.index < layerGrid.values.length) {
      const byte = layerGrid.values[cell.index]!;
      value = decodeLayerValue(layerGrid.layer, byte, layerGrid.stat);
      if (layerGrid.layer === 'hcrit' && layerGrid.stat !== 'spread' && hsurfM !== null) {
        aglM = computeAglM(value, hsurfM);
      }
      belowCutoff = isBelowCutoff(layerGrid.layer, value, {
        stat: layerGrid.stat,
        hsurfM: hsurfM ?? 0,
      });
    }
  }

  const airfields = manifest?.airfields ?? CANONICAL_AIRFIELDS;
  const nearby = airfields.find(
    (af) => Math.abs(af.lat - lat) <= 0.08 && Math.abs(af.lng - lng) <= 0.08,
  );

  return {
    lat,
    lng,
    insideDomain: true,
    value,
    hsurfM,
    aglM,
    belowCutoff,
    ...(nearby ? { airfieldId: nearby.id } : {}),
  };
}

const ForecastStoreContext = createContext<ForecastStoreContextValue | null>(null);

export function ForecastStoreProvider({
  client,
  initialSearch,
  env,
  storage: providedStorage,
  syncUrl = false,
  children,
}: ForecastStoreProviderProps) {
  const storageRef = useRef<PreferencesStorage | null>(null);
  if (storageRef.current === null) {
    storageRef.current = providedStorage ?? createPreferencesStorage();
  }
  const storage = storageRef.current;

  const initialHydration = useMemo(() => {
    const search = initialSearch !== undefined ? initialSearch : readWindowSearch();
    const parsed = parseUrlStateDetailed(search);
    const saved = storage.read();

    const polar = parsed.presentKeys.has('polar') ? parsed.state.polar : saved.polar;
    const basemapBackend = parsed.presentKeys.has('basemap')
      ? parsed.state.basemap
      : saved.basemapLayout.backend;
    const basemapLayout: PersistedBasemapPrefs = {
      ...saved.basemapLayout,
      backend: basemapBackend,
    };

    return {
      url: parsed.state,
      polar,
      units: saved.units,
      theme: saved.theme,
      localPins: saved.localPins,
      basemapLayout,
      railWidthPx: saved.railWidthPx,
      sideDockWidthPx: saved.sideDockWidthPx,
      bottomDockHeightPx: saved.bottomDockHeightPx,
      railCollapsed: saved.railCollapsed ?? false,
      storageAvailable: storage.isPersistentAvailable(),
    };
  }, [initialSearch, storage]);

  const [layer, setLayerState] = useState<SoaringLayer>(initialHydration.url.layer);
  const [day, setDayState] = useState<number>(initialHydration.url.day);
  const [hour, setHourState] = useState<number>(initialHydration.url.hour);
  const [stat, setStatState] = useState<EnsembleStat>(initialHydration.url.stat);
  const [polar, setPolarState] = useState<GliderPolar>(initialHydration.polar);
  const [units, setUnitsState] = useState<UnitSystem>(initialHydration.units);
  const [theme, setThemeState] = useState<ThemeMode>(initialHydration.theme);
  const [scenario, setScenarioState] = useState<DemoScenario>(initialHydration.url.scenario);
  const [staleOverride, setStaleOverrideState] = useState<boolean | null>(null);

  const [inspectorOpen, setInspectorOpenState] = useState<boolean>(true);
  const [inspectorView, setInspectorViewState] = useState<InspectorViewId>(initialHydration.url.view);
  const [inspectorDock, setInspectorDockState] = useState<InspectorDockMode>(initialHydration.url.dock);

  const [railWidthPx, setRailWidthPxState] = useState<number | undefined>(initialHydration.railWidthPx);
  const [sideDockWidthPx, setSideDockWidthPxState] = useState<number | undefined>(
    initialHydration.sideDockWidthPx,
  );
  const [bottomDockHeightPx, setBottomDockHeightPxState] = useState<number | undefined>(
    initialHydration.bottomDockHeightPx,
  );
  const [railCollapsed, setRailCollapsedState] = useState<boolean>(initialHydration.railCollapsed);

  const [zoom, setZoomState] = useState<number>(initialHydration.url.z);
  const [centerLat, setCenterLatState] = useState<number>(DOMAIN_CENTER.lat);
  const [centerLng, setCenterLngState] = useState<number>(DOMAIN_CENTER.lng);
  const [basemapLayout, setBasemapLayoutState] = useState<PersistedBasemapPrefs>(
    initialHydration.basemapLayout,
  );
  const [localPins, setLocalPinsState] = useState<readonly LocalPin[]>(initialHydration.localPins);
  const [storageAvailable, setStorageAvailable] = useState<boolean>(initialHydration.storageAvailable);

  const [manifest, setManifest] = useState<CycleManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState<boolean>(true);
  const [manifestError, setManifestError] = useState<string | null>(null);

  const [terrainGrid, setTerrainGrid] = useState<TerrainElevationGrid | null>(null);
  const [terrainError, setTerrainError] = useState<string | null>(null);

  const [layerGrid, setLayerGrid] = useState<QuantizedLayerGrid | null>(null);
  const [layerLoading, setLayerLoading] = useState<boolean>(true);
  const [layerError, setLayerError] = useState<string | null>(null);
  const [domainPeaks, setDomainPeaks] = useState<DomainPeaksSummary | null>(null);

  const [selectedPoint, setSelectedPointState] = useState<UrlPointTarget | null>(
    initialHydration.url.pt,
  );
  const [selectedAnalysis, setSelectedAnalysis] = useState<PointAnalysisResponse | null>(null);
  const [pointLoading, setPointLoading] = useState<boolean>(false);
  const [pointError, setPointError] = useState<string | null>(null);
  const [hoveredCoords, setHoveredCoordsState] = useState<{ readonly lat: number; readonly lng: number } | null>(
    null,
  );

  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const manifestReqIdRef = useRef<number>(0);
  const terrainReqIdRef = useRef<number>(0);
  const layerReqIdRef = useRef<number>(0);
  const pointReqIdRef = useRef<number>(0);
  const manifestRef = useRef<CycleManifest | null>(manifest);
  manifestRef.current = manifest;

  // Fetch and strictly validate CycleManifest.
  useEffect(() => {
    const reqId = ++manifestReqIdRef.current;
    setManifestLoading(true);
    setManifestError(null);

    client
      .getLatestManifest(scenario)
      .then((raw) => {
        if (reqId !== manifestReqIdRef.current) return;
        const validated = validateCycleManifest(raw);
        setManifest(validated);
        setManifestLoading(false);
      })
      .catch((err: unknown) => {
        if (reqId !== manifestReqIdRef.current) return;
        setManifest(null);
        setManifestError(toErrorMessage(err));
        setManifestLoading(false);
      });

    return () => {
      manifestReqIdRef.current += 1;
    };
  }, [client, scenario, reloadNonce]);

  // Fetch static TerrainElevationGrid once per client / retry.
  useEffect(() => {
    const reqId = ++terrainReqIdRef.current;
    setTerrainError(null);

    client
      .getTerrainGrid()
      .then((grid) => {
        if (reqId !== terrainReqIdRef.current) return;
        setTerrainGrid(grid);
      })
      .catch((err: unknown) => {
        if (reqId !== terrainReqIdRef.current) return;
        setTerrainError(toErrorMessage(err));
      });

    return () => {
      terrainReqIdRef.current += 1;
    };
  }, [client, reloadNonce]);

  // Fetch active QuantizedLayerGrid (+ optional DomainPeaksSummary) with performance marks.
  useEffect(() => {
    const reqId = ++layerReqIdRef.current;
    const startMark = `wf2:stat-swap-start-${reqId}`;
    const endMark = `wf2:stat-swap-end-${reqId}`;
    safePerfMark(startMark);
    setLayerGrid(null);
    setDomainPeaks(null);
    setLayerLoading(true);
    setLayerError(null);

    const gridPromise = client.getLayerGrid({
      layer,
      day,
      hour,
      stat,
      polar,
      scenario,
    });

    const peaksPromise = client.getDomainPeaks
      ? client.getDomainPeaks({ day, hour, stat, polar, scenario }).catch(() => null)
      : Promise.resolve(null);

    Promise.all([gridPromise, peaksPromise])
      .then(([grid, peaks]) => {
        if (reqId !== layerReqIdRef.current) return;
        setLayerGrid(grid);
        setDomainPeaks(peaks);
        setLayerLoading(false);
        safePerfMark(endMark);
        safePerfMeasure('wf2:stat-swap', startMark, endMark);
      })
      .catch((err: unknown) => {
        if (reqId !== layerReqIdRef.current) return;
        setLayerGrid(null);
        setDomainPeaks(null);
        setLayerError(toErrorMessage(err));
        setLayerLoading(false);
        safePerfMark(endMark);
        safePerfMeasure('wf2:stat-swap', startMark, endMark);
      });

    return () => {
      layerReqIdRef.current += 1;
    };
  }, [client, layer, day, hour, stat, polar, scenario, reloadNonce]);

  // Fetch PointAnalysisResponse for selected point with performance marks.
  useEffect(() => {
    const reqId = ++pointReqIdRef.current;
    if (selectedPoint === null) {
      setSelectedAnalysis(null);
      setPointLoading(false);
      setPointError(null);
      return;
    }

    const startMark = `wf2:point-query-start-${reqId}`;
    const endMark = `wf2:point-query-end-${reqId}`;
    safePerfMark(startMark);
    setSelectedAnalysis(null);
    setPointLoading(true);
    setPointError(null);

    client
      .getPointAnalysis({
        lat: selectedPoint.lat,
        lng: selectedPoint.lng,
        day,
        stat,
        polar,
        scenario,
      })
      .then((response) => {
        if (reqId !== pointReqIdRef.current) return;
        setSelectedAnalysis(response);
        setPointLoading(false);
        safePerfMark(endMark);
        safePerfMeasure('wf2:point-query', startMark, endMark);
      })
      .catch((err: unknown) => {
        if (reqId !== pointReqIdRef.current) return;
        setSelectedAnalysis(null);
        setPointError(toErrorMessage(err));
        setPointLoading(false);
        safePerfMark(endMark);
        safePerfMeasure('wf2:point-query', startMark, endMark);
      });

    return () => {
      pointReqIdRef.current += 1;
    };
  }, [client, selectedPoint, day, stat, polar, scenario, reloadNonce]);

  // Compute orthogonal runtime states separate from DemoScenario.
  const manifestStale = useMemo(() => {
    if (!manifest) return false;
    return manifest.models[modelForDay(day)].stale;
  }, [manifest, day]);

  const stale = staleOverride !== null ? staleOverride : manifestStale;

  const outsideDomain = useMemo(() => {
    if (selectedPoint === null) return false;
    if (!isInsideDomain(selectedPoint.lat, selectedPoint.lng)) return true;
    if (!pointLoading && selectedAnalysis !== null && !selectedAnalysis.inside_domain) return true;
    return false;
  }, [selectedPoint, pointLoading, selectedAnalysis]);

  const hoveredPoint = useMemo(() => {
    if (hoveredCoords === null) return null;
    return computeHoveredPoint(
      hoveredCoords.lat,
      hoveredCoords.lng,
      layerGrid,
      terrainGrid,
      manifest,
    );
  }, [hoveredCoords, layerGrid, terrainGrid, manifest]);

  const state: ForecastState = useMemo(
    () => ({
      env,
      dataMode: client.mode,
      layer,
      day,
      hour,
      stat,
      polar,
      units,
      theme,
      scenario,
      stale,
      outsideDomain,
      inspectorOpen,
      inspectorView,
      inspectorDock,
      railWidthPx,
      sideDockWidthPx,
      bottomDockHeightPx,
      railCollapsed,
      zoom,
      centerLat,
      centerLng,
      basemapLayout,
      localPins,
      storageAvailable,
      manifest,
      manifestLoading,
      manifestError,
      terrainGrid,
      terrainError,
      layerGrid,
      layerLoading,
      layerError,
      domainPeaks,
      selectedPoint,
      selectedAnalysis,
      pointLoading,
      pointError,
      hoveredPoint,
    }),
    [
      env,
      client.mode,
      layer,
      day,
      hour,
      stat,
      polar,
      units,
      theme,
      scenario,
      stale,
      outsideDomain,
      inspectorOpen,
      inspectorView,
      inspectorDock,
      railWidthPx,
      sideDockWidthPx,
      bottomDockHeightPx,
      railCollapsed,
      zoom,
      centerLat,
      centerLng,
      basemapLayout,
      localPins,
      storageAvailable,
      manifest,
      manifestLoading,
      manifestError,
      terrainGrid,
      terrainError,
      layerGrid,
      layerLoading,
      layerError,
      domainPeaks,
      selectedPoint,
      selectedAnalysis,
      pointLoading,
      pointError,
      hoveredPoint,
    ],
  );

  const stateRef = useRef<ForecastState>(state);
  stateRef.current = state;

  // Optional browser URL synchronization.
  useEffect(() => {
    if (!syncUrl) return;
    try {
      if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
        const nextSearch = serializeUrlState({
          layer,
          day,
          hour,
          stat,
          polar,
          basemap: basemapLayout.backend,
          view: inspectorView,
          dock: inspectorDock,
          z: zoom,
          pt: selectedPoint ?? DEFAULT_URL_POINT,
          scenario,
        });
        window.history.replaceState(null, '', nextSearch);
      }
    } catch {
      // Ignore history API restrictions in sandboxed environments.
    }
  }, [
    syncUrl,
    layer,
    day,
    hour,
    stat,
    polar,
    basemapLayout.backend,
    inspectorView,
    inspectorDock,
    zoom,
    selectedPoint,
    scenario,
  ]);

  const setLayer = useCallback((next: SoaringLayer) => {
    setLayerState(next);
  }, []);

  const setDay = useCallback((next: number) => {
    if (!Number.isInteger(next) || next < URL_DAY_MIN || next > URL_DAY_MAX) return;
    setDayState(next);
  }, []);

  const setHour = useCallback((next: number) => {
    if (!Number.isInteger(next) || !VALID_HOURS_SET.has(next)) return;
    setHourState(next);
  }, []);

  const stepHour = useCallback((delta: number) => {
    if (!Number.isInteger(delta) || delta === 0) return;
    setHourState((prev) => {
      const idx = DAYLIGHT_HOURS.indexOf(prev as (typeof DAYLIGHT_HOURS)[number]);
      const baseIdx = idx >= 0 ? idx : 0;
      const nextIdx = Math.min(DAYLIGHT_HOURS.length - 1, Math.max(0, baseIdx + delta));
      return DAYLIGHT_HOURS[nextIdx]!;
    });
  }, []);

  const setStat = useCallback((next: EnsembleStat) => {
    setStatState(next);
  }, []);

  const setPolar = useCallback(
    (next: GliderPolar) => {
      setPolarState(next);
      storage.update({ polar: next });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setUnits = useCallback(
    (next: UnitSystem) => {
      setUnitsState(next);
      storage.update({ units: next });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setTheme = useCallback(
    (next: ThemeMode) => {
      setThemeState(next);
      storage.update({ theme: next });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setScenario = useCallback((next: DemoScenario) => {
    setScenarioState(next);
  }, []);

  const setStaleOverride = useCallback((next: boolean | null) => {
    setStaleOverrideState(next);
  }, []);

  const setInspectorOpen = useCallback((open: boolean) => {
    setInspectorOpenState(open);
  }, []);

  const toggleInspector = useCallback(() => {
    setInspectorOpenState((prev) => !prev);
  }, []);

  const setInspectorView = useCallback((view: InspectorViewId) => {
    setInspectorViewState(view);
  }, []);

  const setInspectorDock = useCallback((dock: InspectorDockMode) => {
    setInspectorDockState(dock);
  }, []);

  const setRailWidthPx = useCallback(
    (px: number) => {
      if (typeof px !== 'number' || !Number.isFinite(px)) return;
      const rounded = Math.round(px);
      if (rounded < RAIL_MIN_PX || rounded > RAIL_MAX_PX) return;
      setRailWidthPxState(rounded);
      storage.update({ railWidthPx: rounded });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setSideDockWidthPx = useCallback(
    (px: number) => {
      if (typeof px !== 'number' || !Number.isFinite(px)) return;
      const rounded = Math.round(px);
      if (rounded < SIDE_DOCK_MIN_PX || rounded > SIDE_DOCK_PERSIST_MAX_PX) return;
      setSideDockWidthPxState(rounded);
      storage.update({ sideDockWidthPx: rounded });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setBottomDockHeightPx = useCallback(
    (px: number) => {
      if (typeof px !== 'number' || !Number.isFinite(px)) return;
      const rounded = Math.round(px);
      if (rounded < BOTTOM_DOCK_MIN_PX || rounded > BOTTOM_DOCK_PERSIST_MAX_PX) return;
      setBottomDockHeightPxState(rounded);
      storage.update({ bottomDockHeightPx: rounded });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setRailCollapsed = useCallback(
    (collapsed: boolean) => {
      if (typeof collapsed !== 'boolean') return;
      setRailCollapsedState(collapsed);
      storage.update({ railCollapsed: collapsed });
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const resetPaneSize = useCallback(
    (pane: PaneId) => {
      if (pane === 'rail') {
        setRailWidthPxState(undefined);
        storage.update({ railWidthPx: undefined });
      } else if (pane === 'sideDock') {
        setSideDockWidthPxState(undefined);
        storage.update({ sideDockWidthPx: undefined });
      } else if (pane === 'bottomDock') {
        setBottomDockHeightPxState(undefined);
        storage.update({ bottomDockHeightPx: undefined });
      } else {
        return;
      }
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setBasemapLayout = useCallback(
    (patch: Partial<PersistedBasemapPrefs>) => {
      const normalizedPatch: Partial<PersistedBasemapPrefs> =
        patch.overlayOpacity !== undefined
          ? { ...patch, overlayOpacity: clampOverlayOpacity(patch.overlayOpacity) }
          : patch;
      storage.update({ basemapLayout: normalizedPatch });
      setBasemapLayoutState((prev) => sanitizeBasemapPrefs({ ...prev, ...normalizedPatch }));
      setStorageAvailable(storage.isPersistentAvailable());
    },
    [storage],
  );

  const setViewport = useCallback((patch: ViewportPatch) => {
    if (patch.zoom !== undefined && isValidUrlZoom(patch.zoom)) {
      setZoomState(patch.zoom);
    }
    if (
      patch.centerLat !== undefined &&
      patch.centerLng !== undefined &&
      isValidLatLng(patch.centerLat, patch.centerLng)
    ) {
      setCenterLatState(patch.centerLat);
      setCenterLngState(patch.centerLng);
    }
  }, []);

  const selectAirfield = useCallback((airfieldId: string) => {
    const airfields = manifestRef.current?.airfields ?? CANONICAL_AIRFIELDS;
    const match = airfields.find((af) => af.id === airfieldId);
    if (!match) return;
    setSelectedPointState({
      kind: 'airfield',
      id: match.id,
      lat: match.lat,
      lng: match.lng,
    });
  }, []);

  const selectCoords = useCallback((lat: number, lng: number) => {
    if (!isValidLatLng(lat, lng)) return;
    setSelectedPointState({ kind: 'coords', lat, lng });
  }, []);

  const clearSelectedPoint = useCallback(() => {
    setSelectedPointState(null);
  }, []);

  const setHoveredCoords = useCallback((lat: number, lng: number) => {
    if (!isValidLatLng(lat, lng)) return;
    setHoveredCoordsState({ lat, lng });
  }, []);

  const clearHover = useCallback(() => {
    setHoveredCoordsState(null);
  }, []);

  const addLocalPin = useCallback(
    (input: NewLocalPinInput): LocalPin => {
      const created = storage.addLocalPin(input);
      setLocalPinsState(storage.listLocalPins());
      setStorageAvailable(storage.isPersistentAvailable());
      return created;
    },
    [storage],
  );

  const removeLocalPin = useCallback(
    (id: string): boolean => {
      const removed = storage.removeLocalPin(id);
      if (removed) {
        setLocalPinsState(storage.listLocalPins());
      }
      setStorageAvailable(storage.isPersistentAvailable());
      return removed;
    },
    [storage],
  );

  const shareUrl = useCallback((baseUrl?: string): string => {
    const query = serializeUrlState(selectUrlState(stateRef.current));
    if (!baseUrl) return query;
    const stripped = baseUrl.split('?')[0] ?? baseUrl;
    return `${stripped}${query}`;
  }, []);

  const retry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const actions: ForecastStoreActions = useMemo(
    () => ({
      setLayer,
      setDay,
      setHour,
      stepHour,
      setStat,
      setPolar,
      setUnits,
      setTheme,
      setScenario,
      setStaleOverride,
      setInspectorOpen,
      toggleInspector,
      setInspectorView,
      setInspectorDock,
      setRailWidthPx,
      setSideDockWidthPx,
      setBottomDockHeightPx,
      setRailCollapsed,
      resetPaneSize,
      setBasemapLayout,
      setViewport,
      selectAirfield,
      selectCoords,
      clearSelectedPoint,
      setHoveredCoords,
      clearHover,
      addLocalPin,
      removeLocalPin,
      shareUrl,
      retry,
    }),
    [
      setLayer,
      setDay,
      setHour,
      stepHour,
      setStat,
      setPolar,
      setUnits,
      setTheme,
      setScenario,
      setStaleOverride,
      setInspectorOpen,
      toggleInspector,
      setInspectorView,
      setInspectorDock,
      setRailWidthPx,
      setSideDockWidthPx,
      setBottomDockHeightPx,
      setRailCollapsed,
      resetPaneSize,
      setBasemapLayout,
      setViewport,
      selectAirfield,
      selectCoords,
      clearSelectedPoint,
      setHoveredCoords,
      clearHover,
      addLocalPin,
      removeLocalPin,
      shareUrl,
      retry,
    ],
  );

  const value = useMemo<ForecastStoreContextValue>(() => ({ state, actions }), [state, actions]);

  return <ForecastStoreContext.Provider value={value}>{children}</ForecastStoreContext.Provider>;
}

export function useForecastStore(): ForecastStoreContextValue {
  const ctx = useContext(ForecastStoreContext);
  if (ctx === null) {
    throw new Error('useForecastStore must be used within a ForecastStoreProvider');
  }
  return ctx;
}

export function useForecastState(): ForecastState {
  return useForecastStore().state;
}

export function useForecastActions(): ForecastStoreActions {
  return useForecastStore().actions;
}

export function useForecastSelector<T>(selector: (state: ForecastState) => T): T {
  const { state } = useForecastStore();
  return selector(state);
}
