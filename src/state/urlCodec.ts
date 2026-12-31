import type { BasemapBackend } from '../contracts/basemap';
import type {
  DemoScenario,
  EnsembleStat,
  GliderPolar,
  SoaringLayer,
} from '../contracts/forecast';
import type { InspectorDockMode, InspectorViewId } from '../contracts/inspector';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS, DOMAIN_TILE_Z, getAirfieldById } from '../domain/geo';

export type UrlParamKey =
  | 'layer'
  | 'day'
  | 'hour'
  | 'stat'
  | 'polar'
  | 'basemap'
  | 'view'
  | 'dock'
  | 'z'
  | 'pt'
  | 'scenario';

export type UrlPointTarget =
  | {
      readonly kind: 'airfield';
      readonly id: string;
      readonly lat: number;
      readonly lng: number;
    }
  | {
      readonly kind: 'coords';
      readonly lat: number;
      readonly lng: number;
    };

export interface UrlState {
  readonly layer: SoaringLayer;
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly basemap: BasemapBackend;
  readonly view: InspectorViewId;
  readonly dock: InspectorDockMode;
  readonly z: number;
  readonly pt: UrlPointTarget;
  readonly scenario: DemoScenario;
}

export interface UrlParseResult {
  readonly state: UrlState;
  readonly presentKeys: ReadonlySet<UrlParamKey>;
  readonly rejectedKeys: readonly string[];
}

export const URL_ZOOM_MIN = 5;
export const URL_ZOOM_MAX = 12;
export const URL_DAY_MIN = 0;
export const URL_DAY_MAX = 4;

const DEFAULT_AIRFIELD = CANONICAL_AIRFIELDS[0]!;

export const DEFAULT_URL_POINT: UrlPointTarget = {
  kind: 'airfield',
  id: DEFAULT_AIRFIELD.id,
  lat: DEFAULT_AIRFIELD.lat,
  lng: DEFAULT_AIRFIELD.lng,
};

export const DEFAULT_URL_STATE: UrlState = {
  layer: 'pfd',
  day: 0,
  hour: 14,
  stat: 'p50',
  polar: '18m',
  basemap: 'offline-relief',
  view: 'meteogram',
  dock: 'side',
  z: DOMAIN_TILE_Z,
  pt: DEFAULT_URL_POINT,
  scenario: 'populated',
};

const ALLOWED_KEYS = new Set<string>([
  'layer',
  'day',
  'hour',
  'stat',
  'polar',
  'basemap',
  'view',
  'dock',
  'z',
  'pt',
  'scenario',
]);

const VALID_LAYERS = new Set<string>(['pfd', 'wstar', 'hcrit', 'xc']);
const VALID_STATS = new Set<string>(['p10', 'p50', 'p90', 'spread']);
const VALID_POLARS = new Set<string>(['club', '15m', '18m', 'open']);
const VALID_BASEMAPS = new Set<string>(['offline-relief', 'osm', 'gmaps']);
const VALID_VIEWS = new Set<string>(['meteogram', 'skewt', 'split']);
const VALID_DOCKS = new Set<string>(['side', 'bottom']);
const VALID_SCENARIOS = new Set<string>(['populated', 'empty', 'loading', 'error', 'rbac']);
const VALID_HOURS = new Set<number>(DAYLIGHT_HOURS);

const STRICT_INT_RE = /^\d+$/;
const STRICT_DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function roundZoom(z: number): number {
  return normalizeZero(Math.round(z * 100) / 100);
}

function roundCoord(v: number): number {
  return normalizeZero(Math.round(v * 10000) / 10000);
}

