import {
  ALPINE_LAKES,
  ALPINE_RANGES,
  ALPINE_VALLEYS,
  createAlpineReliefSvgDataUri,
  getAlpineReliefAsset,
  type AlpineReliefAsset,
} from '../../assets/alpine-relief';
import type {
  BasemapBackend,
  BasemapLayoutConfig,
  BasemapProvider,
  BasemapStyle,
  ViewportState,
} from '../../contracts/basemap';
import type { Wf2Env } from '../../contracts/env';
import type { ThemeMode } from '../../contracts/forecast';
import { applyReliefThemeFilter } from './overlays';
import { computeViewportMetrics, latLngToViewportPx, type ViewportMetrics } from './viewport';

export type BasemapEnv = Pick<Wf2Env, 'enableLiveTiles' | 'enableGmapsBasemap'>;

export interface BasemapProviderConfig extends Partial<BasemapLayoutConfig> {
  readonly gmapsApiKey?: string;
  readonly gmapsSessionToken?: string;
}

export interface BasemapCapabilities {
  readonly liveTilesEnabled: boolean;
  readonly gmapsEnabled: boolean;
  readonly availableBackends: readonly BasemapBackend[];
  readonly disabledReasons: Readonly<Partial<Record<BasemapBackend, string>>>;
}

export interface BasemapProviderResolution {
  readonly provider: BasemapProvider;
  readonly requestedBackend: BasemapBackend;
  readonly activeBackend: BasemapBackend;
  readonly effectiveStyle: BasemapStyle;
  readonly fallbackApplied: boolean;
  readonly liveTilesEnabled: boolean;
  readonly gmapsEnabled: boolean;
  readonly capabilities: BasemapCapabilities;
  readonly notice: string | null;
}

export class BasemapConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BasemapConfigError';
  }
}

export const DEFAULT_BASEMAP_ENV: BasemapEnv = Object.freeze({
  enableLiveTiles: false,
  enableGmapsBasemap: false,
});

export const DEFAULT_BASEMAP_LAYOUT_CONFIG: BasemapLayoutConfig = Object.freeze({
  backend: 'offline-relief',
  style: 'terrain',
  showAirfields: true,
  showLabels: false,
  showBoundary: false,
  overlayOpacity: 0.78,
});

const VALID_BACKENDS: ReadonlySet<string> = new Set<BasemapBackend>(['offline-relief', 'osm', 'gmaps']);
const VALID_STYLES: ReadonlySet<string> = new Set<BasemapStyle>(['terrain', 'roads', 'satellite']);
const LAYOUT_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'backend',
  'style',
  'showAirfields',
  'showLabels',
  'showBoundary',
  'overlayOpacity',
]);
const PROVIDER_CONFIG_KEYS: ReadonlySet<string> = new Set([
  ...LAYOUT_CONFIG_KEYS,
  'gmapsApiKey',
  'gmapsSessionToken',
]);

const OSM_DISABLED_REASON =
  'OpenStreetMap live tiles are disabled in offline mode (set ENABLE_LIVE_TILES=true to opt in).';
const GMAPS_DISABLED_REASON =
  'Google Maps basemap is disabled in offline mode (set ENABLE_GMAPS_BASEMAP=true to opt in).';

function isValidTileCoord(z: number, x: number, y: number, maxZoom: number): boolean {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) {
    return false;
  }
  if (z < 0 || z > maxZoom) {
    return false;
  }
  const limit = 2 ** z;
  return x >= 0 && x < limit && y >= 0 && y < limit;
}

function validateBackend(raw: unknown, fieldPath: string): BasemapBackend {
  if (typeof raw !== 'string' || !VALID_BACKENDS.has(raw)) {
    throw new BasemapConfigError(
      `${fieldPath}: expected "offline-relief", "osm", or "gmaps", got ${String(raw)}`,
    );
  }
  return raw as BasemapBackend;
}

function validateStyle(raw: unknown, fieldPath: string): BasemapStyle {
  if (typeof raw !== 'string' || !VALID_STYLES.has(raw)) {
    throw new BasemapConfigError(`${fieldPath}: expected "terrain", "roads", or "satellite", got ${String(raw)}`);
  }
  return raw as BasemapStyle;
}

function validateBoolean(raw: unknown, fieldPath: string): boolean {
  if (typeof raw !== 'boolean') {
    throw new BasemapConfigError(`${fieldPath}: expected boolean, got ${String(raw)}`);
  }
  return raw;
}

