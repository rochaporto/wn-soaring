#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from '@playwright/test';
import {
  DEFAULT_SCREENSHOT_BUDGETS,
  PNG_SIGNATURE,
  checkScreenshotBudgets,
} from './lib/docs-checks.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DIST_INDEX_PATH = path.join(REPO_ROOT, 'dist', 'index.html');

const VIEWPORT = Object.freeze({
  width: DEFAULT_SCREENSHOT_BUDGETS.expectedWidth,
  height: DEFAULT_SCREENSHOT_BUDGETS.expectedHeight,
});
const TARGET_PER_SHOT_MAX_BYTES = 235_000;
const HARD_PER_SHOT_MAX_BYTES = DEFAULT_SCREENSHOT_BUDGETS.perShotMaxBytes;
const MAX_CAPTURE_DURATION_MS = 45_000;
const PREVIEW_HOST = '127.0.0.1';
const DEFAULT_PLAYWRIGHT_CACHE = '/var/cache/playwright';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const SHOTS = Object.freeze([
  { id: '01-hero-pfd', relativePath: 'docs/screenshots/01-hero-pfd.png', query: '?layer=pfd&day=0&hour=14&stat=p50&polar=18m&basemap=offline-relief&view=meteogram&dock=side&pt=LSZS&z=7', theme: 'light', hideHarness: true, openMapLayout: false, expectedLayer: 'pfd', expectedDock: 'side', expectedView: 'meteogram' },
  { id: '02-wstar-split', relativePath: 'docs/screenshots/02-wstar-split.png', query: '?layer=wstar&day=0&hour=14&stat=p50&polar=18m&basemap=offline-relief&view=split&dock=bottom&pt=LOWI&z=7.6', theme: 'light', hideHarness: true, openMapLayout: false, expectedLayer: 'wstar', expectedDock: 'bottom', expectedView: 'split' },
  { id: '03-hcrit-layout', relativePath: 'docs/screenshots/03-hcrit-layout.png', query: '?layer=hcrit&day=1&hour=13&stat=p50&polar=15m&basemap=offline-relief&view=meteogram&dock=side&pt=LSZS&z=8.6', theme: 'light', hideHarness: true, openMapLayout: true, expectedLayer: 'hcrit', expectedDock: 'side', expectedView: 'meteogram' },
  { id: '04-spread-dark', relativePath: 'docs/screenshots/04-spread-dark.png', query: '?layer=pfd&day=2&hour=14&stat=spread&polar=club&basemap=offline-relief&view=skewt&dock=side&pt=LSPU&z=7', theme: 'dark', hideHarness: true, openMapLayout: false, expectedLayer: 'pfd', expectedDock: 'side', expectedView: 'skewt' },
  { id: '05-harness-states', relativePath: 'docs/screenshots/05-harness-states.png', query: '?layer=pfd&day=0&hour=14&stat=p50&polar=18m&basemap=offline-relief&view=meteogram&dock=side&pt=LSZS&z=7&scenario=populated', theme: 'light', hideHarness: false, openMapLayout: false, expectedLayer: 'pfd', expectedDock: 'side', expectedView: 'meteogram' },
].map((shot) => Object.freeze(shot)));

// ---------------------------------------------------------------------------
// Offline Chromium Discovery
// ---------------------------------------------------------------------------

