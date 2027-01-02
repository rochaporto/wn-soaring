import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  DaylightScrubber,
  LayerRail,
  LayerRailExpandPill,
  MapLayoutPopover,
  SplitHandle,
  TopHeader,
} from './components/chrome';
import {
  DevScenarioHarness,
  RbacOverlay,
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
  NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX,
  selectEffectivePaneLayout,
  selectIsScrubberDisabled,
  useForecastStore,
  type PreferencesStorage,
} from './state';
import './styles/tokens.css';

const MAP_LAYOUT_POPOVER_ID = 'map-layout-popover';
const DEFAULT_HEADER_HEIGHT_PX = 48;

type ResizingAxis = 'col' | 'row' | null;

interface WorkspaceMetrics {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly workspaceWidth: number;
  readonly workspaceHeight: number;
}

interface StatusAnnouncement {
  readonly message: string;
  readonly seq: number;
}

function readViewportMetrics(): {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
} {
  if (typeof window === 'undefined') {
    return { viewportWidth: 1280, viewportHeight: 800 };
  }
  const viewportWidth =
    typeof window.innerWidth === 'number' &&
    Number.isFinite(window.innerWidth) &&
    window.innerWidth > 0
      ? Math.round(window.innerWidth)
      : 1280;
  const viewportHeight =
    typeof window.innerHeight === 'number' &&
    Number.isFinite(window.innerHeight) &&
    window.innerHeight > 0
      ? Math.round(window.innerHeight)
      : 800;
  return { viewportWidth, viewportHeight };
}

function computeFallbackWorkspaceMetrics(
  viewportWidth: number,
  viewportHeight: number,
): WorkspaceMetrics {
  return {
    viewportWidth,
    viewportHeight,
    workspaceWidth: viewportWidth,
    workspaceHeight: Math.max(0, viewportHeight - DEFAULT_HEADER_HEIGHT_PX),
  };
}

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

.wf2-app-shell .wf2-rbac-dialog {
  position: fixed;
  inset: 0;
}