function validateOpacity(raw: unknown, fieldPath: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new BasemapConfigError(`${fieldPath}: expected finite number in [0, 1], got ${String(raw)}`);
  }
  return raw;
}

function validateOptionalCredential(raw: unknown, fieldPath: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new BasemapConfigError(`${fieldPath}: expected string, got ${typeof raw}`);
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Strictly validates a complete BasemapLayoutConfig object, rejecting unknown keys,
 * invalid enums, unexpected nulls, and out-of-range opacity values.
 */
export function validateBasemapLayoutConfig(raw: unknown): BasemapLayoutConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new BasemapConfigError('basemapConfig: expected non-null object');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!LAYOUT_CONFIG_KEYS.has(key)) {
      throw new BasemapConfigError(`basemapConfig: unknown key "${key}"`);
    }
  }
  return {
    backend: validateBackend(obj.backend, 'basemapConfig.backend'),
    style: validateStyle(obj.style, 'basemapConfig.style'),
    showAirfields: validateBoolean(obj.showAirfields, 'basemapConfig.showAirfields'),
    showLabels: validateBoolean(obj.showLabels, 'basemapConfig.showLabels'),
    showBoundary: validateBoolean(obj.showBoundary, 'basemapConfig.showBoundary'),
    overlayOpacity: validateOpacity(obj.overlayOpacity, 'basemapConfig.overlayOpacity'),
  };
}

function tryGetOffscreenCanvas(
  asset: AlpineReliefAsset,
  cache: Map<string, HTMLCanvasElement>,
  targetCtx: CanvasRenderingContext2D,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  if (typeof targetCtx.drawImage !== 'function') {
    return null;
  }
  if (typeof ImageData === 'undefined' && typeof targetCtx.createImageData !== 'function') {
    return null;
  }
  const key = `${asset.style}:${asset.theme}:${asset.width}x${asset.height}`;
  const existing = cache.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = asset.width;
  canvas.height = asset.height;
  let offCtx: CanvasRenderingContext2D | null = null;
  try {
    offCtx = canvas.getContext('2d');
  } catch {
    offCtx = null;
  }
  if (!offCtx || typeof offCtx.createImageData !== 'function' || typeof offCtx.putImageData !== 'function') {
    return null;
  }

  const imageData = offCtx.createImageData(asset.width, asset.height);
  imageData.data.set(asset.rgba);
  offCtx.putImageData(imageData, 0, 0);
  cache.set(key, canvas);
  return canvas;
}

function renderVectorReliefFallback(
  ctx: CanvasRenderingContext2D,
  metrics: ViewportMetrics,
  style: BasemapStyle,
  theme: ThemeMode,
): void {
  const dark = theme === 'dark';
  const sat = style === 'satellite';
  const landBg = sat ? (dark ? '#1e3226' : '#2f4c39') : dark ? '#1a2534' : '#e7ede4';
  const alpineColor = sat ? 'rgba(218,226,234,0.42)' : dark ? 'rgba(128,150,174,0.34)' : 'rgba(164,168,162,0.40)';
  const mittelColor = sat ? 'rgba(150,170,146,0.32)' : dark ? 'rgba(92,114,136,0.28)' : 'rgba(176,184,170,0.34)';
  const valleyColor = dark ? 'rgba(18,28,42,0.45)' : 'rgba(234,242,232,0.65)';
  const lakeColor = sat ? (dark ? '#162f4e' : '#1d4066') : dark ? '#173656' : '#adcde8';

  ctx.fillStyle = landBg;
  ctx.fillRect(metrics.domainLeft, metrics.domainTop, metrics.domainWidth, metrics.domainHeight);

  ctx.lineCap = 'round';
  for (let i = 0; i < ALPINE_RANGES.length; i++) {
    const r = ALPINE_RANGES[i];
    const p1 = latLngToViewportPx(r.lat1, r.lng1, metrics);
    const p2 = latLngToViewportPx(r.lat2, r.lng2, metrics);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = r.category === 'alpine' ? alpineColor : mittelColor;
    ctx.lineWidth = Math.max(4, r.halfWidth * metrics.tilePx * 0.45);
    ctx.stroke();
  }

  for (let i = 0; i < ALPINE_VALLEYS.length; i++) {
    const v = ALPINE_VALLEYS[i];
    const p1 = latLngToViewportPx(v.lat1, v.lng1, metrics);
    const p2 = latLngToViewportPx(v.lat2, v.lng2, metrics);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = valleyColor;
    ctx.lineWidth = Math.max(3, v.halfWidth * metrics.tilePx * 0.3);
    ctx.stroke();
  }

  for (let i = 0; i < ALPINE_LAKES.length; i++) {
    const lake = ALPINE_LAKES[i];
    if (lake.kind === 'ellipse') {
      const center = latLngToViewportPx(lake.centerLat, lake.centerLng, metrics);
      const edgeX = latLngToViewportPx(lake.centerLat, lake.centerLng + lake.radiusLng, metrics);
      const edgeY = latLngToViewportPx(lake.centerLat + lake.radiusLat, lake.centerLng, metrics);
      const rx = Math.max(2, Math.abs(edgeX.x - center.x));
      const ry = Math.max(2, Math.abs(edgeY.y - center.y));
      ctx.beginPath();
      if (typeof ctx.ellipse === 'function') {
        ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(center.x, center.y, Math.max(rx, ry), 0, Math.PI * 2);
      }
      ctx.fillStyle = lakeColor;
      ctx.fill();
    } else {
      const p1 = latLngToViewportPx(lake.lat1, lake.lng1, metrics);
      const p2 = latLngToViewportPx(lake.lat2, lake.lng2, metrics);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = lakeColor;
      ctx.lineWidth = Math.max(3, lake.halfWidth * metrics.tilePx * 0.32);
      ctx.stroke();
    }
  }
}

