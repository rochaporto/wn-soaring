#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_README_SHOTS,
  checkEnvFlagParity,
  checkPublicRepoBoundary,
  checkSafetyDisclaimer,
  checkScreenshotBudgets,
  checkScriptParity,
  extractEnvFlagsFromSources,
  extractPackageScripts,
  validatePagesWorkflow,
  verifyRelativeLinks,
} from './lib/docs-checks.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const DOC_LINK_FILES = Object.freeze([
  'README.md',
  'docs/installation.md',
  'docs/deployment.md',
]);

export const ENV_SOURCE_FILES = Object.freeze([
  'src/contracts/env.ts',
  'src/map/basemap/providers.ts',
  'vite.config.ts',
]);

export const PUBLIC_BOUNDARY_FILES = Object.freeze([
  'README.md',
  'docs/installation.md',
  'docs/deployment.md',
  'scripts/lib/docs-checks.mjs',
  'scripts/capture-docs.mjs',
  'scripts/check-docs.mjs',
  '.github/workflows/pages.yml',
  '.github/workflows/docs-check.yml',
]);

const DETECTOR_SOURCE_REL_PATH = 'scripts/lib/docs-checks.mjs';

/**
 * Reads a repository file or records a missing-file error without swallowing I/O errors.
 *
 * @param {string} repoRoot
 * @param {string} relativePath
 * @param {string[]} errors
 * @returns {string | null}
 */
