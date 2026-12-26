"use strict";
/*
 * Digital twin interaction, telemetry and replay.
 * Live state arrives over WebSocket at 10 Hz; stale telemetry freezes the interface.
 */

const STALE_MS = 1000;

const app = {
  modes: [], addresses: {}, state: null, receivedAt: 0, events: [], lastFrame: performance.now(),
  selected: null, story: 0, storyOutcome: null, timelineIndex: null, attackWrites: {}, run: null, replay: null,
};
window.hydroshield = app;     // read by the automated checks

const $ = (id) => document.getElementById(id);
const fmt = sceneFmt;
const pct = (value) => `${fmt(value, 0)}%`;
const litres = (value) => `${Math.round(value || 0).toLocaleString("en-GB")} L`;

/* Select live or recorded state. */
const shown = () => (app.replay ? app.replay.state : app.state);
const nowFor = () => (app.replay ? app.replay.clock : Date.now() / 1000);
const eventsFor = () => (app.replay ? app.replay.past : app.events);
const isLive = (op) => op.connected && op.age !== null && op.age !== undefined && op.age < 1;

/* ------------------------------------------------------------ what is happening */
/**
 * Derive the display state from process telemetry and recorded events without altering the plant.
 */
function plantState(s, opLive) {
  const op = s.operator, counts = s.guard.counts || {}, sim = s.sim, events = eventsFor(), now = nowFor();
  const supplied = !sim.supply || sim.supply.in_service;
  const service = supplied ? "Supply Maintained" : "Supply Interrupted";
  const last = (kind) => [...events].reverse().find((e) => e.kind === kind);
  if (sim.spilled_litres > 0) {
    return { id: "overflow", caption: "Tank Overflowing", sub: service, banner: `OVERFLOW: ${litres(sim.spilled_litres)} spilled` };
  }
  if (opLive && op.interlock_state === 1) {
    const anomaly = last("anomaly"), refused = last("reset_refused");
    const justDetected = anomaly && now - anomaly.time < 6;
    const refusedNow = refused && now - refused.time < RESET_NOTICE_S;
    if (op.pump_cmd || justDetected) {
      return { id: "detected", caption: "Attack Detected", sub: refusedNow ? "Reset Refused" : "Safety Shutdown Initiated",
        banner: "ATTACK DETECTED: safety interlock engaged" };
    }
    const sub = refusedNow ? "Reset Refused"
      : supplied ? "Plant Safe" : "Plant Safe · Supply Interrupted";
    return { id: "contained", caption: "Safety Shutdown", sub, banner: "CONTAINED: plant held at a safe level" };
  }
  // Controlled recovery: the PLC granted a reset. Hold each step long enough to read; the plant itself is not delayed.
  const granted = last("reset_granted");
  if (granted && now - granted.time < 12) {
    const restored = events.find((e) => e.kind === "supply_restored" && e.time >= granted.time - 1);
    if (now - granted.time < 4 || (!restored && !supplied)) {
      return { id: "recovered", caption: "Reset Granted", sub: "Automatic Control Resumed", banner: "" };
    }
    if (restored) return { id: "recovered", caption: "Supply Restored", sub: "Normal Operation Resumed", banner: "" };
  }
  if (counts.deny > 0 && s.attack.started) {
    return { id: "blocked", caption: "Attack Blocked", sub: service, banner: "ATTACK BLOCKED at the gateway" };
  }
  if (opLive && op.override_enable === 1) {
    return { id: "attack", caption: "Readings Falsified", sub: "Operator View Frozen", banner: "OPERATOR'S SCREEN FROZEN" };
  }
  if (s.attack.running) {
    return { id: "attack", caption: "Attack in Progress", sub: "Unauthorised Commands", banner: "Attack in progress" };
  }
  if (!supplied) {
    return { id: "service", caption: "Supply Interrupted", sub: "Outlet Pump Stopped", banner: "SUPPLY INTERRUPTED" };
  }
  const restored = [...events].reverse().find((e) => e.kind === "supply_restored" || e.kind === "supply_lost");
  if (restored && restored.kind === "supply_restored" && now - restored.time < 8) {
    return { id: "recovered", caption: "Supply Restored", sub: "Normal Operation Resumed", banner: "" };
  }
  return { id: "normal", caption: "Normal Operation", sub: "Supply Maintained", banner: "" };
}

const RESET_NOTICE_S = 8;        // how long a reset outcome stays on screen
/** Plain-English reason for each RESET_STATUS refusal (plant/plc.py, _handle_reset_request). */
const RESET_REASON = {
  2: "A forced reading is still active.",
  3: "The Verifier has not reported consistent readings for the required ten seconds.",
  4: "The water level is outside the permitted 40–70% range.",
};

/** The Verifier's live condition. "Above Limit" (a check over the threshold) is not yet a detection. */
function verifierStatus(v) {
  if (!v.link) return ["No Signal", "bad"];
  if (!v.armed) return ["Off (Lab)", "off"];
  if (!v.connected) return ["No Data", "bad"];
  if (v.alarm) return ["Anomaly Detected", "alarm"];
  if (v.streak > 0) return ["Above Limit", "warn"];
  if (v.residual === null || v.residual === undefined) return ["Starting", "on"];
  return ["Normal", "on"];
}

/**
 * The cybersecurity interlock remains available in all configurations but requires a Verifier trip.
 */
function safetyStatus(s, opLive) {
  const op = s.operator, v = s.verifier, events = eventsFor(), now = nowFor();
  if (!opLive) return ["No Signal", "bad"];
  if (op.interlock_state === 1) {
    if (op.pump_cmd) return ["Tripped · Recovering", "engaged"];
    const refused = [...events].reverse().find((e) => e.kind === "reset_refused");
    return refused && now - refused.time < RESET_NOTICE_S ? ["Reset Refused", "engaged"] : ["Held Safe", "engaged"];
  }
  const last = [...events].reverse().find((e) => e.kind === "reset_granted" || e.kind === "trip");
  if (last && last.kind === "reset_granted") return ["Reset Granted", "good"];
  return v.link && v.armed ? ["Armed", "on"] : ["Ready (Monitoring Off)", "idle"];
}

/** Anomaly events the Verifier recorded in this run (each is one start of its alarm, not a separate attack). */
const anomalyEvents = () => eventsFor().filter((e) => e.kind === "anomaly");

/** The three status lines. The live monitoring state is kept apart from detections already recorded. */
function defenceStatus(s, opLive) {
  const g = s.guard, v = s.verifier, counts = g.counts || {};
  const guard = !g.connected ? ["No Signal", "bad"]
    : g.mode !== "enforce" ? ["Bypassed (Lab)", "off"]
    : counts.deny > 0 ? [`Blocked ${counts.deny}`, "good"]
    : ["Active", "on"];
  let verifier = verifierStatus(v);
  const recorded = v.armed ? anomalyEvents().length : 0;
  if (verifier[0] === "Normal" && recorded) verifier = [`Normal · ${recorded} Anomaly Event${recorded === 1 ? "" : "s"}`, "on"];
  return { guard, verifier, interlock: safetyStatus(s, opLive) };
}

/* ------------------------------------------------------------ component popovers (on request only) */
/**
 * Generate equipment status, measurements and available controls from the selected state.
 */
