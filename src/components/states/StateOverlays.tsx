/// <reference types="vite/client" />
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useForecastStore } from '../../state';
import {
  checkAgainFromStale,
  formatCoordinatePair,
  getOutsideDomainCoords,
  recenterOnAlps,
  resolveUiStateVisibility,
} from './stateLogic';
import './states.css';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const HARNESS_SELECTOR = '[data-testid="dev-scenario-harness"]';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function isInsideHarness(node: Node | null): boolean {
  if (!(node instanceof Element)) return false;
  return node.closest(HARNESS_SELECTOR) !== null;
}

function markOutsideSiblingsInert(dialog: HTMLElement): () => void {
  const modified: HTMLElement[] = [];

  const markElementOrNonHarnessChildren = (el: HTMLElement) => {
    if (el.matches(HARNESS_SELECTOR)) {
      return;
    }
    if (el.querySelector(HARNESS_SELECTOR) !== null) {
      for (const child of Array.from(el.children)) {
        if (child instanceof HTMLElement) {
          markElementOrNonHarnessChildren(child);
        }
      }
      return;
    }
    if (!el.hasAttribute('inert')) {
      el.setAttribute('inert', '');
      modified.push(el);
    }
  };

  let current: HTMLElement | null = dialog;
  while (current && current.parentElement && current !== document.body) {
    const parent: HTMLElement = current.parentElement;
    for (const child of Array.from(parent.children)) {
      if (child !== current && child instanceof HTMLElement) {
        markElementOrNonHarnessChildren(child);
      }
    }
    current = parent;
  }

  return () => {
    for (const el of modified) {
      el.removeAttribute('inert');
    }
  };
}

export type StateOverlaysPlacement = 'all' | 'banners' | 'overlays';

export interface StateOverlaysProps {
  readonly placement?: StateOverlaysPlacement;
  readonly className?: string;
}

export function StaleBanner() {
  const { actions } = useForecastStore();

  return (
    <div
      className="wf2-status-banner wf2-status-banner--stale"
      role="alert"
      data-state-banner="stale"
    >
      <div className="wf2-banner-copy">
        <span>03Z ICON-CH1 cycle delayed — showing prior 00Z run.</span>
      </div>
      <button
        type="button"
        className="wf2-btn wf2-btn--secondary"
        onClick={() => checkAgainFromStale(actions)}
      >
        Check again
      </button>
    </div>
  );
}

export function OutsideDomainBanner() {
  const { state, actions } = useForecastStore();
  const outsideCoords = getOutsideDomainCoords(state);
  const coordsLabel =
    outsideCoords !== null ? ` (${formatCoordinatePair(outsideCoords.lat, outsideCoords.lng)})` : '';

  return (
    <div
      className="wf2-status-banner wf2-status-banner--outside-domain"
      role="status"
      aria-live="polite"
      data-state-banner="outside-domain"
    >
      <div className="wf2-banner-copy">
        <span className="wf2-banner-title">Outside ICON-CH Alpine domain</span>
        <span className="wf2-banner-detail">
          Selected location or map view{coordsLabel} lies outside the ICON-CH Alpine coverage area.
        </span>
      </div>
      <button
        type="button"
        className="wf2-btn wf2-btn--primary"
        onClick={() =>
          recenterOnAlps(actions, {
            currentPoint: state.selectedPoint,
            pointOutsideDomain: state.outsideDomain,
          })
        }
      >
        Recenter on Alps
      </button>
    </div>
  );
}

export function EmptyOverlay() {
  return (
    <div
      className="wf2-state-overlay wf2-state-overlay--nonblocking"
      data-state-overlay="empty"
    >
      <div className="wf2-state-card wf2-state-card--empty" role="status" aria-live="polite">
        <strong className="wf2-state-title--compact">No soarable thermals forecast</strong>
        <p className="wf2-state-text--tight">
          W* &lt; 0.5 m/s and usable thermal top &lt; 300 m AGL across domain.
        </p>
      </div>
    </div>
  );
}

