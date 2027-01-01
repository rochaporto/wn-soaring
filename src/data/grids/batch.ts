import type { EnsembleStat, GliderPolar, SoaringLayer } from '../../contracts/forecast';
import { DAYLIGHT_HOURS } from '../../domain/geo';
import { decodeLayerValue, encodeLayerValue, LAYER_QUANTIZATION } from '../../domain/layers';
import { GLIDER_POLARS } from '../../domain/units';
import { ellipseSpot, fbm, quantileSorted, valNoise } from './noise';
import type { StaticGeographyCache } from './terrain';

export interface DaySynopticProfile {
  readonly day: number;
  readonly members: number;
  readonly scale: number;
  readonly sigmaSynoptic: number;
  readonly windBaseMs: number;
  readonly moistureBase: number;
  readonly frontBaseLat: number;
  readonly frontSlope: number;
  readonly frontShiftDeg: number;
  readonly hasFront: boolean;
}

export interface MemberPerturbations {
  readonly count: number;
  readonly thermal: Float64Array;
  readonly wind: Float64Array;
  readonly moisture: Float64Array;
  readonly frontPhase: Float64Array;
  readonly frontPos: Float64Array;
  readonly windDelta: Float64Array;
  readonly moistureDelta: Float64Array;
  readonly odMoistFactor: Float64Array;
  readonly minFrontPos: number;
}

export interface DaySynopticGridCache {
  readonly baseCorridor: Float32Array;
  readonly localUncertainty: Float32Array;
  readonly windBase: Float32Array;
}

export interface QuantizedByteQuad {
  p10: number;
  p50: number;
  p90: number;
  spread: number;
}

export interface CachedStatBundle {
  readonly p10: Uint8Array;
  readonly p50: Uint8Array;
  readonly p90: Uint8Array;
  readonly spread: Uint8Array;
  readonly maxByStat: Readonly<Record<EnsembleStat, number>>;
}

interface HourlySpatialGridCache {
  readonly baseInst: Float64Array;
  readonly odSpot: Float64Array | null;
}

interface DailyColumnIntegralTable {
  readonly thresholds: Float64Array;
  readonly sums: Float64Array;
  readonly counts: Uint8Array;
}

interface PrecomputedPolarSpec {
  readonly polar: GliderPolar;
  readonly factor: number;
  readonly glideVuln: number;
  readonly glideVuln112: number;
}

interface MutableBundleAccumulator {
  readonly p10: Uint8Array;
  readonly p50: Uint8Array;
  readonly p90: Uint8Array;
  readonly spread: Uint8Array;
  maxP10: number;
  maxP50: number;
  maxP90: number;
  maxSpread: number;
}

interface PolarBatchWorkspace {
  readonly baseValues: Float64Array;
  readonly we024: Float64Array;
  readonly we0014: Float64Array;
  readonly cloudCap: Float64Array;
  readonly ceilingDeficit: Float64Array;
  readonly polarBuf: Float64Array;
}

export const ALL_POLARS: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];

const HOUR_COUNT = DAYLIGHT_HOURS.length;
const MAX_HOURLY_SPATIAL_CACHE_ENTRIES = 24;
const hourlySpatialCache = new Map<string, HourlySpatialGridCache>();
let dailyColumnIntegralTable: DailyColumnIntegralTable | null = null;

const PRECOMPUTED_POLARS: readonly PrecomputedPolarSpec[] = ALL_POLARS.map((polar) => {
  const spec = GLIDER_POLARS[polar];
  const glideVuln = 36 / spec.bestGlide;
  return {
    polar,
    factor: spec.factor,
    glideVuln,
    glideVuln112: 1.12 * glideVuln,
  };
});

function clampLocal(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Fast exact x^0.625 = x^(1/2) * x^(1/8) for MacCready climb-to-cruise scaling. */
export function pow0625(x: number): number {
  if (x <= 0) return 0;
  const s = Math.sqrt(x);
  return s * Math.sqrt(Math.sqrt(s));
}

function sortSmallLocal(buf: Float64Array, count: number): void {
  for (let i = 1; i < count; i++) {
    const key = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > key) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = key;
  }
}

