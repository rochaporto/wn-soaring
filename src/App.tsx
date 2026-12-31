import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DaylightScrubber,
  LayerRail,
  MapLayoutPopover,
  TopHeader,
} from './components/chrome';
import {
  DevScenarioHarness,
  resolveUiStateVisibility,
  StateOverlays,
} from './components/states';
import { readWf2Env, type Wf2Env } from './contracts/env';
import type { ForecastDataClient } from './contracts/forecast';
import type { InspectorViewRegistry } from './contracts/inspector';
import { createForecastDataClient } from './data/client';
import { DOMAIN_CENTER } from './domain/geo';
import {
  createInspectorViewRegistry,
  DEFAULT_UPCOMING_VIEW_SLOTS,
  InspectorDock,
} from './inspector/dock';
import { meteogramViewSpec } from './inspector/meteogram';
import { skewtViewSpec } from './inspector/skewt';
import { createBasemapProvider } from './map/basemap';
import { clampZoom, DEFAULT_MAP_ZOOM, ZOOM_BUTTON_STEP } from './map/renderer';
import { IsoContourMapStage } from './map/stage';
import {
  ForecastStoreProvider,
  selectIsScrubberDisabled,
  useForecastStore,
  type PreferencesStorage,
} from './state';
import './styles/tokens.css';

const MAP_LAYOUT_POPOVER_ID = 'map-layout-popover';

const APP_SHELL_STYLES = `
.wf2-app-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: var(--shell-min-height, 640px);
  width: 100%;
  background: var(--bg-canvas);
  color: var(--fg-primary);
  overflow: hidden;
}

.wf2-workspace {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: row;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.wf2-stage-column {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: row;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.wf2-stage-column[data-dock="bottom"] {
  flex-direction: column;
}

.wf2-map-pane {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.wn-scrubber-bar.wf2-scrubber-dock {
  position: absolute;
  bottom: 6px;
  left: 12px;
  right: 12px;
  padding: 5px 10px;
  z-index: var(--z-scrubber, 16);
}

.wn-scrubber-bar.wf2-scrubber-dock .wn-scrubber-main {
  gap: 2px;
}

.wn-map-layout-popover.wf2-map-layout-anchor {
  position: absolute;
  top: 12px;
  right: 176px;
  max-height: calc(100% - 24px);
  overflow-y: auto;
}

.wf2-app-shell .wf2-rbac-dialog {
  position: fixed;
  inset: 0;
}

@media (max-width: 1024px) {
  .wn-map-layout-popover.wf2-map-layout-anchor {
    right: 158px;
    width: min(268px, calc(100% - 170px));
  }
}

@media (max-width: 720px) {
  .wf2-app-shell {
    height: auto;
    min-height: 100vh;
    overflow-x: clip;
    overflow-y: visible;
  }

  .wf2-workspace {
    flex-direction: column;
    overflow: visible;
  }

  .wf2-stage-column,
  .wf2-stage-column[data-dock="bottom"] {
    flex-direction: column;
    overflow: visible;
  }

  .wf2-map-pane {
    flex: none;
    overflow: visible;
  }

  .wf2-map-pane > .wf2-map-stage {
    height: var(--map-mobile-height, 430px);
    flex: none;
  }

  .wn-scrubber-bar.wf2-scrubber-dock {
    position: static;
    margin: 8px 10px;
    padding: 8px 12px;
  }

  .wf2-map-stage .wf2-legend-card {
    right: 64px !important;
  }

  .wn-map-layout-popover.wf2-map-layout-anchor {
    top: 8px;
    right: 12px;
    width: min(300px, calc(100% - 24px));
    max-height: calc(var(--map-mobile-height, 430px) - 16px);
  }

  .wn-layer-stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 6px;
  }
}
`;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return target.closest('[contenteditable="true"]') !== null;
}

export function createDefaultInspectorRegistry(): InspectorViewRegistry {
  return createInspectorViewRegistry(
    [meteogramViewSpec, skewtViewSpec],
    DEFAULT_UPCOMING_VIEW_SLOTS,
  );
}

export interface Wf2WorkspaceProps {
  readonly inspectorRegistry?: InspectorViewRegistry;
}

