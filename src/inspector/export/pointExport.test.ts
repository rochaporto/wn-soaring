import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GliderPolar,
  PointAnalysisResponse,
  SkewTProfile,
  UnitSystem,
} from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS } from '../../domain/geo';
import {
  convertAltitude,
  convertWstar,
  convertXcSpeed,
  formatAltitude,
  formatAltitudePair,
  formatWstar,
  formatXcSpeed,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
} from '../../domain/units';
import {
  buildPointAnalysisExportPayload,
  buildPointExportFilename,
  downloadPointAnalysis,
  downloadTextFile,
  formatPointAnalysisCsv,
  formatPointAnalysisJson,
  type PointAnalysisExportPayload,
} from './pointExport';

const LEVEL_COUNT = 25;

function makeSkewTProfile(hour: number, hsurfM: number, hcritMslM: number): SkewTProfile {
  const p_hpa: number[] = [];
  const alt_m: number[] = [];
  const t_c: number[] = [];
  const td_c: number[] = [];
  const u_ms: number[] = [];
  const v_ms: number[] = [];

  for (let i = 0; i < LEVEL_COUNT; i += 1) {
    const p = Math.round(1000 - (i * 700) / (LEVEL_COUNT - 1));
    const alt = Math.round(hsurfM + i * 320);
    const temp = Number((20 - i * 1.9 + (hour - 8) * 0.25).toFixed(1));
    const dew = Number((temp - 6.5 - i * 0.1).toFixed(1));
    p_hpa.push(p);
    alt_m.push(alt);
    t_c.push(temp);
    td_c.push(dew);
    u_ms.push(Number((2.5 + i * 0.4).toFixed(1)));
    v_ms.push(Number((-1.2 + i * 0.15).toFixed(1)));
  }

  return {
    hour,
    p_hpa,
    alt_m,
    t_c,
    td_c,
    u_ms,
    v_ms,
    lcl_m: hcritMslM + 180,
    zero_lvl_m: 3650,
    hcrit_msl_m: hcritMslM,
    bl_wind_kt: 11,
    bl_wind_dir_deg: 245,
  };
}

function makeSampleAnalysis(
  overrides: Partial<PointAnalysisResponse> = {},
): PointAnalysisResponse {
  const samedan = CANONICAL_AIRFIELDS[0]!;
  const hours = [...DAYLIGHT_HOURS];
  const wstar = [0.2, 0.7, 1.4, 2.2, 2.9, 3.3, 3.4, 3.1, 2.5, 1.7, 0.9, 0.3];
  const wstar_p10 = wstar.map((v) => Number(Math.max(0, v - 0.4).toFixed(2)));
  const wstar_p90 = wstar.map((v) => Number((v + 0.45).toFixed(2)));
  const hcrit_msl = [1850, 2100, 2450, 2850, 3200, 3450, 3550, 3400, 3150, 2800, 2350, 1950];
  const hcrit_agl = hcrit_msl.map((m) => Math.max(0, m - samedan.elev_m));
  const hcrit_p10_msl = hcrit_msl.map((m) => Math.max(samedan.elev_m, m - 250));
  const hcrit_p90_msl = hcrit_msl.map((m) => m + 275);
  const xcBase = [0, 48, 72, 92, 108, 118, 122, 114, 98, 76, 52, 0];

  const skewt_by_hour: Record<number, SkewTProfile> = {};
  for (let i = 0; i < hours.length; i += 1) {
    const hr = hours[i]!;
    skewt_by_hour[hr] = makeSkewTProfile(hr, samedan.elev_m, hcrit_msl[i]!);
  }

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
      club: { p10: 410, p50: 495, p90: 575 },
      '15m': { p10: 480, p50: 575, p90: 660 },
      '18m': { p10: 530, p50: 645, p90: 735 },
      open: { p10: 610, p50: 730, p90: 840 },
    },
    wstar,
    wstar_p10,
    wstar_p90,
    hcrit_msl,
    hcrit_agl,
    hcrit_p10_msl,
    hcrit_p90_msl,
    xc_by_polar: {
      club: xcBase.map((v) => Math.round(v * 0.8)),
      '15m': xcBase.map((v) => Math.round(v * 0.92)),
      '18m': xcBase,
      open: xcBase.map((v) => Math.round(v * 1.13)),
    },
    skewt_by_hour,
    ...overrides,
  };
}

