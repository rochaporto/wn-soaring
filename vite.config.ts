import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

interface NodeProcessLike {
  readonly env: Readonly<Record<string, string | undefined>>;
  cwd(): string;
}

function getNodeProcess(): NodeProcessLike {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  if (!proc) {
    throw new Error('vite.config.ts requires a Node.js runtime');
  }
  return proc;
}

export function normalizeBasePath(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') {
    return '/';
  }
  if (trimmed.startsWith('./')) {
    const withoutTrailing = trimmed.replace(/\/+$/, '');
    return `${withoutTrailing}/`;
  }
  const withoutOuterSlashes = trimmed.replace(/^\/+|\/+$/g, '');
  if (withoutOuterSlashes === '') {
    return '/';
  }
  return `/${withoutOuterSlashes}/`;
}

export function resolveViteBasePath(
  shellEnv: Readonly<Record<string, string | undefined>>,
  loadedEnv: Readonly<Record<string, string | undefined>> = {},
): string {
  return normalizeBasePath(shellEnv.VITE_BASE_PATH ?? loadedEnv.VITE_BASE_PATH ?? '/');
}

export default defineConfig(({ mode }) => {
  const proc = getNodeProcess();
  const env = loadEnv(mode, proc.cwd(), '');

  return {
    base: resolveViteBasePath(proc.env, env),
    plugins: [react()],
    envPrefix: ['VITE_', 'ENABLE_'],
  };
});
