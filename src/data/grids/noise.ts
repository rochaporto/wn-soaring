export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Deterministic 32-bit integer lattice hash in [0, 1) with zero Math.random() usage. */
export function hash2(ix: number, iy: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) * 2.3283064365386963e-10;
}

/** Smooth 2D value noise in [0, 1). */
export function valNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** 3-octave fractional Brownian motion in [0, 1). */
export function fbm(x: number, y: number): number {
  return (
    0.54 * valNoise(x, y) +
    0.29 * valNoise(x * 2.07 + 13.4, y * 2.03 + 7.1) +
    0.17 * valNoise(x * 4.19 + 29.2, y * 4.11 + 19.8)
  );
}

/** Gaussian ridge envelope around a lat/lng line segment. */
export function ridgeSegment(
  lat: number,
  lng: number,
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  halfWidth: number,
): number {
  const dx = lng2 - lng1;
  const dy = lat2 - lat1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((lng - lng1) * dx + (lat - lat1) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = lng1 + t * dx;
  const py = lat1 + t * dy;
  const dLat = lat - py;
  const dLng = (lng - px) * 0.68;
  const d2 = dLat * dLat + dLng * dLng;
  return Math.exp(-d2 / (2 * halfWidth * halfWidth));
}

/** Smooth Gaussian elliptical spot centered at (cLat, cLng). */
export function ellipseSpot(
  lat: number,
  lng: number,
  cLat: number,
  cLng: number,
  rLat: number,
  rLng: number,
): number {
  const d1 = (lat - cLat) / rLat;
  const d2 = (lng - cLng) / rLng;
  return Math.exp(-0.5 * (d1 * d1 + d2 * d2));
}

/** Sharp-edged super-Gaussian lake cutout matching real shoreline masks. */
export function lakeCutoutEllipse(
  lat: number,
  lng: number,
  cLat: number,
  cLng: number,
  rLat: number,
  rLng: number,
): number {
  const d1 = (lat - cLat) / rLat;
  const d2 = (lng - cLng) / rLng;
  const r2 = d1 * d1 + d2 * d2;
  return Math.exp(-0.5 * r2 * Math.sqrt(r2));
}

/** Sharp-edged linear lake cutout for elongated prealpine fjord lakes (Maggiore, Como, Garda). */
export function lakeCutoutSegment(
  lat: number,
  lng: number,
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  halfWidth: number,
): number {
  const dx = lng2 - lng1;
  const dy = lat2 - lat1;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((lng - lng1) * dx + (lat - lat1) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = lng1 + t * dx;
  const py = lat1 + t * dy;
  const dLat = lat - py;
  const dLng = (lng - px) * 0.68;
  const r2 = (dLat * dLat + dLng * dLng) / (halfWidth * halfWidth);
  return Math.exp(-0.5 * r2 * Math.sqrt(r2));
}

/** Diurnal convective cycle (08:00-19:00 local) with east-to-west slope phase bias. */
export function diurnalFactor(hour: number, slopeBias: number): number {
  const peak = 14.1 + slopeBias;
  const dist = (hour - peak) / 2.85;
  const val = Math.exp(-0.5 * dist * dist);
  if (hour < 9 || hour > 18) return val * 0.25;
  return val;
}

/** In-place insertion sort on buf[0..count-1] with zero heap allocations. */
export function sortSmallBuffer(buf: Float64Array, count: number): void {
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

/** Linear-interpolation quantile (R-7) on a sorted ascending buffer of length count. */
export function quantileSorted(sorted: Float64Array, count: number, q: number): number {
  if (count <= 0) return 0;
  if (count === 1) return sorted[0];
  const pos = q * (count - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
