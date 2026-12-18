import { test, expect } from '@playwright/test';

test('all three D-FINE ONNX models load and execute in browser WASM', async ({ page }) => {
  test.setTimeout(12 * 60 * 1000);
  const pageErrors = [];
  const failedRequests = [];
  const badResponses = [];
  page.on('console', message => console.log('[browser console]', message.type(), message.text()));
  page.on('pageerror', error => {
    pageErrors.push(error.stack || error.message);
    console.log('[browser pageerror]', error.stack || error.message);
  });
  page.on('requestfailed', request => {
    failedRequests.push({ url: request.url(), error: request.failure()?.errorText });
    console.log('[browser requestfailed]', request.url(), request.failure()?.errorText);
  });
  page.on('response', response => {
    if (response.status() >= 400) {
      badResponses.push({ url: response.url(), status: response.status() });
      console.log('[browser bad response]', response.status(), response.url());
    }
  });
  await page.route('**/dfine-validation-example.png', route =>
    route.fulfill({ path: '/tmp/dfine-validation-example.png', contentType: 'image/png' }),
  );
  await page.goto('http://127.0.0.1:4173/dfine-smoke.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const ready = await page.evaluate(() => ({
    runType: typeof window.runDfineSmoke,
    body: document.body.innerText,
    scripts: Array.from(document.scripts).map(script => script.src),
    baseURI: document.baseURI,
  }));
  console.log('[browser diagnostics]', JSON.stringify({ ready, pageErrors, failedRequests, badResponses }));
  expect(ready.runType, JSON.stringify({ ready, pageErrors, failedRequests, badResponses }, null, 2)).toBe('function');
  const results = await page.evaluate(() => window.runDfineSmoke());
  expect(results.models).toBe(3);
  expect(results.worker).toBe('dedicated-module-worker');
  expect(results.detections).toBeGreaterThan(0);
  expect(results.wallDetections).toBeGreaterThan(0);
  expect(results.roomDetections).toBeGreaterThan(0);
  expect(results.wallSegments).toBeGreaterThan(0);
  expect(results.closedRoomPolygons).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});