function encodeByteScaled(value: number, scale: number): number {
  const rounded = Math.round(value / scale);
  return rounded <= 0 ? 0 : rounded >= 255 ? 255 : rounded;
}

function quantizeBufferFast(
  buf: Float64Array,
  count: number,
  scale: number,
  out: QuantizedByteQuad,
): void {
  sortSmallLocal(buf, count);
  let v10: number;
  let v50: number;
  let v90: number;
  if (count === 21) {
    v10 = buf[2];
    v50 = buf[10];
    v90 = buf[18];
  } else if (count === 11) {
    v10 = buf[1];
    v50 = buf[5];
    v90 = buf[9];
  } else {
    v10 = quantileSorted(buf, count, 0.1);
    v50 = quantileSorted(buf, count, 0.5);
    v90 = quantileSorted(buf, count, 0.9);
  }
  const p10Byte = encodeByteScaled(v10, scale);
  const p50Byte = encodeByteScaled(v50, scale);
  const p90Byte = encodeByteScaled(v90, scale);
  out.p10 = p10Byte;
  out.p50 = p50Byte;
  out.p90 = p90Byte;
  out.spread = p90Byte - p10Byte;
}

export function computeEmptyByteQuad(
  layer: SoaringLayer,
  hsurfM: number,
  out: QuantizedByteQuad,
): void {
  if (layer === 'wstar') {
    // 0.10 / 0.15 / 0.20 m/s (all < 0.5 m/s cutoff; spread 0.10 < 0.25)
    out.p10 = 2;
    out.p50 = 3;
    out.p90 = 4;
    out.spread = 2;
    return;
  }
  if (layer === 'hcrit') {
    // Shallow non-soarable boundary layer (+100/+150/+200 m AGL, all < 300 m AGL cutoff)
    const p10Byte = encodeLayerValue('hcrit', hsurfM + 100, 'p10');
    const p50Byte = encodeLayerValue('hcrit', hsurfM + 150, 'p50');
    const p90Byte = encodeLayerValue('hcrit', hsurfM + 200, 'p90');
    out.p10 = p10Byte;
    out.p50 = p50Byte;
    out.p90 = p90Byte;
    out.spread = p90Byte - p10Byte;
    return;
  }
  // pfd and xc are 0 (below 80 km / 40 km/h cutoffs)
  out.p10 = 0;
  out.p50 = 0;
  out.p90 = 0;
  out.spread = 0;
}

function createAccumulator(n: number): MutableBundleAccumulator {
  return {
    p10: new Uint8Array(n),
    p50: new Uint8Array(n),
    p90: new Uint8Array(n),
    spread: new Uint8Array(n),
    maxP10: 0,
    maxP50: 0,
    maxP90: 0,
    maxSpread: 0,
  };
}

function recordQuad(acc: MutableBundleAccumulator, i: number, q: QuantizedByteQuad): void {
  acc.p10[i] = q.p10;
  acc.p50[i] = q.p50;
  acc.p90[i] = q.p90;
  acc.spread[i] = q.spread;
  if (q.p10 > acc.maxP10) acc.maxP10 = q.p10;
  if (q.p50 > acc.maxP50) acc.maxP50 = q.p50;
  if (q.p90 > acc.maxP90) acc.maxP90 = q.p90;
  if (q.spread > acc.maxSpread) acc.maxSpread = q.spread;
}

function finalizeAccumulator(layer: SoaringLayer, acc: MutableBundleAccumulator): CachedStatBundle {
  return {
    p10: acc.p10,
    p50: acc.p50,
    p90: acc.p90,
    spread: acc.spread,
    maxByStat: {
      p10: decodeLayerValue(layer, acc.maxP10, 'p10'),
      p50: decodeLayerValue(layer, acc.maxP50, 'p50'),
      p90: decodeLayerValue(layer, acc.maxP90, 'p90'),
      spread: decodeLayerValue(layer, acc.maxSpread, 'spread'),
    },
  };
}

function createPolarBatchWorkspace(count: number): PolarBatchWorkspace {
  return {
    baseValues: new Float64Array(count),
    we024: new Float64Array(count),
    we0014: new Float64Array(count),
    cloudCap: new Float64Array(count),
    ceilingDeficit: new Float64Array(count),
    polarBuf: new Float64Array(count),
  };
}

