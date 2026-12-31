import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isAllowedOfflineUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('about:')) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

interface TelemetryGuard {
  readonly externalRequests: string[];
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  assertClean: () => void;
}

function attachOfflineAndErrorGuards(page: Page): TelemetryGuard {
  const externalRequests: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('request', (request) => {
    const url = request.url();
    if (!isAllowedOfflineUrl(url)) {
      externalRequests.push(`${request.method()} ${url}`);
    }
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  return {
    externalRequests,
    consoleErrors,
    pageErrors,
    assertClean() {
      expect(
        externalRequests,
        `Expected zero external network requests, got: ${externalRequests.join(', ')}`,
      ).toEqual([]);
      expect(
        consoleErrors,
        `Expected zero console errors, got: ${consoleErrors.join(' | ')}`,
      ).toEqual([]);
      expect(
        pageErrors,
        `Expected zero uncaught page errors, got: ${pageErrors.join(' | ')}`,
      ).toEqual([]);
    },
  };
}

async function waitForAppReady(page: Page): Promise<void> {
  await expect(page.getByTestId('wf2-app-shell')).toBeVisible();
  await expect(page.getByTestId('map-attribution-footer')).toBeVisible();
  await expect(page.getByTestId('forecast-date-pill')).not.toHaveText('—');
  await expect(page.getByTestId('inspector-title')).toBeVisible();
  await expect(page.locator('[data-state-overlay="loading"]')).toHaveCount(0);
}

interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

function rectsOverlap(a: RectBox, b: RectBox, tolerancePx = 1): boolean {
  return (
    a.left + tolerancePx < b.right &&
    a.right - tolerancePx > b.left &&
    a.top + tolerancePx < b.bottom &&
    a.bottom - tolerancePx > b.top
  );
}

async function getBoundingRect(page: Page, selector: string): Promise<RectBox | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  }, selector);
}

async function maybeCaptureScreenshot(page: Page, filename: string): Promise<void> {
  const dir = process.env.WF2_SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename), fullPage: true });
}

