/// <reference types="vite/client" />
import { useEffect, useId, useRef, useState } from 'react';
import { isInsideDomain } from '../../domain/geo';
import {
  selectActiveModelInfo,
  useForecastStore,
  type UrlPointTarget,
} from '../../state';
import {
  DEMO_SCENARIO_OPTIONS,
  isOutsideDomainState,
  OUTSIDE_DOMAIN_PREVIEW_POINT,
  recenterOnAlps,
} from './stateLogic';
import './states.css';

export interface DevScenarioHarnessProps {
  readonly defaultCollapsed?: boolean;
  readonly className?: string;
}

export function DevScenarioHarness({
  defaultCollapsed = false,
  className,
}: DevScenarioHarnessProps) {
  const { state, actions } = useForecastStore();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const controlsId = useId();

  const lastInDomainPointRef = useRef<UrlPointTarget | null>(null);
  useEffect(() => {
    const pt = state.selectedPoint;
    if (pt !== null && !state.outsideDomain && isInsideDomain(pt.lat, pt.lng)) {
      lastInDomainPointRef.current = pt;
    }
  }, [state.selectedPoint, state.outsideDomain]);

  const outsideDomainActive = isOutsideDomainState(state);
  const manifestStale = selectActiveModelInfo(state)?.stale ?? false;
  const scenarioQueryDisplay =
    state.scenario === 'populated' ? 'default' : `?scenario=${state.scenario}`;

  const handleToggleStale = () => {
    if (state.stale) {
      actions.setStaleOverride(manifestStale ? false : null);
    } else {
      actions.setStaleOverride(true);
    }
  };

  const handleToggleOutsideDomain = () => {
    if (outsideDomainActive) {
      recenterOnAlps(actions, {
        currentPoint: state.selectedPoint,
        pointOutsideDomain: state.outsideDomain,
        restorePoint: lastInDomainPointRef.current,
      });
    } else {
      actions.selectCoords(
        OUTSIDE_DOMAIN_PREVIEW_POINT.lat,
        OUTSIDE_DOMAIN_PREVIEW_POINT.lng,
      );
    }
  };

  const rootClassName = className ? `wf2-harness-bar ${className}` : 'wf2-harness-bar';

  return (
    <aside
      className={rootClassName}
      aria-label="Offline scenario harness"
      data-testid="dev-scenario-harness"
    >
      <div className="wf2-harness-header">
        <span className="wf2-harness-label">Dev Scenario Harness · Offline</span>
        <span className="wf2-harness-query" data-testid="harness-scenario-query">
          {scenarioQueryDisplay}
        </span>
        <button
          type="button"
          className="wf2-harness-pill"
          aria-expanded={!collapsed}
          aria-controls={controlsId}
          aria-label={collapsed ? 'Expand scenario harness' : 'Collapse scenario harness'}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          {collapsed ? 'Expand' : 'Collapse'}
        </button>
      </div>

      {!collapsed ? (
        <div id={controlsId} className="wf2-harness-controls">
          <div className="wf2-harness-group" role="group" aria-label="Demo scenarios">
            <span className="wf2-harness-label">Scenario</span>
            {DEMO_SCENARIO_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className="wf2-harness-pill"
                data-scenario={option.id}
                data-testid={`scenario-btn-${option.id}`}
                aria-pressed={state.scenario === option.id}
                onClick={() => actions.setScenario(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="wf2-harness-group" role="group" aria-label="Runtime state previews">
            <span className="wf2-harness-label">Runtime</span>
            <button
              type="button"
              className="wf2-harness-pill wf2-harness-pill--warn"
              data-runtime-toggle="stale"
              data-testid="runtime-toggle-stale"
              aria-pressed={state.stale}
              onClick={handleToggleStale}
            >
              Stale 00Z
            </button>
            <button
              type="button"
              className="wf2-harness-pill wf2-harness-pill--warn"
              data-runtime-toggle="outside-domain"
              data-testid="runtime-toggle-outside-domain"
              aria-pressed={outsideDomainActive}
              onClick={handleToggleOutsideDomain}
            >
              Outside domain
            </button>
          </div>

          <div className="wf2-harness-group" role="group" aria-label="Theme preview">
            <span className="wf2-harness-label">Theme</span>
            <button
              type="button"
              className="wf2-harness-pill"
              data-theme-toggle="light"
              data-testid="theme-btn-light"
              aria-pressed={state.theme === 'light'}
              onClick={() => actions.setTheme('light')}
            >
              Light
            </button>
            <button
              type="button"
              className="wf2-harness-pill"
              data-theme-toggle="dark"
              data-testid="theme-btn-dark"
              aria-pressed={state.theme === 'dark'}
              onClick={() => actions.setTheme('dark')}
            >
              Dark
            </button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

export default DevScenarioHarness;
