import { readFileSync } from 'node:fs';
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

  // The downloaded validation artifact contains detections from the official
  // PyTorch inference script on the exact same source image and ONNX weights.
  // Compare every browser box against that reference, not just total counts.
  const reference = ['str', 'spa', 'obj'].flatMap(name =>
    JSON.parse(readFileSync(`dfine-validation/${name}.json`, 'utf8')),
  );
  expect(results.rawDetections).toHaveLength(reference.length);
  const expectedByClass = new Map();
  for (const detection of reference) {
    const group = expectedByClass.get(detection.category_id) ?? [];
    group.push({ ...detection, matched: false });
    expectedByClass.set(detection.category_id, group);
  }
  let maxBoxError = 0;
  let maxScoreError = 0;
  let worstMatch = null;
  for (const actual of results.rawDetections) {
    const candidates = (expectedByClass.get(actual.category_id) ?? [])
      .filter(expected => !expected.matched && Math.abs(actual.score - expected.score) < 0.00015);
    expect(candidates.length, `no official reference match for class ${actual.category_id}, score ${actual.score}`).toBeGreaterThan(0);
    candidates.sort((a, b) => {
      const distance = item => item.bbox.reduce((sum, value, index) => sum + Math.abs(value - actual.bbox[index]), 0);
      return distance(a) - distance(b);
    });
    const expected = candidates[0];
    expected.matched = true;
    const scoreError = Math.abs(actual.score - expected.score);
    maxScoreError = Math.max(maxScoreError, scoreError);
    for (let coordinate = 0; coordinate < 4; coordinate++) {
      const error = Math.abs(actual.bbox[coordinate] - expected.bbox[coordinate]);
      if (error > maxBoxError) {
        maxBoxError = error;
        worstMatch = {
          category_id: actual.category_id,
          actual: actual.bbox,
          expected: expected.bbox,
          coordinate,
        };
      }
    }
  }
  console.log('[D-FINE parity]', JSON.stringify({ maxBoxError, maxScoreError, worstMatch }));
  expect(maxBoxError).toBeLessThan(2.0);
  expect(maxScoreError).toBeLessThan(0.00015);
  expect(pageErrors).toEqual([]);
});
