import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ALL_SHOTS,
  DEFAULT_README_SHOTS,
  DEFAULT_SCREENSHOT_BUDGETS,
  PNG_SIGNATURE,
  checkEnvFlagParity,
  checkPublicRepoBoundary,
  checkSafetyDisclaimer,
  checkScreenshotBudgets,
  checkScriptParity,
  extractEnvFlagsFromSources,
  extractPackageScripts,
  extractRelativeLinks,
  inspectPngBuffer,
  inspectPngFile,
  validatePagesWorkflow,
  verifyRelativeLinks,
  type PngInspectionResult,
  type RelativeLink,
} from '../scripts/lib/docs-checks.mjs';

interface NodeFsLike {
  mkdtempSync(prefix: string): string;
  mkdirSync(dirPath: string, options?: { recursive?: boolean }): void;
  writeFileSync(filePath: string, data: string | Uint8Array): void;
  readFileSync(filePath: string, encoding: 'utf8'): string;
  rmSync(targetPath: string, options?: { recursive?: boolean; force?: boolean }): void;
}

interface NodePathLike {
  join(...segments: string[]): string;
  resolve(...segments: string[]): string;
  dirname(filePath: string): string;
}

interface NodeOsLike {
  tmpdir(): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function getNodeBuiltins(): {
  proc: NodeProcessLike;
  fs: NodeFsLike;
  path: NodePathLike;
  os: NodeOsLike;
} {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  const os = proc?.getBuiltinModule('node:os') as NodeOsLike | undefined;
  if (!proc || !fs || !path || !os) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return { proc, fs, path, os };
}

const { proc, fs, path, os } = getNodeBuiltins();
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-soaring-docs-checks-'));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(rootDir: string, relativePath: string, data: string | Uint8Array): string {
  const fullPath = path.join(rootDir, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, data);
  return fullPath;
}

function buildSyntheticPng(
  width: number,
  height: number,
  totalBytes: number,
  overrides?: {
    signature?: readonly number[];
    ihdrLength?: number;
    chunkType?: string;
  },
): Uint8Array {
  const bytes = new Uint8Array(totalBytes);
  const sig = overrides?.signature ?? PNG_SIGNATURE;
  for (let i = 0; i < Math.min(sig.length, totalBytes); i += 1) {
    bytes[i] = sig[i];
  }
  if (totalBytes >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(8, overrides?.ihdrLength ?? 13, false);
    const chunkType = overrides?.chunkType ?? 'IHDR';
    for (let i = 0; i < 4; i += 1) {
      bytes[12 + i] = chunkType.charCodeAt(i);
    }
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
  }
  return bytes;
}

const VALID_PAGES_WORKFLOW = `
name: Deploy GitHub Pages
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - env:
          VITE_BASE_PATH: /\${{ github.event.repository.name }}/
        run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
`;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('docs-checks module boundaries and test isolation', () => {
  it('imports only Node built-in modules and never depends on Playwright or third-party packages', () => {
    const repoRoot = proc.cwd();
    const libSource = fs.readFileSync(path.resolve(repoRoot, 'scripts/lib/docs-checks.mjs'), 'utf8');
    const imports = Array.from(libSource.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)).map(
      (match) => match[1],
    );

    expect(imports.sort()).toEqual(['node:fs', 'node:path']);
    expect(libSource).not.toMatch(/playwright|chromium|webdriver/i);
  });

  it('registers tests/*.test.ts in vitest.config.ts while keeping tests/e2e/** and *.spec.ts excluded', () => {
    const repoRoot = proc.cwd();
    const vitestCfg = fs.readFileSync(path.resolve(repoRoot, 'vitest.config.ts'), 'utf8');

    expect(vitestCfg).toContain("'tests/*.test.ts'");
    expect(vitestCfg).toContain("'tests/e2e/**'");
    expect(vitestCfg).toContain("'**/*.spec.ts'");
  });

  it('exports canonical screenshot defaults matching WF-3 budgets', () => {
    expect(DEFAULT_README_SHOTS).toHaveLength(4);
    expect(DEFAULT_ALL_SHOTS).toHaveLength(5);
    expect(DEFAULT_SCREENSHOT_BUDGETS).toEqual({
      perShotMaxBytes: 250_000,
      readmeMaxBytes: 1_000_000,
      totalMaxBytes: 1_500_000,
      minBytes: 1025,
      expectedWidth: 1440,
      expectedHeight: 900,
    });
  });
});