/**
 * Default zero-network Alpine shaded relief basemap provider anchored to
 * EPSG:3857 z=7 tiles 65..69 x 43..46 (outer edges 65..70 x 43..47).
 */
export class OfflineReliefBasemapProvider implements BasemapProvider {
  readonly id: BasemapBackend = 'offline-relief';
  readonly label = 'Offline Alpine Relief';
  readonly requiresNetwork = false;
  readonly supportedStyles: readonly BasemapStyle[] = Object.freeze(['terrain', 'roads', 'satellite']);

  private readonly offscreenCache = new Map<string, HTMLCanvasElement>();

  isAvailable(_env: BasemapEnv): boolean {
    return true;
  }

  getTileUrl(_z: number, _x: number, _y: number, _style: BasemapStyle, _theme: ThemeMode): null {
    return null;
  }

  getReliefAsset(style: BasemapStyle, theme: ThemeMode): AlpineReliefAsset {
    return getAlpineReliefAsset({ style, theme });
  }

  getSvgFallbackDataUri(style: BasemapStyle, theme: ThemeMode): string {
    return createAlpineReliefSvgDataUri({ style, theme });
  }

  render(ctx: CanvasRenderingContext2D, viewport: ViewportState, style: BasemapStyle, theme: ThemeMode): void {
    const metrics = computeViewportMetrics(viewport);
    const asset = this.getReliefAsset(style, theme);

    ctx.save();
    try {
      applyReliefThemeFilter(ctx, viewport, this.id, style, theme);
      const offscreen = tryGetOffscreenCanvas(asset, this.offscreenCache, ctx);
      if (offscreen) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(offscreen, metrics.domainLeft, metrics.domainTop, metrics.domainWidth, metrics.domainHeight);
      } else {
        renderVectorReliefFallback(ctx, metrics, style, theme);
      }
    } finally {
      ctx.restore();
    }
  }
}

export interface OsmBasemapProviderOptions {
  readonly enabled?: boolean;
  readonly fallbackProvider?: OfflineReliefBasemapProvider;
}

/**
 * Optional OpenStreetMap live tile provider, strictly gated behind ENABLE_LIVE_TILES=true.
 * Uses pure HTTPS tile URLs without injecting any third-party <script> tags.
 */
export class OsmBasemapProvider implements BasemapProvider {
  readonly id: BasemapBackend = 'osm';
  readonly label = 'OpenStreetMap';
  readonly requiresNetwork = true;
  readonly supportedStyles: readonly BasemapStyle[] = Object.freeze(['terrain', 'roads']);

  private readonly enabled: boolean;
  private readonly fallbackProvider: OfflineReliefBasemapProvider;

  constructor(options: OsmBasemapProviderOptions = {}) {
    this.enabled = options.enabled === true;
    this.fallbackProvider = options.fallbackProvider ?? new OfflineReliefBasemapProvider();
  }

