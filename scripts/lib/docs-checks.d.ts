export declare const PNG_SIGNATURE: readonly number[];
export declare const DEFAULT_README_SHOTS: readonly string[];
export declare const DEFAULT_ALL_SHOTS: readonly string[];
export declare const DEFAULT_SCREENSHOT_BUDGETS: Readonly<{
  perShotMaxBytes: number;
  readmeMaxBytes: number;
  totalMaxBytes: number;
  minBytes: number;
  expectedWidth: number;
  expectedHeight: number;
}>;

export interface PublicRepoBoundaryResult {
  ok: boolean;
  violations: string[];
}

export interface SafetyDisclaimerOptions {
  maxLeadLines?: number;
  requireThermalOnlyScope?: boolean;
}

export interface SafetyDisclaimerResult {
  ok: boolean;
  missing: string[];
}

export interface EnvFlagParityResult {
  ok: boolean;
  missing: string[];
}

export interface ScriptParityResult {
  ok: boolean;
  missing: string[];
  unknown: string[];
  documented: string[];
}

export interface RelativeLink {
  target: string;
  rawTarget: string;
  kind: 'link' | 'image';
  line: number;
}

export interface BrokenLink extends RelativeLink {
  resolvedPath: string;
  reason: string;
}

export interface RelativeLinkVerificationResult {
  ok: boolean;
  links: RelativeLink[];
  broken: BrokenLink[];
}

export interface PngInspectOptions {
  maxBytes?: number;
  minBytes?: number;
  expectedWidth?: number | null;
  expectedHeight?: number | null;
}

export interface PngInspectionResult {
  ok: boolean;
  filePath: string;
  exists: boolean;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  errors: string[];
}

export interface ScreenshotBudgetOptions {
  readmeShots?: readonly string[];
  allShots?: readonly string[];
  perShotMaxBytes?: number;
  readmeMaxBytes?: number;
  totalMaxBytes?: number;
  minBytes?: number;
  expectedWidth?: number | null;
  expectedHeight?: number | null;
}

export interface ScreenshotShotInspection extends PngInspectionResult {
  relativePath: string;
}

export interface ScreenshotBudgetResult {
  ok: boolean;
  readmeTotalBytes: number;
  allTotalBytes: number;
  readmeMaxBytes: number;
  totalMaxBytes: number;
  perShotMaxBytes: number;
  shots: ScreenshotShotInspection[];
  errors: string[];
}

export interface PagesWorkflowValidationResult {
  ok: boolean;
  errors: string[];
}

export declare function checkPublicRepoBoundary(
  text: string,
  fileLabel?: string,
): PublicRepoBoundaryResult;

export declare function checkSafetyDisclaimer(
  markdown: string,
  options?: SafetyDisclaimerOptions,
): SafetyDisclaimerResult;

export declare function extractEnvFlagsFromSources(sources: readonly string[]): string[];

export declare function checkEnvFlagParity(
  docText: string | readonly string[],
  envFlags: readonly string[],
): EnvFlagParityResult;

export declare function extractPackageScripts(packageJsonText: string): string[];

export declare function checkScriptParity(
  docTexts: string | readonly string[],
  packageScripts: readonly string[],
): ScriptParityResult;

export declare function extractRelativeLinks(markdown: string): RelativeLink[];

export declare function verifyRelativeLinks(
  markdownPath: string,
  repoRoot: string,
): RelativeLinkVerificationResult;

export declare function inspectPngBuffer(
  bytes: Uint8Array,
  options?: PngInspectOptions,
  fileLabel?: string,
): PngInspectionResult;

export declare function inspectPngFile(
  filePath: string,
  options?: PngInspectOptions,
): PngInspectionResult;

export declare function checkScreenshotBudgets(
  repoRoot: string,
  options?: ScreenshotBudgetOptions,
): ScreenshotBudgetResult;

export declare function validatePagesWorkflow(yamlText: string): PagesWorkflowValidationResult;
