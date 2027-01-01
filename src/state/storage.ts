import type { BasemapBackend, BasemapLayoutConfig, BasemapStyle } from '../contracts/basemap';
import type { GliderPolar, LocalPin, ThemeMode, UnitSystem } from '../contracts/forecast';
import {
  BOTTOM_DOCK_MIN_PX,
  BOTTOM_DOCK_PERSIST_MAX_PX,
  RAIL_MAX_PX,
  RAIL_MIN_PX,
  SIDE_DOCK_MIN_PX,
  SIDE_DOCK_PERSIST_MAX_PX,
} from './paneLayout';
import { isValidLatLng } from './urlCodec';

export const STORAGE_KEY = 'wf2_soaring_prefs_v1';
export const OVERLAY_OPACITY_MIN = 30;
export const OVERLAY_OPACITY_MAX = 95;
export const DEFAULT_OVERLAY_OPACITY = 78;

export interface PersistedBasemapPrefs extends BasemapLayoutConfig {
  readonly cvdSafe: boolean;
}

export interface PersistedPreferences {
  readonly polar: GliderPolar;
  readonly units: UnitSystem;
  readonly theme: ThemeMode;
  readonly localPins: readonly LocalPin[];
  readonly basemapLayout: PersistedBasemapPrefs;
  readonly railWidthPx?: number;
  readonly sideDockWidthPx?: number;
  readonly bottomDockHeightPx?: number;
  readonly railCollapsed?: boolean;
}

export type StoredPreferences = PersistedPreferences;

export interface NewLocalPinInput {
  readonly id?: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  readonly airfieldId?: string;
  readonly createdAt?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const DEFAULT_BASEMAP_PREFS: PersistedBasemapPrefs = {
  backend: 'offline-relief',
  style: 'terrain',
  showAirfields: true,
  showLabels: false,
  showBoundary: false,
  overlayOpacity: DEFAULT_OVERLAY_OPACITY,
  cvdSafe: false,
};

export const DEFAULT_PREFERENCES: PersistedPreferences = {
  polar: '18m',
  units: 'metric',
  theme: 'light',
  localPins: [],
  basemapLayout: DEFAULT_BASEMAP_PREFS,
};

const VALID_POLARS = new Set<string>(['club', '15m', '18m', 'open']);
const VALID_UNITS = new Set<string>(['metric', 'aviation']);
const VALID_THEMES = new Set<string>(['light', 'dark']);
const VALID_BACKENDS = new Set<string>(['offline-relief', 'osm', 'gmaps']);
const VALID_STYLES = new Set<string>(['terrain', 'roads', 'satellite']);
const PIN_KEYS = new Set<string>(['id', 'label', 'lat', 'lng', 'airfieldId', 'createdAt']);

export function clampOverlayOpacity(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_OVERLAY_OPACITY;
  }
  return Math.min(OVERLAY_OPACITY_MAX, Math.max(OVERLAY_OPACITY_MIN, Math.round(value)));
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function sanitizePin(raw: unknown): LocalPin | null {
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!PIN_KEYS.has(key)) return null;
  }
  const { id, label, lat, lng, airfieldId, createdAt } = raw;
  if (typeof id !== 'string' || id.trim().length === 0) return null;
  if (typeof label !== 'string' || label.trim().length === 0) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !isValidLatLng(lat, lng)) return null;
  if (airfieldId !== undefined && (typeof airfieldId !== 'string' || airfieldId.trim().length === 0)) {
    return null;
  }
  if (createdAt !== undefined && (typeof createdAt !== 'string' || createdAt.trim().length === 0)) {
    return null;
  }
  return {
    id: id.trim(),
    label: label.trim(),
    lat,
    lng,
    ...(airfieldId !== undefined ? { airfieldId: airfieldId.trim() } : {}),
    ...(createdAt !== undefined ? { createdAt: createdAt.trim() } : {}),
  };
}

export function sanitizeBasemapPrefs(raw: unknown): PersistedBasemapPrefs {
  if (!isPlainRecord(raw)) return DEFAULT_BASEMAP_PREFS;
  const backend =
    typeof raw.backend === 'string' && VALID_BACKENDS.has(raw.backend)
      ? (raw.backend as BasemapBackend)
      : DEFAULT_BASEMAP_PREFS.backend;
  const style =
    typeof raw.style === 'string' && VALID_STYLES.has(raw.style)
      ? (raw.style as BasemapStyle)
      : DEFAULT_BASEMAP_PREFS.style;
  const showAirfields =
    typeof raw.showAirfields === 'boolean' ? raw.showAirfields : DEFAULT_BASEMAP_PREFS.showAirfields;
  const showLabels =
    typeof raw.showLabels === 'boolean' ? raw.showLabels : DEFAULT_BASEMAP_PREFS.showLabels;
  const showBoundary =
    typeof raw.showBoundary === 'boolean' ? raw.showBoundary : DEFAULT_BASEMAP_PREFS.showBoundary;
  const overlayOpacity =
    typeof raw.overlayOpacity === 'number'
      ? clampOverlayOpacity(raw.overlayOpacity)
      : DEFAULT_BASEMAP_PREFS.overlayOpacity;
  const cvdSafe = typeof raw.cvdSafe === 'boolean' ? raw.cvdSafe : DEFAULT_BASEMAP_PREFS.cvdSafe;

  return {
    backend,
    style,
    showAirfields,
    showLabels,
    showBoundary,
    overlayOpacity,
    cvdSafe,
  };
}