export function LoadingOverlay() {
  return (
    <div
      className="wf2-state-overlay wf2-state-overlay--loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-state-overlay="loading"
    >
      <div className="wf2-state-card">
        <h3 className="wf2-state-title">Loading quantized ICON-CH tiles</h3>
        <p className="wf2-state-text">Loading 12 daylight frames (08:00–19:00 local)...</p>
        <div className="wf2-shimmer-group" aria-hidden="true">
          <div className="wf2-shimmer-line" style={{ width: '92%' }} />
          <div className="wf2-shimmer-line" style={{ width: '74%' }} />
          <div className="wf2-shimmer-line" style={{ width: '84%' }} />
        </div>
      </div>
    </div>
  );
}

export function InlineLoadingIndicator() {
  return (
    <div
      className="wf2-inline-loading-wrap"
      data-state-indicator="inline-loading"
    >
      <div
        className="wf2-inline-loading-pill"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <span className="wf2-inline-loading-dot" aria-hidden="true" />
        <span>Updating forecast frame...</span>
      </div>
    </div>
  );
}

export interface ErrorOverlayProps {
  readonly message: string | null;
}

export function ErrorOverlay({ message }: ErrorOverlayProps) {
  const { state, actions } = useForecastStore();
  const detail =
    message ??
    (state.stale
      ? '03Z ICON-CH1 forecast cycle delayed — live update failed.'
      : 'Unable to load the latest ICON-CH soaring forecast cycle.');

  const guidance = state.stale
    ? 'Fallback guidance: a prior 00Z sample run is cached, or retry checking for the latest 03Z cycle.'
    : 'Fallback guidance: retry the forecast request, or return to the bundled populated sample in offline mode.';

  return (
    <div
      className="wf2-state-overlay wf2-state-overlay--error"
      role="alert"
      aria-live="assertive"
      data-state-overlay="error"
    >
      <div className="wf2-state-card wf2-state-card--error">
        <span className="wf2-state-badge wf2-state-badge--danger">Forecast error</span>
        <h3 className="wf2-state-title">Forecast data unavailable</h3>
        <p className="wf2-state-text">{detail}</p>
        <p className="wf2-state-guidance">{guidance}</p>
        <div className="wf2-state-actions">
          <button
            type="button"
            className="wf2-btn wf2-btn--primary"
            onClick={() => actions.retry()}
          >
            Check again
          </button>
          {state.scenario === 'error' ? (
            <button
              type="button"
              className="wf2-btn wf2-btn--secondary"
              onClick={() => {
                actions.setStaleOverride(null);
                actions.setScenario('populated');
              }}
            >
              Return to populated sample
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function RbacOverlay() {
  const { state, actions } = useForecastStore();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const [inviteRequested, setInviteRequested] = useState(false);

  useEffect(() => {
    setInviteRequested(false);
  }, [state.scenario]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Open non-modally via show() rather than showModal() so DevScenarioHarness
    // (z-index: var(--z-harness)) remains above the RBAC scrim and interactive in real browsers,
    // while scoped `inert` + focus trapping lock background app controls behind the gate.
    if (typeof dialog.show === 'function') {
      if (!dialog.open) {
        try {
          dialog.show();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else {
      dialog.setAttribute('open', '');
    }

    const restoreInert = markOutsideSiblingsInert(dialog);

    const focusPrimary = () => {
      if (primaryButtonRef.current) {
        primaryButtonRef.current.focus();
      } else {
        dialog.focus();
      }
    };
    focusPrimary();

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Node && !dialog.contains(target) && !isInsideHarness(target)) {
        focusPrimary();
      }
    };
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      restoreInert();
      if (dialog.open && typeof dialog.close === 'function') {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
      if (
        previouslyFocused &&
        previouslyFocused.isConnected &&
        !isInsideHarness(document.activeElement)
      ) {
        previouslyFocused.focus();
      }
    };
  }, []);

  const handleSignIn = () => {
    if (state.scenario === 'rbac') {
      actions.setScenario('populated');
    } else {
      actions.retry();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      // RBAC access gate cannot be bypassed via Escape.
      event.preventDefault();
      return;
    }

    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wf2-state-overlay wf2-state-overlay--rbac wf2-rbac-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-state-overlay="rbac"
      tabIndex={-1}
      onCancel={(event) => event.preventDefault()}
      onKeyDown={handleKeyDown}
    >
      <div className="wf2-state-card">
        <span className="wf2-state-badge wf2-state-badge--accent">Trusted Tester Preview</span>
        <h3 id={titleId} className="wf2-state-title">
          Trusted Tester access required
        </h3>
        <p className="wf2-state-text">
          Iteration 1 serves European gliding-club Trusted Testers on public GCP using MeteoSwiss
          OGD (CC-BY). Internal WeatherNext datasets remain isolated until Iteration 2.
        </p>
        <div className="wf2-state-actions">
          <button
            ref={primaryButtonRef}
            type="button"
            className="wf2-btn wf2-btn--primary"
            onClick={handleSignIn}
          >
            Sign in as Trusted Tester
          </button>
          <button
            type="button"
            className="wf2-btn wf2-btn--secondary"
            onClick={() => setInviteRequested(true)}
          >
            Request club invite
          </button>
        </div>
        {inviteRequested ? (
          <p className="wf2-state-feedback" role="status" aria-live="polite">
            Club invite requests open the Trusted Tester allowlist form (Iteration 1 public GCP).
          </p>
        ) : null}
      </div>
    </dialog>
  );
}

export function StateOverlays({ placement = 'all', className }: StateOverlaysProps) {
  const { state } = useForecastStore();
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(
    () => state.manifest !== null && state.layerGrid !== null,
  );

  useEffect(() => {
    if (state.scenario !== 'populated' || state.manifest === null) {
      setHasLoadedOnce(false);
    } else if (state.layerGrid !== null && !state.layerLoading) {
      setHasLoadedOnce(true);
    }
  }, [state.scenario, state.manifest, state.layerGrid, state.layerLoading]);

  const visibility = resolveUiStateVisibility({
    ...state,
    hasLoadedOnce,
  });

  const includeBanners = placement === 'all' || placement === 'banners';
  const includeOverlays = placement === 'all' || placement === 'overlays';

  const hasBanners =
    includeBanners && (visibility.showStaleBanner || visibility.showOutsideDomainBanner);
  const hasOverlay =
    includeOverlays &&
    (visibility.showRbacOverlay ||
      visibility.showErrorOverlay ||
      visibility.showLoadingOverlay ||
      visibility.showInlineLoading ||
      visibility.showEmptyOverlay);

  if (!hasBanners && !hasOverlay) {
    return null;
  }

  return (
    <>
      {hasBanners ? (
        <div className={className ? `wf2-banner-stack ${className}` : 'wf2-banner-stack'}>
          {visibility.showStaleBanner ? <StaleBanner /> : null}
          {visibility.showOutsideDomainBanner ? <OutsideDomainBanner /> : null}
        </div>
      ) : null}

      {includeOverlays && visibility.showEmptyOverlay ? <EmptyOverlay /> : null}
      {includeOverlays && visibility.showLoadingOverlay ? <LoadingOverlay /> : null}
      {includeOverlays && visibility.showInlineLoading ? <InlineLoadingIndicator /> : null}
      {includeOverlays && visibility.showErrorOverlay ? (
        <ErrorOverlay message={visibility.errorMessage} />
      ) : null}
      {includeOverlays && visibility.showRbacOverlay ? <RbacOverlay /> : null}
    </>
  );
}

export default StateOverlays;
