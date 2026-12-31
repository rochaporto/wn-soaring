import fs from 'node:fs';
import path from 'node:path';

/**
 * Standard 8-byte PNG file signature (ISO/IEC 15948).
 * @type {readonly number[]}
 */
export const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Canonical 4 screenshots embedded in README.md.
 * @type {readonly string[]}
 */
export const DEFAULT_README_SHOTS = Object.freeze([
  'docs/screenshots/01-hero-pfd.png',
  'docs/screenshots/02-wstar-split.png',
  'docs/screenshots/03-hcrit-layout.png',
  'docs/screenshots/04-spread-dark.png',
]);

/**
 * Canonical 5 screenshots tracked in docs/screenshots/ (4 README + 1 installation guide).
 * @type {readonly string[]}
 */
export const DEFAULT_ALL_SHOTS = Object.freeze([
  ...DEFAULT_README_SHOTS,
  'docs/screenshots/05-harness-states.png',
]);

/**
 * Default screenshot dimension and byte-budget limits.
 * @type {Readonly<{
 *   perShotMaxBytes: number;
 *   readmeMaxBytes: number;
 *   totalMaxBytes: number;
 *   minBytes: number;
 *   expectedWidth: number;
 *   expectedHeight: number;
 * }>}
 */
export const DEFAULT_SCREENSHOT_BUDGETS = Object.freeze({
  perShotMaxBytes: 250_000,
  readmeMaxBytes: 1_000_000,
  totalMaxBytes: 1_500_000,
  minBytes: 1025,
  expectedWidth: 1440,
  expectedHeight: 900,
});

/**
 * @typedef {{ ok: boolean; violations: string[] }} PublicRepoBoundaryResult
 * @typedef {{ maxLeadLines?: number; requireThermalOnlyScope?: boolean }} SafetyDisclaimerOptions
 * @typedef {{ ok: boolean; missing: string[] }} SafetyDisclaimerResult
 * @typedef {{ ok: boolean; missing: string[] }} EnvFlagParityResult
 * @typedef {{ ok: boolean; missing: string[]; unknown: string[]; documented: string[] }} ScriptParityResult
 * @typedef {{ target: string; rawTarget: string; kind: 'link' | 'image'; line: number }} RelativeLink
 * @typedef {{ target: string; rawTarget: string; kind: 'link' | 'image'; line: number; resolvedPath: string; reason: string }} BrokenLink
 * @typedef {{ ok: boolean; links: RelativeLink[]; broken: BrokenLink[] }} RelativeLinkVerificationResult
 * @typedef {{ maxBytes?: number; minBytes?: number; expectedWidth?: number | null; expectedHeight?: number | null }} PngInspectOptions
 * @typedef {{ ok: boolean; filePath: string; exists: boolean; sizeBytes: number; width: number | null; height: number | null; errors: string[] }} PngInspectionResult
 * @typedef {{
 *   readmeShots?: readonly string[];
 *   allShots?: readonly string[];
 *   perShotMaxBytes?: number;
 *   readmeMaxBytes?: number;
 *   totalMaxBytes?: number;
 *   minBytes?: number;
 *   expectedWidth?: number | null;
 *   expectedHeight?: number | null;
 * }} ScreenshotBudgetOptions
 * @typedef {PngInspectionResult & { relativePath: string }} ScreenshotShotInspection
 * @typedef {{
 *   ok: boolean;
 *   readmeTotalBytes: number;
 *   allTotalBytes: number;
 *   readmeMaxBytes: number;
 *   totalMaxBytes: number;
 *   perShotMaxBytes: number;
 *   shots: ScreenshotShotInspection[];
 *   errors: string[];
 * }} ScreenshotBudgetResult
 * @typedef {{ ok: boolean; errors: string[] }} PagesWorkflowValidationResult
 */

const SAFETY_DISCLAIMER_KEYS = new Set(['maxLeadLines', 'requireThermalOnlyScope']);
const PNG_INSPECT_KEYS = new Set(['maxBytes', 'minBytes', 'expectedWidth', 'expectedHeight']);
const SCREENSHOT_BUDGET_KEYS = new Set([
  'readmeShots',
  'allShots',
  'perShotMaxBytes',
  'readmeMaxBytes',
  'totalMaxBytes',
  'minBytes',
  'expectedWidth',
  'expectedHeight',
]);

const ALLOWED_GCS_PLACEHOLDER_PATTERNS = [
  /^<[^>]+>$/,
  /^\{[^}]+\}$/,
  /^\$\{?[A-Z_][A-Z0-9_]*\}?$/,
  /^(?:(?:YOUR|MY|EXAMPLE)[_-]BUCKET(?:[_-][A-Z0-9]+)?|BUCKET[_-]NAME)$/,
];