describe('checkPublicRepoBoundary', () => {
  it('passes clean public documentation including generic GCS bucket placeholders', () => {
    const cleanDoc = [
      '# wn-soaring',
      'Deploy to GitHub Pages or upload `dist/` to `gs://<your-bucket>/wn-soaring/`.',
      'Or upload directly to gs://<your-bucket>.',
      'You can also pass `gs://${GCS_BUCKET}/dist` or `gs://YOUR_BUCKET/app`.',
      'External links like https://go.dev/doc and https://github.com/org/go/blob/main/README.md are public.',
      'Unrelated domains like notcorp.google.com, my-corp.google.com, and notcorp.goog are not corp subdomains.',
      'Words like cyborg and logo/icon.png are safe.',
    ].join('\n');

    const result = checkPublicRepoBoundary(cleanDoc, 'docs/deployment.md');
    expect(result).toEqual({ ok: true, violations: [] });
  });

  it('flags wildcard and leading-dot internal corp domain forms', () => {
    const wildcardDoc = [
      'Never link to *.corp.google.com or .corp.google.com.',
      'Also forbid *.corp.goog and .corp.goog.',
    ].join('\n');

    const result = checkPublicRepoBoundary(wildcardDoc, 'README.md');
    expect(result.ok).toBe(false);
    expect(
      result.violations.filter((v) => v.includes('README.md:1') && v.includes('corp.google.com')),
    ).toHaveLength(2);
    expect(
      result.violations.filter((v) => v.includes('README.md:2') && v.includes('corp.goog')),
    ).toHaveLength(2);
  });

  it('flags corp domains, bare go/ shortlinks, google3/, internal gs:// buckets, corp terms, and credentials', () => {
    const fakeGoogleKey = `AIza${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r'}`;
    const fakeGithubPat = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;
    const fakeSecretKey = `sk-${'1234567890abcdefghijKLMN'}`;

    const leakyDoc = [
      'Internal doc: https://artifacts.corp.google.com/abc123',
      'Studio link: https://ai-product-studio.corp.goog/?card=WF-3',
      'Shortlink: see go/wn-soaring-internal for context',
      'Source: //depot/google3/cloud/weathernext/main.go',
      'Bucket: gs://weathernext-prod-internal/forecasts/',
      'Workflow: sync in Piper / CitC, test with Stubby on Borg.',
      `Key1: ${fakeGoogleKey}`,
      `Key2: ${fakeGithubPat}`,
      `Key3: ${fakeSecretKey}`,
    ].join('\n');

    const result = checkPublicRepoBoundary(leakyDoc, 'README.md');
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.includes('README.md:1') && v.includes('corp.google.com'))).toBe(
      true,
    );
    expect(result.violations.some((v) => v.includes('README.md:2') && v.includes('corp.goog'))).toBe(true);
    expect(result.violations.some((v) => v.includes('README.md:3') && v.includes('go-shortlink'))).toBe(
      true,
    );
    expect(result.violations.some((v) => v.includes('README.md:4') && v.includes('google3-path'))).toBe(
      true,
    );
    expect(
      result.violations.some((v) => v.includes('README.md:5') && v.includes('internal-gcs-bucket')),
    ).toBe(true);
    expect(
      result.violations.filter((v) => v.includes('README.md:6') && v.includes('corp-workflow-ref')),
    ).toHaveLength(4);
    expect(result.violations.some((v) => v.includes('README.md:7') && v.includes('google-api-key'))).toBe(
      true,
    );
    expect(result.violations.some((v) => v.includes('README.md:8') && v.includes('github-pat'))).toBe(true);
    expect(result.violations.some((v) => v.includes('README.md:9') && v.includes('secret-api-key'))).toBe(
      true,
    );
    // Ensure leaked credential material is redacted in output.
    const serialized = result.violations.join('\n');
    expect(serialized).not.toContain(fakeGoogleKey);
    expect(serialized).not.toContain(fakeGithubPat);
    expect(serialized).not.toContain(fakeSecretKey);
  });
});

