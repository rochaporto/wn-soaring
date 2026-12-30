/**
 * Authoritative domain and wire contracts for the static Alpine soaring
 * forecast web application. All interfaces are readonly to keep state flow
 * unidirectional and preserve wire parity between sample and future HTTP
 * backends.
 */

export const SOARING_LAYERS = ['pfd', 'wstar', 'hcrit', 'xc'] as const;
export type SoaringLayer = (typeof SOARING_LAYERS)[number];

export const ENSEMBLE_STATS = ['p10', 'p50', 'p90', 'spread'] as const;
export type EnsembleStat = (typeof ENSEMBLE_STATS)[number];

export const GLIDER_POLAR_IDS = ['club', '15m', '18m', 'open'] as const;
export type GliderPolar = (typeof GLIDER_POLAR_IDS)[number];

/**
 * Strictly the 5 UI demo scenarios. Runtime conditions such as `stale` and
 * `outsideDomain` are modeled as orthogonal fields on responses and manifests.
 */
export const DEMO_SCENARIOS = [
  'populated',
  'empty',
  'loading',
  'error',
  'rbac',
] as const;
export type DemoScenario = (typeof DEMO_SCENARIOS)[number];

export const UNIT_SYSTEMS = ['metric', 'aviation'] as const;
export type UnitSystem = (typeof UNIT_SYSTEMS)[number];

