import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ALL_SHOTS,
  DEFAULT_README_SHOTS,
  checkEnvFlagParity,
  checkPublicRepoBoundary,
  checkSafetyDisclaimer,
  checkScreenshotBudgets,
  checkScriptParity,
  extractEnvFlagsFromSources,
  extractPackageScripts,
  extractRelativeLinks,
  verifyRelativeLinks,
} from '../scripts/lib/docs-checks.mjs';

interface NodeFsLike {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: 'utf8'): string;
  readFileSync(filePath: string): Uint8Array;
  writeFileSync(filePath: string, data: string | Uint8Array): void;
  mkdirSync(dirPath: string, options?: { recursive?: boolean }): void;
  mkdtempSync(prefix: string): string;
  cpSync(src: string, dest: string, options?: { recursive?: boolean }): void;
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

interface SpawnSyncResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

interface NodeChildProcessLike {
  spawnSync(
    command: string,
    args: readonly string[],
    options: { cwd: string; encoding: 'utf8' },
  ): SpawnSyncResult;
}

interface NodeProcessLike {
  cwd(): string;
  execPath: string;
  getBuiltinModule(id: string): unknown;
}

function getNodeBuiltins(): {
  proc: NodeProcessLike;
  fs: NodeFsLike;
  path: NodePathLike;
  os: NodeOsLike;
  cp: NodeChildProcessLike;
} {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  const os = proc?.getBuiltinModule('node:os') as NodeOsLike | undefined;
  const cp = proc?.getBuiltinModule('node:child_process') as NodeChildProcessLike | undefined;
  if (!proc || !fs || !path || !os || !cp) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule');
  }
  return { proc, fs, path, os, cp };
}

