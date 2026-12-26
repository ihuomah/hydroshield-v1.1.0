// Digital-twin visual check: for each state, the frame rate, overlapping labels and the derived plant state.
//
//   node evaluation/twin_visual_check.js http://127.0.0.1:8000
//
// Resets the lab in each configuration. Do not run during an active demonstration.
// Requires Node.js and Playwright with Chromium.
const { chromium } = require("playwright");
const url = process.argv[2] || "http://127.0.0.1:8000/";
const post = (p, path, body = {}) => p.evaluate(([a, b]) => fetch(a, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
async function overlaps(page) {
  return page.evaluate(() => {
    const boxes = [...document.querySelectorAll("#scene text, #network text")]
      .filter((t) => t.textContent.trim() && getComputedStyle(t).opacity !== "0")
      .map((t) => ({ text: t.textContent.trim(), r: t.getBoundingClientRect() }));
    const hits = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].r, b = boxes[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 2 && h > 2) hits.push(`${boxes[i].text} <> ${boxes[j].text}`);
    }
    return { labels: boxes.length, hits };
  });
}
async function fps(page) {
  return page.evaluate(() => new Promise((done) => { let n = 0; const t0 = performance.now();
    const tick = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else done(n / 3); }; requestAnimationFrame(tick); }));
}
(async () => {
  const browser = await chromium.launch();
  for (const [w, h] of [[1920, 1080], [1280, 720]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    await page.goto(url);
    await fps(page);              // warm-up: the first seconds after load include parsing and first layout
    for (const [mode, wait] of [["full", 0], ["unprotected", 22000], ["verifier", 9000], ["full", 9000]]) {
      await post(page, "/api/reset", { mode }); await page.waitForTimeout(5000);
      if (wait) { await post(page, "/api/attack"); await page.waitForTimeout(wait); }
      const o = await overlaps(page); const f = await fps(page);
      const state = await page.evaluate(() => document.querySelector(".scene-panel").dataset.state);
      console.log(`${w}x${h} ${mode}${wait ? "+attack" : ""}: state=${state} fps=${f.toFixed(0)} labels=${o.labels} overlaps=${o.hits.length ? o.hits.join(" | ") : "none"}`);
    }
    await page.close();
  }
  await browser.close();
})();