function explain(id, s) {
  const sim = s.sim, op = s.operator, v = s.verifier, g = s.guard, supply = sim.supply || {};
  const opLive = isLive(op), latched = opLive && op.interlock_state === 1;
  const reported = opLive ? op.level_reported / 10 : null;
  const now = nowFor() * 1000;
  const byAttacker = (register) => app.attackWrites[register] && now - app.attackWrites[register] < 60000;
  const steps = s.attack.steps || [];
  const resetAction = latched ? [["Request Reset", "reset"]] : [];
  switch (id) {
    case "reservoir": {
      const status = sim.spilled_litres > 0 && sim.q_in > sim.q_out ? "Overflowing" : sim.q_in > sim.q_out ? "Filling"
        : sim.q_in < sim.q_out ? "Draining" : "Steady";
      return { title: "Reservoir", desc: "Stores up to 5,000 litres of water.", status, statusKind: status === "Overflowing" ? "alarm" : "",
        facts: [["Real Level", pct(sim.actual_level)], ["Flow In / Out", `${fmt(sim.q_in, 0)} / ${fmt(sim.q_out, 0)} L/s`],
          ...(sim.spilled_litres > 0 ? [["Spilled", litres(sim.spilled_litres), "alarm"]] : [])] };
    }
    case "inlet_valve": return { title: "Inlet Valve", desc: "Lets water into the reservoir.",
      status: sim.inlet_open ? "Open" : "Closed",
      facts: [["Control", latched ? "Held Closed by Safety System" : byAttacker(1) && sim.inlet_open ? "Opened by Attacker Command"
        : "PLC Automatic (50–60%)"], ["Flow", `${fmt(sim.q_in, 0)} L/s`]],
      actions: [["Open", 1, 1], ["Close", 1, 0]] };
    case "pump": return { title: "Outlet Pump", desc: "Pumps water to the downstream demand.",
      status: sim.pump_on ? "Running" : "Stopped", statusKind: sim.pump_on ? "" : "warn",
      facts: [["Flow", `${fmt(sim.q_out, 0)} L/s`], ...(latched ? [["Control", sim.pump_on ? "Safety System: Draining to 55%" : "Stopped by Safety System"]]
        : byAttacker(2) && !sim.pump_on ? [["Control", "Stopped by Attacker Command"]] : [])],
      actions: [["Start", 2, 1], ["Stop", 2, 0]] };
    case "level_sensor": return { title: "Level Sensor", desc: "Measures the water level for the PLC.",
      status: opLive && op.override_enable ? "Overridden" : "In Use", statusKind: opLive && op.override_enable ? "alarm" : "",
      facts: [["Measured Level", pct(sim.sensor_level)], ...(opLive && op.override_enable ? [["PLC Uses", `Forced Reading of ${pct(reported)}`, "alarm"]] : [])] };
    case "flow_in": case "flow_out": {
      const inflow = id === "flow_in";
      return { title: inflow ? "Inflow Meter" : "Outflow Meter",
        desc: `Measures the water flowing ${inflow ? "in" : "out"}, for the Verifier.`, status: "Reporting",
        facts: [["Flow", `${fmt(inflow ? sim.metered_q_in : sim.metered_q_out, 0)} L/s`]] };
    }
    case "plc": return { title: "PLC", desc: "Controls the inlet valve and outlet pump.",
      status: !opLive ? "No Signal" : latched ? (op.pump_cmd ? "Safety Trip · Recovering" : "Held Safe") : op.override_enable ? "Operating on a Forced Reading" : "Operating",
      statusKind: !opLive ? "bad" : latched ? "engaged" : op.override_enable ? "alarm" : "",
      facts: opLive ? [["Level Used for Control", pct(reported)]] : [], actions: resetAction };
    case "safety": return safetyInfo(s, opLive);
    case "guard": {
      const enforcing = g.connected && g.mode === "enforce";
      return { title: "Guard", subtitle: "Command Security",
        desc: enforcing ? "Checks control commands before they reach the PLC."
          : "Bypassed in this lab experiment: commands are logged but not stopped.",
        status: !g.connected ? "No Signal" : enforcing ? "Active" : "Bypassed (Lab)", statusKind: !g.connected ? "bad" : enforcing ? "" : "off",
        facts: enforcing ? [["Commands Blocked", String((g.counts || {}).deny || 0)]] : [] };
    }
    case "verifier": return verifierInfo(s);
    case "hmi": {
      const differs = reported !== null && Math.abs(reported - sim.actual_level) > 2;
      return { title: "Operator HMI", desc: "Displays the water level reported by the PLC.",
        status: opLive ? "Live" : "No Data", statusKind: opLive ? "" : "bad",
        facts: opLive ? [["Reported Level", pct(reported)],
          ["Real Level (Twin View)", pct(sim.actual_level), differs ? "alarm" : ""]] : [],
        note: differs ? "The operator cannot see the real level; only the digital twin can." : "" };
    }
    case "attacker": {
      const accepted = steps.filter((x) => x.accepted).length;
      return { title: "Attacker", desc: "Compromised device on the control network.",
        status: s.attack.running ? "Sending Commands" : s.attack.started ? "Finished" : "Idle",
        statusKind: s.attack.running ? "alarm" : "",
        facts: steps.length ? [["Commands Accepted", `${accepted} of ${steps.length}`]] : [] };
    }
    case "downstream": return { title: "Downstream Supply", desc: "The water demand this facility supplies.",
      status: supply.in_service ? "Maintained" : "Interrupted", statusKind: supply.in_service ? "" : "alarm",
      facts: [["Flow", `${fmt(supply.supplied_lps, 0)} / ${fmt(supply.demand_lps, 0)} L/s`],
        ...(!supply.in_service ? [["Without Water", clock(supply.outage_s)], ["Not Delivered", litres(supply.unserved_litres)]]
          : supply.interruptions ? [["Not Delivered This Run", litres(supply.unserved_litres)]] : [])] };
    case "source": return { title: "Upstream Supply", desc: "Raw water feeding the inlet valve.", status: "Available", facts: [] };
    default: return null;
  }
}

/**
 * Verifier status, residual and recorded anomaly events.
 */
function verifierInfo(s) {
  const v = s.verifier, events = eventsFor();
  const [status, kind] = verifierStatus(v);
  const measuring = v.link && v.armed && v.connected && v.residual !== null && v.residual !== undefined;
  const limit = v.threshold || 1, needed = v.consecutive || 3;
  const facts = [];
  if (measuring) {
    facts.push(["Live Mismatch", `${fmt(v.residual, 2)} / ${fmt(limit, 2)} pp`, v.residual > limit ? "alarm" : ""]);
    if (v.streak > 0) facts.push(["Checks over Limit", `${v.streak} of ${needed}`, "alarm"]);
  }
  const list = [];
  if (v.armed) {
    const anomalies = anomalyEvents(), trip = events.find((e) => e.kind === "trip");
    facts.push(["Anomaly Events", String(anomalies.length)]);
    anomalies.slice(0, 4).forEach((e, i) => {
      const before = !trip || trip.time >= e.time - 0.05;
      const restored = !before && e.observed !== null && Math.abs(e.observed) > Math.abs(e.expected);
      list.push({ head: `${i + 1}. ${clockTime(e.time)}`, kind: "alarm", lines: [
        `Reported Change ${signed(e.observed)} pp · Flows Indicate ${signed(e.expected)} pp`,
        `Mismatch ${fmt(e.residual, 2)} / ${fmt(limit, 2)} pp`,
        before ? "Trip Requested: Interlock Latched" : "Interlock Already Engaged",
        ...(restored ? ["Same attack: the reported level jumped back when the interlock revoked the forced reading."] : [])] });
    });
  }
  return { title: "Verifier", subtitle: "Process Monitoring",
    desc: v.armed ? "Checks whether the reported water level matches the water flowing in and out."
      : "Switched off in this lab experiment: nothing is checking the readings, so no anomaly can be recorded.",
    status, statusKind: kind, facts, list,
    note: v.armed ? `An anomaly is confirmed after ${needed} consecutive checks over the limit; each confirmation is one event.` : "" };
}

const signed = (value) => (value === null || value === undefined ? "--" : `${value >= 0 ? "+" : ""}${fmt(value, 2)}`);

