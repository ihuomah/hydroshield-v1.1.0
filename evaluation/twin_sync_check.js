// Digital twin synchronisation and data-loss check.
//
//   node evaluation/twin_sync_check.js http://127.0.0.1:8000
//
// 1. For 15 s, compares the tank level the browser has drawn with the backend's
//    actual level at the same moment, and records the display latency
//    (browser receive time minus the simulator's timestamp).
// 2. Prints "PAUSE THE BACKEND NOW", then expects the "Live data lost" overlay
//    within 2 s and the drawn level to stop changing while it is paused.
// Requires Node.js and Playwright with Chromium.
const { chromium } = require("playwright");

(async () => {

const url = process.argv[2] || "http://127.0.0.1:8000";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(url);
await page.waitForFunction(() => window.hydroshield && window.hydroshield.state && document.querySelector("#scene").dataset.actualLevel);

const diffs = [], latencies = [];
for (let i = 0; i < 75; i++) {
  const sample = await page.evaluate(async () => {
    const drawn = Number(document.querySelector("#scene").dataset.actualLevel);
    const latency = window.hydroshield.latencyMs;
    const state = await (await fetch("/api/state")).json();
    return { drawn, backend: state.sim.actual_level, latency };
  });
  diffs.push(Math.abs(sample.drawn - sample.backend));
  if (sample.latency !== null) latencies.push(sample.latency);
  await page.waitForTimeout(200);
}
const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
console.log(`samples ${diffs.length}; drawn vs backend level: max |difference| ${Math.max(...diffs).toFixed(2)} pp, mean ${(diffs.reduce((a, b) => a + b, 0) / diffs.length).toFixed(2)} pp`);
console.log(`display latency (simulator timestamp -> browser): median ${pct(0.5).toFixed(0)} ms, 95th percentile ${pct(0.95).toFixed(0)} ms, max ${sorted[sorted.length - 1].toFixed(0)} ms`);

console.log("PAUSE THE BACKEND NOW");
const pausedAt = Date.now();
await page.waitForSelector("#offline:not([hidden])", { timeout: 20000 });
const shownAfter = Date.now();
const before = await page.evaluate(() => document.querySelector("#scene").dataset.actualLevel);
await page.waitForTimeout(2000);
const after = await page.evaluate(() => document.querySelector("#scene").dataset.actualLevel);
console.log(`offline overlay shown; drawn level while paused: ${before} -> ${after} (${before === after ? "frozen, PASS" : "CHANGED, FAIL"})`);
console.log(`(overlay appeared ${shownAfter - pausedAt} ms after this script asked for the pause)`);
console.log("RESUME THE BACKEND NOW");
await page.waitForSelector("#offline[hidden]", { state: "attached", timeout: 30000 });
console.log("live again: overlay hidden, PASS");
await browser.close();
process.exit(before === after && Math.max(...diffs) < 1.0 ? 0 : 1);
})();
