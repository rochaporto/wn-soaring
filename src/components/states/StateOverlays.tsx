/// <reference types="vite/client" />
import { useEffect, useId, useState } from 'react';
import { useForecastStore } from '../../state';
import {
  checkAgainFromStale,
  formatCoordinatePair,
  getOutsideDomainCoords,
  recenterOnAlps,
  resolveUiStateVisibility,
} from './stateLogic';
import './states.css';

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
  const [inviteRequested, setInviteRequested] = useState(false);

  useEffect(() => {
    setInviteRequested(false);
  }, [state.scenario]);

  const handleSignIn = () => {
    if (state.scenario === 'rbac') {
      actions.setScenario('populated');
    } else {
      actions.retry();
    }
  };

  return (
    <div
      className="wf2-state-overlay wf2-state-overlay--rbac"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-state-overlay="rbac"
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
          <button type="button" className="wf2-btn wf2-btn--primary" onClick={handleSignIn}>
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
    </div>
  );
}

export function StateOverlays({ placement = 'all', className }: StateOverlaysProps) {
  const { state } = useForecastStore();
  const visibility = resolveUiStateVisibility(state);

  const includeBanners = placement === 'all' || placement === 'banners';
  const includeOverlays = placement === 'all' || placement === 'overlays';

  const hasBanners =
    includeBanners && (visibility.showStaleBanner || visibility.showOutsideDomainBanner);
  const hasOverlay =
    includeOverlays &&
    (visibility.showRbacOverlay ||
      visibility.showErrorOverlay ||
      visibility.showLoadingOverlay ||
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
      {includeOverlays && visibility.showErrorOverlay ? (
        <ErrorOverlay message={visibility.errorMessage} />
      ) : null}
      {includeOverlays && visibility.showRbacOverlay ? <RbacOverlay /> : null}
    </>
  );
}

export default StateOverlays;
