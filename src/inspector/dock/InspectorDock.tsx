import { useEffect, useId, useMemo, useState } from 'react';
import type { Airfield, LocalPin } from '../../contracts/forecast';
import type {
  InspectorDockMode,
  InspectorViewId,
  InspectorViewProps,
  InspectorViewRegistry,
} from '../../contracts/inspector';
import { CANONICAL_AIRFIELDS } from '../../domain/geo';
import { formatAltitude } from '../../domain/units';
import { selectActiveModel, selectForecastDate, useForecastStore } from '../../state';
import {
  downloadPointAnalysis,
  type PointExportFormat,
  type PointExportResult,
} from '../export';
import './inspectorDock.css';

export interface InspectorDockProps {
  readonly registry: InspectorViewRegistry;
  readonly onExport?: (format: PointExportFormat, result: PointExportResult) => void;
  readonly className?: string;
}

const STANDARD_TABS: readonly { readonly id: InspectorViewId; readonly label: string }[] = [
  { id: 'meteogram', label: 'Meteogram' },
  { id: 'skewt', label: 'Skew-T' },
  { id: 'split', label: 'Split' },
];

const COORD_MATCH_EPSILON = 1e-4;

function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function formatCoords(lat: number, lng: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lngHem = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latHem}, ${Math.abs(lng).toFixed(2)}°${lngHem}`;
}

function findMatchingPin(
  pins: readonly LocalPin[],
  airfield: Airfield | undefined,
  lat: number | null,
  lng: number | null,
): LocalPin | undefined {
  if (airfield) {
    const byAirfield = pins.find(
      (pin) => pin.airfieldId === airfield.id || pin.id === airfield.id,
    );
    if (byAirfield) return byAirfield;
  }
  if (lat !== null && lng !== null) {
    return pins.find(
      (pin) =>
        Math.abs(pin.lat - lat) < COORD_MATCH_EPSILON &&
        Math.abs(pin.lng - lng) < COORD_MATCH_EPSILON,
    );
  }
  return undefined;
}

export function InspectorDock({ registry, onExport, className }: InspectorDockProps) {
  const { state, actions } = useForecastStore();
  const [moreOpen, setMoreOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const moreDrawerId = useId();

  const {
    inspectorOpen,
    inspectorView,
    inspectorDock,
    selectedAnalysis,
    selectedPoint,
    pointLoading,
    pointError,
    day,
    hour,
    polar,
    stat,
    units,
    theme,
    localPins,
    manifest,
  } = state;

  useEffect(() => {
    if (!inspectorOpen) {
      setMoreOpen(false);
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (moreOpen) {
        setMoreOpen(false);
      } else {
        actions.setInspectorOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [inspectorOpen, moreOpen, actions]);

  const resolvedAirfield = useMemo<Airfield | undefined>(() => {
    if (selectedAnalysis?.airfield) return selectedAnalysis.airfield;
    if (selectedPoint?.kind === 'airfield') {
      const airfields = manifest?.airfields ?? CANONICAL_AIRFIELDS;
      return airfields.find((af) => af.id === selectedPoint.id);
    }
    return undefined;
  }, [selectedAnalysis, selectedPoint, manifest]);

  const activeLat = selectedAnalysis?.lat ?? selectedPoint?.lat ?? null;
  const activeLng = selectedAnalysis?.lng ?? selectedPoint?.lng ?? null;

  const matchingPin = useMemo(
    () => findMatchingPin(localPins, resolvedAirfield, activeLat, activeLng),
    [localPins, resolvedAirfield, activeLat, activeLng],
  );

  if (!inspectorOpen) {
    return null;
  }

  const activeModel = selectActiveModel({ day }).toUpperCase();
  const forecastDate = selectForecastDate({ day, manifest }) ?? (day === 0 ? 'Today' : `Day +${day}`);

  const title = resolvedAirfield
    ? resolvedAirfield.name
    : activeLat !== null && activeLng !== null
      ? formatCoords(activeLat, activeLng)
      : 'Point Inspector';

  const subtitleParts: string[] = [];
  if (activeLat !== null && activeLng !== null) {
    subtitleParts.push(formatCoords(activeLat, activeLng));
  }
  if (selectedAnalysis !== null && selectedAnalysis.inside_domain) {
    subtitleParts.push(`HSURF ${formatAltitude(selectedAnalysis.hsurf_m, units)}`);
  } else if (resolvedAirfield) {
    subtitleParts.push(`HSURF ${formatAltitude(resolvedAirfield.elev_m, units)}`);
  }
  subtitleParts.push(forecastDate);
  subtitleParts.push(formatHourClock(hour));
  subtitleParts.push(activeModel);

  const handleDockChange = (mode: InspectorDockMode) => {
    actions.setInspectorDock(mode);
    setMoreOpen(false);
  };

  const handleTabChange = (viewId: InspectorViewId) => {
    actions.setInspectorView(viewId);
    setMoreOpen(false);
  };

  const handlePinToggle = () => {
    if (matchingPin) {
      actions.removeLocalPin(matchingPin.id);
      setStatusMessage(`Removed pin for ${matchingPin.label}`);
      return;
    }
    if (resolvedAirfield) {
      const created = actions.addLocalPin({
        id: resolvedAirfield.id,
        label: resolvedAirfield.name,
        lat: resolvedAirfield.lat,
        lng: resolvedAirfield.lng,
        airfieldId: resolvedAirfield.id,
      });
      setStatusMessage(`Saved pin for ${created.label}`);
      return;
    }
    if (activeLat !== null && activeLng !== null) {
      const coordLabel = formatCoords(activeLat, activeLng);
      const created = actions.addLocalPin({
        id: `pt-${activeLat.toFixed(4)}-${activeLng.toFixed(4)}`,
        label: coordLabel,
        lat: activeLat,
        lng: activeLng,
      });
      setStatusMessage(`Saved pin for ${created.label}`);
    }
  };

  const handleExport = (format: PointExportFormat) => {
    if (!selectedAnalysis) return;
    const result = downloadPointAnalysis(selectedAnalysis, polar, units, format);
    onExport?.(format, result);
    setStatusMessage(`Exported ${format.toUpperCase()} (${result.filename})`);
  };

  const viewProps: InspectorViewProps = {
    analysis: selectedAnalysis,
    loading: pointLoading,
    error: pointError,
    day,
    hour,
    polar,
    stat,
    units,
    theme,
    dockMode: inspectorDock,
    onSelectHour: actions.setHour,
    onRetry: actions.retry,
  };

  const splitLayout: 'side-by-side' | 'stacked' | 'single' =
    inspectorView === 'split'
      ? inspectorDock === 'bottom'
        ? 'side-by-side'
        : 'stacked'
      : 'single';

  const renderRegisteredView = (id: InspectorViewId, fallbackLabel: string) => {
    const spec = registry.getView(id);
    if (!spec) {
      return (
        <div className="inspector-dock__missing-view" data-missing-view={id}>
          {fallbackLabel} view is not registered in this workbench.
        </div>
      );
    }
    return spec.render(viewProps);
  };

  const renderBody = () => {
    if (inspectorView === 'split') {
      const explicitSplit = registry.getView('split');
      if (explicitSplit) {
        return (
          <div className="inspector-dock__single" data-pane="split">
            {explicitSplit.render(viewProps)}
          </div>
        );
      }
      return (
        <div
          className="inspector-dock__split"
          data-layout={splitLayout}
          data-testid="inspector-split-container"
        >
          <div className="inspector-dock__pane" data-pane="meteogram">
            {renderRegisteredView('meteogram', 'Meteogram')}
          </div>
          <div className="inspector-dock__pane" data-pane="skewt">
            {renderRegisteredView('skewt', 'Skew-T')}
          </div>
        </div>
      );
    }
    return (
      <div className="inspector-dock__single" data-pane={inspectorView}>
        {renderRegisteredView(
          inspectorView,
          inspectorView === 'meteogram' ? 'Meteogram' : 'Skew-T',
        )}
      </div>
    );
  };

  const rootClassName = [
    'inspector-dock',
    `inspector-dock--${inspectorDock}`,
    `inspector-dock--view-${inspectorView}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const isPinned = matchingPin !== undefined;
  const canPin = activeLat !== null && activeLng !== null;
  const disclaimer = selectedAnalysis?.disclaimer ?? manifest?.disclaimer ?? null;

  return (
    <aside
      className={rootClassName}
      aria-label="Point analysis workbench"
      data-dock={inspectorDock}
      data-view={inspectorView}
      data-theme={theme}
      data-split-layout={splitLayout}
    >
      {/* Point Header & Dock Switch */}
      <header className="inspector-dock__header">
        <div className="inspector-dock__heading">
          <h2 className="inspector-dock__title" data-testid="inspector-title">
            {title}
          </h2>
          <div className="inspector-dock__sub" data-testid="inspector-subtitle">
            {subtitleParts.join(' · ')}
          </div>
        </div>

        <div className="inspector-dock__header-actions">
          <div
            className="inspector-dock__seg-group"
            role="group"
            aria-label="Dock position"
          >
            <button
              type="button"
              className="inspector-dock__seg-btn"
              data-dock="side"
              aria-pressed={inspectorDock === 'side'}
              title="Dock beside map (best for vertical Skew-T)"
              onClick={() => handleDockChange('side')}
            >
              Side
            </button>
            <button
              type="button"
              className="inspector-dock__seg-btn"
              data-dock="bottom"
              aria-pressed={inspectorDock === 'bottom'}
              title="Dock beneath map (best for side-by-side Split & cross-sections)"
              onClick={() => handleDockChange('bottom')}
            >
              Bottom
            </button>
          </div>

          <button
            type="button"
            className="inspector-dock__btn"
            aria-label="Close inspector"
            onClick={() => actions.setInspectorOpen(false)}
          >
            Close
          </button>
        </div>
      </header>

      {/* Extensible View Registry Tab Strip */}
      <div className="inspector-dock__tabs-bar">
        <div
          className="inspector-dock__seg-group"
          role="tablist"
          aria-label="Point analysis views"
        >
          {STANDARD_TABS.map((tab) => {
            const spec = registry.getView(tab.id);
            const label = spec?.label ?? tab.label;
            const selected = inspectorView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className="inspector-dock__seg-btn"
                data-view={tab.id}
                aria-selected={selected}
                aria-pressed={selected}
                onClick={() => handleTabChange(tab.id)}
              >
                {label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className={`inspector-dock__btn${moreOpen ? ' inspector-dock__btn--active' : ''}`}
          aria-expanded={moreOpen}
          aria-controls={moreDrawerId}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen((prev) => !prev)}
        >
          + More ▾
        </button>

        {moreOpen && (
          <div
            id={moreDrawerId}
            className="inspector-dock__more-pop"
            role="dialog"
            aria-label="Upcoming pluggable displays"
            data-placement={inspectorDock === 'bottom' ? 'top' : 'bottom'}
          >
            <div className="inspector-dock__more-title">Extensible display slots</div>
            <div className="inspector-dock__more-hint">
              New views plug into this dock (Side or Bottom) synced to the map cursor and hour
              without competing with map overlays.
            </div>
            {registry.upcomingSlots.map((slot) => (
              <div
                key={slot.id}
                className="inspector-dock__future-slot"
                aria-disabled="true"
                data-slot-id={slot.id}
              >
                <div className="inspector-dock__future-slot-copy">
                  <span className="inspector-dock__future-slot-label">{slot.label}</span>
                  <span className="inspector-dock__future-slot-desc">{slot.description}</span>
                </div>
                <span className="inspector-dock__future-badge">{slot.targetIteration}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Active Registered View Pane(s) */}
      <div className="inspector-dock__body" role="tabpanel" aria-label={`${inspectorView} view`}>
        {renderBody()}
      </div>

      {/* Action Footer: Local Pin Toggle + CSV/JSON Export + Attribution */}
      <footer className="inspector-dock__footer">
        <div className="inspector-dock__footer-row">
          <button
            type="button"
            className={`inspector-dock__btn${isPinned ? ' inspector-dock__btn--active' : ''}`}
            disabled={!canPin}
            aria-pressed={isPinned}
            data-pinned={String(isPinned)}
            data-testid="inspector-pin-btn"
            onClick={handlePinToggle}
          >
            {isPinned ? 'Remove pin' : 'Save pin'}
          </button>

          <div className="inspector-dock__export-group">
            <button
              type="button"
              className="inspector-dock__btn"
              disabled={!selectedAnalysis}
              data-testid="inspector-export-csv"
              onClick={() => handleExport('csv')}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="inspector-dock__btn"
              disabled={!selectedAnalysis}
              data-testid="inspector-export-json"
              onClick={() => handleExport('json')}
            >
              Export JSON
            </button>
          </div>
        </div>

        {statusMessage && (
          <div className="inspector-dock__status" role="status" aria-live="polite">
            {statusMessage}
          </div>
        )}

        {disclaimer && (
          <div className="inspector-dock__disclaimer" data-testid="inspector-disclaimer">
            {disclaimer}
          </div>
        )}
      </footer>
    </aside>
  );
}