function recordPolarPenaltyFactors(
  ws: PolarBatchWorkspace,
  m: number,
  blDepthM: number,
  windMs: number,
  lclAglM: number,
): void {
  const windExcess = windMs > 4.0 ? windMs - 4.0 : 0;
  ws.we024[m] = 0.024 * windExcess;
  ws.we0014[m] = 0.0014 * windExcess * windExcess;

  const lcl118 = lclAglM * 1.18;
  const usableTopAgl = blDepthM < lcl118 ? blDepthM : lcl118;
  const bl84 = blDepthM * 0.84;
  ws.cloudCap[m] = lclAglM < bl84 ? clampLocal(lclAglM / bl84, 0.62, 1.0) : 1.0;
  if (usableTopAgl >= 1450) {
    ws.ceilingDeficit[m] = 0;
  } else {
    const ceilingNorm = usableTopAgl <= 116 ? 0.08 : usableTopAgl / 1450;
    ws.ceilingDeficit[m] = 1 - Math.sqrt(Math.sqrt(ceilingNorm));
  }
}

function quantizeAndRecordAllPolars(
  ws: PolarBatchWorkspace,
  count: number,
  cellIdx: number,
  scale: number,
  minOutput: number,
  accumulators: readonly MutableBundleAccumulator[],
  quad: QuantizedByteQuad,
): void {
  const baseValues = ws.baseValues;
  const we024 = ws.we024;
  const we0014 = ws.we0014;
  const cloudCap = ws.cloudCap;
  const ceilingDeficit = ws.ceilingDeficit;
  const polarBuf = ws.polarBuf;

  for (let p = 0; p < PRECOMPUTED_POLARS.length; p++) {
    const spec = PRECOMPUTED_POLARS[p];
    const factor = spec.factor;
    const gv = spec.glideVuln;
    const gv112 = spec.glideVuln112;

    let polarActive = false;
    for (let m = 0; m < count; m++) {
      const base = baseValues[m];
      if (base <= 0) {
        polarBuf[m] = 0;
        continue;
      }
      const w024 = we024[m];
      const windPen =
        w024 === 0 ? 1.0 : clampLocal(1 - w024 * gv - we0014[m] * gv, 0.42, 1.0);
      const cc = cloudCap[m];
      const deficit = ceilingDeficit[m];
      const lclPen =
        deficit === 0
          ? clampLocal(cc, 0.42, 1.0)
          : clampLocal(cc * (1 - deficit * gv112), 0.42, 1.0);
      const value = base * factor * windPen * lclPen;
      if (minOutput > 0 && value < minOutput) {
        polarBuf[m] = 0;
      } else {
        polarBuf[m] = value;
        polarActive = true;
      }
    }

    if (!polarActive) {
      continue;
    }
    quantizeBufferFast(polarBuf, count, scale, quad);
    recordQuad(accumulators[p], cellIdx, quad);
  }
}

function finalizePolarBundles(
  layer: 'pfd' | 'xc',
  accumulators: readonly MutableBundleAccumulator[],
): Readonly<Record<GliderPolar, CachedStatBundle>> {
  const bundles = {} as Record<GliderPolar, CachedStatBundle>;
  for (let p = 0; p < PRECOMPUTED_POLARS.length; p++) {
    bundles[PRECOMPUTED_POLARS[p].polar] = finalizeAccumulator(layer, accumulators[p]);
  }
  return bundles;
}