describe('checkSafetyDisclaimer', () => {
  it('passes when offline sample-data status and not-for-official-flight-briefings warning appear within top 35 lines', () => {
    const doc = [
      '# wn-soaring',
      '',
      '> **Offline Prototype Notice:** Runs on offline sample data (v1 thermal layers only) — not for official flight briefings.',
    ].join('\n');

    expect(checkSafetyDisclaimer(doc)).toEqual({ ok: true, missing: [] });
    expect(checkSafetyDisclaimer(doc, { requireThermalOnlyScope: true })).toEqual({ ok: true, missing: [] });
  });

  it('enforces exact maxLeadLines boundary (line 35 passes, line 36 fails)', () => {
    const notice = 'Offline sample data (prototype) — not for official flight briefings.';
    const atLine35 = `${'\n'.repeat(34)}${notice}`;
    const atLine36 = `${'\n'.repeat(35)}${notice}`;

    expect(checkSafetyDisclaimer(atLine35)).toEqual({ ok: true, missing: [] });
    expect(checkSafetyDisclaimer(atLine36)).toEqual({
      ok: false,
      missing: ['offline-sample-data', 'not-for-official-flight-briefings'],
    });
  });

  it('reports specific missing clauses including optional thermal-only v1 scope', () => {
    const missingSafety = '# wn-soaring\nRuns on offline sample data.';
    expect(checkSafetyDisclaimer(missingSafety)).toEqual({
      ok: false,
      missing: ['not-for-official-flight-briefings'],
    });

    const missingOffline = '# wn-soaring\nLive feed — not for official flight briefings.';
    expect(checkSafetyDisclaimer(missingOffline)).toEqual({
      ok: false,
      missing: ['offline-sample-data'],
    });

    const missingThermalScope =
      '# wn-soaring\nOffline sample data prototype — not for official flight briefings.';
    expect(checkSafetyDisclaimer(missingThermalScope, { requireThermalOnlyScope: true })).toEqual({
      ok: false,
      missing: ['thermal-only-v1-scope'],
    });
  });

  it('rejects unknown options and invalid maxLeadLines', () => {
    expect(() =>
      // @ts-expect-error testing runtime unknown-key rejection
      checkSafetyDisclaimer('ok', { unknownFlag: true }),
    ).toThrow(/unknown option/i);
    expect(() => checkSafetyDisclaimer('ok', { maxLeadLines: 0 })).toThrow(/maxLeadLines/);
  });
});

describe('extractEnvFlagsFromSources and checkEnvFlagParity', () => {
  it('extracts deduplicated sorted VITE_* and ENABLE_* flags from live repository sources without matching bare prefixes', () => {
    const repoRoot = proc.cwd();
    const sources = [
      fs.readFileSync(path.resolve(repoRoot, 'src/contracts/env.ts'), 'utf8'),
      fs.readFileSync(path.resolve(repoRoot, 'src/map/basemap/providers.ts'), 'utf8'),
      fs.readFileSync(path.resolve(repoRoot, 'vite.config.ts'), 'utf8'),
    ];

    const flags = extractEnvFlagsFromSources(sources);
    expect(flags).toEqual([...new Set(flags)].sort());
    expect(flags).toEqual(
      expect.arrayContaining([
        'ENABLE_GMAPS_BASEMAP',
        'ENABLE_LIVE_TILES',
        'VITE_BASE_PATH',
        'VITE_DATA_PROVIDER',
      ]),
    );
    expect(flags).not.toContain('VITE_');
    expect(flags).not.toContain('ENABLE_');
  });

  it('detects newly added flags like VITE_BASE_PATH and verifies whole-identifier parity in docs', () => {
    const flags = extractEnvFlagsFromSources([
      "export default { envPrefix: ['VITE_', 'ENABLE_'], base: process.env.VITE_BASE_PATH || '/' };",
      'const x = env.VITE_DATA_PROVIDER; const y = env.ENABLE_LIVE_TILES;',
    ]);
    expect(flags).toEqual(['ENABLE_LIVE_TILES', 'VITE_BASE_PATH', 'VITE_DATA_PROVIDER']);

    const fullDoc = 'Set VITE_BASE_PATH, VITE_DATA_PROVIDER, and ENABLE_LIVE_TILES at build time.';
    expect(checkEnvFlagParity(fullDoc, flags)).toEqual({ ok: true, missing: [] });

    // Prefix substring VITE_BASE_PATH_EXTRA must not satisfy VITE_BASE_PATH.
    const partialDoc = 'Set VITE_BASE_PATH_EXTRA and VITE_DATA_PROVIDER.';
    expect(checkEnvFlagParity(partialDoc, flags)).toEqual({
      ok: false,
      missing: ['ENABLE_LIVE_TILES', 'VITE_BASE_PATH'],
    });
  });
});

