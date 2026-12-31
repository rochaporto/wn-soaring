import type {
  Airfield,
  CycleManifest,
  DemoScenario,
  DomainPeaksRequest,
  DomainPeaksSummary,
  EnsembleStat,
  ForecastDataClient,
  GliderPolar,
  LayerGridRequest,
  PointAnalysisRequest,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  SkewTProfile,
  SoaringLayer,
  TerrainElevationGrid,
} from '../../contracts/forecast';
import {
  CANONICAL_AIRFIELDS,
  DOMAIN_BOUNDS,
  latLngToGridCell,
  modelForDay,
} from '../../domain/geo';
import { computeAglM, isHighSpread, SOARING_LAYERS } from '../../domain/layers';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../../domain/units';
import {
  generateLayerGrid,
  getStaticTerrainGrid,
  GRID_HEIGHT,
  GRID_WIDTH,
  samplePointMetrics,
  type PointMetricsSample,
} from '../grids';
import { generateDiurnalSounding } from '../sounding';
import { ForecastUnavailableError, RbacAccessError } from './errors';
import { buildSampleCycleManifest } from './manifest';

export type SampleErrorMode = 'stale-fallback' | 'throw';

export interface SampleForecastDataClientOptions {
  /** Simulated async latency in ms when `scenario === 'loading'` (0..30000). */
  readonly loadingDelayMs?: number;
  /** Controls `scenario === 'error'`: serve stale 00Z fallback (default) or reject. */
  readonly errorMode?: SampleErrorMode;
}

const DEFAULT_LOADING_DELAY_MS = 150;
const MAX_LOADING_DELAY_MS = 30_000;

const VALID_SCENARIOS = new Set<string>(['populated', 'empty', 'loading', 'error', 'rbac']);
const VALID_STATS = new Set<string>(['p10', 'p50', 'p90', 'spread']);
const VALID_POLARS = new Set<string>(['club', '15m', '18m', 'open']);
const VALID_ERROR_MODES = new Set<string>(['stale-fallback', 'throw']);
const VALID_OPTION_KEYS = new Set<string>(['loadingDelayMs', 'errorMode']);

interface ResolvedScenarioFlags {
  readonly empty: boolean;
  readonly stale: boolean;
}

let cachedAirfieldByCellIndex: ReadonlyMap<number, Airfield> | null = null;

function getAirfieldByCellIndex(): ReadonlyMap<number, Airfield> {
  if (cachedAirfieldByCellIndex === null) {
    const map = new Map<number, Airfield>();
    for (const af of CANONICAL_AIRFIELDS) {
      const cell = latLngToGridCell(af.lat, af.lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS);
      if (cell !== null) {
        map.set(cell.index, af);
      }
    }
    cachedAirfieldByCellIndex = map;
  }
  return cachedAirfieldByCellIndex;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function assertObject(raw: unknown, label: string): void {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RangeError(`Invalid ${label}: expected non-null object`);
  }
}

function validateScenario(scenario: DemoScenario | undefined): void {
  if (scenario !== undefined && !VALID_SCENARIOS.has(scenario)) {
    throw new RangeError(`Invalid demo scenario: "${String(scenario)}"`);
  }
}

function validatePointRequest(req: PointAnalysisRequest): void {
  assertObject(req, 'PointAnalysisRequest');
  if (!Number.isFinite(req.lat) || req.lat < -90 || req.lat > 90) {
    throw new RangeError(`Invalid lat: expected finite number in [-90, 90], got ${String(req.lat)}`);
  }
  if (!Number.isFinite(req.lng) || req.lng < -180 || req.lng > 180) {
    throw new RangeError(
      `Invalid lng: expected finite number in [-180, 180], got ${String(req.lng)}`,
    );
  }
  modelForDay(req.day);
  if (req.stat !== undefined && !VALID_STATS.has(req.stat)) {
    throw new RangeError(`Invalid ensemble stat: "${String(req.stat)}"`);
  }
  if (req.polar !== undefined && !VALID_POLARS.has(req.polar)) {
    throw new RangeError(`Invalid glider polar: "${String(req.polar)}"`);
  }
  validateScenario(req.scenario);
}