function isExecutableFile(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function discoverChromiumInCache(cacheDir) {
  if (!fs.existsSync(cacheDir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(cacheDir).sort().reverse();
  } catch {
    return null;
  }

  const relativeCandidates = [
    path.join('chrome-linux64', 'chrome'),
    path.join('chrome-linux', 'chrome'),
    path.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
    path.join('chrome-linux', 'headless_shell'),
    path.join(
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    ),
    path.join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
  ];

  const orderedDirs = [
    ...entries.filter((name) => name.startsWith('chromium_headless_shell-')),
    ...entries.filter((name) => name.startsWith('chromium-')),
  ];

  for (const dirName of orderedDirs) {
    for (const rel of relativeCandidates) {
      const candidate = path.join(cacheDir, dirName, rel);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function discoverSystemChromium() {
  const names = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  const searchDirs = [
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
    '/usr/bin',
    '/usr/local/bin',
  ];

  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function formatMissingBrowserMessage(detail) {
  return [
    `Unable to launch Chromium for screenshot capture${detail ? `: ${detail}` : ''}.`,
    'Remediation:',
    '  1. Online environment: run `npx playwright install chromium`',
    '  2. Offline / cached sandbox: set `PLAYWRIGHT_BROWSERS_PATH=/path/to/playwright-cache`',
    '     (or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chrome`) and re-run.',
  ].join('\n');
}

function resolveChromiumExecutable() {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit) {
    if (isExecutableFile(explicit)) return explicit;
    throw new Error(
      formatMissingBrowserMessage(
        `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="${explicit}" is not an executable file`,
      ),
    );
  }

  const cacheDirs = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    DEFAULT_PLAYWRIGHT_CACHE,
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : undefined,
  ].filter(Boolean);

  for (const cacheDir of cacheDirs) {
    const found = discoverChromiumInCache(cacheDir);
    if (found) {
      if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
        process.env.PLAYWRIGHT_BROWSERS_PATH = cacheDir;
      }
      return found;
    }
  }

  try {
    const pwDefault = chromium.executablePath();
    if (pwDefault && isExecutableFile(pwDefault)) return pwDefault;
  } catch {
    // Fall through to system binary scan and clear remediation error.
  }

  const systemBinary = discoverSystemChromium();
  if (systemBinary) return systemBinary;

  throw new Error(
    formatMissingBrowserMessage(
      `no Chromium binary found in PLAYWRIGHT_BROWSERS_PATH (${process.env.PLAYWRIGHT_BROWSERS_PATH ?? 'unset'}), ${DEFAULT_PLAYWRIGHT_CACHE}, ~/.cache/ms-playwright, or PATH`,
    ),
  );
}

// ---------------------------------------------------------------------------
// Preview Server Lifecycle (with deterministic teardown)
// ---------------------------------------------------------------------------

function allocateEphemeralPort() {
  if (process.env.CAPTURE_DOCS_PORT !== undefined && process.env.CAPTURE_DOCS_PORT !== '') {
    const parsed = Number.parseInt(process.env.CAPTURE_DOCS_PORT, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`Invalid CAPTURE_DOCS_PORT: "${process.env.CAPTURE_DOCS_PORT}"`);
    }
    return Promise.resolve(parsed);
  }

  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, PREVIEW_HOST, () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to resolve ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function probeHttp200(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function startPreviewServer(port) {
  if (!fs.existsSync(DIST_INDEX_PATH)) {
    throw new Error(
      `Missing production bundle at ${DIST_INDEX_PATH}. Run "npm run build" before capturing screenshots.`,
    );
  }

  const localViteBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'vite');
  const command = isExecutableFile(localViteBin) ? localViteBin : 'npx';
  const args = isExecutableFile(localViteBin)
    ? ['preview', '--host', PREVIEW_HOST, '--port', String(port), '--strictPort']
    : ['vite', 'preview', '--host', PREVIEW_HOST, '--port', String(port), '--strictPort'];

  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  let stderrBuf = '';
  let exited = false;
  let exitCode = null;
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const baseUrl = `http://${PREVIEW_HOST}:${port}`;
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(
        `vite preview exited prematurely with code ${exitCode}.\n${stderrBuf.trim()}`,
      );
    }
    if (await probeHttp200(`${baseUrl}/`)) {
      return { baseUrl, child };
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  await stopPreviewServer(child);
  throw new Error(
    `Timed out waiting for vite preview HTTP 200 at ${baseUrl}/.\n${stderrBuf.trim()}`,
  );
}

async function stopPreviewServer(child) {
  if (!child || child.exitCode !== null || child.killed) return;

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
      finish();
    }, 2000);
    killTimer.unref();
  });
}