describe('extractPackageScripts and checkScriptParity', () => {
  it('extracts sorted scripts from synthetic and live package.json and rejects malformed manifests', () => {
    const syntheticPkg = JSON.stringify({
      scripts: {
        'test:e2e': 'playwright test',
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
        test: 'vitest run',
        typecheck: 'tsc --noEmit',
      },
    });
    expect(extractPackageScripts(syntheticPkg)).toEqual([
      'build',
      'dev',
      'preview',
      'test',
      'test:e2e',
      'typecheck',
    ]);

    const repoRoot = proc.cwd();
    const pkgJson = fs.readFileSync(path.resolve(repoRoot, 'package.json'), 'utf8');
    const expectedLive = Object.keys((JSON.parse(pkgJson) as { scripts: Record<string, string> }).scripts).sort();
    const liveScripts = extractPackageScripts(pkgJson);
    expect(liveScripts).toEqual(expectedLive);
    expect(liveScripts).toEqual(
      expect.arrayContaining(['build', 'dev', 'preview', 'test', 'test:e2e', 'typecheck']),
    );

    expect(() => extractPackageScripts('{bad json')).toThrow();
    expect(() => extractPackageScripts('{"scripts": ["dev"]}')).toThrow(/scripts/);
  });

  it('verifies documented npm scripts and flags both missing and unknown invocations', () => {
    const scripts = ['build', 'dev', 'preview', 'test', 'test:e2e', 'typecheck'];
    const completeDocs = [
      'Run `npm ci` then `npm run dev` or `npm run build && npm run preview`.',
      'Verify with `npm run typecheck`, `npm test`, and `npm run test:e2e`.',
      'Do not run `npm run <custom-placeholder>` or `npm install` blindly.',
    ];

    expect(checkScriptParity(completeDocs, scripts)).toEqual({
      ok: true,
      missing: [],
      unknown: [],
      documented: scripts,
    });

    // Plain prose words ("dev server", "static build") must not count as documented scripts.
    const brokenDocs = [
      'Start the dev server and produce a static build.',
      'Run `npm test`, `npm run typecheck`, `npm run deploy:ghost`, and `npm start`.',
    ];
    expect(checkScriptParity(brokenDocs, scripts)).toEqual({
      ok: false,
      missing: ['build', 'dev', 'preview', 'test:e2e'],
      unknown: ['deploy:ghost', 'start'],
      documented: ['test', 'typecheck'],
    });
  });

  it('parses unquoted npm script invocations followed by sentence punctuation (., :, ?, !)', () => {
    const scripts = ['build', 'dev', 'preview', 'test', 'test:e2e', 'typecheck'];
    const proseDocs = [
      'To create a production bundle, run npm run build.',
      'npm run dev: start the local dev server.',
      'For browser verification, run npm run test:e2e: runs Playwright against dist/.',
      'Also run npm run test:e2e.',
      'Did you run npm run preview? Run npm run typecheck! Finally run npm test:',
    ];

    expect(checkScriptParity(proseDocs, scripts)).toEqual({
      ok: true,
      missing: [],
      unknown: [],
      documented: scripts,
    });

    expect(checkScriptParity('Run npm run build:ghost.', ['build'])).toEqual({
      ok: false,
      missing: ['build'],
      unknown: ['build:ghost'],
      documented: [],
    });
  });
});

