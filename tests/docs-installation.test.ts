import { describe, expect, it } from 'vitest';
import {
  checkEnvFlagParity,
  checkPublicRepoBoundary,
  checkScriptParity,
  extractEnvFlagsFromSources,
  extractPackageScripts,
  extractRelativeLinks,
} from '../scripts/lib/docs-checks.mjs';

interface NodeFsLike {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  join(...segments: string[]): string;
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function getNodeBuiltins(): {
  proc: NodeProcessLike;
  fs: NodeFsLike;
  path: NodePathLike;
} {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return { proc, fs, path };
}

const { proc, fs, path } = getNodeBuiltins();
const REPO_ROOT = proc.cwd();
const INSTALLATION_DOC_PATH = path.join(REPO_ROOT, 'docs', 'installation.md');

const FROZEN_NPM_SCRIPTS = [
  'dev',
  'build',
  'preview',
  'typecheck',
  'test',
  'test:e2e',
  'docs:screenshots',
  'docs:check',
] as const;

const LIVE_ENV_SOURCE_FILES = [
  'src/contracts/env.ts',
  'src/map/basemap/providers.ts',
  'vite.config.ts',
] as const;

function readRepoFile(relativePath: string): string {
  const fullPath = path.join(REPO_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Expected repository file to exist: ${relativePath}`);
  }
  return fs.readFileSync(fullPath, 'utf8');
}

function extractUrlParamKeysFromCodec(source: string): string[] {
  const blockMatch = /const ALLOWED_KEYS\s*=\s*new Set<string>\(\[([\s\S]*?)\]\);/.exec(source);
  if (!blockMatch) {
    throw new Error('Could not locate ALLOWED_KEYS in src/state/urlCodec.ts');
  }
  const keys: string[] = [];
  const itemRegex = /'([a-z0-9_-]+)'/g;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(blockMatch[1])) !== null) {
    keys.push(match[1]);
  }
  return keys;
}

function extractDemoScenariosFromStateLogic(source: string): string[] {
  const blockMatch =
    /export const DEMO_SCENARIO_OPTIONS[\s\S]*?=\s*\[([\s\S]*?)\];/.exec(source);
  if (!blockMatch) {
    throw new Error('Could not locate DEMO_SCENARIO_OPTIONS in src/components/states/stateLogic.ts');
  }
  const ids: string[] = [];
  const idRegex = /\bid\s*:\s*'([a-z0-9_-]+)'/g;
  let match: RegExpExecArray | null;
  while ((match = idRegex.exec(blockMatch[1])) !== null) {
    ids.push(match[1]);
  }
  return ids;
}

describe('docs/installation.md single-slice parity', () => {
  it('exists and passes the public-repo boundary check with zero violations', () => {
    const doc = readRepoFile('docs/installation.md');
    expect(doc.trim().length).toBeGreaterThan(500);
    expect(checkPublicRepoBoundary(doc, 'docs/installation.md')).toEqual({
      ok: true,
      violations: [],
    });
  });

  it('documents the Node.js >= 22.12.0 floor and Node 20 vitest caveat', () => {
    const doc = readRepoFile('docs/installation.md');
    expect(doc).toMatch(/Node\.js\s*>=\s*22\.12\.0/i);
    expect(doc).toContain('22.12.0');
    expect(doc).toMatch(/\bnode -v\b/);
    expect(doc).toMatch(/\bnvm\b/);
    expect(doc).toMatch(/\bfnm\b/);
    expect(doc).toMatch(/\bvitest\b/i);
    expect(doc).toMatch(/Node\s*20/i);
  });

  it('documents every live env flag parsed from env.ts, providers.ts, and vite.config.ts', () => {
    const doc = readRepoFile('docs/installation.md');
    const sources = LIVE_ENV_SOURCE_FILES.map((relPath) => readRepoFile(relPath));
    const liveEnvFlags = extractEnvFlagsFromSources(sources);

    expect(liveEnvFlags).toEqual(
      expect.arrayContaining([
        'ENABLE_GMAPS_BASEMAP',
        'ENABLE_LIVE_TILES',
        'VITE_BASE_PATH',
        'VITE_DATA_PROVIDER',
      ]),
    );
    expect(checkEnvFlagParity(doc, liveEnvFlags)).toEqual({
      ok: true,
      missing: [],
    });

    // Negative check: stripping a required live flag must be caught by checkEnvFlagParity.
    const stripped = doc.replaceAll('VITE_BASE_PATH', 'REDACTED_VAR');
    expect(checkEnvFlagParity(stripped, liveEnvFlags)).toEqual({
      ok: false,
      missing: ['VITE_BASE_PATH'],
    });
  });

  it('marks VITE_DATA_PROVIDER=http as an Iteration 1b stub throwing UnsupportedProviderError', () => {
    const doc = readRepoFile('docs/installation.md');
    const httpClientSrc = readRepoFile('src/data/client/httpClient.ts');

    expect(httpClientSrc).toContain('UnsupportedProviderError');
    expect(doc).toContain('VITE_DATA_PROVIDER=http');
    expect(doc).toContain('UnsupportedProviderError');
    expect(doc).toMatch(/Iteration 1b|Iter 1b/i);
    expect(doc).toMatch(/\bstub\b/i);
  });

  it('documents all 8 frozen npm scripts cleanly without unknown npm script invocations', () => {
    const doc = readRepoFile('docs/installation.md');
    const parity = checkScriptParity(doc, FROZEN_NPM_SCRIPTS);

    expect(parity.missing).toEqual([]);
    expect(parity.unknown).toEqual([]);
    expect(parity.ok).toBe(true);
    expect(parity.documented).toEqual([...FROZEN_NPM_SCRIPTS].sort());

    // Every script currently live in package.json must also be covered without coupling to Wave 3 additions.
    const liveScripts = extractPackageScripts(readRepoFile('package.json'));
    for (const scriptName of liveScripts) {
      expect(parity.documented, `Expected live package.json script "${scriptName}" to be documented`).toContain(
        scriptName,
      );
    }

    // Confirm unit-only / no Playwright requirement is explicitly noted for npm test.
    expect(doc).toMatch(/npm test[\s\S]{0,240}(?:does\s+not|doesn't|no)\s+require\s+Playwright/i);
  });

  it('documents all live urlCodec.ts query parameters, canonical airfields, and src/contracts/', () => {
    const doc = readRepoFile('docs/installation.md');
    const urlCodecSrc = readRepoFile('src/state/urlCodec.ts');
    const paramKeys = extractUrlParamKeysFromCodec(urlCodecSrc);

    expect(paramKeys.length).toBeGreaterThanOrEqual(11);
    for (const key of paramKeys) {
      expect(doc, `Expected urlCodec param "${key}" to be documented`).toContain(`\`${key}\``);
    }