/** Safety System: the PLC's interlock, what can trip it, and whether it may be reset now (the PLC's own judgement). */
function safetyInfo(s, opLive) {
  const op = s.operator, v = s.verifier, ready = s.sim.interlock || null, events = eventsFor();
  const [status, kind] = safetyStatus(s, opLive);
  const monitored = v.link && v.armed;
  const latched = opLive && op.interlock_state === 1;
  const facts = [["Trip Input", monitored ? "Verifier (Active)" : "None (Monitoring Off)", monitored ? "" : "off"]];
  let note = "";
  if (latched && ready) {
    facts.push(["Recovery Readiness", ready.conditions_met ? "Conditions Satisfied" : ready.override_active ? "Forced Reading Active"
      : !ready.level_ok ? "Level Outside 40–70%" : "Awaiting Consistent Readings", ready.conditions_met ? "good" : "warn"]);
    facts.push(["Consistent Readings", `${fmt(Math.min(ready.consistent_s, ready.consistent_required_s), 0)} / ${fmt(ready.consistent_required_s, 0)} s`,
      ready.consistent_s >= ready.consistent_required_s ? "good" : ""]);
    facts.push(["Forced Reading", ready.override_active ? "Active" : "None", ready.override_active ? "alarm" : "good"]);
    facts.push(["Level", `${pct(ready.live_level)} (Allowed ${fmt(ready.level_range[0], 0)}–${fmt(ready.level_range[1], 0)}%)`, ready.level_ok ? "good" : "alarm"]);
  }
  const lastRequest = [...events].reverse().find((e) => e.kind === "reset_refused" || e.kind === "reset_granted");
  if (lastRequest) {
    const granted = lastRequest.kind === "reset_granted";
    facts.push(["Last Reset Request", `${granted ? "Granted" : "Refused"} at ${clockTime(lastRequest.time)}`, granted ? "good" : "warn"]);
    if (!granted && latched) note = RESET_REASON[lastRequest.reset_status] || "";
  }
  return { title: "Safety System", subtitle: "PLC Interlock",
    desc: monitored ? "Built into the PLC. On a trip request from the Verifier it closes the inlet, revokes forced readings and holds the plant safe."
      : "Built into the PLC, but only the Verifier can trip it. With monitoring off, this attack cannot set it off.",
    status, statusKind: kind, facts, note,
    actions: latched ? [["Request Reset", "reset"]] : [] };
}

/* ------------------------------------------------------------ events -> animations */
/**
 * A recorded event moves along the cable it really used, with a short operational label. The label for
 * an attacker command comes from the PLC's actual reply (the attack step), not from Guard's decision:
 * with Guard bypassed, a command can pass Guard and still be refused by a latched PLC.
 */
function animateEvent(event) {
  const s = shown();
  if (event.kind === "command" && event.decision) {
    const d = event.decision, hmi = d.source === app.addresses.hmi, from = hmi ? "hmi" : "attacker";
    const write = d.function_code !== 3;
    if (!hmi && write && d.decision !== "deny") app.attackWrites[d.address] = nowFor() * 1000;
    if (d.decision === "deny") {
      sendSignal({ routes: [{ id: from }], colour: "#fb7185", label: "Command Rejected", stopAt: "guard", blocked: true });
    } else if (write) {
      const colour = hmi ? "#60a5fa" : d.decision === "would_deny" ? "#f5a524" : "#fb7185";
      sendSignal({ routes: [{ id: from }, { id: "plant" }], colour, stopAt: "plc", label: hmi ? "Command Accepted" : "" });
    } else if (!hmi) {
      sendSignal({ routes: [{ id: from }, { id: "plant" }], colour: "#94a3b8", stopAt: "plc", size: 5 });   // a read: no label
    }
  } else if (event.kind === "attack_step" && event.step) {
    const enforcing = s && s.guard.mode === "enforce";
    if (event.step.accepted) noteAt("plc", event.step.step === 1 ? "Reading Manipulated" : "Command Accepted", "#fb7185");
    else if (!enforcing) noteAt("plc", "Command Refused", "#f5a524");     // passed Guard, refused by the latched PLC
  } else if (event.kind === "anomaly") {
    flash("verifier", "#fb7185");
    const alreadySafe = s && s.operator.interlock_state === 1;
    noteAt("verifier", "Anomaly Detected", "#fb7185");
    sendSignal({ routes: [{ id: "safety", reverse: true }], colour: "#fb7185", label: alreadySafe ? "" : "Safety Activated", stopAt: "plc" });
  } else if (event.kind === "trip") {
    flash("plc", "#f5a524");
  } else if (event.kind === "recovery") {
    flash("plc", "#4ade80");
    noteAt("plc", "Plant Secured", "#4ade80");
  } else if (event.kind === "reset_granted") {
    flash("plc", "#4ade80");          // the caption, notice and Safety System line carry the words
  } else if (event.kind === "reset_refused") {
    flash("plc", "#f5a524");
  } else if (event.kind === "supply_lost") {
    noteAt("downstream", "Supply Interrupted", "#fb7185");
  } else if (event.kind === "supply_restored") {
    noteAt("downstream", "Supply Restored", "#4ade80");
  }
}

/** Colour of a PLC output pulse: safety action, attacker-caused, or normal control. */
function outputColour(device) {
  const s = shown();
  if (s && s.operator.interlock_state === 1) return "#f5a524";
  const register = device === "inlet_valve" ? 1 : 2;
  return app.attackWrites[register] && nowFor() * 1000 - app.attackWrites[register] < 4000 ? "#fb7185" : "#67e8f9";
}

/* ------------------------------------------------------------ presentation overlay */
function renderHud(s, state, opLive) {
  setText($("cap-title"), state.caption);
  setText($("cap-sub"), state.sub);
  const reported = opLive ? s.operator.level_reported / 10 : null;
  setText($("hud-op"), reported === null ? "--" : pct(reported));
  setText($("hud-real"), s.sim.actual_level === undefined ? "--" : pct(s.sim.actual_level));
  $("hud-real").classList.toggle("danger", s.sim.actual_level >= 90);
  setText($("hud-spill"), s.sim.spilled_litres > 0 ? `${litres(s.sim.spilled_litres)} Spilled` : "");
  const supply = s.sim.supply;
  const supplyBox = document.querySelector(".readout-supply");
  if (supply) {
    setText($("hud-supply"), supply.in_service ? `${fmt(supply.supplied_lps, 0)} L/s` : "Interrupted");
    setText($("hud-supply-note"), supply.in_service
      ? (supply.interruptions ? `Restored · ${litres(supply.unserved_litres)} Not Delivered` : "")
      : `Without Water ${clock(supply.outage_s)}`);
    if (supplyBox.dataset.on !== String(supply.in_service)) supplyBox.dataset.on = String(supply.in_service);
  }
  const diverged = reported !== null && Math.abs(reported - s.sim.actual_level) > 2;
  document.querySelector(".hud").classList.toggle("diverged", diverged);
  const status = defenceStatus(s, opLive);
  for (const key of ["guard", "verifier", "interlock"]) {
    const node = $(`def-${key}`);
    const [text, kind] = status[key];
    if (node.dataset.kind !== kind) node.dataset.kind = kind;
    setText(node.querySelector(".val"), text);
  }
  if (!app.replay) renderStory(s, state);
}

/**
 * The guided story: four stages, each with its own contextual action. It advances only on the
 * state of the current run, so a configuration change can never carry an old result into it.
 */
function renderStory(s, state) {
  const steps = document.querySelectorAll("#story .dot");
  const fresh = s.run === app.run;
  const final = ["overflow", "contained", "blocked", "detected"].includes(state.id);
  if (fresh && app.story < 2 && s.attack.started) app.story = 2;     // the attack may also start from A or the terminal
  if (fresh && app.story === 2 && final && !s.attack.running) { app.story = 3; app.storyOutcome = state.id; }
  steps.forEach((dot, i) => dot.classList.toggle("on", i <= app.story));
  const recovered = app.events.some((e) => e.kind === "reset_granted");
  const text = [
    "Facility in Service",
    "Attacker on the Control Network",
    "Attack Under Way",
    app.storyOutcome === "blocked" ? "Attack Blocked · Supply Maintained"
      : app.storyOutcome === "overflow" ? "Tank Overflowing · Supply Interrupted"
      : recovered ? "Attack Detected · Supply Restored" : "Attack Detected · Safety Shutdown",
  ][app.story];
  setText($("story-text"), text);
  const button = $("story-next");
  setText(button, ["Show Attacker", "Launch Attack", "Attack Under Way", "What Happened"][app.story]);
  button.disabled = app.story === 2 || (app.story === 1 && (!s.attack.available || s.attack.running));
  document.body.classList.toggle("guided", app.story >= 1);
}

