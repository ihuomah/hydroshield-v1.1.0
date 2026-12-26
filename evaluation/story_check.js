// End-to-end scenario and visual consistency checks.
//
//   node evaluation/story_check.js [url] [screenshot-dir]
//
// Exercises five scenarios. Every 200 ms, it samples both the backend state the page has
// received and what the page has actually drawn (published on the #scene element), and checks:
//
//   truth    drawn water level, inflow jet, pump, overflow, pool and downstream supply agree
//            with the simulation (after a short grace period for animations to start or stop)
//   story    captions follow the expected state sequence
//   outcome  overflow, safety shutdown, supply interruption and restoration happen, or do not,
//            exactly as the scenario requires
//
// Exit code 0 only if every scenario passes. Needs Node.js and Playwright with Chromium.
const { chromium } = require("playwright");

const GRACE_S = { jet: 1.2, pump: 2.5, instant: 0.4, overflow: 1.0 };
const SAMPLE_MS = 200;

class Checker {
  constructor(name) {
    this.name = name;
    this.since = {};
    this.last = {};
    this.problems = [];
    this.captions = [];
    this.samples = 0;
    this.seen = { inletChanges: 0, pumpChanges: 0, supplyOff: false, overflowDrawn: false, maxDivergence: 0, maxFrameGap: 0, frozen: 0 };
    this.lastSpill = null;
  }

  held(key, value, t) {
    if (this.last[key] !== value) {
      if (this.last[key] !== undefined && key === "inlet") this.seen.inletChanges += 1;
      if (this.last[key] !== undefined && key === "pump") this.seen.pumpChanges += 1;
      this.last[key] = value;
      this.since[key] = t;
    }
    return t - this.since[key];
  }

  check(x) {
    const { t, drawn } = x;
    const sim = x.drawnSim;        // compare each frame with the state that frame drew from
    if (this.t0 === undefined) this.t0 = t;
    this.samples += 1;
    this.seen.maxFrameGap = Math.max(this.seen.maxFrameGap, x.frameAge);
    if (x.frozen) { this.seen.frozen += 1; return; }    // data stale: the twin freezes by design
    const fail = (message) => {
      if (this.problems.length < 25) this.problems.push(`+${(t - this.t0).toFixed(1)}s ${message}`);
    };
    if (this.captions[this.captions.length - 1] !== x.caption) this.captions.push(x.caption);

    if (Math.abs(drawn.level - sim.actual_level) > 1.0) fail(`drawn level ${drawn.level} vs simulated ${sim.actual_level}`);

    const inlet = this.held("inlet", sim.inlet_open, t);
    if (inlet > GRACE_S.jet && drawn.jet !== (sim.inlet_open ? "landed" : "off")) {
      fail(`inlet ${sim.inlet_open ? "open" : "closed"} for ${inlet.toFixed(1)} s but the jet is drawn "${drawn.jet}"`);
    }
    if (inlet > GRACE_S.instant && drawn.inflowPipe !== (sim.q_in > 0 ? "flowing" : "still")) fail(`inlet pipe drawn ${drawn.inflowPipe}`);

    const pump = this.held("pump", sim.pump_on, t);
    if (pump > GRACE_S.pump && drawn.pump !== (sim.pump_on ? "turning" : "still")) {
      fail(`pump ${sim.pump_on ? "on" : "off"} for ${pump.toFixed(1)} s but drawn "${drawn.pump}"`);
    }
    if (pump > GRACE_S.instant && drawn.outflowPipe !== (sim.q_out > 0 ? "flowing" : "still")) fail(`outlet pipe drawn ${drawn.outflowPipe}`);

    const inService = sim.supply.in_service;
    const supply = this.held("supply", inService, t);
    if (!inService) this.seen.supplyOff = true;
    if (supply > GRACE_S.instant) {
      if (drawn.supply !== (inService ? "on" : "off")) fail(`supply ${inService ? "in service" : "interrupted"} but drawn "${drawn.supply}"`);
      if ((x.hudSupply === "Interrupted") === inService) fail(`supply readout says "${x.hudSupply}"`);
    }

    const spilling = this.lastSpill !== null && sim.spilled_litres > this.lastSpill;
    this.lastSpill = sim.spilled_litres;
    const spill = this.held("spill", spilling, t);
    if (drawn.overflow === "on") this.seen.overflowDrawn = true;
    if (spill > GRACE_S.overflow && drawn.overflow !== (spilling ? "on" : "off")) fail(`spilling=${spilling} but overflow drawn "${drawn.overflow}"`);
    const pool = this.held("pool", sim.spilled_litres > 0, t);
    if (pool > GRACE_S.instant && drawn.pool !== (sim.spilled_litres > 0 ? "on" : "off")) fail(`pool drawn "${drawn.pool}" with ${sim.spilled_litres} L spilled`);

    if (x.reported !== null) this.seen.maxDivergence = Math.max(this.seen.maxDivergence, Math.abs(x.reported - sim.actual_level));
  }

