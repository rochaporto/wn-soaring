import { useEffect, useRef, useState } from 'react';
import type { GliderPolar, ModelId } from '../../contracts/forecast';
import { formatForecastDate, modelForDay } from '../../domain/geo';
import { GLIDER_POLAR_LIST, SAMPLE_ATTRIBUTION } from '../../domain/units';
import {
  selectActiveModel,
  selectActiveModelInfo,
  selectEffectiveBasemapBackend,
  selectForecastDate,
  useForecastStore,
} from '../../state';
import '../../styles/tokens.css';
import './chrome.css';

export interface TopHeaderProps {
  readonly mapLayoutOpen?: boolean;
  readonly onToggleMapLayout?: () => void;
  readonly mapLayoutPopoverId?: string;
  readonly onShareUrl?: (url: string, copied: boolean) => void;
  readonly shareBaseUrl?: string;
  readonly className?: string;
}

const FORECAST_DAYS = [0, 1, 2, 3, 4] as const;

const DEFAULT_MODEL_META: Readonly<
  Record<ModelId, { readonly name: string; readonly resolutionKm: number; readonly members: number }>
> = {
  'icon-ch1': { name: 'ICON-CH1', resolutionKm: 1, members: 11 },
  'icon-ch2': { name: 'ICON-CH2', resolutionKm: 2.1, members: 21 },
};

function formatModelBadge(
  modelId: ModelId,
  resolutionKm?: number,
  members?: number,
): string {
  const defaults = DEFAULT_MODEL_META[modelId];
  const res = resolutionKm ?? defaults.resolutionKm;
  const mem = members ?? defaults.members;
  return `${defaults.name} · ${res} km · ${mem}m`;
}

function formatCycleUtcHour(initIso: string): string | null {
  const parsed = Date.parse(initIso);
  if (Number.isNaN(parsed)) return null;
  const date = new Date(parsed);
  return `${String(date.getUTCHours()).padStart(2, '0')}Z`;
}

function resolveShareBaseUrl(explicitBaseUrl?: string): string {
  if (explicitBaseUrl !== undefined) return explicitBaseUrl;
  try {
    if (typeof window !== 'undefined' && window.location) {
      if (window.location.origin && window.location.origin !== 'null') {
        return `${window.location.origin}${window.location.pathname}`;
      }
      if (window.location.href) {
        return window.location.href.split('?')[0] ?? window.location.href;
      }
    }
  } catch {
    // Ignore restricted window.location environments.
  }
  return '';
}

interface ShareFeedbackState {
  readonly url: string;
  readonly copied: boolean;
}