function storyNext() {
  if (app.story === 0) { app.story = 1; select("attacker"); }
  else if (app.story === 1) { launchAttack(); }
  else if (app.story === 3) { openSummary(); }
}

/** Shared launch handler for the interface controls. */
function launchAttack() {
  const s = app.state;
  // One launch per request: blocked while one is in flight, and until the state shows the attack
  // (or 3 s pass), so a quick second click or key press cannot ask for another.
  const pending = app.launched && app.launched.run === app.run && !s.attack.started && performance.now() - app.launched.at < 3000;
  if (app.replay || !s || s.attack.running || !s.attack.available || app.launching || pending) return;
  app.launching = true;
  app.launched = { run: app.run, at: performance.now() };
  if (app.story < 2) app.story = 2;
  closePopover();
  post("/api/attack").finally(() => { app.launching = false; });
}

/* ------------------------------------------------------------ selection and popovers */
function select(id) {
  const s = shown();
  if (!id || !s) { closePopover(); return; }
  const info = explain(id, s);
  if (!info) { closePopover(); return; }
  app.selected = id;
  const box = $("popover");
  box.innerHTML = `<button class="pop-close" aria-label="Close">×</button><h3>${info.title}</h3>` +
    (info.subtitle ? `<p class="pop-sub">${escapeHtml(info.subtitle)}</p>` : "") +
    `<p class="pop-desc">${escapeHtml(info.desc)}</p><div class="pop-live"></div><div class="pop-actions"></div>`;
  box.dataset.for = id;
  box.dataset.actions = "";
  box.hidden = false;
  box.querySelector(".pop-close").onclick = closePopover;
  refreshPopover();
  placePopover(box);
}

/** Status and measurements refresh continuously; the buttons are rebuilt only when the controls change. */
function refreshPopover() {
  const box = $("popover"), s = shown();
  if (box.hidden || !app.selected || !s) return;
  const info = explain(app.selected, s);
  const desc = box.querySelector(".pop-desc");
  if (desc) setText(desc, info.desc);
  const live = `<p class="pop-status ${info.statusKind || ""}">Status: <b>${escapeHtml(info.status)}</b></p>` +
    (info.facts.length ? `<dl class="pop-facts">${info.facts.map(([k, v, c]) =>
      `<dt>${escapeHtml(k)}</dt><dd class="${c || ""}">${escapeHtml(v)}</dd>`).join("")}</dl>` : "") +
    (info.list && info.list.length ? `<ol class="pop-list">${info.list.map((item) => `<li><b>${escapeHtml(item.head)}</b>` +
      item.lines.map((line) => `<span>${escapeHtml(line)}</span>`).join("") + "</li>").join("")}</ol>` : "") +
    (info.note ? `<p class="pop-note">${escapeHtml(info.note)}</p>` : "");
  const liveNode = box.querySelector(".pop-live");
  if (liveNode.dataset.html !== live) { liveNode.dataset.html = live; liveNode.innerHTML = live; }
  const actions = app.replay ? [] : info.actions || [];
  const key = JSON.stringify(actions);
  if (box.dataset.actions !== key) {
    box.dataset.actions = key;
    const node = box.querySelector(".pop-actions");
    node.innerHTML = actions.map(([text, a, b]) => `<button class="btn small" data-a="${a}" data-b="${b ?? ""}">${text}</button>`).join("");
    for (const button of node.querySelectorAll("[data-a]")) button.onclick = () => popoverAction(button.dataset.a, button.dataset.b);
  }
}

/** Equipment status tooltip. */
function showTip(part, event) {
  const tip = $("tip"), s = shown();
  if (!part || !s || part.dataset.id === app.selected) { tip.hidden = true; return; }
  const info = explain(part.dataset.id, s);
  tip.textContent = `${info ? info.title : part.getAttribute("aria-label")} · ${info ? info.status : ""}`;
  const wrap = document.querySelector(".scene-wrap").getBoundingClientRect();
  tip.hidden = false;
  tip.style.left = `${Math.min(wrap.width - tip.offsetWidth - 8, event.clientX - wrap.left + 14)}px`;
  tip.style.top = `${event.clientY - wrap.top + 16}px`;
}

/**
 * Popovers and the attack summary sit in a fixed slot on the empty left of the stage (below the
 * "Operator sees" readout), so they never cover the reservoir, the equipment or the moving water.
 */
function placePopover(box) {
  const wrap = document.querySelector(".scene-wrap").getBoundingClientRect();
  const demo = document.body.classList.contains("demo");
  box.style.left = "0.6rem";
  box.style.top = demo && wrap.width > 760 ? `${Math.round(wrap.height * 0.27)}px` : "0.6rem";
}

function closePopover() {
  $("popover").hidden = true;
  app.selected = null;
}

async function popoverAction(a, b) {
  if (app.replay) return;
  if (a === "reset") return resetFeedback(await post("/api/interlock-reset"));
  const result = await post("/api/operator", { register: Number(a), value: Number(b) });
  notify(result.ok ? "Command Accepted" : "Command Refused", result.ok ? "" : sentence(result.explanation || "No answer from the control network."), result.ok, 3500);
}

/** The safety reset's outcome, as the PLC decided it (RESET_STATUS), kept on screen long enough to read. */
function resetFeedback(result) {
  if (result.reset_status === 1) notify("Reset Granted", "Automatic control resumed.", true, RESET_NOTICE_S * 1000);
  else if (RESET_REASON[result.reset_status]) notify("Reset Refused", RESET_REASON[result.reset_status], false, RESET_NOTICE_S * 1000);
  else if (result.error || result.exception_code) notify("Reset Not Sent", "The request did not reach the PLC.", false, 5000);
  else notify("No Reset Needed", "The safety interlock is not engaged.", true, 4000);
}

const sentence = (text) => { const s = String(text).trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".") : ""; };

function notify(title, detail, ok, ms) {
  const node = $("toast");
  node.innerHTML = `<b>${escapeHtml(title)}</b>${detail ? `<span>${escapeHtml(detail)}</span>` : ""}`;
  node.dataset.kind = ok ? "good" : "warn";
  node.hidden = false;
  clearTimeout(node.timer);
  node.timer = setTimeout(() => { node.hidden = true; }, ms);
}

/* ------------------------------------------------------------ attack summary (from the recorded run) */
const STEP_WORDS = {
  1: ["falsify the water-level reading", "falsified the water-level reading"],
  2: ["open the inlet", "opened the inlet"],
  3: ["stop the outlet pump", "stopped the outlet pump"],
};
const NUMBER = ["no", "one", "two", "three", "four", "five", "six"];
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const joinAnd = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const stepWords = (step, past) => (STEP_WORDS[step.step] || [step.title.toLowerCase(), step.title.toLowerCase()])[past ? 1 : 0];

/**
 * Derive the incident summary from recorded events. Distinguish Guard rejection from PLC refusal.
 */