// ---------------------------------------------------------------------------
// Pure-Node Deterministic PNG Decoder, Optimizer & Median-Cut Quantizer
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgb(pngBuffer) {
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (pngBuffer[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature in screenshot buffer');
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  let offset = 8;

  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) {
      throw new Error(`Truncated PNG chunk ${type}`);
    }
    if (type === 'IHDR') {
      width = pngBuffer.readUInt32BE(dataStart);
      height = pngBuffer.readUInt32BE(dataStart + 4);
      bitDepth = pngBuffer[dataStart + 8];
      colorType = pngBuffer[dataStart + 9];
    } else if (type === 'IDAT') {
      idatParts.push(pngBuffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  if (inflated.length !== height * (stride + 1)) {
    throw new Error(
      `Unexpected inflated PNG length: got ${inflated.length}, expected ${height * (stride + 1)}`,
    );
  }

  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const val = inflated[srcRow + x];
      const a = x >= bpp ? raw[dstRow + x - bpp] : 0;
      const b = y > 0 ? raw[prevRow + x] : 0;
      const c = y > 0 && x >= bpp ? raw[prevRow + x - bpp] : 0;
      let recon = val;
      if (filterType === 1) recon = (val + a) & 0xff;
      else if (filterType === 2) recon = (val + b) & 0xff;
      else if (filterType === 3) recon = (val + ((a + b) >>> 1)) & 0xff;
      else if (filterType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else if (filterType !== 0) {
        throw new Error(`Unknown PNG filter type ${filterType} at row ${y}`);
      }
      raw[dstRow + x] = recon;
    }
  }

  if (bpp === 3) {
    return { width, height, rgb: raw };
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let p = 0, s = 0, d = 0; p < width * height; p += 1, s += 4, d += 3) {
    rgb[d] = raw[s];
    rgb[d + 1] = raw[s + 1];
    rgb[d + 2] = raw[s + 2];
  }
  return { width, height, rgb };
}

function buildFilteredScanlines(pixels, width, height, bpp, mode) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * (stride + 1));

  if (mode === 'none') {
    for (let y = 0; y < height; y += 1) {
      const outRow = y * (stride + 1);
      out[outRow] = 0;
      out.set(pixels.subarray(y * stride, (y + 1) * stride), outRow + 1);
    }
    return out;
  }

  const candidates = [
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
  ];

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    const sums = [0, 0, 0, 0, 0];

    for (let x = 0; x < stride; x += 1) {
      const v = pixels[rowStart + x];
      const a = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const b = y > 0 ? pixels[prevStart + x] : 0;
      const c = y > 0 && x >= bpp ? pixels[prevStart + x - bpp] : 0;

      const f0 = v;
      const f1 = (v - a) & 0xff;
      const f2 = (v - b) & 0xff;
      const f3 = (v - ((a + b) >>> 1)) & 0xff;
      const f4 = (v - paethPredictor(a, b, c)) & 0xff;

      candidates[0][x] = f0;
      candidates[1][x] = f1;
      candidates[2][x] = f2;
      candidates[3][x] = f3;
      candidates[4][x] = f4;

      sums[0] += f0 < 128 ? f0 : 256 - f0;
      sums[1] += f1 < 128 ? f1 : 256 - f1;
      sums[2] += f2 < 128 ? f2 : 256 - f2;
      sums[3] += f3 < 128 ? f3 : 256 - f3;
      sums[4] += f4 < 128 ? f4 : 256 - f4;
    }

    let bestFilter = 0;
    let bestSum = sums[0];
    for (let f = 1; f < 5; f += 1) {
      if (sums[f] < bestSum) {
        bestSum = sums[f];
        bestFilter = f;
      }
    }

    const outRow = y * (stride + 1);
    out[outRow] = bestFilter;
    out.set(candidates[bestFilter], outRow + 1);
  }

  return out;
}