.wf2-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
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
  const [resizingAxis, setResizingAxis] = useState<ResizingAxis>(null);
  const [announcement, setAnnouncement] = useState<StatusAnnouncement>({
    message: '',
    seq: 0,
  });
  const [workspaceMetrics, setWorkspaceMetrics] = useState<WorkspaceMetrics>(() => {
    const vp = readViewportMetrics();
    return computeFallbackWorkspaceMetrics(vp.viewportWidth, vp.viewportHeight);
  });

  const workspaceRef = useRef<HTMLElement | null>(null);
  const pendingRailFocusRef = useRef<'expand' | 'collapse' | null>(null);

  const announce = useCallback((message: string) => {
    setAnnouncement((prev) => ({ message, seq: prev.seq + 1 }));
  }, []);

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

  // Measure live .wf2-workspace bounds via ResizeObserver + window resize fallback.
  useEffect(() => {
    const updateMetrics = (observedWidth?: number, observedHeight?: number) => {
      const vp = readViewportMetrics();
      const el = workspaceRef.current;
      let nextWsW = observedWidth;
      let nextWsH = observedHeight;

      if (
        (nextWsW === undefined || nextWsW <= 0 || nextWsH === undefined || nextWsH <= 0) &&
        el &&
        typeof el.getBoundingClientRect === 'function'
      ) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          nextWsW = rect.width;
          nextWsH = rect.height;
        }
      }

      const wsW =
        nextWsW !== undefined && Number.isFinite(nextWsW) && nextWsW > 0
          ? Math.round(nextWsW)
          : vp.viewportWidth;
      const wsH =
        nextWsH !== undefined && Number.isFinite(nextWsH) && nextWsH > 0
          ? Math.round(nextWsH)
          : Math.max(0, vp.viewportHeight - DEFAULT_HEADER_HEIGHT_PX);

      setWorkspaceMetrics((prev) =>
        prev.viewportWidth === vp.viewportWidth &&
        prev.viewportHeight === vp.viewportHeight &&
        prev.workspaceWidth === wsW &&
        prev.workspaceHeight === wsH
          ? prev
          : {
              viewportWidth: vp.viewportWidth,
              viewportHeight: vp.viewportHeight,
              workspaceWidth: wsW,
              workspaceHeight: wsH,
            },
      );
    };

    updateMetrics();

    let observer: ResizeObserver | null = null;
    const el = workspaceRef.current;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        updateMetrics(entry.contentRect.width, entry.contentRect.height);
      });
      observer.observe(el);
    }

    const handleWindowResize = () => {
      updateMetrics();
    };
    window.addEventListener('resize', handleWindowResize);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', handleWindowResize);
    };
  }, []);

  const layout = useMemo(
    () =>
      selectEffectivePaneLayout(
        {
          inspectorOpen: state.inspectorOpen,
          inspectorDock: state.inspectorDock,
          railWidthPx: state.railWidthPx,
          sideDockWidthPx: state.sideDockWidthPx,
          bottomDockHeightPx: state.bottomDockHeightPx,
          railCollapsed: state.railCollapsed,
        },
        workspaceMetrics,
      ),
    [
      state.inspectorOpen,
      state.inspectorDock,
      state.railWidthPx,
      state.sideDockWidthPx,
      state.bottomDockHeightPx,
      state.railCollapsed,
      workspaceMetrics,
    ],
  );

  const isRailCollapsedDesktop = !layout.isMobile && layout.effectiveRailCollapsed;
  const activeResizingAxis: ResizingAxis =
    layout.isMobile || rbacActive ? null : resizingAxis;
  const showRailSplitter = !layout.isMobile && !layout.effectiveRailCollapsed;
  const showDockSplitter = !layout.isMobile && state.inspectorOpen;
  const isSideDock = state.inspectorDock === 'side';

  // Close floating MapLayoutPopover if the RBAC gate activates.
  useEffect(() => {
    if (rbacActive && mapLayoutOpen) {
      setMapLayoutOpen(false);
    }
  }, [rbacActive, mapLayoutOpen]);

  // Clear any active drag-resize lock when switching to mobile or when RBAC activates.
  useEffect(() => {
    if ((layout.isMobile || rbacActive) && resizingAxis !== null) {
      setResizingAxis(null);
    }
  }, [layout.isMobile, rbacActive, resizingAxis]);

  // Dismiss MapLayoutPopover on outside pointer interaction without double-toggling its trigger.
  useEffect(() => {
    if (!mapLayoutOpen) return;

    const handlePointerDownOutside = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      const popoverEl = document.getElementById(MAP_LAYOUT_POPOVER_ID);
      if (popoverEl && popoverEl.contains(target)) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest(`[aria-controls="${MAP_LAYOUT_POPOVER_ID}"]`) !== null
      ) {
        return;
      }
      setMapLayoutOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDownOutside);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutside);
    };
  }, [mapLayoutOpen]);

  // Restore keyboard focus across LayerRail collapse/expand transitions.
  useEffect(() => {
    if (rbacActive) {
      pendingRailFocusRef.current = null;
      return;
    }
    const target = pendingRailFocusRef.current;
    if (!target) return;

    if (target === 'expand' && isRailCollapsedDesktop) {
      pendingRailFocusRef.current = null;
      const expandBtn = workspaceRef.current?.querySelector<HTMLButtonElement>(
        '[data-testid="layer-rail-expand-btn"]',
      );
      expandBtn?.focus();
    } else if (target === 'collapse' && !isRailCollapsedDesktop) {
      pendingRailFocusRef.current = null;
      const collapseBtn = workspaceRef.current?.querySelector<HTMLButtonElement>(
        '[data-testid="layer-rail-collapse-btn"]',
      );
      collapseBtn?.focus();
    }
  }, [isRailCollapsedDesktop, rbacActive]);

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
  // Respects e.defaultPrevented so focused SplitHandles, MeteogramSvg (ArrowLeft/ArrowRight),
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

  const handleColDragStart = useCallback(() => {
    setResizingAxis('col');
    setMapLayoutOpen(false);
  }, []);

  const handleRowDragStart = useCallback(() => {
    setResizingAxis('row');
    setMapLayoutOpen(false);
  }, []);

  const handleDragEnd = useCallback(() => {
    setResizingAxis(null);
  }, []);

  const handleResetRail = useCallback(() => {
    actions.resetPaneSize('rail');
    announce('Reset layer rail width to default.');
  }, [actions, announce]);

  const handleResetDock = useCallback(() => {
    if (stateRef.current.inspectorDock === 'side') {
      actions.resetPaneSize('sideDock');
      announce('Reset inspector width to default.');
    } else {
      actions.resetPaneSize('bottomDock');
      announce('Reset inspector height to default.');
    }
  }, [actions, announce]);

  const handleToggleRailCollapse = useCallback(() => {
    actions.setRailCollapsed(true);
    announce('Layer rail collapsed.');
    pendingRailFocusRef.current = 'expand';
  }, [actions, announce]);

  const handleExpandRail = useCallback(() => {
    const needsCloseInspector =
      layout.railAutoCollapsed ||
      (state.inspectorOpen &&
        state.inspectorDock === 'side' &&
        workspaceMetrics.workspaceWidth < NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX);

    if (needsCloseInspector) {
      actions.setInspectorOpen(false);
      actions.setRailCollapsed(false);
      announce('Layer rail expanded and inspector closed to keep map readable.');
    } else {
      actions.setRailCollapsed(false);
      announce('Layer rail expanded.');
    }
    pendingRailFocusRef.current = 'collapse';
  }, [
    actions,
    announce,
    layout.railAutoCollapsed,
    state.inspectorDock,
    state.inspectorOpen,
    workspaceMetrics.workspaceWidth,
  ]);

  const workspaceStyle = useMemo<CSSProperties | undefined>(() => {
    if (layout.isMobile) return undefined;
    return {
      '--rail-width': `${layout.railWidthPx}px`,
      '--dock-width': `${layout.sideDockWidthPx}px`,
      '--dock-height': `${layout.bottomDockHeightPx}px`,
    } as CSSProperties;
  }, [
    layout.isMobile,
    layout.railWidthPx,
    layout.sideDockWidthPx,
    layout.bottomDockHeightPx,
  ]);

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
      <main
        ref={workspaceRef}
        className="wf2-workspace"
        data-testid="wf2-workspace"
        style={workspaceStyle}
        data-rail-collapsed={isRailCollapsedDesktop ? 'true' : undefined}
        data-resizing={activeResizingAxis ?? undefined}
        inert={rbacActive || undefined}
        aria-hidden={rbacActive ? 'true' : undefined}
      >
        <LayerRail
          collapsed={isRailCollapsedDesktop}
          onToggleCollapse={layout.isMobile ? undefined : handleToggleRailCollapse}
          disableCollapseControls={rbacActive}
        />
        {showRailSplitter && (
          <SplitHandle
            orientation="vertical"
            deltaSign={1}
            value={layout.railWidthPx}
            min={layout.railBounds.min}
            max={layout.railBounds.max}
            label="Resize layer rail (double-click to reset)"
            disabled={rbacActive}
            testId="split-handle-rail"
            onChange={actions.setRailWidthPx}
            onReset={handleResetRail}
            onDragStart={handleColDragStart}
            onDragEnd={handleDragEnd}
          />
        )}
        <div
          className="wf2-stage-column"
          data-dock={state.inspectorDock}
          data-testid="wf2-stage-column"
        >
          <div className="wf2-map-pane" data-testid="wf2-map-pane">
            <IsoContourMapStage
              basemapProvider={basemapResolution.provider}
              isResizing={activeResizingAxis !== null}
              railCollapsed={isRailCollapsedDesktop}
            />
            {isRailCollapsedDesktop && (
              <LayerRailExpandPill
                onExpand={handleExpandRail}
                disabled={rbacActive}
                ariaLabel="Expand layers panel"
              />
            )}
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
            {!rbacActive && <StateOverlays placement="overlays" />}
          </div>
          {showDockSplitter && (
            <SplitHandle
              key={state.inspectorDock}
              orientation={isSideDock ? 'vertical' : 'horizontal'}
              deltaSign={-1}
              value={isSideDock ? layout.sideDockWidthPx : layout.bottomDockHeightPx}
              min={isSideDock ? layout.sideDockBounds.min : layout.bottomDockBounds.min}
              max={isSideDock ? layout.sideDockBounds.max : layout.bottomDockBounds.max}
              label="Resize point inspector (double-click to reset)"
              disabled={rbacActive}
              testId="split-handle-dock"
              onChange={isSideDock ? actions.setSideDockWidthPx : actions.setBottomDockHeightPx}
              onReset={handleResetDock}
              onDragStart={isSideDock ? handleColDragStart : handleRowDragStart}
              onDragEnd={handleDragEnd}
            />
          )}
          <InspectorDock registry={registry} />
        </div>
      </main>
      {rbacActive && <RbacOverlay />}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="wf2-sr-only"
        data-testid="workspace-layout-status"
      >
        {announcement.message ? <span key={announcement.seq}>{announcement.message}</span> : null}
      </div>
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