const ALLOWED_PAGES_WRITE_SCOPES = new Set(['pages', 'id-token']);

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function assertString(value, name) {
  if (typeof value !== 'string') {
    throw new TypeError(`${name}: expected string, got ${typeof value}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {string[]}
 */
function assertStringArray(value, name) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${name}: expected array of strings`);
  }
  for (let i = 0; i < value.length; i += 1) {
    if (typeof value[i] !== 'string') {
      throw new TypeError(`${name}[${i}]: expected string, got ${typeof value[i]}`);
    }
  }
  return /** @type {string[]} */ (value);
}

/**
 * @param {unknown} options
 * @param {ReadonlySet<string>} allowedKeys
 * @param {string} context
 * @returns {Record<string, unknown>}
 */
function assertOptionsObject(options, allowedKeys, context) {
  if (options === undefined) {
    return {};
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${context}: options must be a plain object`);
  }
  const obj = /** @type {Record<string, unknown>} */ (options);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new TypeError(`${context}: unknown option "${key}"`);
    }
  }
  return obj;
}

/**
 * @param {unknown} value
 * @param {string} name
 * @param {number} minValue
 * @returns {number}
 */
function assertPositiveInteger(value, name, minValue = 1) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minValue) {
    throw new TypeError(`${name}: expected integer >= ${minValue}, got ${String(value)}`);
  }
  return value;
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} bucketSegment
 * @returns {boolean}
 */
function isGenericGcsBucketPlaceholder(bucketSegment) {
  return ALLOWED_GCS_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(bucketSegment));
}

/**
 * Checks text for Google-internal URLs, corp workflow terms, internal GCS buckets,
 * and leaked credential patterns that must never appear in a public repository.
 *
 * @param {string} text
 * @param {string} [fileLabel='<input>']
 * @returns {PublicRepoBoundaryResult}
 */
export function checkPublicRepoBoundary(text, fileLabel = '<input>') {
  assertString(text, 'text');
  assertString(fileLabel, 'fileLabel');

  /** @type {string[]} */
  const violations = [];
  const lines = text.split(/\r?\n/);

  /** @type {readonly { rule: string; regex: RegExp; redact?: (match: string) => string }[]} */
  const staticRules = [
    {
      rule: 'corp.google.com',
      regex: /(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\.)*corp\.google\.com)\b/gi,
    },
    {
      rule: 'corp.goog',
      regex: /(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\.)*corp\.goog)\b/gi,
    },
    {
      rule: 'go-shortlink',
      regex: /(?:https?:\/\/|(?<![/\w.-]))(go\/[a-z0-9_-]+)/gi,
    },
    {
      rule: 'google3-path',
      regex: /(?:^|[^a-z0-9_-])(google3\/[^\s"'`)\]]*)/gi,
    },
    {
      rule: 'corp-workflow-ref',
      regex: /\b(piper|citc|stubby|borg)\b/gi,
    },
    {
      rule: 'google-api-key',
      regex: /(AIza[0-9A-Za-z_-]{35})/g,
      redact: () => 'AIza<redacted>',
    },
    {
      rule: 'github-pat',
      regex: /\b(ghp_[0-9A-Za-z]{36})\b/g,
      redact: () => 'ghp_<redacted>',
    },
    {
      rule: 'secret-api-key',
      regex: /\b(sk-[0-9A-Za-z]{20,})\b/g,
      redact: () => 'sk-<redacted>',
    },
  ];

  const gcsRegex = /\bgs:\/\/([^\s"'`)\],;]+)/gi;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    for (const { rule, regex, redact } of staticRules) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(line)) !== null) {
        const token = match[1] ?? match[0];
        const rendered = redact ? redact(token) : token;
        violations.push(`${fileLabel}:${lineNo} [${rule}] forbidden reference: ${rendered}`);
      }
    }

    gcsRegex.lastIndex = 0;
    let gcsMatch;
    while ((gcsMatch = gcsRegex.exec(line)) !== null) {
      const fullPath = gcsMatch[1];
      const bucket = fullPath.split('/')[0] ?? '';
      if (!isGenericGcsBucketPlaceholder(bucket)) {
        violations.push(
          `${fileLabel}:${lineNo} [internal-gcs-bucket] non-placeholder gs:// bucket: gs://${bucket}`,
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Verifies that the top lead lines of a Markdown document state both offline sample-data /
 * prototype status and a not-for-official-flight-briefings warning (and optionally v1 thermal-only scope).
 *
 * @param {string} markdown
 * @param {SafetyDisclaimerOptions} [options]
 * @returns {SafetyDisclaimerResult}
 */
export function checkSafetyDisclaimer(markdown, options) {
  assertString(markdown, 'markdown');
  const opts = assertOptionsObject(options, SAFETY_DISCLAIMER_KEYS, 'checkSafetyDisclaimer');

  const maxLeadLines =
    opts.maxLeadLines === undefined
      ? 35
      : assertPositiveInteger(opts.maxLeadLines, 'checkSafetyDisclaimer.maxLeadLines', 1);
  if (opts.requireThermalOnlyScope !== undefined && typeof opts.requireThermalOnlyScope !== 'boolean') {
    throw new TypeError(
      `checkSafetyDisclaimer.requireThermalOnlyScope: expected boolean, got ${typeof opts.requireThermalOnlyScope}`,
    );
  }
  const requireThermalOnlyScope = opts.requireThermalOnlyScope === true;

  const lead = markdown.split(/\r?\n/).slice(0, maxLeadLines).join('\n');

  /** @type {string[]} */
  const missing = [];

  const hasOfflineSample =
    (/\boffline\b/i.test(lead) && /\b(?:sample|synthetic|prototype)\b/i.test(lead)) ||
    (/\bsample\s+(?:forecast\s+)?data\b/i.test(lead) && /\b(?:offline|prototype|synthetic)\b/i.test(lead));
  if (!hasOfflineSample) {
    missing.push('offline-sample-data');
  }

  const hasNotForOfficialBriefings =
    /\bnot\s+(?:intended\s+)?for\s+(?:official\s+)?(?:flight|aviation)\s+(?:briefings?|planning|use|operations?)\b/i.test(
      lead,
    );
  if (!hasNotForOfficialBriefings) {
    missing.push('not-for-official-flight-briefings');
  }

  if (requireThermalOnlyScope) {
    const hasThermalOnlyV1 =
      /\b(?:v1\b[^.\n]{0,40}\bthermal(?:-only|\b[^.\n]{0,25}\bonly)|thermal(?:-only|\b[^.\n]{0,25}\bonly)[^.\n]{0,40}\bv1)\b/i.test(
        lead,
      );
    if (!hasThermalOnlyV1) {
      missing.push('thermal-only-v1-scope');
    }
  }

  return {
    ok: missing.length === 0,
    missing,
  };
}

/**
 * Extracts, deduplicates, and sorts all VITE_* and ENABLE_* identifiers from source strings.
 *
 * @param {readonly string[]} sources
 * @returns {string[]}
 */
export function extractEnvFlagsFromSources(sources) {
  const list = assertStringArray(sources, 'sources');
  /** @type {Set<string>} */
  const flags = new Set();
  const flagRegex = /\b(?:VITE|ENABLE)_[A-Z][A-Z0-9_]*\b/g;

  for (const source of list) {
    flagRegex.lastIndex = 0;
    let match;
    while ((match = flagRegex.exec(source)) !== null) {
      flags.add(match[0]);
    }
  }

  return Array.from(flags).sort();
}

/**
 * Verifies every expected environment flag is documented as a whole identifier in docText.
 *
 * @param {string | readonly string[]} docText
 * @param {readonly string[]} envFlags
 * @returns {EnvFlagParityResult}
 */
export function checkEnvFlagParity(docText, envFlags) {
  const combined =
    typeof docText === 'string' ? docText : assertStringArray(docText, 'docText').join('\n');
  const expectedFlags = Array.from(new Set(assertStringArray(envFlags, 'envFlags'))).sort();

  /** @type {string[]} */
  const missing = [];
  for (const flag of expectedFlags) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(flag)}(?![A-Za-z0-9_])`);
    if (!re.test(combined)) {
      missing.push(flag);
    }
  }

  return {
    ok: missing.length === 0,
    missing,
  };
}

/**
 * Parses package.json text and returns sorted script names from its "scripts" object.
 *
 * @param {string} packageJsonText
 * @returns {string[]}
 */
export function extractPackageScripts(packageJsonText) {
  assertString(packageJsonText, 'packageJsonText');
  /** @type {unknown} */
  const parsed = JSON.parse(packageJsonText);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('packageJsonText: expected JSON object');
  }
  const scripts = /** @type {Record<string, unknown>} */ (parsed).scripts;
  if (scripts === undefined) {
    return [];
  }
  if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) {
    throw new TypeError('packageJsonText: "scripts" must be a JSON object');
  }
  for (const [name, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== 'string') {
      throw new TypeError(`packageJsonText: scripts["${name}"] must be a string`);
    }
  }
  return Object.keys(scripts).sort();
}

/**
 * Verifies every script in packageScripts is documented via an npm script invocation in docTexts,
 * and flags any npm script invocation targeting a script not present in packageScripts.
 *
 * @param {string | readonly string[]} docTexts
 * @param {readonly string[]} packageScripts
 * @returns {ScriptParityResult}
 */
export function checkScriptParity(docTexts, packageScripts) {
  const combined =
    typeof docTexts === 'string' ? docTexts : assertStringArray(docTexts, 'docTexts').join('\n');
  const expected = Array.from(new Set(assertStringArray(packageScripts, 'packageScripts'))).sort();
  const knownSet = new Set(expected);

  /** @type {Set<string>} */
  const invoked = new Set();

  const runRegex =
    /\bnpm\s+(?:run|run-script)(?:\s+--[a-z0-9-]+(?:=\S+)?)*\s+([a-z0-9][a-z0-9:._-]*)(?=$|[\s`"'.,;)|&/])/gi;
  let match;
  while ((match = runRegex.exec(combined)) !== null) {
    invoked.add(match[1]);
  }

  const shorthandRegex = /\bnpm\s+(test|start|stop|restart)(?=$|[\s`"'.,;)|&/])/gi;
  while ((match = shorthandRegex.exec(combined)) !== null) {
    invoked.add(match[1].toLowerCase());
  }

  const documented = expected.filter((name) => invoked.has(name));
  const missing = expected.filter((name) => !invoked.has(name));
  const unknown = Array.from(invoked)
    .filter((name) => !knownSet.has(name))
    .sort();

  return {
    ok: missing.length === 0 && unknown.length === 0,
    missing,
    unknown,
    documented,
  };
}

/**
 * Masks inline code spans on a single line with spaces so links inside backticks are ignored.
 *
 * @param {string} line
 * @returns {string}
 */
function maskInlineCodeSpans(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < line.length && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const closer = '`'.repeat(tickLen);
      const closeIdx = line.indexOf(closer, i + tickLen);
      if (closeIdx !== -1) {
        const spanLen = closeIdx + tickLen - i;
        out += ' '.repeat(spanLen);
        i = closeIdx + tickLen;
        continue;
      }
      out += closer;
      i += tickLen;
      continue;
    }
    out += line[i];
    i += 1;
  }
  return out;
}

/**
 * Parses a Markdown inline link destination starting right after "(".
 *
 * @param {string} line
 * @param {number} startIdx
 * @returns {{ rawTarget: string; endIdx: number } | null}
 */
function parseLinkDestination(line, startIdx) {
  let i = startIdx;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    i += 1;
  }
  if (i >= line.length) {
    return null;
  }

  let rawTarget = '';
  if (line[i] === '<') {
    const closeAngle = line.indexOf('>', i + 1);
    if (closeAngle === -1) {
      return null;
    }
    rawTarget = line.slice(i + 1, closeAngle).trim();
    const closeParen = line.indexOf(')', closeAngle + 1);
    if (closeParen === -1) {
      return null;
    }
    return { rawTarget, endIdx: closeParen };
  }

  let depth = 0;
  const targetStart = i;
  let targetEnd = -1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth === 0) {
        if (targetEnd === -1) {
          targetEnd = i;
        }
        return { rawTarget: line.slice(targetStart, targetEnd).trim(), endIdx: i };
      }
      depth -= 1;
    } else if ((ch === ' ' || ch === '\t') && depth === 0 && targetEnd === -1) {
      targetEnd = i;
    }
    i += 1;
  }

  return null;
}

