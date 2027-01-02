import { expect, test, type Locator, type Page } from '@playwright/test';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const STORAGE_KEY = 'wf2_soaring_prefs_v1';

const RAIL_MIN_PX = 180;
const RAIL_MAX_PX = 340;
const SIDE_DOCK_MIN_PX = 320;
const SIDE_DOCK_MAX_RATIO = 0.65;
const BOTTOM_DOCK_MIN_PX = 280;
const BOTTOM_DOCK_MAX_RATIO = 0.6;
const MAP_MIN_WIDTH_PX = 400;
const MAP_MIN_HEIGHT_PX = 260;

const LEGACY_METEOGRAM_HEIGHT_PX = 198;
const LEGACY_SKEWT_HEIGHT_PX = 320;
const BOTTOM_DOCK_METEOGRAM_MIN_HEIGHT_PX = 120;
const BOTTOM_DOCK_SKEWT_MIN_HEIGHT_PX = 135;

const ALLOWED_SHARE_PARAMS = new Set([
  'layer',
  'day',
  'hour',
  'stat',
  'polar',
  'basemap',
  'view',
  'dock',
  'z',
  'pt',
  'scenario',
]);

interface TelemetryGuard {
  readonly externalRequests: string[];
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  assertClean: () => void;
}

interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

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
  await expect(page.locator('[data-state-overlay="loading"]')).toHaveCount(0);
}

async function waitForCssTransitions(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const anims = document.getAnimations().filter((a) => a instanceof CSSTransition);
    await Promise.all(anims.map((a) => a.finished.catch(() => undefined)));
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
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

async function getAriaValueNow(handle: Locator): Promise<number> {
  const raw = await handle.getAttribute('aria-valuenow');
  expect(raw, 'Expected separator aria-valuenow attribute').not.toBeNull();
  return Number.parseInt(raw!, 10);
}

async function getAriaBounds(handle: Locator): Promise<{
  readonly now: number;
  readonly min: number;
  readonly max: number;
}> {
  const [nowRaw, minRaw, maxRaw] = await Promise.all([
    handle.getAttribute('aria-valuenow'),
    handle.getAttribute('aria-valuemin'),
    handle.getAttribute('aria-valuemax'),
  ]);
  return {
    now: Number.parseInt(nowRaw ?? 'NaN', 10),
    min: Number.parseInt(minRaw ?? 'NaN', 10),
    max: Number.parseInt(maxRaw ?? 'NaN', 10),
  };
}

async function dragSplitter(
  page: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
  steps = 6,
): Promise<{
  readonly midDragResizing: string | null;
  readonly midDragMapResizing: string | null;
  readonly midDragValue: number;
  readonly midDragSelection: string;
}> {
  const box = await handle.boundingBox();
  expect(box, 'Expected splitter bounding box').not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + box!.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();

  const halfSteps = Math.max(1, Math.floor(steps / 2));
  const midX = startX + deltaX / 2;
  const midY = startY + deltaY / 2;
  await page.mouse.move(midX, midY, { steps: halfSteps });

  const [midDragResizing, midDragMapResizing, midDragValue, midDragSelection] = await Promise.all([
    page.getByTestId('wf2-workspace').getAttribute('data-resizing'),
    page.getByTestId('iso-contour-map-stage').getAttribute('data-resizing'),
    getAriaValueNow(handle),
    page.evaluate(() => window.getSelection()?.toString() ?? ''),
  ]);

  await page.mouse.move(startX + deltaX, startY + deltaY, {
    steps: Math.max(1, steps - halfSteps),
  });
  await page.mouse.up();

  return {
    midDragResizing,
    midDragMapResizing,
    midDragValue,
    midDragSelection,
  };
}

async function resizeSplitterToTarget(
  page: Page,
  handle: Locator,
  orientation: 'vertical' | 'horizontal',
  deltaSign: 1 | -1,
  targetValue: number,
): Promise<number> {
  const current = await getAriaValueNow(handle);
  const valueDelta = targetValue - current;
  if (valueDelta === 0) return current;
  const pointerDelta = valueDelta * deltaSign;
  await dragSplitter(
    page,
    handle,
    orientation === 'vertical' ? pointerDelta : 0,
    orientation === 'horizontal' ? pointerDelta : 0,
    8,
  );
  // Correct any 1px subpixel rounding drift with a fine 1-step pointer nudge if needed.
  const after = await getAriaValueNow(handle);
  const remaining = targetValue - after;
  if (remaining !== 0) {
    const bounds = await getAriaBounds(handle);
    const clampedTarget = Math.min(bounds.max, Math.max(bounds.min, targetValue));
    const clampedDiff = clampedTarget - after;
    if (clampedDiff !== 0) {
      const fineDelta = clampedDiff * deltaSign;
      await dragSplitter(
        page,
        handle,
        orientation === 'vertical' ? fineDelta : 0,
        orientation === 'horizontal' ? fineDelta : 0,
        2,
      );
    }
  }
  return getAriaValueNow(handle);
}

async function getGridColumnCount(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return 0;
    const cols = window.getComputedStyle(el).gridTemplateColumns.trim();
    if (!cols || cols === 'none') return 0;
    return cols.split(/\s+/).filter(Boolean).length;
  }, selector);
}

async function assertHudZeroOverlap(
  page: Page,
  contextLabel: string,
  options: { readonly includeExpandPill: boolean },
): Promise<{
  readonly expandPill: RectBox | null;
  readonly hoverCard: RectBox;
  readonly legend: RectBox;
  readonly zoomControls: RectBox;
  readonly attribution: RectBox;
}> {
  await waitForCssTransitions(page);
  const [expandPill, hoverCard, legend, zoomControls, attribution] = await Promise.all([
    options.includeExpandPill
      ? getBoundingRect(page, '.wf2-rail-expand-pill')
      : Promise.resolve(null),
    getBoundingRect(page, '.wf2-hover-card'),
    getBoundingRect(page, '[data-testid="map-legend"]'),
    getBoundingRect(page, '[data-testid="map-zoom-controls"]'),
    getBoundingRect(page, '[data-testid="map-attribution-footer"]'),
  ]);

  expect(hoverCard, `${contextLabel}: MapHoverReadout must be visible`).not.toBeNull();
  expect(legend, `${contextLabel}: MapLegend must be visible`).not.toBeNull();
  expect(zoomControls, `${contextLabel}: MapZoomControls must be visible`).not.toBeNull();
  expect(attribution, `${contextLabel}: MapAttributionFooter must be visible`).not.toBeNull();

  const namedBoxes: Array<[string, RectBox]> = [
    ['hoverCard', hoverCard!],
    ['legend', legend!],
    ['zoomControls', zoomControls!],
    ['attribution', attribution!],
  ];

  if (options.includeExpandPill) {
    expect(expandPill, `${contextLabel}: LayerRailExpandPill must be visible`).not.toBeNull();
    expect(
      expandPill!.bottom,
      `${contextLabel}: expandPill.bottom (${expandPill!.bottom}) must be strictly < hoverCard.top (${hoverCard!.top})`,
    ).toBeLessThan(hoverCard!.top);
    namedBoxes.unshift(['expandPill', expandPill!]);
  }

  for (let i = 0; i < namedBoxes.length; i += 1) {
    for (let j = i + 1; j < namedBoxes.length; j += 1) {
      const [nameA, rectA] = namedBoxes[i]!;
      const [nameB, rectB] = namedBoxes[j]!;
      expect(
        rectsOverlap(rectA, rectB),
        `${contextLabel}: ${nameA} ${JSON.stringify(rectA)} overlaps ${nameB} ${JSON.stringify(rectB)}`,
      ).toBe(false);
    }
  }

  return {
    expandPill,
    hoverCard: hoverCard!,
    legend: legend!,
    zoomControls: zoomControls!,
    attribution: attribution!,
  };
}