  isAvailable(env: BasemapEnv): boolean {
    return env.enableLiveTiles === true;
  }

  getTileUrl(z: number, x: number, y: number, style: BasemapStyle, _theme: ThemeMode): string | null {
    if (!this.enabled) return null;
    if (!isValidTileCoord(z, x, y, 19)) return null;
    if (style === 'terrain') {
      return `https://tile.opentopomap.org/${z}/${x}/${y}.png`;
    }
    if (style === 'roads') {
      return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    }
    return null;
  }

  render(ctx: CanvasRenderingContext2D, viewport: ViewportState, style: BasemapStyle, theme: ThemeMode): void {
    // Always paint the bundled offline relief as an immediate zero-void base canvas;
    // live tile images are requested externally only by explicit tile-layer consumers.
    this.fallbackProvider.render(ctx, viewport, style, theme);
  }
}

export interface GoogleMapsBasemapProviderOptions {
  readonly enabled?: boolean;
  readonly apiKey?: string;
  readonly sessionToken?: string;
  readonly fallbackProvider?: OfflineReliefBasemapProvider;
}

/**
 * Optional Google Maps Map Tiles API provider, strictly gated behind ENABLE_GMAPS_BASEMAP=true.
 * Uses pure HTTPS tile URL construction when referrer-restricted credentials are supplied,
 * without injecting third-party <script src> tags.
 */
export class GoogleMapsBasemapProvider implements BasemapProvider {
  readonly id: BasemapBackend = 'gmaps';
  readonly label = 'Google Maps';
  readonly requiresNetwork = true;
  readonly supportedStyles: readonly BasemapStyle[] = Object.freeze(['terrain', 'roads', 'satellite']);

  private readonly enabled: boolean;
  private readonly apiKey?: string;
  private readonly sessionToken?: string;
  private readonly fallbackProvider: OfflineReliefBasemapProvider;

  constructor(options: GoogleMapsBasemapProviderOptions = {}) {
    this.enabled = options.enabled === true;
    this.apiKey = options.apiKey;
    this.sessionToken = options.sessionToken;
    this.fallbackProvider = options.fallbackProvider ?? new OfflineReliefBasemapProvider();
  }

  isAvailable(env: BasemapEnv): boolean {
    return env.enableGmapsBasemap === true;
  }

  getMapType(style: BasemapStyle): 'terrain' | 'roadmap' | 'satellite' {
    if (style === 'roads') return 'roadmap';
    if (style === 'satellite') return 'satellite';
    return 'terrain';
  }

  getTileUrl(z: number, x: number, y: number, style: BasemapStyle, _theme: ThemeMode): string | null {
    if (!this.enabled) return null;
    if (!VALID_STYLES.has(style)) return null;
    if (!isValidTileCoord(z, x, y, 22)) return null;
    if (!this.apiKey || !this.sessionToken) return null;
    return `https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(this.sessionToken)}&key=${encodeURIComponent(this.apiKey)}`;
  }

  render(ctx: CanvasRenderingContext2D, viewport: ViewportState, style: BasemapStyle, theme: ThemeMode): void {
    this.fallbackProvider.render(ctx, viewport, style, theme);
  }
}

function validateProviderConfig(raw: BasemapProviderConfig): {
  readonly backend: BasemapBackend;
  readonly style: BasemapStyle;
  readonly gmapsApiKey?: string;
  readonly gmapsSessionToken?: string;
} {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new BasemapConfigError('basemapConfig: expected non-null object');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!PROVIDER_CONFIG_KEYS.has(key)) {
      throw new BasemapConfigError(`basemapConfig: unknown key "${key}"`);
    }
  }

  const backend =
    obj.backend === undefined
      ? DEFAULT_BASEMAP_LAYOUT_CONFIG.backend
      : validateBackend(obj.backend, 'basemapConfig.backend');
  const style =
    obj.style === undefined
      ? DEFAULT_BASEMAP_LAYOUT_CONFIG.style
      : validateStyle(obj.style, 'basemapConfig.style');

  if (obj.showAirfields !== undefined) validateBoolean(obj.showAirfields, 'basemapConfig.showAirfields');
  if (obj.showLabels !== undefined) validateBoolean(obj.showLabels, 'basemapConfig.showLabels');
  if (obj.showBoundary !== undefined) validateBoolean(obj.showBoundary, 'basemapConfig.showBoundary');
  if (obj.overlayOpacity !== undefined) validateOpacity(obj.overlayOpacity, 'basemapConfig.overlayOpacity');

  const gmapsApiKey = validateOptionalCredential(obj.gmapsApiKey, 'basemapConfig.gmapsApiKey');
  const gmapsSessionToken = validateOptionalCredential(obj.gmapsSessionToken, 'basemapConfig.gmapsSessionToken');

  return { backend, style, gmapsApiKey, gmapsSessionToken };
}