describe('extractRelativeLinks and verifyRelativeLinks', () => {
  it('extracts relative links/images, strips anchors/queries, and ignores fenced code, inline code, external URLs, mailto, and #anchors', () => {
    const md = [
      '# Title',
      'See [Install](docs/installation.md#quickstart) and [Deploy](./docs/deployment.md?tab=pages#top "Deploy Guide").',
      '![Hero](docs/screenshots/01-hero-pfd.png)',
      '[![Clickable](docs/screenshots/02-wstar-split.png)](docs/installation.md)',
      'External: [Web](https://example.com/a), [Mail](mailto:pilot@example.com), [Anchor](#overview), [Query](?layer=pfd).',
      'Inline code ignored: `[ghost](docs/nonexistent.md)` and `![ghost](missing.png)`.',
      '```markdown',
      '[fenced-backtick](docs/should-ignore.md)',
      '![fenced-img](docs/should-ignore.png)',
      '```',
      '~~~md',
      '[fenced-tilde](docs/also-ignore.md)',
      '~~~',
      'After fence: [Bracket Path](<docs/with space.md>)',
    ].join('\n');

    const links: RelativeLink[] = extractRelativeLinks(md);
    expect(links).toEqual([
      {
        target: 'docs/installation.md',
        rawTarget: 'docs/installation.md#quickstart',
        kind: 'link',
        line: 2,
      },
      {
        target: './docs/deployment.md',
        rawTarget: './docs/deployment.md?tab=pages#top',
        kind: 'link',
        line: 2,
      },
      {
        target: 'docs/screenshots/01-hero-pfd.png',
        rawTarget: 'docs/screenshots/01-hero-pfd.png',
        kind: 'image',
        line: 3,
      },
      {
        target: 'docs/screenshots/02-wstar-split.png',
        rawTarget: 'docs/screenshots/02-wstar-split.png',
        kind: 'image',
        line: 4,
      },
      {
        target: 'docs/installation.md',
        rawTarget: 'docs/installation.md',
        kind: 'link',
        line: 4,
      },
      {
        target: 'docs/with space.md',
        rawTarget: 'docs/with space.md',
        kind: 'link',
        line: 14,
      },
    ]);
  });

  it('verifies existing relative targets and flags broken or repo-escaping targets on disk', () => {
    const outer = createTempDir();
    const repoRoot = path.join(outer, 'repo');
    writeFixtureFile(outer, 'secret-outside.md', '# outside');
    writeFixtureFile(repoRoot, 'docs/installation.md', '# Install\nBack to [README](../README.md).');
    writeFixtureFile(repoRoot, 'docs/screenshots/01.png', 'placeholder');
    const readmePath = writeFixtureFile(
      repoRoot,
      'README.md',
      [
        '[Install](docs/installation.md#top)',
        '![Shot](./docs/screenshots/01.png?v=1)',
        '[Missing](docs/missing.md)',
        '[Escape](../secret-outside.md)',
      ].join('\n'),
    );

    const installCheck = verifyRelativeLinks(path.join(repoRoot, 'docs/installation.md'), repoRoot);
    expect(installCheck.ok).toBe(true);
    expect(installCheck.broken).toEqual([]);

    const readmeCheck = verifyRelativeLinks(readmePath, repoRoot);
    expect(readmeCheck.ok).toBe(false);
    expect(readmeCheck.broken).toHaveLength(2);
    expect(readmeCheck.broken[0]).toMatchObject({
      target: 'docs/missing.md',
      line: 3,
      reason: 'Target file or directory does not exist',
    });
    expect(readmeCheck.broken[1]).toMatchObject({
      target: '../secret-outside.md',
      line: 4,
      reason: 'Target escapes repository root',
    });
  });
});

