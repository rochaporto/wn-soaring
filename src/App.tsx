import { useEffect, useMemo, useState } from 'react';
import { createForecastDataClient } from './contracts/clientFactory';
import {
  SAMPLE_DISCLAIMER,
  SOARING_LAYERS,
  type ThemeMode,
} from './contracts/types';
import { getLayerPalette, type PaletteMode } from './domain/palettes';
import {
  ALPINE_AIRFIELDS,
  DEFAULT_FORECAST_BASE_DATE_UTC,
  formatForecastDate,
} from './domain/soaring';

export function App() {
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('standard');

  const client = useMemo(() => createForecastDataClient(), []);
  const forecastDate = formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 0);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  return (
    <div
      style={{
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg)',
        color: 'var(--fg)',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          padding: '10px 16px',
          background: 'var(--card)',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <strong>Alpine Soaring Forecast</strong>
          <span
            style={{
              padding: '3px 8px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              border: '1px solid var(--accent-border)',
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {forecastDate}
          </span>
          <span
            style={{
              padding: '3px 8px',
              borderRadius: 'var(--radius-pill)',
              background: 'var(--success-bg)',
              color: 'var(--success)',
              fontWeight: 600,
            }}
          >
            provider: {client.mode}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={() =>
              setPaletteMode((prev) =>
                prev === 'standard' ? 'cvd' : 'standard',
              )
            }
            style={{
              padding: '5px 10px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              cursor: 'pointer',
            }}
          >
            Palette: {paletteMode === 'cvd' ? 'CVD-safe' : 'Standard'}
          </button>
          <button
            type="button"
            onClick={() =>
              setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))
            }
            style={{
              padding: '5px 10px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              cursor: 'pointer',
            }}
          >
            Theme: {theme === 'light' ? 'Light' : 'Dark'}
          </button>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          padding: '20px 16px',
          maxWidth: '960px',
          width: '100%',
          margin: '0 auto',
          display: 'grid',
          gap: '16px',
          alignContent: 'start',
        }}
      >
        <section
          style={{
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-lg)',
            padding: '16px',
            boxShadow: 'var(--shadow)',
          }}
        >
          <h1 style={{ margin: '0 0 8px', fontSize: '18px' }}>
            Core Soaring Domain &amp; Contracts Ready
          </h1>
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            Bootstrap shell wired to typed contracts, EPSG:3857 z=7 Alpine
            domain ({ALPINE_AIRFIELDS.length} reference airfields), quantized
            uint8 layer decoders, and WCAG AA theme tokens.
          </p>
        </section>

        <section
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '12px',
          }}
        >
          {SOARING_LAYERS.map((layer) => {
            const palette = getLayerPalette(layer, paletteMode);
            return (
              <div
                key={layer}
                style={{
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-lg)',
                  padding: '12px',
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: '8px' }}>
                  {palette.titleMetric}
                </div>
                <div style={{ display: 'flex', gap: '4px' }}>
                  {palette.bands.map((band) => (
                    <span
                      key={band.index}
                      title={`${band.labelMetric} (${band.hex})`}
                      style={{
                        flex: 1,
                        height: '16px',
                        borderRadius: '3px',
                        background: band.hex,
                        opacity: band.transparent ? 0.35 : 1,
                        border: '1px solid var(--border)',
                      }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      </main>

      <footer
        style={{
          padding: '8px 16px',
          background: 'var(--surface)',
          borderTop: '1px solid var(--border)',
          color: 'var(--muted)',
          fontSize: '11.5px',
        }}
      >
        {SAMPLE_DISCLAIMER}
      </footer>
    </div>
  );
}
