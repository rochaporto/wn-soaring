import type { BasemapBackend } from '../contracts/basemap';
import type { Wf2Env } from '../contracts/env';
import type {
  CycleManifest,
  DemoScenario,
  DomainPeaksSummary,
  EnsembleStat,
  GliderPolar,
  ModelCycleInfo,
  ModelId,
  PointAnalysisResponse,
  QuantizedLayerGrid,
  SoaringLayer,
} from '../contracts/forecast';
import type { InspectorDockMode, InspectorViewId } from '../contracts/inspector';
import { formatForecastDate, modelForDay } from '../domain/geo';
import { isHighHcritSpread, isHighPfdSpread, isHighSpread } from '../domain/layers';
import { computeEffectivePaneLayout, type EffectivePaneLayout } from './paneLayout';
import type { PersistedBasemapPrefs } from './storage';
import { DEFAULT_URL_POINT, type UrlPointTarget, type UrlState } from './urlCodec';

export interface PaneLayoutSelectorState {
  readonly inspectorOpen: boolean;
  readonly inspectorDock: InspectorDockMode;
  readonly railWidthPx: number | undefined;
  readonly sideDockWidthPx: number | undefined;
  readonly bottomDockHeightPx: number | undefined;
  readonly railCollapsed: boolean;
}

export interface WorkspaceViewportMetrics {
  readonly viewportWidth: number;
  readonly viewportHeight?: number;
  readonly workspaceWidth: number;
  readonly workspaceHeight: number;
}

export interface ScrubberSelectorInput {
  readonly layer: SoaringLayer;
  readonly inspectorOpen: boolean;
  readonly inspectorView: InspectorViewId;
}

export interface HighSpreadSelectorInput {
  readonly scenario: DemoScenario;
  readonly polar: GliderPolar;
  readonly hour: number;
  readonly domainPeaks: DomainPeaksSummary | null;
  readonly selectedAnalysis: PointAnalysisResponse | null;
  readonly layerGrid: QuantizedLayerGrid | null;
}

export interface UrlSelectorInput {
  readonly layer: SoaringLayer;
  readonly day: number;
  readonly hour: number;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly basemapLayout: PersistedBasemapPrefs;
  readonly inspectorView: InspectorViewId;
  readonly inspectorDock: InspectorDockMode;
  readonly zoom: number;
  readonly selectedPoint: UrlPointTarget | null;
  readonly scenario: DemoScenario;
}

/**
 * Daylight scrubber is disabled ONLY on daily PFD when the Inspector is closed
 * or showing Meteogram-only view. Skew-T and Split views remain scrubbable.
 */
export function selectIsScrubberDisabled(state: ScrubberSelectorInput): boolean {
  return state.layer === 'pfd' && (!state.inspectorOpen || state.inspectorView === 'meteogram');
}

/**
 * Returns true when ensemble spread exceeds the domain thresholds
 * (PFD p90 - p10 > 150 km or Hcrit p90 - p10 > 600 m).
 */
export function selectIsHighSpread(state: HighSpreadSelectorInput): boolean {
  if (state.scenario === 'empty') return false;

  if (state.domainPeaks !== null) {
    if (
      state.domainPeaks.highSpread ||
      isHighSpread(state.domainPeaks.pfdSpreadMaxKm, state.domainPeaks.hcritSpreadMaxM)
    ) {
      return true;
    }
  }

  const analysis = state.selectedAnalysis;
  if (analysis !== null && analysis.inside_domain) {
    const pfdQuantiles = analysis.pfd_by_polar[state.polar];
    const pfdSpreadKm = pfdQuantiles ? Math.max(0, pfdQuantiles.p90 - pfdQuantiles.p10) : 0;

    let hcritSpreadM = 0;
    if (analysis.hcrit_p10_msl && analysis.hcrit_p90_msl) {
      const hourIdx = analysis.hours.indexOf(state.hour);
      if (
        hourIdx >= 0 &&
        hourIdx < analysis.hcrit_p10_msl.length &&
        hourIdx < analysis.hcrit_p90_msl.length
      ) {
        hcritSpreadM = Math.max(0, analysis.hcrit_p90_msl[hourIdx]! - analysis.hcrit_p10_msl[hourIdx]!);
      } else {
        const len = Math.min(analysis.hcrit_p10_msl.length, analysis.hcrit_p90_msl.length);
        for (let i = 0; i < len; i += 1) {
          hcritSpreadM = Math.max(hcritSpreadM, analysis.hcrit_p90_msl[i]! - analysis.hcrit_p10_msl[i]!);
        }
      }
    }

    if (isHighSpread(pfdSpreadKm, hcritSpreadM)) {
      return true;
    }
  }

  const grid = state.layerGrid;
  if (grid !== null && grid.stat === 'spread') {
    if (grid.layer === 'pfd' && isHighPfdSpread(grid.maxValue)) return true;
    if (grid.layer === 'hcrit' && isHighHcritSpread(grid.maxValue)) return true;
  }

  return false;
}

export function selectActiveModel(state: { readonly day: number }): ModelId {
  return modelForDay(state.day);
}

export function selectActiveModelInfo(state: {
  readonly day: number;
  readonly manifest: CycleManifest | null;
}): ModelCycleInfo | null {
  if (!state.manifest) return null;
  return state.manifest.models[modelForDay(state.day)];
}

export function selectForecastDate(state: {
  readonly day: number;
  readonly manifest: CycleManifest | null;
}): string | null {
  const modelInfo = selectActiveModelInfo(state);
  if (!modelInfo) return null;
  return formatForecastDate(modelInfo.init_time, state.day);
}

export function selectEffectiveBasemapBackend(state: {
  readonly basemapLayout: Pick<PersistedBasemapPrefs, 'backend'>;
  readonly env: Pick<Wf2Env, 'enableLiveTiles' | 'enableGmapsBasemap'>;
}): BasemapBackend {
  const requested = state.basemapLayout.backend;
  if (requested === 'gmaps') {
    return state.env.enableLiveTiles && state.env.enableGmapsBasemap ? 'gmaps' : 'offline-relief';
  }
  if (requested === 'osm') {
    return state.env.enableLiveTiles ? 'osm' : 'offline-relief';
  }
  return 'offline-relief';
}

export function selectUrlState(state: UrlSelectorInput): UrlState {
  return {
    layer: state.layer,
    day: state.day,
    hour: state.hour,
    stat: state.stat,
    polar: state.polar,
    basemap: state.basemapLayout.backend,
    view: state.inspectorView,
    dock: state.inspectorDock,
    z: state.zoom,
    pt: state.selectedPoint ?? DEFAULT_URL_POINT,
    scenario: state.scenario,
  };
}

export function selectEffectivePaneLayout(
  state: PaneLayoutSelectorState,
  metrics: WorkspaceViewportMetrics,
): EffectivePaneLayout {
  return computeEffectivePaneLayout({
    viewportWidth: metrics.viewportWidth,
    viewportHeight: metrics.viewportHeight,
    workspaceWidth: metrics.workspaceWidth,
    workspaceHeight: metrics.workspaceHeight,
    inspectorOpen: state.inspectorOpen,
    inspectorDock: state.inspectorDock,
    railWidthPx: state.railWidthPx,
    sideDockWidthPx: state.sideDockWidthPx,
    bottomDockHeightPx: state.bottomDockHeightPx,
    railCollapsed: state.railCollapsed,
  });
}