function parseStrictInt(raw: string): number | null {
  if (!STRICT_INT_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parseStrictFinite(raw: string): number | null {
  if (!STRICT_DECIMAL_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? normalizeZero(n) : null;
}

export function isValidUrlZoom(z: number): boolean {
  return typeof z === 'number' && Number.isFinite(z) && z >= URL_ZOOM_MIN && z <= URL_ZOOM_MAX;
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function parsePointParam(raw: string): UrlPointTarget | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const airfield = getAirfieldById(raw);
  if (airfield) {
    return {
      kind: 'airfield',
      id: airfield.id,
      lat: airfield.lat,
      lng: airfield.lng,
    };
  }
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  const lat = parseStrictFinite(parts[0]!);
  const lng = parseStrictFinite(parts[1]!);
  if (lat === null || lng === null || !isValidLatLng(lat, lng)) return null;
  return { kind: 'coords', lat, lng };
}

export function serializePointParam(pt: UrlPointTarget): string {
  if (pt.kind === 'airfield') {
    const airfield = getAirfieldById(pt.id);
    return airfield ? airfield.id : DEFAULT_URL_POINT.kind === 'airfield' ? DEFAULT_URL_POINT.id : '';
  }
  if (!isValidLatLng(pt.lat, pt.lng)) {
    return DEFAULT_URL_POINT.kind === 'airfield' ? DEFAULT_URL_POINT.id : '';
  }
  return `${String(roundCoord(pt.lat))},${String(roundCoord(pt.lng))}`;
}

export function parseUrlStateDetailed(search: string): UrlParseResult {
  const presentKeys = new Set<UrlParamKey>();
  const rejectedKeys: string[] = [];

  if (typeof search !== 'string' || search.length === 0) {
    return { state: DEFAULT_URL_STATE, presentKeys, rejectedKeys };
  }

  let params: URLSearchParams;
  try {
    const trimmed = search.startsWith('?') ? search.slice(1) : search;
    params = new URLSearchParams(trimmed);
  } catch {
    return { state: DEFAULT_URL_STATE, presentKeys, rejectedKeys };
  }

  let layer: SoaringLayer = DEFAULT_URL_STATE.layer;
  let day: number = DEFAULT_URL_STATE.day;
  let hour: number = DEFAULT_URL_STATE.hour;
  let stat: EnsembleStat = DEFAULT_URL_STATE.stat;
  let polar: GliderPolar = DEFAULT_URL_STATE.polar;
  let basemap: BasemapBackend = DEFAULT_URL_STATE.basemap;
  let view: InspectorViewId = DEFAULT_URL_STATE.view;
  let dock: InspectorDockMode = DEFAULT_URL_STATE.dock;
  let z: number = DEFAULT_URL_STATE.z;
  let pt: UrlPointTarget = DEFAULT_URL_STATE.pt;
  let scenario: DemoScenario = DEFAULT_URL_STATE.scenario;

  const seenKnown = new Set<string>();

  for (const [key, rawValue] of params.entries()) {
    if (!ALLOWED_KEYS.has(key)) {
      rejectedKeys.push(key);
      continue;
    }
    if (seenKnown.has(key)) {
      continue;
    }
    seenKnown.add(key);

    switch (key as UrlParamKey) {
      case 'layer':
        if (VALID_LAYERS.has(rawValue)) {
          layer = rawValue as SoaringLayer;
          presentKeys.add('layer');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'day': {
        const parsed = parseStrictInt(rawValue);
        if (parsed !== null && parsed >= URL_DAY_MIN && parsed <= URL_DAY_MAX) {
          day = parsed;
          presentKeys.add('day');
        } else {
          rejectedKeys.push(key);
        }
        break;
      }
      case 'hour': {
        const parsed = parseStrictInt(rawValue);
        if (parsed !== null && VALID_HOURS.has(parsed)) {
          hour = parsed;
          presentKeys.add('hour');
        } else {
          rejectedKeys.push(key);
        }
        break;
      }
      case 'stat':
        if (VALID_STATS.has(rawValue)) {
          stat = rawValue as EnsembleStat;
          presentKeys.add('stat');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'polar':
        if (VALID_POLARS.has(rawValue)) {
          polar = rawValue as GliderPolar;
          presentKeys.add('polar');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'basemap':
        if (VALID_BASEMAPS.has(rawValue)) {
          basemap = rawValue as BasemapBackend;
          presentKeys.add('basemap');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'view':
        if (VALID_VIEWS.has(rawValue)) {
          view = rawValue as InspectorViewId;
          presentKeys.add('view');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'dock':
        if (VALID_DOCKS.has(rawValue)) {
          dock = rawValue as InspectorDockMode;
          presentKeys.add('dock');
        } else {
          rejectedKeys.push(key);
        }
        break;
      case 'z': {
        const parsed = parseStrictFinite(rawValue);
        if (parsed !== null && isValidUrlZoom(parsed)) {
          z = parsed;
          presentKeys.add('z');
        } else {
          rejectedKeys.push(key);
        }
        break;
      }
      case 'pt': {
        const parsed = parsePointParam(rawValue);
        if (parsed !== null) {
          pt = parsed;
          presentKeys.add('pt');
        } else {
          rejectedKeys.push(key);
        }
        break;
      }
      case 'scenario':
        if (VALID_SCENARIOS.has(rawValue)) {
          scenario = rawValue as DemoScenario;
          presentKeys.add('scenario');
        } else {
          rejectedKeys.push(key);
        }
        break;
    }
  }

  return {
    state: {
      layer,
      day,
      hour,
      stat,
      polar,
      basemap,
      view,
      dock,
      z,
      pt,
      scenario,
    },
    presentKeys,
    rejectedKeys,
  };
}

export function parseUrlState(search: string): UrlState {
  return parseUrlStateDetailed(search).state;
}

export function serializeUrlState(input: Partial<UrlState>): string {
  const layer = input.layer && VALID_LAYERS.has(input.layer) ? input.layer : DEFAULT_URL_STATE.layer;
  const day =
    typeof input.day === 'number' &&
    Number.isInteger(input.day) &&
    input.day >= URL_DAY_MIN &&
    input.day <= URL_DAY_MAX
      ? input.day
      : DEFAULT_URL_STATE.day;
  const hour =
    typeof input.hour === 'number' && Number.isInteger(input.hour) && VALID_HOURS.has(input.hour)
      ? input.hour
      : DEFAULT_URL_STATE.hour;
  const stat = input.stat && VALID_STATS.has(input.stat) ? input.stat : DEFAULT_URL_STATE.stat;
  const polar = input.polar && VALID_POLARS.has(input.polar) ? input.polar : DEFAULT_URL_STATE.polar;
  const basemap =
    input.basemap && VALID_BASEMAPS.has(input.basemap) ? input.basemap : DEFAULT_URL_STATE.basemap;
  const view = input.view && VALID_VIEWS.has(input.view) ? input.view : DEFAULT_URL_STATE.view;
  const dock = input.dock && VALID_DOCKS.has(input.dock) ? input.dock : DEFAULT_URL_STATE.dock;
  const z =
    typeof input.z === 'number' && isValidUrlZoom(input.z) ? roundZoom(input.z) : DEFAULT_URL_STATE.z;
  const pt = input.pt ? serializePointParam(input.pt) : serializePointParam(DEFAULT_URL_STATE.pt);
  const scenario =
    input.scenario && VALID_SCENARIOS.has(input.scenario)
      ? input.scenario
      : DEFAULT_URL_STATE.scenario;

  const pairs: Array<[UrlParamKey, string]> = [
    ['layer', layer],
    ['day', String(day)],
    ['hour', String(hour)],
    ['stat', stat],
    ['polar', polar],
    ['basemap', basemap],
    ['view', view],
    ['dock', dock],
    ['z', String(z)],
    ['pt', pt],
  ];

  if (scenario !== 'populated') {
    pairs.push(['scenario', scenario]);
  }

  return `?${pairs.map(([k, v]) => `${k}=${k === 'pt' ? v : encodeURIComponent(v)}`).join('&')}`;
}