/**
 * Finds the matching opening "[" for a "]" at closeBracketIdx, supporting nested brackets.
 *
 * @param {string} line
 * @param {number} closeBracketIdx
 * @returns {number}
 */
function findMatchingOpenBracket(line, closeBracketIdx) {
  let depth = 0;
  for (let i = closeBracketIdx; i >= 0; i -= 1) {
    if (line[i] === ']' && (i === 0 || line[i - 1] !== '\\')) {
      depth += 1;
    } else if (line[i] === '[' && (i === 0 || line[i - 1] !== '\\')) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Extracts relative Markdown links [label](target) and images ![alt](target),
 * ignoring fenced code blocks, inline code spans, external schemes, mailto:, and pure #anchor/?query links.
 *
 * @param {string} markdown
 * @returns {RelativeLink[]}
 */
export function extractRelativeLinks(markdown) {
  assertString(markdown, 'markdown');
  const lines = markdown.split(/\r?\n/);

  /** @type {RelativeLink[]} */
  const results = [];
  /** @type {{ char: string; len: number } | null} */
  let activeFence = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    const lineNo = idx + 1;

    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch) {
      const seq = fenceMatch[1];
      const ch = seq[0];
      if (!activeFence) {
        activeFence = { char: ch, len: seq.length };
        continue;
      }
      if (activeFence.char === ch && seq.length >= activeFence.len && /^\s*$/.test(rawLine.slice(fenceMatch[0].length))) {
        activeFence = null;
        continue;
      }
    }
    if (activeFence) {
      continue;
    }

    const line = maskInlineCodeSpans(rawLine);
    let searchFrom = 0;
    while (searchFrom < line.length) {
      const joinIdx = line.indexOf('](', searchFrom);
      if (joinIdx === -1) {
        break;
      }
      searchFrom = joinIdx + 2;

      const openBracketIdx = findMatchingOpenBracket(line, joinIdx);
      if (openBracketIdx === -1) {
        continue;
      }

      const parsedDest = parseLinkDestination(line, joinIdx + 2);
      if (!parsedDest) {
        continue;
      }

      const rawTarget = parsedDest.rawTarget;
      if (
        !rawTarget ||
        rawTarget.startsWith('#') ||
        rawTarget.startsWith('?') ||
        rawTarget.startsWith('//') ||
        /^[a-z][a-z0-9+.-]*:/i.test(rawTarget)
      ) {
        continue;
      }

      const stripped = rawTarget.split('#')[0].split('?')[0].trim();
      if (!stripped) {
        continue;
      }

      let target = stripped;
      try {
        target = decodeURIComponent(stripped);
      } catch {
        target = stripped;
      }

      const isImage =
        openBracketIdx > 0 &&
        line[openBracketIdx - 1] === '!' &&
        (openBracketIdx < 2 || line[openBracketIdx - 2] !== '\\');

      results.push({
        target,
        rawTarget,
        kind: isImage ? 'image' : 'link',
        line: lineNo,
      });
    }
  }

  return results;
}

