import { describe, expect, it } from 'vitest';
import {
  checkEnvFlagParity,
  checkPublicRepoBoundary,
  checkSafetyDisclaimer,
  extractEnvFlagsFromSources,
  validatePagesWorkflow,
} from '../scripts/lib/docs-checks.mjs';

interface NodeFsLike {
  readFileSync(filePath: string, encoding: 'utf8'): string;
  existsSync(filePath: string): boolean;
}

interface NodePathLike {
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
const DEPLOYMENT_DOC_PATH = path.resolve(REPO_ROOT, 'docs/deployment.md');
const PAGES_WORKFLOW_PATH = path.resolve(REPO_ROOT, '.github/workflows/pages.yml');

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('docs/deployment.md', () => {
  it('exists and passes top-of-file safety disclaimer with v1 thermal-only scope', () => {
    expect(fs.existsSync(DEPLOYMENT_DOC_PATH)).toBe(true);
    const markdown = readRepoFile('docs/deployment.md');

    expect(checkSafetyDisclaimer(markdown, { requireThermalOnlyScope: true })).toEqual({
      ok: true,
      missing: [],
    });

    // Guard against tautology: stripping the top callout must fail the disclaimer check.
    const withoutLead = markdown.split(/\r?\n/).slice(15).join('\n');
    expect(checkSafetyDisclaimer(withoutLead, { requireThermalOnlyScope: true }).ok).toBe(false);
  });

  it('passes public-repository boundary check with zero internal leaks or forbidden runbooks', () => {
    const markdown = readRepoFile('docs/deployment.md');

    expect(checkPublicRepoBoundary(markdown, 'docs/deployment.md')).toEqual({
      ok: true,
      violations: [],
    });

    // Ensure no out-of-scope WeatherNext / GCP ETL / Terraform / Cloud Run runbook leakage.
    expect(markdown).not.toMatch(/\bWeatherNext\b/i);
    expect(markdown).not.toMatch(/\bTerraform\b/i);
    expect(markdown).not.toMatch(/\bCloud Run\b/i);
    expect(markdown).not.toMatch(/\bGRIB2\b/i);
  });

  it('documents every live VITE_* and ENABLE_* flag from env.ts, providers.ts, and vite.config.ts', () => {
    const markdown = readRepoFile('docs/deployment.md');
    const sources = [
      readRepoFile('src/contracts/env.ts'),
      readRepoFile('src/map/basemap/providers.ts'),
      readRepoFile('vite.config.ts'),
    ];
    const liveFlags = extractEnvFlagsFromSources(sources);

    expect(liveFlags.length).toBeGreaterThanOrEqual(4);
    expect(liveFlags).toEqual(
      expect.arrayContaining([
        'ENABLE_GMAPS_BASEMAP',
        'ENABLE_LIVE_TILES',
        'VITE_BASE_PATH',
        'VITE_DATA_PROVIDER',
      ]),
    );
    expect(checkEnvFlagParity(markdown, liveFlags)).toEqual({
      ok: true,
      missing: [],
    });

    // Verify accurate WF-2 flag semantics: http stub & zero-egress offline default.
    expect(markdown).toMatch(/UnsupportedProviderError/);
    expect(markdown).toMatch(/Iter(?:ation)?\s+1b/i);
    expect(markdown).toMatch(/offline-relief/);
    expect(markdown).toMatch(/zero\s+(?:API\s+)?keys/i);

    // Non-tautological check: dropping a live flag fails parity.
    const stripped = markdown.replaceAll('ENABLE_GMAPS_BASEMAP', 'REDACTED_FLAG');
    expect(checkEnvFlagParity(stripped, liveFlags)).toEqual({
      ok: false,
      missing: ['ENABLE_GMAPS_BASEMAP'],
    });
  });

  it('documents build-time vs runtime Vite env semantics and local subpath preview verification', () => {
    const markdown = readRepoFile('docs/deployment.md');

    expect(markdown).toMatch(/envPrefix/i);
    expect(markdown).toMatch(/vite build/i);
    expect(markdown).toMatch(/build[- ]time/i);
    expect(markdown).toMatch(/runtime/i);
    expect(markdown).toMatch(/no effect/i);

    // Local subpath build & preview verification (OD-4 / CUI-2.1).
    expect(markdown).toMatch(/VITE_BASE_PATH=\/wn-soaring\/\s+npm run build/);
    expect(markdown).toMatch(/npm run preview/);
    expect(markdown).toMatch(/urlCodec\.ts/);
    expect(markdown).toMatch(/Share view/i);
    expect(markdown).toMatch(/(?:zero|no)\s+(?:server\s+)?(?:SPA\s+)?(?:path[- ])?rewrite/i);
  });

  it('provides copy-paste recipes for GitHub Pages, Nginx, generic object storage, and multi-stage Docker', () => {
    const markdown = readRepoFile('docs/deployment.md');

    // 1. GitHub Pages
    expect(markdown).toMatch(/GitHub Pages/i);
    expect(markdown).toMatch(/GitHub Actions/);
    expect(markdown).toMatch(/\.github\/workflows\/pages\.yml/);

    // 2. Nginx & generic static object storage
    expect(markdown).toMatch(/nginx\.conf/);
    expect(markdown).toMatch(/\/assets\//);
    expect(markdown).toMatch(/immutable/);
    expect(markdown).toMatch(/<your-bucket-name>/);

    // 3. Multi-stage static Docker image
    expect(markdown).toMatch(/Dockerfile/);
    expect(markdown).toMatch(/FROM\s+node:22-alpine\s+AS\s+builder/i);
    expect(markdown).toMatch(/ARG\s+VITE_BASE_PATH=/);
    expect(markdown).toMatch(/ARG\s+ENABLE_LIVE_TILES=/);
    expect(markdown).toMatch(/ARG\s+ENABLE_GMAPS_BASEMAP=/);
    expect(markdown).toMatch(/ENV\s+VITE_BASE_PATH=/);
    expect(markdown).toMatch(/FROM\s+nginx:alpine/i);
    expect(markdown).toMatch(/\/usr\/share\/nginx\/html/);
  });

  it('documents OSM attribution/policy and Google Maps Map Tiles API key hygiene matching providers.ts', () => {
    const markdown = readRepoFile('docs/deployment.md');

    // OSM live tile guidance
    expect(markdown).toMatch(/OpenStreetMap/);
    expect(markdown).toMatch(/attribution/i);
    expect(markdown).toMatch(/tile\.openstreetmap\.org|tile\.opentopomap\.org/i);

    // Google Maps Map Tiles API key hygiene & session token behavior
    expect(markdown).toMatch(/\.env\*\.local/);
    expect(markdown).toMatch(/\.gitignore/);
    expect(markdown).toMatch(/HTTP referrer/i);
    expect(markdown).toMatch(/Map Tiles API/);
    expect(markdown).toMatch(/session token/i);
    expect(markdown).toMatch(/gmapsSessionToken/);
    expect(markdown).toMatch(/gmapsApiKey/);
    expect(markdown).toMatch(/never commit/i);
  });

  it('includes relative navigation links to README.md and installation.md without checking sibling files on disk', () => {
    const markdown = readRepoFile('docs/deployment.md');

    expect(markdown).toMatch(/\[[^\]]+\]\(\.\.\/README\.md\)/);
    expect(markdown).toMatch(/\[[^\]]+\]\((?:\.\/)?installation\.md\)/);
  });
});