export const THEME_MODES = ['light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const BASEMAP_BACKENDS = ['offline', 'osm', 'gmaps'] as const;
export type BasemapBackend = (typeof BASEMAP_BACKENDS)[number];

export const BASEMAP_STYLES = ['terrain', 'roads', 'satellite', 'hybrid'] as const;
export type BasemapStyle = (typeof BASEMAP_STYLES)[number];

export const DOCK_POSITIONS = ['side', 'bottom'] as const;
export type DockPosition = (typeof DOCK_POSITIONS)[number];

export const WORKBENCH_TABS = ['meteogram', 'skewt', 'split'] as const;
export type WorkbenchTab = (typeof WORKBENCH_TABS)[number];

export const MODEL_IDS = ['icon-ch1', 'icon-ch2'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

export const DATA_PROVIDER_MODES = ['sample', 'http'] as const;
export type DataProviderMode = (typeof DATA_PROVIDER_MODES)[number];

export const FORECAST_DAY_OFFSETS = [0, 1, 2, 3, 4] as const;
export type ForecastDayOffset = (typeof FORECAST_DAY_OFFSETS)[number];

export const FORECAST_HOURS_LOCAL = [
  8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
] as const;
export type ForecastHourLocal = (typeof FORECAST_HOURS_LOCAL)[number];

export const SAMPLE_ATTRIBUTION = 'Sample Alpine fixtures (ICON-CH1/CH2 schema)';
export const SAMPLE_DISCLAIMER =
  'Sample forecast data (offline prototype) · v1 thermal layers only — not for official flight briefings';

export interface MercatorTileBounds {
  readonly zoom: 7;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
}

export interface ModelCycleInfo {
  readonly init_time: string;
  readonly resolution_km: number;
  readonly members: number;
  readonly horizon_hours: number;
  readonly stale: boolean;
}

export interface CycleManifest {
  readonly schema_version: 1;
  readonly data_mode: DataProviderMode;
  readonly updated_utc: string;
  readonly attribution?: string;
  readonly disclaimer?: string;
  readonly models: Readonly<Record<ModelId, ModelCycleInfo>>;
}

export interface LayerGridRequest {
  readonly layer: SoaringLayer;
  readonly model: ModelId;
  readonly dayOffset: ForecastDayOffset;
  readonly hourLocal: ForecastHourLocal;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly scenario?: DemoScenario;
}

export interface QuantizedLayerGrid {
  readonly layer: SoaringLayer;
  readonly model: ModelId;
  readonly dayOffset: ForecastDayOffset;
  readonly hourLocal: ForecastHourLocal;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly width: number;
  readonly height: number;
  readonly bounds: MercatorTileBounds;
  readonly scale: number;
  readonly unit: string;
  readonly values: Uint8Array;
  /**
   * Static surface elevation (m MSL) aligned 1:1 with `values`, paired with
   * `hcrit` grids to compute exact AGL clearance and apply the < 300 m AGL mask.
   */
  readonly hsurfM?: Float32Array;
  readonly minValue: number;
  readonly maxValue: number;
}

export interface AirfieldMetadata {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly lat: number;
  readonly lng: number;
  readonly elev_m: number;
}

export interface QuantileSummary {
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
}

export interface HourlySoaringPoint {
  readonly hour_local: ForecastHourLocal;
  readonly wstar: QuantileSummary;
  readonly hcrit_msl: QuantileSummary;
  readonly hcrit_agl: QuantileSummary;
  readonly xc_by_polar: Readonly<Record<GliderPolar, QuantileSummary>>;
}

export interface SkewTLevel {
  readonly p_hpa: number;
  readonly alt_m: number;
  readonly t_c: number;
  readonly td_c: number;
  readonly u_ms: number;
  readonly v_ms: number;
}

export interface SkewTProfile {
  readonly hour_local: ForecastHourLocal;
  readonly hsurf_m: number;
  readonly hcrit_msl_m: number;
  readonly lcl_m: number | null;
  readonly zero_lvl_m: number;
  readonly levels: readonly SkewTLevel[];
}

export interface PointAnalysisRequest {
  readonly lat: number;
  readonly lng: number;
  readonly model: ModelId;
  readonly dayOffset: ForecastDayOffset;
  readonly polar: GliderPolar;
  readonly airfieldId?: string;
  readonly scenario?: DemoScenario;
}

export interface PointAnalysisInsideDomain {
  readonly outsideDomain: false;
  readonly stale: boolean;
  readonly model: ModelId;
  readonly day_offset: ForecastDayOffset;
  readonly lat: number;
  readonly lng: number;
  readonly hsurf_m: number;
  readonly airfield?: AirfieldMetadata;
  readonly attribution: string;
  readonly disclaimer: string;
  readonly pfd_by_polar: Readonly<Record<GliderPolar, QuantileSummary>>;
  readonly hourly: readonly HourlySoaringPoint[];
  readonly skewt_by_hour: readonly SkewTProfile[];
}

export interface PointAnalysisOutsideDomain {
  readonly outsideDomain: true;
  readonly stale: boolean;
  readonly model: ModelId;
  readonly day_offset: ForecastDayOffset;
  readonly lat: number;
  readonly lng: number;
  readonly attribution: string;
  readonly disclaimer: string;
  readonly message: string;
}

export type PointAnalysisResponse =
  | PointAnalysisInsideDomain
  | PointAnalysisOutsideDomain;

export interface ForecastDataClient {
  readonly mode: DataProviderMode;
  getLatestManifest(scenario?: DemoScenario): Promise<CycleManifest>;
  getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid>;
  getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse>;
}

export interface BasemapRenderContext {
  readonly style: BasemapStyle;
  readonly theme: ThemeMode;
  readonly zoom: number;
  readonly bounds: MercatorTileBounds;
}

export interface BasemapProvider {
  readonly backend: BasemapBackend;
  readonly label: string;
  readonly supportedStyles: readonly BasemapStyle[];
  readonly requiresNetwork: boolean;
  readonly attribution: string;
  isAvailable(): boolean;
  getTileUrl?(z: number, x: number, y: number, style: BasemapStyle): string | null;
  getFallbackImageUri?(ctx: BasemapRenderContext): string;
}

export interface WorkbenchViewProps {
  readonly analysis: PointAnalysisResponse | null;
  readonly hourLocal: ForecastHourLocal;
  readonly polar: GliderPolar;
  readonly stat: EnsembleStat;
  readonly units: UnitSystem;
  readonly theme: ThemeMode;
  readonly dockPosition: DockPosition;
  readonly scenario: DemoScenario;
  readonly onSelectHour?: (hour: ForecastHourLocal) => void;
}

export interface WorkbenchViewDescriptor<TComponent = unknown> {
  readonly id: WorkbenchTab | string;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly available: boolean;
  readonly badge?: string;
  readonly order: number;
  readonly component?: TComponent;
}

function isOneOf<T extends string | number>(
  allowed: readonly T[],
  value: unknown,
): value is T {
  return (allowed as readonly unknown[]).includes(value);
}

export function isSoaringLayer(value: unknown): value is SoaringLayer {
  return isOneOf(SOARING_LAYERS, value);
}

export function isEnsembleStat(value: unknown): value is EnsembleStat {
  return isOneOf(ENSEMBLE_STATS, value);
}

export function isGliderPolar(value: unknown): value is GliderPolar {
  return isOneOf(GLIDER_POLAR_IDS, value);
}

export function isDemoScenario(value: unknown): value is DemoScenario {
  return isOneOf(DEMO_SCENARIOS, value);
}

export function isUnitSystem(value: unknown): value is UnitSystem {
  return isOneOf(UNIT_SYSTEMS, value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return isOneOf(THEME_MODES, value);
}

export function isBasemapBackend(value: unknown): value is BasemapBackend {
  return isOneOf(BASEMAP_BACKENDS, value);
}

export function isBasemapStyle(value: unknown): value is BasemapStyle {
  return isOneOf(BASEMAP_STYLES, value);
}

export function isDockPosition(value: unknown): value is DockPosition {
  return isOneOf(DOCK_POSITIONS, value);
}

export function isWorkbenchTab(value: unknown): value is WorkbenchTab {
  return isOneOf(WORKBENCH_TABS, value);
}

export function isModelId(value: unknown): value is ModelId {
  return isOneOf(MODEL_IDS, value);
}

export function isDataProviderMode(value: unknown): value is DataProviderMode {
  return isOneOf(DATA_PROVIDER_MODES, value);
}

export function isForecastDayOffset(value: unknown): value is ForecastDayOffset {
  return isOneOf(FORECAST_DAY_OFFSETS, value);
}

export function isForecastHourLocal(value: unknown): value is ForecastHourLocal {
  return isOneOf(FORECAST_HOURS_LOCAL, value);
}

export class ContractValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContractValidationError';
  }
}

function assertPlainObject(
  value: unknown,
  path: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ContractValidationError(`${path} must be a non-null JSON object`);
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new ContractValidationError(`Unknown key "${key}" in ${path}`);
    }
  }
}

function assertNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ContractValidationError(`${path} must be a non-empty string`);
  }
  return value;
}

function assertPositiveNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ContractValidationError(`${path} must be a finite positive number`);
  }
  return value;
}

function assertBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ContractValidationError(`${path} must be a boolean`);
  }
  return value;
}

const MANIFEST_ALLOWED_KEYS = new Set([
  'schema_version',
  'data_mode',
  'updated_utc',
  'attribution',
  'disclaimer',
  'models',
]);

const MODEL_CYCLE_ALLOWED_KEYS = new Set([
  'init_time',
  'resolution_km',
  'members',
  'horizon_hours',
  'stale',
]);

const MODELS_ALLOWED_KEYS = new Set<string>(MODEL_IDS);

function parseModelCycleInfo(raw: unknown, path: string): ModelCycleInfo {
  const obj = assertPlainObject(raw, path);
  assertAllowedKeys(obj, MODEL_CYCLE_ALLOWED_KEYS, path);

  const init_time = assertNonEmptyString(obj.init_time, `${path}.init_time`);
  const resolution_km = assertPositiveNumber(
    obj.resolution_km,
    `${path}.resolution_km`,
  );
  const members = assertPositiveNumber(obj.members, `${path}.members`);
  if (!Number.isInteger(members)) {
    throw new ContractValidationError(`${path}.members must be an integer`);
  }
  const horizon_hours = assertPositiveNumber(
    obj.horizon_hours,
    `${path}.horizon_hours`,
  );
  if (!Number.isInteger(horizon_hours)) {
    throw new ContractValidationError(`${path}.horizon_hours must be an integer`);
  }
  const stale = assertBoolean(obj.stale, `${path}.stale`);

  return {
    init_time,
    resolution_km,
    members,
    horizon_hours,
    stale,
  };
}

/**
 * Strictly decodes and validates a wire `CycleManifest` payload. Rejects
 * unknown keys, mismatched key casing, and null/missing required fields.
 */
export function parseCycleManifest(raw: unknown): CycleManifest {
  const obj = assertPlainObject(raw, 'CycleManifest');
  assertAllowedKeys(obj, MANIFEST_ALLOWED_KEYS, 'CycleManifest');

  if (obj.schema_version !== 1) {
    throw new ContractValidationError(
      `CycleManifest.schema_version must be 1 (got ${String(obj.schema_version)})`,
    );
  }
  if (!isDataProviderMode(obj.data_mode)) {
    throw new ContractValidationError(
      `CycleManifest.data_mode must be "sample" or "http" (got ${String(obj.data_mode)})`,
    );
  }
  const updated_utc = assertNonEmptyString(
    obj.updated_utc,
    'CycleManifest.updated_utc',
  );

  let attribution: string | undefined;
  if (obj.attribution !== undefined) {
    attribution = assertNonEmptyString(
      obj.attribution,
      'CycleManifest.attribution',
    );
  }

  let disclaimer: string | undefined;
  if (obj.disclaimer !== undefined) {
    disclaimer = assertNonEmptyString(
      obj.disclaimer,
      'CycleManifest.disclaimer',
    );
  }

  const modelsRaw = assertPlainObject(obj.models, 'CycleManifest.models');
  assertAllowedKeys(modelsRaw, MODELS_ALLOWED_KEYS, 'CycleManifest.models');

  const ch1 = parseModelCycleInfo(
    modelsRaw['icon-ch1'],
    'CycleManifest.models["icon-ch1"]',
  );
  const ch2 = parseModelCycleInfo(
    modelsRaw['icon-ch2'],
    'CycleManifest.models["icon-ch2"]',
  );

  const result: CycleManifest = {
    schema_version: 1,
    data_mode: obj.data_mode,
    updated_utc,
    ...(attribution !== undefined ? { attribution } : {}),
    ...(disclaimer !== undefined ? { disclaimer } : {}),
    models: {
      'icon-ch1': ch1,
      'icon-ch2': ch2,
    },
  };
  return result;
}
