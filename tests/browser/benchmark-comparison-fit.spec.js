import { expect } from '@playwright/test';

import { test } from '#tests/helpers/browser-benchmarks.js';

// Observe rendered axes instead of exposing chart internals just for tests.
test('Fit DPS uses visible curves, retains its range, and all reset paths restore both axes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.matches('[data-bc-canvas]')) window.comparisonAxes = { dps: [], time: [] };

      return clear.apply(this, args);
    };

    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
      if (this.canvas.matches('[data-bc-canvas]')) {
        if (/^(?:0|[\d.]+k)$/.test(text)) window.comparisonAxes.dps.push(parseFloat(text) * 1000);

        if (y > this.canvas.getBoundingClientRect().height - 32) window.comparisonAxes.time.push(text);
      }

      return fill.call(this, text, x, y, ...args);
    };
  });
  await page.route('**/benchmarks/comparison/execute.ts*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        window.comparisonExecutions = 0;
        export function createComparisonExecutor() {
          return {
            loadAlliedPlayerCount: async () => 0,
            execute: async () => {
              const [dps, durationMs] = [[41000, 10000], [41500, 8000], [1000, 2000]][window.comparisonExecutions++];
              return {
                durationMs, dps, targetDied: true, warnings: [],
                damage: Array.from({length: durationMs / 250 + 1}, (_, i) => ({t: i * 250, v: dps * i / 4}))
              };
            },
            dispose() {}
          };
        }
      `
    })
  );
  await page.goto('/benchmarks.html');
  await expect(page.locator('[data-benchmark-dashboard]')).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Simulate comparison', exact: true }).click();
  const fit = page.getByRole('button', { name: 'Fit DPS', exact: true });
  const reset = page.getByRole('button', { name: 'Reset zoom', exact: true });
  await expect(fit).toBeDisabled();
  await expect(reset).toBeDisabled();
  await page.locator('[data-bc-profession]').selectOption('elementalist');
  for (let i = 0; i < 3; i++) await page.locator('[data-bc-pick]:enabled').nth(i).click();
  await page.locator('[data-bc-run]').click();
  await expect(page.locator('[data-bc-run]')).toHaveText('Run again');
  await expect(fit).toBeEnabled();
  const canvas = page.locator('[data-bc-canvas]');
  const axes = () => page.evaluate(() => window.comparisonAxes);
  const original = await axes();
  const finals = await page.locator('[data-bc-final]').allTextContents();
  const drag = async (from, to) => {
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    const x = (fraction) => box.x + 58 + (box.width - 78) * fraction;
    await page.mouse.move(x(from), box.y + 100);
    await page.mouse.down();
    await page.mouse.move(x(to), box.y + 100, { steps: 10 });
    await page.mouse.up();
  };

  // A vertical-only fit enables reset without changing the timeline or pinned values.
  await canvas.click({ position: { x: 250, y: 100 } });
  const pinned = await page.locator('[data-bc-readout]').textContent();
  await fit.focus();
  await fit.press('Enter');
  await expect(reset).toBeEnabled();
  expect((await axes()).time).toEqual(original.time);
  expect((await axes()).dps).not.toEqual(original.dps);
  await expect(page.locator('[data-bc-readout]')).toHaveText(pinned);
  await reset.click();
  expect(await axes()).toEqual(original);
  await expect(reset).toBeDisabled();

  // The low-DPS run has ended: neither its last value nor an invented zero may enter the fit.
  await drag(0.3, 0.7);
  await fit.click();
  const fitted = await axes();
  expect(fitted.dps[0]).toBeCloseTo(40975);
  expect(fitted.dps.at(-1)).toBeCloseTo(41525);
  expect(new Set(fitted.dps).size).toBe(5);
  await canvas.hover({ position: { x: 300, y: 100 } });
  await drag(0.25, 0.75);
  expect((await axes()).dps).toEqual(fitted.dps);

  // Hiding a curve leaves the fitted scale fixed; fitting again excludes it and supports flat curves.
  await page.locator('[data-bc-visible]').nth(1).click();
  expect((await axes()).dps).toEqual(fitted.dps);
  await fit.click();
  const flat = (await axes()).dps;
  expect(flat[0]).toBeCloseTo(40999);
  expect(flat.at(-1)).toBeCloseTo(41001);
  expect(new Set(flat).size).toBe(5);
  await page.locator('[data-bc-visible]').nth(1).click();

  for (const method of ['button', 'double-click', 'escape']) {
    if (method === 'button') await reset.click();
    else if (method === 'double-click') await canvas.dblclick({ position: { x: 250, y: 100 } });
    else await canvas.press('Escape');

    expect(await axes()).toEqual(original);
    await expect(reset).toBeDisabled();

    if (method !== 'escape') {
      await drag(0.3, 0.7);
      await fit.click();
    }
  }

  // A sub-sample window must still contain the clipped curve and have a finite, padded range.
  await drag(0.305, 0.315);
  await fit.click();
  const narrow = (await axes()).dps;
  expect(narrow[0]).toBeGreaterThan(38000);
  expect(narrow[0]).toBeLessThan(41000);
  expect(narrow.at(-1)).toBeGreaterThan(41500);
  expect(narrow.every(Number.isFinite)).toBe(true);
  await reset.click();

  // No overlapping visible data disables Fit DPS, without preventing recovery through Reset zoom.
  await drag(0.9, 1);
  await page.locator('[data-bc-visible]').nth(0).click();
  await expect(fit).toBeDisabled();
  await expect(reset).toBeEnabled();
  await page.locator('[data-bc-visible]').nth(1).click();
  await page.locator('[data-bc-visible]').nth(2).click();
  await expect(fit).toBeDisabled();
  await reset.click();
  await expect(reset).toBeDisabled();
  expect(await page.locator('[data-bc-final]').allTextContents()).toEqual(finals);
  expect(await page.evaluate(() => window.comparisonExecutions)).toBe(3);
});
