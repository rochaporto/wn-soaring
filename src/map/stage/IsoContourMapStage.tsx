import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { BasemapProvider, BasemapStyle, ViewportState } from '../../contracts/basemap';
import {
  CANONICAL_AIRFIELDS,
  DOMAIN_BOUNDS,
  DOMAIN_CENTER,
} from '../../domain/geo';
import { MAP_MIN_HEIGHT_PX, selectActiveModel, useForecastStore } from '../../state';
import {
  createIsoContourRenderer,
  normalizeOverlayOpacity,
  SETTLE_DELAY_MS,
  shouldUseMultiplyBlend,
  type IsoContourRenderer,
} from '../renderer/isoContourRenderer';
import {
  computeViewportMetrics,
  computeVisibleTiles,
  DEFAULT_MAP_ZOOM,
  latLngToScreen,
  panViewportByPixels,
  screenToLatLng,
  toViewportState,
  ZOOM_BUTTON_STEP,
  zoomViewportAtCursor,
  type ViewportMetrics,
} from '../renderer/viewportMath';
import { computeHudLayout } from './hudLayout';
import { MapAttributionFooter } from './MapAttributionFooter';
import { MapHoverReadout } from './MapHoverReadout';
import { MapLegend } from './MapLegend';
import { MapZoomControls } from './MapZoomControls';
import './MapStage.css';

export interface IsoContourMapStageProps {
  readonly basemapProvider: BasemapProvider;
  readonly className?: string;
  readonly settleDelayMs?: number;
  readonly defaultWidth?: number;
  readonly defaultHeight?: number;
  readonly isResizing?: boolean;
  readonly railCollapsed?: boolean;
}

const REFERENCE_CITIES: readonly { readonly name: string; readonly lat: number; readonly lng: number }[] = [
  { name: 'Zurich', lat: 47.37, lng: 8.54 },
  { name: 'Bern', lat: 46.95, lng: 7.45 },
  { name: 'Geneva', lat: 46.2, lng: 6.14 },
  { name: 'Basel', lat: 47.56, lng: 7.59 },
  { name: 'Munich', lat: 48.14, lng: 11.58 },
  { name: 'Innsbruck', lat: 47.26, lng: 11.4 },
  { name: 'Milan', lat: 45.46, lng: 9.19 },
  { name: 'Bolzano', lat: 46.5, lng: 11.35 },
];

const DRAG_THRESHOLD_PX = 4;
const WHEEL_ZOOM_SENSITIVITY = 0.0025;
const MAX_WHEEL_DELTA_Z = 0.6;
const RESIZE_SETTLE_DELAY_MS = 60;
const LEGEND_COMPACT_HEIGHT_THRESHOLD_PX = 236;

interface DragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
}

interface ViewportCoords {
  readonly zoom: number;
  readonly centerLat: number;
  readonly centerLng: number;
}

function viewportCoordsMatch(a: ViewportCoords, b: ViewportCoords): boolean {
  return (
    Math.abs(a.zoom - b.zoom) < 1e-5 &&
    Math.abs(a.centerLat - b.centerLat) < 1e-5 &&
    Math.abs(a.centerLng - b.centerLng) < 1e-5
  );
}