/**
 * Resolves an offline-safe BasemapProvider gated by explicit environment opt-in flags,
 * returning capability flags (`liveTilesEnabled`, `gmapsEnabled`) and UI explanations for
 * disabled live providers.
 */
export function createBasemapProvider(
  config: BasemapProviderConfig = {},
  env: BasemapEnv = DEFAULT_BASEMAP_ENV,
): BasemapProviderResolution {
  const parsed = validateProviderConfig(config);
  const liveTilesEnabled = env.enableLiveTiles === true;
  const gmapsEnabled = env.enableGmapsBasemap === true;

  const availableBackends: BasemapBackend[] = ['offline-relief'];
  const disabledReasons: Partial<Record<BasemapBackend, string>> = {};

  if (liveTilesEnabled) {
    availableBackends.push('osm');
  } else {
    disabledReasons.osm = OSM_DISABLED_REASON;
  }

  if (gmapsEnabled) {
    availableBackends.push('gmaps');
  } else {
    disabledReasons.gmaps = GMAPS_DISABLED_REASON;
  }

  const capabilities: BasemapCapabilities = Object.freeze({
    liveTilesEnabled,
    gmapsEnabled,
    availableBackends: Object.freeze(availableBackends),
    disabledReasons: Object.freeze(disabledReasons),
  });

  const offlineProvider = new OfflineReliefBasemapProvider();

  if (parsed.backend === 'osm') {
    if (liveTilesEnabled) {
      const osmProvider = new OsmBasemapProvider({ enabled: true, fallbackProvider: offlineProvider });
      const styleSupported = osmProvider.supportedStyles.includes(parsed.style);
      const effectiveStyle: BasemapStyle = styleSupported ? parsed.style : 'terrain';
      const notice = styleSupported
        ? null
        : 'OpenStreetMap does not provide satellite tiles; falling back to terrain style.';
      return {
        provider: osmProvider,
        requestedBackend: parsed.backend,
        activeBackend: 'osm',
        effectiveStyle,
        fallbackApplied: false,
        liveTilesEnabled,
        gmapsEnabled,
        capabilities,
        notice,
      };
    }

    return {
      provider: offlineProvider,
      requestedBackend: parsed.backend,
      activeBackend: 'offline-relief',
      effectiveStyle: parsed.style,
      fallbackApplied: true,
      liveTilesEnabled,
      gmapsEnabled,
      capabilities,
      notice: OSM_DISABLED_REASON,
    };
  }

  if (parsed.backend === 'gmaps') {
    if (gmapsEnabled) {
      const gmapsProvider = new GoogleMapsBasemapProvider({
        enabled: true,
        apiKey: parsed.gmapsApiKey,
        sessionToken: parsed.gmapsSessionToken,
        fallbackProvider: offlineProvider,
      });
      const hasCreds = Boolean(parsed.gmapsApiKey && parsed.gmapsSessionToken);
      return {
        provider: gmapsProvider,
        requestedBackend: parsed.backend,
        activeBackend: 'gmaps',
        effectiveStyle: parsed.style,
        fallbackApplied: false,
        liveTilesEnabled,
        gmapsEnabled,
        capabilities,
        notice: hasCreds
          ? null
          : 'Google Maps basemap is enabled; supply a referrer-restricted Map Tiles API key and session token to fetch live tiles.',
      };
    }

    return {
      provider: offlineProvider,
      requestedBackend: parsed.backend,
      activeBackend: 'offline-relief',
      effectiveStyle: parsed.style,
      fallbackApplied: true,
      liveTilesEnabled,
      gmapsEnabled,
      capabilities,
      notice: GMAPS_DISABLED_REASON,
    };
  }

  return {
    provider: offlineProvider,
    requestedBackend: 'offline-relief',
    activeBackend: 'offline-relief',
    effectiveStyle: parsed.style,
    fallbackApplied: false,
    liveTilesEnabled,
    gmapsEnabled,
    capabilities,
    notice: null,
  };
}
