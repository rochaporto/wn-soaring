import type { Airfield, CycleManifest, DataMode, ModelCycleInfo, ModelId } from './forecast';

export class ManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestValidationError';
  }
}

const TOP_KEYS = new Set(['schema_version', 'data_mode', 'updated_utc', 'models', 'airfields', 'title', 'source', 'disclaimer']);
const MODEL_IDS = new Set<string>(['icon-ch1', 'icon-ch2']);
const MODEL_KEYS = new Set(['init_time', 'resolution_km', 'members', 'horizon_hours', 'stale']);
const AIRFIELD_KEYS = new Set(['id', 'name', 'region', 'lat', 'lng', 'elev_m']);

function asObj(raw: unknown, allowed: ReadonlySet<string>, path: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ManifestValidationError(`${path}: expected non-null object`);
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new ManifestValidationError(`${path}: unknown key "${key}"`);
  }
  return obj;
}

function asStr(raw: unknown, path: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ManifestValidationError(`${path}: expected non-empty string`);
  }
  return raw;
}

function asIso(raw: unknown, path: string): string {
  const s = asStr(raw, path);
  if (Number.isNaN(Date.parse(s))) throw new ManifestValidationError(`${path}: invalid ISO-8601 timestamp "${s}"`);
  return s;
}

function asNum(raw: unknown, path: string, min: number, max: number, integer = false): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new ManifestValidationError(`${path}: expected finite number`);
  }
  if (integer && !Number.isInteger(raw)) throw new ManifestValidationError(`${path}: expected integer`);
  if (raw < min || raw > max) throw new ManifestValidationError(`${path}: out of range [${min}, ${max}]`);
  return raw;
}

function validateModel(raw: unknown, id: ModelId): ModelCycleInfo {
  const p = `models.${id}`;
  const o = asObj(raw, MODEL_KEYS, p);
  const init_time = asIso(o.init_time, `${p}.init_time`);
  const resolution_km = asNum(o.resolution_km, `${p}.resolution_km`, Number.MIN_VALUE, 1000);
  const members = asNum(o.members, `${p}.members`, 1, 1000, true);
  const horizon_hours = asNum(o.horizon_hours, `${p}.horizon_hours`, 1, 720, true);
  if (typeof o.stale !== 'boolean') throw new ManifestValidationError(`${p}.stale: expected boolean`);
  return { init_time, resolution_km, members, horizon_hours, stale: o.stale };
}

function validateAirfield(raw: unknown, idx: number): Airfield {
  const p = `airfields[${idx}]`;
  const o = asObj(raw, AIRFIELD_KEYS, p);
  return {
    id: asStr(o.id, `${p}.id`),
    name: asStr(o.name, `${p}.name`),
    region: asStr(o.region, `${p}.region`),
    lat: asNum(o.lat, `${p}.lat`, -90, 90),
    lng: asNum(o.lng, `${p}.lng`, -180, 180),
    elev_m: asNum(o.elev_m, `${p}.elev_m`, -500, 9000),
  };
}

export function validateCycleManifest(raw: unknown): CycleManifest {
  const o = asObj(raw, TOP_KEYS, 'manifest');
  if (typeof o.schema_version !== 'number' || !Number.isInteger(o.schema_version) || o.schema_version !== 1) {
    throw new ManifestValidationError(
      `manifest.schema_version: expected numeric 1, got ${typeof o.schema_version} (${String(o.schema_version)})`,
    );
  }
  if (o.data_mode !== 'sample' && o.data_mode !== 'http') {
    throw new ManifestValidationError(`manifest.data_mode: expected "sample" or "http", got ${String(o.data_mode)}`);
  }
  const data_mode: DataMode = o.data_mode;
  const rawModels = asObj(o.models, MODEL_IDS, 'manifest.models');
  const models: Record<ModelId, ModelCycleInfo> = {
    'icon-ch1': validateModel(rawModels['icon-ch1'], 'icon-ch1'),
    'icon-ch2': validateModel(rawModels['icon-ch2'], 'icon-ch2'),
  };
  if (!Array.isArray(o.airfields) || o.airfields.length === 0) {
    throw new ManifestValidationError('manifest.airfields: expected non-empty array');
  }
  const seen = new Set<string>();
  const airfields = o.airfields.map((item, idx) => {
    const af = validateAirfield(item, idx);
    if (seen.has(af.id)) throw new ManifestValidationError(`manifest.airfields[${idx}].id: duplicate "${af.id}"`);
    seen.add(af.id);
    return af;
  });
  return {
    schema_version: 1,
    data_mode,
    updated_utc: asIso(o.updated_utc, 'manifest.updated_utc'),
    models,
    airfields,
    title: asStr(o.title, 'manifest.title'),
    source: asStr(o.source, 'manifest.source'),
    disclaimer: asStr(o.disclaimer, 'manifest.disclaimer'),
  };
}