function getDailyColumnIntegralTable(geo: StaticGeographyCache): DailyColumnIntegralTable {
  if (dailyColumnIntegralTable !== null) return dailyColumnIntegralTable;

  const width = geo.width;
  const thresholds = new Float64Array(width * HOUR_COUNT);
  const sums = new Float64Array(width * (HOUR_COUNT + 1));
  const counts = new Uint8Array(width);

  for (let col = 0; col < width; col++) {
    const colHourBase = col * HOUR_COUNT;
    const activeHours: Array<{ readonly h: number; readonly t: number }> = [];
    for (let h = 0; h < HOUR_COUNT; h++) {
      const tW = 0.5 / (3.55 * geo.colDiurnal[colHourBase + h]);
      const tB = 300 / (1880 * geo.colBlScale[colHourBase + h]);
      const t = tW > tB ? tW : tB;
      // dq is clamped to [0.03, 1.32], so thresholds above 1.33 can never activate
      if (t <= 1.33) {
        activeHours.push({ h, t });
      }
    }
    activeHours.sort((a, b) => a.t - b.t);

    const kMax = activeHours.length;
    counts[col] = kMax;
    const sBase = col * (HOUR_COUNT + 1);
    sums[sBase] = 0;

    let activeMask = 0;
    for (let k = 0; k < kMax; k++) {
      thresholds[colHourBase + k] = activeHours[k].t;
      activeMask |= 1 << activeHours[k].h;
      // Accumulate in exact original h = 0..HOUR_COUNT-1 order for IEEE-754 bit identity
      let sum = 0;
      for (let h = 0; h < HOUR_COUNT; h++) {
        if ((activeMask & (1 << h)) !== 0) {
          sum += geo.colDiurnalPow[colHourBase + h];
        }
      }
      sums[sBase + k + 1] = sum;
    }
  }

  dailyColumnIntegralTable = { thresholds, sums, counts };
  return dailyColumnIntegralTable;
}

function getHourlySpatialGridCache(
  geo: StaticGeographyCache,
  day: number,
  hour: number,
  stale: boolean,
): HourlySpatialGridCache {
  const key = `${day}|${hour}|${stale ? 1 : 0}`;
  const existing = hourlySpatialCache.get(key);
  if (existing) {
    hourlySpatialCache.delete(key);
    hourlySpatialCache.set(key, existing);
    return existing;
  }

  const n = geo.cellCount;
  const latArr = geo.lat;
  const lngArr = geo.lng;
  const ridgeArr = geo.ridge;
  const waterArr = geo.water;

  const daySeed = day * 5.7 + (stale ? 0.35 : 0);
  const daySeed07 = daySeed * 0.7;
  const daySeed13 = daySeed * 1.3;
  const hrDriftLng = (hour - 12) * 0.11;
  const hrDriftLat = (hour - 12) * 0.04;
  const hour028 = hour * 0.28;

  const hasOd = hour >= 15;
  const odLat = 47.32 + (hour - 15) * 0.08;
  const odLng = 10.05 + (hour - 15) * 0.12;
  const odScale = hasOd ? clampLocal((hour - 14.5) * 0.45, 0, 1) : 0;

  const baseInst = new Float64Array(n);
  const odSpot = hasOd ? new Float64Array(n) : null;

  for (let i = 0; i < n; i++) {
    const lat = latArr[i];
    const lng = lngArr[i];
    const rb = ridgeArr[i];
    const invWater = 1 - waterArr[i];

    const fineCells = fbm((lng - hrDriftLng) * 2.55 + daySeed, (lat - hrDriftLat) * 3.55 + daySeed07);
    const micro = valNoise((lng - hrDriftLng) * 5.4 + daySeed13, (lat - hrDriftLat) * 7.2 + hour028);
    const cpRaw = (fineCells * 0.68 + micro * 0.32 - 0.14) / 0.74;
    const cellPulse = cpRaw <= 0 ? 0 : cpRaw >= 1 ? 1 : Math.pow(cpRaw, 1.35);

    baseInst[i] = (0.06 + 0.52 * (rb > 1.2 ? 1.2 : rb) + 0.92 * cellPulse) * invWater;
    if (odSpot !== null) {
      odSpot[i] = ellipseSpot(lat, lng, odLat, odLng, 0.28, 0.42) * odScale;
    }
  }

  if (hourlySpatialCache.size >= MAX_HOURLY_SPATIAL_CACHE_ENTRIES) {
    const oldestKey = hourlySpatialCache.keys().next().value;
    if (oldestKey !== undefined) hourlySpatialCache.delete(oldestKey);
  }
  const entry: HourlySpatialGridCache = { baseInst, odSpot };
  hourlySpatialCache.set(key, entry);
  return entry;
}

export function buildEmptyStatBundle(
  geo: StaticGeographyCache,
  layer: SoaringLayer,
): CachedStatBundle {
  const n = geo.cellCount;
  const hsurfArr = geo.hsurf_m;
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };
  const acc = createAccumulator(n);
  for (let i = 0; i < n; i++) {
    computeEmptyByteQuad(layer, hsurfArr[i], quad);
    recordQuad(acc, i, quad);
  }
  return finalizeAccumulator(layer, acc);
}