    expect(doc).toContain('LSZS');
    expect(doc).toContain('LOWI');
    expect(doc).toContain('src/contracts/');
  });

  it('documents DevScenarioHarness states and embeds screenshots/05-harness-states.png', () => {
    const doc = readRepoFile('docs/installation.md');
    const stateLogicSrc = readRepoFile('src/components/states/stateLogic.ts');
    const scenarios = extractDemoScenariosFromStateLogic(stateLogicSrc);

    expect(scenarios).toEqual(['populated', 'empty', 'loading', 'error', 'rbac']);
    for (const scenario of scenarios) {
      expect(doc, `Expected scenario "${scenario}" to be documented`).toContain(`\`${scenario}\``);
    }

    expect(doc).toContain('DevScenarioHarness');
    expect(doc).toContain('Stale 00Z');
    expect(doc).toContain('Outside domain');

    const links = extractRelativeLinks(doc);
    const harnessImage = links.find(
      (link) => link.kind === 'image' && link.target === 'screenshots/05-harness-states.png',
    );
    expect(harnessImage).toBeDefined();
  });

  it('documents Playwright offline setup, browser cache env vars, and doc tooling commands', () => {
    const doc = readRepoFile('docs/installation.md');
    expect(doc).toContain('npx playwright install chromium');
    expect(doc).toContain('PLAYWRIGHT_BROWSERS_PATH');
    expect(doc).toContain('PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH');
    expect(doc).toContain('node scripts/capture-docs.mjs');
    expect(doc).toContain('node scripts/check-docs.mjs');
  });

  it('links cleanly to ../README.md and deployment.md without asserting concurrent sibling disk files', () => {
    const doc = readRepoFile('docs/installation.md');
    const links = extractRelativeLinks(doc);
    const targets = new Set(links.map((link) => link.target));

    expect(targets.has('../README.md')).toBe(true);
    expect(targets.has('deployment.md')).toBe(true);

    // Verify existing repo files linked from docs/installation.md (excluding Wave 2 siblings) resolve cleanly.
    const wave2SiblingTargets = new Set([
      'deployment.md',
      'screenshots/05-harness-states.png',
    ]);
    const docDir = path.resolve(INSTALLATION_DOC_PATH, '..');
    for (const link of links) {
      if (wave2SiblingTargets.has(link.target)) continue;
      const resolved = path.resolve(docDir, link.target);
      expect(
        fs.existsSync(resolved),
        `Expected non-sibling link "${link.target}" (line ${link.line}) to resolve to ${resolved}`,
      ).toBe(true);
    }
  });
});