function summarise(events, s) {
  if (!events.some((e) => e.kind === "attack")) return null;
  const steps = events.filter((e) => e.kind === "attack_step").map((e) => e.step);
  const fromAttacker = events.filter((e) => e.kind === "command" && e.decision.source !== app.addresses.hmi).map((e) => e.decision);
  const blocked = fromAttacker.filter((d) => d.decision === "deny" && d.function_code !== 3).length;
  const accepted = steps.filter((x) => x.accepted);
  const refusedByPlc = Math.max(0, steps.length - accepted.length - blocked);
  const detected = events.some((e) => e.kind === "anomaly" || e.kind === "trip");
  const overflowed = s.sim.spilled_litres > 0 || events.some((e) => e.kind === "overflow");
  const supply = s.sim.supply || {};
  const latched = s.operator.interlock_state === 1;
  const granted = events.some((e) => e.kind === "reset_granted");
  const restored = events.some((e) => e.kind === "supply_restored");
  const did = accepted.length ? `The attacker ${joinAnd(accepted.map((x) => stepWords(x, true)))}.` : "";
  const tried = `The attacker tried to ${joinAnd(steps.map((x) => stepWords(x, false)))}.`;
  const count = (n) => NUMBER[n] || String(n);

  if (overflowed) {
    const bypassed = s.guard.mode !== "enforce", unmonitored = !s.verifier.armed;
    const supplyLost = supply.in_service === false || events.some((e) => e.kind === "supply_lost");
    return { outcome: "overflow", parts: [
      ["System Compromised", did || tried],
      ["No Security Intervention", `${bypassed ? "Unauthorised commands were not blocked" : "Some commands got through"}` +
        `${unmonitored ? ", and the manipulation went undetected with independent monitoring switched off." : "."}`],
      ["Facility Disrupted", `The reservoir overflowed${supplyLost ? " and downstream water supply stopped." : "."}`]] };
  }
  if (detected) {
    const outcome = latched
      ? (supply.in_service ? "Overflow was prevented. The plant is draining to a safe level." : "Overflow was prevented. Water supply was paused pending authorised recovery.")
      : granted && restored ? "Overflow was prevented. Water supply was paused, then restored after a successful safety reset."
      : granted ? "Overflow was prevented. A safety reset was granted and automatic control resumed."
      : "Overflow was prevented.";
    return { outcome: "contained", parts: [
      [accepted.length ? "Attack Succeeded Initially" : "Attack Attempted", did || tried],
      ["Verifier Intervened", "The Verifier detected an inconsistency between the reported water level and the measured water flows, triggering the PLC's safety system." +
        (refusedByPlc ? ` The PLC then refused the remaining ${refusedByPlc === 1 ? "malicious command" : `${count(refusedByPlc)} malicious commands`}.` : "")],
      ["Facility Secured", outcome]] };
  }
  if (blocked && !accepted.length) {
    const all = blocked === steps.length ? `All ${count(blocked)}` : capital(count(blocked));
    return { outcome: "blocked", parts: [
      ["Attack Attempted", tried],
      ["Guard Intervened", `${all} malicious command${blocked === 1 ? " was" : "s were"} rejected before reaching the PLC.`],
      ["Facility Remained Operational", supply.in_service && !supply.interruptions
        ? `Water supply was maintained at ${fmt(supply.supplied_lps, 0)} L/s.` : "Water supply was interrupted during this run."]] };
  }
  return { outcome: "running", parts: [
    ["Attack Under Way", did || "The attack has started."], ["No Intervention Yet", "No protection has acted so far."],
    ["Outcome So Far", supply.in_service ? "Water supply is maintained." : "Water supply is interrupted."]] };
}

function openSummary() {
  if (!app.state || !summarise(app.events, app.state)) return;
  closePopover();
  $("sum-title").textContent = "Attack Summary";
  $("summary").hidden = false;
  refreshSummary();
  placePopover($("summary"));
}

/** While open, the summary follows the run: a later safety reset and supply restoration are reflected. */
function refreshSummary() {
  if ($("summary").hidden || app.replay || !app.state) return;
  const summary = summarise(app.events, app.state);
  if (!summary) return;
  const html = summary.parts.map(([head, body]) => `<li><b>${escapeHtml(head)}</b><span>${escapeHtml(body)}</span></li>`).join("");
  if ($("sum-parts").dataset.html !== html) { $("sum-parts").dataset.html = html; $("sum-parts").innerHTML = html; }
  $("summary").dataset.outcome = summary.outcome;
}

function closeSummary() {
  $("summary").hidden = true;
}

/* ------------------------------------------------------------ recorded replay (read-only) */
/**
 * Replays this run from the twin's own recording (frames at 10 per second, and the recorded events).
 * Nothing is sent to the plant: the page simply draws recorded frames instead of live ones, and
 * operational controls are disabled until it returns to live.
 */
const STAGE_KINDS = new Set(["attack", "attack_step", "anomaly", "trip", "recovery", "overflow", "supply_lost", "supply_restored",
  "reset_refused", "reset_granted", "release"]);
const SPEEDS = [1, 0.5, 0.25];

async function startReplay() {
  let data;
  try { data = await (await fetch("/api/replay")).json(); } catch (error) { data = null; }
  if (!data || !data.frames || data.frames.length < 2 || data.run !== app.run) {
    notify("Nothing to Replay", "This run has no recording yet.", false, 4000);
    return;
  }
  const frames = data.frames, events = data.events;
  const attack = events.find((e) => e.kind === "attack");
  const start = Math.max(frames[0].time, (attack ? attack.time : frames[0].time) - 3);
  const end = frames[frames.length - 1].time;
  const stages = [start, ...events.filter((e) => STAGE_KINDS.has(e.kind) && e.time >= start).map((e) => e.time)];
  closeSummary();
  closePopover();
  openTimeline(false);
  app.replay = { frames, events, start, end, stages, clock: start, speed: 0.5, playing: true, fired: 0, past: [], state: frames[0] };
  document.body.classList.add("replaying");
  $("replay-bar").hidden = false;
  seekReplay(start);
}

function frameAt(frames, clock) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].time <= clock) lo = mid; else hi = mid - 1;
  }
  return frames[lo];
}

/** Jump to a moment: the scene starts afresh there, and only later events animate. */
function seekReplay(clock) {
  const r = app.replay;
  r.clock = Math.max(r.start, Math.min(r.end, clock));
  r.past = r.events.filter((e) => e.time <= r.clock);
  r.fired = r.past.length;
  app.attackWrites = {};
  for (const e of r.past) {
    if (e.kind === "command" && e.decision && e.decision.source !== app.addresses.hmi && e.decision.function_code !== 3
        && e.decision.decision !== "deny") app.attackWrites[e.decision.address] = e.time * 1000;
  }
  r.state = frameAt(r.frames, r.clock);
  resetSceneMemory();
  renderReplayBar();
}

function stepReplay(dt) {
  const r = app.replay;
  if (r.playing) {
    r.clock = Math.min(r.end, r.clock + dt * r.speed);
    if (r.clock >= r.end) r.playing = false;
  }
  while (r.fired < r.events.length && r.events[r.fired].time <= r.clock) {
    const event = r.events[r.fired++];
    r.past.push(event);
    animateEvent(event);
  }
  r.state = frameAt(r.frames, r.clock);
  renderReplayBar();
}

function replayStage(direction) {
  const r = app.replay;
  if (!r) return;
  // Stages are entered 0.3 s early, so "next" looks beyond the stage the clock is about to reach.
  const target = direction > 0 ? r.stages.find((t) => t - 0.3 > r.clock + 0.05) : [...r.stages].reverse().find((t) => t < r.clock - 1.0);
  seekReplay((target ?? (direction > 0 ? r.end : r.start)) - (direction > 0 ? 0.3 : 0));
}

function renderReplayBar() {
  const r = app.replay;
  setText($("rp-play"), r.playing ? "Pause" : r.clock >= r.end ? "Replay" : "Play");
  setText($("rp-speed"), `${r.speed}×`);
  setText($("rp-time"), `${clock(r.clock - r.start)} / ${clock(r.end - r.start)}`);
}

function stopReplay() {
  if (!app.replay) return;
  app.replay = null;
  app.attackWrites = {};
  document.body.classList.remove("replaying");
  $("replay-bar").hidden = true;
  resetSceneMemory();
}

/* ------------------------------------------------------------ configurations (lab experiments) */
const MODE_BY_ID = (id) => app.modes.find((m) => m.id === id);