describe('.github/workflows/pages.yml', () => {
  it('exists, passes validatePagesWorkflow, and passes public-repo boundary check', () => {
    expect(fs.existsSync(PAGES_WORKFLOW_PATH)).toBe(true);
    const workflow = readRepoFile('.github/workflows/pages.yml');

    expect(validatePagesWorkflow(workflow)).toEqual({ ok: true, errors: [] });
    expect(checkPublicRepoBoundary(workflow, '.github/workflows/pages.yml')).toEqual({
      ok: true,
      violations: [],
    });

    // Guard against tautology: escalating permissions must fail validation.
    const escalated = workflow.replace('contents: read', 'contents: write');
    expect(validatePagesWorkflow(escalated).ok).toBe(false);
  });

  it('configures expected triggers, concurrency, pinned actions, subpath injection, and deploy job', () => {
    const workflow = readRepoFile('.github/workflows/pages.yml');

    // Triggers
    expect(workflow).toMatch(/^\s*push\s*:/m);
    expect(workflow).toMatch(/branches\s*:\s*\[\s*main\s*\]/);
    expect(workflow).toMatch(/^\s*workflow_dispatch\s*:/m);

    // Concurrency
    expect(workflow).toMatch(/^\s*concurrency\s*:/m);
    expect(workflow).toMatch(/^\s*group\s*:\s*['"]?pages['"]?\s*$/m);
    expect(workflow).toMatch(/^\s*cancel-in-progress\s*:\s*false\s*$/m);

    // Least-privilege job-scoped permissions: read-only at top-level and build job,
    // write/OIDC permissions strictly scoped to the deploy job.
    expect(workflow).toMatch(/^permissions\s*:/m);
    expect(workflow).toMatch(/^\s*contents\s*:\s*read\s*$/m);
    expect(workflow).toMatch(/^\s*pages\s*:\s*write\s*$/m);
    expect(workflow).toMatch(/^\s*id-token\s*:\s*write\s*$/m);

    const [beforeJobs, jobsSection = ''] = workflow.split(/^jobs\s*:/m);
    expect(beforeJobs).not.toMatch(/\bpages\s*:\s*write\b/);
    expect(beforeJobs).not.toMatch(/\bid-token\s*:\s*write\b/);

    const [buildJobSection, deployJobSection = ''] = jobsSection.split(/^  deploy\s*:/m);
    expect(buildJobSection).toMatch(/^\s*contents\s*:\s*read\s*$/m);
    expect(buildJobSection).toMatch(/^\s*pages\s*:\s*read\s*$/m);
    expect(buildJobSection).not.toMatch(/\bpages\s*:\s*write\b/);
    expect(buildJobSection).not.toMatch(/\bid-token\s*:\s*write\b/);
    expect(buildJobSection).toMatch(/^\s*persist-credentials\s*:\s*false\s*$/m);

    expect(deployJobSection).toMatch(/^\s*pages\s*:\s*write\s*$/m);
    expect(deployJobSection).toMatch(/^\s*id-token\s*:\s*write\s*$/m);

    // Build job steps
    expect(workflow).toMatch(/uses\s*:\s*actions\/checkout@v4/);
    expect(workflow).toMatch(/uses\s*:\s*actions\/setup-node@v4/);
    expect(workflow).toMatch(/node-version\s*:\s*['"]?22['"]?/);
    expect(workflow).toMatch(/cache\s*:\s*['"]?npm['"]?/);
    expect(workflow).toMatch(/uses\s*:\s*actions\/configure-pages@v5/);
    expect(workflow).toMatch(/VITE_BASE_PATH\s*:\s*['"]?\/?\$\{\{/);
    expect(workflow).toMatch(/uses\s*:\s*actions\/upload-pages-artifact@v3/);
    expect(workflow).toMatch(/path\s*:\s*['"]?dist['"]?/);

    // Deploy job
    expect(workflow).toMatch(/^\s*needs\s*:\s*build\s*$/m);
    expect(workflow).toMatch(/^\s*name\s*:\s*github-pages\s*$/m);
    expect(workflow).toMatch(/url\s*:\s*\$\{\{\s*steps\.deployment\.outputs\.page_url\s*\}\}/);
    expect(workflow).toMatch(/uses\s*:\s*actions\/deploy-pages@v4/);
  });
});
