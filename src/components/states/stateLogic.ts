import type { DemoScenario } from '../../contracts/forecast';
import { DOMAIN_CENTER, isInsideDomain } from '../../domain/geo';
import {
  DEFAULT_URL_POINT,
  DEFAULT_URL_STATE,
  type ForecastState,
  type ForecastStoreActions,
  type UrlPointTarget,
} from '../../state';

export interface DemoScenarioOption {
  readonly id: DemoScenario;
  readonly label: string;
  readonly shortLabel: string;
}

export const OUTSIDE_DOMAIN_PREVIEW_POINT = {
  lat: 52.52,
  lng: 13.4,
} as const;

export const DEMO_SCENARIO_OPTIONS: readonly DemoScenarioOption[] = [
  { id: 'populated', label: 'Populated (03Z CH1)', shortLabel: 'Populated' },
  { id: 'empty', label: 'Empty (Non-soarable)', shortLabel: 'Empty' },
  { id: 'loading', label: 'Loading frames', shortLabel: 'Loading' },
  { id: 'error', label: 'Error / fallback', shortLabel: 'Error' },
  { id: 'rbac', label: 'Trusted Tester (RBAC)', shortLabel: 'RBAC' },
];

export type UiStateVisibilityInput = Pick<
  ForecastState,
  | 'scenario'
  | 'stale'
  | 'outsideDomain'
  | 'centerLat'
  | 'centerLng'
  | 'manifestLoading'
  | 'layerLoading'
  | 'manifestError'
  | 'layerError'
  | 'terrainError'
>;

export interface UiStateVisibility {
  readonly showRbacOverlay: boolean;
  readonly showErrorOverlay: boolean;
  readonly showLoadingOverlay: boolean;
  readonly showEmptyOverlay: boolean;
  readonly showStaleBanner: boolean;
  readonly showOutsideDomainBanner: boolean;
  readonly errorMessage: string | null;
}

const RBAC_ERROR_PATTERN = /trusted tester access required|rbac_access_denied/i;

function isRbacErrorMessage(message: string | null): boolean {
  return message !== null && RBAC_ERROR_PATTERN.test(message);
}

export function formatCoordinatePair(lat: number, lng: number): string {
  const latDir = lat >= 0 ? '°N' : '°S';
  const lngDir = lng >= 0 ? '°E' : '°W';
  return `${Math.abs(lat).toFixed(2)}${latDir}, ${Math.abs(lng).toFixed(2)}${lngDir}`;
}

export function getOutsideDomainCoords(
  state: Pick<ForecastState, 'outsideDomain' | 'selectedPoint' | 'centerLat' | 'centerLng'>,
): { readonly lat: number; readonly lng: number } | null {
  if (state.outsideDomain && state.selectedPoint !== null) {
    return { lat: state.selectedPoint.lat, lng: state.selectedPoint.lng };
  }
  if (!isInsideDomain(state.centerLat, state.centerLng)) {
    return { lat: state.centerLat, lng: state.centerLng };
  }
  return null;
}

export function isOutsideDomainState(
  state: Pick<ForecastState, 'outsideDomain' | 'centerLat' | 'centerLng'>,
): boolean {
  return state.outsideDomain || !isInsideDomain(state.centerLat, state.centerLng);
}

export function resolveUiStateVisibility(state: UiStateVisibilityInput): UiStateVisibility {
  const firstError = state.manifestError ?? state.layerError ?? state.terrainError ?? null;
  const isRbacError = isRbacErrorMessage(state.manifestError) || isRbacErrorMessage(state.layerError);

  const showRbacOverlay = state.scenario === 'rbac' || isRbacError;
  const showErrorOverlay = !showRbacOverlay && (state.scenario === 'error' || firstError !== null);
  const showLoadingOverlay =
    !showRbacOverlay &&
    !showErrorOverlay &&
    (state.scenario === 'loading' ||
      (state.scenario === 'populated' && (state.manifestLoading || state.layerLoading)));
  const showEmptyOverlay =
    !showRbacOverlay && !showErrorOverlay && !showLoadingOverlay && state.scenario === 'empty';

  // Orthogonal runtime banners stay independent of populated/empty/loading scenarios,
  // while yielding to full-screen blocking RBAC or fatal Error overlays to avoid duplicate alerts.
  const showStaleBanner = !showRbacOverlay && !showErrorOverlay && state.stale;
  const showOutsideDomainBanner =
    !showRbacOverlay && !showErrorOverlay && isOutsideDomainState(state);

  return {
    showRbacOverlay,
    showErrorOverlay,
    showLoadingOverlay,
    showEmptyOverlay,
    showStaleBanner,
    showOutsideDomainBanner,
    errorMessage: showErrorOverlay ? firstError : null,
  };
}

export function recenterOnAlps(
  actions: Pick<
    ForecastStoreActions,
    'setViewport' | 'selectAirfield' | 'selectCoords' | 'clearSelectedPoint'
  >,
  restorePoint?: UrlPointTarget | null,
): void {
  actions.setViewport({
    zoom: DEFAULT_URL_STATE.z,
    centerLat: DOMAIN_CENTER.lat,
    centerLng: DOMAIN_CENTER.lng,
  });

  if (restorePoint && isInsideDomain(restorePoint.lat, restorePoint.lng)) {
    if (restorePoint.kind === 'airfield') {
      actions.selectAirfield(restorePoint.id);
    } else {
      actions.selectCoords(restorePoint.lat, restorePoint.lng);
    }
    return;
  }

  if (DEFAULT_URL_POINT.kind === 'airfield') {
    actions.selectAirfield(DEFAULT_URL_POINT.id);
  } else {
    actions.clearSelectedPoint();
  }
}

export function checkAgainFromStale(
  actions: Pick<ForecastStoreActions, 'setStaleOverride' | 'retry'>,
): void {
  actions.setStaleOverride(null);
  actions.retry();
}