function selectActivePointSeries(
  sample: PointMetricsSample,
  stat: EnsembleStat | undefined,
): {
  readonly wstar: readonly number[];
  readonly hcritMsl: readonly number[];
  readonly hcritAgl: readonly number[];
  readonly xcByPolar: Readonly<Record<GliderPolar, readonly number[]>>;
} {
  if (stat === 'p10') {
    return {
      wstar: sample.wstar_p10,
      hcritMsl: sample.hcrit_p10_msl,
      hcritAgl: sample.hcrit_p10_msl.map((msl) => computeAglM(msl, sample.hsurf_m)),
      xcByPolar: sample.xc_p10_by_polar,
    };
  }
  if (stat === 'p90') {
    return {
      wstar: sample.wstar_p90,
      hcritMsl: sample.hcrit_p90_msl,
      hcritAgl: sample.hcrit_p90_msl.map((msl) => computeAglM(msl, sample.hsurf_m)),
      xcByPolar: sample.xc_p90_by_polar,
    };
  }
  return {
    wstar: sample.wstar,
    hcritMsl: sample.hcrit_msl,
    hcritAgl: sample.hcrit_agl,
    xcByPolar: sample.xc_by_polar,
  };
}

/**
 * Offline deterministic `ForecastDataClient` composing the Alpine mesoscale grid
 * engine (`src/data/grids/`) and 25-level Skew-T sounding generator (`src/data/sounding/`),
 * with full `DemoScenario` simulation and zero network I/O.
 */
export class SampleForecastDataClient implements ForecastDataClient {
  readonly mode = 'sample' as const;
  private readonly loadingDelayMs: number;
  private readonly errorMode: SampleErrorMode;

  constructor(options?: SampleForecastDataClientOptions) {
    if (options !== undefined) {
      assertObject(options, 'SampleForecastDataClientOptions');
      for (const key of Object.keys(options)) {
        if (!VALID_OPTION_KEYS.has(key)) {
          throw new RangeError(`Unknown SampleForecastDataClientOptions key: "${key}"`);
        }
      }
    }
    const rawDelay = options?.loadingDelayMs ?? DEFAULT_LOADING_DELAY_MS;
    if (!Number.isFinite(rawDelay) || rawDelay < 0 || rawDelay > MAX_LOADING_DELAY_MS) {
      throw new RangeError(
        `Invalid loadingDelayMs: expected finite number in [0, ${MAX_LOADING_DELAY_MS}], got ${String(rawDelay)}`,
      );
    }
    const rawErrorMode = options?.errorMode ?? 'stale-fallback';
    if (!VALID_ERROR_MODES.has(rawErrorMode)) {
      throw new RangeError(
        `Invalid errorMode: expected "stale-fallback" or "throw", got ${String(rawErrorMode)}`,
      );
    }
    this.loadingDelayMs = rawDelay;
    this.errorMode = rawErrorMode;
  }

  private async resolveScenario(scenario: DemoScenario | undefined): Promise<ResolvedScenarioFlags> {
    validateScenario(scenario);
    if (scenario === 'rbac') {
      throw new RbacAccessError();
    }
    if (scenario === 'loading' && this.loadingDelayMs > 0) {
      await delay(this.loadingDelayMs);
    }
    if (scenario === 'error' && this.errorMode === 'throw') {
      throw new ForecastUnavailableError();
    }
    return {
      empty: scenario === 'empty',
      stale: scenario === 'error',
    };
  }

  async getLatestManifest(scenario?: DemoScenario): Promise<CycleManifest> {
    const { stale } = await this.resolveScenario(scenario);
    return buildSampleCycleManifest({ stale });
  }