async function assertPopoverContainedInMapPane(page: Page, contextLabel: string): Promise<void> {
  const trigger = page.getByRole('button', { name: 'Map layout' });
  const popover = page.locator('#map-layout-popover');

  if ((await popover.count()) === 0) {
    await trigger.click();
  }
  await expect(popover, `${contextLabel}: MapLayoutPopover should open`).toBeVisible();
  await waitForCssTransitions(page);

  const [mapRect, popRect, viewportWidth] = await Promise.all([
    getBoundingRect(page, '[data-testid="wf2-map-pane"]'),
    getBoundingRect(page, '#map-layout-popover'),
    page.evaluate(() => window.innerWidth),
  ]);

  expect(mapRect, `${contextLabel}: .wf2-map-pane rect missing`).not.toBeNull();
  expect(popRect, `${contextLabel}: #map-layout-popover rect missing`).not.toBeNull();

  expect(
    popRect!.left,
    `${contextLabel}: popover left (${popRect!.left}) < mapRect.left (${mapRect!.left})`,
  ).toBeGreaterThanOrEqual(mapRect!.left - 0.5);
  expect(
    popRect!.right,
    `${contextLabel}: popover right (${popRect!.right}) > mapRect.right (${mapRect!.right})`,
  ).toBeLessThanOrEqual(mapRect!.right + 0.5);
  expect(
    popRect!.top,
    `${contextLabel}: popover top (${popRect!.top}) < mapRect.top (${mapRect!.top})`,
  ).toBeGreaterThanOrEqual(mapRect!.top - 0.5);
  expect(
    popRect!.bottom,
    `${contextLabel}: popover bottom (${popRect!.bottom}) > mapRect.bottom (${mapRect!.bottom})`,
  ).toBeLessThanOrEqual(mapRect!.bottom + 0.5);
  expect(
    popRect!.width,
    `${contextLabel}: popover width (${popRect!.width}) > mapRect.width - 24 (${mapRect!.width - 24})`,
  ).toBeLessThanOrEqual(mapRect!.width - 24 + 0.5);
  expect(
    popRect!.left,
    `${contextLabel}: popover clipped left of viewport`,
  ).toBeGreaterThanOrEqual(-0.5);
  expect(
    popRect!.right,
    `${contextLabel}: popover clipped right of viewport`,
  ).toBeLessThanOrEqual(viewportWidth + 0.5);

  await page.getByRole('button', { name: 'Done' }).click();
  await expect(popover).toHaveCount(0);
}