function sanitizePins(raw: unknown): readonly LocalPin[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const pins: LocalPin[] = [];
  for (const item of raw) {
    const pin = sanitizePin(item);
    if (pin && !seen.has(pin.id)) {
      seen.add(pin.id);
      pins.push(pin);
    }
  }
  return pins;
}

function sanitizePanePx(raw: unknown, min: number, max: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    return undefined;
  }
  if (raw < min || raw > max) {
    return undefined;
  }
  return raw;
}

export function sanitizePreferences(raw: unknown): PersistedPreferences {
  try {
    if (!isPlainRecord(raw)) return DEFAULT_PREFERENCES;
    const polar =
      typeof raw.polar === 'string' && VALID_POLARS.has(raw.polar)
        ? (raw.polar as GliderPolar)
        : DEFAULT_PREFERENCES.polar;
    const units =
      typeof raw.units === 'string' && VALID_UNITS.has(raw.units)
        ? (raw.units as UnitSystem)
        : DEFAULT_PREFERENCES.units;
    const theme =
      typeof raw.theme === 'string' && VALID_THEMES.has(raw.theme)
        ? (raw.theme as ThemeMode)
        : DEFAULT_PREFERENCES.theme;
    const localPins = sanitizePins(raw.localPins);
    const basemapLayout = sanitizeBasemapPrefs(raw.basemapLayout);

    const railWidthPx = sanitizePanePx(raw.railWidthPx, RAIL_MIN_PX, RAIL_MAX_PX);
    const sideDockWidthPx = sanitizePanePx(
      raw.sideDockWidthPx,
      SIDE_DOCK_MIN_PX,
      SIDE_DOCK_PERSIST_MAX_PX,
    );
    const bottomDockHeightPx = sanitizePanePx(
      raw.bottomDockHeightPx,
      BOTTOM_DOCK_MIN_PX,
      BOTTOM_DOCK_PERSIST_MAX_PX,
    );
    const railCollapsed = typeof raw.railCollapsed === 'boolean' ? raw.railCollapsed : undefined;

    return {
      polar,
      units,
      theme,
      localPins,
      basemapLayout,
      ...(railWidthPx !== undefined ? { railWidthPx } : {}),
      ...(sideDockWidthPx !== undefined ? { sideDockWidthPx } : {}),
      ...(bottomDockHeightPx !== undefined ? { bottomDockHeightPx } : {}),
      ...(railCollapsed !== undefined ? { railCollapsed } : {}),
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function resolveBrowserStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    // Sandboxed iframe or restricted storage access (SecurityError).
  }
  return null;
}

function buildPin(input: NewLocalPinInput): LocalPin {
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (label.length === 0) {
    throw new RangeError('Local pin label must be a non-empty string');
  }
  if (!isValidLatLng(input.lat, input.lng)) {
    throw new RangeError(`Local pin coordinates out of range: (${String(input.lat)}, ${String(input.lng)})`);
  }
  const airfieldId =
    typeof input.airfieldId === 'string' && input.airfieldId.trim().length > 0
      ? input.airfieldId.trim()
      : undefined;
  const id =
    typeof input.id === 'string' && input.id.trim().length > 0
      ? input.id.trim()
      : airfieldId
        ? `pin-${airfieldId}`
        : `pin-${input.lat.toFixed(4)},${input.lng.toFixed(4)}`;
  const createdAt =
    typeof input.createdAt === 'string' && input.createdAt.trim().length > 0
      ? input.createdAt.trim()
      : new Date().toISOString();

  return {
    id,
    label,
    lat: input.lat,
    lng: input.lng,
    ...(airfieldId !== undefined ? { airfieldId } : {}),
    createdAt,
  };
}

export interface PreferencesStorage {
  readonly isPersistentAvailable: () => boolean;
  read(): PersistedPreferences;
  write(prefs: PersistedPreferences): PersistedPreferences;
  update(patch: Partial<Omit<PersistedPreferences, 'basemapLayout'>> & {
    readonly basemapLayout?: Partial<PersistedBasemapPrefs>;
  }): PersistedPreferences;
  listLocalPins(): readonly LocalPin[];
  addLocalPin(input: NewLocalPinInput): LocalPin;
  removeLocalPin(id: string): boolean;
  clear(): void;
}

export function createPreferencesStorage(
  backing?: StorageLike | null,
  storageKey: string = STORAGE_KEY,
): PreferencesStorage {
  let memoryState: PersistedPreferences = DEFAULT_PREFERENCES;
  let initialized = false;
  let persistentAvailable = true;
  let dirtyInMemory = false;

  function getBackend(): StorageLike | null {
    if (backing !== undefined) return backing;
    return resolveBrowserStorage();
  }

  function read(): PersistedPreferences {
    if (dirtyInMemory) {
      return memoryState;
    }
    const store = getBackend();
    if (!store) {
      persistentAvailable = false;
      initialized = true;
      return memoryState;
    }
    try {
      const raw = store.getItem(storageKey);
      if (raw === null) {
        if (!initialized) {
          memoryState = DEFAULT_PREFERENCES;
          initialized = true;
        }
        return memoryState;
      }
      const parsed: unknown = JSON.parse(raw);
      memoryState = sanitizePreferences(parsed);
      initialized = true;
      persistentAvailable = true;
      return memoryState;
    } catch {
      persistentAvailable = false;
      initialized = true;
      return memoryState;
    }
  }

  function write(prefs: PersistedPreferences): PersistedPreferences {
    const sanitized = sanitizePreferences(prefs);
    memoryState = sanitized;
    initialized = true;

    const store = getBackend();
    if (!store) {
      persistentAvailable = false;
      dirtyInMemory = true;
      return sanitized;
    }
    try {
      store.setItem(storageKey, JSON.stringify(sanitized));
      persistentAvailable = true;
      dirtyInMemory = false;
    } catch {
      // Catch SecurityError / QuotaExceededError and keep in-memory state intact.
      persistentAvailable = false;
      dirtyInMemory = true;
    }
    return sanitized;
  }

  function update(
    patch: Partial<Omit<PersistedPreferences, 'basemapLayout'>> & {
      readonly basemapLayout?: Partial<PersistedBasemapPrefs>;
    },
  ): PersistedPreferences {
    const current = initialized ? memoryState : read();
    const hasOwn = Object.prototype.hasOwnProperty;
    const nextRailWidthPx = hasOwn.call(patch, 'railWidthPx') ? patch.railWidthPx : current.railWidthPx;
    const nextSideDockWidthPx = hasOwn.call(patch, 'sideDockWidthPx')
      ? patch.sideDockWidthPx
      : current.sideDockWidthPx;
    const nextBottomDockHeightPx = hasOwn.call(patch, 'bottomDockHeightPx')
      ? patch.bottomDockHeightPx
      : current.bottomDockHeightPx;
    const nextRailCollapsed = hasOwn.call(patch, 'railCollapsed')
      ? patch.railCollapsed
      : current.railCollapsed;

    const next: PersistedPreferences = {
      polar: patch.polar ?? current.polar,
      units: patch.units ?? current.units,
      theme: patch.theme ?? current.theme,
      localPins: patch.localPins ?? current.localPins,
      basemapLayout: patch.basemapLayout
        ? sanitizeBasemapPrefs({ ...current.basemapLayout, ...patch.basemapLayout })
        : current.basemapLayout,
      ...(nextRailWidthPx !== undefined ? { railWidthPx: nextRailWidthPx } : {}),
      ...(nextSideDockWidthPx !== undefined ? { sideDockWidthPx: nextSideDockWidthPx } : {}),
      ...(nextBottomDockHeightPx !== undefined ? { bottomDockHeightPx: nextBottomDockHeightPx } : {}),
      ...(nextRailCollapsed !== undefined ? { railCollapsed: nextRailCollapsed } : {}),
    };
    return write(next);
  }

  function listLocalPins(): readonly LocalPin[] {
    const current = initialized ? memoryState : read();
    return current.localPins;
  }

  function addLocalPin(input: NewLocalPinInput): LocalPin {
    const pin = buildPin(input);
    const current = initialized ? memoryState : read();
    const filtered = current.localPins.filter((existing) => existing.id !== pin.id);
    write({ ...current, localPins: [...filtered, pin] });
    return pin;
  }

  function removeLocalPin(id: string): boolean {
    const current = initialized ? memoryState : read();
    const nextPins = current.localPins.filter((pin) => pin.id !== id);
    if (nextPins.length === current.localPins.length) return false;
    write({ ...current, localPins: nextPins });
    return true;
  }

  function clear(): void {
    memoryState = DEFAULT_PREFERENCES;
    initialized = true;
    const store = getBackend();
    if (!store) {
      persistentAvailable = false;
      dirtyInMemory = true;
      return;
    }
    try {
      if (typeof store.removeItem === 'function') {
        store.removeItem(storageKey);
      } else {
        store.setItem(storageKey, JSON.stringify(DEFAULT_PREFERENCES));
      }
      persistentAvailable = true;
      dirtyInMemory = false;
    } catch {
      persistentAvailable = false;
      dirtyInMemory = true;
    }
  }

  return {
    isPersistentAvailable: () => persistentAvailable,
    read,
    write,
    update,
    listLocalPins,
    addLocalPin,
    removeLocalPin,
    clear,
  };
}