describe('inspectPngBuffer, inspectPngFile, and checkScreenshotBudgets', () => {
  it('validates PNG signature, IHDR dimensions (1440x900), and exact byte boundaries (> 1024 and <= 250000)', () => {
    const minOk = inspectPngBuffer(buildSyntheticPng(1440, 900, 1025));
    expect(minOk).toMatchObject({ ok: true, sizeBytes: 1025, width: 1440, height: 900, errors: [] });

    const maxOk = inspectPngBuffer(buildSyntheticPng(1440, 900, 250_000));
    expect(maxOk).toMatchObject({ ok: true, sizeBytes: 250_000, width: 1440, height: 900, errors: [] });

    const tooSmallBoundary = inspectPngBuffer(buildSyntheticPng(1440, 900, 1024));
    expect(tooSmallBoundary.ok).toBe(false);
    expect(tooSmallBoundary.errors.some((e) => e.includes('below minimum'))).toBe(true);

    const oversizedBoundary = inspectPngBuffer(buildSyntheticPng(1440, 900, 250_001));
    expect(oversizedBoundary.ok).toBe(false);
    expect(oversizedBoundary.errors.some((e) => e.includes('exceeds per-shot budget'))).toBe(true);

    const wrongDims = inspectPngBuffer(buildSyntheticPng(1280, 720, 4096));
    expect(wrongDims.ok).toBe(false);
    expect(wrongDims.width).toBe(1280);
    expect(wrongDims.height).toBe(720);
    expect(wrongDims.errors).toHaveLength(2);

    const badMagic = inspectPngBuffer(
      buildSyntheticPng(1440, 900, 4096, { signature: [0, 0, 0, 0, 0, 0, 0, 0] }),
    );
    expect(badMagic.ok).toBe(false);
    expect(badMagic.errors.some((e) => e.includes('invalid PNG magic signature'))).toBe(true);

    const badIhdr = inspectPngBuffer(buildSyntheticPng(1440, 900, 4096, { chunkType: 'tEXt' }));
    expect(badIhdr.ok).toBe(false);
    expect(badIhdr.errors.some((e) => e.includes('invalid IHDR chunk'))).toBe(true);

    const truncated = inspectPngBuffer(new Uint8Array(12));
    expect(truncated.ok).toBe(false);
    expect(truncated.width).toBeNull();

    expect(() =>
      // @ts-expect-error testing runtime rejection of non-Uint8Array view
      inspectPngBuffer(new Int8Array(24)),
    ).toThrow(/expected Uint8Array/);
    expect(() =>
      // @ts-expect-error testing runtime unknown-key rejection
      inspectPngBuffer(buildSyntheticPng(1440, 900, 2048), { bogus: true }),
    ).toThrow(/unknown option/i);
  });

  it('inspects PNG files on disk and reports missing files cleanly without throwing', () => {
    const dir = createTempDir();
    const validPath = writeFixtureFile(dir, 'shot.png', buildSyntheticPng(1440, 900, 50_000));
    const missingPath = path.join(dir, 'does-not-exist.png');

    const okResult: PngInspectionResult = inspectPngFile(validPath);
    expect(okResult).toMatchObject({
      ok: true,
      exists: true,
      sizeBytes: 50_000,
      width: 1440,
      height: 900,
      errors: [],
    });

    const missingResult = inspectPngFile(missingPath);
    expect(missingResult).toMatchObject({
      ok: false,
      exists: false,
      sizeBytes: 0,
      width: null,
      height: null,
    });
    expect(missingResult.errors[0]).toContain('does not exist');
  });

  it('enforces per-shot, 4-shot README (<= 1.0 MB), and 5-shot total (<= 1.5 MB) budgets', () => {
    const repoRoot = createTempDir();
    for (const rel of DEFAULT_ALL_SHOTS) {
      writeFixtureFile(repoRoot, rel, buildSyntheticPng(1440, 900, 250_000));
    }

    const passing = checkScreenshotBudgets(repoRoot);
    expect(passing.ok).toBe(true);
    expect(passing.readmeTotalBytes).toBe(1_000_000);
    expect(passing.allTotalBytes).toBe(1_250_000);
    expect(passing.shots).toHaveLength(5);

    const readmeBudgetExceeded = checkScreenshotBudgets(repoRoot, {
      readmeMaxBytes: 999_999,
    });
    expect(readmeBudgetExceeded.ok).toBe(false);
    expect(readmeBudgetExceeded.errors.some((e) => e.includes('README screenshot total'))).toBe(true);

    const totalBudgetExceeded = checkScreenshotBudgets(repoRoot, {
      totalMaxBytes: 1_249_999,
    });
    expect(totalBudgetExceeded.ok).toBe(false);
    expect(totalBudgetExceeded.errors.some((e) => e.includes('All docs/screenshots total'))).toBe(true);

    const escapingShot = checkScreenshotBudgets(repoRoot, {
      readmeShots: ['../outside.png'],
      allShots: ['../outside.png'],
    });
    expect(escapingShot.ok).toBe(false);
    expect(escapingShot.errors[0]).toContain('escapes repository root');
  });
});