function renderConfigMenu() {
  const menu = $("config-menu");
  menu.innerHTML = app.modes.map((m) =>
    `<button role="menuitemradio" data-mode="${m.id}"><b>${m.label}${m.lab ? " <em>lab</em>" : ""}</b><span>${m.summary}</span></button>`).join("");
  for (const item of menu.querySelectorAll("button")) {
    item.onclick = () => { menu.hidden = true; changeConfiguration(item.dataset.mode); };
  }
}

/** Any configuration change starts a fresh run of that configuration (the backend resets the plant). */
function changeConfiguration(mode) {
  clearPresentation();
  post("/api/reset", mode ? { mode } : {});
}

/** Close every panel and forget the previous run's presentation state (also done on the demo-reset event). */
function clearPresentation() {
  stopReplay();
  closePopover();
  closeSummary();
  openTimeline(false);
  app.story = 0;
  app.storyOutcome = null;
  app.attackWrites = {};
  app.timelineIndex = null;
  document.body.classList.remove("guided");
  resetSceneMemory();
}

function renderConfig(s) {
  const mode = MODE_BY_ID(s.mode);
  if (!mode) return;
  setText($("config-label"), mode.label);
  $("config").classList.toggle("lab", mode.lab);
  $("lab-badge").hidden = !mode.lab;
  for (const item of document.querySelectorAll("#config-menu button")) item.setAttribute("aria-checked", String(item.dataset.mode === s.mode));
}

/* ------------------------------------------------------------ timeline (recorded events) */
const KIND_LABEL = {
  attack: "Attack", attack_step: "Attack Command", command: "Command Security", anomaly: "Anomaly Detected",
  consistent: "Readings Consistent", trip: "Safety Trip", recovery: "Recovery Complete", release: "Interlock Released",
  reset_granted: "Reset Granted", reset_refused: "Reset Refused", overflow: "Overflow", operator: "Operator", demo: "Demo Reset",
  supply_lost: "Supply Interrupted", supply_restored: "Supply Restored",
};

/** Why each kind of event matters, shown when it is selected in the timeline (on request only). */
const KIND_WHY = {
  command: (e) => e.decision.decision === "deny" ? "Guard refused it before it reached the PLC."
    : e.decision.decision === "would_deny" ? "Guard is bypassed in this lab configuration, so it only logged the command."
    : "Within Guard's policy, so it was forwarded to the PLC.",
  attack_step: (e) => e.step.accepted ? "The PLC acted on it." : "It had no effect on the plant.",
  anomaly: () => "The reported level contradicts the water the flow meters measured in and out.",
  trip: () => "The PLC closed the inlet, revoked the override and locked out valve and pump commands.",
  recovery: () => "The pump stopped at a safe level; the plant holds until an authorised reset.",
  reset_refused: () => "The PLC releases the interlock only when every reset condition holds.",
  reset_granted: () => "Every reset condition held, so automatic control resumed.",
  overflow: () => "The real level reached the rim while the operator still saw a normal value.",
  supply_lost: () => "The downstream demand is served only by the outlet pump.",
  supply_restored: () => "The pump is running again.",
};

/** Wall-clock time of an event, HH:MM:SS in the laptop's local time zone (the precise value stays in the event). */
const clockTime = (seconds, millis = false) => {
  const date = new Date(seconds * 1000);
  const text = date.toLocaleTimeString("en-GB", { hour12: false });
  return millis ? `${text}.${String(date.getMilliseconds()).padStart(3, "0")}` : text;
};

function timeZoneLabel() {
  const minutes = -new Date().getTimezoneOffset(), sign = minutes >= 0 ? "+" : "-", abs = Math.abs(minutes);
  return `Local time, UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function renderTimeline() {
  const html = app.events.map((e, i) =>
    `<li class="ev-${e.level} kind-${e.kind}${i === app.timelineIndex ? " current" : ""}" data-i="${i}">` +
    `<time datetime="${new Date(e.time * 1000).toISOString()}">${clockTime(e.time)}</time><b>${KIND_LABEL[e.kind] || e.source}</b><span>${escapeHtml(e.text)}</span></li>`).join("");
  for (const list of [$("timeline-list"), $("event-log")]) {
    if (list.dataset.html === html) continue;
    list.dataset.html = html;
    list.innerHTML = html;
    for (const item of list.querySelectorAll("li")) item.onclick = () => inspect(Number(item.dataset.i));
  }
  $("event-log").scrollTop = $("event-log").scrollHeight;
}

function openTimeline(on) {
  $("timeline").hidden = !on;
  $("btn-timeline").setAttribute("aria-pressed", String(on));
  if (on && app.timelineIndex === null && app.events.length) inspect(0);
}

/** Step-by-step inspection of a recorded event: its facts, and the equipment involved. */
function inspect(index) {
  if (!app.events.length) return;
  app.timelineIndex = Math.max(0, Math.min(app.events.length - 1, index));
  const e = app.events[app.timelineIndex];
  const attack = app.events.find((x) => x.kind === "attack");
  const facts = [["Recorded", `${clockTime(e.time, true)} (${timeZoneLabel()})`], ["Run", String(e.run ?? "--")], ["Source", e.source]];
  if (attack && e.time >= attack.time) facts.push(["After attack start", `+${(e.time - attack.time).toFixed(3)} s`]);
  if (e.decision) {
    const d = e.decision;
    facts.push(["From", d.source], ["Modbus", `function ${d.function_code}${d.address === null ? "" : `, register HR${d.address}`}`],
      ["Decision", d.decision.replace("_", " ")], ...(d.rule ? [["Rule", `${d.rule}: ${d.reason}`]] : []),
      ...(d.exception_code ? [["Exception", String(d.exception_code).padStart(2, "0")]] : []),
      ...(d.technique ? [["ATT&CK", d.technique]] : []));
  }
  if (e.residual !== undefined && e.residual !== null) {
    facts.push(["Expected change", `${fmt(e.expected, 2)} pp`], ["Reported change", `${fmt(e.observed, 2)} pp`], ["Mismatch", `${fmt(e.residual, 2)} pp`]);
  }
  if (e.step) facts.push(["Step", `${e.step.step}: ${e.step.title}`], ["Result", e.step.accepted ? "accepted" : e.step.detail]);
  if (e.reset_status !== undefined) facts.push(["RESET_STATUS", String(e.reset_status)]);
  const why = KIND_WHY[e.kind] && KIND_WHY[e.kind](e);
  $("inspect").innerHTML = `<h3>${KIND_LABEL[e.kind] || e.source}</h3><p>${escapeHtml(e.text)}</p>` +
    (why ? `<p class="why">${escapeHtml(why)}</p>` : "") +
    `<dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(String(v))}</dd>`).join("")}</dl>`;
  setText($("inspect-pos"), `${app.timelineIndex + 1} / ${app.events.length}`);
  const involved = { command: "guard", anomaly: "verifier", consistent: "verifier", trip: "plc", recovery: "plc", release: "plc",
    reset_granted: "plc", reset_refused: "plc", overflow: "reservoir", attack: "attacker", attack_step: "attacker", operator: "hmi",
    supply_lost: "downstream", supply_restored: "downstream" }[e.kind];
  app.selected = involved || null;
  renderTimeline();
}

/* ------------------------------------------------------------ engineer view */
const net = {};

