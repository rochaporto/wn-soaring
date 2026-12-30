import {
  ContractValidationError,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
  isDataProviderMode,
  type CycleManifest,
  type DataProviderMode,
  type DemoScenario,
  type ForecastDataClient,
  type LayerGridRequest,
  type PointAnalysisRequest,
  type PointAnalysisResponse,
  type QuantizedLayerGrid,
} from './types';

export class NotImplementedClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotImplementedClientError';
  }
}

export interface HttpForecastDataClientOptions {
  readonly baseUrl?: string;
}

/**
 * Typed HTTP client boundary stub for Iteration 1b backend drop-in.
 * Instantiating or importing this class performs zero network I/O and never
 * throws at import time.
 */
export class HttpForecastDataClient implements ForecastDataClient {
  public readonly mode = 'http' as const;
  public readonly baseUrl: string;

  constructor(options: HttpForecastDataClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
  }

  async getLatestManifest(_scenario?: DemoScenario): Promise<CycleManifest> {
    throw new NotImplementedClientError(
      'HttpForecastDataClient.getLatestManifest is deferred to Iteration 1b (set VITE_DATA_PROVIDER=sample for offline mode).',
    );
  }

  async getLayerGrid(_req: LayerGridRequest): Promise<QuantizedLayerGrid> {
    throw new NotImplementedClientError(
      'HttpForecastDataClient.getLayerGrid is deferred to Iteration 1b (set VITE_DATA_PROVIDER=sample for offline mode).',
    );
  }

  async getPointAnalysis(
    _req: PointAnalysisRequest,
  ): Promise<PointAnalysisResponse> {
    throw new NotImplementedClientError(
      'HttpForecastDataClient.getPointAnalysis is deferred to Iteration 1b (set VITE_DATA_PROVIDER=sample for offline mode).',
    );
  }
}

/**
 * Minimal bootstrap sample-mode client used until Slice L2 registers the full
 * deterministic `SampleForecastDataClient`.
 */
export class BootstrapSampleForecastDataClient implements ForecastDataClient {
  public readonly mode = 'sample' as const;

  async getLatestManifest(_scenario?: DemoScenario): Promise<CycleManifest> {
    return {
      schema_version: 1,
      data_mode: 'sample',
      updated_utc: '2026-12-30T05:18:00Z',
      attribution: SAMPLE_ATTRIBUTION,
      disclaimer: SAMPLE_DISCLAIMER,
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
    };
  }

  async getLayerGrid(_req: LayerGridRequest): Promise<QuantizedLayerGrid> {
    throw new NotImplementedClientError(
      'SampleForecastDataClient.getLayerGrid is wired in Slice L2; supply sampleClientFactory to createForecastDataClient.',
    );
  }

  async getPointAnalysis(
    _req: PointAnalysisRequest,
  ): Promise<PointAnalysisResponse> {
    throw new NotImplementedClientError(
      'SampleForecastDataClient.getPointAnalysis is wired in Slice L2; supply sampleClientFactory to createForecastDataClient.',
    );
  }
}

export type EnvLike = Readonly<Record<string, string | boolean | undefined>>;

export interface CreateForecastDataClientOptions {
  /** Explicit provider override; takes precedence over `VITE_DATA_PROVIDER`. */
  readonly provider?: DataProviderMode;
  /** Optional environment map override (defaults to `import.meta.env`). */
  readonly env?: EnvLike;
  /** Optional base URL passed to `HttpForecastDataClient` in `http` mode. */
  readonly httpBaseUrl?: string;
  /** Optional factory for the sample client implementation (wired by L2). */
  readonly sampleClientFactory?: () => ForecastDataClient;
}

function readRuntimeEnv(): EnvLike {
  const metaEnv = (import.meta as { env?: EnvLike }).env;
  return metaEnv ?? {};
}

/**
 * Resolves `VITE_DATA_PROVIDER` (`'sample' | 'http'`, default `'sample'`).
 * Rejects unrecognized non-empty values rather than silently falling back.
 */
export function resolveDataProviderMode(env: EnvLike = readRuntimeEnv()): DataProviderMode {
  const raw = env.VITE_DATA_PROVIDER;
  if (raw === undefined || raw === '') {
    return 'sample';
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim();
    if (normalized === '') {
      return 'sample';
    }
    if (isDataProviderMode(normalized)) {
      return normalized;
    }
  }
  throw new ContractValidationError(
    `Invalid VITE_DATA_PROVIDER value "${String(raw)}": expected "sample" or "http".`,
  );
}

/**
 * Creates the configured `ForecastDataClient` honoring `VITE_DATA_PROVIDER`.
 */
export function createForecastDataClient(
  options: CreateForecastDataClientOptions = {},
): ForecastDataClient {
  const mode = options.provider ?? resolveDataProviderMode(options.env);
  if (mode === 'http') {
    return new HttpForecastDataClient({
      ...(options.httpBaseUrl !== undefined
        ? { baseUrl: options.httpBaseUrl }
        : {}),
    });
  }
  if (options.sampleClientFactory) {
    return options.sampleClientFactory();
  }
  return new BootstrapSampleForecastDataClient();
}