function encodePng({ width, height, colorType, pixels, palette }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType; // 2 = RGB, 3 = Indexed palette
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filter method
  ihdr[12] = 0; // non-interlaced

  const bpp = colorType === 3 ? 1 : 3;
  const adaptive = buildFilteredScanlines(pixels, width, height, bpp, 'adaptive');
  let bestCompressed = zlib.deflateSync(adaptive, { level: 9 });

  if (colorType === 3) {
    const noneFiltered = buildFilteredScanlines(pixels, width, height, 1, 'none');
    const noneCompressed = zlib.deflateSync(noneFiltered, { level: 9 });
    if (noneCompressed.length < bestCompressed.length) {
      bestCompressed = noneCompressed;
    }
  }

  const chunks = [
    Buffer.from(PNG_SIGNATURE),
    makePngChunk('IHDR', ihdr),
  ];
  if (colorType === 3) {
    const plte = Buffer.alloc(palette.length * 3);
    for (let i = 0; i < palette.length; i += 1) {
      plte[i * 3] = palette[i][0];
      plte[i * 3 + 1] = palette[i][1];
      plte[i * 3 + 2] = palette[i][2];
    }
    chunks.push(makePngChunk('PLTE', plte));
  }
  chunks.push(makePngChunk('IDAT', bestCompressed));
  chunks.push(makePngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

/**
 * Deterministic median-cut color quantization on exact 6-bit RGB histogram buckets.
 * Preserves crisp UI backgrounds/text via weighted exact channel means and zero dithering noise.
 */
function quantizeRgbMedianCut(rgb, pixelCount, maxColors) {
  const BIN_COUNT = 64 * 64 * 64;
  const counts = new Uint32Array(BIN_COUNT);
  const sumR = new Uint32Array(BIN_COUNT);
  const sumG = new Uint32Array(BIN_COUNT);
  const sumB = new Uint32Array(BIN_COUNT);

  for (let i = 0; i < pixelCount; i += 1) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    counts[key] += 1;
    sumR[key] += r;
    sumG[key] += g;
    sumB[key] += b;
  }

  const occupied = [];
  for (let key = 0; key < BIN_COUNT; key += 1) {
    const count = counts[key];
    if (count > 0) {
      occupied.push({
        key,
        count,
        r: sumR[key] / count,
        g: sumG[key] / count,
        b: sumB[key] / count,
      });
    }
  }

  function makeBox(bins) {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, totalCount = 0;
    for (let i = 0; i < bins.length; i += 1) {
      const bin = bins[i];
      totalCount += bin.count;
      if (bin.r < minR) minR = bin.r;
      if (bin.r > maxR) maxR = bin.r;
      if (bin.g < minG) minG = bin.g;
      if (bin.g > maxG) maxG = bin.g;
      if (bin.b < minB) minB = bin.b;
      if (bin.b > maxB) maxB = bin.b;
    }
    const rSpan = maxR - minR, gSpan = maxG - minG, bSpan = maxB - minB;
    const channel = gSpan >= rSpan && gSpan >= bSpan ? 'g' : rSpan >= bSpan ? 'r' : 'b';
    return {
      bins,
      totalCount,
      channel,
      priority: bins.length > 1 ? totalCount * Math.max(rSpan, gSpan, bSpan) : 0,
    };
  }

  const boxes = [makeBox(occupied)];
  while (boxes.length < maxColors) {
    let bestIdx = -1;
    let bestPriority = 0;
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].priority > bestPriority) {
        bestPriority = boxes[i].priority;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const target = boxes[bestIdx];
    const ch = target.channel;
    const sorted = target.bins.slice().sort((a, b) => a[ch] - b[ch] || a.key - b.key);
    const half = target.totalCount / 2;
    let running = 0;
    let splitIdx = 1;
    for (let i = 0; i < sorted.length - 1; i += 1) {
      running += sorted[i].count;
      splitIdx = i + 1;
      if (running >= half) break;
    }

    const left = makeBox(sorted.slice(0, splitIdx));
    const right = makeBox(sorted.slice(splitIdx));
    boxes.splice(bestIdx, 1, left, right);
  }

  const palette = boxes
    .map((box) => {
      let wR = 0;
      let wG = 0;
      let wB = 0;
      let total = 0;
      for (let i = 0; i < box.bins.length; i += 1) {
        const bin = box.bins[i];
        wR += sumR[bin.key];
        wG += sumG[bin.key];
        wB += sumB[bin.key];
        total += bin.count;
      }
      return [Math.round(wR / total), Math.round(wG / total), Math.round(wB / total)];
    })
    .sort(
      (a, b) =>
        a[0] * 299 + a[1] * 587 + a[2] * 114 - (b[0] * 299 + b[1] * 587 + b[2] * 114) ||
        a[0] - b[0] ||
        a[1] - b[1] ||
        a[2] - b[2],
    );

  const lut = new Uint8Array(BIN_COUNT);
  for (let i = 0; i < occupied.length; i += 1) {
    const bin = occupied[i];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let p = 0; p < palette.length; p += 1) {
      const dr = bin.r - palette[p][0];
      const dg = bin.g - palette[p][1];
      const db = bin.b - palette[p][2];
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = p;
      }
    }
    lut[bin.key] = bestIdx;
  }

  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const key = ((rgb[i * 3] >> 2) << 12) | ((rgb[i * 3 + 1] >> 2) << 6) | (rgb[i * 3 + 2] >> 2);
    indices[i] = lut[key];
  }

  return { palette, indices };
}