/** Network diagram with dual-homed components spanning their networks. */
function buildArchitecture() {
  const svg = $("network");
  const rows = [["Control network", "172.20.0.0/24 · attacker can reach", 10],
                ["Plant network", "172.21.0.0/24 · Guard to PLC only", 92],
                ["Safety network", "172.22.0.0/24 · trusted, independent", 174]];
  for (const [name, note, y] of rows) {
    el("rect", { x: 6, y, width: 988, height: 74, rx: 10, class: "zone" }, svg);
    label(svg, [20, y + 30], name, "net-label", "start");
    label(svg, [20, y + 52], note, "net-note", "start");
  }
  const box = (x, y, w, h, cls, lines) => {
    el("rect", { x, y, width: w, height: h, rx: 8, class: `arch-box ${cls}` }, svg);
    const top = y + h / 2 - (lines.length - 1) * 8;
    lines.forEach((text, i) => label(svg, [x + w / 2, top + i * 17 + 5], text, i === 0 ? "node-label" : "node-ip"));
  };
  const link = (d, cls, id) => {
    const path = el("path", { d, class: `wire ${cls}` }, svg);
    if (id) net[id] = path;
  };
  link("M590,47 H640", "control", "hmi");
  link("M360,70 V80 H640", "control", "attacker");
  link("M805,129 H835", "control", "plant");
  link("M590,211 H640", "safety", "meters");
  link("M770,211 H835", "safety", "safety");
  box(290, 24, 140, 46, "attacker", ["Attacker", app.addresses.attacker || ""]);
  box(450, 24, 140, 46, "hmi", ["Operator HMI", app.addresses.hmi || ""]);
  box(640, 20, 165, 136, "guard", ["Guard", "control side .20.0.10", "plant side .21.0.10", "proxy, not a router"]);
  box(835, 102, 158, 136, "plc", ["PLC", "plant port .21.0.30", "safety port .22.0.30", "no forwarding"]);
  box(450, 188, 140, 46, "meters", ["Flow meters", "safety :5020"]);
  box(640, 188, 130, 46, "verifier", ["Verifier", app.addresses.verifier || ""]);
}

function renderArchitecture(opLive, vLive) {
  if (!net.hmi) return;
  net.hmi.classList.toggle("live", opLive);
  net.plant.classList.toggle("live", opLive);
  net.safety.classList.toggle("safe", vLive);
  net.meters.classList.toggle("safe", vLive);
}

const RESET_TEXT = {
  1: "Reset Granted: automatic control resumed.",
  2: "Reset Refused: a forced reading is still active.",
  3: "Reset Refused: the Verifier needs 10 s of consistent readings.",
  4: "Reset Refused: the level must be between 40% and 70%.",
};

function setChip(node, text, kind) {
  setText(node, text);
  node.className = "chip " + (kind || "");
}

function renderPanels(s, opLive, vLive) {
  const op = s.operator;
  const level = op.level_reported / 10;
  setText($("op-level"), opLive ? fmt(level) : "--.-");
  $("op-fill").style.height = opLive ? `${level}%` : "0";
  if (!opLive) setChip($("op-level-state"), "No Data from PLC", "bad");
  else if (level >= 90) setChip($("op-level-state"), "High Level", "bad");
  else if (level < 20) setChip($("op-level-state"), "Low Level", "warn");
  else setChip($("op-level-state"), "Level Normal", "ok");
  setText($("op-inlet"), opLive ? (op.inlet_cmd ? "OPEN" : "CLOSED") : "--");
  setText($("op-pump"), opLive ? (op.pump_cmd ? "RUNNING" : "STOPPED") : "--");
  setText($("op-setpoints"), opLive ? `${op.sp_low / 10}–${op.sp_high / 10}%` : "--");
  setText($("op-interlock"), opLive ? (op.interlock_state ? "Tripped (Latched)" : "Normal") : "--");
  $("op-interlock").classList.toggle("bad-text", opLive && op.interlock_state === 1);
  setText($("op-reset-status"), op.interlock_state || op.reset_status === 1 ? (RESET_TEXT[op.reset_status] || "") : "");
  setText($("op-source"), `Modbus reads through Guard from ${app.addresses.hmi || "the HMI"}, 5 per second` +
    (op.age !== null && op.age !== undefined ? ` · ${fmt(op.age, 1)} s old` : ""));

  const g = s.guard, counts = g.counts || {};
  if (!g.connected) setChip($("guard-mode"), "No Link", "bad");
  else if (g.mode === "enforce") setChip($("guard-mode"), "Enforcing", "ok");
  else setChip($("guard-mode"), "Monitor Only (Lab)", "warn");
  setText($("guard-denied"), String(counts.deny || 0));
  setText($("guard-would"), String(counts.would_deny || 0));
  setText($("guard-allowed"), String(counts.allow || 0));
  $("guard-card").dataset.state = counts.deny > 0 ? "blocking" : g.mode === "enforce" ? "on" : "off";
  const recent = (g.recent || []).slice(0, 4).map((d) => {
    const verb = { deny: "REJECTED", would_deny: "WOULD REJECT", allow: "ALLOWED" }[d.decision];
    const reg = d.address === null ? "" : ` HR${d.address}`;
    return `<li class="${d.decision}"><b>${verb}</b> fc${d.function_code}${reg} from ${d.source}${d.rule ? ` · rule ${d.rule}` : ""}</li>`;
  }).join("");
  if ($("guard-recent").dataset.html !== recent) { $("guard-recent").dataset.html = recent; $("guard-recent").innerHTML = recent; }

  const v = s.verifier;
  if (!v.link) setChip($("verifier-mode"), "No Link", "bad");
  else if (!v.armed) setChip($("verifier-mode"), "Off (Lab)", "");
  else if (!v.connected) setChip($("verifier-mode"), "No Safety Data", "bad");
  else setChip($("verifier-mode"), "Checking 5×/s", "ok");
  $("verifier-card").dataset.state = v.armed && v.alarm ? "alarm" : vLive ? "on" : "off";
  bar("bar-expected", vLive ? v.expected : null, 6);
  bar("bar-observed", vLive ? v.observed : null, 6);
  setText($("v-expected"), vLive && v.expected !== null ? `${v.expected >= 0 ? "+" : ""}${fmt(v.expected, 2)}` : "--");
  setText($("v-observed"), vLive && v.observed !== null ? `${v.observed >= 0 ? "+" : ""}${fmt(v.observed, 2)}` : "--");
  const residual = vLive ? v.residual : null;
  setText($("v-residual"), residual === null || residual === undefined ? "--" : `${fmt(residual, 2)} pp`);
  const rb = $("bar-residual");
  rb.style.width = residual === null || residual === undefined ? "0" : `${Math.min(100, (residual / 3) * 100)}%`;
  rb.classList.toggle("over", residual > (v.threshold || 1));
  const dots = $("streak").children;
  for (let i = 0; i < dots.length; i++) dots[i].classList.toggle("on", vLive && v.streak > i);
  $("verifier-alarm").hidden = !(v.armed && v.alarm);

  const latched = opLive && op.interlock_state === 1;
  if (!opLive) setChip($("il-state"), "Unknown", "");
  else setChip($("il-state"), latched ? "Latched" : "Ready", latched ? "bad" : "ok");
  $("interlock-card").dataset.state = latched ? (op.pump_cmd ? "recovering" : "holding") : "ready";
  setText($("il-text"), latched && op.pump_cmd ? "Recovering: inlet closed, overrides revoked, pump draining to 55%. Valve, pump and override writes refused (exception 01)."
    : latched ? "Holding at a safe level. Reset needs: no override, Verifier consistent for 10 s, level 40–70%."
    : "PLC logic on the safety side. It latches on a trip request; only a reset request that meets its conditions releases it.");
  renderConsole(s.attack);
}

function bar(id, value, range) {
  const node = $(id);
  if (value === null || value === undefined) { node.style.width = "0"; return; }
  const width = Math.min(50, (Math.abs(value) / range) * 50);
  node.style.width = `${width}%`;
  node.style.left = value >= 0 ? "50%" : `${50 - width}%`;
}

