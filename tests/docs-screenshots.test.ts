import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALL_SHOTS,
  DEFAULT_README_SHOTS,
  DEFAULT_SCREENSHOT_BUDGETS,
  checkPublicRepoBoundary,
  checkScreenshotBudgets,
  inspectPngFile,
} from '../scripts/lib/docs-checks.mjs';

interface NodeFsLike {
  existsSync(targetPath: string): boolean;
  statSync(targetPath: string): { isFile(): boolean; size: number };
  readFileSync(filePath: string, encoding: 'utf8'): string;
  readFileSync(filePath: string): Uint8Array;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeCryptoLike {
  createHash(algorithm: string): {
    update(data: Uint8Array): { digest(encoding: 'hex'): string };
  };
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function getNodeBuiltins(): {
  proc: NodeProcessLike;
  fs: NodeFsLike;
  path: NodePathLike;
  crypto: NodeCryptoLike;
} {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  const crypto = proc?.getBuiltinModule('node:crypto') as NodeCryptoLike | undefined;
  if (!proc || !fs || !path || !crypto) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return { proc, fs, path, crypto };
}

const { proc, fs, path, crypto } = getNodeBuiltins();
const REPO_ROOT = proc.cwd();
const CAPTURE_SCRIPT_PATH = path.resolve(REPO_ROOT, 'scripts/capture-docs.mjs');

function parsePngChunkTypes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    types.push(type);
    const nextOffset = offset + 12 + length;
    if (nextOffset > bytes.byteLength || nextOffset <= offset) {
      throw new Error(`Malformed PNG chunk "${type}" at byte ${offset} (length=${length})`);
    }
    offset = nextOffset;
    if (type === 'IEND') break;
  }
  return types;
}

describe('docs screenshots assets (browser-free verification)', () => {
  it('verifies all 5 canonical 1440x900 PNGs exist and meet per-shot, README, and total byte budgets', () => {
    const report = checkScreenshotBudgets(REPO_ROOT);

    expect(report.errors, `Budget errors: ${report.errors.join('; ')}`).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.shots).toHaveLength(DEFAULT_ALL_SHOTS.length);
    expect(report.shots.map((shot) => shot.relativePath)).toEqual([...DEFAULT_ALL_SHOTS]);

    for (const shot of report.shots) {
      expect(shot.exists, `${shot.relativePath} must exist`).toBe(true);
      expect(shot.ok, `${shot.relativePath} errors: ${shot.errors.join('; ')}`).toBe(true);
      expect(shot.width, `${shot.relativePath} width`).toBe(
        DEFAULT_SCREENSHOT_BUDGETS.expectedWidth,
      );
      expect(shot.height, `${shot.relativePath} height`).toBe(
        DEFAULT_SCREENSHOT_BUDGETS.expectedHeight,
      );
      expect(shot.sizeBytes, `${shot.relativePath} non-empty`).toBeGreaterThan(1024);
      expect(shot.sizeBytes, `${shot.relativePath} <= 250 KB`).toBeLessThanOrEqual(250_000);
    }

    expect(report.readmeTotalBytes).toBeGreaterThan(0);
    expect(report.readmeTotalBytes).toBeLessThanOrEqual(1_000_000);
    expect(report.allTotalBytes).toBeGreaterThan(report.readmeTotalBytes);
    expect(report.allTotalBytes).toBeLessThanOrEqual(1_500_000);
  });

  it('verifies every captured PNG has complete IHDR/IDAT/IEND structure and unique content', () => {
    const digests = new Map<string, string>();

    for (const relPath of DEFAULT_ALL_SHOTS) {
      const fullPath = path.resolve(REPO_ROOT, relPath);
      const inspected = inspectPngFile(fullPath, {
        maxBytes: 250_000,
        minBytes: 1025,
        expectedWidth: 1440,
        expectedHeight: 900,
      });
      expect(inspected.ok, `${relPath}: ${inspected.errors.join('; ')}`).toBe(true);

      const bytes = fs.readFileSync(fullPath);
      const chunkTypes = parsePngChunkTypes(bytes);
      expect(chunkTypes[0], `${relPath} first chunk`).toBe('IHDR');
      expect(chunkTypes, `${relPath} must contain IDAT`).toContain('IDAT');
      expect(chunkTypes[chunkTypes.length - 1], `${relPath} last chunk`).toBe('IEND');

      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const duplicateOf = digests.get(sha256);
      expect(duplicateOf, `${relPath} duplicates ${duplicateOf ?? ''}`).toBeUndefined();
      digests.set(sha256, relPath);
    }

    expect(digests.size).toBe(DEFAULT_ALL_SHOTS.length);
  });

  it('verifies README 4-shot set is strictly a subset of all 5 tracked screenshots', () => {
    expect(DEFAULT_README_SHOTS).toHaveLength(4);
    expect(DEFAULT_ALL_SHOTS).toHaveLength(5);
    for (const relPath of DEFAULT_README_SHOTS) {
      expect(DEFAULT_ALL_SHOTS).toContain(relPath);
    }
    expect(DEFAULT_ALL_SHOTS).toContain('docs/screenshots/05-harness-states.png');
  });

  it('enforces strict failure when per-shot budget is tightened below actual PNG size', () => {
    const heroPath = path.resolve(REPO_ROOT, DEFAULT_README_SHOTS[0]!);
    expect(fs.existsSync(heroPath)).toBe(true);
    const actualSize = fs.statSync(heroPath).size;
    const tightened = checkScreenshotBudgets(REPO_ROOT, {
      perShotMaxBytes: Math.max(1025, actualSize - 1),
    });
    expect(tightened.ok).toBe(false);
    expect(tightened.errors.length).toBeGreaterThan(0);
  });
});

describe('scripts/capture-docs.mjs static contract', () => {
  it('exists, passes public-repo boundary checks, and honors PLAYWRIGHT_BROWSERS_PATH', () => {
    expect(fs.existsSync(CAPTURE_SCRIPT_PATH)).toBe(true);
    expect(fs.statSync(CAPTURE_SCRIPT_PATH).isFile()).toBe(true);

    const source = fs.readFileSync(CAPTURE_SCRIPT_PATH, 'utf8');
    const boundary = checkPublicRepoBoundary(source);
    expect(boundary.violations, `Boundary violations: ${boundary.violations.join('; ')}`).toEqual(
      [],
    );
    expect(boundary.ok).toBe(true);

    expect(source).toContain('PLAYWRIGHT_BROWSERS_PATH');
    expect(source).toContain('npx playwright install chromium');
    expect(source).toContain('checkScreenshotBudgets');
    expect(source).toContain('DEFAULT_SCREENSHOT_BUDGETS.expectedWidth');
    expect(source).toContain('DEFAULT_SCREENSHOT_BUDGETS.expectedHeight');
    expect(source).toContain('deviceScaleFactor');
    expect(source).toContain('map-attribution-footer');
    expect(source).toContain('dev-scenario-harness');
    expect(source).toContain('Collapse scenario harness');
    expect(source).toContain('wf2-harness-controls');
    expect(source).not.toContain('HIDE_HARNESS_CSS');
    expect(source).not.toContain('addStyleTag');
    expect(source).not.toContain('display: none');
    expect(source).toContain('finally');

    for (const relPath of DEFAULT_ALL_SHOTS) {
      expect(source, `capture script must reference ${relPath}`).toContain(relPath);
    }
  });
});