/**
 * Checks whether resolvedTarget is lexically inside resolvedRoot.
 *
 * @param {string} resolvedRoot
 * @param {string} resolvedTarget
 * @returns {boolean}
 */
function isWithinRoot(resolvedRoot, resolvedTarget) {
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Reads a Markdown file, extracts its relative links/images, resolves each relative to
 * path.dirname(markdownPath), and verifies every target exists inside repoRoot.
 *
 * @param {string} markdownPath
 * @param {string} repoRoot
 * @returns {RelativeLinkVerificationResult}
 */
export function verifyRelativeLinks(markdownPath, repoRoot) {
  assertString(markdownPath, 'markdownPath');
  assertString(repoRoot, 'repoRoot');

  const resolvedRoot = path.resolve(repoRoot);
  const resolvedMarkdownPath = path.resolve(markdownPath);
  const baseDir = path.dirname(resolvedMarkdownPath);
  const markdown = fs.readFileSync(resolvedMarkdownPath, 'utf8');
  const links = extractRelativeLinks(markdown);
  const realRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot;

  /** @type {BrokenLink[]} */
  const broken = [];

  for (const link of links) {
    const resolvedPath = link.target.startsWith('/')
      ? path.resolve(resolvedRoot, link.target.slice(1))
      : path.resolve(baseDir, link.target);

    if (!isWithinRoot(resolvedRoot, resolvedPath)) {
      broken.push({
        ...link,
        resolvedPath,
        reason: 'Target escapes repository root',
      });
      continue;
    }

    if (!fs.existsSync(resolvedPath)) {
      broken.push({
        ...link,
        resolvedPath,
        reason: 'Target file or directory does not exist',
      });
      continue;
    }

    const realTarget = fs.realpathSync(resolvedPath);
    if (!isWithinRoot(realRoot, realTarget)) {
      broken.push({
        ...link,
        resolvedPath,
        reason: 'Target symlink resolves outside repository root',
      });
    }
  }

  return {
    ok: broken.length === 0,
    links,
    broken,
  };
}

/**
 * Cross-realm check for Uint8Array / Node Buffer (handles Vitest jsdom realms).
 *
 * @param {unknown} value
 * @returns {value is Uint8Array}
 */
function isUint8Array(value) {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === '[object Uint8Array]'
  );
}

