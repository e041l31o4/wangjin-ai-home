import { test, expect } from '@playwright/test';

test('all three D-FINE ONNX models load and execute in browser WASM', async ({ page }) => {
  test.setTimeout(10 * 60 * 1000);
  page.on('console', message => console.log('[browser]', message.text()));
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:4173/wangjin-ai-home/dfine-smoke.html');
  await page.waitForFunction(() => typeof window.runDfineSmoke === 'function');
  const results = await page.evaluate(() => window.runDfineSmoke());
  expect(results).toHaveLength(3);
  for (const result of results) {
    expect(result.labels).toBeGreaterThan(0);
    expect(result.boxes).toBeGreaterThan(0);
    expect(result.scores).toBeGreaterThan(0);
  }
  expect(pageErrors).toEqual([]);
});