/**
 * Computes all 4 polar PFD stat bundles for `(day, stale)` in a single pass,
 * sharing polar-independent daily member physics and wind/LCL penalty precomputations.
 */
export function buildDailyPfdBundles(
  geo: StaticGeographyCache,
  syn: DaySynopticGridCache,
  profile: DaySynopticProfile,
  members: MemberPerturbations,
): Readonly<Record<GliderPolar, CachedStatBundle>> {
  const colTable = getDailyColumnIntegralTable(geo);

  const width = geo.width;
  const height = geo.height;
  const n = geo.cellCount;
  const latArr = geo.lat;
  const lngArr = geo.lng;
  const ridgeArr = geo.ridge;
  const waterArr = geo.water;
  const colDiurnal = geo.colDiurnal;
  const colBlScale = geo.colBlScale;
  const colDiurnalPow = geo.colDiurnalPow;

  const baseCorridorArr = syn.baseCorridor;
  const localUncertaintyArr = syn.localUncertainty;
  const windBaseArr = syn.windBase;

  const count = members.count;
  const thermalArr = members.thermal;
  const frontPosArr = members.frontPos;
  const windDeltaArr = members.windDelta;
  const moistureDeltaArr = members.moistureDelta;
  const minFrontPos = members.minFrontPos;
  const hasFront = profile.hasFront;
  const frontSlope = profile.frontSlope;
  const profileScale = profile.scale;
  const dewpointBase = 14.2 - profile.moistureBase * 8.0;

  const colThresholds = colTable.thresholds;
  const colSums = colTable.sums;
  const colCounts = colTable.counts;

  const pfdScale = LAYER_QUANTIZATION.pfd.scale;
  const accumulators = PRECOMPUTED_POLARS.map(() => createAccumulator(n));
  const polarWs = createPolarBatchWorkspace(count);
  const baseIntegral = polarWs.baseValues;
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };

  for (let row = 0; row < height; row++) {
    const rowOff = row * width;
    for (let col = 0; col < width; col++) {
      const i = rowOff + col;
      const lat = latArr[i];
      const lng = lngArr[i];
      const rb22 = ridgeArr[i] * 2.2;
      const water5 = waterArr[i] * 5.0;
      const baseCorridor = baseCorridorArr[i];
      const localUncertainty = localUncertaintyArr[i];
      const windBase = windBaseArr[i];
      const frontLngOff = (lng - 6.5) * 0.35;
      const cellHasFront = hasFront && lat - minFrontPos - frontLngOff > 0;

      const tBase = col * HOUR_COUNT;
      const sBase = col * (HOUR_COUNT + 1);
      const kMax = colCounts[col];

      let anyActive = false;
      for (let m = 0; m < count; m++) {
        let frontShadow = 0;
        if (cellHasFront) {
          const fsRaw = (lat - frontPosArr[m] - frontLngOff) * frontSlope;
          frontShadow = fsRaw < 0 ? 0 : fsRaw > 0.76 ? 0.76 : fsRaw;
        }

        const bmRaw = 1 + thermalArr[m] * localUncertainty;
        const buoyancyMul = bmRaw < 0.25 ? 0.25 : bmRaw > 1.55 ? 1.55 : bmRaw;
        const dqRaw =
          (frontShadow === 0 ? baseCorridor : baseCorridor * (1 - frontShadow * 0.78)) *
          profileScale *
          buoyancyMul;
        const dq = dqRaw < 0.03 ? 0.03 : dqRaw > 1.32 ? 1.32 : dqRaw;

        const wPeak = 3.55 * dq;
        const blPeak = 1880 * dq;

        let k = 0;
        while (k < kMax && dq >= colThresholds[tBase + k]) {
          k++;
        }

        let thermalIntegral: number;
        if (
          (k > 0 && dq - colThresholds[tBase + k - 1] < 1e-12) ||
          (k < kMax && colThresholds[tBase + k] - dq < 1e-12)
        ) {
          thermalIntegral = 0;
          for (let h = 0; h < HOUR_COUNT; h++) {
            const df = colDiurnal[tBase + h];
            if (wPeak * df >= 0.5 && blPeak * colBlScale[tBase + h] >= 300) {
              thermalIntegral += colDiurnalPow[tBase + h];
            }
          }
        } else {
          thermalIntegral = colSums[sBase + k];
        }

        if (thermalIntegral <= 0) {
          baseIntegral[m] = 0;
          continue;
        }

        anyActive = true;
        baseIntegral[m] = 98 * pow0625(wPeak / 3.2) * thermalIntegral;
        const blDepth = blPeak > 300 ? blPeak : 300;
        const wRaw = windBase + windDeltaArr[m] + frontShadow * 4.5;
        const windMs = wRaw < 1.5 ? 1.5 : wRaw > 22.0 ? 22.0 : wRaw;
        const dpRaw = dewpointBase - moistureDeltaArr[m] + rb22 - water5 - frontShadow * 3.5;
        const dewpointSpread = dpRaw < 3.0 ? 3.0 : dpRaw > 22.0 ? 22.0 : dpRaw;
        recordPolarPenaltyFactors(polarWs, m, blDepth, windMs, 125 * dewpointSpread);
      }

      if (!anyActive) {
        continue;
      }

      quantizeAndRecordAllPolars(polarWs, count, i, pfdScale, 60, accumulators, quad);
    }
  }

  return finalizePolarBundles('pfd', accumulators);
}