/**
 * Inspects a raw PNG byte buffer by parsing the 24-byte PNG signature + IHDR chunk directly.
 *
 * @param {Uint8Array} bytes
 * @param {PngInspectOptions} [options]
 * @param {string} [fileLabel='<buffer>']
 * @returns {PngInspectionResult}
 */
export function inspectPngBuffer(bytes, options, fileLabel = '<buffer>') {
  if (!isUint8Array(bytes)) {
    throw new TypeError('bytes: expected Uint8Array');
  }
  assertString(fileLabel, 'fileLabel');
  const opts = assertOptionsObject(options, PNG_INSPECT_KEYS, 'inspectPngBuffer');

  const maxBytes =
    opts.maxBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.perShotMaxBytes
      : assertPositiveInteger(opts.maxBytes, 'inspectPngBuffer.maxBytes', 1);
  const minBytes =
    opts.minBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.minBytes
      : assertPositiveInteger(opts.minBytes, 'inspectPngBuffer.minBytes', 1);
  const expectedWidth =
    opts.expectedWidth === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.expectedWidth
      : opts.expectedWidth === null
        ? null
        : assertPositiveInteger(opts.expectedWidth, 'inspectPngBuffer.expectedWidth', 1);
  const expectedHeight =
    opts.expectedHeight === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.expectedHeight
      : opts.expectedHeight === null
        ? null
        : assertPositiveInteger(opts.expectedHeight, 'inspectPngBuffer.expectedHeight', 1);

  if (minBytes > maxBytes) {
    throw new RangeError(`inspectPngBuffer: minBytes (${minBytes}) exceeds maxBytes (${maxBytes})`);
  }

  const sizeBytes = bytes.byteLength;
  /** @type {string[]} */
  const errors = [];
  /** @type {number | null} */
  let width = null;
  /** @type {number | null} */
  let height = null;

  if (sizeBytes < 24) {
    errors.push(`${fileLabel}: file too small (${sizeBytes} bytes) to contain PNG signature and IHDR header`);
  } else {
    let magicValid = true;
    for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        magicValid = false;
        break;
      }
    }
    if (!magicValid) {
      errors.push(`${fileLabel}: invalid PNG magic signature`);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ihdrLength = view.getUint32(8, false);
    const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);

    if (chunkType !== 'IHDR' || ihdrLength !== 13) {
      errors.push(
        `${fileLabel}: invalid IHDR chunk (type="${chunkType}", length=${ihdrLength}, expected type="IHDR", length=13)`,
      );
    } else if (magicValid) {
      width = view.getUint32(16, false);
      height = view.getUint32(20, false);

      if (expectedWidth !== null && width !== expectedWidth) {
        errors.push(`${fileLabel}: width ${width}px !== expected ${expectedWidth}px`);
      }
      if (expectedHeight !== null && height !== expectedHeight) {
        errors.push(`${fileLabel}: height ${height}px !== expected ${expectedHeight}px`);
      }
    }
  }

  if (sizeBytes < minBytes) {
    errors.push(`${fileLabel}: size ${sizeBytes} bytes is below minimum ${minBytes} bytes (> 1024 required)`);
  }
  if (sizeBytes > maxBytes) {
    errors.push(`${fileLabel}: size ${sizeBytes} bytes exceeds per-shot budget ${maxBytes} bytes`);
  }

  return {
    ok: errors.length === 0,
    filePath: fileLabel,
    exists: true,
    sizeBytes,
    width,
    height,
    errors,
  };
}

