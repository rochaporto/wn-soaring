import type { DataMode } from './forecast';

export interface Wf2Env {
  readonly dataProvider: DataMode;
  readonly enableLiveTiles: boolean;
  readonly enableGmapsBasemap: boolean;
}

function parseBool(name: string, raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'true' || v === '1') return true;
    if (v === 'false' || v === '0' || v === '') return false;
  }
  throw new Error(`Invalid boolean env flag ${name}: got ${String(raw)}`);
}

export function readWf2Env(env: Readonly<Record<string, unknown>> = {}): Wf2Env {
  const rawProvider = env.VITE_DATA_PROVIDER;
  let dataProvider: DataMode = 'sample';
  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
    if (rawProvider !== 'sample' && rawProvider !== 'http') {
      throw new Error(`Invalid VITE_DATA_PROVIDER: expected "sample" or "http", got ${String(rawProvider)}`);
    }
    dataProvider = rawProvider;
  }
  return {
    dataProvider,
    enableLiveTiles: parseBool('ENABLE_LIVE_TILES', env.ENABLE_LIVE_TILES),
    enableGmapsBasemap: parseBool('ENABLE_GMAPS_BASEMAP', env.ENABLE_GMAPS_BASEMAP),
  };
}