/** RFC 4180 CSV parser for strict rectangular verification in tests. */
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  expect(inQuotes).toBe(false);
  return rows;
}

describe('pointExport: deterministic JSON & CSV serialization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces byte-identical JSON across repeated calls and preserves metadata, hourly series, and 25-level Skew-T arrays', () => {
    const analysis = makeSampleAnalysis();
    const json1 = formatPointAnalysisJson(analysis, '18m', 'metric');
    const json2 = formatPointAnalysisJson(analysis, '18m', 'metric');
    expect(json1).toBe(json2);
    expect(json1.endsWith('\n')).toBe(true);

    const parsed = JSON.parse(json1) as PointAnalysisExportPayload;
    expect(parsed.schema_version).toBe(1);
    expect(parsed.format).toBe('wn-soaring-point-analysis');
    expect(parsed.metadata).toEqual({
      point_id: 'LSZS',
      label: 'Samedan (LSZS)',
      lat: analysis.lat,
      lng: analysis.lng,
      hsurf_m: analysis.hsurf_m,
      hsurf_display: formatAltitude(analysis.hsurf_m, 'metric'),
      inside_domain: true,
      model: 'icon-ch1',
      day: 0,
      airfield: analysis.airfield,
      polar: '18m',
      polar_label: '18m class',
      units: 'metric',
      attribution: SAMPLE_ATTRIBUTION,
      disclaimer: SAMPLE_DISCLAIMER,
    });

    expect(parsed.daily_pfd.active_polar).toBe('18m');
    expect(parsed.daily_pfd.p10_km).toBe(530);
    expect(parsed.daily_pfd.p50_km).toBe(645);
    expect(parsed.daily_pfd.p90_km).toBe(735);
    expect(parsed.daily_pfd.by_polar).toEqual(analysis.pfd_by_polar);

    expect(parsed.hourly).toHaveLength(12);
    expect(parsed.hourly[6]).toEqual({
      hour: 14,
      time_local: '14:00',
      wstar_ms: 3.4,
      wstar_display: formatWstar(3.4, 'metric'),
      wstar_p10_ms: 3.0,
      wstar_p90_ms: 3.85,
      hcrit_msl_m: 3550,
      hcrit_agl_m: 3550 - analysis.hsurf_m,
      hcrit_display: formatAltitudePair(3550, 3550 - analysis.hsurf_m, 'metric'),
      hcrit_p10_msl_m: 3300,
      hcrit_p90_msl_m: 3825,
      xc_kmh: 122,
      xc_display: formatXcSpeed(122, 'metric'),
      xc_by_polar_kmh: {
        club: Math.round(122 * 0.8),
        '15m': Math.round(122 * 0.92),
        '18m': 122,
        open: Math.round(122 * 1.13),
      },
    });

    const skewtKeys = Object.keys(parsed.skewt_by_hour);
    expect(skewtKeys).toEqual(DAYLIGHT_HOURS.map(String));
    const profile14 = parsed.skewt_by_hour['14']!;
    expect(profile14.p_hpa).toHaveLength(25);
    expect(profile14.alt_m).toHaveLength(25);
    expect(profile14.t_c).toHaveLength(25);
    expect(profile14.td_c).toHaveLength(25);
    expect(profile14.u_ms).toHaveLength(25);
    expect(profile14.v_ms).toHaveLength(25);
    expect(profile14.lcl_m).toBe(analysis.skewt_by_hour[14]!.lcl_m);
    expect(profile14.zero_lvl_m).toBe(analysis.skewt_by_hour[14]!.zero_lvl_m);
    expect(profile14.bl_wind_kt).toBe(11);
    expect(profile14.bl_wind_dir_deg).toBe(245);
  });

  it('formats aviation display units and respects active polar in JSON export', () => {
    const analysis = makeSampleAnalysis();
    const payload = buildPointAnalysisExportPayload(analysis, 'club', 'aviation');

    expect(payload.metadata.polar).toBe('club');
    expect(payload.metadata.polar_label).toBe('Club class');
    expect(payload.metadata.units).toBe('aviation');
    expect(payload.metadata.hsurf_display).toBe(formatAltitude(analysis.hsurf_m, 'aviation'));
    expect(payload.daily_pfd.p50_km).toBe(analysis.pfd_by_polar.club.p50);

    const row14 = payload.hourly[6]!;
    expect(row14.wstar_display).toBe(formatWstar(analysis.wstar[6]!, 'aviation'));
    expect(row14.hcrit_display).toBe(
      formatAltitudePair(analysis.hcrit_msl[6]!, analysis.hcrit_agl[6]!, 'aviation'),
    );
    expect(row14.xc_kmh).toBe(analysis.xc_by_polar.club[6]);
    expect(row14.xc_display).toBe(formatXcSpeed(analysis.xc_by_polar.club[6]!, 'aviation'));
  });

  it('produces rectangular RFC 4180 deterministic CSV with metadata, 12 hourly rows, and 12x25 Skew-T level rows', () => {
    const analysis = makeSampleAnalysis({
      attribution: 'MeteoSwiss, "Sample" attribution',
      disclaimer: 'Line 1, not for flight\nLine 2',
    });

    const csv1 = formatPointAnalysisCsv(analysis, '18m', 'aviation');
    const csv2 = formatPointAnalysisCsv(analysis, '18m', 'aviation');
    expect(csv1).toBe(csv2);
    expect(csv1.endsWith('\n')).toBe(true);

    const rows = parseCsv(csv1);
    // 1 header + 1 metadata + 12 hourly + 12*25 skewt_level = 314 rows
    expect(rows).toHaveLength(1 + 1 + 12 + 12 * 25);

    const headers = rows[0]!;
    const colCount = headers.length;
    for (const row of rows) {
      expect(row).toHaveLength(colCount);
    }

    const colIdx = (name: string): number => {
      const idx = headers.indexOf(name);
      expect(idx, `missing CSV column "${name}"`).toBeGreaterThanOrEqual(0);
      return idx;
    };

    const metaRow = rows[1]!;
    expect(metaRow[colIdx('record_type')]).toBe('metadata');
    expect(metaRow[colIdx('point_id')]).toBe('LSZS');
    expect(metaRow[colIdx('hsurf_m')]).toBe(String(analysis.hsurf_m));
    expect(metaRow[colIdx('attribution')]).toBe('MeteoSwiss, "Sample" attribution');
    expect(metaRow[colIdx('disclaimer')]).toBe('Line 1, not for flight\nLine 2');
    expect(metaRow[colIdx('pfd_p10_km')]).toBe('530');
    expect(metaRow[colIdx('pfd_p50_km')]).toBe('645');
    expect(metaRow[colIdx('pfd_p90_km')]).toBe('735');

    const hourlyRows = rows.filter((r) => r[colIdx('record_type')] === 'hourly');
    expect(hourlyRows).toHaveLength(12);
    const hr14 = hourlyRows[6]!;
    expect(hr14[colIdx('hour')]).toBe('14');
    expect(hr14[colIdx('wstar_ms')]).toBe('3.4');
    expect(hr14[colIdx('wstar_unit_val')]).toBe(convertWstar(3.4, 'aviation').toFixed(1));
    expect(hr14[colIdx('wstar_unit')]).toBe('kt');
    expect(hr14[colIdx('hcrit_msl_m')]).toBe('3550');
    expect(hr14[colIdx('hcrit_agl_m')]).toBe(String(3550 - analysis.hsurf_m));
    expect(hr14[colIdx('hcrit_msl_unit_val')]).toBe(String(convertAltitude(3550, 'aviation')));
    expect(hr14[colIdx('hcrit_agl_unit_val')]).toBe(
      String(convertAltitude(3550 - analysis.hsurf_m, 'aviation')),
    );
    expect(hr14[colIdx('alt_unit')]).toBe('ft');
    expect(hr14[colIdx('xc_kmh')]).toBe('122');
    expect(hr14[colIdx('xc_unit_val')]).toBe(String(convertXcSpeed(122, 'aviation')));
    expect(hr14[colIdx('xc_unit')]).toBe('kt');

    const skewtRows = rows.filter((r) => r[colIdx('record_type')] === 'skewt_level');
    expect(skewtRows).toHaveLength(12 * 25);
    const firstLevel8 = skewtRows[0]!;
    expect(firstLevel8[colIdx('hour')]).toBe('8');
    expect(firstLevel8[colIdx('level_index')]).toBe('0');
    expect(firstLevel8[colIdx('p_hpa')]).toBe('1000');
    expect(firstLevel8[colIdx('t_c')]).toBe(String(analysis.skewt_by_hour[8]!.t_c[0]));
    expect(firstLevel8[colIdx('td_c')]).toBe(String(analysis.skewt_by_hour[8]!.td_c[0]));
    expect(firstLevel8[colIdx('u_ms')]).toBe(String(analysis.skewt_by_hour[8]!.u_ms[0]));
    expect(firstLevel8[colIdx('v_ms')]).toBe(String(analysis.skewt_by_hour[8]!.v_ms[0]));
  });

  it('handles coordinate-only points (no airfield) and outside-domain empty soundings cleanly', () => {
    const analysis = makeSampleAnalysis({
      airfield: undefined,
      lat: 45.1234,
      lng: 11.9876,
      hsurf_m: 0,
      inside_domain: false,
      hours: [],
      wstar: [],
      wstar_p10: undefined,
      wstar_p90: undefined,
      hcrit_msl: [],
      hcrit_agl: [],
      hcrit_p10_msl: undefined,
      hcrit_p90_msl: undefined,
      xc_by_polar: { club: [], '15m': [], '18m': [], open: [] },
      skewt_by_hour: {},
    });

    const filename = buildPointExportFilename(analysis, 'open', 'csv');
    expect(filename).toBe('wn-soaring-45.12N-11.99E-day0-open.csv');

    const payload = buildPointAnalysisExportPayload(analysis, 'open', 'metric');
    expect(payload.metadata.airfield).toBeNull();
    expect(payload.metadata.inside_domain).toBe(false);
    expect(payload.hourly).toHaveLength(0);
    expect(Object.keys(payload.skewt_by_hour)).toHaveLength(0);

    const rows = parseCsv(formatPointAnalysisCsv(analysis, 'open', 'metric'));
    expect(rows).toHaveLength(2); // header + metadata
  });

  it('rejects invalid polar, units, or mismatched array lengths at boundary', () => {
    const analysis = makeSampleAnalysis();

    expect(() =>
      formatPointAnalysisJson(analysis, 'invalid' as GliderPolar, 'metric'),
    ).toThrow(RangeError);
    expect(() =>
      formatPointAnalysisCsv(analysis, '18m', 'imperial' as UnitSystem),
    ).toThrow(RangeError);

    const brokenHourly = makeSampleAnalysis({ wstar: [1.0, 2.0] });
    expect(() => formatPointAnalysisJson(brokenHourly, '18m', 'metric')).toThrow(RangeError);

    const brokenSkewT = makeSampleAnalysis({
      skewt_by_hour: {
        14: {
          ...analysis.skewt_by_hour[14]!,
          td_c: [1, 2],
        },
      },
    });
    expect(() => formatPointAnalysisCsv(brokenSkewT, '18m', 'metric')).toThrow(RangeError);

    const nonFinitePfd = makeSampleAnalysis({
      pfd_by_polar: {
        ...analysis.pfd_by_polar,
        '18m': { p10: 500, p50: Number.NaN, p90: 700 },
      },
    });
    expect(() => formatPointAnalysisJson(nonFinitePfd, '18m', 'metric')).toThrow(RangeError);
  });

  it('triggers browser Blob download and defers object URL revocation via setTimeout(0) in finally', () => {
    vi.useFakeTimers();
    try {
      const createObjectURL = vi.fn(() => 'blob:mock-export-url');
      const revokeObjectURL = vi.fn();
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: createObjectURL,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: revokeObjectURL,
      });

      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      const analysis = makeSampleAnalysis();
      const res = downloadPointAnalysis(analysis, '18m', 'metric', 'csv');

      expect(res.triggered).toBe(true);
      expect(res.filename).toBe('wn-soaring-LSZS-day0-18m.csv');
      expect(res.mimeType).toBe('text/csv;charset=utf-8');
      expect(res.content).toBe(formatPointAnalysisCsv(analysis, '18m', 'metric'));
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      // Not revoked synchronously so browser download stream can start reading the blob URL.
      expect(revokeObjectURL).toHaveBeenCalledTimes(0);

      vi.advanceTimersByTime(0);
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-export-url');

      // Verify deferred revokeObjectURL still runs even if anchor.click throws.
      clickSpy.mockImplementationOnce(() => {
        throw new Error('click blocked');
      });
      expect(() => downloadTextFile('abc', 'test.txt', 'text/plain')).toThrow('click blocked');
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(0);
      expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