/**
 * Reads a PNG file from disk and validates its 24-byte signature + IHDR header,
 * dimensions, minimum non-empty size (> 1024 bytes), and maximum byte budget.
 *
 * @param {string} filePath
 * @param {PngInspectOptions} [options]
 * @returns {PngInspectionResult}
 */
export function inspectPngFile(filePath, options) {
  assertString(filePath, 'filePath');
  assertOptionsObject(options, PNG_INSPECT_KEYS, 'inspectPngFile');

  if (!fs.existsSync(filePath)) {
    return {
      ok: false,
      filePath,
      exists: false,
      sizeBytes: 0,
      width: null,
      height: null,
      errors: [`${filePath}: PNG file does not exist`],
    };
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return {
      ok: false,
      filePath,
      exists: false,
      sizeBytes: 0,
      width: null,
      height: null,
      errors: [`${filePath}: path is not a regular file`],
    };
  }

  const buf = fs.readFileSync(filePath);
  return inspectPngBuffer(buf, options, filePath);
}

/**
 * Validates every screenshot via inspectPngFile and enforces aggregate byte budgets
 * for README screenshots (<= 1.0 MB) and all docs/screenshots/ assets (<= 1.5 MB).
 *
 * @param {string} repoRoot
 * @param {ScreenshotBudgetOptions} [options]
 * @returns {ScreenshotBudgetResult}
 */