function optimizeScreenshotPng(rawPngBuffer) {
  const { width, height, rgb } = decodePngToRgb(rawPngBuffer);
  if (width !== VIEWPORT.width || height !== VIEWPORT.height) {
    throw new Error(
      `Unexpected screenshot dimensions ${width}x${height}; expected ${VIEWPORT.width}x${VIEWPORT.height}`,
    );
  }

  const losslessRgb = encodePng({ width, height, colorType: 2, pixels: rgb });
  if (losslessRgb.length <= TARGET_PER_SHOT_MAX_BYTES) {
    return { buffer: losslessRgb, mode: 'lossless-rgb' };
  }

  const pixelCount = width * height;
  const paletteSteps = [256, 192, 128, 96, 64];
  let best = losslessRgb;
  let bestMode = 'lossless-rgb';

  for (const maxColors of paletteSteps) {
    const { palette, indices } = quantizeRgbMedianCut(rgb, pixelCount, maxColors);
    const indexedPng = encodePng({
      width,
      height,
      colorType: 3,
      pixels: indices,
      palette,
    });
    if (indexedPng.length < best.length) {
      best = indexedPng;
      bestMode = `indexed-${palette.length}`;
    }
    if (indexedPng.length <= TARGET_PER_SHOT_MAX_BYTES) {
      return { buffer: indexedPng, mode: `indexed-${palette.length}` };
    }
  }

  if (best.length > HARD_PER_SHOT_MAX_BYTES) {
    throw new Error(
      `Optimized PNG still exceeds ${HARD_PER_SHOT_MAX_BYTES} bytes (${best.length} bytes, mode=${bestMode})`,
    );
  }
  return { buffer: best, mode: bestMode };
}

// ---------------------------------------------------------------------------
// Page Verification & Shot Capture
// ---------------------------------------------------------------------------

function isAllowedOfflineUrl(rawUrl) {
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('about:')) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