export function Wf2Workspace({ inspectorRegistry }: Wf2WorkspaceProps) {
  const { state, actions } = useForecastStore();
  const [mapLayoutOpen, setMapLayoutOpen] = useState(false);

  const registry = useMemo(
    () => inspectorRegistry ?? createDefaultInspectorRegistry(),
    [inspectorRegistry],
  );

  // Project strictly the validated BasemapLayoutConfig subset (omitting cvdSafe)
  // and memoize by backend/style/env so OfflineReliefBasemapProvider keeps its offscreen cache.
  const basemapResolution = useMemo(
    () =>
      createBasemapProvider(
        {
          backend: state.basemapLayout.backend,
          style: state.basemapLayout.style,
        },
        state.env,
      ),
    [
      state.basemapLayout.backend,
      state.basemapLayout.style,
      state.env,
    ],
  );

  const rbacActive = resolveUiStateVisibility(state).showRbacOverlay;
  const scrubberDisabled = selectIsScrubberDisabled(state);

  // Close floating MapLayoutPopover if the RBAC gate activates.
  useEffect(() => {
    if (rbacActive && mapLayoutOpen) {
      setMapLayoutOpen(false);
    }
  }, [rbacActive, mapLayoutOpen]);

  const stateRef = useRef(state);
  stateRef.current = state;

  const mapLayoutOpenRef = useRef(mapLayoutOpen);
  mapLayoutOpenRef.current = mapLayoutOpen;

  const rbacActiveRef = useRef(rbacActive);
  rbacActiveRef.current = rbacActive;

  const scrubberDisabledRef = useRef(scrubberDisabled);
  scrubberDisabledRef.current = scrubberDisabled;

  // Capture-phase Escape coordinator:
  // - Blocks Escape completely while RBAC is active (so InspectorDock behind it stays untouched).
  // - Closes ONLY MapLayoutPopover when open (preventing InspectorDock from closing simultaneously).
  // - Otherwise passes Escape through untouched so InspectorDock preserves its moreOpen-then-dock order.
  useEffect(() => {
    const handleCaptureEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (rbacActiveRef.current) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (mapLayoutOpenRef.current) {
        e.preventDefault();
        e.stopPropagation();
        setMapLayoutOpen(false);
      }
    };

    window.addEventListener('keydown', handleCaptureEscape, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleCaptureEscape, { capture: true });
    };
  }, []);

  // Single-owner bubble-phase global keyboard shortcut dispatcher.
  // Respects e.defaultPrevented so focused MeteogramSvg (ArrowLeft/ArrowRight)
  // and focused IsoContourMapStage (+/-/0) never double-fire.
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        rbacActiveRef.current
      ) {
        return;
      }
      if (isEditableKeyboardTarget(e.target)) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        if (!scrubberDisabledRef.current) {
          e.preventDefault();
          actions.stepHour(-1);
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        if (!scrubberDisabledRef.current) {
          e.preventDefault();
          actions.stepHour(1);
        }
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        actions.setViewport({
          zoom: clampZoom(stateRef.current.zoom + ZOOM_BUTTON_STEP),
        });
        return;
      }

      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        actions.setViewport({
          zoom: clampZoom(stateRef.current.zoom - ZOOM_BUTTON_STEP),
        });
        return;
      }

      if (e.key === '0') {
        e.preventDefault();
        actions.setViewport({
          zoom: DEFAULT_MAP_ZOOM,
          centerLat: DOMAIN_CENTER.lat,
          centerLng: DOMAIN_CENTER.lng,
        });
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [actions]);

  const handleToggleMapLayout = useCallback(() => {
    setMapLayoutOpen((prev) => !prev);
  }, []);

  const handleCloseMapLayout = useCallback(() => {
    setMapLayoutOpen(false);
  }, []);

  return (
    <div className="wf2-app-shell" data-testid="wf2-app-shell">
      <style>{APP_SHELL_STYLES}</style>
      <DevScenarioHarness />
      <TopHeader
        mapLayoutOpen={mapLayoutOpen}
        onToggleMapLayout={handleToggleMapLayout}
        mapLayoutPopoverId={MAP_LAYOUT_POPOVER_ID}
      />
      <StateOverlays placement="banners" />
      <main className="wf2-workspace">
        <LayerRail />
        <div
          className="wf2-stage-column"
          data-dock={state.inspectorDock}
          data-testid="wf2-stage-column"
        >
          <div className="wf2-map-pane" data-testid="wf2-map-pane">
            <IsoContourMapStage basemapProvider={basemapResolution.provider} />
            <DaylightScrubber
              enableKeyboardShortcuts={false}
              className="wf2-scrubber-dock"
            />
            <MapLayoutPopover
              open={mapLayoutOpen}
              onClose={handleCloseMapLayout}
              id={MAP_LAYOUT_POPOVER_ID}
              className="wf2-map-layout-anchor"
            />
            <StateOverlays placement="overlays" />
          </div>
          <InspectorDock registry={registry} />
        </div>
      </main>
    </div>
  );
}

export interface AppProps {
  readonly env?: Wf2Env;
  readonly client?: ForecastDataClient;
  readonly initialSearch?: string;
  readonly storage?: PreferencesStorage;
  readonly syncUrl?: boolean;
  readonly inspectorRegistry?: InspectorViewRegistry;
}

export function App({
  env,
  client,
  initialSearch,
  storage,
  syncUrl = true,
  inspectorRegistry,
}: AppProps = {}) {
  const resolvedEnv = useMemo(
    () =>
      env ??
      readWf2Env(
        (import.meta.env as Readonly<Record<string, unknown>> | undefined) ?? {},
      ),
    [env],
  );

  const resolvedClient = useMemo(
    () => client ?? createForecastDataClient(resolvedEnv),
    [client, resolvedEnv],
  );

  return (
    <ForecastStoreProvider
      client={resolvedClient}
      env={resolvedEnv}
      initialSearch={initialSearch}
      storage={storage}
      syncUrl={syncUrl}
    >
      <Wf2Workspace inspectorRegistry={inspectorRegistry} />
    </ForecastStoreProvider>
  );
}

export default App;