export function checkScreenshotBudgets(repoRoot, options) {
  assertString(repoRoot, 'repoRoot');
  const opts = assertOptionsObject(options, SCREENSHOT_BUDGET_KEYS, 'checkScreenshotBudgets');

  const readmeShots =
    opts.readmeShots === undefined
      ? [...DEFAULT_README_SHOTS]
      : assertStringArray(opts.readmeShots, 'checkScreenshotBudgets.readmeShots');
  const allShots =
    opts.allShots === undefined
      ? [...DEFAULT_ALL_SHOTS]
      : assertStringArray(opts.allShots, 'checkScreenshotBudgets.allShots');
  const perShotMaxBytes =
    opts.perShotMaxBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.perShotMaxBytes
      : assertPositiveInteger(opts.perShotMaxBytes, 'checkScreenshotBudgets.perShotMaxBytes', 1);
  const readmeMaxBytes =
    opts.readmeMaxBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.readmeMaxBytes
      : assertPositiveInteger(opts.readmeMaxBytes, 'checkScreenshotBudgets.readmeMaxBytes', 1);
  const totalMaxBytes =
    opts.totalMaxBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.totalMaxBytes
      : assertPositiveInteger(opts.totalMaxBytes, 'checkScreenshotBudgets.totalMaxBytes', 1);
  const minBytes =
    opts.minBytes === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.minBytes
      : assertPositiveInteger(opts.minBytes, 'checkScreenshotBudgets.minBytes', 1);
  const expectedWidth =
    opts.expectedWidth === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.expectedWidth
      : opts.expectedWidth === null
        ? null
        : assertPositiveInteger(opts.expectedWidth, 'checkScreenshotBudgets.expectedWidth', 1);
  const expectedHeight =
    opts.expectedHeight === undefined
      ? DEFAULT_SCREENSHOT_BUDGETS.expectedHeight
      : opts.expectedHeight === null
        ? null
        : assertPositiveInteger(opts.expectedHeight, 'checkScreenshotBudgets.expectedHeight', 1);

  const resolvedRoot = path.resolve(repoRoot);
  const uniqueShots = Array.from(new Set([...readmeShots, ...allShots]));
  /** @type {Map<string, ScreenshotShotInspection>} */
  const inspectedByRel = new Map();
  /** @type {string[]} */
  const errors = [];

  for (const relativePath of uniqueShots) {
    const resolvedShot = path.resolve(resolvedRoot, relativePath);
    if (!isWithinRoot(resolvedRoot, resolvedShot)) {
      /** @type {ScreenshotShotInspection} */
      const escaped = {
        relativePath,
        ok: false,
        filePath: resolvedShot,
        exists: false,
        sizeBytes: 0,
        width: null,
        height: null,
        errors: [`${relativePath}: screenshot path escapes repository root`],
      };
      inspectedByRel.set(relativePath, escaped);
      errors.push(...escaped.errors);
      continue;
    }

    const result = inspectPngFile(resolvedShot, {
      maxBytes: perShotMaxBytes,
      minBytes,
      expectedWidth,
      expectedHeight,
    });
    /** @type {ScreenshotShotInspection} */
    const shotEntry = { relativePath, ...result };
    inspectedByRel.set(relativePath, shotEntry);
    if (!result.ok) {
      errors.push(...result.errors);
    }
  }

  let readmeTotalBytes = 0;
  for (const rel of new Set(readmeShots)) {
    readmeTotalBytes += inspectedByRel.get(rel)?.sizeBytes ?? 0;
  }

  let allTotalBytes = 0;
  for (const rel of new Set(allShots)) {
    allTotalBytes += inspectedByRel.get(rel)?.sizeBytes ?? 0;
  }

  if (readmeTotalBytes > readmeMaxBytes) {
    errors.push(
      `README screenshot total ${readmeTotalBytes} bytes exceeds budget ${readmeMaxBytes} bytes`,
    );
  }
  if (allTotalBytes > totalMaxBytes) {
    errors.push(
      `All docs/screenshots total ${allTotalBytes} bytes exceeds budget ${totalMaxBytes} bytes`,
    );
  }

  return {
    ok: errors.length === 0,
    readmeTotalBytes,
    allTotalBytes,
    readmeMaxBytes,
    totalMaxBytes,
    perShotMaxBytes,
    shots: Array.from(inspectedByRel.values()),
    errors,
  };
}

/**
 * Strips YAML comments from a single line while preserving "#" inside single or double quotes.
 *
 * @param {string} line
 * @returns {string}
 */
function stripYamlLineComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Extracts lines belonging to steps whose "uses:" matches actionPattern.
 *
 * @param {readonly string[]} cleanedLines
 * @param {RegExp} actionPattern
 * @returns {string[][]}
 */
function findActionStepBlocks(cleanedLines, actionPattern) {
  /** @type {string[][]} */
  const blocks = [];
  for (let i = 0; i < cleanedLines.length; i += 1) {
    const line = cleanedLines[i];
    const match = /^(\s*)(-\s+)?uses\s*:\s*['"]?([^\s'"]+)['"]?\s*$/.exec(line);
    if (!match || !actionPattern.test(match[3])) {
      continue;
    }
    const leadingIndent = match[1].length;
    const isDashLine = Boolean(match[2]);
    // Step keys live at leadingIndent + 2 when "- uses:" starts the item, or at leadingIndent otherwise.
    const stepKeyIndent = isDashLine ? leadingIndent + 2 : leadingIndent;
    const dashIndent = isDashLine ? leadingIndent : Math.max(0, leadingIndent - 2);

    let start = i;
    if (!isDashLine) {
      for (let k = i - 1; k >= 0; k -= 1) {
        const prev = cleanedLines[k];
        if (/^\s*$/.test(prev)) {
          continue;
        }
        const prevIndent = /^(\s*)/.exec(prev)?.[1].length ?? 0;
        const prevIsDash = /^\s*-\s/.test(prev);
        if (prevIsDash && prevIndent === dashIndent) {
          start = k;
          break;
        }
        if (prevIndent < stepKeyIndent) {
          break;
        }
        start = k;
      }
    }

    /** @type {string[]} */
    const block = [];
    for (let j = start; j < cleanedLines.length; j += 1) {
      const sub = cleanedLines[j];
      if (/^\s*$/.test(sub)) {
        continue;
      }
      if (j > start) {
        const subIndent = /^(\s*)/.exec(sub)?.[1].length ?? 0;
        const startsNewItem = /^\s*-\s/.test(sub);
        if (subIndent < stepKeyIndent || (startsNewItem && subIndent <= dashIndent)) {
          break;
        }
      }
      block.push(sub);
    }
    blocks.push(block);
  }
  return blocks;
}

/**
 * Validates a GitHub Pages Actions workflow YAML for least-privilege permissions,
 * Node 22 setup, npm ci, VITE_BASE_PATH, npm run build, dist artifact upload, and actions/deploy-pages.
 *
 * @param {string} yamlText
 * @returns {PagesWorkflowValidationResult}
 */