const { proc, fs, path, os, cp } = getNodeBuiltins();
const REPO_ROOT = proc.cwd();
const CHECK_DOCS_SCRIPT = path.resolve(REPO_ROOT, 'scripts/check-docs.mjs');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function readRepoFile(relativePath: string): string {
  const fullPath = path.resolve(REPO_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Expected repository file to exist: ${relativePath}`);
  }
  return fs.readFileSync(fullPath, 'utf8');
}

function runCheckDocsCli(args: readonly string[] = []): SpawnSyncResult {
  return cp.spawnSync(proc.execPath, [CHECK_DOCS_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function cloneMinimalRepoFixture(): string {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-soaring-check-docs-'));
  tempDirs.push(tempRoot);

  const filesToCopy = [
    'README.md',
    'package.json',
    '.gitignore',
    'vite.config.ts',
    'vitest.config.ts',
    'playwright.config.ts',
    'docs/installation.md',
    'docs/deployment.md',
    'scripts/lib/docs-checks.mjs',
    'scripts/capture-docs.mjs',
    'scripts/check-docs.mjs',
    '.github/workflows/pages.yml',
    '.github/workflows/docs-check.yml',
    'src/contracts/env.ts',
    'src/contracts/forecast.ts',
    'src/contracts/basemap.ts',
    'src/contracts/inspector.ts',
    'src/contracts/validation.ts',
    'src/data/client/httpClient.ts',
    'src/map/basemap/providers.ts',
    'src/state/urlCodec.ts',
    'src/state/storage.ts',
    'src/components/states/DevScenarioHarness.tsx',
    'src/components/states/stateLogic.ts',
    ...DEFAULT_ALL_SHOTS,
  ];

  for (const rel of filesToCopy) {
    const src = path.resolve(REPO_ROOT, rel);
    const dest = path.resolve(tempRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(src, dest);
  }

  return tempRoot;
}

describe('README.md visual landing page (CUJ-1 / CUI-1.1..1.3)', () => {
  it('places the offline sample-data & aviation safety disclaimer above the fold and passes boundary checks', () => {
    const readme = readRepoFile('README.md');

    expect(checkSafetyDisclaimer(readme, { requireThermalOnlyScope: true })).toEqual({
      ok: true,
      missing: [],
    });

    // Guard against tautology: stripping top lead lines must fail the disclaimer check.
    const withoutLead = readme.split(/\r?\n/).slice(15).join('\n');
    expect(checkSafetyDisclaimer(withoutLead, { requireThermalOnlyScope: true }).ok).toBe(false);

    // Disclaimer must appear above the hero image and quickstart section.
    const disclaimerIdx = readme.search(/not for official flight briefings/i);
    const heroIdx = readme.indexOf('docs/screenshots/01-hero-pfd.png');
    const quickstartIdx = readme.search(/^##\s+Quick\s*Start/im);
    expect(disclaimerIdx).toBeGreaterThan(-1);
    expect(heroIdx).toBeGreaterThan(disclaimerIdx);
    expect(quickstartIdx).toBeGreaterThan(heroIdx);

    expect(checkPublicRepoBoundary(readme, 'README.md')).toEqual({
      ok: true,
      violations: [],
    });
    expect(readme).not.toMatch(/\bWeatherNext\b/i);
  });

  it('includes hero shot, Node.js >= 22.12.0 floor, 3-command quickstart, and guide links', () => {
    const readme = readRepoFile('README.md');

    expect(readme).toMatch(/Node\.js\s*>=\s*22\.12\.0/i);
    expect(readme).toMatch(/\bnode -v\b/);
    expect(readme).toContain('git clone');
    expect(readme).toContain('npm ci');
    expect(readme).toContain('npm run dev');
    expect(readme).toContain('http://localhost:5173');

    const links = extractRelativeLinks(readme);
    const linkTargets = new Set(links.filter((l) => l.kind === 'link').map((l) => l.target));
    const imageTargets = new Set(links.filter((l) => l.kind === 'image').map((l) => l.target));

    expect(imageTargets.has('docs/screenshots/01-hero-pfd.png')).toBe(true);
    expect(linkTargets.has('docs/installation.md')).toBe(true);
    expect(linkTargets.has('docs/deployment.md')).toBe(true);
    expect(
      [...linkTargets].some((target) => target === 'src/contracts' || target === 'src/contracts/'),
    ).toBe(true);
  });

  it('presents an annotated 4-shot visual feature tour within the 1.0 MB README budget', () => {
    const readme = readRepoFile('README.md');
    const links = extractRelativeLinks(readme);
    const embeddedImages = new Set(links.filter((l) => l.kind === 'image').map((l) => l.target));

    for (const shot of DEFAULT_README_SHOTS) {
      expect(embeddedImages.has(shot), `Expected README.md to embed ${shot}`).toBe(true);
    }
    expect(embeddedImages.has('docs/screenshots/05-harness-states.png')).toBe(false);

    // Verify shipped feature descriptions in tour
    expect(readme).toMatch(/\bPFD\b/);
    expect(readme).toMatch(/W\*/);
    expect(readme).toMatch(/\bHcrit\b/);
    expect(readme).toMatch(/\bXC\b/);
    expect(readme).toMatch(/Meteogram/i);
    expect(readme).toMatch(/Skew-T/i);
    expect(readme).toMatch(/Map layout/i);
    expect(readme).toMatch(/Spread/i);
    expect(readme).toMatch(/Dark/i);
    expect(readme).toContain('LSZS');
    expect(readme).toContain('LOWI');
    expect(readme).toContain('LSPU');

    const budgets = checkScreenshotBudgets(REPO_ROOT);
    expect(budgets.ok).toBe(true);
    expect(budgets.readmeTotalBytes).toBeLessThanOrEqual(1_000_000);
  });

  it('documents a phased roadmap distinguishing shipped Iter 1a from planned Iter 1b, 2, and 3', () => {
    const readme = readRepoFile('README.md');

    expect(readme).toMatch(/^##\s+.*Roadmap/im);
    expect(readme).toMatch(/Iter(?:ation)?\s+1a[\s\S]{0,120}Shipped/i);
    expect(readme).toMatch(/Iter(?:ation)?\s+1b[\s\S]{0,120}Planned/i);
    expect(readme).toMatch(/Iter(?:ation)?\s+2[\s\S]{0,120}Planned/i);
    expect(readme).toMatch(/Iter(?:ation)?\s+3[\s\S]{0,120}Planned/i);
    expect(readme).toMatch(/not yet available/i);
  });
});

describe('Cross-slice documentation & script parity integration', () => {
  it('wires docs:screenshots and docs:check in package.json with bidirectional script parity', () => {
    const pkgText = readRepoFile('package.json');
    const pkg = JSON.parse(pkgText) as { scripts?: Record<string, string> };

    expect(pkg.scripts?.['docs:screenshots']).toBe('node scripts/capture-docs.mjs');
    expect(pkg.scripts?.['docs:check']).toBe('node scripts/check-docs.mjs');

    const packageScripts = extractPackageScripts(pkgText);
    const installDoc = readRepoFile('docs/installation.md');
    const deployDoc = readRepoFile('docs/deployment.md');
    const readme = readRepoFile('README.md');

    // Every script in package.json is documented in docs/installation.md
    const installParity = checkScriptParity(installDoc, packageScripts);
    expect(installParity.missing).toEqual([]);
    expect(installParity.unknown).toEqual([]);
    expect(installParity.ok).toBe(true);

    // Every npm script referenced across README.md and docs/*.md exists in package.json
    const allDocsParity = checkScriptParity([readme, installDoc, deployDoc], packageScripts);
    expect(allDocsParity.unknown).toEqual([]);
    expect(allDocsParity.missing).toEqual([]);
    expect(allDocsParity.ok).toBe(true);
  });

  it('resolves all relative links across README.md, docs/installation.md, and docs/deployment.md with zero broken links', () => {
    for (const rel of ['README.md', 'docs/installation.md', 'docs/deployment.md']) {
      const result = verifyRelativeLinks(path.resolve(REPO_ROOT, rel), REPO_ROOT);
      expect(result.broken, `Broken links in ${rel}`).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.links.length).toBeGreaterThan(0);
    }
  });

  it('keeps all live VITE_* and ENABLE_* env flags documented in both installation.md and deployment.md', () => {
    const liveFlags = extractEnvFlagsFromSources([
      readRepoFile('src/contracts/env.ts'),
      readRepoFile('src/map/basemap/providers.ts'),
      readRepoFile('vite.config.ts'),
    ]);

    expect(checkEnvFlagParity(readRepoFile('docs/installation.md'), liveFlags)).toEqual({
      ok: true,
      missing: [],
    });
    expect(checkEnvFlagParity(readRepoFile('docs/deployment.md'), liveFlags)).toEqual({
      ok: true,
      missing: [],
    });
  });
});

describe('.github/workflows/docs-check.yml PR CI gate (CUJ-3 / §5.1)', () => {
  it('enforces browser-free PR CI checks with least-privilege contents: read permissions', () => {
    const workflow = readRepoFile('.github/workflows/docs-check.yml');

    expect(checkPublicRepoBoundary(workflow, '.github/workflows/docs-check.yml')).toEqual({
      ok: true,
      violations: [],
    });

    // Triggers
    expect(workflow).toMatch(/^\s*pull_request\s*:/m);
    expect(workflow).toMatch(/^\s*push\s*:/m);
    expect(workflow).toMatch(/branches\s*:\s*\[\s*main\s*\]/);

    // Least-privilege permissions: contents: read only, zero write scopes
    expect(workflow).toMatch(/^permissions\s*:/m);
    expect(workflow).toMatch(/^\s*contents\s*:\s*read\s*$/m);
    expect(workflow).not.toMatch(/\bwrite-all\b/i);
    expect(workflow).not.toMatch(/:\s*write\b/i);
    expect(workflow).toMatch(/^\s*persist-credentials\s*:\s*false\s*$/m);

    // Runner & Node 22 setup
    expect(workflow).toMatch(/^\s*runs-on\s*:\s*ubuntu-latest\s*$/m);
    expect(workflow).toMatch(/uses\s*:\s*actions\/checkout@v4/);
    expect(workflow).toMatch(/uses\s*:\s*actions\/setup-node@v4/);
    expect(workflow).toMatch(/node-version\s*:\s*['"]?22['"]?/);
    expect(workflow).toMatch(/cache\s*:\s*['"]?npm['"]?/);

    // Required verification steps
    expect(workflow).toMatch(/\bnpm\s+ci\b/);
    expect(workflow).toMatch(/\bnpm\s+run\s+typecheck\b/);
    expect(workflow).toMatch(/\bnpm\s+test\b/);
    expect(workflow).toMatch(/\b(?:npm\s+run\s+docs:check|node\s+scripts\/check-docs\.mjs)\b/);
    expect(workflow).toMatch(/VITE_BASE_PATH[\s:=]+['"]?\/wn-soaring\/['"]?/);
    expect(workflow).toMatch(/\bnpm\s+run\s+build\b/);

    // Strictly browser-free
    expect(workflow).not.toMatch(/\bplaywright\b/i);
    expect(workflow).not.toMatch(/\btest:e2e\b/);
    expect(workflow).not.toMatch(/\bdocs:screenshots\b/);
  });
});

describe('scripts/check-docs.mjs CLI validator (CUI-3.2)', () => {
  it('imports scripts/lib/docs-checks.mjs with zero scripts -> tests coupling and exits 0 on repo', () => {
    const scriptSource = readRepoFile('scripts/check-docs.mjs');
    expect(scriptSource).toContain('./lib/docs-checks.mjs');
    expect(scriptSource).not.toMatch(/['"`][^'"`]*\/tests\//);

    const run = runCheckDocsCli();
    expect(run.error).toBeUndefined();
    expect(run.status, `stderr: ${run.stderr}\nstdout: ${run.stdout}`).toBe(0);
    expect(run.stdout).toMatch(/PASS/);

    const jsonRun = runCheckDocsCli(['--json']);
    expect(jsonRun.status).toBe(0);
    const parsed = JSON.parse(jsonRun.stdout) as {
      ok: boolean;
      checks: Array<{ id: string; ok: boolean }>;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.checks).toHaveLength(7);
    expect(parsed.checks.every((check) => check.ok)).toBe(true);
  });

  it('rejects unknown CLI arguments with a non-zero exit code', () => {
    const run = runCheckDocsCli(['--unknown-flag']);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/unknown/i);
  });

  it('fails closed on broken links, script drift, env flag drift, missing disclaimers, leaks, and Pages privilege escalation', () => {
    // 1. Broken relative link in README.md
    const brokenLinkRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(brokenLinkRoot, 'README.md'),
      `${readRepoFile('README.md')}\n[Missing](docs/does-not-exist.md)\n`,
    );
    const brokenLinkRun = runCheckDocsCli(['--root', brokenLinkRoot, '--json']);
    expect(brokenLinkRun.status).toBe(1);
    expect(JSON.parse(brokenLinkRun.stdout).checks.find((c: { id: string }) => c.id === 'relative-links').ok).toBe(false);

    // 2. Undocumented script in package.json + unknown script in docs/deployment.md
    const scriptDriftRoot = cloneMinimalRepoFixture();
    const pkg = JSON.parse(readRepoFile('package.json')) as { scripts: Record<string, string> };
    pkg.scripts['undocumented:task'] = 'echo hi';
    fs.writeFileSync(path.join(scriptDriftRoot, 'package.json'), JSON.stringify(pkg, null, 2));
    fs.writeFileSync(
      path.join(scriptDriftRoot, 'docs/deployment.md'),
      `${readRepoFile('docs/deployment.md')}\nRun \`npm run nonexistent:script\`.\n`,
    );
    const scriptDriftRun = runCheckDocsCli(['--root', scriptDriftRoot, '--json']);
    expect(scriptDriftRun.status).toBe(1);
    const scriptCheck = JSON.parse(scriptDriftRun.stdout).checks.find(
      (c: { id: string }) => c.id === 'script-parity',
    );
    expect(scriptCheck.ok).toBe(false);
    expect(scriptCheck.errors.join('\n')).toContain('undocumented:task');
    expect(scriptCheck.errors.join('\n')).toContain('nonexistent:script');

    // 3. Undocumented env flag in src/contracts/env.ts
    const envDriftRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(envDriftRoot, 'src/contracts/env.ts'),
      `${readRepoFile('src/contracts/env.ts')}\n// VITE_UNDOCUMENTED_FEATURE\n`,
    );
    const envDriftRun = runCheckDocsCli(['--root', envDriftRoot, '--json']);
    expect(envDriftRun.status).toBe(1);
    expect(JSON.parse(envDriftRun.stdout).checks.find((c: { id: string }) => c.id === 'env-flag-parity').ok).toBe(false);

    // 4. Missing top-of-file safety disclaimer in README.md
    const noDisclaimerRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(noDisclaimerRoot, 'README.md'),
      '# wn-soaring\n\nJust a map.\n',
    );
    const noDisclaimerRun = runCheckDocsCli(['--root', noDisclaimerRoot, '--json']);
    expect(noDisclaimerRun.status).toBe(1);
    expect(JSON.parse(noDisclaimerRun.stdout).checks.find((c: { id: string }) => c.id === 'safety-disclaimers').ok).toBe(false);

    // 5. Public-repo boundary leak in docs/installation.md and in scripts/lib/docs-checks.mjs outside detector rules
    const leakRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(leakRoot, 'docs/installation.md'),
      `${readRepoFile('docs/installation.md')}\nSee https://internal.corp.google.com/secret\n`,
    );
    fs.writeFileSync(
      path.join(leakRoot, 'scripts/lib/docs-checks.mjs'),
      `${readRepoFile('scripts/lib/docs-checks.mjs')}\n// https://leak.corp.goog/oops\n`,
    );
    const leakRun = runCheckDocsCli(['--root', leakRoot, '--json']);
    expect(leakRun.status).toBe(1);
    const leakCheck = JSON.parse(leakRun.stdout).checks.find(
      (c: { id: string }) => c.id === 'public-repo-boundary',
    );
    expect(leakCheck.ok).toBe(false);
    expect(leakCheck.errors.join('\n')).toContain('docs/installation.md');
    expect(leakCheck.errors.join('\n')).toContain('scripts/lib/docs-checks.mjs');

    // 6. Corrupted screenshot PNG fails screenshot-budgets check
    const badPngRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(badPngRoot, 'docs/screenshots/01-hero-pfd.png'),
      new Uint8Array([0x00, 0x01, 0x02, 0x03]),
    );
    const badPngRun = runCheckDocsCli(['--root', badPngRoot, '--json']);
    expect(badPngRun.status).toBe(1);
    expect(JSON.parse(badPngRun.stdout).checks.find((c: { id: string }) => c.id === 'screenshot-budgets').ok).toBe(false);

    // 7. Pages workflow privilege escalation
    const badPagesRoot = cloneMinimalRepoFixture();
    fs.writeFileSync(
      path.join(badPagesRoot, '.github/workflows/pages.yml'),
      readRepoFile('.github/workflows/pages.yml').replace('contents: read', 'contents: write'),
    );
    const badPagesRun = runCheckDocsCli(['--root', badPagesRoot, '--json']);
    expect(badPagesRun.status).toBe(1);
    expect(JSON.parse(badPagesRun.stdout).checks.find((c: { id: string }) => c.id === 'pages-workflow').ok).toBe(false);
  });
});