async function waitForStableContourSettle(page) {
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    const deadline = performance.now() + 3000;
    let lastCount = performance.getEntriesByName('wf2:contour-settle', 'measure').length;
    let stableSince = performance.now();
    while (performance.now() < deadline) {
      await new Promise((r) => requestAnimationFrame(() => r()));
      const current = performance.getEntriesByName('wf2:contour-settle', 'measure').length;
      if (current !== lastCount) {
        lastCount = current;
        stableSince = performance.now();
      } else if (current > 0 && performance.now() - stableSince >= 180) {
        break;
      }
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
}

async function waitForSettledWorkspace(page, shot) {
  await page.locator('[data-testid="wf2-app-shell"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.wn-top-header').waitFor({ state: 'visible', timeout: 10_000 });
  await page
    .locator('[data-testid="map-attribution-footer"]')
    .waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('[data-testid="inspector-title"]').waitFor({ state: 'visible', timeout: 10_000 });

  await page.waitForFunction(
    () => {
      const dateEl = document.querySelector('[data-testid="forecast-date-pill"]');
      const dateText = dateEl?.textContent?.trim() ?? '';
      const loadingOverlay = document.querySelector('[data-state-overlay="loading"]');
      const inlineLoading = document.querySelector('.wf2-inline-loading-pill');
      return dateText.length > 0 && dateText !== '—' && !loadingOverlay && !inlineLoading;
    },
    null,
    { timeout: 10_000 },
  );

  // Ensure layer, dock, and view match the requested URL state.
  await page.waitForFunction(
    ({ expectedLayer, expectedDock, expectedView }) => {
      const layerBtn = document.querySelector(`[data-testid="layer-btn-${expectedLayer}"]`);
      const dockEl = document.querySelector('.inspector-dock');
      return (
        layerBtn?.getAttribute('aria-pressed') === 'true' &&
        dockEl?.getAttribute('data-dock') === expectedDock &&
        dockEl?.getAttribute('data-view') === expectedView
      );
    },
    {
      expectedLayer: shot.expectedLayer,
      expectedDock: shot.expectedDock,
      expectedView: shot.expectedView,
    },
    { timeout: 10_000 },
  );

  await waitForStableContourSettle(page);
}

async function assertPreSaveInvariants(page, shot, telemetry, clipY) {
  if (telemetry.pageErrors.length > 0) {
    throw new Error(`${shot.id}: pageerror detected: ${telemetry.pageErrors.join(' | ')}`);
  }
  if (telemetry.consoleErrors.length > 0) {
    throw new Error(`${shot.id}: console.error detected: ${telemetry.consoleErrors.join(' | ')}`);
  }
  if (telemetry.externalRequests.length > 0) {
    throw new Error(
      `${shot.id}: unexpected external network requests: ${telemetry.externalRequests.join(', ')}`,
    );
  }

  const headerText = ((await page.locator('.wn-top-header').textContent()) ?? '').trim();
  if (headerText.length === 0) {
    throw new Error(`${shot.id}: TopHeader rendered empty text`);
  }

  const footer = page.locator('[data-testid="map-attribution-footer"]');
  if (!(await footer.isVisible())) {
    throw new Error(`${shot.id}: MapAttributionFooter is not visible`);
  }
  const footerText = ((await footer.textContent()) ?? '').trim();
  if (footerText.length === 0) {
    throw new Error(`${shot.id}: MapAttributionFooter rendered empty text`);
  }

  // Verify harness visibility contract non-vacuously (zero CSS injection).
  const harness = page.locator('[data-testid="dev-scenario-harness"]');
  const harnessControls = page.locator('.wf2-harness-controls');
  if (shot.hideHarness) {
    if ((await harnessControls.count()) !== 0 || (await harnessControls.isVisible())) {
      throw new Error(`${shot.id}: DevScenarioHarness controls must be unmounted in Shots 1-4`);
    }
    if ((await harness.count()) > 0 && (await harness.isVisible())) {
      const barBox = await harness.boundingBox();
      const headerBox = await page.locator('.wn-top-header').boundingBox();
      if (!barBox || !headerBox) {
        throw new Error(`${shot.id}: missing harness or header geometry for clip verification`);
      }
      if (barBox.y + barBox.height > clipY + 0.5) {
        throw new Error(
          `${shot.id}: DevScenarioHarness bar bottom (${barBox.y + barBox.height}) intrudes into clipY=${clipY}`,
        );
      }
      if (headerBox.y < clipY - 0.5) {
        throw new Error(
          `${shot.id}: TopHeader top (${headerBox.y}) is clipped above clipY=${clipY}`,
        );
      }
    }
  } else {
    if (clipY !== 0) {
      throw new Error(`${shot.id}: Shot 5 must capture full unclipped viewport (clipY=${clipY})`);
    }
    if (!(await harness.isVisible()) || !(await harnessControls.isVisible())) {
      throw new Error(`${shot.id}: DevScenarioHarness must be visible and expanded in Shot 5`);
    }
    if (!(await page.locator('[data-testid="scenario-btn-populated"]').isVisible())) {
      throw new Error(`${shot.id}: DevScenarioHarness scenario buttons must be visible in Shot 5`);
    }
  }

  // Verify map layout popover & theme & inspector widgets for specialized shots.
  if (shot.openMapLayout) {
    const popover = page.getByRole('dialog', { name: 'Customize map layout' });
    if (!(await popover.isVisible())) {
      throw new Error(`${shot.id}: Customize map layout popover must be visible`);
    }
  }

  const actualTheme = await page.evaluate(() =>
    document.documentElement.getAttribute('data-theme'),
  );
  if (actualTheme !== shot.theme) {
    throw new Error(`${shot.id}: expected data-theme="${shot.theme}", got "${actualTheme}"`);
  }

  if (shot.expectedView === 'split') {
    if (!(await page.locator('.meteogram-view').isVisible())) {
      throw new Error(`${shot.id}: Meteogram view not visible in split dock`);
    }
    if (!(await page.locator('[data-skewt-svg="true"]').isVisible())) {
      throw new Error(`${shot.id}: Skew-T SVG not visible in split dock`);
    }
  } else if (shot.expectedView === 'skewt') {
    if (!(await page.locator('[data-skewt-svg="true"]').isVisible())) {
      throw new Error(`${shot.id}: Skew-T SVG not visible in skewt view`);
    }
  }

  // Verify non-empty rendered map canvases with bounding box & pixel-sampling variance check.
  const canvasCheck = await page.evaluate(() => {
    const inspectCanvas = (selector) => {
      const canvas = document.querySelector(selector);
      if (!(canvas instanceof HTMLCanvasElement)) {
        return { ok: false, reason: `${selector} missing` };
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 200 || rect.height <= 200) {
        return {
          ok: false,
          reason: `${selector} bounding box too small (${Math.round(rect.width)}x${Math.round(rect.height)})`,
        };
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return { ok: false, reason: `${selector} 2d context unavailable` };

      const w = canvas.width;
      const h = canvas.height;
      if (w <= 0 || h <= 0) {
        return { ok: false, reason: `${selector} backing buffer is empty (${w}x${h})` };
      }
      const data = ctx.getImageData(0, 0, w, h).data;
      const stepX = Math.max(1, Math.floor(w / 40));
      const stepY = Math.max(1, Math.floor(h / 40));
      let nonZeroAlpha = 0;
      let sampleCount = 0;
      let sumLuma = 0;
      let sumLumaSq = 0;
      const distinct = new Set();

      for (let y = 0; y < h; y += stepY) {
        for (let x = 0; x < w; x += stepX) {
          const idx = (y * w + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const a = data[idx + 3];
          if (a > 0) {
            nonZeroAlpha += 1;
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            sumLuma += luma;
            sumLumaSq += luma * luma;
            distinct.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
          }
          sampleCount += 1;
        }
      }

      const mean = nonZeroAlpha > 0 ? sumLuma / nonZeroAlpha : 0;
      const variance = nonZeroAlpha > 0 ? sumLumaSq / nonZeroAlpha - mean * mean : 0;
      return {
        ok: nonZeroAlpha > 20 && distinct.size >= 6 && variance > 8,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        sampleCount,
        nonZeroAlpha,
        distinctColors: distinct.size,
        lumaVariance: Number(variance.toFixed(2)),
      };
    };

    return {
      basemap: inspectCanvas('[data-testid="basemap-canvas"]'),
      overlay: inspectCanvas('[data-testid="overlay-canvas"]'),
    };
  });

  if (!canvasCheck.basemap.ok) {
    throw new Error(
      `${shot.id}: basemap canvas failed non-blank variance check: ${JSON.stringify(canvasCheck.basemap)}`,
    );
  }
  if (!canvasCheck.overlay.ok) {
    throw new Error(
      `${shot.id}: overlay canvas failed non-blank variance check: ${JSON.stringify(canvasCheck.overlay)}`,
    );
  }
}

async function captureShot(browser, baseUrl, shot) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: shot.theme,
  });

  try {
    const page = await context.newPage();
    const telemetry = {
      consoleErrors: [],
      pageErrors: [],
      externalRequests: [],
    };

    page.on('console', (msg) => {
      if (msg.type() === 'error') telemetry.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      telemetry.pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      if (!isAllowedOfflineUrl(req.url())) {
        telemetry.externalRequests.push(`${req.method()} ${req.url()}`);
      }
    });

    await page.goto(`${baseUrl}/${shot.query}`, { waitUntil: 'domcontentloaded' });
    await waitForSettledWorkspace(page, shot);

    if (shot.theme === 'dark') {
      const toggle = page.locator('[data-testid="theme-toggle"]');
      const pressed = await toggle.getAttribute('aria-pressed');
      if (pressed !== 'true') {
        await toggle.click();
      }
      await page.mouse.move(0, 0);
      await page.waitForFunction(
        () => document.documentElement.getAttribute('data-theme') === 'dark',
        null,
        { timeout: 5_000 },
      );
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await waitForStableContourSettle(page);
    }

    if (shot.openMapLayout) {
      await page.getByRole('button', { name: 'Map layout' }).click();
      await page.mouse.move(0, 0);
      await page
        .getByRole('dialog', { name: 'Customize map layout' })
        .waitFor({ state: 'visible', timeout: 5_000 });
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await waitForStableContourSettle(page);
    }

    let clipY = 0;
    if (shot.hideHarness) {
      // src/App.tsx unconditionally mounts <DevScenarioHarness /> in vite preview
      // (required by tests/e2e/wf2.spec.ts). Collapse it via the real UI button so
      // .wf2-harness-controls unmounts from the DOM without CSS injection, then
      // expand the viewport by the collapsed bar height and clip the 1440x900
      // user-facing workspace cleanly below the bar.
      const harness = page.locator('[data-testid="dev-scenario-harness"]');
      if ((await harness.count()) > 0 && (await harness.isVisible())) {
        const collapseBtn = page.getByRole('button', { name: 'Collapse scenario harness' });
        if ((await collapseBtn.count()) > 0 && (await collapseBtn.isVisible())) {
          await collapseBtn.click();
          await page.mouse.move(0, 0);
          await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
          });
        }
        await page.locator('.wf2-harness-controls').waitFor({ state: 'detached', timeout: 5_000 });
        const barBox = await harness.boundingBox();
        if (!barBox || barBox.height <= 0) {
          throw new Error(`${shot.id}: collapsed DevScenarioHarness has invalid bounding box`);
        }
        clipY = Math.ceil(barBox.y + barBox.height);
        await page.setViewportSize({
          width: VIEWPORT.width,
          height: VIEWPORT.height + clipY,
        });
        await waitForStableContourSettle(page);
      }
    }

    await assertPreSaveInvariants(page, shot, telemetry, clipY);

    const rawPng = await page.screenshot({
      type: 'png',
      fullPage: false,
      clip: { x: 0, y: clipY, width: VIEWPORT.width, height: VIEWPORT.height },
      animations: 'disabled',
    });
    const optimized = optimizeScreenshotPng(rawPng);

    const outPath = path.join(REPO_ROOT, shot.relativePath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, optimized.buffer);

    return {
      id: shot.id,
      relativePath: shot.relativePath,
      rawBytes: rawPng.length,
      finalBytes: optimized.buffer.length,
      mode: optimized.mode,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const startedAt = Date.now();
  const executablePath = resolveChromiumExecutable();
  const port = await allocateEphemeralPort();

  let serverHandle = null;
  let browser = null;

  const handleSignal = async (signal) => {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Ignore teardown error during signal handling.
      }
    }
    if (serverHandle) {
      await stopPreviewServer(serverHandle.child);
    }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.once('SIGINT', () => void handleSignal('SIGINT'));
  process.once('SIGTERM', () => void handleSignal('SIGTERM'));

  try {
    serverHandle = await startPreviewServer(port);

    try {
      browser = await chromium.launch({
        headless: true,
        executablePath,
        args: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(formatMissingBrowserMessage(msg));
    }

    const results = [];
    for (const shot of SHOTS) {
      results.push(await captureShot(browser, serverHandle.baseUrl, shot));
    }

    const budgetReport = checkScreenshotBudgets(REPO_ROOT);
    if (!budgetReport.ok) {
      throw new Error(
        `Screenshot budget verification failed:\n  - ${budgetReport.errors.join('\n  - ')}`,
      );
    }

    const elapsedMs = Date.now() - startedAt;
    console.log(
      `Captured ${results.length} docs screenshots (${VIEWPORT.width}x${VIEWPORT.height}) in ${(elapsedMs / 1000).toFixed(2)}s:`,
    );
    for (const item of results) {
      console.log(
        `  - ${item.relativePath}: ${(item.finalBytes / 1024).toFixed(1)} KB (${item.finalBytes} B, ${item.mode}, raw ${(item.rawBytes / 1024).toFixed(1)} KB)`,
      );
    }
    console.log(
      `Totals: README 4-shot = ${(budgetReport.readmeTotalBytes / 1024).toFixed(1)} KB / ${(budgetReport.readmeMaxBytes / 1024).toFixed(1)} KB; All 5-shot = ${(budgetReport.allTotalBytes / 1024).toFixed(1)} KB / ${(budgetReport.totalMaxBytes / 1024).toFixed(1)} KB`,
    );

    if (elapsedMs > MAX_CAPTURE_DURATION_MS) {
      throw new Error(
        `Screenshot capture exceeded ${MAX_CAPTURE_DURATION_MS / 1000}s budget (${(elapsedMs / 1000).toFixed(2)}s)`,
      );
    }
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Ignore close error on failed launch.
      }
    }
    if (serverHandle) {
      await stopPreviewServer(serverHandle.child);
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
