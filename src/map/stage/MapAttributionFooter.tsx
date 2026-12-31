import { useId, useState } from 'react';
import type { BasemapStyle } from '../../contracts/basemap';
import type { DataMode } from '../../contracts/forecast';
import { OD4_FORMULA_TOOLTIP, SAMPLE_ATTRIBUTION } from '../../domain/units';
import type { HudLayout } from './hudLayout';

export const SAFETY_DISCLAIMER_TEXT =
  'v1 thermal layers only — verify official wind, cloud & rain briefings';

export interface MapAttributionFooterProps {
  readonly dataMode: DataMode;
  readonly sourceLabel?: string;
  readonly basemapLabel: string;
  readonly basemapStyle: BasemapStyle;
  readonly layout: HudLayout;
}

export function MapAttributionFooter({
  dataMode,
  sourceLabel,
  basemapLabel,
  basemapStyle,
  layout,
}: MapAttributionFooterProps) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tooltipId = useId();

  return (
    <footer
      className="wf2-attribution-footer"
      style={{
        bottom: `${layout.attributionBottomPx}px`,
        left: `${layout.attributionLeftPx}px`,
        maxWidth: `${layout.attributionMaxWidthPx}px`,
      }}
      aria-label="Map attribution and safety disclaimer"
      data-testid="map-attribution-footer"
      data-dock-layout={layout.mode}
    >
      {dataMode === 'sample' ? (
        <span className="wf2-sample-badge" data-testid="sample-mode-badge">
          {SAMPLE_ATTRIBUTION}
        </span>
      ) : (
        <strong>{sourceLabel ?? 'Source: MeteoSwiss OGD (CC-BY)'}</strong>
      )}

      <span aria-hidden="true">·</span>
      <span>
        <strong>
          Map: {basemapLabel} ({basemapStyle})
        </strong>
      </span>
      <span aria-hidden="true">·</span>
      <span>{SAFETY_DISCLAIMER_TEXT}</span>

      <span
        className="wf2-od4-wrap"
        onMouseEnter={() => setTooltipOpen(true)}
        onMouseLeave={() => setTooltipOpen(false)}
      >
        <button
          type="button"
          className="wf2-od4-trigger"
          aria-expanded={tooltipOpen}
          aria-describedby={tooltipOpen ? tooltipId : undefined}
          title={OD4_FORMULA_TOOLTIP}
          data-testid="od4-tooltip-trigger"
          onFocus={() => setTooltipOpen(true)}
          onBlur={() => setTooltipOpen(false)}
          onClick={() => setTooltipOpen((prev) => !prev)}
        >
          OD-4 BL wind/LCL
        </button>
        {tooltipOpen && (
          <div
            id={tooltipId}
            role="tooltip"
            className="wf2-od4-popover"
            data-testid="od4-tooltip-content"
          >
            {OD4_FORMULA_TOOLTIP}
          </div>
        )}
      </span>
    </footer>
  );
}