/**
 * Computes both `wstar` and `hcrit` hourly stat bundles for `(day, hour, stale)` in a single pass,
 * avoiding redundant member physics and skipping wind, LCL, and polar calculations entirely.
 */
export function buildHourlyWstarHcritBundles(
  geo: StaticGeographyCache,
  syn: DaySynopticGridCache,
  profile: DaySynopticProfile,
  members: MemberPerturbations,
  day: number,
  hour: number,
  stale: boolean,
): { readonly wstar: CachedStatBundle; readonly hcrit: CachedStatBundle } {
  const spatial = getHourlySpatialGridCache(geo, day, hour, stale);

  const width = geo.width;
  const height = geo.height;
  const n = geo.cellCount;
  const latArr = geo.lat;
  const lngArr = geo.lng;
  const hsurfArr = geo.hsurf_m;
  const colDiurnal = geo.colDiurnal;
  const colBlScale = geo.colBlScale;
  const hourIdx = hour - 8;

  const baseCorridorArr = syn.baseCorridor;
  const localUncertaintyArr = syn.localUncertainty;
  const baseInstArr = spatial.baseInst;
  const odSpotArr = spatial.odSpot;

  const count = members.count;
  const thermalArr = members.thermal;
  const frontPosArr = members.frontPos;
  const odMoistArr = members.odMoistFactor;
  const minFrontPos = members.minFrontPos;
  const hasFront = profile.hasFront;
  const frontSlope = profile.frontSlope;
  const profileScale = profile.scale;

  const wstarScale = LAYER_QUANTIZATION.wstar.scale;
  const hcritScale = LAYER_QUANTIZATION.hcrit.scale;
  const wstarAcc = createAccumulator(n);
  const hcritAcc = createAccumulator(n);

  const wstarBuf = new Float64Array(count);
  const hcritBuf = new Float64Array(count);
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };

  for (let row = 0; row < height; row++) {
    const rowOff = row * width;
    for (let col = 0; col < width; col++) {
      const i = rowOff + col;
      const lat = latArr[i];
      const lng = lngArr[i];
      const hsurfM = hsurfArr[i];
      const colHourIdx = col * HOUR_COUNT + hourIdx;
      const df = colDiurnal[colHourIdx];
      const blScale = colBlScale[colHourIdx];

      const baseCorridor = baseCorridorArr[i];
      const localUncertainty = localUncertaintyArr[i];
      const baseInst = baseInstArr[i];
      const odSpot = odSpotArr !== null ? odSpotArr[i] : 0;
      const hasOdCell = odSpot > 0;
      const frontLngOff = (lng - 6.5) * 0.35;
      const cellHasFront = hasFront && lat - minFrontPos - frontLngOff > 0;

      for (let m = 0; m < count; m++) {
        let frontShadow = 0;
        if (cellHasFront) {
          const fsRaw = (lat - frontPosArr[m] - frontLngOff) * frontSlope;
          frontShadow = fsRaw < 0 ? 0 : fsRaw > 0.76 ? 0.76 : fsRaw;
        }

        const bmRaw = 1 + thermalArr[m] * localUncertainty;
        const buoyancyMul = bmRaw < 0.25 ? 0.25 : bmRaw > 1.55 ? 1.55 : bmRaw;
        const odMul = hasOdCell ? 1 - odSpot * odMoistArr[m] : 1;

        const dqRaw =
          (frontShadow === 0 ? baseCorridor : baseCorridor * (1 - frontShadow * 0.78)) *
          profileScale *
          buoyancyMul;
        const dq = dqRaw < 0.03 ? 0.03 : dqRaw > 1.32 ? 1.32 : dqRaw;

        const iqRaw =
          baseInst *
          odMul *
          (frontShadow === 0 ? 1 : 1 - frontShadow * 0.8) *
          profileScale *
          buoyancyMul;
        const iq = iqRaw < 0.02 ? 0.02 : iqRaw > 1.35 ? 1.35 : iqRaw;

        wstarBuf[m] = 3.65 * iq * df;
        const blRaw = 1880 * (0.55 * dq + 0.45 * iq) * blScale;
        const blDepth = blRaw > 100 ? blRaw : 100;
        const hcritRaw = hsurfM + blDepth;
        hcritBuf[m] = hcritRaw < 4350 ? hcritRaw : 4350;
      }

      quantizeBufferFast(wstarBuf, count, wstarScale, quad);
      recordQuad(wstarAcc, i, quad);

      quantizeBufferFast(hcritBuf, count, hcritScale, quad);
      recordQuad(hcritAcc, i, quad);
    }
  }

  return {
    wstar: finalizeAccumulator('wstar', wstarAcc),
    hcrit: finalizeAccumulator('hcrit', hcritAcc),
  };
}

