// Deterministic visual regression snapshots for the real Snapleaf stylesheet.
// Usage:
//   node scripts/visual-regression.mjs           compare against baselines
//   node scripts/visual-regression.mjs --update  regenerate baselines
import { _electron as electron } from 'playwright-core';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = path.join(root, 'tests', 'visual', 'fixture.html');
const mainScript = path.join(root, 'scripts', 'visual-main.cjs');
const baselineDir = path.join(root, 'tests', 'visual', 'baselines');
const outputDir = path.join(root, 'analysis', 'visual');
const update = process.argv.includes('--update');
const surfaces = ['overlay', 'ocr', 'recording', 'editor', 'settings', 'live-annotation'];
const WIDTH = 960;
const HEIGHT = 640;
const CHANNEL_TOLERANCE = 32;
const MAX_DIFF_RATIO = 0.03;

fs.mkdirSync(baselineDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const childEnv = { ...process.env, SNAPLEAF_VISUAL_FIXTURE: fixturePath };
delete childEnv.ELECTRON_RUN_AS_NODE;

async function compareImages(app, baselinePath, currentPath) {
  return app.evaluate(
    ({ nativeImage }, { baseline, current, tolerance }) => {
      const left = nativeImage.createFromPath(baseline);
      const right = nativeImage.createFromPath(current);
      if (left.isEmpty() || right.isEmpty()) {
        return { error: 'image could not be decoded' };
      }
      const aSize = left.getSize();
      const bSize = right.getSize();
      if (aSize.width !== bSize.width || aSize.height !== bSize.height) {
        return {
          error: `size changed: ${aSize.width}x${aSize.height} -> ${bSize.width}x${bSize.height}`
        };
      }
      const a = left.toBitmap();
      const b = right.toBitmap();
      let diffPixels = 0;
      let maxDelta = 0;
      const totalPixels = aSize.width * aSize.height;
      for (let index = 0; index < a.length; index += 4) {
        const delta = Math.max(
          Math.abs(a[index] - b[index]),
          Math.abs(a[index + 1] - b[index + 1]),
          Math.abs(a[index + 2] - b[index + 2])
        );
        if (delta > maxDelta) maxDelta = delta;
        if (delta > tolerance) diffPixels += 1;
      }
      return {
        width: aSize.width,
        height: aSize.height,
        diffPixels,
        totalPixels,
        ratio: totalPixels ? diffPixels / totalPixels : 0,
        maxDelta
      };
    },
    { baseline: baselinePath, current: currentPath, tolerance: CHANNEL_TOLERANCE }
  );
}

const app = await electron.launch({
  executablePath: electronPath,
  args: [mainScript],
  env: childEnv
});

let failed = 0;
try {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  for (const surface of surfaces) {
    const url = `${pathToFileURL(fixturePath).href}?surface=${encodeURIComponent(surface)}`;
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await delay(120);
    const currentPath = path.join(outputDir, `${surface}.png`);
    const baselinePath = path.join(baselineDir, `${surface}.png`);
    await page.screenshot({ path: currentPath });
    if (update) {
      fs.copyFileSync(currentPath, baselinePath);
      console.log(`VISUAL_UPDATED ${surface}`);
      continue;
    }
    if (!fs.existsSync(baselinePath)) {
      console.error(`VISUAL_MISSING_BASELINE ${surface} (${baselinePath})`);
      failed += 1;
      continue;
    }
    const result = await compareImages(app, baselinePath, currentPath);
    if (result.error) {
      console.error(`VISUAL_FAIL ${surface}: ${result.error}`);
      failed += 1;
      continue;
    }
    const changed = result.ratio > MAX_DIFF_RATIO;
    console.log(
      `VISUAL_${changed ? 'FAIL' : 'OK'} ${surface} ${result.width}x${result.height} ` +
        `diff=${result.diffPixels}/${result.totalPixels} (${(result.ratio * 100).toFixed(3)}%) ` +
        `maxDelta=${result.maxDelta}`
    );
    if (changed) failed += 1;
  }
} finally {
  await app.close();
}

if (update) {
  console.log(`VISUAL_BASELINES_UPDATED ${surfaces.length}`);
  process.exit(0);
}
if (failed > 0) {
  console.error(`VISUAL_FAILED ${failed} of ${surfaces.length} surfaces`);
  process.exit(1);
}
console.log(`VISUAL_PASSED ${surfaces.length} surfaces`);
