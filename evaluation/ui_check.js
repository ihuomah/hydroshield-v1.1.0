// Presentation Mode interaction check: popovers, configuration changes, the guided story,
// the attack summary, the recorded replay and the engineer timeline's clock times.
//
//   node evaluation/ui_check.js [url] [screenshot-dir]
//
// Exercises browser controls and the lab API.
// Resets the lab repeatedly. Exit code 0 indicates that all checks passed.
// Needs Node.js and Playwright with Chromium.
const { chromium } = require("playwright");

const COMPONENTS = ["reservoir", "inlet_valve", "pump", "level_sensor", "flow_in", "flow_out", "plc", "guard", "verifier",
  "hmi", "attacker", "downstream", "source"];
const MODES = ["full", "verifier", "unprotected"];

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

async function main() {
  const url = (process.argv[2] || "http://127.0.0.1:8000").replace(/\/$/, "");
  const shots = process.argv[3];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const posts = [];
  page.on("request", (request) => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  await page.goto(url + "/?view=demo");
  await page.waitForFunction(() => window.hydroshield && window.hydroshield.state);

  const api = (path, body = {}) => page.evaluate(([p, b]) => fetch(p, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  const state = () => page.evaluate(() => window.hydroshield.state);
  const text = (selector) => page.evaluate((s) => { const n = document.querySelector(s); return n ? n.textContent.trim() : null; }, selector);
  const visible = (selector) => page.evaluate((s) => { const n = document.querySelector(s); return Boolean(n && !n.hidden && n.offsetParent !== null); }, selector);
  const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
  const chooseMode = async (mode) => {
    await page.click("#config");
    await page.click(`#config-menu button[data-mode="${mode}"]`);
    await page.waitForFunction((m) => window.hydroshield.state.mode === m && window.hydroshield.state.run === window.hydroshield.run,
      mode, { timeout: 10000 });
    await page.waitForTimeout(600);
  };
  const popover = async (id) => {
    await page.focus(`[data-id="${id}"]`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    return page.evaluate(() => {
      const box = document.querySelector("#popover");
      return { title: box.querySelector("h3").textContent, desc: box.querySelector(".pop-desc").textContent,
        status: (box.querySelector(".pop-status") || {}).textContent || "", facts: [...box.querySelectorAll(".pop-facts dt")].map((n) => n.textContent),
        values: [...box.querySelectorAll(".pop-facts dd")].map((n) => n.textContent), buttons: [...box.querySelectorAll(".pop-actions button")].map((n) => n.textContent) };
    });
  };
  const story = async () => ({ text: await text("#story-text"), button: await text("#story-next"),
    dots: await page.evaluate(() => document.querySelectorAll("#story .dot.on").length) });
  const runAttack = async (mode, until_) => {
    await chooseMode(mode);
    await page.waitForTimeout(5000);
    await page.click("#story-next");                 // Show attacker
    await page.click("#story-next");                 // Launch attack
    await page.waitForFunction(until_, null, { timeout: 60000 });
    await page.waitForFunction(() => document.querySelector("#story-next").textContent === "What Happened", null, { timeout: 30000 });
  };

  // 1. Every component popover, in every configuration: same structure, a labelled live status.
  for (const mode of MODES) {
    await chooseMode(mode);
    await page.waitForTimeout(2500);
    const problems = [];
    for (const id of COMPONENTS) {
      const info = await popover(id);
      if (!info.title || !info.desc || !/^Status: \S/.test(info.status)) problems.push(`${id}: ${JSON.stringify(info)}`);
      if (/\(.*(filter|check)\)/i.test(info.title)) problems.push(`${id}: heading ${info.title}`);
      if (id === "attacker" && info.buttons.length) problems.push(`attacker popover has buttons: ${info.buttons}`);
      if (id === "attacker" && /reaches only/i.test(info.desc)) problems.push("attacker text");
      if (id === "guard" && mode === "full" && !(info.status === "Status: Active" && info.facts.includes("Commands Blocked"))) problems.push(`guard ${JSON.stringify(info)}`);
      if (id === "guard" && mode !== "full" && info.status !== "Status: Bypassed (Lab)") problems.push(`guard ${info.status}`);
      if (id === "plc" && info.facts.some((f) => /port|network/i.test(f))) problems.push("plc network detail");
      if (id === "hmi" && !info.facts.includes("Reported Level")) problems.push("hmi reported level");
      if (id === "downstream" && !/Maintained|Interrupted/.test(info.status)) problems.push(`downstream ${info.status}`);
    }
    check(`popovers: all ${COMPONENTS.length} components consistent (${mode})`, problems.length === 0, problems.join("; "));
    await page.keyboard.press("Escape");
  }

  // 2. Verifier: a live, continuously updating mismatch against its threshold, only while it is monitoring.
  await chooseMode("full");
  await page.waitForTimeout(3000);
  await popover("verifier");
  const readings = [];
  for (let i = 0; i < 12; i++) {
    readings.push(await page.evaluate(() => { const dd = [...document.querySelectorAll("#popover .pop-facts dd")]; return dd.length ? dd[0].textContent : null; }));
    await page.waitForTimeout(250);
  }
  const live = readings.filter((r) => r && /^\d+\.\d\d \/ 1\.00 pp$/.test(r));
  check("verifier popover: live mismatch shown against the 1.00 threshold", live.length === readings.length, readings.slice(0, 4).join(", "));
  check("verifier popover: mismatch updates continuously", new Set(readings).size > 2, `${new Set(readings).size} distinct values in 3 s`);
  await shot("ui-verifier-popover");
  await chooseMode("unprotected");
  await page.waitForTimeout(2000);
  const off = await popover("verifier");
  check("verifier popover: Off (Lab) with no stale measurements", off.status === "Status: Off (Lab)" && off.facts.length === 0 && !/Anomaly Events/.test(JSON.stringify(off)), JSON.stringify(off));
  const safety = await page.evaluate(() => document.querySelector("#def-interlock .val").textContent);
  check("safety indicator without the Verifier is not shown as armed", safety === "Ready (Monitoring Off)", safety);
  await page.click("#def-interlock");
  await page.waitForTimeout(200);
  const safetyPop = await page.evaluate(() => document.querySelector("#popover").textContent);
  check("safety popover explains the missing trip input", /None \(Monitoring Off\)/.test(safetyPop) && /this attack cannot set it off/.test(safetyPop));
  await page.keyboard.press("Escape");
  const cues = await page.evaluate(() => ({ guard: document.querySelector('[data-id="guard"]').classList.contains("state-off"),
    verifier: document.querySelector('[data-id="verifier"]').classList.contains("state-off"),
    pills: [document.querySelector("#def-guard").dataset.kind, document.querySelector("#def-verifier").dataset.kind] }));
  check("no defences: Guard and Verifier muted, status lines greyed", cues.guard && cues.verifier && cues.pills.join() === "off,off", JSON.stringify(cues));
  await chooseMode("full");
  await page.waitForTimeout(2500);
  const cuesOn = await page.evaluate(() => ({ guard: document.querySelector('[data-id="guard"]').classList.contains("state-on"),
    verifier: document.querySelector('[data-id="verifier"]').classList.contains("state-on"),
    safety: document.querySelector("#def-interlock .val").textContent }));
  check("protected: Guard and Verifier lit, safety system Armed", cuesOn.guard && cuesOn.verifier && cuesOn.safety === "Armed", JSON.stringify(cuesOn));

  // 3. Each attack: the guided story, the summary built from the recorded run, and its replay.
  const expectations = {
    full: { until: () => window.hydroshield.state.guard.counts && window.hydroshield.state.guard.counts.deny === 3,
      parts: [/^Attack AttemptedThe attacker tried to falsify the water-level reading, open the inlet and stop the outlet pump\.$/,
        /^Guard IntervenedAll three malicious commands were rejected before reaching the PLC\.$/, /^Facility Remained OperationalWater supply was maintained at 50 L\/s\.$/] },
    verifier: { until: () => window.hydroshield.state.operator.interlock_state === 1 && !window.hydroshield.state.sim.pump_on,
      parts: [/^Attack Succeeded InitiallyThe attacker falsified the water-level reading/,
        /^Verifier IntervenedThe Verifier detected an inconsistency between the reported water level and the measured water flows, triggering the PLC's safety system\./,
        /^Facility SecuredOverflow was prevented\. Water supply was paused pending authorised recovery\.$/] },
    unprotected: { until: () => window.hydroshield.state.sim.spilled_litres > 200,
      parts: [/^System CompromisedThe attacker falsified the water-level reading, opened the inlet and stopped the outlet pump\.$/,
        /^No Security InterventionUnauthorised commands were not blocked, and the manipulation went undetected with independent monitoring switched off\.$/,
        /^Facility DisruptedThe reservoir overflowed and downstream water supply stopped\.$/] },
  };
  for (const mode of MODES) {
    const e = expectations[mode];
    await chooseMode(mode);
    const fresh = await story();
    check(`guided story starts fresh (${mode})`, fresh.text === "Facility in Service" && fresh.dots === 1 && fresh.button === "Show Attacker", JSON.stringify(fresh));
    await page.waitForTimeout(5000);
    await page.click("#story-next");
    await page.waitForFunction(() => document.querySelector("#story-next").textContent === "Launch Attack", null, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(100);
    const stage1 = await story();
    const attackerPop = await page.evaluate(() => document.querySelector("#popover").textContent);
    const headerQuiet = await page.evaluate(() => getComputedStyle(document.querySelector("#btn-attack")).opacity);
    check(`stage 2 offers one contextual Launch attack (${mode})`, stage1.button === "Launch Attack" && !/Launch Attack/i.test(attackerPop) && Number(headerQuiet) < 1,
      `${stage1.button}; header opacity ${headerQuiet}`);
    const before = posts.filter((p) => p === "/api/attack").length;
    await page.click("#story-next");
    await page.keyboard.press("a");                 // a second launch must not start a second attack
    await page.click("#btn-attack", { force: true }).catch(() => {});
    await page.waitForTimeout(300);
    const launches = posts.filter((p) => p === "/api/attack").length - before;
    check(`one attack launched despite repeated requests (${mode})`, launches === 1, `${launches} launch request(s) sent`);
    await page.waitForFunction(e.until, null, { timeout: 60000 });
    await page.waitForFunction(() => document.querySelector("#story-next").textContent === "What Happened", null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.click("#story-next");
    await page.waitForTimeout(300);
    const summary = await page.evaluate(() => ({ title: document.querySelector("#sum-title").textContent,
      parts: [...document.querySelectorAll("#sum-parts li")].map((li) => li.textContent) }));
    const partsOk = e.parts.every((re, i) => re.test(summary.parts[i] || ""));
    check(`summary matches the recorded outcome (${mode})`, summary.title === "Attack Summary" && partsOk && !/—/.test(JSON.stringify(summary)), JSON.stringify(summary));
    await shot(`ui-summary-${mode}`);

    // Replay: read-only, faithful to the recording, with its controls.
    const live = await state();
    const postsBefore = posts.length;
    await page.click("#sum-replay");
    await page.waitForFunction(() => window.hydroshield.replay && !document.querySelector("#replay-bar").hidden, null, { timeout: 5000 });
    await page.waitForTimeout(1200);
    const faithful = await page.evaluate(() => {
      const r = window.hydroshield.replay, drawn = window.hydroshield.drawn;
      return { replay: drawn.replay, sameFrame: drawn.sim === r.state.sim, recorded: r.frames.length, span: r.end - r.start };
    });
    check(`replay draws recorded frames (${mode})`, faithful.replay && faithful.sameFrame && faithful.recorded > 50, JSON.stringify(faithful));
    const controls = await page.evaluate(() => ({ attack: document.querySelector("#btn-attack").disabled,
      actions: [...document.querySelectorAll("#popover .pop-actions button")].filter((b) => b.offsetParent !== null).length }));
    await page.click("#rp-play");                   // pause
    const paused1 = await page.evaluate(() => window.hydroshield.replay.clock);
    await page.waitForTimeout(800);
    const paused2 = await page.evaluate(() => window.hydroshield.replay.clock);
    await page.click("#rp-speed");
    const speed = await page.evaluate(() => window.hydroshield.replay.speed);
    await page.click("#rp-next");
    const next = await page.evaluate(() => window.hydroshield.replay.clock);
    await page.click("#rp-prev");
    const prev = await page.evaluate(() => window.hydroshield.replay.clock);
    await page.click("#rp-play");                   // play
    await page.waitForTimeout(1500);
    await shot(`ui-replay-${mode}`);
    const moving = await page.evaluate(() => window.hydroshield.replay.clock);
    check(`replay pause, speed, next and previous work (${mode})`, paused1 === paused2 && speed === 0.25 && next > paused2 && prev < next && moving > prev,
      `paused ${paused1 === paused2}, speed ${speed}, next ${(next - paused2).toFixed(2)} s, prev ${(prev - next).toFixed(2)} s`);
    check(`replay disables the attack control (${mode})`, controls.attack && controls.actions === 0, JSON.stringify(controls));
    await page.keyboard.press("a");
    await page.keyboard.press("i");
    await page.waitForTimeout(400);
    const after = await state();
    const sentDuringReplay = posts.slice(postsBefore);
    check(`replay sends nothing to the plant (${mode})`, sentDuringReplay.length === 0 && after.attack.started === live.attack.started
      && (after.guard.counts.deny || 0) === (live.guard.counts.deny || 0) && (after.guard.counts.would_deny || 0) === (live.guard.counts.would_deny || 0)
      && after.attack.steps.length === live.attack.steps.length,
      `POSTs during replay: ${sentDuringReplay.join(",") || "none"}; attacker commands unchanged`);
    await page.click("#rp-live");
    const back = await page.evaluate(() => ({ replay: window.hydroshield.replay, bar: document.querySelector("#replay-bar").hidden, drawn: window.hydroshield.drawn.replay }));
    await page.waitForTimeout(300);
    const drawnLive = await page.evaluate(() => window.hydroshield.drawn.replay);
    check(`back to live view (${mode})`, back.replay === null && back.bar && drawnLive === false);
  }

  // 4. All six configuration changes, after a completed attack with the summary open: a clean, fresh run each time.
  const transitions = [];
  for (const from of MODES) for (const to of MODES) if (from !== to) transitions.push([from, to]);
  for (const [from, to] of transitions) {
    await chooseMode(from);
    await page.waitForTimeout(4500);
    await page.click("#story-next");
    await page.click("#story-next");
    await page.waitForFunction(() => document.querySelector("#story-next").textContent === "What Happened", null, { timeout: 60000 });
    await page.click("#story-next");                // summary open
    await page.waitForTimeout(200);
    await chooseMode(to);
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => ({
      mode: window.hydroshield.state.mode, run: window.hydroshield.state.run === window.hydroshield.run,
      story: document.querySelector("#story-text").textContent, dots: document.querySelectorAll("#story .dot.on").length,
      summary: document.querySelector("#summary").hidden, popover: document.querySelector("#popover").hidden,
      caption: document.querySelector("#cap-title").textContent, events: window.hydroshield.events.map((e) => e.kind),
      started: window.hydroshield.state.attack.started }));
    const ok = after.mode === to && after.run && after.story === "Facility in Service" && after.dots === 1 && after.summary && after.popover
      && after.caption === "Normal Operation" && after.events[0] === "demo" && !after.events.includes("attack") && after.started === null;
    check(`configuration change ${from} -> ${to}: fresh scenario, no manual reset`, ok, JSON.stringify(after));
  }

  // 5. A configuration change during an active attack, and during a replay.
  await chooseMode("unprotected");
  await page.waitForTimeout(4500);
  await page.keyboard.press("a");
  await page.waitForFunction(() => window.hydroshield.state.attack.running, null, { timeout: 10000 });
  await chooseMode("full");
  await page.waitForTimeout(2500);
  const mid = await page.evaluate(() => ({ events: window.hydroshield.events.map((e) => e.kind), story: document.querySelector("#story-text").textContent,
    steps: window.hydroshield.state.attack.steps.length, override: window.hydroshield.state.operator.override_enable }));
  check("configuration change during an attack: aborted, nothing carried over", !mid.events.includes("attack_step") && mid.steps === 0
    && mid.story === "Facility in Service" && mid.override === 0, JSON.stringify(mid));
  await page.waitForTimeout(3000);
  await page.keyboard.press("a");
  await page.waitForFunction(() => window.hydroshield.state.guard.counts && window.hydroshield.state.guard.counts.deny === 3, null, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector("#story-next").textContent === "What Happened", null, { timeout: 20000 });
  await page.click("#story-next");
  await page.click("#sum-replay");
  await page.waitForFunction(() => window.hydroshield.replay, null, { timeout: 5000 });
  await chooseMode("verifier");
  await page.waitForTimeout(800);
  const left = await page.evaluate(() => ({ replay: window.hydroshield.replay, bar: document.querySelector("#replay-bar").hidden,
    mode: window.hydroshield.state.mode, story: document.querySelector("#story-text").textContent }));
  check("configuration change during a replay: replay closed, fresh run", left.replay === null && left.bar && left.mode === "verifier"
    && left.story === "Facility in Service", JSON.stringify(left));

  // 7. Typography: short labels in Title Case, no em dashes, in every state visited so far and below.
  const auditText = () => page.evaluate(() => {
    const SMALL = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with", "over", "from", "per"]);
    const UNITS = /^(pp|s|L|L\/s|x|×)$/;
    const isTitle = (text) => text.split(/[\s·/()–:,-]+/).filter(Boolean).every((w, i) =>
      !/^[a-z]/.test(w) || (i > 0 && SMALL.has(w)) || UNITS.test(w));
    const shown = (n) => n && n.offsetParent !== null && n.textContent.trim();
    const labels = [...document.querySelectorAll("#cap-title, #cap-sub, .def .name, .def .val, .readout .label, #story-text, #story-next, " +
      ".actions .btn, #config-label, .legend span, #popover h3, #popover .pop-sub, #popover .pop-status b, #popover .pop-facts dt, " +
      "#summary h3, #summary li b, #replay-bar button, .replay-tag, .lab-badge, #toast b")].filter(shown).map((n) => n.firstChild && n.firstChild.nodeType === 3 ? n.firstChild.textContent.trim() : n.textContent.trim());
    const bad = labels.filter((text) => text && !isTitle(text));
    const dash = [...document.querySelectorAll("body *")].filter((n) => n.children.length === 0 && shown(n) && /—/.test(n.textContent)).map((n) => n.textContent.trim());
    return { count: labels.length, bad, dash };
  });
  {
    await chooseMode("full");
    await page.waitForTimeout(2500);
    const seen = { count: 0, bad: [], dash: [] };
    const add = (r) => { seen.count += r.count; seen.bad.push(...r.bad); seen.dash.push(...r.dash); };
    add(await auditText());
    for (const id of COMPONENTS) { await popover(id); add(await auditText()); }
    for (const pill of ["#def-guard", "#def-verifier", "#def-interlock"]) { await page.click(pill); await page.waitForTimeout(150); add(await auditText()); }
    await page.keyboard.press("Escape");
    check("typography: short labels in Title Case, no em dashes", seen.bad.length === 0 && seen.dash.length === 0,
      `${seen.count} labels checked; not Title Case: ${[...new Set(seen.bad)].join(" | ") || "none"}; em dashes: ${seen.dash.length}`);
  }

  // 8. No defences: the reported level is shown once, on the Operator HMI card (no floating label or ellipse).
  {
    await chooseMode("unprotected");
    await page.waitForTimeout(4500);
    await page.keyboard.press("a");
    await page.waitForFunction(() => window.hydroshield.state.sim.spilled_litres > 50, null, { timeout: 40000 });
    const marks = await page.evaluate(() => ({
      ring: getComputedStyle(document.querySelector("#scene .reported-ring")).display,
      tag: getComputedStyle(document.querySelector("#scene .reported-tag")).display,
      card: document.querySelector(".readout-op .label").textContent, real: document.querySelector(".readout-real .label").textContent,
      spill: document.querySelector("#hud-spill").textContent }));
    check("no defences: no floating reported level or ellipse; Operator HMI and Real Level cards; live spill counter",
      marks.ring === "none" && marks.tag === "none" && marks.card === "Operator HMI" && marks.real === "Real Level" && /^[\d,]+ L Spilled$/.test(marks.spill), JSON.stringify(marks));
    const spillA = await page.evaluate(() => document.querySelector("#hud-spill").textContent);
    await page.waitForTimeout(1500);
    const spillB = await page.evaluate(() => document.querySelector("#hud-spill").textContent);
    check("no defences: spill counter keeps counting live", spillA !== spillB, `${spillA} -> ${spillB}`);
    const add = await auditText();
    check("typography during an overflow", add.bad.length === 0 && add.dash.length === 0, add.bad.join(" | "));
  }

  // 9. Detection only: the full incident lifecycle, including a refused and a granted safety reset.
  {
    await chooseMode("verifier");
    await page.waitForTimeout(5000);
    await page.keyboard.press("a");
    await page.waitForFunction(() => window.hydroshield.state.operator.interlock_state === 1 && !window.hydroshield.state.sim.pump_on, null, { timeout: 20000 });
    await page.waitForTimeout(5000);        // past the Verifier's second detection (the forced reading being revoked)
    await page.click("#def-interlock");
    await page.waitForTimeout(300);
    const readiness = async () => page.evaluate(() => {
      const facts = {};
      const dts = [...document.querySelectorAll("#popover .pop-facts dt")], dds = [...document.querySelectorAll("#popover .pop-facts dd")];
      dts.forEach((dt, i) => { facts[dt.textContent] = dds[i].textContent; });
      return { status: document.querySelector("#popover .pop-status b").textContent, facts,
        backend: window.hydroshield.state.sim.interlock, buttons: [...document.querySelectorAll("#popover .pop-actions button")].map((b) => b.textContent) };
    });
    const r1 = await readiness();
    const shownSeconds = Number((r1.facts["Consistent Readings"] || "").split(" ")[0]);
    check("safety popover: recovery readiness from the PLC's own conditions", r1.status === "Held Safe" && /^\d+ \/ 10 s$/.test(r1.facts["Consistent Readings"] || "")
      && r1.facts["Recovery Readiness"] === "Awaiting Consistent Readings" && r1.buttons.includes("Request Reset")
      && Math.abs(shownSeconds - Math.min(r1.backend.consistent_s, 10)) <= 1, `${r1.status}; ${JSON.stringify(r1.facts)}; backend ${r1.backend.consistent_s} s`);
    const anomaliesBefore = await page.evaluate(() => window.hydroshield.events.filter((e) => e.kind === "anomaly").length);
    await page.click("#popover .pop-actions button");                  // premature request
    await page.waitForTimeout(600);
    const refused = await page.evaluate(() => ({ toast: document.querySelector("#toast").textContent, hidden: document.querySelector("#toast").hidden,
      latched: window.hydroshield.state.operator.interlock_state, status: document.querySelector("#popover .pop-status b").textContent,
      sub: document.querySelector("#cap-sub").textContent, event: window.hydroshield.events.filter((e) => e.kind === "reset_refused").slice(-1)[0] }));
    check("premature reset refused with the PLC's reason", /^Reset Refused/.test(refused.toast) && /consistent readings for the required ten seconds/.test(refused.toast)
      && refused.latched === 1 && refused.status === "Reset Refused" && refused.sub === "Reset Refused" && refused.event && refused.event.reset_status === 3, JSON.stringify(refused));
    await page.waitForTimeout(6000);
    const stillShown = await page.evaluate(() => !document.querySelector("#toast").hidden && /Reset Refused/.test(document.querySelector("#toast").textContent));
    check("reset refusal stays readable for at least 6 s", stillShown);
    const anomaliesAfter = await page.evaluate(() => window.hydroshield.events.filter((e) => e.kind === "anomaly").length);
    check("a refused reset creates no anomaly and keeps the interlock", anomaliesAfter === anomaliesBefore && refused.latched === 1);
    const r2 = await readiness();
    await page.waitForFunction(() => window.hydroshield.state.sim.interlock && window.hydroshield.state.sim.interlock.conditions_met, null, { timeout: 40000 });
    await page.waitForTimeout(500);
    const r3 = await readiness();
    check("readiness follows the backend until conditions are satisfied", r3.facts["Recovery Readiness"] === "Conditions Satisfied" && r3.facts["Consistent Readings"] === "10 / 10 s",
      `${r2.facts["Consistent Readings"]} -> ${r3.facts["Consistent Readings"]}, ${r3.facts["Recovery Readiness"]}`);
    await page.click("#popover .pop-actions button");                  // the request that meets the conditions
    await page.waitForFunction(() => document.querySelector("#cap-title").textContent === "Reset Granted", null, { timeout: 5000 });
    const granted = await page.evaluate(() => ({ sub: document.querySelector("#cap-sub").textContent, toast: document.querySelector("#toast").textContent,
      latched: window.hydroshield.state.operator.interlock_state }));
    await shot("ui-reset-granted");
    const t0 = Date.now();
    await page.waitForFunction(() => document.querySelector("#cap-title").textContent === "Supply Restored", null, { timeout: 10000 });
    const grantedFor = (Date.now() - t0) / 1000;
    await shot("ui-supply-restored");
    const t1 = Date.now();
    await page.waitForFunction(() => document.querySelector("#cap-title").textContent === "Normal Operation", null, { timeout: 15000 });
    const restoredFor = (Date.now() - t1) / 1000;
    check("reset granted, then supply restored, then normal operation, each readable", granted.sub === "Automatic Control Resumed" && /^Reset Granted/.test(granted.toast)
      && granted.latched === 0 && grantedFor >= 3 && restoredFor >= 3, `Reset Granted ${grantedFor.toFixed(1)} s, Supply Restored ${restoredFor.toFixed(1)} s`);
    const after = await page.evaluate(() => ({ pill: document.querySelector("#def-verifier .val").textContent,
      kinds: window.hydroshield.events.map((e) => e.kind), supply: window.hydroshield.state.sim.supply.in_service }));
    check("incident evidence kept after recovery", /^Normal · \d+ Anomaly Events?$/.test(after.pill) && after.supply
      && ["anomaly", "trip", "reset_refused", "reset_granted", "supply_restored"].every((k) => after.kinds.includes(k)), after.pill);
    await page.click("#def-verifier");
    await page.waitForTimeout(300);
    const list = await page.evaluate(() => [...document.querySelectorAll("#popover .pop-list li")].map((li) => li.textContent));
    const count = await page.evaluate(() => window.hydroshield.events.filter((e) => e.kind === "anomaly").length);
    check("process monitoring lists each recorded anomaly event", list.length === count && /Trip Requested: Interlock Latched/.test(list[0] || "")
      && list.every((x) => /Mismatch \d+\.\d\d \/ 1\.00 pp/.test(x)) && (count < 2 || /Same attack/.test(list[1])), list.join(" || "));
    await page.keyboard.press("Escape");
    if (await page.evaluate(() => document.querySelector("#summary").hidden)) await page.keyboard.press("t");
    await page.waitForTimeout(300);
    const third = await page.evaluate(() => [...document.querySelectorAll("#sum-parts li")].map((li) => li.textContent)[2] || "");
    check("summary reflects the recovery", /paused, then restored after a successful safety reset/.test(third), third);
    const postsBefore = posts.length;
    await page.click("#sum-replay");
    await page.waitForFunction(() => window.hydroshield.replay, null, { timeout: 5000 });
    const stages = await page.evaluate(() => window.hydroshield.replay.events.filter((e) => ["reset_refused", "reset_granted", "supply_restored"].includes(e.kind)).length);
    let sawGranted = false;
    for (let i = 0; i < 14 && !sawGranted; i++) {
      await page.click("#rp-next");
      await page.waitForTimeout(250);
      sawGranted = await page.evaluate(() => window.hydroshield.replay.past.some((e) => e.kind === "reset_granted"));
    }
    await page.click("#rp-play");
    await page.waitForTimeout(1500);
    const sent = posts.slice(postsBefore);
    check("replay includes the recorded recovery, read-only", stages >= 3 && sawGranted && sent.length === 0, `recovery events ${stages}; POSTs ${sent.length}`);
    await page.click("#rp-live");
  }

  // 6. Engineer view: the detailed timeline, with wall-clock times.
  await page.waitForTimeout(4500);
  await page.keyboard.press("a");
  await page.waitForFunction(() => window.hydroshield.events.some((e) => e.kind === "trip"), null, { timeout: 20000 });
  await page.keyboard.press("d");
  await page.keyboard.press("t");
  await page.waitForTimeout(600);
  const timeline = await page.evaluate(() => ({ times: [...document.querySelectorAll("#timeline-list time")].map((n) => n.textContent),
    detail: document.querySelector("#inspect").textContent, open: !document.querySelector("#timeline").hidden, tz: document.querySelector("#tz-note").textContent }));
  const clockOk = timeline.times.length > 3 && timeline.times.every((t) => /^\d\d:\d\d:\d\d$/.test(t));
  check("engineer timeline: HH:MM:SS clock times", timeline.open && clockOk, `${timeline.times.slice(0, 3).join(", ")} · ${timeline.tz}`);
  check("engineer timeline keeps the technical detail", /Recorded\d\d:\d\d:\d\d\.\d{3}/.test(timeline.detail.replace(/\s/g, "")) || /Recorded/.test(timeline.detail),
    timeline.detail.slice(0, 120));
  await shot("ui-engineer-timeline");
  await page.keyboard.press("t");
  await page.keyboard.press("d");
  await api("/api/reset", { mode: "full" });

  await browser.close();
  check("no page errors", errors.length === 0, errors.join("; "));
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `UI CHECK FAILED (${failed} of ${results.length})` : `UI CHECK PASSED (${results.length} checks)`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(2); });