/**
 * Computes all 4 polar `xc` hourly stat bundles for `(day, hour, stale)` in a single pass,
 * sharing hourly member physics, skipping below-threshold columns/cells/members,
 * and hoisting polar-independent wind/LCL penalties across polars.
 */
export function buildHourlyXcBundles(
  geo: StaticGeographyCache,
  syn: DaySynopticGridCache,
  profile: DaySynopticProfile,
  members: MemberPerturbations,
  day: number,
  hour: number,
  stale: boolean,
): Readonly<Record<GliderPolar, CachedStatBundle>> {
  const spatial = getHourlySpatialGridCache(geo, day, hour, stale);

  const width = geo.width;
  const height = geo.height;
  const n = geo.cellCount;
  const latArr = geo.lat;
  const lngArr = geo.lng;
  const hsurfArr = geo.hsurf_m;
  const ridgeArr = geo.ridge;
  const waterArr = geo.water;
  const colDiurnal = geo.colDiurnal;
  const colBlScale = geo.colBlScale;
  const hourIdx = hour - 8;

  const baseCorridorArr = syn.baseCorridor;
  const localUncertaintyArr = syn.localUncertainty;
  const windBaseArr = syn.windBase;
  const baseInstArr = spatial.baseInst;
  const odSpotArr = spatial.odSpot;

  const count = members.count;
  const thermalArr = members.thermal;
  const frontPosArr = members.frontPos;
  const windDeltaArr = members.windDelta;
  const moistureDeltaArr = members.moistureDelta;
  const odMoistArr = members.odMoistFactor;
  const minFrontPos = members.minFrontPos;
  const hasFront = profile.hasFront;
  const frontSlope = profile.frontSlope;
  const profileScale = profile.scale;
  const windHourOffset = (hour - 13) * 0.18;
  const dewpointBase = 14.2 - profile.moistureBase * 8.0;

  const xcScale = LAYER_QUANTIZATION.xc.scale;
  const accumulators = PRECOMPUTED_POLARS.map(() => createAccumulator(n));

  // Pre-check columns where even max possible iq (1.35) yields wstar < 0.5
  const colCanHaveXc = new Uint8Array(width);
  let anyColumnActive = false;
  for (let col = 0; col < width; col++) {
    const df = colDiurnal[col * HOUR_COUNT + hourIdx];
    if (3.65 * 1.35 * df >= 0.5) {
      colCanHaveXc[col] = 1;
      anyColumnActive = true;
    }
  }

  if (anyColumnActive) {
    const polarWs = createPolarBatchWorkspace(count);
    const wstarPowBuf = polarWs.baseValues;
    const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };

    for (let row = 0; row < height; row++) {
      const rowOff = row * width;
      for (let col = 0; col < width; col++) {
        if (colCanHaveXc[col] === 0) continue;

        const i = rowOff + col;
        const lat = latArr[i];
        const lng = lngArr[i];
        const hsurfM = hsurfArr[i];
        const rb22 = ridgeArr[i] * 2.2;
        const water5 = waterArr[i] * 5.0;
        const colHourIdx = col * HOUR_COUNT + hourIdx;
        const df = colDiurnal[colHourIdx];
        const blScale = colBlScale[colHourIdx];

        const baseCorridor = baseCorridorArr[i];
        const localUncertainty = localUncertaintyArr[i];
        const windBase = windBaseArr[i] + windHourOffset;
        const baseInst = baseInstArr[i];
        const odSpot = odSpotArr !== null ? odSpotArr[i] : 0;
        const hasOdCell = odSpot > 0;
        const frontLngOff = (lng - 6.5) * 0.35;
        const cellHasFront = hasFront && lat - minFrontPos - frontLngOff > 0;

        let anyActive = false;
        for (let m = 0; m < count; m++) {
          let frontShadow = 0;
          if (cellHasFront) {
            const fsRaw = (lat - frontPosArr[m] - frontLngOff) * frontSlope;
            frontShadow = fsRaw < 0 ? 0 : fsRaw > 0.76 ? 0.76 : fsRaw;
          }

          const bmRaw = 1 + thermalArr[m] * localUncertainty;
          const buoyancyMul = bmRaw < 0.25 ? 0.25 : bmRaw > 1.55 ? 1.55 : bmRaw;
          const odMul = hasOdCell ? 1 - odSpot * odMoistArr[m] : 1;

          const iqRaw =
            baseInst *
            odMul *
            (frontShadow === 0 ? 1 : 1 - frontShadow * 0.8) *
            profileScale *
            buoyancyMul;
          const iq = iqRaw < 0.02 ? 0.02 : iqRaw > 1.35 ? 1.35 : iqRaw;

          const wstar = 3.65 * iq * df;
          if (wstar < 0.5) {
            wstarPowBuf[m] = 0;
            continue;
          }

          const dqRaw =
            (frontShadow === 0 ? baseCorridor : baseCorridor * (1 - frontShadow * 0.78)) *
            profileScale *
            buoyancyMul;
          const dq = dqRaw < 0.03 ? 0.03 : dqRaw > 1.32 ? 1.32 : dqRaw;

          const blRaw = 1880 * (0.55 * dq + 0.45 * iq) * blScale;
          const blDepth = blRaw > 100 ? blRaw : 100;
          const hcritRaw = hsurfM + blDepth;
          const hcritMsl = hcritRaw < 4350 ? hcritRaw : 4350;
          const agl = hcritMsl - hsurfM;
          if (agl < 300) {
            wstarPowBuf[m] = 0;
            continue;
          }

          anyActive = true;
          wstarPowBuf[m] = 130 * pow0625(wstar / 3.2);

          const wRaw = windBase + windDeltaArr[m] + frontShadow * 4.5;
          const windMs = wRaw < 1.5 ? 1.5 : wRaw > 22.0 ? 22.0 : wRaw;
          const dpRaw = dewpointBase - moistureDeltaArr[m] + rb22 - water5 - frontShadow * 3.5;
          const dewpointSpread = dpRaw < 3.0 ? 3.0 : dpRaw > 22.0 ? 22.0 : dpRaw;
          recordPolarPenaltyFactors(polarWs, m, agl, windMs, 125 * dewpointSpread);
        }

        if (!anyActive) {
          continue;
        }

        quantizeAndRecordAllPolars(polarWs, count, i, xcScale, 0, accumulators, quad);
      }
    }
  }

  return finalizePolarBundles('xc', accumulators);
}