function getSafe2DContext(canvas: HTMLCanvasElement | null): CanvasRenderingContext2D | null {
  if (!canvas) return null;
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

export function IsoContourMapStage({
  basemapProvider,
  className,
  settleDelayMs = SETTLE_DELAY_MS,
  defaultWidth = 960,
  defaultHeight = 640,
  isResizing = false,
  railCollapsed = false,
}: IsoContourMapStageProps) {
  const { state, actions } = useForecastStore();

  const stageRef = useRef<HTMLElement | null>(null);
  const interactionSurfaceRef = useRef<HTMLDivElement | null>(null);
  const basemapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const vectorLayerRef = useRef<SVGSVGElement | null>(null);
  const markersLayerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<IsoContourRenderer | null>(null);
  const isInteractingRef = useRef<boolean>(false);
  const isResizingRef = useRef<boolean>(isResizing);
  const wasResizingRef = useRef<boolean>(isResizing);
  const resizePendingSettleRef = useRef<boolean>(false);
  const lastDrawnMetricsRef = useRef<ViewportMetrics | null>(null);
  const dragRef = useRef<DragSession | null>(null);

  const [stageSize, setStageSize] = useState<{ readonly width: number; readonly height: number }>(() => ({
    width: Math.max(320, defaultWidth),
    height: Math.max(MAP_MIN_HEIGHT_PX, defaultHeight),
  }));
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // Track stage container size via ResizeObserver when available.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const applySize = (rawW: number, rawH: number) => {
      if (rawW > 0 && rawH > 0) {
        const nextW = Math.round(rawW);
        const nextH = Math.round(rawH);
        setStageSize((prev) =>
          prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
        );
      }
    };

    const measure = (entries?: readonly ResizeObserverEntry[]) => {
      const contentRect = entries?.[0]?.contentRect;
      if (contentRect && contentRect.width > 0 && contentRect.height > 0) {
        applySize(contentRect.width, contentRect.height);
        return;
      }
      const rect = el.getBoundingClientRect();
      applySize(rect.width, rect.height);
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => measure(entries));
      observer.observe(el);
      return () => observer.disconnect();
    }

    if (typeof window !== 'undefined') {
      const handleWindowResize = () => measure();
      window.addEventListener('resize', handleWindowResize);
      return () => window.removeEventListener('resize', handleWindowResize);
    }
    return undefined;
  }, []);

  const activeBounds = state.layerGrid?.bounds ?? DOMAIN_BOUNDS;

  const effectiveStyle: BasemapStyle = useMemo(() => {
    if (basemapProvider.supportedStyles.includes(state.basemapLayout.style)) {
      return state.basemapLayout.style;
    }
    return basemapProvider.supportedStyles[0] ?? 'terrain';
  }, [basemapProvider.supportedStyles, state.basemapLayout.style]);

  const metrics: ViewportMetrics = useMemo(
    () =>
      computeViewportMetrics(
        {
          centerLat: state.centerLat,
          centerLng: state.centerLng,
          zoom: state.zoom,
          width: stageSize.width,
          height: stageSize.height,
        },
        activeBounds,
      ),
    [state.centerLat, state.centerLng, state.zoom, stageSize.width, stageSize.height, activeBounds],
  );

  const renderedMetricsRef = useRef<ViewportMetrics>(metrics);
  renderedMetricsRef.current = metrics;

  const metricsRef = useRef<ViewportMetrics>(metrics);
  if (!isInteractingRef.current) {
    metricsRef.current = metrics;
  } else if (
    metricsRef.current.width !== metrics.width ||
    metricsRef.current.height !== metrics.height
  ) {
    // Preserve the live interactive geographic center & zoom when container dimensions change mid-pan/zoom.
    metricsRef.current = computeViewportMetrics(
      {
        centerLat: metricsRef.current.centerLat,
        centerLng: metricsRef.current.centerLng,
        zoom: metricsRef.current.zoom,
        width: metrics.width,
        height: metrics.height,
      },
      activeBounds,
    );
  }

  const lastStoreViewportRef = useRef<ViewportCoords>({
    zoom: state.zoom,
    centerLat: state.centerLat,
    centerLng: state.centerLng,
  });
  const stageCommittedViewportRef = useRef<ViewportCoords | null>(null);

  const lastRenderDepsRef = useRef<{
    readonly basemapProvider: BasemapProvider;
    readonly effectiveStyle: BasemapStyle;
    readonly theme: string;
    readonly layerGrid: unknown;
    readonly terrainGrid: unknown;
    readonly cvdSafe: boolean;
    readonly scenario: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;

  const effectiveStyleRef = useRef(effectiveStyle);
  effectiveStyleRef.current = effectiveStyle;

  const basemapProviderRef = useRef(basemapProvider);
  basemapProviderRef.current = basemapProvider;

  const hudLayout = useMemo(
    () =>
      computeHudLayout({
        stageWidth: stageSize.width,
        stageHeight: stageSize.height,
        inspectorOpen: state.inspectorOpen,
        inspectorDock: state.inspectorDock,
        railCollapsed,
      }),
    [stageSize.width, stageSize.height, state.inspectorOpen, state.inspectorDock, railCollapsed],
  );

  const stageStyle = useMemo<CSSProperties | undefined>(() => {
    if (hudLayout.legendHeightPx >= LEGEND_COMPACT_HEIGHT_THRESHOLD_PX) {
      return undefined;
    }
    return {
      '--wf4-legend-max-height': `${hudLayout.legendHeightPx}px`,
    } as CSSProperties;
  }, [hudLayout.legendHeightPx]);

  const drawCanvases = useCallback((targetMetrics: ViewportMetrics, interactive: boolean) => {
    const renderer = rendererRef.current;
    if (!renderer) return;

    const current = stateRef.current;
    const provider = basemapProviderRef.current;
    const style = effectiveStyleRef.current;
    const w = Math.max(1, Math.round(targetMetrics.width));
    const h = Math.max(1, Math.round(targetMetrics.height));

    const basemapCanvas = basemapCanvasRef.current;
    if (basemapCanvas) {
      if (basemapCanvas.width !== w || basemapCanvas.height !== h) {
        basemapCanvas.width = w;
        basemapCanvas.height = h;
      }
      const basemapCtx = getSafe2DContext(basemapCanvas);
      if (basemapCtx && typeof provider.render === 'function') {
        basemapCtx.clearRect(0, 0, w, h);
        provider.render(basemapCtx, toViewportState(targetMetrics), style, current.theme);
      }
    }

    const overlayCanvas = overlayCanvasRef.current;
    if (overlayCanvas) {
      if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
        overlayCanvas.width = w;
        overlayCanvas.height = h;
      }
      const overlayCtx = getSafe2DContext(overlayCanvas);
      if (overlayCtx) {
        renderer.renderFrame(overlayCtx, current.layerGrid, targetMetrics, {
          interactive,
          cvd: current.basemapLayout.cvdSafe,
          terrainGrid: current.terrainGrid,
          isEmptyScenario: current.scenario === 'empty',
        });
      }
    }
  }, []);

  // Own IsoContourRenderer lifecycle in useEffect so React.StrictMode mount -> cleanup -> remount
  // creates a fresh renderer, disposes + clears the ref on cleanup, and redraws on mount/remount.
  useEffect(() => {
    const renderer = rendererRef.current ?? createIsoContourRenderer();
    rendererRef.current = renderer;
    lastDrawnMetricsRef.current = null;
    const interactive = isInteractingRef.current || isResizingRef.current;
    if (isResizingRef.current) {
      resizePendingSettleRef.current = true;
    }
    drawCanvases(metricsRef.current, interactive);
    return () => {
      renderer.dispose();
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
      resizePendingSettleRef.current = false;
      lastDrawnMetricsRef.current = null;
    };
  }, [drawCanvases]);

  const applyOverlayTransform = useCallback((base: ViewportMetrics, live: ViewportMetrics) => {
    const scale = base.mosaicWidth > 0 ? live.mosaicWidth / base.mosaicWidth : 1;
    const tx = live.mosaicLeft - base.mosaicLeft * scale;
    const ty = live.mosaicTop - base.mosaicTop * scale;
    const isIdentity =
      Math.abs(scale - 1) < 1e-4 &&
      Math.abs(tx) < 0.05 &&
      Math.abs(ty) < 0.05;
    const transform = isIdentity
      ? ''
      : Math.abs(scale - 1) < 1e-4
        ? `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`
        : `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(6)})`;

    if (vectorLayerRef.current) {
      vectorLayerRef.current.style.transformOrigin = '0 0';
      vectorLayerRef.current.style.transform = transform;
    }
    if (markersLayerRef.current) {
      markersLayerRef.current.style.transformOrigin = '0 0';
      markersLayerRef.current.style.transform = transform;
    }
  }, []);

  const syncZoomPill = useCallback((zoom: number) => {
    const pillEl = stageRef.current?.querySelector('[data-testid="zoom-level-pill"]');
    if (!pillEl) return;
    const formatted = zoom.toFixed(1);
    const last = pillEl.lastChild;
    if (last && last.nodeType === 3 && pillEl.childNodes.length >= 2) {
      last.nodeValue = formatted;
    } else {
      pillEl.textContent = `z${formatted}`;
    }
  }, []);

  const commitStoreViewport = useCallback(
    (target: ViewportMetrics) => {
      const nextCoords: ViewportCoords = {
        zoom: target.zoom,
        centerLat: target.centerLat,
        centerLng: target.centerLng,
      };
      stageCommittedViewportRef.current = nextCoords;
      actions.setViewport(nextCoords);
    },
    [actions],
  );

  const effectiveResizeSettleMs = Math.min(settleDelayMs, RESIZE_SETTLE_DELAY_MS);

  const scheduleResizeSettle = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    resizePendingSettleRef.current = true;
    renderer.scheduleSettle(() => {
      if (isResizingRef.current || isInteractingRef.current) {
        return;
      }
      resizePendingSettleRef.current = false;
      const settled = metricsRef.current;
      lastDrawnMetricsRef.current = settled;
      applyOverlayTransform(renderedMetricsRef.current, settled);
      syncZoomPill(settled.zoom);
      drawCanvases(settled, false);
    }, effectiveResizeSettleMs);
  }, [applyOverlayTransform, drawCanvases, effectiveResizeSettleMs, syncZoomPill]);

  // Re-render canvases when grid, viewport, theme, style, CVD, provider, size, or resize state changes.
  useEffect(() => {
    const currentStoreViewport: ViewportCoords = {
      zoom: state.zoom,
      centerLat: state.centerLat,
      centerLng: state.centerLng,
    };
    const storeViewportChanged = !viewportCoordsMatch(
      lastStoreViewportRef.current,
      currentStoreViewport,
    );
    lastStoreViewportRef.current = currentStoreViewport;

    let isExternalViewportChange = false;
    if (storeViewportChanged) {
      const pending = stageCommittedViewportRef.current;
      if (pending !== null && viewportCoordsMatch(pending, currentStoreViewport)) {
        stageCommittedViewportRef.current = null;
      } else {
        stageCommittedViewportRef.current = null;
        isExternalViewportChange = true;
      }
    }

    const prevDeps = lastRenderDepsRef.current;
    const sizeChanged =
      prevDeps !== null &&
      (prevDeps.width !== metrics.width || prevDeps.height !== metrics.height);
    const contentChanged =
      prevDeps === null ||
      prevDeps.basemapProvider !== basemapProvider ||
      prevDeps.effectiveStyle !== effectiveStyle ||
      prevDeps.theme !== state.theme ||
      prevDeps.layerGrid !== state.layerGrid ||
      prevDeps.terrainGrid !== state.terrainGrid ||
      prevDeps.cvdSafe !== state.basemapLayout.cvdSafe ||
      prevDeps.scenario !== state.scenario;
    const nonViewportUnchanged = !contentChanged && !sizeChanged;

    const wasResizing = wasResizingRef.current;
    isResizingRef.current = isResizing;
    wasResizingRef.current = isResizing;

    lastRenderDepsRef.current = {
      basemapProvider,
      effectiveStyle,
      theme: state.theme,
      layerGrid: state.layerGrid,
      terrainGrid: state.terrainGrid,
      cvdSafe: state.basemapLayout.cvdSafe,
      scenario: state.scenario,
      width: metrics.width,
      height: metrics.height,
    };

    // External viewport updates (e.g., global 0/+/- shortcuts or Recenter on Alps) are
    // authoritative: cancel any pending stage settle, clear interactive transforms, and redraw.
    if (isExternalViewportChange) {
      rendererRef.current?.cancelPendingSettle();
      isInteractingRef.current = false;
      dragRef.current = null;
      setIsDragging(false);
      metricsRef.current = metrics;
      lastDrawnMetricsRef.current = metrics;
      applyOverlayTransform(metrics, metrics);
      syncZoomPill(metrics.zoom);
      if (isResizing) {
        resizePendingSettleRef.current = true;
        drawCanvases(metrics, true);
      } else {
        resizePendingSettleRef.current = false;
        drawCanvases(metrics, false);
      }
      return;
    }

    // While splitter drag-resizing is active: cancel any pending Stage 2 settle and
    // paint exclusively via Stage 1 cached texture blits so dragging stays at 60 FPS.
    if (isResizing) {
      rendererRef.current?.cancelPendingSettle();
      if (isInteractingRef.current && dragRef.current === null) {
        // A pending wheel/button zoom settle was cancelled by splitter drag start;
        // commit its live viewport now so drag-end settle cannot remain blocked.
        isInteractingRef.current = false;
        commitStoreViewport(metricsRef.current);
      }
      const target = isInteractingRef.current ? metricsRef.current : metrics;
      applyOverlayTransform(metrics, target);
      if (sizeChanged || contentChanged) {
        syncZoomPill(target.zoom);
        lastDrawnMetricsRef.current = target;
        resizePendingSettleRef.current = true;
        drawCanvases(target, true);
      }
      return;
    }

    // Transition isResizing true -> false: keep Stage 1 frame on any final tick and
    // trigger crisp Stage 2 iso-contour settle within <= 100 ms.
    if (wasResizing) {
      const target = isInteractingRef.current ? metricsRef.current : metrics;
      if (sizeChanged || contentChanged) {
        applyOverlayTransform(metrics, target);
        syncZoomPill(target.zoom);
        lastDrawnMetricsRef.current = target;
        resizePendingSettleRef.current = true;
        drawCanvases(target, true);
      }
      if (
        !isInteractingRef.current &&
        (resizePendingSettleRef.current || rendererRef.current?.getLastStage() === 'stage1-blit')
      ) {
        scheduleResizeSettle();
      }
      return;
    }

    // During active pan/zoom, stage handlers already painted the latest Stage 1 frame
    // synchronously; rebase overlay transform against the newly-rendered metrics and skip redraw.
    if (isInteractingRef.current && nonViewportUnchanged) {
      applyOverlayTransform(metrics, metricsRef.current);
      return;
    }

    // Discrete resize steps (e.g., keyboard Arrow splitter steps or window resize):
    // blit Stage 1 immediately and coalesce crisp Stage 2 settle within <= 100 ms.
    if (sizeChanged && !isInteractingRef.current && state.layerGrid !== null) {
      applyOverlayTransform(metrics, metrics);
      syncZoomPill(metrics.zoom);
      lastDrawnMetricsRef.current = metrics;
      drawCanvases(metrics, true);
      scheduleResizeSettle();
      return;
    }

    if (!isInteractingRef.current && resizePendingSettleRef.current) {
      rendererRef.current?.cancelPendingSettle();
      resizePendingSettleRef.current = false;
    }

    const target = isInteractingRef.current ? metricsRef.current : metrics;
    applyOverlayTransform(metrics, target);
    syncZoomPill(target.zoom);
    lastDrawnMetricsRef.current = target;
    drawCanvases(target, isInteractingRef.current);
  }, [
    applyOverlayTransform,
    commitStoreViewport,
    drawCanvases,
    scheduleResizeSettle,
    syncZoomPill,
    isResizing,
    metrics,
    state.zoom,
    state.centerLat,
    state.centerLng,
    basemapProvider,
    effectiveStyle,
    state.theme,
    state.layerGrid,
    state.terrainGrid,
    state.basemapLayout.cvdSafe,
    state.scenario,
  ]);

  const commitInteractiveViewport = useCallback(
    (nextMetrics: ViewportMetrics) => {
      metricsRef.current = nextMetrics;
      lastDrawnMetricsRef.current = nextMetrics;
      isInteractingRef.current = true;
      drawCanvases(nextMetrics, true);
      applyOverlayTransform(renderedMetricsRef.current, nextMetrics);
      commitStoreViewport(nextMetrics);

      rendererRef.current?.scheduleSettle(() => {
        isInteractingRef.current = false;
        const settled = metricsRef.current;
        lastDrawnMetricsRef.current = settled;
        applyOverlayTransform(renderedMetricsRef.current, settled);
        syncZoomPill(settled.zoom);
        drawCanvases(settled, false);
      }, settleDelayMs);
    },
    [applyOverlayTransform, commitStoreViewport, drawCanvases, settleDelayMs, syncZoomPill],
  );

  const handleZoomStep = useCallback(
    (deltaZ: number) => {
      const m = metricsRef.current;
      const vp: ViewportState = toViewportState(m);
      const next = zoomViewportAtCursor(vp, m.zoom + deltaZ, m.width * 0.5, m.height * 0.5, m.bounds);
      commitInteractiveViewport(next);
    },
    [commitInteractiveViewport],
  );

  const handleResetView = useCallback(() => {
    const m = metricsRef.current;
    const next = computeViewportMetrics(
      {
        centerLat: DOMAIN_CENTER.lat,
        centerLng: DOMAIN_CENTER.lng,
        zoom: DEFAULT_MAP_ZOOM,
        width: m.width,
        height: m.height,
      },
      m.bounds,
    );
    commitInteractiveViewport(next);
  }, [commitInteractiveViewport]);

  const getLocalPointerCoords = useCallback((clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: clientX, y: clientY };
    }
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }, []);

  useEffect(() => {
    const el = interactionSurfaceRef.current;
    if (!el) return undefined;

    const handleNativeWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const { x, y } = getLocalPointerCoords(e.clientX, e.clientY);
      const rawDeltaZ = -e.deltaY * WHEEL_ZOOM_SENSITIVITY;
      const deltaZ = Math.max(-MAX_WHEEL_DELTA_Z, Math.min(MAX_WHEEL_DELTA_Z, rawDeltaZ));
      const m = metricsRef.current;
      const next = zoomViewportAtCursor(toViewportState(m), m.zoom + deltaZ, x, y, m.bounds);

      if (!isInteractingRef.current) {
        commitInteractiveViewport(next);
        return;
      }

      metricsRef.current = next;
      lastDrawnMetricsRef.current = next;
      drawCanvases(next, true);
      applyOverlayTransform(renderedMetricsRef.current, next);
      syncZoomPill(next.zoom);
      rendererRef.current?.scheduleSettle(() => {
        const settled = metricsRef.current;
        lastDrawnMetricsRef.current = settled;
        isInteractingRef.current = false;
        commitStoreViewport(settled);
        applyOverlayTransform(renderedMetricsRef.current, settled);
        syncZoomPill(settled.zoom);
        drawCanvases(settled, false);
      }, settleDelayMs);
    };

    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleNativeWheel);
    };
  }, [
    applyOverlayTransform,
    commitInteractiveViewport,
    commitStoreViewport,
    drawCanvases,
    getLocalPointerCoords,
    settleDelayMs,
    syncZoomPill,
  ]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      // Cancel any pending wheel settle so it cannot fire mid-drag and corrupt markers.
      rendererRef.current?.cancelPendingSettle();
      const { x, y } = getLocalPointerCoords(e.clientX, e.clientY);
      dragRef.current = {
        pointerId: e.pointerId,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        moved: false,
      };
      if (typeof e.currentTarget.setPointerCapture === 'function') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic event pointer capture failures.
        }
      }
    },
    [getLocalPointerCoords],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const { x, y } = getLocalPointerCoords(e.clientX, e.clientY);
      const session = dragRef.current;

      if (session && session.pointerId === e.pointerId) {
        const totalDx = x - session.startX;
        const totalDy = y - session.startY;
        if (!session.moved && Math.hypot(totalDx, totalDy) > DRAG_THRESHOLD_PX) {
          session.moved = true;
          setIsDragging(true);
        }
        if (session.moved) {
          rendererRef.current?.cancelPendingSettle();
          const stepDx = x - session.lastX;
          const stepDy = y - session.lastY;
          session.lastX = x;
          session.lastY = y;
          const m = metricsRef.current;
          const next = panViewportByPixels(toViewportState(m), stepDx, stepDy, m.bounds);
          metricsRef.current = next;
          lastDrawnMetricsRef.current = next;
          isInteractingRef.current = true;
          drawCanvases(next, true);
          applyOverlayTransform(renderedMetricsRef.current, next);
          return;
        }
      }

      const geo = screenToLatLng(x, y, metricsRef.current);
      actions.setHoveredCoords(geo.lat, geo.lng);
    },
    [actions, applyOverlayTransform, drawCanvases, getLocalPointerCoords],
  );

  const finishPointer = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const session = dragRef.current;
      if (!session || session.pointerId !== e.pointerId) return;
      dragRef.current = null;
      setIsDragging(false);

      if (typeof e.currentTarget.releasePointerCapture === 'function') {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic event pointer capture failures.
        }
      }

      if (cancelled) {
        if (isInteractingRef.current) {
          const settled = metricsRef.current;
          isInteractingRef.current = false;
          lastDrawnMetricsRef.current = settled;
          commitStoreViewport(settled);
          applyOverlayTransform(renderedMetricsRef.current, settled);
          syncZoomPill(settled.zoom);
          drawCanvases(settled, false);
        } else {
          applyOverlayTransform(renderedMetricsRef.current, renderedMetricsRef.current);
        }
        return;
      }

      if (!session.moved) {
        const { x, y } = getLocalPointerCoords(e.clientX, e.clientY);
        const geo = screenToLatLng(x, y, metricsRef.current);
        actions.selectCoords(geo.lat, geo.lng);
        if (isInteractingRef.current) {
          const settled = metricsRef.current;
          isInteractingRef.current = false;
          lastDrawnMetricsRef.current = settled;
          commitStoreViewport(settled);
          applyOverlayTransform(renderedMetricsRef.current, settled);
          syncZoomPill(settled.zoom);
          drawCanvases(settled, false);
        }
      } else {
        const finalMetrics = metricsRef.current;
        commitStoreViewport(finalMetrics);
        applyOverlayTransform(renderedMetricsRef.current, finalMetrics);
        rendererRef.current?.scheduleSettle(() => {
          isInteractingRef.current = false;
          const settled = metricsRef.current;
          lastDrawnMetricsRef.current = settled;
          applyOverlayTransform(renderedMetricsRef.current, settled);
          syncZoomPill(settled.zoom);
          drawCanvases(settled, false);
        }, settleDelayMs);
      }
    },
    [
      actions,
      applyOverlayTransform,
      commitStoreViewport,
      drawCanvases,
      getLocalPointerCoords,
      settleDelayMs,
      syncZoomPill,
    ],
  );

  const handlePointerLeave = useCallback(() => {
    if (!dragRef.current) {
      actions.clearHover();
    }
  }, [actions]);

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomStep(ZOOM_BUTTON_STEP);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleZoomStep(-ZOOM_BUTTON_STEP);
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetView();
      }
    },
    [handleResetView, handleZoomStep],
  );

  const useMultiply = shouldUseMultiplyBlend(
    state.theme,
    effectiveStyle,
    state.scenario === 'empty',
  );
  const overlayOpacityCss = normalizeOverlayOpacity(state.basemapLayout.overlayOpacity);

  // Live slippy tiles when provided and enabled by BasemapProvider
  const tileImages = useMemo(() => {
    if (
      typeof basemapProvider.getTileUrl !== 'function' ||
      !basemapProvider.isAvailable(state.env)
    ) {
      return [];
    }
    const visible = computeVisibleTiles(metrics);
    const out: Array<{
      readonly key: string;
      readonly url: string;
      readonly left: number;
      readonly top: number;
      readonly size: number;
    }> = [];
    for (const tile of visible) {
      const url = basemapProvider.getTileUrl(tile.z, tile.x, tile.y, effectiveStyle, state.theme);
      if (url) {
        out.push({
          key: `${tile.z}/${tile.x}/${tile.y}`,
          url,
          left: tile.left,
          top: tile.top,
          size: tile.size,
        });
      }
    }
    return out;
  }, [basemapProvider, effectiveStyle, metrics, state.env, state.theme]);

  const airfields = state.manifest?.airfields ?? CANONICAL_AIRFIELDS;
  const activeModel = selectActiveModel(state);

  const domainRect = useMemo(() => {
    const nw = latLngToScreen(DOMAIN_BOUNDS.north, DOMAIN_BOUNDS.west, metrics);
    const se = latLngToScreen(DOMAIN_BOUNDS.south, DOMAIN_BOUNDS.east, metrics);
    return {
      x: nw.x,
      y: nw.y,
      width: Math.max(0, se.x - nw.x),
      height: Math.max(0, se.y - nw.y),
    };
  }, [metrics]);

  const selectedCoordsPos = useMemo(() => {
    if (state.selectedPoint?.kind !== 'coords') return null;
    return latLngToScreen(state.selectedPoint.lat, state.selectedPoint.lng, metrics);
  }, [metrics, state.selectedPoint]);

  const showOutsideBanner =
    state.outsideDomain || (state.hoveredPoint !== null && !state.hoveredPoint.insideDomain);

  return (
    <section
      ref={stageRef}
      className={`wf2-map-stage${className ? ` ${className}` : ''}`}
      style={stageStyle}
      aria-label="Interactive soaring forecast map"
      tabIndex={0}
      data-testid="iso-contour-map-stage"
      data-inspector-dock={hudLayout.mode}
      data-basemap-backend={basemapProvider.id}
      data-zoom={metrics.zoom.toFixed(1)}
      data-resizing={isResizing ? 'true' : 'false'}
      data-rail-collapsed={railCollapsed ? 'true' : 'false'}
      onKeyDown={handleKeyDown}
    >
      {/* Layer 1: BasemapProvider canvas render */}
      <canvas
        ref={basemapCanvasRef}
        className="wf2-basemap-canvas"
        width={stageSize.width}
        height={stageSize.height}
        aria-hidden="true"
        data-testid="basemap-canvas"
      />

      {/* Layer 2: Optional BasemapProvider slippy tiles */}
      {tileImages.length > 0 && (
        <div
          className={`wf2-basemap-tiles ${
            effectiveStyle === 'satellite'
              ? 'wf2-basemap-tiles--satellite'
              : 'wf2-basemap-tiles--light-tiles'
          }`}
          aria-hidden="true"
          data-testid="basemap-tiles-layer"
        >
          {tileImages.map((t) => (
            <img
              key={t.key}
              src={t.url}
              alt=""
              className="wf2-basemap-tile-img"
              style={{
                left: `${t.left.toFixed(2)}px`,
                top: `${t.top.toFixed(2)}px`,
                width: `${t.size.toFixed(2)}px`,
                height: `${t.size.toFixed(2)}px`,
              }}
            />
          ))}
        </div>
      )}

      {/* Layer 3: 2-stage SkySight iso-contour overlay canvas */}
      <canvas
        ref={overlayCanvasRef}
        className={`wf2-overlay-canvas${useMultiply ? ' wf2-overlay-canvas--multiply' : ''}`}
        style={{ opacity: overlayOpacityCss }}
        width={stageSize.width}
        height={stageSize.height}
        aria-hidden="true"
        data-testid="overlay-canvas"
        data-blend-mode={useMultiply ? 'multiply' : 'normal'}
      />

      {/* Layer 4: Pointer interaction surface (wheel zoom, drag pan, hover, click-to-inspect) */}
      <div
        ref={interactionSurfaceRef}
        className={`wf2-interaction-surface${isDragging ? ' wf2-interaction-surface--dragging' : ''}`}
        data-testid="map-interaction-surface"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onPointerLeave={handlePointerLeave}
      />

      {/* Optional domain outline & reference labels */}
      {(state.basemapLayout.showBoundary || state.basemapLayout.showLabels) && (
        <svg
          ref={vectorLayerRef}
          className="wf2-vector-layer"
          viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
          aria-hidden="true"
          data-testid="map-vector-layer"
        >
          {state.basemapLayout.showBoundary && (
            <rect
              x={domainRect.x}
              y={domainRect.y}
              width={domainRect.width}
              height={domainRect.height}
              fill="none"
              stroke={state.theme === 'dark' ? '#93c5fd' : '#1e3a8a'}
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
          )}
          {state.basemapLayout.showLabels &&
            REFERENCE_CITIES.map((city) => {
              const pos = latLngToScreen(city.lat, city.lng, metrics);
              const fill = state.theme === 'dark' || effectiveStyle === 'satellite' ? '#f8fafc' : '#0f172a';
              return (
                <g key={city.name}>
                  <circle cx={pos.x} cy={pos.y} r={2.2} fill={fill} opacity={0.8} />
                  <text
                    x={pos.x + 5}
                    y={pos.y + 3}
                    fill={fill}
                    fontSize={10.5}
                    fontWeight={600}
                    opacity={0.82}
                  >
                    {city.name}
                  </text>
                </g>
              );
            })}
        </svg>
      )}

      {/* Interactive markers: canonical airfields + localPins + selected custom point */}
      <div ref={markersLayerRef} className="wf2-markers-layer" data-testid="map-markers-layer">
        {state.basemapLayout.showAirfields &&
          airfields.map((af) => {
            const pos = latLngToScreen(af.lat, af.lng, metrics);
            const isSelected =
              state.selectedPoint?.kind === 'airfield' && state.selectedPoint.id === af.id;
            return (
              <button
                key={af.id}
                type="button"
                className={`wf2-map-marker${isSelected ? ' wf2-map-marker--selected' : ''}`}
                style={{ left: `${pos.x.toFixed(1)}px`, top: `${pos.y.toFixed(1)}px` }}
                aria-label={`Select airfield ${af.name}`}
                aria-pressed={isSelected}
                data-testid={`airfield-marker-${af.id}`}
                data-airfield-id={af.id}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.selectAirfield(af.id);
                }}
              >
                <span className="wf2-map-marker-dot" aria-hidden="true" />
                <span>{af.id}</span>
              </button>
            );
          })}

        {state.localPins.map((pin) => {
          const pos = latLngToScreen(pin.lat, pin.lng, metrics);
          const isSelected =
            (pin.airfieldId &&
              state.selectedPoint?.kind === 'airfield' &&
              state.selectedPoint.id === pin.airfieldId) ||
            (state.selectedPoint?.kind === 'coords' &&
              Math.abs(state.selectedPoint.lat - pin.lat) < 0.001 &&
              Math.abs(state.selectedPoint.lng - pin.lng) < 0.001);
          return (
            <button
              key={pin.id}
              type="button"
              className={`wf2-map-marker wf2-map-marker--pin${isSelected ? ' wf2-map-marker--selected' : ''}`}
              style={{ left: `${pos.x.toFixed(1)}px`, top: `${pos.y.toFixed(1)}px` }}
              aria-label={`Select pin ${pin.label}`}
              aria-pressed={isSelected}
              data-testid={`local-pin-marker-${pin.id}`}
              data-pin-id={pin.id}
              onClick={(e) => {
                e.stopPropagation();
                if (pin.airfieldId) {
                  actions.selectAirfield(pin.airfieldId);
                } else {
                  actions.selectCoords(pin.lat, pin.lng);
                }
              }}
            >
              <span className="wf2-map-marker-dot" aria-hidden="true" />
              <span>{pin.label}</span>
            </button>
          );
        })}

        {selectedCoordsPos && (
          <div
            className="wf2-selected-coords-reticle"
            style={{
              left: `${selectedCoordsPos.x.toFixed(1)}px`,
              top: `${selectedCoordsPos.y.toFixed(1)}px`,
            }}
            data-testid="selected-coords-reticle"
            aria-hidden="true"
          />
        )}
      </div>

      {/* Outside-domain status indicator */}
      {showOutsideBanner && (
        <div className="wf2-outside-domain-pill" role="status" data-testid="outside-domain-banner">
          Outside ICON-CH domain
        </div>
      )}

      {/* Single-owner Map HUD Overlays */}
      <MapHoverReadout
        hoveredPoint={state.hoveredPoint}
        selectedAnalysis={state.selectedAnalysis}
        outsideDomain={state.outsideDomain}
        layer={state.layer}
        stat={state.stat}
        polar={state.polar}
        units={state.units}
        hour={state.hour}
        activeModel={activeModel}
        airfields={airfields}
        localPins={state.localPins}
        layout={hudLayout}
      />

      <MapLegend
        layer={state.layer}
        stat={state.stat}
        polar={state.polar}
        units={state.units}
        overlayOpacity={state.basemapLayout.overlayOpacity}
        cvdSafe={state.basemapLayout.cvdSafe}
        layout={hudLayout}
        onChangeOpacity={(opacity) => actions.setBasemapLayout({ overlayOpacity: opacity })}
        onToggleCvd={(cvdSafe) => actions.setBasemapLayout({ cvdSafe })}
      />

      <MapZoomControls
        zoom={metrics.zoom}
        minZoom={metrics.minZoom}
        layout={hudLayout}
        onZoomIn={() => handleZoomStep(ZOOM_BUTTON_STEP)}
        onZoomOut={() => handleZoomStep(-ZOOM_BUTTON_STEP)}
        onResetView={handleResetView}
      />

      <MapAttributionFooter
        dataMode={state.dataMode}
        sourceLabel={state.manifest?.source}
        basemapLabel={basemapProvider.label}
        basemapStyle={effectiveStyle}
        layout={hudLayout}
      />
    </section>
  );
}