describe('validatePagesWorkflow', () => {
  it('accepts a valid least-privilege GitHub Pages workflow with Node 22 and dist upload', () => {
    expect(validatePagesWorkflow(VALID_PAGES_WORKFLOW)).toEqual({ ok: true, errors: [] });
  });

  it('rejects write-all, contents: write, and other over-privileged write permissions', () => {
    const writeAllYaml = VALID_PAGES_WORKFLOW.replace(
      'permissions:\n  contents: read\n  pages: write\n  id-token: write',
      'permissions: write-all',
    );
    const writeAllRes = validatePagesWorkflow(writeAllYaml);
    expect(writeAllRes.ok).toBe(false);
    expect(writeAllRes.errors.some((e) => e.includes('write-all'))).toBe(true);

    const contentsWriteYaml = VALID_PAGES_WORKFLOW.replace('contents: read', 'contents: write');
    const contentsWriteRes = validatePagesWorkflow(contentsWriteYaml);
    expect(contentsWriteRes.ok).toBe(false);
    expect(contentsWriteRes.errors.some((e) => e.includes('contents: write'))).toBe(true);

    const extraWriteYaml = VALID_PAGES_WORKFLOW.replace(
      'id-token: write',
      'id-token: write\n  packages: write',
    );
    const extraWriteRes = validatePagesWorkflow(extraWriteYaml);
    expect(extraWriteRes.ok).toBe(false);
    expect(extraWriteRes.errors.some((e) => e.includes('packages: write'))).toBe(true);
  });

  it('rejects Node 20, missing build/deploy steps, wrong upload path, and commented-out steps', () => {
    const node20Yaml = VALID_PAGES_WORKFLOW.replace('node-version: 22', 'node-version: 20');
    expect(validatePagesWorkflow(node20Yaml).ok).toBe(false);

    const missingCiYaml = VALID_PAGES_WORKFLOW.replace('run: npm ci', 'run: npm install');
    expect(validatePagesWorkflow(missingCiYaml).ok).toBe(false);

    const missingBasePathYaml = VALID_PAGES_WORKFLOW.replace('VITE_BASE_PATH', 'OTHER_VAR');
    expect(validatePagesWorkflow(missingBasePathYaml).ok).toBe(false);

    const wrongUploadPathYaml = VALID_PAGES_WORKFLOW.replace('path: dist', 'path: build').replace(
      'run: npm ci',
      'run: npm ci\n      - uses: actions/cache@v4\n        with:\n          path: dist',
    );
    const wrongUploadRes = validatePagesWorkflow(wrongUploadPathYaml);
    expect(wrongUploadRes.ok).toBe(false);
    expect(wrongUploadRes.errors.some((e) => e.includes('upload-pages-artifact'))).toBe(true);

    const commentedDeployYaml = VALID_PAGES_WORKFLOW.replace(
      'uses: actions/deploy-pages@v4',
      '# uses: actions/deploy-pages@v4',
    );
    const commentedRes = validatePagesWorkflow(commentedDeployYaml);
    expect(commentedRes.ok).toBe(false);
    expect(commentedRes.errors.some((e) => e.includes('actions/deploy-pages'))).toBe(true);

    // Harmless comment mentioning write-all must not trigger a false positive.
    const safeCommentYaml = `# Never use permissions: write-all or contents: write\n${VALID_PAGES_WORKFLOW}`;
    expect(validatePagesWorkflow(safeCommentYaml)).toEqual({ ok: true, errors: [] });
  });
});
