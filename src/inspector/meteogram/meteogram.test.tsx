import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EnsembleStat,
  GliderPolar,
  PointAnalysisResponse,
  UnitSystem,
} from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS } from '../../domain/geo';
import { computeAglM } from '../../domain/layers';
import {
  formatAltitude,
  formatLayerValue,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
} from '../../domain/units';
import { buildMeteogramKpis, MeteogramSvg, meteogramViewSpec } from './MeteogramSvg';

interface NodeFsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function readMeteogramFile(filename: string): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Node builtin fs/path unavailable in test runtime');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), 'src/inspector/meteogram', filename), 'utf8');
}

function makeAnalysis(overrides: Partial<PointAnalysisResponse> = {}): PointAnalysisResponse {
  const samedan = CANONICAL_AIRFIELDS[0]!;
  const hours = [...DAYLIGHT_HOURS];
  const wstar = [0.2, 0.8, 1.5, 2.3, 3.0, 3.4, 3.6, 3.2, 2.6, 1.8, 0.9, 0.3];
  const hcrit_msl = [1850, 2150, 2500, 2900, 3250, 3500, 3650, 3450, 3200, 2850, 2400, 1950];
  const hcrit_agl = hcrit_msl.map((m) => computeAglM(m, samedan.elev_m));
  const xcBase = [0, 50, 74, 94, 110, 120, 126, 116, 100, 78, 54, 0];

  return {
    lat: samedan.lat,
    lng: samedan.lng,
    hsurf_m: samedan.elev_m,
    inside_domain: true,
    model: 'icon-ch1',
    day: 0,
    airfield: samedan,
    attribution: SAMPLE_ATTRIBUTION,
    disclaimer: SAMPLE_DISCLAIMER,
    hours,
    pfd_by_polar: {
      club: { p10: 400, p50: 490, p90: 570 },
      '15m': { p10: 470, p50: 570, p90: 660 },
      '18m': { p10: 530, p50: 650, p90: 740 },
      open: { p10: 605, p50: 735, p90: 845 },
    },
    wstar,
    wstar_p10: wstar.map((v) => Number(Math.max(0, v - 0.35).toFixed(2))),
    wstar_p90: wstar.map((v) => Number((v + 0.4).toFixed(2))),
    hcrit_msl,
    hcrit_agl,
    hcrit_p10_msl: hcrit_msl.map((m) => Math.max(samedan.elev_m, m - 225)),
    hcrit_p90_msl: hcrit_msl.map((m) => m + 250),
    xc_by_polar: {
      club: xcBase.map((v) => Math.round(v * 0.8)),
      '15m': xcBase.map((v) => Math.round(v * 0.92)),
      '18m': xcBase,
      open: xcBase.map((v) => Math.round(v * 1.13)),
    },
    skewt_by_hour: {},
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('meteogramViewSpec & MeteogramSvg', () => {
  it('exposes InspectorViewSpec contract with id="meteogram" and hour-scrub support', () => {
    expect(meteogramViewSpec.id).toBe('meteogram');
    expect(meteogramViewSpec.label).toBe('Meteogram');
    expect(meteogramViewSpec.supportsHourScrub).toBe(true);
    expect(typeof meteogramViewSpec.render).toBe('function');
  });

  it('maintains zero rounding drift against src/domain/units.ts across all 4 polars, Metric/Aviation, and p10/p50/p90/spread', () => {
    const analysis = makeAnalysis();
    const polars: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];
    const unitsList: readonly UnitSystem[] = ['metric', 'aviation'];
    const stats: readonly EnsembleStat[] = ['p10', 'p50', 'p90', 'spread'];

    for (const polar of polars) {
      for (const units of unitsList) {
        for (const stat of stats) {
          const kpis = buildMeteogramKpis(analysis, 14, polar, stat, units);
          const expectedPfdVal =
            stat === 'spread'
              ? analysis.pfd_by_polar[polar].p90 - analysis.pfd_by_polar[polar].p10
              : analysis.pfd_by_polar[polar][stat];
          expect(kpis.pfdFormatted).toBe(formatLayerValue('pfd', expectedPfdVal, units, { stat }));
          expect(kpis.polarShortLabel).toBe(GLIDER_POLARS[polar].shortLabel);
          expect(kpis.hcritMslFormatted).toBe(`${formatAltitude(analysis.hcrit_msl[6]!, units)} MSL`);
          expect(kpis.hcritAglFormatted).toBe(`${formatAltitude(analysis.hcrit_agl[6]!, units)} AGL`);
          expect(kpis.xcFormatted).toBe(
            formatLayerValue('xc', analysis.xc_by_polar[polar][6]!, units, { stat }),
          );
          expect(kpis.formulaTooltip).toBe(OD4_FORMULA_TOOLTIP);
        }
      }
    }
  });

  it('renders 12 interactive 08:00-19:00 hour columns, syncs selection, and handles loading/null states', () => {
    const analysis = makeAnalysis();
    const onSelectHour = vi.fn();

    const { rerender } = render(
      <MeteogramSvg
        analysis={analysis}
        loading={false}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="light"
        dockMode="side"
        onSelectHour={onSelectHour}
      />,
    );

    for (const hr of DAYLIGHT_HOURS) {
      expect(screen.getByTestId(`meteogram-hour-col-${hr}`)).toBeTruthy();
      expect(screen.getByTestId(`meteogram-wstar-bar-${hr}`)).toBeTruthy();
    }
    expect(screen.getByTestId('meteogram-svg').getAttribute('role')).toBe('group');
    expect(screen.getByTestId('meteogram-hcrit-line')).toBeTruthy();
    expect(screen.getByTestId('meteogram-hsurf-band')).toBeTruthy();

    fireEvent.click(screen.getByTestId('meteogram-hour-col-11'));
    expect(onSelectHour).toHaveBeenCalledWith(11);

    fireEvent.keyDown(screen.getByTestId('meteogram-hour-col-11'), { key: 'Enter' });
    expect(onSelectHour).toHaveBeenCalledWith(11);

    // Loading state
    rerender(
      <MeteogramSvg
        analysis={null}
        loading={true}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="dark"
        dockMode="bottom"
      />,
    );
    expect(screen.getByText(/Loading point meteogram/i)).toBeTruthy();

    // Empty selection state
    rerender(
      <MeteogramSvg
        analysis={null}
        loading={false}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="dark"
        dockMode="bottom"
      />,
    );
    expect(screen.getByText(/Select a point on the map/i)).toBeTruthy();
  });

  it('scrubs across multiple hours on repeated ArrowRight/ArrowLeft presses with roving tabindex and focus transfer', () => {
    const analysis = makeAnalysis();

    function ControlledMeteogram() {
      const [hour, setHour] = useState(14);
      return (
        <MeteogramSvg
          analysis={analysis}
          loading={false}
          error={null}
          day={0}
          hour={hour}
          polar="18m"
          stat="p50"
          units="metric"
          theme="light"
          dockMode="side"
          onSelectHour={setHour}
        />
      );
    }

    render(<ControlledMeteogram />);

    const col14 = screen.getByTestId('meteogram-hour-col-14');
    const col15 = screen.getByTestId('meteogram-hour-col-15');
    const col16 = screen.getByTestId('meteogram-hour-col-16');

    // Roving tabindex: only active hour column is in the tab order.
    expect(col14.getAttribute('tabindex')).toBe('0');
    expect(col15.getAttribute('tabindex')).toBe('-1');

    // Real keyboard user focuses active column and presses ArrowRight three times on document.activeElement.
    col14.focus();
    expect(document.activeElement).toBe(col14);

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('15');
    expect(document.activeElement).toBe(col15);
    expect(col15.getAttribute('tabindex')).toBe('0');
    expect(col14.getAttribute('tabindex')).toBe('-1');

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('16');
    expect(document.activeElement).toBe(col16);

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('17');
    expect(document.activeElement).toBe(screen.getByTestId('meteogram-hour-col-17'));

    // Repeated ArrowLeft presses walk back cleanly across multiple hours.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('16');
    expect(document.activeElement).toBe(col16);

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('15');
    expect(document.activeElement).toBe(col15);

    // Even if keyDown events continue targeting the original element without moving focus,
    // stepping from activeIndex still advances monotonically.
    fireEvent.keyDown(col14, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('16');
    fireEvent.keyDown(col14, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('17');

    // Home / End and boundary guards (08:00..19:00).
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('19');
    expect(document.activeElement).toBe(screen.getByTestId('meteogram-hour-col-19'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('19');

    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('8');
    expect(document.activeElement).toBe(screen.getByTestId('meteogram-hour-col-8'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByTestId('meteogram-svg').getAttribute('data-active-hour')).toBe('8');
  });

  it('renders fluid SVG with preserveAspectRatio="xMidYMid meet" and zero legacy height caps across side and bottom docks', () => {
    const analysis = makeAnalysis();
    const { rerender } = render(
      <MeteogramSvg
        analysis={analysis}
        loading={false}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="light"
        dockMode="side"
      />,
    );

    const sideSvg = screen.getByTestId('meteogram-svg');
    expect(sideSvg.getAttribute('viewBox')).toBe('0 0 360 204');
    expect(sideSvg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(sideSvg.getAttribute('style')).toBeNull();

    rerender(
      <MeteogramSvg
        analysis={analysis}
        loading={false}
        error={null}
        day={0}
        hour={14}
        polar="18m"
        stat="p50"
        units="metric"
        theme="dark"
        dockMode="bottom"
      />,
    );

    const bottomSvg = screen.getByTestId('meteogram-svg');
    expect(bottomSvg.getAttribute('viewBox')).toBe('0 0 360 204');
    expect(bottomSvg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(bottomSvg.getAttribute('style')).toBeNull();
  });

  it('enforces fluid Side-dock aspect ratio, Bottom-dock height-bounded flex scaling, and pane-scoped @container 4-column KPI reflow in meteogram.css', () => {
    const css = readMeteogramFile('meteogram.css');

    // Zero legacy hardcoded height caps (198px, 156px, 320px, 260px)
    expect(css).not.toMatch(/\bheight:\s*198px\b/);
    expect(css).not.toMatch(/\bheight:\s*156px\b/);
    expect(css).not.toMatch(/\b(?:max-)?height:\s*(?:320|260)px\b/);

    // Fluid Side-dock SVG scaling matching live viewBox (360 / 204)
    expect(css).toMatch(
      /\.meteogram-svg\s*\{[^}]*width:\s*100%;[^}]*height:\s*auto;[^}]*aspect-ratio:\s*360\s*\/\s*204;[^}]*max-height:\s*min\(62vh,\s*520px\);[^}]*display:\s*block;/s,
    );

    // Bottom-dock flex-fill container and safe 120px SVG floor keyed on .inspector-dock[data-dock="bottom"]
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.meteogram-view[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*0;/s,
    );
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.meteogram-chart-card[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*min-content;/s,
    );
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.meteogram-svg[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*120px;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*max-height:\s*100%;/s,
    );

    // Mobile <= 720px reverts Bottom-dock SVG to auto-height aspect-ratio flow without desktop min-height floor
    const mobileBlockMatch = css.match(/@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*)\}\s*$/);
    expect(mobileBlockMatch, 'Expected @media (max-width: 720px) block in meteogram.css').not.toBeNull();
    expect(mobileBlockMatch![1]).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.meteogram-svg[^{]*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*min-height:\s*0;[^}]*height:\s*auto;[^}]*aspect-ratio:\s*360\s*\/\s*204;/s,
    );

    // Default 2-column KPI grid without container-type on .meteogram-kpis itself
    const kpiRuleMatch = css.match(/\.meteogram-kpis\s*\{([^}]*)\}/);
    expect(kpiRuleMatch).not.toBeNull();
    expect(kpiRuleMatch![1]).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(kpiRuleMatch![1]).not.toMatch(/container-type/);

    // Unnamed pane-scoped @container (min-width: 580px) promotes KPIs to 4 columns (never named inspector-dock)
    expect(css).not.toMatch(/@container\s+inspector-dock/);
    expect(css).toMatch(
      /@container\s*\(\s*min-width:\s*580px\s*\)\s*\{\s*\.meteogram-kpis\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/s,
    );
  });
});
