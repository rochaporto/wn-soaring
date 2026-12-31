import { describe, expect, it } from 'vitest';
import { loadEnv, type ConfigEnv, type UserConfig } from 'vite';
import viteConfig, { normalizeBasePath, resolveViteBasePath } from '../../vite.config';
import { readWf2Env } from './env';

interface NodeFsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
  mkdtempSync(prefix: string): string;
  writeFileSync(path: string, content: string, encoding: 'utf8'): void;
  rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
}

interface NodePathLike {
  join(...segments: string[]): string;
  resolve(...segments: string[]): string;
}

interface NodeOsLike {
  tmpdir(): string;
}

interface NodeProcessLike {
  readonly env: Record<string, string | undefined>;
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function getNodeRuntime(): {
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

function readRepoFile(relativePath: string): string {
  const { proc, fs, path } = getNodeRuntime();
  return fs.readFileSync(path.resolve(proc.cwd(), relativePath), 'utf8');
}

function evaluateViteConfig(env: ConfigEnv): UserConfig {
  if (typeof viteConfig !== 'function') {
    throw new Error('Expected vite.config.ts default export to be a config function');
  }
  const result = viteConfig(env);
  if (result instanceof Promise) {
    throw new Error('Expected synchronous UserConfig from vite.config.ts');
  }
  return result;
}

describe('VITE_BASE_PATH normalization and resolution', () => {
  it.each<[string, string | undefined, string]>([
    ['undefined falls back to root', undefined, '/'],
    ['empty string falls back to root', '', '/'],
    ['whitespace-only falls back to root', '   ', '/'],
    ['root slash stays root', '/', '/'],
    ['repeated slashes collapse to root', '///', '/'],
    ['subpath without trailing slash gains trailing slash', '/wn-soaring', '/wn-soaring/'],
    ['subpath with trailing slash stays normalized', '/wn-soaring/', '/wn-soaring/'],
    ['bare subpath gains leading and trailing slash', 'wn-soaring', '/wn-soaring/'],
    ['surrounding whitespace is trimmed', '  /wn-soaring  ', '/wn-soaring/'],
    ['duplicate outer slashes are collapsed', '//wn-soaring//', '/wn-soaring/'],
    ['nested subpath preserves internal slashes', '/org/wn-soaring', '/org/wn-soaring/'],
    ['relative root ./ is preserved', './', './'],
    ['relative subpath without trailing slash gains trailing slash', './preview', './preview/'],
    ['relative subpath with trailing slash is preserved', './preview/', './preview/'],
  ])('%s (%j -> %j)', (_label, input, expected) => {
    expect(normalizeBasePath(input)).toBe(expected);
  });

  it('gives shell environment precedence over .env values', () => {
    expect(
      resolveViteBasePath(
        { VITE_BASE_PATH: '/from-shell' },
        { VITE_BASE_PATH: '/from-dotenv' },
      ),
    ).toBe('/from-shell/');
  });

  it('falls back to .env when shell VITE_BASE_PATH is undefined', () => {
    expect(
      resolveViteBasePath(
        { VITE_BASE_PATH: undefined },
        { VITE_BASE_PATH: '/from-dotenv' },
      ),
    ).toBe('/from-dotenv/');
  });

  it('lets an explicit empty shell VITE_BASE_PATH override .env back to root', () => {
    expect(
      resolveViteBasePath(
        { VITE_BASE_PATH: '' },
        { VITE_BASE_PATH: '/from-dotenv' },
      ),
    ).toBe('/');
  });

  it('defaults to / when neither shell nor .env specifies VITE_BASE_PATH', () => {
    expect(resolveViteBasePath({}, {})).toBe('/');
  });

  it('loads .env via Vite loadEnv and preserves shell precedence', () => {
    const { fs, path, os } = getNodeRuntime();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-soaring-env-'));
    try {
      fs.writeFileSync(path.join(tmpDir, '.env'), 'VITE_BASE_PATH=/from-file\n', 'utf8');
      const loaded = loadEnv('production', tmpDir, '');
      expect(resolveViteBasePath({}, loaded)).toBe('/from-file/');
      expect(resolveViteBasePath({ VITE_BASE_PATH: '/shell-win' }, loaded)).toBe('/shell-win/');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolves base from process.env in vite.config.ts while preserving plugins and envPrefix', () => {
    const { proc } = getNodeRuntime();
    const original = proc.env.VITE_BASE_PATH;
    try {
      delete proc.env.VITE_BASE_PATH;
      const defaultCfg = evaluateViteConfig({ command: 'build', mode: 'production' });
      expect(defaultCfg.base).toBe('/');
      expect(defaultCfg.envPrefix).toEqual(['VITE_', 'ENABLE_']);
      expect(Array.isArray(defaultCfg.plugins) && defaultCfg.plugins.length).toBeGreaterThan(0);

      proc.env.VITE_BASE_PATH = '/wn-soaring';
      const subpathCfg = evaluateViteConfig({ command: 'build', mode: 'production' });
      expect(subpathCfg.base).toBe('/wn-soaring/');
      expect(subpathCfg.envPrefix).toEqual(['VITE_', 'ENABLE_']);
    } finally {
      if (original === undefined) {
        delete proc.env.VITE_BASE_PATH;
      } else {
        proc.env.VITE_BASE_PATH = original;
      }
    }
  });
});

describe('package.json preview ergonomics', () => {
  it('declares preview script alongside existing WF-2 scripts without regressions', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.preview).toBe('vite preview');
    expect(pkg.scripts?.dev).toBe('vite');
    expect(pkg.scripts?.build).toBe('vite build');
    expect(pkg.scripts?.typecheck).toBe('tsc --noEmit');
    expect(pkg.scripts?.test).toBe('vitest run');
    expect(pkg.scripts?.['test:e2e']).toBe('playwright test');
  });
});

describe('.gitignore key hygiene', () => {
  it('ignores .env and .env*.local files while keeping tracked config files unignored', () => {
    const lines = readRepoFile('.gitignore')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    expect(lines).toContain('.env');
    expect(
      lines.includes('.env*.local') ||
        (lines.includes('.env.local') && lines.includes('.env.*.local')),
    ).toBe(true);
    expect(lines).not.toContain('.env.example');
    expect(lines).not.toContain('vite.config.ts');
  });
});

describe('src/contracts/env.ts compatibility with VITE_BASE_PATH', () => {
  it('accepts VITE_BASE_PATH in env input without rejecting it', () => {
    expect(
      readWf2Env({
        VITE_BASE_PATH: '/wn-soaring/',
        BASE_URL: '/wn-soaring/',
      }),
    ).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: false,
      enableGmapsBasemap: false,
    });

    expect(
      readWf2Env({
        VITE_BASE_PATH: '/wn-soaring/',
        VITE_DATA_PROVIDER: 'sample',
        ENABLE_LIVE_TILES: 'true',
        ENABLE_GMAPS_BASEMAP: 'false',
      }),
    ).toEqual({
      dataProvider: 'sample',
      enableLiveTiles: true,
      enableGmapsBasemap: false,
    });
  });
});