export function TopHeader({
  mapLayoutOpen,
  onToggleMapLayout,
  mapLayoutPopoverId = 'map-layout-popover',
  onShareUrl,
  shareBaseUrl,
  className,
}: TopHeaderProps) {
  const { state, actions } = useForecastStore();
  const [uncontrolledPopoverOpen, setUncontrolledPopoverOpen] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<ShareFeedbackState | null>(null);
  const shareTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isMapLayoutOpen = mapLayoutOpen ?? uncontrolledPopoverOpen;

  // Keep document root data-theme synchronized with ForecastStore theme.
  useEffect(() => {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-theme', state.theme);
    }
  }, [state.theme]);

  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        clearTimeout(shareTimerRef.current);
      }
    };
  }, []);

  const activeModel = selectActiveModel(state);
  const activeModelInfo = selectActiveModelInfo(state);
  const forecastDate = selectForecastDate(state);
  const effectiveBackend = selectEffectiveBasemapBackend(state);

  const modelBadgeText = formatModelBadge(
    activeModel,
    activeModelInfo?.resolution_km,
    activeModelInfo?.members,
  );

  const shortModelCode = activeModel === 'icon-ch1' ? 'CH1' : 'CH2';
  const cycleZ = activeModelInfo ? formatCycleUtcHour(activeModelInfo.init_time) : null;
  const freshnessText = activeModelInfo
    ? `${cycleZ ? `${cycleZ} ` : ''}${shortModelCode} · ${state.stale ? 'Stale' : 'Fresh'}`
    : state.stale
      ? `${shortModelCode} · Stale`
      : 'Syncing cycle…';

  const isSampleMode = state.dataMode === 'sample' || state.manifest?.data_mode === 'sample';

  const handleToggleMapLayout = () => {
    if (onToggleMapLayout) {
      onToggleMapLayout();
    } else {
      setUncontrolledPopoverOpen((prev) => !prev);
    }
  };

  const handleToggleTheme = () => {
    actions.setTheme(state.theme === 'dark' ? 'light' : 'dark');
  };

  const handleShareView = () => {
    const fullUrl = actions.shareUrl(resolveShareBaseUrl(shareBaseUrl));

    const finishFeedback = (copied: boolean) => {
      setShareFeedback({ url: fullUrl, copied });
      onShareUrl?.(fullUrl, copied);
      if (shareTimerRef.current !== null) {
        clearTimeout(shareTimerRef.current);
      }
      shareTimerRef.current = setTimeout(() => {
        setShareFeedback(null);
        shareTimerRef.current = null;
      }, 6000);
    };

    try {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (clipboard && typeof clipboard.writeText === 'function') {
        void clipboard.writeText(fullUrl).then(
          () => finishFeedback(true),
          () => finishFeedback(false),
        );
        return;
      }
    } catch {
      // Fall through to non-clipboard feedback surfacing the full deep-link URL.
    }
    finishFeedback(false);
  };

  const backendSummary =
    effectiveBackend === 'gmaps'
      ? 'Google Maps'
      : effectiveBackend === 'osm'
        ? 'OSM'
        : 'Offline relief';

  return (
    <header className={`wn-top-header${className ? ` ${className}` : ''}`}>
      <div className="wn-header-left">
        <div className="wn-brand">
          <span className="wn-brand-mark" aria-hidden="true">
            WN
          </span>
          <span>Soaring forecast</span>
        </div>

        <div
          className="wn-model-chip"
          data-testid="model-chip"
          title="Auto-routes Today to ICON-CH1 (1 km, 11m) and +1..+4 to ICON-CH2 (2.1 km, 21m). WeatherNext WF-1 plugs in during Iteration 2."
        >
          <span
            className={`wn-model-dot${state.stale ? ' is-stale' : ''}`}
            aria-hidden="true"
          />
          <span>{modelBadgeText}</span>
        </div>

        <div className="wn-seg-group" role="group" aria-label="Forecast day">
          {FORECAST_DAYS.map((dayOffset) => {
            const label = dayOffset === 0 ? 'Today' : `+${dayOffset}`;
            const dayModelInfo = state.manifest?.models[modelForDay(dayOffset)];
            const dayTitle = dayModelInfo
              ? `${dayOffset === 0 ? 'Today' : `+${dayOffset}d`} — ${formatForecastDate(dayModelInfo.init_time, dayOffset)}`
              : label;
            return (
              <button
                key={dayOffset}
                type="button"
                className="wn-seg-btn"
                data-day={dayOffset}
                aria-pressed={state.day === dayOffset}
                title={dayTitle}
                onClick={() => actions.setDay(dayOffset)}
              >
                {label}
              </button>
            );
          })}
        </div>

        <span
          className="wn-date-pill"
          data-testid="forecast-date-pill"
          aria-label="Forecast date"
          title="Active forecast calendar date"
        >
          {forecastDate ?? '—'}
        </span>

        <span
          className={`wn-freshness-pill${state.stale ? ' is-stale' : ''}`}
          data-testid="freshness-pill"
        >
          {freshnessText}
        </span>

        {isSampleMode && (
          <span
            className="wn-sample-badge"
            data-testid="sample-badge"
            title={state.manifest?.disclaimer ?? SAMPLE_ATTRIBUTION}
          >
            Sample
          </span>
        )}
      </div>

      <div className="wn-header-right">
        <label htmlFor="wn-polar-select" className="wn-sr-only">
          Glider class
        </label>
        <select
          id="wn-polar-select"
          className="wn-select"
          aria-label="Glider class"
          value={state.polar}
          onChange={(e) => actions.setPolar(e.target.value as GliderPolar)}
        >
          {GLIDER_POLAR_LIST.map((spec) => (
            <option key={spec.id} value={spec.id}>
              {spec.label}
            </option>
          ))}
        </select>

        <div className="wn-seg-group" role="group" aria-label="Display units">
          <button
            type="button"
            className="wn-seg-btn"
            aria-pressed={state.units === 'metric'}
            onClick={() => actions.setUnits('metric')}
          >
            Metric
          </button>
          <button
            type="button"
            className="wn-seg-btn"
            aria-pressed={state.units === 'aviation'}
            onClick={() => actions.setUnits('aviation')}
          >
            Aviation
          </button>
        </div>

        <button
          type="button"
          className="wn-btn-secondary"
          data-testid="theme-toggle"
          aria-pressed={state.theme === 'dark'}
          aria-label={state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={state.theme === 'dark' ? 'Switch to Light (Sunlit) theme' : 'Switch to Dark theme'}
          onClick={handleToggleTheme}
        >
          <span aria-hidden="true">{state.theme === 'dark' ? '☾' : '☀'}</span>
          <span>{state.theme === 'dark' ? 'Dark' : 'Light'}</span>
        </button>

        <button
          type="button"
          className="wn-btn-secondary"
          aria-expanded={isMapLayoutOpen}
          aria-controls={mapLayoutPopoverId}
          title={`Customize map layout (${backendSummary} · ${state.basemapLayout.style})`}
          onClick={handleToggleMapLayout}
        >
          Map layout
        </button>

        <button
          type="button"
          className="wn-btn-secondary"
          aria-pressed={state.inspectorOpen}
          onClick={() => actions.toggleInspector()}
        >
          <span>Inspector</span>
          {state.inspectorOpen && <span aria-hidden="true">✓</span>}
        </button>

        <button
          type="button"
          className="wn-btn-primary"
          onClick={handleShareView}
        >
          {shareFeedback?.copied ? 'Copied link' : 'Share view'}
        </button>
      </div>

      {shareFeedback !== null && (
        <div className="wn-share-feedback" role="status" aria-live="polite">
          <span>{shareFeedback.copied ? 'Copied deep link:' : 'Deep link ready:'}</span>
          <code className="wn-share-url-code" title={shareFeedback.url}>
            {shareFeedback.url}
          </code>
          <button
            type="button"
            className="wn-share-dismiss"
            aria-label="Dismiss share confirmation"
            onClick={() => setShareFeedback(null)}
          >
            ×
          </button>
        </div>
      )}
    </header>
  );
}
