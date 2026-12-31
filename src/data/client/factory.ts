import type { Wf2Env } from '../../contracts/env';
import type { ForecastDataClient } from '../../contracts/forecast';
import { HttpForecastDataClient, type HttpForecastDataClientOptions } from './httpClient';
import { SampleForecastDataClient, type SampleForecastDataClientOptions } from './sampleClient';

export interface CreateForecastDataClientOptions {
  readonly sample?: SampleForecastDataClientOptions;
  readonly http?: HttpForecastDataClientOptions;
}

/**
 * Factory switching cleanly on `env.dataProvider` (`VITE_DATA_PROVIDER=sample|http`),
 * providing a zero-UI-diff rollback kill-switch between offline sample fixtures and
 * Iteration 1b live HTTP delivery.
 */
export function createForecastDataClient(
  env: Wf2Env,
  options?: CreateForecastDataClientOptions,
): ForecastDataClient {
  if (typeof env !== 'object' || env === null) {
    throw new RangeError('Invalid Wf2Env: expected non-null object');
  }

  switch (env.dataProvider) {
    case 'sample':
      return new SampleForecastDataClient(options?.sample);
    case 'http':
      return new HttpForecastDataClient(options?.http);
    default: {
      const unexpected: never = env.dataProvider;
      throw new RangeError(
        `Unsupported dataProvider: expected "sample" or "http", got "${String(unexpected)}"`,
      );
    }
  }
}