  async getTerrainGrid(): Promise<TerrainElevationGrid> {
    return getStaticTerrainGrid();
  }

  async getLayerGrid(req: LayerGridRequest): Promise<QuantizedLayerGrid> {
    assertObject(req, 'LayerGridRequest');
    const { empty, stale } = await this.resolveScenario(req.scenario);
    return generateLayerGrid(req, { empty, stale });
  }

  async getPointAnalysis(req: PointAnalysisRequest): Promise<PointAnalysisResponse> {
    validatePointRequest(req);
    const { empty, stale } = await this.resolveScenario(req.scenario);

    const sample = samplePointMetrics(req.lat, req.lng, req.day, { empty, stale });
    const active = selectActivePointSeries(sample, req.stat);

    const skewtByHour: Record<number, SkewTProfile> = {};
    if (sample.inside_domain) {
      for (let i = 0; i < sample.hours.length; i++) {
        const hour = sample.hours[i];
        skewtByHour[hour] = generateDiurnalSounding({
          lat: sample.lat,
          lng: sample.lng,
          hsurf_m: sample.hsurf_m,
          day: sample.day,
          hour,
          wstar_ms: active.wstar[i],
          hcrit_msl_m: active.hcritMsl[i],
          stale,
        });
      }
    }

    const airfield =
      sample.cell !== null ? getAirfieldByCellIndex().get(sample.cell.index) : undefined;

    return {
      lat: sample.lat,
      lng: sample.lng,
      hsurf_m: sample.hsurf_m,
      inside_domain: sample.inside_domain,
      model: sample.model,
      day: sample.day,
      ...(airfield !== undefined ? { airfield } : {}),
      attribution: SAMPLE_ATTRIBUTION,
      disclaimer: SAMPLE_DISCLAIMER,
      hours: sample.hours,
      pfd_by_polar: sample.pfd_by_polar,
      wstar: active.wstar,
      wstar_p10: sample.wstar_p10,
      wstar_p90: sample.wstar_p90,
      hcrit_msl: active.hcritMsl,
      hcrit_agl: active.hcritAgl,
      hcrit_p10_msl: sample.hcrit_p10_msl,
      hcrit_p90_msl: sample.hcrit_p90_msl,
      xc_by_polar: active.xcByPolar,
      skewt_by_hour: skewtByHour,
    };
  }

  async getDomainPeaks(req: DomainPeaksRequest): Promise<DomainPeaksSummary> {
    assertObject(req, 'DomainPeaksRequest');
    const { empty, stale } = await this.resolveScenario(req.scenario);

    const peaks = {} as Record<SoaringLayer, number>;
    for (const layer of SOARING_LAYERS) {
      const grid = generateLayerGrid(
        {
          layer,
          day: req.day,
          hour: req.hour,
          stat: req.stat,
          polar: req.polar,
          scenario: req.scenario,
        },
        { empty, stale },
      );
      peaks[layer] = grid.maxValue;
    }

    const pfdSpreadGrid = generateLayerGrid(
      {
        layer: 'pfd',
        day: req.day,
        hour: req.hour,
        stat: 'spread',
        polar: req.polar,
        scenario: req.scenario,
      },
      { empty, stale },
    );
    const hcritSpreadGrid = generateLayerGrid(
      {
        layer: 'hcrit',
        day: req.day,
        hour: req.hour,
        stat: 'spread',
        polar: req.polar,
        scenario: req.scenario,
      },
      { empty, stale },
    );

    const pfdSpreadMaxKm = pfdSpreadGrid.maxValue;
    const hcritSpreadMaxM = hcritSpreadGrid.maxValue;

    return {
      day: req.day,
      hour: req.hour,
      stat: req.stat,
      polar: req.polar,
      peaks,
      pfdSpreadMaxKm,
      hcritSpreadMaxM,
      highSpread: !empty && isHighSpread(pfdSpreadMaxKm, hcritSpreadMaxM),
    };
  }
}