test.describe('WF-4 Resizable Workspace Shell E2E Verification', () => {
  test('1. AC-1 Pointer & keyboard resize on Rail, Side dock, and Bottom dock with ARIA & shortcut isolation', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    // Switch to Thermals (W*) so DaylightScrubber is active (non-tautological shortcut isolation test)
    await page.getByTestId('layer-btn-wstar').click();
    const scrubberSlider = page.locator('.wn-scrubber-slider');
    await expect(scrubberSlider).toBeEnabled();
    const initialHour = await scrubberSlider.inputValue();

    // --- Left LayerRail splitter (180..340 px) ---
    const railHandle = page.getByTestId('split-handle-rail');
    await expect(railHandle).toBeVisible();
    await expect(railHandle).toHaveAttribute('role', 'separator');
    await expect(railHandle).toHaveAttribute('aria-orientation', 'vertical');
    await expect(railHandle).toHaveAttribute('aria-valuemin', String(RAIL_MIN_PX));
    await expect(railHandle).toHaveAttribute('aria-valuemax', String(RAIL_MAX_PX));
    expect(await getAriaValueNow(railHandle)).toBe(244);

    // Pointer drag wider (+60 px)
    const railDrag = await dragSplitter(page, railHandle, 60, 0, 6);
    expect(railDrag.midDragResizing).toBe('col');
    expect(railDrag.midDragMapResizing).toBe('true');
    expect(railDrag.midDragValue).toBeGreaterThan(244);
    expect(railDrag.midDragSelection).toBe('');
    await expect(page.getByTestId('wf2-workspace')).not.toHaveAttribute('data-resizing');

    const railAfterDrag = await getAriaValueNow(railHandle);
    expect(railAfterDrag).toBeGreaterThanOrEqual(300);
    expect(railAfterDrag).toBeLessThanOrEqual(308);
    const railRectAfterDrag = await getBoundingRect(page, '.wn-layer-rail');
    expect(railRectAfterDrag).not.toBeNull();
    expect(Math.abs(railRectAfterDrag!.width - railAfterDrag)).toBeLessThanOrEqual(2);

    // Pointer drag clamp checks (min 180 and max 340)
    await dragSplitter(page, railHandle, -300, 0, 6);
    expect(await getAriaValueNow(railHandle)).toBe(RAIL_MIN_PX);
    await dragSplitter(page, railHandle, 300, 0, 6);
    expect(await getAriaValueNow(railHandle)).toBe(RAIL_MAX_PX);

    // Keyboard steps (16 px / 48 px) + scrubber isolation on rail splitter
    await railHandle.focus();
    await page.keyboard.press('Home');
    expect(await getAriaValueNow(railHandle)).toBe(244);

    await page.keyboard.press('ArrowRight');
    expect(await getAriaValueNow(railHandle)).toBe(260);
    await page.keyboard.press('Shift+ArrowRight');
    expect(await getAriaValueNow(railHandle)).toBe(308);
    await page.keyboard.press('ArrowLeft');
    expect(await getAriaValueNow(railHandle)).toBe(292);
    await page.keyboard.press('Shift+ArrowLeft');
    expect(await getAriaValueNow(railHandle)).toBe(244);
    expect(await scrubberSlider.inputValue()).toBe(initialHour);

    // --- Right Side dock splitter (320 px to 65%, clamped by 400 px map floor) ---
    const dockHandle = page.getByTestId('split-handle-dock');
    await expect(dockHandle).toBeVisible();
    await expect(dockHandle).toHaveAttribute('role', 'separator');
    await expect(dockHandle).toHaveAttribute('aria-orientation', 'vertical');

    const wsRect = await getBoundingRect(page, '[data-testid="wf2-workspace"]');
    expect(wsRect).not.toBeNull();
    const expectedSideMax = Math.min(
      Math.round(wsRect!.width * SIDE_DOCK_MAX_RATIO),
      Math.round(wsRect!.width) - MAP_MIN_WIDTH_PX - 244,
    );
    const sideBounds = await getAriaBounds(dockHandle);
    expect(sideBounds.min).toBe(SIDE_DOCK_MIN_PX);
    expect(Math.abs(sideBounds.max - expectedSideMax)).toBeLessThanOrEqual(2);
    expect(sideBounds.now).toBe(392);

    // Verify z-index hit-testing on the Inspector-side of the splitter (no z-index inversion)
    const splitterBox = await dockHandle.boundingBox();
    expect(splitterBox).not.toBeNull();
    const hitInspectorHalf = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return el?.closest('[data-testid="split-handle-dock"]') !== null;
      },
      { x: splitterBox!.x + splitterBox!.width - 2, y: splitterBox!.y + splitterBox!.height / 2 },
    );
    expect(hitInspectorHalf, 'SplitHandle must receive pointer hits on Inspector-side half').toBe(
      true,
    );

    // Pointer drag left (-100 px widens Side dock since deltaSign = -1)
    const sideDrag = await dragSplitter(page, dockHandle, -100, 0, 6);
    expect(sideDrag.midDragResizing).toBe('col');
    expect(sideDrag.midDragMapResizing).toBe('true');
    expect(sideDrag.midDragValue).toBeGreaterThan(392);
    expect(sideDrag.midDragSelection).toBe('');
    await expect(page.getByTestId('wf2-workspace')).not.toHaveAttribute('data-resizing');

    const sideAfterDrag = await getAriaValueNow(dockHandle);
    expect(sideAfterDrag).toBeGreaterThanOrEqual(488);
    expect(sideAfterDrag).toBeLessThanOrEqual(496);
    const sideDockRect = await getBoundingRect(page, '.inspector-dock');
    expect(sideDockRect).not.toBeNull();
    expect(Math.abs(sideDockRect!.width - sideAfterDrag)).toBeLessThanOrEqual(2);

    // Keyboard steps on Side dock splitter + scrubber isolation
    await dockHandle.focus();
    await page.keyboard.press('Home');
    expect(await getAriaValueNow(dockHandle)).toBe(392);
    await page.keyboard.press('ArrowLeft');
    expect(await getAriaValueNow(dockHandle)).toBe(408);
    await page.keyboard.press('Shift+ArrowLeft');
    expect(await getAriaValueNow(dockHandle)).toBe(456);
    await page.keyboard.press('ArrowRight');
    expect(await getAriaValueNow(dockHandle)).toBe(440);
    await page.keyboard.press('Shift+ArrowRight');
    expect(await getAriaValueNow(dockHandle)).toBe(392);
    expect(await scrubberSlider.inputValue()).toBe(initialHour);

    // --- Bottom dock splitter (280 px to 60%) ---
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
    await expect(dockHandle).toHaveAttribute('role', 'separator');
    await expect(dockHandle).toHaveAttribute('aria-orientation', 'horizontal');

    const bottomBounds = await getAriaBounds(dockHandle);
    const expectedBottomMax = Math.min(
      Math.round(wsRect!.height * BOTTOM_DOCK_MAX_RATIO),
      Math.round(wsRect!.height) - MAP_MIN_HEIGHT_PX,
    );
    expect(bottomBounds.min).toBe(BOTTOM_DOCK_MIN_PX);
    expect(Math.abs(bottomBounds.max - expectedBottomMax)).toBeLessThanOrEqual(2);

    // Pointer drag up (-80 px increases Bottom dock height since deltaSign = -1)
    const bottomStart = bottomBounds.now;
    const bottomDrag = await dragSplitter(page, dockHandle, 0, -80, 6);
    expect(bottomDrag.midDragResizing).toBe('row');
    expect(bottomDrag.midDragMapResizing).toBe('true');
    expect(bottomDrag.midDragValue).toBeGreaterThan(bottomStart);
    expect(bottomDrag.midDragSelection).toBe('');
    await expect(page.getByTestId('wf2-workspace')).not.toHaveAttribute('data-resizing');

    const bottomAfterDrag = await getAriaValueNow(dockHandle);
    expect(bottomAfterDrag).toBeGreaterThanOrEqual(bottomStart + 76);
    expect(bottomAfterDrag).toBeLessThanOrEqual(bottomStart + 84);
    const bottomDockRect = await getBoundingRect(page, '.inspector-dock');
    expect(bottomDockRect).not.toBeNull();
    expect(Math.abs(bottomDockRect!.height - bottomAfterDrag)).toBeLessThanOrEqual(2);

    // Keyboard ArrowUp/Down (+16/+48) AND ArrowLeft/Right isolation on horizontal splitter
    await dockHandle.focus();
    await page.keyboard.press('Home');
    const bottomDefault = await getAriaValueNow(dockHandle);
    await page.keyboard.press('ArrowUp');
    expect(await getAriaValueNow(dockHandle)).toBe(bottomDefault + 16);
    await page.keyboard.press('Shift+ArrowUp');
    expect(await getAriaValueNow(dockHandle)).toBe(bottomDefault + 64);
    await page.keyboard.press('ArrowDown');
    expect(await getAriaValueNow(dockHandle)).toBe(bottomDefault + 48);
    await page.keyboard.press('Shift+ArrowDown');
    expect(await getAriaValueNow(dockHandle)).toBe(bottomDefault);

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    expect(await scrubberSlider.inputValue()).toBe(initialHour);

    // Non-tautological proof: ArrowRight outside a splitter DOES step the forecast hour
    await page.getByTestId('iso-contour-map-stage').focus();
    await page.keyboard.press('ArrowRight');
    expect(await scrubberSlider.inputValue()).toBe(String(Number(initialHour) + 1));

    guard.assertClean();
  });

  test('2. AC-2 & Replan Collision #1: Expand pill vs always-on MapHoverReadout (pt=LSZS) and decoupled 400px Side / 260px Bottom HUD floors', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);

    // --- Manual LayerRail collapse on 1280x800 and 1920x1080 ---
    for (const vp of [
      { name: '1280x800', width: 1280, height: 800 },
      { name: '1920x1080', width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await waitForAppReady(page);
      // Confirm default pt=LSZS hover readout is always on
      await expect(page.getByTestId('map-hover-readout')).toBeVisible();
      await expect(page.getByTestId('map-hover-readout')).toContainText('Samedan');

      await page.getByTestId('layer-rail-collapse-btn').click();
      await expect(page.getByTestId('wf2-workspace')).toHaveAttribute('data-rail-collapsed', 'true');
      await expect(page.getByTestId('layer-rail-expand-btn')).toBeVisible();
      await expect(page.getByTestId('split-handle-rail')).toHaveCount(0);

      await assertHudZeroOverlap(page, `${vp.name} manual rail collapse`, {
        includeExpandPill: true,
      });

      if (vp.width === 1280) {
        // At 1280x800 with rail collapsed, 65% ratio cap limits Side dock to 832px (map = 448px >= 400px)
        const dockHandle = page.getByTestId('split-handle-dock');
        const bounds = await getAriaBounds(dockHandle);
        await resizeSplitterToTarget(page, dockHandle, 'vertical', -1, bounds.max);
        await waitForCssTransitions(page);

        const mapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
        expect(mapRect).not.toBeNull();
        expect(mapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
        expect(mapRect!.height).toBeGreaterThanOrEqual(420);

        await assertHudZeroOverlap(page, '1280x800 collapsed rail at max Side dock', {
          includeExpandPill: true,
        });
      }

      // Expand rail again and confirm focus restoration
      await page.getByTestId('layer-rail-expand-btn').click();
      await expect(page.getByTestId('wf2-workspace')).not.toHaveAttribute('data-rail-collapsed');
      await expect(page.getByTestId('layer-rail-collapse-btn')).toBeFocused();
    }

    // --- Exact 400px Side floor with manual rail collapse (1025x800: 1025 - 400 = 625 <= 65%) ---
    await page.setViewportSize({ width: 1025, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await page.getByTestId('layer-rail-collapse-btn').click();
    await expect(page.getByTestId('wf2-workspace')).toHaveAttribute('data-rail-collapsed', 'true');
    const floorSideHandle = page.getByTestId('split-handle-dock');
    const floorSideBounds = await getAriaBounds(floorSideHandle);
    await resizeSplitterToTarget(page, floorSideHandle, 'vertical', -1, floorSideBounds.max);
    await waitForCssTransitions(page);
    const exactSideFloorMap = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(exactSideFloorMap).not.toBeNull();
    expect(exactSideFloorMap!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
    expect(exactSideFloorMap!.width).toBeLessThanOrEqual(MAP_MIN_WIDTH_PX + 2);
    expect(exactSideFloorMap!.height).toBeGreaterThanOrEqual(420);
    await assertHudZeroOverlap(page, '1025x800 collapsed rail at exact 400px Side floor', {
      includeExpandPill: true,
    });

    // --- Auto-collapse on narrow desktop 800x800 (721..899 px) ---
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await expect(page.getByTestId('wf2-workspace')).toHaveAttribute('data-rail-collapsed', 'true');
    await expect(page.getByTestId('split-handle-rail')).toHaveCount(0);
    await expect(page.getByTestId('layer-rail-expand-btn')).toBeVisible();
    await expect(page.getByTestId('map-hover-readout')).toBeVisible();

    const narrowMapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(narrowMapRect).not.toBeNull();
    expect(narrowMapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);

    await assertHudZeroOverlap(page, '800x800 narrow desktop auto-collapse', {
      includeExpandPill: true,
    });

    // Also drag Side dock to exact 400px map floor under 800x800 auto-collapse
    const narrowDockHandle = page.getByTestId('split-handle-dock');
    const narrowBounds = await getAriaBounds(narrowDockHandle);
    await resizeSplitterToTarget(page, narrowDockHandle, 'vertical', -1, narrowBounds.max);
    await waitForCssTransitions(page);
    const narrowFloorMapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(narrowFloorMapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
    expect(narrowFloorMapRect!.width).toBeLessThanOrEqual(MAP_MIN_WIDTH_PX + 2);
    await assertHudZeroOverlap(page, '800x800 auto-collapse at exact 400px Side floor', {
      includeExpandPill: true,
    });

    // Expanding rail at 800x800 closes InspectorDock to preserve MapPane >= 400px
    await page.getByTestId('layer-rail-expand-btn').click();
    await expect(page.getByTestId('wf2-workspace')).not.toHaveAttribute('data-rail-collapsed');
    await expect(page.locator('.inspector-dock')).toHaveCount(0);
    const expandedNarrowMapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(expandedNarrowMapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);

    // --- Decoupled 260px Bottom floor (>= 800px wide, e.g. 1280x640) ---
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');

    const bottomHandle = page.getByTestId('split-handle-dock');
    const bottomBounds = await getAriaBounds(bottomHandle);
    await resizeSplitterToTarget(page, bottomHandle, 'horizontal', -1, bottomBounds.max);
    await waitForCssTransitions(page);

    const floorMapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(floorMapRect).not.toBeNull();
    expect(floorMapRect!.width).toBeGreaterThanOrEqual(800);
    expect(floorMapRect!.height).toBeGreaterThanOrEqual(MAP_MIN_HEIGHT_PX - 1);
    expect(floorMapRect!.height).toBeLessThanOrEqual(MAP_MIN_HEIGHT_PX + 2);

    // Verify compact HUD behavior and zero overlap among visible HUD boxes at 260px height
    await expect(page.getByTestId('map-legend')).toHaveClass(/wf2-legend-card--compact/);
    await expect(page.getByTestId('map-hover-readout')).toHaveClass(/wf2-hover-card--compact/);
    await assertHudZeroOverlap(page, '1280x640 decoupled 260px Bottom floor (rail open)', {
      includeExpandPill: false,
    });

    // Collapse rail at 260px Bottom floor as well (map width ~1280px, height 260px)
    await page.getByTestId('layer-rail-collapse-btn').click();
    await assertHudZeroOverlap(page, '1280x640 decoupled 260px Bottom floor (rail collapsed)', {
      includeExpandPill: true,
    });

    guard.assertClean();
  });

  test('3. AC-2 & Replan Collision #3: MapLayoutPopover containment across floors/viewports and drag-start dismissal', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);

    // (a) Max-width Side dock (MapPane === 400px) at 1280x800
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    const sideHandle = page.getByTestId('split-handle-dock');
    const sideBounds = await getAriaBounds(sideHandle);
    await resizeSplitterToTarget(page, sideHandle, 'vertical', -1, sideBounds.max);
    await waitForCssTransitions(page);
    const sideFloorMap = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(sideFloorMap!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
    expect(sideFloorMap!.width).toBeLessThanOrEqual(MAP_MIN_WIDTH_PX + 2);
    await assertPopoverContainedInMapPane(page, 'Max-width Side dock (MapPane=400px)');

    // Drag-start dismissal: Side dock splitter and LayerRail splitter both dismiss popover immediately
    await page.getByRole('button', { name: 'Map layout' }).click();
    await expect(page.locator('#map-layout-popover')).toBeVisible();
    const dockBox = await sideHandle.boundingBox();
    expect(dockBox).not.toBeNull();
    await page.mouse.move(dockBox!.x + dockBox!.width / 2, dockBox!.y + dockBox!.height / 2);
    await page.mouse.down();
    await expect(page.locator('#map-layout-popover')).toHaveCount(0);
    await page.mouse.up();

    await page.getByRole('button', { name: 'Map layout' }).click();
    await expect(page.locator('#map-layout-popover')).toBeVisible();
    const railHandle = page.getByTestId('split-handle-rail');
    const railBox = await railHandle.boundingBox();
    expect(railBox).not.toBeNull();
    await page.mouse.move(railBox!.x + railBox!.width / 2, railBox!.y + railBox!.height / 2);
    await page.mouse.down();
    await expect(page.locator('#map-layout-popover')).toHaveCount(0);
    await page.mouse.up();

    // (b) Max-height Bottom dock (MapPane === 260px) at 1280x640
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
    const bottomHandle = page.getByTestId('split-handle-dock');
    const bottomBounds = await getAriaBounds(bottomHandle);
    await resizeSplitterToTarget(page, bottomHandle, 'horizontal', -1, bottomBounds.max);
    await waitForCssTransitions(page);
    const bottomFloorMap = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(bottomFloorMap!.height).toBeGreaterThanOrEqual(MAP_MIN_HEIGHT_PX - 1);
    expect(bottomFloorMap!.height).toBeLessThanOrEqual(MAP_MIN_HEIGHT_PX + 2);
    await assertPopoverContainedInMapPane(page, 'Max-height Bottom dock (MapPane=260px)');

    // (c) Narrow desktop 800x800
    await page.setViewportSize({ width: 800, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await assertPopoverContainedInMapPane(page, 'Narrow desktop 800x800');

    // (d) Mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await assertPopoverContainedInMapPane(page, 'Mobile 390x844');

    guard.assertClean();
  });

  test('4. AC-3 & Replan Collision #2: Fluid SVG scaling, pane-scoped KPI reflow (Single vs Split), and Bottom dock 280px–60% scaling', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    const dockHandle = page.getByTestId('split-handle-dock');

    // Default 440px Side dock: Single Meteogram KPIs start at 2 columns
    expect(await getGridColumnCount(page, '.meteogram-kpis')).toBe(2);

    // Drag Side dock >= 640px (inner pane >= 580px): Single Meteogram KPIs -> 4 columns, SVG height > legacy 198px
    await resizeSplitterToTarget(page, dockHandle, 'vertical', -1, 660);
    await waitForCssTransitions(page);
    expect(await getAriaValueNow(dockHandle)).toBeGreaterThanOrEqual(640);
    expect(await getGridColumnCount(page, '.meteogram-kpis')).toBe(4);

    // Verify all 4 KPI cards sit on a single horizontal row
    const singleKpiTops = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.meteogram-kpi')).map(
        (el) => el.getBoundingClientRect().top,
      ),
    );
    expect(singleKpiTops).toHaveLength(4);
    expect(Math.max(...singleKpiTops) - Math.min(...singleKpiTops)).toBeLessThanOrEqual(2);

    const wideMeteogramSvg = await getBoundingRect(page, '.meteogram-svg');
    expect(wideMeteogramSvg).not.toBeNull();
    expect(
      wideMeteogramSvg!.height,
      `Expected wide Side MeteogramSvg height > ${LEGACY_METEOGRAM_HEIGHT_PX}px, got ${wideMeteogramSvg!.height}`,
    ).toBeGreaterThan(LEGACY_METEOGRAM_HEIGHT_PX);

    // Switch to Split view and drag Side dock to 740px:
    // .inspector-dock__split -> 2 side-by-side columns, while .meteogram-kpis inside ~352px pane stays 2 columns (2x2)!
    await page.getByRole('tab', { name: 'Split' }).click();
    await expect(page.getByTestId('inspector-split-container')).toBeVisible();
    await resizeSplitterToTarget(page, dockHandle, 'vertical', -1, 740);
    await waitForCssTransitions(page);

    expect(await getGridColumnCount(page, '.inspector-dock__split')).toBe(2);
    const [meteoPaneRect, skewtPaneRect] = await Promise.all([
      getBoundingRect(page, '.inspector-dock__pane[data-pane="meteogram"]'),
      getBoundingRect(page, '.inspector-dock__pane[data-pane="skewt"]'),
    ]);
    expect(meteoPaneRect).not.toBeNull();
    expect(skewtPaneRect).not.toBeNull();
    expect(meteoPaneRect!.right).toBeLessThanOrEqual(skewtPaneRect!.left + 2);
    expect(Math.abs(meteoPaneRect!.top - skewtPaneRect!.top)).toBeLessThanOrEqual(4);
    expect(meteoPaneRect!.width).toBeLessThan(580);

    expect(
      await getGridColumnCount(page, '.meteogram-kpis'),
      'Replan Collision #2: Split Meteogram KPIs must stay 2 columns (2x2), not crushed to 4',
    ).toBe(2);
    expect(
      await getGridColumnCount(page, '.skewt-kpis'),
      'Replan Collision #2: Split Skew-T KPIs must stay 2 columns (2x2)',
    ).toBe(2);

    const splitKpiTops = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.meteogram-kpi')).map(
        (el) => el.getBoundingClientRect().top,
      ),
    );
    expect(splitKpiTops).toHaveLength(4);
    expect(splitKpiTops[2]!).toBeGreaterThan(splitKpiTops[0]! + 20);

    // Single Skew-T view at 640px+ Side dock: SkewTSvg height > legacy 320px, KPIs -> 4 columns
    await page.getByRole('tab', { name: 'Skew-T' }).click();
    await expect(page.locator('.skewt-svg')).toBeVisible();
    await waitForCssTransitions(page);
    const wideSkewtSvg = await getBoundingRect(page, '.skewt-svg');
    expect(wideSkewtSvg).not.toBeNull();
    expect(
      wideSkewtSvg!.height,
      `Expected wide Side SkewTSvg height > ${LEGACY_SKEWT_HEIGHT_PX}px, got ${wideSkewtSvg!.height}`,
    ).toBeGreaterThan(LEGACY_SKEWT_HEIGHT_PX);
    expect(await getGridColumnCount(page, '.skewt-kpis')).toBe(4);

    // --- Bottom dock resized across 280px to 60% height (Split & Single views) ---
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
    const bottomHandle = page.getByTestId('split-handle-dock');
    const bottomBounds = await getAriaBounds(bottomHandle);
    expect(bottomBounds.min).toBe(BOTTOM_DOCK_MIN_PX);

    // 1) Compact floor (280px) in Split view
    await page.getByRole('tab', { name: 'Split' }).click();
    await resizeSplitterToTarget(page, bottomHandle, 'horizontal', -1, BOTTOM_DOCK_MIN_PX);
    await waitForCssTransitions(page);
    expect(await getAriaValueNow(bottomHandle)).toBe(BOTTOM_DOCK_MIN_PX);

    const [
      minSplitMeteo,
      minSplitSkewt,
      meteoHdr,
      meteoLegend,
      skewtHdr,
      skewtLegend,
      bodyOverflowAtMin,
    ] = await Promise.all([
      getBoundingRect(page, '.meteogram-svg'),
      getBoundingRect(page, '.skewt-svg'),
      getBoundingRect(page, '.meteogram-chart-hdr'),
      getBoundingRect(page, '.meteogram-legend'),
      getBoundingRect(page, '.skewt-chart-hdr'),
      getBoundingRect(page, '.skewt-legend'),
      page.evaluate(() => {
        const body = document.querySelector('.inspector-dock__body');
        return body ? window.getComputedStyle(body).overflowY : '';
      }),
    ]);
    expect(minSplitMeteo).not.toBeNull();
    expect(minSplitSkewt).not.toBeNull();
    expect(minSplitMeteo!.height).toBeGreaterThanOrEqual(BOTTOM_DOCK_METEOGRAM_MIN_HEIGHT_PX - 1);
    expect(minSplitSkewt!.height).toBeGreaterThanOrEqual(BOTTOM_DOCK_SKEWT_MIN_HEIGHT_PX - 1);
    expect(bodyOverflowAtMin).toBe('auto');
    expect(rectsOverlap(minSplitMeteo!, meteoHdr!)).toBe(false);
    expect(rectsOverlap(minSplitMeteo!, meteoLegend!)).toBe(false);
    expect(rectsOverlap(minSplitSkewt!, skewtHdr!)).toBe(false);
    expect(rectsOverlap(minSplitSkewt!, skewtLegend!)).toBe(false);

    // Verify Single views at 280px compact floor also keep positive readable SVG heights
    await page.getByRole('tab', { name: 'Meteogram' }).click();
    const minSingleMeteo = await getBoundingRect(page, '.meteogram-svg');
    expect(minSingleMeteo).not.toBeNull();
    expect(minSingleMeteo!.height).toBeGreaterThanOrEqual(BOTTOM_DOCK_METEOGRAM_MIN_HEIGHT_PX - 1);

    await page.getByRole('tab', { name: 'Skew-T' }).click();
    const minSingleSkewt = await getBoundingRect(page, '.skewt-svg');
    expect(minSingleSkewt).not.toBeNull();
    expect(minSingleSkewt!.height).toBeGreaterThanOrEqual(BOTTOM_DOCK_SKEWT_MIN_HEIGHT_PX - 1);

    // 2) Comfortable / 60% height in Split and Single views: proportional growth & zero vertical overflow
    await page.getByRole('tab', { name: 'Split' }).click();
    await resizeSplitterToTarget(page, bottomHandle, 'horizontal', -1, bottomBounds.max);
    await waitForCssTransitions(page);
    expect(await getAriaValueNow(bottomHandle)).toBeGreaterThanOrEqual(440);

    const [tallSplitMeteo, tallSplitSkewt, tallDockRect, splitScrollMetrics] = await Promise.all([
      getBoundingRect(page, '.meteogram-svg'),
      getBoundingRect(page, '.skewt-svg'),
      getBoundingRect(page, '.inspector-dock'),
      page.evaluate(() => {
        const body = document.querySelector('.inspector-dock__body')!;
        return { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight };
      }),
    ]);
    expect(tallSplitMeteo!.height).toBeGreaterThan(minSplitMeteo!.height + 40);
    expect(tallSplitSkewt!.height).toBeGreaterThan(minSplitSkewt!.height + 40);
    expect(splitScrollMetrics.scrollHeight).toBeLessThanOrEqual(
      splitScrollMetrics.clientHeight + 2,
    );
    expect(tallSplitMeteo!.top).toBeGreaterThanOrEqual(tallDockRect!.top);
    expect(tallSplitMeteo!.bottom).toBeLessThanOrEqual(tallDockRect!.bottom + 1);
    expect(tallSplitSkewt!.top).toBeGreaterThanOrEqual(tallDockRect!.top);
    expect(tallSplitSkewt!.bottom).toBeLessThanOrEqual(tallDockRect!.bottom + 1);

    // Single views at 60% height also scale proportionally with zero vertical overflow
    for (const [tabName, svgSel, minHeight] of [
      ['Meteogram', '.meteogram-svg', minSingleMeteo!.height],
      ['Skew-T', '.skewt-svg', minSingleSkewt!.height],
    ] as const) {
      await page.getByRole('tab', { name: tabName }).click();
      await waitForCssTransitions(page);
      const svgRect = await getBoundingRect(page, svgSel);
      const scrollMetrics = await page.evaluate(() => {
        const body = document.querySelector('.inspector-dock__body')!;
        return { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight };
      });
      expect(svgRect!.height).toBeGreaterThan(minHeight + 40);
      expect(scrollMetrics.scrollHeight).toBeLessThanOrEqual(scrollMetrics.clientHeight + 2);
    }

    guard.assertClean();
  });

  test('5. AC-4 Drag settle & stuck-state safety under pointercancel and window blur', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    const workspace = page.getByTestId('wf2-workspace');
    const mapStage = page.getByTestId('iso-contour-map-stage');

    // --- Part A: pointercancel mid-drag ---
    const dockHandle = page.getByTestId('split-handle-dock');
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="split-handle-dock"]');
      (window as unknown as Record<string, unknown>).__lastDragPointerId = undefined;
      el?.addEventListener(
        'pointerdown',
        (ev) => {
          (window as unknown as Record<string, unknown>).__lastDragPointerId = (
            ev as PointerEvent
          ).pointerId;
        },
        { capture: true, once: true },
      );
    });

    const dockBox = await dockHandle.boundingBox();
    expect(dockBox).not.toBeNull();
    await page.mouse.move(dockBox!.x + dockBox!.width / 2, dockBox!.y + dockBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(dockBox!.x + dockBox!.width / 2 - 60, dockBox!.y + dockBox!.height / 2, {
      steps: 4,
    });

    await expect(workspace).toHaveAttribute('data-resizing', 'col');
    await expect(mapStage).toHaveAttribute('data-resizing', 'true');
    const duringDragSelect = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="wf2-workspace"]')!;
      return window.getComputedStyle(el).userSelect;
    });
    expect(duringDragSelect).toBe('none');

    const valueAtCancel = await getAriaValueNow(dockHandle);
    const settlesBeforeCancel = await page.evaluate(
      () => performance.getEntriesByName('wf2:contour-settle-end').length,
    );
    const settleStartMs = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="split-handle-dock"]')!;
      const pointerId =
        ((window as unknown as Record<string, unknown>).__lastDragPointerId as
          | number
          | undefined) ?? 1;
      el.dispatchEvent(
        new PointerEvent('pointercancel', {
          bubbles: true,
          cancelable: true,
          pointerId,
        }),
      );
      return performance.now();
    });

    await expect(workspace).not.toHaveAttribute('data-resizing');
    await expect(mapStage).toHaveAttribute('data-resizing', 'false');
    await expect
      .poll(() =>
        page.evaluate(() => performance.getEntriesByName('wf2:contour-settle-end').length),
      )
      .toBeGreaterThan(settlesBeforeCancel);

    const afterCancelState = await page.evaluate((startMs) => {
      const ws = document.querySelector('[data-testid="wf2-workspace"]')!;
      const stage = document.querySelector('[data-testid="iso-contour-map-stage"]')!;
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="overlay-canvas"]')!;
      const settles = performance.getEntriesByName('wf2:contour-settle-end');
      const lastSettleStart = settles.at(-1)?.startTime ?? performance.now();
      return {
        settleLatencyMs: lastSettleStart - startMs,
        userSelect: window.getComputedStyle(ws).userSelect,
        stageWidth: Math.round(stage.getBoundingClientRect().width),
        canvasWidth: canvas.width,
      };
    }, settleStartMs);
    expect(afterCancelState.userSelect).not.toBe('none');
    expect(afterCancelState.settleLatencyMs).toBeLessThanOrEqual(250);
    expect(Math.abs(afterCancelState.canvasWidth - afterCancelState.stageWidth)).toBeLessThanOrEqual(
      2,
    );

    // Moving mouse further must not resume the cancelled drag
    await page.mouse.move(dockBox!.x - 160, dockBox!.y + dockBox!.height / 2, { steps: 3 });
    expect(await getAriaValueNow(dockHandle)).toBe(valueAtCancel);
    await page.mouse.up();

    // --- Part B: window blur mid-drag ---
    const railHandle = page.getByTestId('split-handle-rail');
    const railBox = await railHandle.boundingBox();
    expect(railBox).not.toBeNull();
    await page.mouse.move(railBox!.x + railBox!.width / 2, railBox!.y + railBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(railBox!.x + railBox!.width / 2 + 40, railBox!.y + railBox!.height / 2, {
      steps: 4,
    });

    await expect(workspace).toHaveAttribute('data-resizing', 'col');
    await expect(mapStage).toHaveAttribute('data-resizing', 'true');
    const valueAtBlur = await getAriaValueNow(railHandle);
    const settlesBeforeBlur = await page.evaluate(
      () => performance.getEntriesByName('wf2:contour-settle-end').length,
    );

    const blurStartMs = await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      return performance.now();
    });

    await expect(workspace).not.toHaveAttribute('data-resizing');
    await expect(mapStage).toHaveAttribute('data-resizing', 'false');
    await expect
      .poll(() =>
        page.evaluate(() => performance.getEntriesByName('wf2:contour-settle-end').length),
      )
      .toBeGreaterThan(settlesBeforeBlur);

    const afterBlurState = await page.evaluate((startMs) => {
      const ws = document.querySelector('[data-testid="wf2-workspace"]')!;
      const stage = document.querySelector('[data-testid="iso-contour-map-stage"]')!;
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="overlay-canvas"]')!;
      const settles = performance.getEntriesByName('wf2:contour-settle-end');
      const lastSettleStart = settles.at(-1)?.startTime ?? performance.now();
      return {
        settleLatencyMs: lastSettleStart - startMs,
        userSelect: window.getComputedStyle(ws).userSelect,
        stageWidth: Math.round(stage.getBoundingClientRect().width),
        canvasWidth: canvas.width,
      };
    }, blurStartMs);
    expect(afterBlurState.userSelect).not.toBe('none');
    expect(afterBlurState.settleLatencyMs).toBeLessThanOrEqual(250);
    expect(Math.abs(afterBlurState.canvasWidth - afterBlurState.stageWidth)).toBeLessThanOrEqual(2);

    // Moving mouse further after blur must not drag the rail
    await page.mouse.move(railBox!.x + 120, railBox!.y + railBox!.height / 2, { steps: 3 });
    expect(await getAriaValueNow(railHandle)).toBe(valueAtBlur);
    await page.mouse.up();

    guard.assertClean();
  });

  test('6. AC-5 Reset (double-click & Home), non-destructive cross-viewport persistence, corrupted storage, & Share URL', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);

    // --- Part A: Double-click & Home instant reset (<= 50 ms, polite live-region, no modal) ---
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    const railHandle = page.getByTestId('split-handle-rail');
    const dockHandle = page.getByTestId('split-handle-dock');
    const liveStatus = page.getByTestId('workspace-layout-status');
    await expect(liveStatus).toHaveAttribute('aria-live', 'polite');

    await resizeSplitterToTarget(page, railHandle, 'vertical', 1, 310);
    expect(await getAriaValueNow(railHandle)).toBe(310);

    // Measure DOM reset latency on double-click inside the browser
    const dblResetMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const el = document.querySelector('[data-testid="split-handle-rail"]')!;
          const start = performance.now();
          const obs = new MutationObserver(() => {
            if (el.getAttribute('aria-valuenow') === '244') {
              obs.disconnect();
              resolve(performance.now() - start);
            }
          });
          obs.observe(el, { attributes: true, attributeFilter: ['aria-valuenow'] });
          el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        }),
    );
    expect(dblResetMs).toBeLessThanOrEqual(50);
    expect(await getAriaValueNow(railHandle)).toBe(244);
    await expect(liveStatus).toContainText('Reset layer rail width to default.');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // Home key reset on Side dock
    await resizeSplitterToTarget(page, dockHandle, 'vertical', -1, 500);
    expect(await getAriaValueNow(dockHandle)).toBe(500);
    await dockHandle.focus();
    const homeResetMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const el = document.querySelector('[data-testid="split-handle-dock"]')!;
          const start = performance.now();
          const obs = new MutationObserver(() => {
            if (el.getAttribute('aria-valuenow') === '392') {
              obs.disconnect();
              resolve(performance.now() - start);
            }
          });
          obs.observe(el, { attributes: true, attributeFilter: ['aria-valuenow'] });
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }),
          );
        }),
    );
    expect(homeResetMs).toBeLessThanOrEqual(50);
    expect(await getAriaValueNow(dockHandle)).toBe(392);
    await expect(liveStatus).toContainText('Reset inspector width to default.');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // Real Playwright double-click and Home key check on Bottom dock too
    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    await expect(page.locator('.inspector-dock')).toHaveAttribute('data-dock', 'bottom');
    await resizeSplitterToTarget(page, dockHandle, 'horizontal', -1, 400);
    expect(await getAriaValueNow(dockHandle)).toBe(400);
    await dockHandle.dblclick();
    expect(await getAriaValueNow(dockHandle)).toBe(300);
    await expect(liveStatus).toContainText('Reset inspector height to default.');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    // --- Part B: Non-destructive persistence across 2560x1440 <-> 1280x800 (OD-1) ---
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    await page.evaluate((key) => window.localStorage.removeItem(key), STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    await resizeSplitterToTarget(page, page.getByTestId('split-handle-rail'), 'vertical', 1, 300);
    await resizeSplitterToTarget(page, page.getByTestId('split-handle-dock'), 'vertical', -1, 820);
    expect(await getAriaValueNow(page.getByTestId('split-handle-rail'))).toBe(300);
    expect(await getAriaValueNow(page.getByTestId('split-handle-dock'))).toBe(820);

    const savedBeforeReload = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    }, STORAGE_KEY);
    expect(savedBeforeReload?.railWidthPx).toBe(300);
    expect(savedBeforeReload?.sideDockWidthPx).toBe(820);

    // Reload at 2560x1440 -> persisted sizes restore exactly
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    expect(await getAriaValueNow(page.getByTestId('split-handle-rail'))).toBe(300);
    expect(await getAriaValueNow(page.getByTestId('split-handle-dock'))).toBe(820);

    // Resize viewport to 1280x800 -> live dock clamps keeping MapPane >= 400px, localStorage retains 820!
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect
      .poll(async () => getAriaValueNow(page.getByTestId('split-handle-dock')))
      .toBeLessThanOrEqual(580);

    const clampedMapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(clampedMapRect).not.toBeNull();
    expect(clampedMapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);

    const savedWhileClamped = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    }, STORAGE_KEY);
    expect(savedWhileClamped?.sideDockWidthPx).toBe(820);
    expect(savedWhileClamped?.railWidthPx).toBe(300);

    // Resize back to 2560x1440 -> restores 820px automatically!
    await page.setViewportSize({ width: 2560, height: 1440 });
    await expect
      .poll(async () => getAriaValueNow(page.getByTestId('split-handle-dock')))
      .toBe(820);
    expect(await getAriaValueNow(page.getByTestId('split-handle-rail'))).toBe(300);

    // --- Part C: Share view URL omits pane pixel sizes (OD-4) ---
    await page.getByRole('button', { name: 'Share view' }).click();
    const shareCode = page.locator('.wn-share-url-code');
    await expect(shareCode).toBeVisible();
    const shareUrlRaw = (await shareCode.textContent())?.trim() ?? '';
    expect(shareUrlRaw.length).toBeGreaterThan(0);

    const parsedShareUrl = new URL(shareUrlRaw);
    const shareKeys = Array.from(parsedShareUrl.searchParams.keys());
    expect(shareKeys.length).toBeGreaterThan(0);
    for (const key of shareKeys) {
      expect(
        ALLOWED_SHARE_PARAMS.has(key),
        `Share URL must omit pane sizing param "${key}" (url=${shareUrlRaw})`,
      ).toBe(true);
    }
    for (const forbidden of [
      'railWidthPx',
      'sideDockWidthPx',
      'bottomDockHeightPx',
      'railCollapsed',
      'rail',
      'dockWidth',
      'dockHeight',
      'width',
      'height',
    ]) {
      expect(parsedShareUrl.searchParams.has(forbidden)).toBe(false);
    }

    // --- Part D: Corrupted wf2_soaring_prefs_v1 recovers safely to defaults ---
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1) Invalid JSON
    await page.evaluate((key) => {
      window.localStorage.setItem(key, '{not-valid-json');
    }, STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    expect(await getAriaValueNow(page.getByTestId('split-handle-rail'))).toBe(244);
    expect(await getAriaValueNow(page.getByTestId('split-handle-dock'))).toBe(392);

    // 2) NaN / negative / invalid types
    await page.evaluate((key) => {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          polar: '18m',
          units: 'metric',
          theme: 'light',
          localPins: [],
          railWidthPx: -50,
          sideDockWidthPx: 'NaN',
          bottomDockHeightPx: -999,
          railCollapsed: 'definitely-not-a-bool',
        }),
      );
    }, STORAGE_KEY);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
    expect(await getAriaValueNow(page.getByTestId('split-handle-rail'))).toBe(244);
    expect(await getAriaValueNow(page.getByTestId('split-handle-dock'))).toBe(392);

    await page.getByRole('button', { name: 'Bottom', exact: true }).click();
    expect(await getAriaValueNow(page.getByTestId('split-handle-dock'))).toBe(300);

    guard.assertClean();
  });

  test('7. AC-6 Edge states: closing InspectorDock unmounts splitter, RBAC blocks Tab focus, mobile 390x844 hides handles & scrolls', async ({
    page,
  }) => {
    const guard = attachOfflineAndErrorGuards(page);

    // --- Closing InspectorDock unmounts dock splitter and expands MapPane ---
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    await expect(page.getByTestId('split-handle-dock')).toHaveCount(1);
    const mapBeforeClose = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(mapBeforeClose).not.toBeNull();

    await page.getByRole('button', { name: 'Close inspector' }).click();
    await expect(page.locator('.inspector-dock')).toHaveCount(0);
    await expect(page.getByTestId('split-handle-dock')).toHaveCount(0);

    const mapAfterClose = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
    expect(mapAfterClose).not.toBeNull();
    expect(mapAfterClose!.width).toBeGreaterThan(mapBeforeClose!.width + 300);

    // Reopen Inspector -> dock splitter remounts
    await page.getByRole('button', { name: /Inspector/ }).click();
    await expect(page.getByTestId('split-handle-dock')).toHaveCount(1);

    // --- RBAC overlay prevents Tab focus on splitters ---
    await page.goto('/?scenario=rbac', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.wf2-rbac-dialog')).toBeVisible();
    const workspace = page.getByTestId('wf2-workspace');
    await expect(workspace).toHaveAttribute('inert', '');
    await expect(workspace).toHaveAttribute('aria-hidden', 'true');
    await expect(page.getByTestId('split-handle-rail')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('split-handle-rail')).toHaveAttribute('tabindex', '-1');
    await expect(page.getByTestId('split-handle-dock')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('split-handle-dock')).toHaveAttribute('tabindex', '-1');

    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const focusCheck = await page.evaluate(() => {
        const active = document.activeElement;
        return {
          isSeparator: active?.getAttribute('role') === 'separator',
          insideWorkspace: active?.closest('[data-testid="wf2-workspace"]') !== null,
        };
      });
      expect(focusCheck.isSeparator, `Tab #${i + 1} must never focus a splitter during RBAC`).toBe(
        false,
      );
      expect(
        focusCheck.insideWorkspace,
        `Tab #${i + 1} must never enter inert workspace during RBAC`,
      ).toBe(false);
    }

    // --- Mobile 390x844 hides all split handles & preserves stacked vertical scroll ---
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);

    await expect(page.locator('[role="separator"]')).toHaveCount(0);
    await expect(page.getByTestId('layer-rail-collapse-btn')).toHaveCount(0);
    await expect(page.getByTestId('layer-rail-expand-btn')).toHaveCount(0);

    const [railRect, stageRect, scrubberRect, dockRect, scrollMetrics] = await Promise.all([
      getBoundingRect(page, '.wn-layer-rail'),
      getBoundingRect(page, '.wf2-map-stage'),
      getBoundingRect(page, '.wn-scrubber-bar'),
      getBoundingRect(page, '.inspector-dock'),
      page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      })),
    ]);

    expect(railRect).not.toBeNull();
    expect(stageRect).not.toBeNull();
    expect(scrubberRect).not.toBeNull();
    expect(dockRect).not.toBeNull();
    expect(stageRect!.top).toBeGreaterThanOrEqual(railRect!.bottom - 1);
    expect(dockRect!.top).toBeGreaterThanOrEqual(scrubberRect!.bottom - 1);
    expect(scrollMetrics.scrollWidth).toBeLessThanOrEqual(scrollMetrics.innerWidth + 1);
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.innerHeight);

    // Verify stacked vertical page scroll works
    const scrolledY = await page.evaluate(() => {
      window.scrollTo(0, 240);
      return window.scrollY;
    });
    expect(scrolledY).toBeGreaterThan(0);

    guard.assertClean();
  });

  const MATRIX_VIEWPORTS = [
    { name: '1025x800', width: 1025, height: 800, mode: 'desktop' as const },
    { name: '1280x800', width: 1280, height: 800, mode: 'desktop' as const },
    { name: '1440x900', width: 1440, height: 900, mode: 'desktop' as const },
    { name: '1920x1080', width: 1920, height: 1080, mode: 'desktop' as const },
    { name: '2560x1440', width: 2560, height: 1440, mode: 'desktop' as const },
    { name: '800x800-narrow', width: 800, height: 800, mode: 'narrow' as const },
    { name: '390x844-mobile', width: 390, height: 844, mode: 'mobile' as const },
  ];

  for (const vp of MATRIX_VIEWPORTS) {
    test(`8. AC-6 Viewport & Light/Dark theme matrix: ${vp.name}`, async ({ page }) => {
      const guard = attachOfflineAndErrorGuards(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await waitForAppReady(page);

      for (const theme of ['light', 'dark'] as const) {
        if (theme === 'dark') {
          await page.getByTestId('theme-toggle').click();
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await waitForCssTransitions(page);

        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(
          scrollWidth,
          `${vp.name} (${theme}): horizontal overflow detected (${scrollWidth} > ${vp.width})`,
        ).toBeLessThanOrEqual(vp.width + 1);

        if (vp.mode === 'mobile') {
          await expect(page.locator('[role="separator"]')).toHaveCount(0);
          const [railRect, stageRect, dockRect] = await Promise.all([
            getBoundingRect(page, '.wn-layer-rail'),
            getBoundingRect(page, '.wf2-map-stage'),
            getBoundingRect(page, '.inspector-dock'),
          ]);
          expect(railRect).not.toBeNull();
          expect(stageRect).not.toBeNull();
          expect(dockRect).not.toBeNull();
          expect(stageRect!.top).toBeGreaterThanOrEqual(railRect!.bottom - 1);
          expect(dockRect!.top).toBeGreaterThanOrEqual(stageRect!.bottom - 1);
        } else if (vp.mode === 'narrow') {
          await expect(page.getByTestId('wf2-workspace')).toHaveAttribute(
            'data-rail-collapsed',
            'true',
          );
          await expect(page.getByTestId('split-handle-rail')).toHaveCount(0);
          await expect(page.getByTestId('split-handle-dock')).toBeVisible();
          const mapRect = await getBoundingRect(page, '[data-testid="wf2-map-pane"]');
          expect(mapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
          await assertHudZeroOverlap(page, `${vp.name} (${theme})`, { includeExpandPill: true });
        } else {
          await expect(page.getByTestId('split-handle-rail')).toBeVisible();
          await expect(page.getByTestId('split-handle-dock')).toBeVisible();

          const activeSplitterToken = await page.evaluate(() =>
            window
              .getComputedStyle(document.documentElement)
              .getPropertyValue('--wf4-splitter-active')
              .trim()
              .toLowerCase(),
          );
          expect(activeSplitterToken).toBe(theme === 'dark' ? '#60a5fa' : '#1d4ed8');

          const [railRect, mapRect, dockRect] = await Promise.all([
            getBoundingRect(page, '.wn-layer-rail'),
            getBoundingRect(page, '[data-testid="wf2-map-pane"]'),
            getBoundingRect(page, '.inspector-dock'),
          ]);
          expect(railRect).not.toBeNull();
          expect(mapRect).not.toBeNull();
          expect(dockRect).not.toBeNull();
          expect(mapRect!.width).toBeGreaterThanOrEqual(MAP_MIN_WIDTH_PX - 1);
          expect(rectsOverlap(railRect!, mapRect!)).toBe(false);
          expect(rectsOverlap(mapRect!, dockRect!)).toBe(false);
          expect(rectsOverlap(railRect!, dockRect!)).toBe(false);

          await assertHudZeroOverlap(page, `${vp.name} (${theme})`, { includeExpandPill: false });
        }
      }

      guard.assertClean();
    });
  }
});
