import { useEffect } from 'react';
import type { BasemapBackend, BasemapStyle } from '../../contracts/basemap';
import {
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  selectEffectiveBasemapBackend,
  useForecastStore,
} from '../../state';
import '../../styles/tokens.css';
import './chrome.css';

export interface MapLayoutPopoverProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly id?: string;
  readonly className?: string;
}

const STYLES: readonly { readonly id: BasemapStyle; readonly osmLabel: string; readonly gmapsLabel: string }[] = [
  { id: 'terrain', osmLabel: 'Terrain', gmapsLabel: 'Terrain' },
  { id: 'roads', osmLabel: 'Roads', gmapsLabel: 'Hybrid' },
  { id: 'satellite', osmLabel: 'Satellite', gmapsLabel: 'Satellite' },
];

export function MapLayoutPopover({
  open,
  onClose,
  id = 'map-layout-popover',
  className,
}: MapLayoutPopoverProps) {
  const { state, actions } = useForecastStore();

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const { basemapLayout, env } = state;
  const effectiveBackend = selectEffectiveBasemapBackend(state);
  const osmAvailable = env.enableLiveTiles;
  const gmapsAvailable = env.enableLiveTiles && env.enableGmapsBasemap;

  const backends: readonly {
    readonly id: BasemapBackend;
    readonly label: string;
    readonly enabled: boolean;
    readonly title: string;
  }[] = [
    {
      id: 'offline-relief',
      label: 'Offline relief',
      enabled: true,
      title: 'Bundled Alpine terrain relief (default, works 100% offline)',
    },
    {
      id: 'osm',
      label: 'OSM',
      enabled: osmAvailable,
      title: osmAvailable
        ? 'OpenStreetMap live tiles'
        : 'Disabled: set ENABLE_LIVE_TILES=true to opt in to OpenStreetMap live tiles',
    },
    {
      id: 'gmaps',
      label: 'Google Maps',
      enabled: gmapsAvailable,
      title: gmapsAvailable
        ? 'Google Maps basemap tiles'
        : 'Disabled: set ENABLE_LIVE_TILES=true and ENABLE_GMAPS_BASEMAP=true to opt in to Google Maps tiles',
    },
  ];

  const fallbackActive = basemapLayout.backend !== effectiveBackend;

  return (
    <div
      id={id}
      className={`wn-map-layout-popover${className ? ` ${className}` : ''}`}
      role="dialog"
      aria-label="Customize map layout"
    >
      <div className="wn-popover-hdr">
        <span>Customize map layout</span>
        <button
          type="button"
          className="wn-btn-secondary wn-popover-done"
          onClick={onClose}
        >
          Done
        </button>
      </div>

      <div className="wn-popover-section">
        <span className="wn-popover-label">Basemap backend</span>
        <div className="wn-seg-group is-full" role="group" aria-label="Basemap backend">
          {backends.map((item) => (
            <button
              key={item.id}
              type="button"
              className="wn-seg-btn"
              data-backend={item.id}
              disabled={!item.enabled}
              aria-pressed={effectiveBackend === item.id}
              title={item.title}
              onClick={() => {
                if (item.enabled) {
                  actions.setBasemapLayout({ backend: item.id });
                }
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="wn-popover-section">
        <span className="wn-popover-label">Base style</span>
        <div className="wn-seg-group is-full" role="group" aria-label="Basemap style">
          {STYLES.map((styleSpec) => (
            <button
              key={styleSpec.id}
              type="button"
              className="wn-seg-btn"
              data-style={styleSpec.id}
              aria-pressed={basemapLayout.style === styleSpec.id}
              onClick={() => actions.setBasemapLayout({ style: styleSpec.id })}
            >
              {effectiveBackend === 'gmaps' ? styleSpec.gmapsLabel : styleSpec.osmLabel}
            </button>
          ))}
        </div>
      </div>

      <div className="wn-popover-section">
        <span className="wn-popover-label">Map features</span>
        <div className="wn-popover-checks">
          <label className="wn-toggle-row">
            <input
              type="checkbox"
              checked={basemapLayout.showAirfields}
              onChange={(e) => actions.setBasemapLayout({ showAirfields: e.target.checked })}
            />
            <span>Airfields</span>
          </label>
          <label className="wn-toggle-row">
            <input
              type="checkbox"
              checked={basemapLayout.showLabels}
              onChange={(e) => actions.setBasemapLayout({ showLabels: e.target.checked })}
            />
            <span>Borders &amp; labels</span>
          </label>
          <label className="wn-toggle-row">
            <input
              type="checkbox"
              checked={basemapLayout.showBoundary}
              onChange={(e) => actions.setBasemapLayout({ showBoundary: e.target.checked })}
            />
            <span>ICON-CH domain</span>
          </label>
        </div>
      </div>

      <div className="wn-popover-section">
        <label className="wn-opacity-header" htmlFor="wn-overlay-opacity-slider">
          <span>Overlay opacity</span>
          <span className="wn-opacity-value">{basemapLayout.overlayOpacity}%</span>
        </label>
        <input
          id="wn-overlay-opacity-slider"
          type="range"
          className="wn-opacity-slider"
          min={OVERLAY_OPACITY_MIN}
          max={OVERLAY_OPACITY_MAX}
          step={1}
          value={basemapLayout.overlayOpacity}
          aria-label="Overlay opacity"
          aria-valuetext={`${basemapLayout.overlayOpacity}%`}
          onChange={(e) => {
            const next = Number.parseInt(e.target.value, 10);
            if (Number.isInteger(next)) {
              actions.setBasemapLayout({ overlayOpacity: next });
            }
          }}
        />
      </div>

      <div className="wn-popover-section">
        <label className="wn-toggle-row">
          <input
            type="checkbox"
            checked={basemapLayout.cvdSafe}
            onChange={(e) => actions.setBasemapLayout({ cvdSafe: e.target.checked })}
          />
          <span>Colorblind-safe palette (CVD)</span>
        </label>
      </div>

      <div className="wn-popover-note" data-testid="basemap-optin-note">
        {fallbackActive && (
          <div>
            <strong>Offline fallback active:</strong> requested <code>{basemapLayout.backend}</code>{' '}
            is disabled; rendering bundled offline Alpine relief.
          </div>
        )}
        {!osmAvailable && !gmapsAvailable ? (
          <div>
            <strong>Offline relief default:</strong> zero external tile fetches. Live{' '}
            <strong>OSM</strong> and <strong>Google Maps</strong> backends are disabled until you
            opt in with <code>ENABLE_LIVE_TILES=true</code> and{' '}
            <code>ENABLE_GMAPS_BASEMAP=true</code>.
          </div>
        ) : !gmapsAvailable ? (
          <div>
            <strong>OSM live tiles enabled.</strong> <strong>Google Maps</strong> remains disabled
            until you opt in with <code>ENABLE_GMAPS_BASEMAP=true</code>.
          </div>
        ) : (
          <div>
            <strong>Live tiles enabled:</strong> Offline relief, OSM, and Google Maps basemaps are
            all available.
          </div>
        )}
      </div>
    </div>
  );
}