  expectBeats(beats) {
    let from = 0;
    for (const beat of beats) {
      const at = this.captions.indexOf(beat, from);
      if (at < 0) {
        this.problems.push(`caption "${beat}" not shown (in order); captions were: ${this.captions.join(" -> ")}`);
        return;
      }
      from = at + 1;
    }
  }

  expectNever(captions) {
    for (const caption of captions) if (this.captions.includes(caption)) this.problems.push(`caption "${caption}" should not appear`);
  }

  expect(condition, message) {
    if (!condition) this.problems.push(message);
  }
}

async function main() {
  const url = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
  const shots = process.argv[3];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(url + "/");
  await page.waitForFunction(() => window.hydroshield && window.hydroshield.state && document.querySelector("#scene").dataset.jet);

  const api = (path, body = {}) => page.evaluate(([p, b]) => fetch(p, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  const read = () => page.evaluate(() => {
    const s = window.hydroshield.state, d = document.querySelector("#scene").dataset;
    const text = (id) => document.getElementById(id).textContent;
    const drawnFrom = window.hydroshield.drawn || { sim: s.sim, at: performance.now(), stale: false };
    return {
      t: performance.now() / 1000, sim: s.sim, op: s.operator, guard: s.guard,
      drawnSim: drawnFrom.sim, frameAge: (performance.now() - drawnFrom.at) / 1000, frozen: drawnFrom.stale,
      reported: s.operator.connected ? s.operator.level_reported / 10 : null,
      drawn: { level: Number(d.actualLevel), jet: d.jet, pump: d.pump, overflow: d.overflow, pool: d.pool, supply: d.supply,
               inflowPipe: d.inflowPipe, outflowPipe: d.outflowPipe },
      caption: text("cap-title"), hudSupply: text("hud-supply"),
    };
  });
  const run = async (checker, seconds, until = null) => {
    const end = Date.now() + seconds * 1000;
    let x;
    while (Date.now() < end) {
      x = await read();
      checker.check(x);
      if (until && until(x)) break;
      await page.waitForTimeout(SAMPLE_MS);
    }
    return x;
  };
  const shot = async (name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
  const start = async (mode) => {
    const reset = await api("/api/reset", { mode });
    if (!reset.ok) throw new Error(`reset failed: ${JSON.stringify(reset)}`);
    await page.waitForTimeout(5000);       // one full Verifier window after the reset
  };
  const results = [];

  // 1. Normal service: water in, regulated, water out to the downstream demand.
  {
    const c = new Checker("1. Normal service (protected facility, no attack)");
    await start("full");
    await run(c, 18);
    await shot("story-1-normal-service");
    c.expectBeats(["Normal Operation"]);
    c.expectNever(["Tank Overflowing", "Supply Interrupted", "Attack Detected", "Safety Shutdown"]);
    c.expect(c.seen.inletChanges >= 1, "the inlet valve never changed state, so the jet starting or stopping was not exercised");
    c.expect(!c.seen.supplyOff, "downstream supply was interrupted during normal service");
    results.push(c);
  }

  // 2. Legitimate operator control: stop and restart the pump from the facility itself.
  {
    const c = new Checker("2. Operator stops and restarts the outlet pump (through Guard)");
    await start("full");
    await page.focus('[data-id="pump"]');
    await page.keyboard.press("Enter");
    await page.click('#popover button[data-a="2"][data-b="0"]');
    let x = await run(c, 8, (y) => !y.sim.supply.in_service && y.drawn.pump === "still");
    await shot("story-2-operator-stopped-pump");
    c.expect(!x.sim.pump_on && !x.sim.supply.in_service, "stopping the pump did not interrupt the downstream supply");
    await run(c, 3);
    await page.focus('[data-id="pump"]');
    await page.keyboard.press("Enter");
    await page.click('#popover button[data-a="2"][data-b="1"]');
    x = await run(c, 8, (y) => y.sim.supply.in_service && y.drawn.pump === "turning");
    await run(c, 1.5);
    c.expect(x.sim.pump_on && x.sim.supply.in_service, "restarting the pump did not restore supply");
    c.expectBeats(["Normal Operation", "Supply Interrupted", "Supply Restored"]);
    results.push(c);
  }

  // 3. Prevention: the attack is blocked and the facility keeps working.
  {
    const c = new Checker("3. Attack against the protected facility");
    await start("full");
    await api("/api/attack");
    const x = await run(c, 14);
    await shot("story-3-attack-blocked");
    c.expectBeats(["Normal Operation", "Attack Blocked"]);
    c.expectNever(["Tank Overflowing", "Readings Falsified", "Supply Interrupted", "Attack Detected", "Safety Shutdown"]);
    c.expect((x.guard.counts || {}).deny === 3, `Guard rejected ${(x.guard.counts || {}).deny} commands, expected 3`);
    c.expect(!c.seen.supplyOff, "downstream supply was interrupted although the attack was blocked");
    c.expect(x.sim.spilled_litres === 0, "water was spilled");
    results.push(c);
  }

  // Detection and controlled recovery.
  {
    const c = new Checker("4. Attack with detection only (lab), then an authorised reset");
    await start("verifier");
    await api("/api/attack");
    await run(c, 25, (y) => y.op.interlock_state === 1 && !y.sim.pump_on && !y.sim.inlet_open);
    await run(c, 2);
    await shot("story-4-safety-shutdown");
    c.expect(c.seen.supplyOff, "the safety shutdown did not show the downstream supply interruption");
    let granted = false;
    const until = Date.now() + 40000;
    while (!granted && Date.now() < until) {
      await page.keyboard.press("i");             // operator interlock reset, through Guard
      const x = await run(c, 3);
      granted = x.op.interlock_state === 0;
    }
    c.expect(granted, "the authorised reset was never granted");
    await run(c, 10, (y) => y.caption === "Supply Restored");
    await shot("story-4-supply-restored");
    const x = await run(c, 20, (y) => y.caption === "Normal Operation");
    await run(c, 1);
    c.expectBeats(["Attack Detected", "Safety Shutdown", "Reset Granted", "Supply Restored", "Normal Operation"]);
    c.expectNever(["Tank Overflowing"]);
    c.expect(x.sim.supply.in_service, "supply did not return after the reset");
    c.expect(x.sim.spilled_litres === 0, "water was spilled");
    results.push(c);
  }

  // No defences: falsified reading, overflow and service interruption.
  {
    const c = new Checker("5. Attack with no defences (lab)");
    await start("unprotected");
    await api("/api/attack");
    await run(c, 4);
    await shot("story-5-readings-falsified");
    const x = await run(c, 40, (y) => y.sim.spilled_litres > 800);
    await run(c, 2);
    await shot("story-5-overflow");
    c.expectBeats(["Readings Falsified", "Tank Overflowing"]);
    c.expect(c.seen.overflowDrawn, "the overflow was never drawn");
    c.expect(c.seen.supplyOff, "the supply interruption (the attacker stopped the pump) was not shown");
    c.expect(c.seen.maxDivergence > 30, `the operator's level and the real level diverged by only ${c.seen.maxDivergence.toFixed(1)} points`);
    c.expect(x.sim.spilled_litres > 0, "no water was spilled");
    results.push(c);
  }

  await api("/api/reset", { mode: "full" });
  await browser.close();

  let ok = errors.length === 0;
  for (const c of results) {
    const pass = c.problems.length === 0;
    ok = ok && pass;
    console.log(`${pass ? "PASS" : "FAIL"}  ${c.name}`);
    console.log(`      ${c.samples} samples; captions: ${c.captions.join(" -> ")}`);
    console.log(`      inlet changes ${c.seen.inletChanges}, pump changes ${c.seen.pumpChanges}, supply interrupted: ${c.seen.supplyOff ? "yes" : "no"},`
      + ` overflow drawn: ${c.seen.overflowDrawn ? "yes" : "no"}, largest operator-vs-real gap ${c.seen.maxDivergence.toFixed(1)} pp,`
      + ` longest gap between frames ${c.seen.maxFrameGap.toFixed(2)} s, samples while frozen (stale data) ${c.seen.frozen}`);
    for (const problem of c.problems) console.log(`      problem: ${problem}`);
  }
  console.log(errors.length ? `page errors: ${errors.join("; ")}` : "page errors: none");
  console.log(ok ? "STORY CHECK PASSED" : "STORY CHECK FAILED");
  process.exit(ok ? 0 : 1);
}

main().catch((error) => { console.error(error); process.exit(2); });