function renderConsole(attack) {
  const box = $("attack-console");
  const key = JSON.stringify([attack.running, attack.started, attack.steps.length, attack.available]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  if (!attack.started) {
    box.innerHTML = `<p class="muted">${attack.available ? "Idle. Press <kbd>A</kbd> to run the attack script on the attacker machine." : "Attacker machine not connected."}</p>`;
    return;
  }
  const lines = [`<p class="muted">$ python -m attack   # target: Guard ${app.addresses.guard || ""}</p>`];
  for (const step of attack.steps) {
    lines.push(`<p class="step">STEP ${step.step}: ${escapeHtml(step.title)}</p>`);
    lines.push(step.accepted ? `<p class="accepted">ACCEPTED</p>` : `<p class="blocked">BLOCKED</p><p>${escapeHtml(step.detail)}</p>`);
  }
  lines.push(`<p class="muted">${attack.running ? "sending…" : `${attack.steps.filter((x) => x.accepted).length} of ${attack.steps.length} commands accepted.`}</p>`);
  box.innerHTML = lines.join("");
  box.scrollTop = box.scrollHeight;
}

function renderState(state) {
  const panel = document.querySelector(".scene-panel");
  if (panel.dataset.state !== state.id) panel.dataset.state = state.id;
  const banner = $("banner");
  banner.hidden = !state.banner;
  setText(banner, state.banner);
}

/* ------------------------------------------------------------ helpers */
function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function setView(engineer) {
  document.body.classList.toggle("demo", !engineer);
  setText($("view-label"), engineer ? "Presentation Mode" : "Engineer View");
  $("btn-view").setAttribute("aria-pressed", String(engineer));
  try { localStorage.setItem("hydroshield-view", engineer ? "engineer" : "demo"); } catch (error) { /* storage unavailable */ }
}

function initialView() {
  const fromUrl = new URLSearchParams(location.search).get("view");
  if (fromUrl) return fromUrl === "engineer";
  try { return localStorage.getItem("hydroshield-view") === "engineer"; } catch (error) { return false; }
}

/* ------------------------------------------------------------ main loop */
function frame(now) {
  const dt = Math.min(0.1, (now - app.lastFrame) / 1000);
  app.lastFrame = now;
  const stale = !app.state || performance.now() - app.receivedAt > STALE_MS;
  $("offline").hidden = !stale || !app.everConnected;
  const link = $("link");
  link.className = "link-state " + (stale ? "down" : "live");
  setText(link, stale ? (app.everConnected ? "Disconnected" : "Connecting…") : "Live");
  if (app.replay) stepReplay(dt);
  if (app.state && (!stale || app.replay)) {
    const s = shown();
    const opLive = isLive(s.operator);
    const vLive = s.verifier.link && s.verifier.armed && s.verifier.connected && s.verifier.age < 1;
    renderScene(dt, s, false, { outputColour, selected: app.selected });
    app.drawn = { sim: s.sim, at: performance.now(), stale: false, replay: Boolean(app.replay) };   // for the automated checks
    const state = plantState(s, opLive);
    renderState(state);
    renderHud(s, state, opLive);
    renderConfig(app.state);
    renderArchitecture(opLive, vLive);
    renderPanels(s, opLive, vLive);
    setText($("sim-level"), `${fmt(s.sim.actual_level)}%`);
    setText($("sim-spill"), `${Math.round(s.sim.spilled_litres || 0).toLocaleString("en-GB")} L`);
    const supply = s.sim.supply;
    setText($("sim-supply"), !supply ? "--" : supply.in_service ? `${fmt(supply.supplied_lps, 0)} L/s` : `off ${clock(supply.outage_s)}`);
    const live = app.state.attack;
    $("btn-attack").disabled = Boolean(app.replay) || !live.available || live.running || app.launching;
    $("btn-interlock").disabled = Boolean(app.replay);
    refreshPopover();
    refreshSummary();
  }
  requestAnimationFrame(frame);
}

function connect() {
  const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.type === "hello") {
      app.modes = data.modes;
      app.addresses = data.addresses || {};
      app.events = data.events || [];
      if (app.events.length) app.run = app.events[app.events.length - 1].run;
      if (!net.hmi) buildArchitecture();
      $("tz-note").textContent = timeZoneLabel();
      renderConfigMenu();
      renderTimeline();
    } else if (data.type === "state") {
      if (app.run === null) app.run = data.run;
      app.state = data;
      app.receivedAt = performance.now();
      app.everConnected = true;
      app.latencyMs = data.sim && data.sim.time ? Date.now() - data.sim.time * 1000 : null;
    } else if (data.type === "event") {
      if (data.kind === "demo") {
        // Any reset (button, key, configuration menu, API or the evaluation) starts a new run:
        // a clean screen, the story at its first stage, and only this run's events from now on.
        app.run = data.run;
        app.events = [];
        clearPresentation();
      } else if (app.run !== null && data.run !== app.run) {
        return;                    // a late event from a previous run
      }
      app.events.push(data);
      renderTimeline();
      if (!app.replay) animateEvent(data);
    }
  };
  socket.onclose = () => setTimeout(connect, 1000);
}

async function post(path, body = {}) {
  try {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return await response.json();
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

function nextMode() {
  if (!app.modes.length || !app.state) return;
  const index = app.modes.findIndex((m) => m.id === app.state.mode);
  changeConfiguration(app.modes[(index + 1) % app.modes.length].id);
}

function wireControls() {
  $("btn-attack").onclick = launchAttack;
  $("btn-reset").onclick = () => changeConfiguration(null);
  $("btn-view").onclick = () => setView(document.body.classList.contains("demo"));
  $("btn-timeline").onclick = () => openTimeline($("timeline").hidden);
  $("btn-interlock").onclick = async () => { if (!app.replay) resetFeedback(await post("/api/interlock-reset")); };
  $("sum-close").onclick = closeSummary;
  $("sum-replay").onclick = startReplay;
  $("rp-play").onclick = () => {
    const r = app.replay;
    if (r.clock >= r.end) seekReplay(r.start);
    r.playing = !r.playing || r.clock <= r.start;
  };
  $("rp-prev").onclick = () => replayStage(-1);
  $("rp-next").onclick = () => replayStage(1);
  $("rp-speed").onclick = () => { const r = app.replay; r.speed = SPEEDS[(SPEEDS.indexOf(r.speed) + 1) % SPEEDS.length]; };
  $("rp-live").onclick = stopReplay;
  for (const [pill, id] of [["def-guard", "guard"], ["def-verifier", "verifier"], ["def-interlock", "safety"]]) {
    $(pill).onclick = () => select(id);
  }
  $("config").onclick = () => { $("config-menu").hidden = !$("config-menu").hidden; };
  $("story-next").onclick = storyNext;
  $("timeline-close").onclick = () => openTimeline(false);
  $("inspect-prev").onclick = () => inspect((app.timelineIndex ?? 0) - 1);
  $("inspect-next").onclick = () => inspect((app.timelineIndex ?? -1) + 1);
  $("scene").addEventListener("click", (event) => {
    const part = event.target.closest(".component");
    $("tip").hidden = true;
    if (part) select(part.dataset.id);
    else closePopover();
  });
  $("scene").addEventListener("mousemove", (event) => showTip(event.target.closest(".component"), event));
  $("scene").addEventListener("mouseleave", () => { $("tip").hidden = true; });
  $("scene").addEventListener("keydown", (event) => {
    const part = event.target.closest && event.target.closest(".component");
    if (part && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); select(part.dataset.id); }
  });
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const key = event.key.toLowerCase();
    const demo = document.body.classList.contains("demo");
    if (key === "escape") { closePopover(); closeSummary(); $("config-menu").hidden = true; }
    else if (key === "m") nextMode();
    else if (key === "a") launchAttack();
    else if (key === "r") $("btn-reset").onclick();
    else if (key === "i") $("btn-interlock").onclick();
    else if (key === "d") setView(demo);
    else if (key === "t" && demo) { if ($("summary").hidden) openSummary(); else closeSummary(); }
    else if (key === "t") openTimeline($("timeline").hidden);
    else if (app.replay && key === " ") { event.preventDefault(); $("rp-play").onclick(); }
    else if (!$("timeline").hidden && key === "arrowleft") inspect((app.timelineIndex ?? 0) - 1);
    else if (!$("timeline").hidden && key === "arrowright") inspect((app.timelineIndex ?? -1) + 1);
  });
}

buildScene($("scene"));
setView(initialView());
wireControls();
connect();
requestAnimationFrame(frame);
