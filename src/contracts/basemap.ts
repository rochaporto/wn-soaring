import type { Wf2Env } from './env';
import type { ThemeMode } from './forecast';

export type BasemapBackend = 'offline-relief' | 'osm' | 'gmaps';
export type BasemapStyle = 'terrain' | 'roads' | 'satellite';

export interface BasemapLayoutConfig {
  readonly backend: BasemapBackend;
  readonly style: BasemapStyle;
  readonly showAirfields: boolean;
  readonly showLabels: boolean;
  readonly showBoundary: boolean;
  readonly overlayOpacity: number;
}

export interface ViewportState {
  readonly centerLat: number;
  readonly centerLng: number;
  readonly zoom: number;
  readonly width: number;
  readonly height: number;
}

export interface BasemapProvider {
  readonly id: BasemapBackend;
  readonly label: string;
  readonly requiresNetwork: boolean;
  readonly supportedStyles: readonly BasemapStyle[];
  isAvailable(env: Pick<Wf2Env, 'enableLiveTiles' | 'enableGmapsBasemap'>): boolean;
  getTileUrl?(z: number, x: number, y: number, style: BasemapStyle, theme: ThemeMode): string | null;
  render?(
    ctx: CanvasRenderingContext2D,
    viewport: ViewportState,
    style: BasemapStyle,
    theme: ThemeMode,
  ): void;
}