export function validatePagesWorkflow(yamlText) {
  assertString(yamlText, 'yamlText');

  const rawLines = yamlText.split(/\r?\n/);
  const cleanedLines = rawLines.map(stripYamlLineComment);
  const cleanedYaml = cleanedLines.join('\n');

  /** @type {string[]} */
  const errors = [];

  /** @type {Map<string, Set<string>>} */
  const permissionsFound = new Map();
  let hasWriteAll = false;

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const line = cleanedLines[i];
    const permHeader = /^(\s*)permissions\s*:\s*(.*)$/.exec(line);
    if (!permHeader) {
      continue;
    }
    const baseIndent = permHeader[1].length;
    const inlineValue = permHeader[2].trim();

    if (inlineValue) {
      const normalized = inlineValue.replace(/^['"]|['"]$/g, '').trim();
      if (normalized === 'write-all') {
        hasWriteAll = true;
      } else if (normalized.startsWith('{') && normalized.endsWith('}')) {
        const inner = normalized.slice(1, -1);
        for (const pair of inner.split(',')) {
          const kv = /^\s*([a-z-]+)\s*:\s*['"]?([a-z-]+)['"]?\s*$/i.exec(pair);
          if (kv) {
            const scope = kv[1].toLowerCase();
            const level = kv[2].toLowerCase();
            if (!permissionsFound.has(scope)) {
              permissionsFound.set(scope, new Set());
            }
            permissionsFound.get(scope)?.add(level);
          }
        }
      }
      continue;
    }

    for (let j = i + 1; j < cleanedLines.length; j += 1) {
      const sub = cleanedLines[j];
      if (/^\s*$/.test(sub)) {
        continue;
      }
      const subIndent = /^(\s*)/.exec(sub)?.[1].length ?? 0;
      if (subIndent <= baseIndent) {
        break;
      }
      const kv = /^\s*([a-z-]+)\s*:\s*['"]?([a-z-]+)['"]?\s*$/i.exec(sub);
      if (kv) {
        const scope = kv[1].toLowerCase();
        const level = kv[2].toLowerCase();
        if (!permissionsFound.has(scope)) {
          permissionsFound.set(scope, new Set());
        }
        permissionsFound.get(scope)?.add(level);
      }
    }
  }

  if (hasWriteAll) {
    errors.push('Workflow must not grant "permissions: write-all"');
  }

  if (!permissionsFound.get('contents')?.has('read')) {
    errors.push('Workflow must declare least-privilege permission "contents: read"');
  }
  if (permissionsFound.get('contents')?.has('write')) {
    errors.push('Workflow must not grant "contents: write"');
  }
  if (!permissionsFound.get('pages')?.has('write')) {
    errors.push('Workflow must declare permission "pages: write"');
  }
  if (!permissionsFound.get('id-token')?.has('write')) {
    errors.push('Workflow must declare permission "id-token: write"');
  }

  for (const [scope, levels] of permissionsFound.entries()) {
    if (levels.has('write') && scope !== 'contents' && !ALLOWED_PAGES_WRITE_SCOPES.has(scope)) {
      errors.push(`Workflow grants over-privileged permission "${scope}: write"`);
    }
  }

  const setupNodeBlocks = findActionStepBlocks(cleanedLines, /^actions\/setup-node@/i);
  const hasNode22Setup = setupNodeBlocks.some((block) =>
    /\bnode-version\s*:\s*['"]?22(?:\.\d+(?:\.\d+)?|\.x)?['"]?(?=\s|$)/i.test(block.join('\n')),
  );
  if (!hasNode22Setup) {
    errors.push('Workflow must configure actions/setup-node with Node 22');
  }

  if (!/\bnpm\s+ci\b/.test(cleanedYaml)) {
    errors.push('Workflow must install dependencies with "npm ci"');
  }

  if (!/\bVITE_BASE_PATH\b/.test(cleanedYaml)) {
    errors.push('Workflow must set VITE_BASE_PATH for subpath builds');
  }

  if (!/\bnpm\s+run\s+build\b/.test(cleanedYaml)) {
    errors.push('Workflow must build static assets with "npm run build"');
  }

  const uploadBlocks = findActionStepBlocks(cleanedLines, /^actions\/upload-pages-artifact@/i);
  const hasDistUpload = uploadBlocks.some((block) =>
    /\bpath\s*:\s*['"]?(?:\.\/)?dist\/?['"]?(?=\s|$)/i.test(block.join('\n')),
  );
  if (!hasDistUpload) {
    errors.push('Workflow must upload "dist" via actions/upload-pages-artifact');
  }

  const deployBlocks = findActionStepBlocks(cleanedLines, /^actions\/deploy-pages@/i);
  if (deployBlocks.length === 0) {
    errors.push('Workflow must deploy via actions/deploy-pages');
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}
