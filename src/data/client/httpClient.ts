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
} from '../../contracts/forecast';
import { UnsupportedProviderError } from './errors';

export interface HttpForecastDataClientOptions {
  readonly baseUrl?: string;
}

const ITERATION_1B_MESSAGE = 'HttpForecastDataClient is scheduled for Iteration 1b';
const VALID_HTTP_OPTION_KEYS = new Set<string>(['baseUrl']);

/**
 * Type-checked contract-parity stub for Iteration 1b live HTTP forecast delivery.
 * Performs strictly zero network calls in WF-2; every method rejects with
 * `UnsupportedProviderError`.
 */
export class HttpForecastDataClient implements ForecastDataClient {
  readonly mode = 'http' as const;
  readonly baseUrl: string | undefined;

  constructor(options?: HttpForecastDataClientOptions) {
    if (options !== undefined) {
      if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        throw new RangeError('Invalid HttpForecastDataClientOptions: expected non-null object');
      }
      for (const key of Object.keys(options)) {
        if (!VALID_HTTP_OPTION_KEYS.has(key)) {
          throw new RangeError(`Unknown HttpForecastDataClientOptions key: "${key}"`);
        }
      }
      if (options.baseUrl !== undefined && typeof options.baseUrl !== 'string') {
        throw new RangeError(
          `Invalid HttpForecastDataClientOptions.baseUrl: expected string, got ${typeof options.baseUrl}`,
        );
      }
    }
    this.baseUrl = options?.baseUrl;
  }

  async getLatestManifest(_scenario?: DemoScenario): Promise<CycleManifest> {
    throw new UnsupportedProviderError(ITERATION_1B_MESSAGE, 'http');
  }

  async getTerrainGrid(): Promise<TerrainElevationGrid> {
    throw new UnsupportedProviderError(ITERATION_1B_MESSAGE, 'http');
  }

  async getLayerGrid(_req: LayerGridRequest): Promise<QuantizedLayerGrid> {
    throw new UnsupportedProviderError(ITERATION_1B_MESSAGE, 'http');
  }

  async getPointAnalysis(_req: PointAnalysisRequest): Promise<PointAnalysisResponse> {
    throw new UnsupportedProviderError(ITERATION_1B_MESSAGE, 'http');
  }

  async getDomainPeaks(_req: DomainPeaksRequest): Promise<DomainPeaksSummary> {
    throw new UnsupportedProviderError(ITERATION_1B_MESSAGE, 'http');
  }
}