function readRequiredFile(repoRoot, relativePath, errors) {
  const fullPath = path.resolve(repoRoot, relativePath);
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing required file: ${relativePath}`);
    return null;
  }
  return fs.readFileSync(fullPath, 'utf8');
}

/**
 * Strips only the self-referential detector pattern literals inside
 * `export function checkPublicRepoBoundary` in `scripts/lib/docs-checks.mjs`
 * while preserving line numbers and scanning every other line verbatim.
 *
 * @param {string} source
 * @returns {string}
 */
function sanitizeSelfDetectorRules(source) {
  const lines = source.split(/\r?\n/);
  const out = [];
  let inDetectorFn = false;
  let braceDepth = 0;

  for (const line of lines) {
    if (!inDetectorFn && /^export\s+function\s+checkPublicRepoBoundary\b/.test(line)) {
      inDetectorFn = true;
      braceDepth = 0;
    }

    if (inDetectorFn) {
      for (const ch of line) {
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
      }

      const isStaticRuleEntry =
        /^\s*\{\s*rule:\s*'[^']+',\s*regex:\s*\/.+\/[a-z]*(?:,\s*redact:\s*\(\)\s*=>\s*'[^']+')?\s*\},?\s*$/.test(
          line,
        );
      if (isStaticRuleEntry) {
        out.push('');
      } else if (/\[internal-gcs-bucket\][^\n]*\$\{bucket\}/.test(line)) {
        out.push(line.replaceAll('${bucket}', '${BUCKET}'));
      } else {
        out.push(line);
      }

      if (braceDepth <= 0) {
        inDetectorFn = false;
      }
      continue;
    }

    out.push(line);
  }

  return out.join('\n');
}

/**
 * Check 1: Cross-doc relative links & images (0 broken links + required cross-links).
 *
 * @param {string} repoRoot
 */
function runRelativeLinksCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];
  let totalLinks = 0;

  /** @type {Map<string, Set<string>>} */
  const targetsByDoc = new Map();
  /** @type {Map<string, Set<string>>} */
  const imagesByDoc = new Map();

  for (const relPath of DOC_LINK_FILES) {
    const fullPath = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(fullPath)) {
      errors.push(`Missing documentation file: ${relPath}`);
      continue;
    }
    const res = verifyRelativeLinks(fullPath, repoRoot);
    totalLinks += res.links.length;
    targetsByDoc.set(relPath, new Set(res.links.map((link) => link.target)));
    imagesByDoc.set(
      relPath,
      new Set(res.links.filter((link) => link.kind === 'image').map((link) => link.target)),
    );
    for (const broken of res.broken) {
      errors.push(`${relPath}:${broken.line} broken ${broken.kind} "${broken.target}": ${broken.reason}`);
    }
  }

  const requiredLinks = [
    { doc: 'README.md', target: 'docs/installation.md', kind: 'any' },
    { doc: 'README.md', target: 'docs/deployment.md', kind: 'any' },
    ...DEFAULT_README_SHOTS.map((shot) => ({ doc: 'README.md', target: shot, kind: 'image' })),
    { doc: 'docs/installation.md', target: 'screenshots/05-harness-states.png', kind: 'image' },
    { doc: 'docs/installation.md', target: 'deployment.md', kind: 'any' },
    { doc: 'docs/installation.md', target: '../README.md', kind: 'any' },
    { doc: 'docs/deployment.md', target: 'installation.md', kind: 'any' },
    { doc: 'docs/deployment.md', target: '../README.md', kind: 'any' },
  ];

  for (const req of requiredLinks) {
    const bucket = req.kind === 'image' ? imagesByDoc.get(req.doc) : targetsByDoc.get(req.doc);
    if (bucket && !bucket.has(req.target)) {
      errors.push(`${req.doc}: missing required relative ${req.kind === 'image' ? 'image' : 'link'} "${req.target}"`);
    }
  }

  return {
    id: 'relative-links',
    title: 'Cross-doc relative links & images',
    ok: errors.length === 0,
    summary: `${totalLinks} relative links checked across ${DOC_LINK_FILES.length} docs (${errors.length} errors)`,
    errors,
  };
}

/**
 * Check 2: Bidirectional package.json script parity.
 *
 * @param {string} repoRoot
 */
function runScriptParityCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];
  const pkgText = readRequiredFile(repoRoot, 'package.json', errors);
  const installText = readRequiredFile(repoRoot, 'docs/installation.md', errors);
  const readmeText = readRequiredFile(repoRoot, 'README.md', errors);

  const docsDir = path.resolve(repoRoot, 'docs');
  /** @type {string[]} */
  const docFiles = [];
  if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
    for (const entry of fs.readdirSync(docsDir).sort()) {
      if (entry.endsWith('.md')) {
        docFiles.push(`docs/${entry}`);
      }
    }
  } else {
    errors.push('Missing required directory: docs/');
  }

  /** @type {string[]} */
  let packageScripts = [];
  if (pkgText !== null) {
    try {
      packageScripts = extractPackageScripts(pkgText);
    } catch (error) {
      errors.push(
        `package.json: failed to parse scripts (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  if (installText !== null && packageScripts.length > 0) {
    const installParity = checkScriptParity(installText, packageScripts);
    for (const missingScript of installParity.missing) {
      errors.push(`docs/installation.md: missing documentation for package.json script "${missingScript}"`);
    }
  }

  if (packageScripts.length > 0) {
    const allDocPaths = ['README.md', ...docFiles];
    for (const relPath of allDocPaths) {
      const content =
        relPath === 'README.md'
          ? readmeText
          : relPath === 'docs/installation.md'
            ? installText
            : readRequiredFile(repoRoot, relPath, errors);
      if (content === null) continue;
      const parity = checkScriptParity(content, packageScripts);
      for (const unknownScript of parity.unknown) {
        errors.push(`${relPath}: references unknown npm script "${unknownScript}" not defined in package.json`);
      }
    }
  }

  return {
    id: 'script-parity',
    title: 'Bidirectional package.json script parity',
    ok: errors.length === 0,
    summary: `${packageScripts.length} package.json scripts verified bidirectionally (${errors.length} errors)`,
    errors,
  };
}

/**
 * Check 3: Complete VITE_* / ENABLE_* env flag parity in installation.md and deployment.md.
 *
 * @param {string} repoRoot
 */
function runEnvFlagParityCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const sources = [];
  for (const relPath of ENV_SOURCE_FILES) {
    const content = readRequiredFile(repoRoot, relPath, errors);
    if (content !== null) sources.push(content);
  }

  const liveFlags = extractEnvFlagsFromSources(sources);
  if (liveFlags.length === 0) {
    errors.push('No VITE_* or ENABLE_* flags extracted from env sources');
  }

  for (const docPath of ['docs/installation.md', 'docs/deployment.md']) {
    const content = readRequiredFile(repoRoot, docPath, errors);
    if (content === null) continue;
    const parity = checkEnvFlagParity(content, liveFlags);
    for (const missingFlag of parity.missing) {
      errors.push(`${docPath}: missing documentation for live env flag "${missingFlag}"`);
    }
  }

  return {
    id: 'env-flag-parity',
    title: 'Environment flag parity (VITE_* / ENABLE_*)',
    ok: errors.length === 0,
    summary: `${liveFlags.length} live env flags verified in installation.md and deployment.md (${errors.length} errors)`,
    errors,
  };
}

/**
 * Check 4: Top-of-file safety disclaimers in README.md and docs/deployment.md.
 *
 * @param {string} repoRoot
 */
function runSafetyDisclaimersCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];
  const targets = ['README.md', 'docs/deployment.md'];

  for (const relPath of targets) {
    const content = readRequiredFile(repoRoot, relPath, errors);
    if (content === null) continue;
    const result = checkSafetyDisclaimer(content, { requireThermalOnlyScope: true });
    if (!result.ok) {
      errors.push(`${relPath}: missing top-of-file safety disclaimer elements: ${result.missing.join(', ')}`);
    }
  }

  return {
    id: 'safety-disclaimers',
    title: 'Top-of-file safety & scope disclaimers',
    ok: errors.length === 0,
    summary: `${targets.length} docs verified for offline prototype & safety disclaimers (${errors.length} errors)`,
    errors,
  };
}