test.describe('WF-2 Offline Application E2E Verification', () => {
  test('1. Zero external requests, initial load <= 1.0 s, and sample/v1 badges visible', async ({ page }) => {
    const guard = attachOfflineAndErrorGuards(page);

    const navStart = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    const loadElapsedMs = Date.now() - navStart;

    expect(
      loadElapsedMs,
      `Expected initial load <= 1000 ms, got ${loadElapsedMs} ms`,
    ).toBeLessThanOrEqual(1000);

    // Zero third-party <script src> tags in document
    const externalScripts = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('script[src]'))
        .map((s) => (s as HTMLScriptElement).src)
        .filter((src) => !src.startsWith(window.location.origin));
    });
    expect(externalScripts).toEqual([]);

    // Prominent honest sample-data and v1 thermal layer badges
    const footer = page.getByTestId('map-attribution-footer');
    await expect(footer).toContainText('Sample forecast data (offline prototype)');
    await expect(footer).toContainText('v1 thermal layers only');
    await expect(page.getByTestId('sample-badge')).toBeVisible();

    // Default sunlit Light theme active
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Overlay canvas and basemap canvas painted non-empty pixels
    const canvasStatus = await page.evaluate(() => {
      const base = document.querySelector('[data-testid="basemap-canvas"]') as HTMLCanvasElement | null;
      const overlay = document.querySelector('[data-testid="overlay-canvas"]') as HTMLCanvasElement | null;
      if (!base || !overlay) return { ok: false, baseNonZero: 0, overlayNonZero: 0 };
      const bCtx = base.getContext('2d');
      const oCtx = overlay.getContext('2d');
      if (!bCtx || !oCtx) return { ok: false, baseNonZero: 0, overlayNonZero: 0 };
      const bData = bCtx.getImageData(0, 0, Math.min(200, base.width), Math.min(200, base.height)).data;
      const oData = oCtx.getImageData(0, 0, overlay.width, overlay.height).data;
      let baseNonZero = 0;
      let overlayNonZero = 0;
      for (let i = 3; i < bData.length; i += 64) {
        if (bData[i]! > 0) baseNonZero += 1;
      }
      for (let i = 3; i < oData.length; i += 256) {
        if (oData[i]! > 0) overlayNonZero += 1;
      }
      return { ok: true, baseNonZero, overlayNonZero };
    });
    expect(canvasStatus.ok).toBe(true);
    expect(canvasStatus.baseNonZero).toBeGreaterThan(0);
    expect(canvasStatus.overlayNonZero).toBeGreaterThan(0);

    await maybeCaptureScreenshot(page, 'desktop-1280x800-light-side.png');
    guard.assertClean();
  });

  test('2. All 4 layers, Today/+1..+4 CH1/CH2 switch, z8.6 pan/zoom >= 55 FPS, settle <= 100 ms, zero hover/Inspector drift <= 50 ms', async ({ page }) => {
    const guard = attachOfflineAndErrorGuards(page);

    await page.goto('/');
    await waitForAppReady(page);

    // Verify all 4 layers switch cleanly and update legend
    const layerExpectations = [
      { id: 'pfd', legendPrefix: 'PFD' },
      { id: 'wstar', legendPrefix: 'W*' },
      { id: 'hcrit', legendPrefix: 'Hcrit' },
      { id: 'xc', legendPrefix: 'XC' },
    ] as const;

    for (const item of layerExpectations) {
      const btn = page.getByTestId(`layer-btn-${item.id}`);
      await btn.click();
      await expect(btn).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('map-legend')).toContainText(item.legendPrefix);
    }

    // Verify Today (ICON-CH1) vs +1..+4 (ICON-CH2) and DD MON YYYY date pill updates
    const datePill = page.getByTestId('forecast-date-pill');
    const modelChip = page.getByTestId('model-chip');

    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(modelChip).toContainText('ICON-CH1');
    const todayDate = (await datePill.textContent())?.trim() ?? '';
    expect(todayDate).toMatch(/^\d{2} [A-Z]{3} \d{4}$/);

    const seenDates = new Set<string>([todayDate]);
    for (const dayOffset of [1, 2, 3, 4]) {
      await page.getByRole('button', { name: `+${dayOffset}`, exact: true }).click();
      await expect(modelChip).toContainText('ICON-CH2');
      const dText = (await datePill.textContent())?.trim() ?? '';
      expect(dText).toMatch(/^\d{2} [A-Z]{3} \d{4}$/);
      seenDates.add(dText);
    }
    expect(seenDates.size).toBe(5);

    // Return to Today + W* for zoom/pan & hover parity verification
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await page.getByTestId('layer-btn-wstar').click();
    await expect(modelChip).toContainText('ICON-CH1');

    // Zoom to >= z8.6 via wheel events at cursor and measure crisp settle <= 100 ms
    const surface = page.getByTestId('map-interaction-surface');
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).not.toBeNull();
    const cx = surfaceBox!.x + surfaceBox!.width * 0.5;
    const cy = surfaceBox!.y + surfaceBox!.height * 0.5;

    await page.evaluate(() => {
      performance.clearMarks();
      performance.clearMeasures();
    });

    await page.mouse.move(cx, cy);
    // Drive wheel zoom until zoom reaches ~z8.6
    for (let i = 0; i < 6; i += 1) {
      await page.mouse.wheel(0, -120);
    }
    await expect
      .poll(async () => {
        const text = (await page.getByTestId('zoom-level-pill').textContent()) ?? 'z7.0';
        return Number.parseFloat(text.replace(/^z/, ''));
      })
      .toBeGreaterThanOrEqual(8.5);

    // Wait for Stage 2 crisp settle mark (90 ms debounce + crisp render)
    await expect
      .poll(async () => {
        return page.evaluate(
          () => performance.getEntriesByName('wf2:contour-settle', 'measure').length,
        );
      })
      .toBeGreaterThan(0);

    const settleDurations = await page.evaluate(() =>
      performance.getEntriesByName('wf2:contour-settle', 'measure').map((m) => m.duration),
    );
    const maxSettleMs = Math.max(...settleDurations);
    expect(
      maxSettleMs,
      `Expected Stage 2 crisp contour settle <= 100 ms, got ${maxSettleMs.toFixed(2)} ms`,
    ).toBeLessThanOrEqual(100);

    const settleCountBeforePan = await page.evaluate(
      () => performance.getEntriesByName('wf2:contour-settle', 'measure').length,
    );

    // Measure interactive pan and wheel-zoom smoothness at z8.6 via rAF frame loops (>= 55 FPS)
    const perfResult = await page.evaluate(async () => {
      const target = document.querySelector('[data-testid="map-interaction-surface"]') as HTMLElement | null;
      if (!target) throw new Error('map-interaction-surface missing');
      const rect = target.getBoundingClientRect();
      const startX = rect.left + rect.width * 0.5;
      const startY = rect.top + rect.height * 0.5;

      // Initiate drag past threshold and warm up 2 rAF frames
      target.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: startX,
          clientY: startY,
        }),
      );
      target.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: startX + 8,
          clientY: startY + 8,
        }),
      );
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      performance.clearMarks('wf2:pan-frame');
      const frameDurations: number[] = [];
      let panFrames = 0;
      const panStart = performance.now();

      await new Promise<void>((resolve) => {
        const maxSteps = 30;
        const tick = () => {
          const fStart = performance.now();
          panFrames += 1;
          const dx = 8 + Math.sin(panFrames * 0.35) * 20;
          const dy = 8 + Math.cos(panFrames * 0.35) * 14;
          target.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              button: 0,
              pointerId: 1,
              clientX: startX + dx,
              clientY: startY + dy,
            }),
          );
          frameDurations.push(performance.now() - fStart);
          if (panFrames < maxSteps) {
            requestAnimationFrame(tick);
          } else {
            resolve();
          }
        };
        requestAnimationFrame(tick);
      });

      const panElapsedMs = performance.now() - panStart;
      const panMarkCount = performance.getEntriesByName('wf2:pan-frame', 'mark').length;

      target.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: startX,
          clientY: startY,
        }),
      );

      // Separate wheel-zoom burst around z8.6 (1 wheel tick per rAF)
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      let wheelFrames = 0;
      const wheelStart = performance.now();
      await new Promise<void>((resolve) => {
        const maxSteps = 24;
        const tick = () => {
          const fStart = performance.now();
          wheelFrames += 1;
          target.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              deltaY: wheelFrames % 2 === 0 ? 30 : -30,
              clientX: startX,
              clientY: startY,
            }),
          );
          frameDurations.push(performance.now() - fStart);
          if (wheelFrames < maxSteps) {
            requestAnimationFrame(tick);
          } else {
            resolve();
          }
        };
        requestAnimationFrame(tick);
      });
      const wheelElapsedMs = performance.now() - wheelStart;

      const panFps = (panFrames / panElapsedMs) * 1000;
      const wheelFps = (wheelFrames / wheelElapsedMs) * 1000;
      const avgWorkMs = frameDurations.reduce((a, b) => a + b, 0) / frameDurations.length;
      return { panFps, wheelFps, panMarkCount, avgWorkMs };
    });

    // Stage 1 interactive blit budget keeps frame work well below 16.67 ms and rAF >= 55 FPS
    expect(
      perfResult.avgWorkMs,
      `Expected average interactive pan/zoom frame work < 16.67 ms, got ${perfResult.avgWorkMs.toFixed(2)} ms`,
    ).toBeLessThan(16.67);
    expect(
      perfResult.panMarkCount,
      `Expected single Stage 1 pan draw per frame (<= 32 marks for 30 frames), got ${perfResult.panMarkCount}`,
    ).toBeLessThanOrEqual(32);
    expect(
      perfResult.panFps,
      `Expected interactive pan >= 55 FPS, got ${perfResult.panFps.toFixed(1)} FPS (avg work ${perfResult.avgWorkMs.toFixed(2)} ms)`,
    ).toBeGreaterThanOrEqual(55);
    expect(
      perfResult.wheelFps,
      `Expected interactive wheel zoom >= 55 FPS, got ${perfResult.wheelFps.toFixed(1)} FPS (avg work ${perfResult.avgWorkMs.toFixed(2)} ms)`,
    ).toBeGreaterThanOrEqual(55);

    // Wait deterministically for post-pan crisp settle <= 100 ms
    await expect
      .poll(async () =>
        page.evaluate(() => performance.getEntriesByName('wf2:contour-settle', 'measure').length),
      )
      .toBeGreaterThan(settleCountBeforePan);
    const postPanSettle = await page.evaluate(() => {
      const entries = performance.getEntriesByName('wf2:contour-settle', 'measure');
      return entries.length > 0 ? entries[entries.length - 1]!.duration : -1;
    });
    expect(postPanSettle).toBeGreaterThanOrEqual(0);
    expect(postPanSettle).toBeLessThanOrEqual(100);

    // Reset view and test hover-vs-Inspector zero drift + <= 50 ms point query latency
    await page.getByRole('button', { name: 'Reset map view' }).click();
    await page.evaluate(() => {
      performance.clearMarks();
      performance.clearMeasures();
    });

    await page.locator('[data-airfield="LOWI"]').click();
    await expect(page.getByTestId('inspector-title')).toContainText('Innsbruck');

    // Verify point query <= 50 ms via performance.measure('wf2:point-query')
    await expect
      .poll(async () =>
        page.evaluate(() => performance.getEntriesByName('wf2:point-query', 'measure').length),
      )
      .toBeGreaterThan(0);
    const pointDurations = await page.evaluate(() =>
      performance.getEntriesByName('wf2:point-query', 'measure').map((m) => m.duration),
    );
    expect(Math.max(...pointDurations)).toBeLessThanOrEqual(50);

    // Hover directly on the LOWI marker's screen coordinates on the interaction surface
    // and compare active layer hover value against Inspector Meteogram KPI (zero drift).
    const lowiMarker = page.getByTestId('airfield-marker-LOWI');
    const lowiBox = await lowiMarker.boundingBox();
    expect(lowiBox).not.toBeNull();
    const lowiCx = lowiBox!.x + lowiBox!.width / 2;
    const lowiCy = lowiBox!.y + lowiBox!.height / 2;

    // Move pointer on interaction surface directly to LOWI coordinates
    await page.evaluate(
      ({ x, y }) => {
        const surfaceEl = document.querySelector('[data-testid="map-interaction-surface"]');
        if (!surfaceEl) throw new Error('surface missing');
        surfaceEl.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            clientX: x,
            clientY: y,
          }),
        );
      },
      { x: lowiCx, y: lowiCy },
    );

    const hoverWstar = (await page.getByTestId('hover-active-value').textContent())?.trim() ?? '';
    const inspectorWstar =
      (await page.locator('[data-kpi="wstar"] .meteogram-kpi__value').textContent())?.trim() ?? '';
    expect(hoverWstar).not.toBe('');
    expect(hoverWstar).not.toBe('—');
    expect(hoverWstar).toBe(inspectorWstar);

    // Verify PFD zero drift too
    await page.getByTestId('layer-btn-pfd').click();
    await page.evaluate(
      ({ x, y }) => {
        const surfaceEl = document.querySelector('[data-testid="map-interaction-surface"]');
        surfaceEl?.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }),
        );
      },
      { x: lowiCx, y: lowiCy },
    );
    const hoverPfd = (await page.getByTestId('hover-active-value').textContent())?.trim() ?? '';
    const inspectorPfd =
      (await page.locator('[data-kpi="pfd"] .meteogram-kpi__value').textContent())?.trim() ?? '';
    expect(hoverPfd).toBe(inspectorPfd);

    guard.assertClean();
  });

  test('3. Side/Bottom InspectorDock, Meteogram/Skew-T/Split/+More, scrubber disable rule, keyboard shortcuts, pins & CSV/JSON export', async ({ page }) => {
    const guard = attachOfflineAndErrorGuards(page);

    await page.goto('/');
    await waitForAppReady(page);

    const dock = page.locator('.inspector-dock');
    const scrubber = page.getByRole('region', { name: 'Daylight hour scrubber' });
    const hourSlider = page.getByRole('slider', { name: 'Local daylight hour' });

    // Default state: PFD + Meteogram => scrubber MUST be disabled
    await expect(page.getByTestId('layer-btn-pfd')).toHaveAttribute('aria-pressed', 'true');
    await expect(dock).toHaveAttribute('data-view', 'meteogram');
    await expect(dock).toHaveAttribute('data-dock', 'side');
    await expect(scrubber).toHaveAttribute('data-disabled', 'true');
    await expect(hourSlider).toBeDisabled();

    // Switching Inspector to Skew-T while still on PFD re-enables the scrubber
    await page.getByRole('tab', { name: 'Skew-T' }).click();
    await expect(dock).toHaveAttribute('data-view', 'skewt');
    await expect(page.locator('[data-skewt-svg="true"]')).toBeVisible();
    await expect(scrubber).toHaveAttribute('data-disabled', 'false');
    await expect(hourSlider).toBeEnabled();

    // Switching to Split keeps scrubber enabled and shows both Meteogram + Skew-T
    await page.getByRole('tab', { name: 'Split' }).click();
    await expect(dock).toHaveAttribute('data-view', 'split');
    await expect(page.getByTestId('inspector-split-container')).toBeVisible();
    await expect(page.locator('.meteogram-view')).toBeVisible();
    await expect(page.locator('[data-skewt-svg="true"]')).toBeVisible();
    await expect(scrubber).toHaveAttribute('data-disabled', 'false');

    // Switch to Bottom dock mode and verify side-by-side Split + unclipped upward + More popover
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(dock).toHaveAttribute('data-dock', 'bottom');
    await expect(page.getByTestId('inspector-split-container')).toHaveAttribute(
      'data-layout',
      'side-by-side',
    );
    await maybeCaptureScreenshot(page, 'desktop-1280x800-light-bottom-split.png');

    await page.getByRole('button', { name: /\+ More/ }).click();
    const morePop = page.getByRole('dialog', { name: 'Upcoming pluggable displays' });
    await expect(morePop).toBeVisible();
    await expect(morePop).toHaveAttribute('data-placement', 'top');
    await expect(morePop.locator('.inspector-dock__future-slot')).toHaveCount(4);

    // Verify + More popover in Bottom dock is NOT clipped below viewport
    const moreBox = await morePop.boundingBox();
    expect(moreBox).not.toBeNull();
    expect(moreBox!.y).toBeGreaterThanOrEqual(0);
    expect(moreBox!.y + moreBox!.height).toBeLessThanOrEqual(800);

    // Esc closes + More popover first while keeping InspectorDock open
    await page.keyboard.press('Escape');
    await expect(morePop).toHaveCount(0);
    await expect(dock).toBeVisible();

    // Return to Side dock & W* layer for keyboard shortcut collision checks
    await page.getByRole('button', { name: 'Side', exact: true }).click();
    await page.getByRole('tab', { name: 'Meteogram' }).click();
    await page.getByTestId('layer-btn-wstar').click();
    await expect(scrubber).toHaveAttribute('data-disabled', 'false');

    // Steering check (1 & 4): ArrowLeft/ArrowRight steps EXACTLY 1h (no double-step)
    const initialHour = Number.parseInt(await hourSlider.inputValue(), 10);
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('ArrowRight');
    await expect(hourSlider).toHaveValue(String(initialHour + 1));
    await page.keyboard.press('ArrowLeft');
    await expect(hourSlider).toHaveValue(String(initialHour));

    // Steering check (2): Focused MeteogramSvg column ArrowRight still steps EXACTLY 1h
    const meteogramHourCol = page.locator('.meteogram-view rect[role="button"]').first();
    await meteogramHourCol.focus();
    const beforeMeteoHour = Number.parseInt(await hourSlider.inputValue(), 10);
    await page.keyboard.press('ArrowRight');
    await expect(hourSlider).toHaveValue(String(beforeMeteoHour + 1));
    await page.keyboard.press('ArrowLeft');
    await expect(hourSlider).toHaveValue(String(beforeMeteoHour));

    // Steering check (2 & 4): +/-/0 on focused IsoContourMapStage applies a SINGLE zoom step (0.5)
    const mapStage = page.getByRole('region', { name: 'Interactive soaring forecast map' });
    const zoomPill = page.getByTestId('zoom-level-pill');
    await page.getByRole('button', { name: 'Reset map view' }).click();
    const baseZoom = Number.parseFloat(((await zoomPill.textContent()) ?? 'z7.0').replace(/^z/, ''));

    await mapStage.focus();
    await page.keyboard.press('+');
    await expect(zoomPill).toHaveText(`z${(baseZoom + 0.5).toFixed(1)}`);
    await page.keyboard.press('+');
    await expect(zoomPill).toHaveText(`z${(baseZoom + 1.0).toFixed(1)}`);
    await page.keyboard.press('-');
    await expect(zoomPill).toHaveText(`z${(baseZoom + 0.5).toFixed(1)}`);
    await page.keyboard.press('0');
    await expect(zoomPill).toHaveText(`z${baseZoom.toFixed(1)}`);

    // Shortcuts ignored when focus is inside <select>
    const polarSelect = page.getByLabel('Glider class');
    await polarSelect.focus();
    await page.keyboard.press('+');
    await expect(zoomPill).toHaveText(`z${baseZoom.toFixed(1)}`);

    // Steering check (3 & 4): Esc closes ONLY MapLayoutPopover while keeping InspectorDock open
    await page.getByRole('button', { name: 'Map layout' }).click();
    const mapLayoutDialog = page.getByRole('dialog', { name: 'Customize map layout' });
    await expect(mapLayoutDialog).toBeVisible();
    await expect(dock).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(mapLayoutDialog).toHaveCount(0);
    await expect(dock).toBeVisible();

    // Next Esc (with neither RBAC nor MapLayoutPopover open) closes InspectorDock
    await page.keyboard.press('Escape');
    await expect(dock).toHaveCount(0);

    // Reopen Inspector for pin persistence & CSV/JSON export
    await page.getByRole('button', { name: /^Inspector/ }).click();
    await expect(dock).toBeVisible();

    // Save local pin -> verify visible in LayerRail -> reload -> verify persisted -> remove
    const pinBtn = page.getByTestId('inspector-pin-btn');
    await expect(pinBtn).toHaveText('Save pin');
    await pinBtn.click();
    await expect(pinBtn).toHaveText('Remove pin');
    await expect(page.getByRole('group', { name: 'Saved local pins' })).toBeVisible();

    await page.reload();
    await waitForAppReady(page);
    await expect(page.getByRole('group', { name: 'Saved local pins' })).toBeVisible();
    await expect(page.getByTestId('inspector-pin-btn')).toHaveText('Remove pin');

    // CSV & JSON export downloads
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('inspector-export-csv').click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    const csvPath = await csvDownload.path();
    expect(csvPath).not.toBeNull();
    const csvContent = fs.readFileSync(csvPath!, 'utf8');
    expect(csvContent).toContain('record_type,point_id,point_label');
    expect(csvContent).toContain(',hour,wstar_ms,');
    expect(csvContent).toContain('hourly,');
    expect(csvContent).toContain('skewt_level,');

    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('inspector-export-json').click(),
    ]);
    expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).not.toBeNull();
    const parsedJson = JSON.parse(fs.readFileSync(jsonPath!, 'utf8')) as {
      readonly schema_version?: number;
      readonly format?: string;
      readonly hourly?: readonly unknown[];
      readonly skewt_by_hour?: Readonly<Record<string, unknown>>;
    };
    expect(parsedJson.schema_version).toBe(1);
    expect(parsedJson.format).toBe('wn-soaring-point-analysis');
    expect(parsedJson.hourly?.length).toBe(12);
    expect(Object.keys(parsedJson.skewt_by_hour ?? {}).length).toBe(12);

    // Clean up saved pin
    await page.getByTestId('inspector-pin-btn').click();
    await expect(page.getByTestId('inspector-pin-btn')).toHaveText('Save pin');

    guard.assertClean();
  });

  test('4. Share view URL restore, Light/Dark themes, CVD-safe toggle, all 5 DemoScenarios, stale, outsideDomain, and RBAC Esc guard', async ({ page }) => {
    const guard = attachOfflineAndErrorGuards(page);

    await page.goto('/');
    await waitForAppReady(page);

    // Configure non-default state
    await page.getByTestId('layer-btn-hcrit').click();
    await page.getByRole('button', { name: '+2', exact: true }).click();
    await page.getByRole('button', { name: 'p90', exact: true }).click();
    await page.getByLabel('Glider class').selectOption('open');
    await page.getByRole('tab', { name: 'Skew-T' }).click();
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await page.locator('[data-airfield="LOWI"]').click();
    await page.getByRole('button', { name: 'Next hour' }).click(); // 14 -> 15
    await page.getByRole('button', { name: 'Zoom in' }).click();

    // Share view -> read exact deep link URL and navigate to it in a clean load
    await page.getByRole('button', { name: 'Share view' }).click();
    const sharedUrl = (await page.locator('.wn-share-url-code').textContent())?.trim() ?? '';
    expect(sharedUrl).toContain('layer=hcrit');
    expect(sharedUrl).toContain('day=2');
    expect(sharedUrl).toContain('hour=15');
    expect(sharedUrl).toContain('stat=p90');
    expect(sharedUrl).toContain('polar=open');
    expect(sharedUrl).toContain('view=skewt');
    expect(sharedUrl).toContain('dock=bottom');
    expect(sharedUrl).toContain('pt=LOWI');

    await page.goto(sharedUrl);
    await waitForAppReady(page);

    await expect(page.getByTestId('layer-btn-hcrit')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '+2', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'p90', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Glider class')).toHaveValue('open');
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-view', 'skewt');
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
    await expect(page.getByTestId('inspector-title')).toContainText('Innsbruck');
    await expect(page.getByRole('slider', { name: 'Local daylight hour' })).toHaveValue('15');

    // Light <-> Dark theme toggle & CVD-safe palette toggle
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await maybeCaptureScreenshot(page, 'desktop-1280x800-dark-bottom-skewt.png');

    // Toggle CVD-safe palette and confirm legend swatch hex updates
    const firstSwatch = page.locator('.wf2-legend-swatches .wf2-swatch-box').first();
    const standardColor = await firstSwatch.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.getByLabel('Colorblind-safe ramp').check();
    const cvdColor = await firstSwatch.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(cvdColor).not.toBe(standardColor);
    await page.getByLabel('Colorblind-safe ramp').uncheck();

    // Switch back to Light theme for scenario checks
    await page.getByTestId('theme-btn-light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Exercise all 5 DemoScenario modes via DevScenarioHarness + orthogonal stale & outsideDomain
    await page.getByTestId('scenario-btn-empty').click();
    await expect(page.locator('[data-state-overlay="empty"]')).toBeVisible();
    await expect(page.locator('[data-state-overlay="empty"]')).toContainText(
      'No soarable thermals forecast',
    );

    await page.getByTestId('scenario-btn-loading').click();
    await expect(page.locator('[data-state-overlay="loading"]')).toBeVisible();
    await expect(page.locator('[data-state-overlay="loading"]')).toContainText(
      'Loading 12 daylight frames',
    );

    await page.getByTestId('scenario-btn-error').click();
    await expect(page.locator('[data-state-overlay="error"]')).toBeVisible();
    await expect(page.locator('[data-state-overlay="error"]')).toContainText(
      'Forecast data unavailable',
    );

    // Steering check (3 & 4): ?scenario=rbac with InspectorDock open — Esc must NOT close InspectorDock behind modal
    await page.goto('/?scenario=rbac&dock=side');
    await expect(page.locator('[data-state-overlay="rbac"]')).toBeVisible();
    await expect(page.locator('.inspector-dock')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-state-overlay="rbac"]')).toBeVisible();
    await expect(page.locator('.inspector-dock')).toBeVisible();

    // DevScenarioHarness remains interactive above RBAC dialog
    await page.getByTestId('scenario-btn-populated').click();
    await waitForAppReady(page);
    await expect(page.locator('[data-state-overlay="rbac"]')).toHaveCount(0);

    // Orthogonal stale 00Z banner & Check again recovery
    await page.getByTestId('runtime-toggle-stale').click();
    await expect(page.locator('[data-state-banner="stale"]')).toBeVisible();
    await expect(page.getByTestId('freshness-pill')).toContainText('Stale');
    await page.locator('[data-state-banner="stale"] button', { hasText: 'Check again' }).click();
    await expect(page.locator('[data-state-banner="stale"]')).toHaveCount(0);

    // Orthogonal outsideDomain banner & Recenter on Alps recovery
    await page.getByTestId('runtime-toggle-outside-domain').click();
    await expect(page.locator('[data-state-banner="outside-domain"]')).toBeVisible();
    await page
      .locator('[data-state-banner="outside-domain"] button', { hasText: 'Recenter on Alps' })
      .click();
    await expect(page.locator('[data-state-banner="outside-domain"]')).toHaveCount(0);

    guard.assertClean();
  });

  const VIEWPORTS = [
    { name: '1280x800', width: 1280, height: 800, isMobile: false },
    { name: '1920x1080', width: 1920, height: 1080, isMobile: false },
    { name: '1024x768', width: 1024, height: 768, isMobile: false },
    { name: '720x900', width: 720, height: 900, isMobile: true },
  ] as const;

  for (const vp of VIEWPORTS) {
    test(`5. Responsive zero-overlap & zero-clip layout verification at ${vp.name}`, async ({ page }) => {
      const guard = attachOfflineAndErrorGuards(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/?layer=wstar&dock=side');
      await waitForAppReady(page);

      // Zero horizontal overflow
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `${vp.name} Side: horizontal overflow (${overflow.scrollWidth} > ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const railRect = await getBoundingRect(page, '.wn-layer-rail');
      const stageRect = await getBoundingRect(page, '.wf2-map-stage');
      const dockRect = await getBoundingRect(page, '.inspector-dock');
      const legendRect = await getBoundingRect(page, '[data-testid="map-legend"]');
      const zoomRect = await getBoundingRect(page, '[data-testid="map-zoom-controls"]');
      const attrRect = await getBoundingRect(page, '[data-testid="map-attribution-footer"]');
      const scrubberRect = await getBoundingRect(page, '.wn-scrubber-bar');
      const hoverRect = await getBoundingRect(page, '[data-testid="map-hover-readout"]');

      expect(railRect).not.toBeNull();
      expect(stageRect).not.toBeNull();
      expect(dockRect).not.toBeNull();
      expect(legendRect).not.toBeNull();
      expect(zoomRect).not.toBeNull();
      expect(attrRect).not.toBeNull();
      expect(scrubberRect).not.toBeNull();

      // Primary shell regions must never overlap each other
      expect(rectsOverlap(railRect!, stageRect!), `${vp.name}: rail overlaps map stage`).toBe(false);
      expect(rectsOverlap(stageRect!, dockRect!), `${vp.name}: map stage overlaps inspector dock`).toBe(false);
      expect(rectsOverlap(railRect!, dockRect!), `${vp.name}: rail overlaps inspector dock`).toBe(false);

      // HUD overlays inside map stage must never overlap each other or clip outside map stage
      const hudPairs: Array<[string, RectBox, string, RectBox]> = [
        ['legend', legendRect!, 'zoom', zoomRect!],
        ['legend', legendRect!, 'attribution', attrRect!],
        ['zoom', zoomRect!, 'attribution', attrRect!],
        ['attribution', attrRect!, 'scrubber', scrubberRect!],
        ['zoom', zoomRect!, 'scrubber', scrubberRect!],
      ];
      if (hoverRect) {
        hudPairs.push(['hover', hoverRect, 'legend', legendRect!]);
        hudPairs.push(['hover', hoverRect, 'attribution', attrRect!]);
      }

      for (const [nameA, rectA, nameB, rectB] of hudPairs) {
        expect(
          rectsOverlap(rectA, rectB),
          `${vp.name} Side: ${nameA} ${JSON.stringify(rectA)} overlaps ${nameB} ${JSON.stringify(rectB)}`,
        ).toBe(false);
      }

      // Clipped-edge checks inside viewport width
      for (const [label, rect] of [
        ['rail', railRect!],
        ['stage', stageRect!],
        ['dock', dockRect!],
        ['legend', legendRect!],
        ['zoom', zoomRect!],
        ['attribution', attrRect!],
        ['scrubber', scrubberRect!],
      ] as const) {
        expect(rect.left, `${vp.name}: ${label} clipped on left`).toBeGreaterThanOrEqual(-1);
        expect(rect.right, `${vp.name}: ${label} clipped on right`).toBeLessThanOrEqual(vp.width + 1);
      }

      // On <= 720px mobile breakpoint, verify stacked layout & touch-friendly control sizing
      if (vp.isMobile) {
        expect(stageRect!.top).toBeGreaterThanOrEqual(railRect!.bottom - 1);
        expect(dockRect!.top).toBeGreaterThanOrEqual(scrubberRect!.bottom - 1);
        expect(railRect!.width).toBeGreaterThanOrEqual(vp.width - 2);
        expect(dockRect!.width).toBeGreaterThanOrEqual(vp.width - 2);
        await maybeCaptureScreenshot(page, `mobile-${vp.name}-light.png`);
      } else {
        await maybeCaptureScreenshot(page, `desktop-${vp.name}-light-side.png`);

        // Also check Bottom dock mode on desktop/tablet viewports
        await page.getByRole('button', { name: 'Bottom', exact: true }).click();
        await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
        // Wait deterministically for CSS layout transitions (legend right / zoom bottom) to finish
        await page.evaluate(async () => {
          const anims = document
            .getAnimations()
            .filter((a) => a instanceof CSSTransition);
          await Promise.all(anims.map((a) => a.finished.catch(() => undefined)));
        });
        const bStage = await getBoundingRect(page, '.wf2-map-stage');
        const bDock = await getBoundingRect(page, '.inspector-dock');
        const bLegend = await getBoundingRect(page, '[data-testid="map-legend"]');
        const bZoom = await getBoundingRect(page, '[data-testid="map-zoom-controls"]');
        const bAttr = await getBoundingRect(page, '[data-testid="map-attribution-footer"]');
        const bScrubber = await getBoundingRect(page, '.wn-scrubber-bar');

        expect(bStage).not.toBeNull();
        expect(bDock).not.toBeNull();
        expect(rectsOverlap(bStage!, bDock!), `${vp.name} Bottom: stage overlaps dock`).toBe(false);
        expect(
          rectsOverlap(bLegend!, bZoom!),
          `${vp.name} Bottom: legend ${JSON.stringify(bLegend)} overlaps zoom ${JSON.stringify(bZoom)}`,
        ).toBe(false);
        expect(rectsOverlap(bZoom!, bAttr!), `${vp.name} Bottom: zoom overlaps attribution`).toBe(false);
        expect(rectsOverlap(bAttr!, bScrubber!), `${vp.name} Bottom: attribution overlaps scrubber`).toBe(false);
        expect(rectsOverlap(bZoom!, bScrubber!), `${vp.name} Bottom: zoom overlaps scrubber`).toBe(false);
      }

      guard.assertClean();
    });
  }
});
