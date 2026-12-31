import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const PREVIEW_HOST = '127.0.0.1';
const PREVIEW_PORT = 4173;
const BASE_URL = `http://${PREVIEW_HOST}:${PREVIEW_PORT}`;
const DEFAULT_PLAYWRIGHT_CACHE = '/var/cache/playwright';

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function discoverChromiumInCache(cacheDir: string): string | null {
  if (!fs.existsSync(cacheDir)) return null;

  let entries: string[];
  try {
    entries = fs.readdirSync(cacheDir).sort().reverse();
  } catch {
    return null;
  }

  const relativeCandidates = [
    path.join('chrome-linux64', 'chrome'),
    path.join('chrome-linux', 'chrome'),
    path.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
    path.join('chrome-linux', 'headless_shell'),
    path.join('chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
    path.join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
  ];

  // Prefer Playwright headless shell first for headless runs, then full Chromium.
  const orderedDirs = [
    ...entries.filter((name) => name.startsWith('chromium_headless_shell-')),
    ...entries.filter((name) => name.startsWith('chromium-')),
  ];

  for (const dirName of orderedDirs) {
    for (const rel of relativeCandidates) {
      const candidate = path.join(cacheDir, dirName, rel);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function discoverSystemChromium(): string | null {
  const names = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  const searchDirs = [
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
    '/usr/bin',
    '/usr/local/bin',
  ];

  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function resolveOfflineChromiumExecutable(): string {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit) {
    if (isExecutableFile(explicit)) return explicit;
    throw new Error(
      `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH is set to "${explicit}", which is not an executable file.`,
    );
  }

  const cachePaths = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    DEFAULT_PLAYWRIGHT_CACHE,
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : undefined,
  ].filter((value): value is string => Boolean(value));

  for (const cacheDir of cachePaths) {
    const found = discoverChromiumInCache(cacheDir);
    if (found) {
      if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
        process.env.PLAYWRIGHT_BROWSERS_PATH = cacheDir;
      }
      return found;
    }
  }

  const systemBinary = discoverSystemChromium();
  if (systemBinary) {
    return systemBinary;
  }

  throw new Error(
    [
      'Offline Chromium binary not found. Refusing to skip E2E tests or download browsers at runtime.',
      `Checked PLAYWRIGHT_BROWSERS_PATH (${process.env.PLAYWRIGHT_BROWSERS_PATH ?? 'unset'}),`,
      `${DEFAULT_PLAYWRIGHT_CACHE}, ~/.cache/ms-playwright, and system PATH (chromium, chromium-browser, google-chrome).`,
      'Set PLAYWRIGHT_BROWSERS_PATH or PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to an installed Chromium binary.',
    ].join(' '),
  );
}

const chromiumExecutablePath = resolveOfflineChromiumExecutable();

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 800 },
    headless: true,
    acceptDownloads: true,
    launchOptions: {
      executablePath: chromiumExecutablePath,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    },
  },
  projects: [
    {
      name: 'chromium-offline',
      use: {
        browserName: 'chromium',
      },
    },
  ],
  webServer: {
    command: `./node_modules/.bin/vite preview --host ${PREVIEW_HOST} --port ${PREVIEW_PORT} --strictPort --bypass-lock`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