/**
 * Check 5: Public-repository boundary (0 internal leaks) across docs, scripts, and workflows.
 *
 * @param {string} repoRoot
 */
function runPublicRepoBoundaryCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];

  for (const relPath of PUBLIC_BOUNDARY_FILES) {
    const content = readRequiredFile(repoRoot, relPath, errors);
    if (content === null) continue;
    const scanText = relPath === DETECTOR_SOURCE_REL_PATH ? sanitizeSelfDetectorRules(content) : content;
    const result = checkPublicRepoBoundary(scanText, relPath);
    if (!result.ok) {
      errors.push(...result.violations);
    }
  }

  return {
    id: 'public-repo-boundary',
    title: 'Public-repository boundary (zero internal leaks)',
    ok: errors.length === 0,
    summary: `${PUBLIC_BOUNDARY_FILES.length} files scanned (${errors.length} violations)`,
    errors,
  };
}

/**
 * Check 6: PNG dimensions & byte budgets for all 5 canonical screenshots.
 *
 * @param {string} repoRoot
 */
function runScreenshotBudgetsCheck(repoRoot) {
  const result = checkScreenshotBudgets(repoRoot);
  return {
    id: 'screenshot-budgets',
    title: 'PNG dimensions & byte budgets',
    ok: result.ok,
    summary: `${result.shots.length} PNGs checked; README 4-shot=${result.readmeTotalBytes}B/${result.readmeMaxBytes}B, all 5-shot=${result.allTotalBytes}B/${result.totalMaxBytes}B (${result.errors.length} errors)`,
    errors: result.errors,
  };
}

/**
 * Check 7: GitHub Pages workflow security validation.
 *
 * @param {string} repoRoot
 */
function runPagesWorkflowCheck(repoRoot) {
  /** @type {string[]} */
  const errors = [];
  const yaml = readRequiredFile(repoRoot, '.github/workflows/pages.yml', errors);
  if (yaml !== null) {
    const result = validatePagesWorkflow(yaml);
    errors.push(...result.errors);
  }

  return {
    id: 'pages-workflow',
    title: 'GitHub Pages workflow security',
    ok: errors.length === 0,
    summary: `.github/workflows/pages.yml validated (${errors.length} errors)`,
    errors,
  };
}

/**
 * Runs all 7 browser-free documentation, script, env, screenshot, and workflow gates.
 *
 * @param {string} [repoRoot]
 */
export function runDocsChecks(repoRoot = DEFAULT_REPO_ROOT) {
  const resolvedRoot = path.resolve(repoRoot);
  const checks = [
    runRelativeLinksCheck(resolvedRoot),
    runScriptParityCheck(resolvedRoot),
    runEnvFlagParityCheck(resolvedRoot),
    runSafetyDisclaimersCheck(resolvedRoot),
    runPublicRepoBoundaryCheck(resolvedRoot),
    runScreenshotBudgetsCheck(resolvedRoot),
    runPagesWorkflowCheck(resolvedRoot),
  ];

  const failedCount = checks.filter((c) => !c.ok).length;
  return {
    ok: failedCount === 0,
    repoRoot: resolvedRoot,
    passedCount: checks.length - failedCount,
    failedCount,
    checks,
  };
}

/**
 * Formats a human-readable pass/fail report for CLI stdout.
 *
 * @param {ReturnType<typeof runDocsChecks>} report
 * @returns {string}
 */
export function formatDocsCheckReport(report) {
  const lines = ['Documentation & Repository Checks:'];
  for (const check of report.checks) {
    const badge = check.ok ? 'PASS' : 'FAIL';
    lines.push(`  [${badge}] ${check.title} — ${check.summary}`);
    for (const err of check.errors) {
      lines.push(`         - ${err}`);
    }
  }
  lines.push(
    report.ok
      ? `Result: PASS (${report.passedCount}/${report.checks.length} checks passed)`
      : `Result: FAIL (${report.failedCount}/${report.checks.length} checks failed)`,
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Strict CLI argument parser rejecting unknown flags.
 *
 * @param {readonly string[]} argv
 * @returns {{ repoRoot: string; json: boolean }}
 */
function parseCliArgs(argv) {
  let repoRoot = DEFAULT_REPO_ROOT;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing directory path after --root');
      }
      repoRoot = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) {
        throw new Error('Missing directory path after --root=');
      }
      repoRoot = path.resolve(value);
    } else {
      throw new Error(`Unknown CLI argument: "${arg}". Supported options: --root <dir>, --json`);
    }
  }

  return { repoRoot, json };
}

function main() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`docs:check error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
    return;
  }

  const report = runDocsChecks(parsed.repoRoot);
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatDocsCheckReport(report));
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
