import type { CycleManifest } from '../../contracts/forecast';
import { validateCycleManifest } from '../../contracts/validation';
import { CANONICAL_AIRFIELDS } from '../../domain/geo';
import { SAMPLE_ATTRIBUTION, SAMPLE_DISCLAIMER } from '../../domain/units';

export const SAMPLE_UPDATED_UTC = '2026-12-30T05:18:00Z';
export const SAMPLE_CYCLE_TITLE = 'Alpine Soaring Forecast';

const ICON_CH1_FRESH_INIT_UTC = '2026-12-30T03:00:00Z';
const ICON_CH1_STALE_INIT_UTC = '2026-12-30T00:00:00Z';
const ICON_CH2_INIT_UTC = '2026-12-30T00:00:00Z';

export interface BuildSampleManifestOptions {
  readonly stale?: boolean;
}

/**
 * Constructs and schema-validates the offline WF-2 sample `CycleManifest`
 * honoring WEATHER_ZARR_CONTRACT attribution/disclaimer invariants and OD-1
 * dual ICON-CH1 (1.0 km, 11m, 33h) / ICON-CH2 (2.1 km, 21m, 120h) metadata.
 */
export function buildSampleCycleManifest(options?: BuildSampleManifestOptions): CycleManifest {
  const stale = Boolean(options?.stale);

  return validateCycleManifest({
    schema_version: 1,
    data_mode: 'sample',
    updated_utc: SAMPLE_UPDATED_UTC,
    models: {
      'icon-ch1': {
        init_time: stale ? ICON_CH1_STALE_INIT_UTC : ICON_CH1_FRESH_INIT_UTC,
        resolution_km: 1.0,
        members: 11,
        horizon_hours: 33,
        stale,
      },
      'icon-ch2': {
        init_time: ICON_CH2_INIT_UTC,
        resolution_km: 2.1,
        members: 21,
        horizon_hours: 120,
        stale,
      },
    },
    airfields: CANONICAL_AIRFIELDS.map((af) => ({ ...af })),
    title: SAMPLE_CYCLE_TITLE,
    source: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
  });
}
