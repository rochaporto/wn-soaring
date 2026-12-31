import type { DataMode } from '../../contracts/forecast';

export class RbacAccessError extends Error {
  readonly code = 'RBAC_ACCESS_DENIED' as const;
  readonly status = 403 as const;

  constructor(message = 'Trusted Tester access required to load forecast data') {
    super(message);
    this.name = 'RbacAccessError';
  }
}

export class UnsupportedProviderError extends Error {
  readonly code = 'UNSUPPORTED_PROVIDER' as const;
  readonly provider: DataMode;

  constructor(
    message = 'HttpForecastDataClient is scheduled for Iteration 1b',
    provider: DataMode = 'http',
  ) {
    super(message);
    this.name = 'UnsupportedProviderError';
    this.provider = provider;
  }
}

export class ForecastUnavailableError extends Error {
  readonly code = 'FORECAST_UNAVAILABLE' as const;
  readonly retryable = true as const;

  constructor(message = 'Latest 03Z ICON-CH1 forecast cycle unavailable') {
    super(message);
    this.name = 'ForecastUnavailableError';
  }
}
