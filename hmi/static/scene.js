"use strict";
/*
 * Isometric facility rendered from simulation telemetry. Geometry is built once.
 * Signals represent recorded events or output changes; continuous flows represent measured activity.
 * Rendered state is exposed through data attributes for automated validation.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const SCALE = 30, OX = 470, OY = 330, COS = Math.cos(Math.PI / 6), SIN = 0.5;
const TANK_R = 2.6, TANK_H = 5.4;
const RX = TANK_R * SCALE * Math.SQRT2 * COS, RY = TANK_R * SCALE * Math.SQRT2 * SIN;
const TOP = OY - TANK_H * SCALE;
const FLOW_PX_PER_LPS = 0.65;
const GRAVITY = 760;
const MAX_PARTICLES = 180;
const VALVE_X = -4.4;

const iso = (x, y, z = 0) => [OX + (x - y) * COS * SCALE, OY + (x + y) * SIN * SCALE - z * SCALE];
const levelZ = (percent) => (Math.max(0, Math.min(100, percent)) / 100) * TANK_H;
const levelY = (percent) => OY - levelZ(percent) * SCALE;
const pts = (list) => list.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
const sceneFmt = (value, digits = 1) => (value === null || value === undefined ? "--" : Number(value).toFixed(digits));

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (parent) parent.appendChild(node);
  return node;
}

function label(parent, [x, y], text, cls = "lbl", anchor = "middle") {
  const t = el("text", { x, y, class: cls, "text-anchor": anchor }, parent);
  t.textContent = text;
  return t;
}

const scene = {
  flows: {}, time: 0, shownLevel: null, lastSpill: 0, spillAt: 0, spillRate: 0,
  emitDebt: { spill: 0, spray: 0 }, last: {}, routes: {}, parts: {}, packets: [],
};

/* ------------------------------------------------------------ building blocks */
function isoBox(parent, x0, x1, y0, y1, z0, z1, cls) {
  const g = el("g", { class: cls }, parent);
  el("polygon", { points: pts([iso(x0, y1, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x0, y1, z1)]), class: "face-left" }, g);
  el("polygon", { points: pts([iso(x1, y0, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x1, y0, z1)]), class: "face-right" }, g);
  el("polygon", { points: pts([iso(x0, y0, z1), iso(x1, y0, z1), iso(x1, y1, z1), iso(x0, y1, z1)]), class: "face-top" }, g);
  return g;
}

/** A selectable component: a group the user can click, with a name for the popover. */
function component(parent, id, name) {
  const g = el("g", { class: "component", "data-id": id, tabindex: 0, role: "button", "aria-label": name }, parent);
  scene.parts[id] = g;
  return g;
}

function pipe(parent, points, id) {
  parent = el("g", {}, parent);
  const d = "M" + points.map((p) => iso(...p).map((v) => v.toFixed(1)).join(",")).join(" L");
  el("path", { d, class: "pipe-shadow", transform: "translate(3,6)" }, parent);
  el("path", { d, class: "pipe-body" }, parent);
  const wet = el("path", { d, class: "pipe-wet" }, parent);
  const slow = el("path", { d, class: "pipe-flow-wide" }, parent);
  const fast = el("path", { d, class: "pipe-flow" }, parent);
  el("path", { d, class: "pipe-shine", transform: "translate(-1.5,-3)" }, parent);
  for (const p of points.slice(1, -1)) {
    const [x, y] = iso(...p);
    el("circle", { cx: x, cy: y, r: 9, class: "flange" }, parent);
  }
  return { wet, slow, fast, id, group: parent };
}

/** A cable along world points; returns the path so packets can travel on it. */
function cable(parent, id, points, cls) {
  const d = "M" + points.map((p) => iso(...p).map((v) => v.toFixed(1)).join(",")).join(" L");
  el("path", { d, class: `cable-under ${cls}` }, parent);
  const path = el("path", { d, class: `cable ${cls}`, "data-route": id }, parent);
  const flow = el("path", { d, class: `cable-flow ${cls}` }, parent);
  scene.routes[id] = { path, flow, length: 0 };
  return path;
}

function xzPlane(parent, x, y, z) {
  const [ox, oy] = iso(x, y, z);
  return el("g", { transform: `matrix(${COS * SCALE},${SIN * SCALE},0,${-SCALE},${ox},${oy})` }, parent);
}

function lamp(parent, [x, y], r = 6) {
  el("circle", { cx: x, cy: y, r: r + 3, fill: "#020617", stroke: "#334155", "stroke-width": 2 }, parent);
  return el("circle", { cx: x, cy: y, r, class: "lamp" }, parent);
}

function tag(parent, [x, y], text, cls = "tag-name") {
  return label(parent, [x, y], text, `${cls} halo`);
}

/** The front part of an ellipse centred on the tank axis, from x = OX + f0*rx to OX + f1*rx. */
function frontArc(cy, rx, ry, f0, f1) {
  const y = (f) => cy + ry * Math.sqrt(Math.max(0, 1 - f * f));
  return `M${OX + f0 * rx},${y(f0)} A${rx},${ry} 0 0 0 ${OX + f1 * rx},${y(f1)}`;
}

const arcPath = (cy, rx, ry, front = true) => `M${OX - rx},${cy} A${rx},${ry} 0 0 ${front ? 0 : 1} ${OX + rx},${cy}`;

function surfacePoints(cy, amplitude) {
  const points = [], t = scene.time;
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const wave = amplitude * (0.5 * Math.sin(7 * a + 3.1 * t) + 0.3 * Math.sin(11 * a - 4.3 * t) + 0.2 * Math.sin(17 * a + 5.9 * t));
    points.push([OX + Math.cos(a) * (RX - 3), cy + Math.sin(a) * (RY - 2) + wave]);
  }
  return points;
}

function waterPaths(cy, amplitude) {
  const ring = surfacePoints(cy, amplitude);
  const back = ring.slice(32).concat([ring[0]]);
  const body = `M${OX - RX + 3},${OY} A${RX - 3},${RY - 2} 0 0 0 ${OX + RX - 3},${OY} L${ring[0][0].toFixed(1)},${ring[0][1].toFixed(1)} ` +
               `L${pts(back.reverse())} Z`;
  return { body, surface: "M" + pts(ring) + "Z" };
}

/* ------------------------------------------------------------ particles */
const particles = { free: [], live: [], rings: [] };

function emit(kind, x, y, vx, vy, groundY, radius) {
  if (particles.live.length >= MAX_PARTICLES) return;
  const node = particles.free.pop() || el("circle", { class: "drop" }, particles.layer);
  node.setAttribute("r", radius);
  node.style.display = "";
  particles.live.push({ node, kind, x, y, vx, vy, groundY });
}

function ring(x, y, size, kind) {
  const node = el("ellipse", { cx: x, cy: y, class: kind === "pool" ? "pool-ring" : "ripple" }, particles.ringLayer);
  particles.rings.push({ node, age: 0, size, life: kind === "pool" ? 0.9 : 0.6 });
}

function stepParticles(dt) {
  for (const p of particles.live) {
    p.vy += GRAVITY * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y >= p.groundY) {
      p.dead = true;
      if (p.kind === "spill" && Math.random() < 0.25) ring(p.x, p.groundY, 12 + Math.random() * 9, "pool");
      else if (p.kind === "spray" && Math.random() < 0.25) ring(p.x, p.groundY, 9, "ripple");
    }
    p.node.setAttribute("cx", p.x.toFixed(1));
    p.node.setAttribute("cy", p.y.toFixed(1));
  }
  for (const p of particles.live.filter((q) => q.dead)) {
    p.node.style.display = "none";
    particles.free.push(p.node);
  }
  particles.live = particles.live.filter((q) => !q.dead);
  for (const r of particles.rings) {
    r.age += dt;
    const f = r.age / r.life;
    r.node.setAttribute("rx", (4 + f * r.size).toFixed(1));
    r.node.setAttribute("ry", (2 + f * r.size * 0.55).toFixed(1));
    r.node.setAttribute("opacity", Math.max(0, 0.55 * (1 - f)).toFixed(2));
  }
  for (const r of particles.rings.filter((q) => q.age >= q.life)) r.node.remove();
  particles.rings = particles.rings.filter((q) => q.age < q.life);
}

/* Bubbles under the inflow jet and ripple rings on the surface: both exist only while water really flows in. */
const bubbles = { layer: null, live: [], free: [] };
const ripples = { layer: null, live: [], timer: 0 };

function emitBubble(x, y) {
  if (bubbles.live.length >= 48) return;
  const node = bubbles.free.pop() || el("circle", { class: "bubble" }, bubbles.layer);
  node.setAttribute("r", (0.8 + Math.random() * 1.8).toFixed(1));
  node.style.display = "";
  bubbles.live.push({ node, x, y, vy: -(26 + Math.random() * 34), phase: Math.random() * 6 });
}

function stepBubbles(dt, surfaceY) {
  for (const b of bubbles.live) {
    b.vy -= 40 * dt;
    b.y += b.vy * dt;
    b.phase += dt * 8;
    if (b.y <= surfaceY) b.dead = true;
    b.node.setAttribute("cx", (b.x + Math.sin(b.phase) * 1.5).toFixed(1));
    b.node.setAttribute("cy", b.y.toFixed(1));
  }
  for (const b of bubbles.live.filter((q) => q.dead)) {
    b.node.style.display = "none";
    bubbles.free.push(b.node);
  }
  bubbles.live = bubbles.live.filter((q) => !q.dead);
}

function spawnRipple(x, y, size, life, strength) {
  if (ripples.live.length >= 16) return;
  const node = el("ellipse", { cx: x, cy: y, class: "ripple-ring" }, ripples.layer);
  ripples.live.push({ node, size, life, strength, age: 0 });
}

function stepRipples(dt) {
  for (const r of ripples.live) {
    r.age += dt;
    const f = r.age / r.life, rx = 4 + r.size * Math.sqrt(f);
    r.node.setAttribute("rx", rx.toFixed(1));
    r.node.setAttribute("ry", (rx * 0.577).toFixed(1));
    r.node.setAttribute("opacity", Math.max(0, r.strength * (1 - f)).toFixed(2));
  }
  for (const r of ripples.live.filter((q) => q.age >= q.life)) r.node.remove();
  ripples.live = ripples.live.filter((q) => q.age < q.life);
}

/* ------------------------------------------------------------ build */
function buildScene(svg) {
  el("defs", {}, svg).innerHTML = SCENE_DEFS;
  scene.causticPattern = svg.querySelector("#p-caustic");

  el("ellipse", { cx: OX + 60, cy: OY + 10, rx: 470, ry: 250, fill: "url(#g-glow)" }, svg);

  // Ground: the facility pad and, off to the right, the control-room platform.
  isoBox(svg, -6.8, 6.8, -4.2, 4.2, -0.45, 0, "pad");
  const grid = el("g", { class: "pad-grid" }, svg);
  for (let x = -6; x <= 6; x += 2) el("line", { x1: iso(x, -4.2)[0], y1: iso(x, -4.2)[1], x2: iso(x, 4.2)[0], y2: iso(x, 4.2)[1] }, grid);
  for (let y = -3; y <= 3; y += 2) el("line", { x1: iso(-6.8, y)[0], y1: iso(-6.8, y)[1], x2: iso(6.8, y)[0], y2: iso(6.8, y)[1] }, grid);
  isoBox(svg, 6.3, 9.6, -9.6, -5.0, -0.45, 0, "room");
  tag(svg, iso(8.0, -5.0, 0).map((v, i) => v + [-10, 32][i]), "Control Network", "zone-name");

  scene.pool = el("path", { fill: "url(#g-pool)" }, svg);
  scene.poolSheen = el("path", { class: "pool-sheen" }, svg);
  scene.poolEdge = el("path", { class: "pool-edge" }, svg);
  particles.ringLayer = el("g", {}, svg);
  el("ellipse", { cx: OX + 22, cy: OY + 16, rx: RX * 1.3, ry: RY * 1.3, fill: "url(#g-shadow)" }, svg);

  // Cables on the floor (drawn first so equipment sits on top of them).
  const cables = el("g", { class: "cables" }, svg);
  cable(cables, "hmi", [[7.05, -8.3, 0], [7.05, -5.7, 0], [6.65, -4.75, 0]], "net-control");
  cable(cables, "attacker", [[8.4, -5.75, 0], [7.3, -5.4, 0], [6.65, -4.75, 0]], "net-control");
  cable(cables, "plant", [[6.25, -4.25, 0], [3.2, -3.75, 0.25]], "net-control");
  cable(cables, "safety", [[2.7, -3.2, 0.3], [2.7, -2.9, 0], [3.7, -2.9, 0], [3.7, 3.75, 0], [-0.7, 3.75, 0.3]], "net-safety");
  cable(cables, "meter-out", [[3.7, 0.5, 0], [3.4, 0.3, 0.45]], "net-safety");
  cable(cables, "meter-in", [[-1.5, 3.75, 0.3], [-5.95, 3.75, 0], [-5.95, 1.1, 0], [-5.8, 0.25, 3.25]], "net-safety");
  cable(cables, "io-valve", [[2.4, -3.6, 0.6], [2.4, -3.6, 0], [-5.4, -0.7, 0], [-5.4, -0.7, 6.25], [VALVE_X, -0.3, 6.45]], "io");
  cable(cables, "io-pump", [[3.0, -3.25, 0.6], [3.0, -2.4, 0], [5.65, -2.4, 0], [5.65, -0.4, 0.4]], "io");
  cable(cables, "io-sensor", [[1.45, -2.25, TANK_H + 0.3], [1.75, -2.6, TANK_H], [1.75, -2.6, 0], [2.4, -3.3, 0.9]], "io");

  // Upstream source (scenery) and the inlet main with its inflow meter.
  const source = component(svg, "source", "Upstream Supply");
  isoBox(source, -6.6, -5.0, -0.9, 0.9, 0, 1.2, "intake");
  el("polygon", { points: pts([iso(-6.45, -0.75, 1.21), iso(-5.15, -0.75, 1.21), iso(-5.15, 0.75, 1.21), iso(-6.45, 0.75, 1.21)]), fill: "url(#g-intake)" }, source);
  scene.intakeFlow = [-0.45, 0, 0.45].map((y) =>
    el("path", { d: `M${iso(-6.4, y, 1.21).join(",")} L${iso(-5.85, y * 0.2, 1.21).join(",")}`, class: "intake-flow" }, source));
  scene.inlet = pipe(svg, [[-5.8, 0, 1.2], [-5.8, 0, 6.0], [-1.2, 0, 6.0], [-1.2, 0, 5.75]], "inlet");
  scene.ftIn = meter(svg, "flow_in", "Inflow Meter", iso(-5.8, 0, 3.4));

  // Reservoir: an open-top steel tank on a concrete ring foundation, with a cut-away in the
  // front shell so the water inside can be seen. Draw order, back to front: inner wall, water
  // body, bubbles, surface and its effects, inflow jet, steel shell, rim and gallery.
  const tank = component(svg, "reservoir", "Reservoir");
  const defs = svg.querySelector("defs");
  el("path", { d: `M${OX - RX - 16},${OY + 2} L${OX - RX - 16},${OY + 17} A${RX + 16},${RY + 9} 0 0 0 ${OX + RX + 16},${OY + 17} L${OX + RX + 16},${OY + 2}Z`, fill: "url(#g-concrete)" }, tank);
  el("ellipse", { cx: OX, cy: OY + 2, rx: RX + 16, ry: RY + 9, fill: "#3b4759" }, tank);
  el("ellipse", { cx: OX, cy: OY + 2, rx: RX + 16, ry: RY + 9, fill: "none", stroke: "#56657a", "stroke-width": 1.5 }, tank);
  el("path", { d: `M${OX - RX},${OY} L${OX - RX},${TOP} A${RX},${RY} 0 0 1 ${OX + RX},${TOP} L${OX + RX},${OY} A${RX},${RY} 0 0 0 ${OX - RX},${OY}Z`, fill: "url(#g-inner)" }, tank);
  for (let i = 1; i < 12; i++) {           // panel seams on the inside of the back wall
    const a = Math.PI + (i / 12) * Math.PI, x = OX + Math.cos(a) * RX, dy = Math.sin(a) * RY;
    el("line", { x1: x, x2: x, y1: TOP + dy, y2: OY + dy, class: "seam-inner" }, tank);
  }
  for (const z of [1.8, 3.6]) el("path", { d: arcPath(OY - z * SCALE, RX, RY, false), class: "seam-inner" }, tank);

  scene.water = el("path", { fill: "url(#g-water)" }, tank);
  scene.caustics = el("path", { fill: "url(#p-caustic)", class: "caustics" }, tank);
  scene.waterDepth = el("path", { fill: "url(#g-depth)" }, tank);
  scene.currents = [[-0.6, 1.3, 1.6], [0.6, 1.4, 1.0], [-0.2, -0.9, 1.3]].map(([x, y, z]) => {
    const [ax, ay] = iso(x, y, z), [bx, by] = iso(2.3, 0.1, 0.55);
    return el("path", { d: `M${ax},${ay} Q${(ax + bx) / 2},${Math.max(ay, by) + 10} ${bx},${by}`, class: "current", opacity: 0 }, tank);
  });
  bubbles.layer = el("g", {}, tank);
  scene.surface = el("path", { fill: "url(#g-surface)" }, tank);

  // Everything on the water surface is drawn at z = 0 and lifted to the live level each frame.
  // No clip path (too costly to recompute every frame): each effect is sized to stay inside the tank.
  scene.surfaceLift = el("g", {}, tank);
  scene.reflections = [[-0.35, -0.42, 48, 7], [0.28, -0.2, 34, 5], [-0.05, 0.3, 58, 6]].map(([fx, fy, rx, ry]) =>
    el("ellipse", { cx: OX + fx * RX, cy: OY + fy * RY, rx, ry, class: "reflection" }, scene.surfaceLift));
  scene.drift = [0, 1, 2, 3].map((i) => {
    const [ax, ay] = iso(-1.6 + i * 0.25, -1.2 + i * 0.8, 0), [bx, by] = iso(2.2, 0.05, 0);
    return el("path", { d: `M${ax},${ay} Q${(ax + bx) / 2 - 10},${(ay + by) / 2 + 18 - i * 6} ${bx},${by}`, class: "drift" }, scene.surfaceLift);
  });
  scene.sparkles = Array.from({ length: 14 }, (_, i) => {
    const a = (i * 2.399) % (Math.PI * 2), r = 0.25 + 0.65 * ((i * 0.618) % 1);
    return el("circle", { cx: OX + Math.cos(a) * RX * r, cy: OY + Math.sin(a) * RY * r, r: 1.6, class: "sparkle" }, scene.surfaceLift);
  });
  ripples.layer = el("g", {}, scene.surfaceLift);
  scene.foam = el("g", { opacity: 0 }, scene.surfaceLift);
  const impact = iso(-1.2, 0, 0);
  for (const [r, o] of [[22, 0.35], [13, 0.6], [7, 0.9]]) el("ellipse", { cx: impact[0], cy: impact[1], rx: r, ry: r * 0.55, class: "foam", opacity: o }, scene.foam);
  scene.meniscus = el("path", { class: "meniscus" }, tank);

  const sensorAt = iso(1.3, -1.9, TANK_H + 0.35);
  scene.beam = el("line", { x1: sensorAt[0], x2: sensorAt[0], y1: sensorAt[1] + 8, class: "beam" }, tank);
  scene.stream = el("path", { fill: "url(#g-stream)", opacity: 0 }, tank);
  scene.streamCore = el("path", { class: "stream-core", opacity: 0 }, tank);
  scene.streamAir = el("path", { class: "stream-air", opacity: 0 }, tank);
  scene.streamTop = iso(-1.2, 0, 5.75);

  // Steel shell with a cut-away from the rim down to just above the base, so the water and
  // its surface stay visible at every level; welded seams are clipped to the remaining steel.
  const win = { l: -0.62, r: 0.62, lo: 0.3 };
  const arcY = (z, f) => OY - z * SCALE + RY * Math.sqrt(1 - f * f);
  const wx = (f) => OX + f * RX;
  const shellPath = `M${OX - RX},${TOP} A${RX},${RY} 0 0 0 ${wx(win.l)},${arcY(TANK_H, win.l)} L${wx(win.l)},${arcY(win.lo, win.l)} ` +
    `A${RX},${RY} 0 0 0 ${wx(win.r)},${arcY(win.lo, win.r)} L${wx(win.r)},${arcY(TANK_H, win.r)} ` +
    `A${RX},${RY} 0 0 0 ${OX + RX},${TOP} L${OX + RX},${OY} A${RX},${RY} 0 0 1 ${OX - RX},${OY}Z`;
  const cutPath = `M${wx(win.l)},${arcY(TANK_H, win.l)} L${wx(win.l)},${arcY(win.lo, win.l)} ` +
    `A${RX},${RY} 0 0 0 ${wx(win.r)},${arcY(win.lo, win.r)} L${wx(win.r)},${arcY(TANK_H, win.r)}`;
  scene.cut = win;
  el("path", { d: shellPath, fill: "url(#g-shell)" }, tank);
  for (const f of [-0.93, -0.78, 0.78, 0.93]) {
    el("line", { x1: wx(f), x2: wx(f), y1: arcY(TANK_H, f), y2: arcY(0, f), class: "seam" }, tank);
  }
  // Weld rings on the steel only: either side of the cut-away, and right round the base band.
  for (const z of [1.8, 3.6, TANK_H - 0.15]) {
    for (const [a, b] of [[-1, win.l], [win.r, 1]]) el("path", { d: frontArc(OY - z * SCALE, RX, RY, a, b), class: "weld" }, tank);
  }
  el("path", { d: arcPath(OY - 0.15 * SCALE, RX, RY), class: "weld" }, tank);
  el("path", { d: cutPath, class: "cut-edge" }, tank);
  el("path", { d: cutPath, class: "cut-edge-inner" }, tank);
  el("line", { x1: OX - RX, x2: OX - RX, y1: OY, y2: TOP, class: "edge" }, tank);
  el("line", { x1: OX + RX, x2: OX + RX, y1: OY, y2: TOP, class: "edge" }, tank);

  // Ladder up the left of the shell; the rim and a handrailed gallery, cut where the shell is.
  const lf = -0.86, lx = wx(lf);
  for (const dx of [-6, 6]) el("line", { x1: lx + dx, x2: lx + dx, y1: arcY(0, lf) + 2, y2: arcY(TANK_H, lf) - 16, class: "ladder" }, tank);
  for (let z = 0.4; z < TANK_H; z += 0.45) el("line", { x1: lx - 6, x2: lx + 6, y1: arcY(z, lf), y2: arcY(z, lf), class: "ladder" }, tank);
  const ringCut = (cy, rx, ry, cls) => {
    el("path", { d: arcPath(cy, rx, ry, false), class: cls }, tank);
    for (const [a, b] of [[-1, win.l], [win.r, 1]]) el("path", { d: frontArc(cy, rx, ry, a, b), class: cls }, tank);
  };
  ringCut(TOP + 1, RX + 11, RY + 7, "gallery");
  ringCut(TOP, RX + 2, RY + 1, "rim");
  el("path", { d: arcPath(TOP, RX + 2, RY + 1, false), class: "rim-light" }, tank);
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2, c = Math.cos(a);
    if (Math.sin(a) > 0 && c > win.l - 0.05 && c < win.r + 0.05) continue;
    const x = OX + c * (RX + 11), y = TOP + 1 + Math.sin(a) * (RY + 7);
    el("line", { x1: x, x2: x, y1: y, y2: y - 13, class: "rail-post" }, tank);
  }
  ringCut(TOP - 12, RX + 11, RY + 7, "rail");

  scene.rimWater = el("ellipse", { cx: OX, cy: TOP, rx: RX + 2, ry: RY + 1, class: "rim-water", opacity: 0 }, svg);
  const overflowLayer = el("g", {}, svg);
  const side = (f0, f1) => `M${wx(f0)},${arcY(TANK_H, f0)} A${RX},${RY} 0 0 0 ${wx(f1)},${arcY(TANK_H, f1)} ` +
    `L${wx(f1)},${arcY(0, f1)} A${RX},${RY} 0 0 1 ${wx(f0)},${arcY(0, f0)}Z`;
  scene.curtain = el("path", { d: side(-1, win.l) + " " + side(win.r, 1), fill: "url(#g-curtain)", opacity: 0 }, overflowLayer);
  scene.sheets = [];
  for (const [f, w] of [[-0.96, 4], [-0.88, 7], [-0.79, 5], [-0.7, 8], [0.7, 6], [0.79, 8], [0.88, 6], [0.96, 4]]) {
    const dx = f * RX, dy = (RY + 1) * Math.sqrt(1 - f * f);
    scene.sheets.push(el("line", { x1: OX + dx, x2: OX + dx, y1: TOP + dy, y2: OY + dy + 6, class: "sheet", "stroke-width": w, opacity: 0 }, overflowLayer));
  }
  scene.splash = el("path", { class: "splash", opacity: 0 }, svg);
  scene.reportedRing = el("ellipse", { cx: OX, rx: RX + 6, ry: RY + 4, class: "reported-ring", opacity: 0 }, svg);

  // The inlet main passes over the rim, so it is drawn in front of the tank; it ends in a spout.
  svg.appendChild(scene.inlet.group);
  const [spx, spy] = scene.streamTop;
  el("rect", { x: spx - 9, y: spy - 10, width: 18, height: 12, rx: 3, class: "spout" }, scene.inlet.group);
  el("ellipse", { cx: spx, cy: spy + 2, rx: 9, ry: 3.5, class: "spout-mouth" }, scene.inlet.group);

  // Level sensor LT-101 on the rim (its reading goes to the PLC).
  const sensor = component(svg, "level_sensor", "Level Sensor");
  el("line", { x1: sensorAt[0] - 16, y1: sensorAt[1] + 12, x2: sensorAt[0], y2: sensorAt[1] + 4, stroke: "#94a3b8", "stroke-width": 4 }, sensor);
  isoBox(sensor, 1.1, 1.5, -2.1, -1.7, TANK_H + 0.2, TANK_H + 0.75, "device");
  scene.sensorText = label(svg, [sensorAt[0] + 16, sensorAt[1] - 18], "", "lbl-small halo detail", "start");

  // Level gauge on the tank (true level), and what the operator is shown.
  const gx = OX + RX + 20;
  el("rect", { x: gx - 6, y: TOP - 4, width: 12, height: OY - TOP + 8, rx: 6, fill: "#0b1729", stroke: "#334155" }, svg);
  scene.gaugeFill = el("rect", { x: gx - 4, width: 8, rx: 4, class: "gauge-fill" }, svg);
  el("rect", { x: gx - 4, y: levelY(60), width: 8, height: levelY(50) - levelY(60), fill: "none", stroke: "#22c55e", "stroke-width": 2 }, svg);
  el("line", { x1: gx - 8, x2: gx + 8, y1: levelY(90), y2: levelY(90), stroke: "#f43f5e", "stroke-width": 3 }, svg);
  label(svg, [gx + 12, levelY(90) + 5], "Trip 90", "lbl-muted detail", "start");
  scene.reportedTag = label(svg, [0, 0], "", "tag halo reported-tag", "end");
  scene.reportedTag.setAttribute("fill", "#f5a524");

  // Motorised inlet valve on the overhead main.
  const valveComp = component(svg, "inlet_valve", "Inlet Valve");
  const valve = xzPlane(valveComp, VALVE_X, 0, 6.0);
  scene.valveBody = el("path", { d: "M-0.42,-0.34 L0,0 L-0.42,0.34Z M0.42,-0.34 L0,0 L0.42,0.34Z", class: "valve-body", "vector-effect": "non-scaling-stroke" }, valve);
  for (const u of [-0.44, 0.44]) el("rect", { x: u - 0.05, y: -0.38, width: 0.1, height: 0.76, fill: "#94a3b8" }, valve);
  el("rect", { x: -0.04, y: 0, width: 0.08, height: 0.45, fill: "#cbd5e1" }, valve);
  isoBox(valveComp, VALVE_X - 0.25, VALVE_X + 0.25, -0.25, 0.25, 6.45, 6.95, "device");
  scene.valveLamp = lamp(valveComp, iso(VALVE_X, 0, 7.15));

  // Outlet main, meter, pump and the downstream demand it serves.
  scene.outlet = pipe(svg, [[2.45, 0, 0.5], [4.4, 0, 0.5]], "outlet");
  scene.ftOut = meter(svg, "flow_out", "Outflow Meter", iso(3.4, 0, 0.5), true);
  const pump = component(svg, "pump", "Outlet Pump");
  isoBox(pump, 4.2, 6.0, -0.75, 0.75, 0, 0.18, "skid");
  isoBox(pump, 4.4, 5.4, -0.55, 0.55, 0.18, 1.05, "pumpbox");
  isoBox(pump, 5.4, 5.95, -0.38, 0.38, 0.3, 0.92, "motor");
  for (let i = 0; i < 4; i++) {
    const x = 5.5 + i * 0.12;
    el("line", { x1: iso(x, 0.38, 0.34)[0], y1: iso(x, 0.38, 0.34)[1], x2: iso(x, 0.38, 0.88)[0], y2: iso(x, 0.38, 0.88)[1], class: "fin" }, pump);
  }
  const rotor = xzPlane(pump, 4.9, 0.55, 0.62);
  el("circle", { r: 0.33, fill: "#0f172a", stroke: "#cbd5e1", "stroke-width": 2, "vector-effect": "non-scaling-stroke" }, rotor);
  scene.rotor = el("g", {}, rotor);
  for (let i = 0; i < 4; i++) el("path", { d: "M0,0 L0.28,0.07 L0.28,-0.07Z", fill: "#94a3b8", transform: `rotate(${i * 90})` }, scene.rotor);
  scene.pumpLamp = lamp(pump, iso(5.68, 0, 1.12));
  scene.outlet2 = pipe(svg, [[5.4, 0, 0.5], [6.3, 0, 0.5], [6.3, 2.4, 0.5], [6.3, 2.4, 0.12]], "outlet2");
  const town = component(svg, "downstream", "Downstream Supply");
  scene.services = [
    [[6.3, 2.4, 0.12], [6.3, 3.5, 0.12], [5.9, 3.5, 0.12], [5.9, 3.95, 0.12], [5.8, 3.95, 0.12]],
    [[6.3, 2.4, 0.12], [6.3, 3.6, 0.12]],
    [[6.3, 2.4, 0.12], [6.3, 3.05, 0.12], [5.8, 3.05, 0.12]],
  ].map((points, i) => {
    const d = "M" + points.map((p) => iso(...p).map((v) => v.toFixed(1)).join(",")).join(" L");
    el("path", { d, class: "service-pipe" }, town);
    return el("path", { d, class: "service-flow", "data-i": i }, town);
  });
  for (const [x, y] of [[5.4, 3.3], [6.6, 3.3], [5.4, 2.4]]) house(town, x, y);
  el("line", { x1: iso(6.3, 2.4, 0.12)[0], x2: iso(6.3, 2.4, 0.12)[0], y1: iso(6.3, 2.4, 0.12)[1], y2: iso(6.3, 2.4, 1.25)[1], class: "beacon-post" }, town);
  scene.supplyLamp = lamp(town, iso(6.3, 2.4, 1.35), 6);
  scene.supplyTag = label(svg, iso(4.7, 4.0, 0).map((v, i) => v + [-10, 6][i]), "", "tag-state tag-supply halo", "end");

  // Control system: PLC cabinet with two separate network ports.
  const plc = component(svg, "plc", "PLC");
  isoBox(plc, 2.4, 3.2, -3.95, -3.25, 0, 1.6, "cabinet");
  scene.plcScreen = el("polygon", { points: pts([iso(2.55, -3.25, 0.85), iso(3.05, -3.25, 0.85), iso(3.05, -3.25, 1.35), iso(2.55, -3.25, 1.35)]), class: "plc-screen" }, plc);
  scene.portControl = lamp(plc, iso(3.2, -3.75, 0.35), 4);
  scene.portSafety = lamp(plc, iso(2.7, -3.25, 0.35), 4);
  scene.portControl.classList.add("port-control");
  scene.portSafety.classList.add("port-safety");
  scene.plcBadge = tag(svg, iso(2.8, -3.6, 2.5), "", "tag-state");
  tag(svg, iso(2.8, -3.6, 1.9), "PLC");

  // Safety system: Verifier cabinet on the safety network.
  const verifier = component(svg, "verifier", "Verifier");
  isoBox(verifier, -1.5, -0.7, 3.4, 4.1, 0, 1.15, "cabinet-safe");
  scene.verifierLamp = lamp(verifier, iso(-1.1, 4.1, 0.8), 6);
  tag(svg, iso(-1.1, 3.75, 1.65), "Verifier");
  scene.verifierBadge = tag(svg, iso(-1.1, 3.75, 2.25), "", "tag-state");

  // Guard: the gateway where the control network meets the plant network.
  const guard = component(svg, "guard", "Guard");
  isoBox(guard, 6.2, 7.0, -4.75, -3.95, 0, 0.95, "gateway");
  scene.guardShield = el("path", { d: "M0,-9 L8,-6 V0 C8,6 4,9 0,10 C-4,9 -8,6 -8,0 V-6Z", class: "shield", transform: `translate(${iso(6.6, -3.95, 0.5).join(",")})` }, guard);
  tag(svg, iso(6.6, -4.35, 1.6), "Guard");
  scene.guardBadge = tag(svg, iso(6.6, -4.35, 2.25), "", "tag-state");

  // Control room: the operator's HMI and the compromised device.
  const hmi = component(svg, "hmi", "Operator HMI");
  isoBox(hmi, 6.6, 7.5, -9.0, -8.3, 0, 0.5, "desk");
  isoBox(hmi, 6.75, 7.35, -8.8, -8.67, 0.5, 1.15, "monitor");
  scene.hmiScreen = label(hmi, iso(7.05, -8.67, 0.78), "", "screen-text");
  tag(svg, iso(7.05, -8.65, 1.75), "Operator");
  const attacker = component(svg, "attacker", "Attacker");
  isoBox(attacker, 8.3, 9.1, -6.1, -5.45, 0, 0.45, "desk");
  scene.laptop = el("polygon", { points: pts([iso(8.45, -5.6, 0.45), iso(8.95, -5.6, 0.45), iso(8.95, -5.6, 0.85), iso(8.45, -5.6, 0.85)]), class: "laptop" }, attacker);
  label(svg, iso(9.1, -5.45, 0.4).map((v, i) => v + [14, 4][i]), "Attacker", "tag-name tag-attacker tag-left halo");

  scene.packetLayer = el("g", {}, svg);
  particles.layer = el("g", {}, svg);
  scene.frozen = label(svg, [500, 66], "", "tag halo");
  scene.frozen.setAttribute("fill", "#fb7185");

  for (const route of Object.values(scene.routes)) route.length = route.path.getTotalLength();
}

function house(parent, x, y) {
  isoBox(parent, x - 0.4, x + 0.4, y + 0.3, y + 1.0, 0, 0.6, "house");
  const ridge = [iso(x - 0.4, y + 0.65, 0.95), iso(x + 0.4, y + 0.65, 0.95)];
  el("polygon", { points: pts([iso(x - 0.4, y + 1.0, 0.6), iso(x + 0.4, y + 1.0, 0.6), ridge[1], ridge[0]]), class: "roof-front" }, parent);
  el("polygon", { points: pts([iso(x + 0.4, y + 0.3, 0.6), iso(x + 0.4, y + 1.0, 0.6), ridge[1]]), class: "roof-side" }, parent);
}

function meter(svg, id, name, [x, y], below = false) {
  const g = component(svg, id, name);
  el("circle", { cx: x, cy: y, r: 11, fill: "#0f172a", stroke: "#4ade80", "stroke-width": 3 }, g);
  el("circle", { cx: x, cy: y, r: 4, fill: "#4ade80" }, g);
  const text = below ? label(svg, [x - 14, y + 26], "", "lbl-small halo detail", "end")
    : label(svg, [x - 18, y - 14], "", "lbl-small halo detail", "end");
  text.dataset.name = name;
  return text;
}

/* ------------------------------------------------------------ signals (real events only) */
/** Send one packet along one or more routes. Used for Guard decisions, TRIP and PLC outputs. */
function sendSignal({ routes, colour, label: text = "", stopAt = null, blocked = false, size = 7 }) {
  const glow = el("circle", { r: size * 2, fill: colour, opacity: 0.25 }, scene.packetLayer);
  const dot = el("circle", { r: size, fill: colour, stroke: "#08111f", "stroke-width": 2 }, scene.packetLayer);
  scene.packets.push({ routes, colour, text, stopAt, blocked, dot, glow, leg: 0, progress: 0 });
}

function stepSignals(dt) {
  const speed = 260;     // px per second along a cable
  for (const p of scene.packets) {
    if (p.done) { p.life += dt; continue; }
    const route = scene.routes[p.routes[p.leg].id];
    const reverse = p.routes[p.leg].reverse;
    p.progress += (speed * dt) / route.length;
    const f = Math.min(1, p.progress);
    const point = route.path.getPointAtLength((reverse ? 1 - f : f) * route.length);
    for (const c of [p.dot, p.glow]) { c.setAttribute("cx", point.x); c.setAttribute("cy", point.y); }
    if (f >= 1) {
      if (p.leg < p.routes.length - 1) { p.leg += 1; p.progress = 0; continue; }
      p.done = true;
      p.life = 0;
      if (p.blocked) {
        el("path", { d: `M${point.x - 9},${point.y - 9} L${point.x + 9},${point.y + 9} M${point.x + 9},${point.y - 9} L${point.x - 9},${point.y + 9}`, class: "blocked-x" }, scene.packetLayer).dataset.packet = "x";
      }
      if (p.text) {
        // Labels at the PLC sit below its ports (the Guard and PLC tags are above); later ones stack.
        const below = p.stopAt === "plc";
        const y = clearSpot(point.x, point.y + (below ? 30 : -18), p.text, below ? 21 : -21);
        p.mark = label(scene.packetLayer, [point.x, y], p.text, "signal-label halo");
        p.mark.setAttribute("fill", p.colour);
      }
      if (p.stopAt) flash(p.stopAt, p.colour);
    }
  }
  for (const p of scene.packets.filter((q) => q.done && q.life > LABEL_LIFE)) {
    [p.dot, p.glow, p.mark].forEach((x) => x && x.remove());
  }
  for (const x of scene.packetLayer.querySelectorAll("[data-packet='x'], [data-packet='note']")) {
    x.dataset.age = String(Number(x.dataset.age || 0) + dt);
    if (Number(x.dataset.age) > LABEL_LIFE) x.remove();
  }
  scene.packets = scene.packets.filter((q) => !(q.done && q.life > LABEL_LIFE));
}

const LABEL_LIFE = 2.8;     // seconds a short event label stays readable

/** A short label over a piece of equipment, for an event that happens there (e.g. "Anomaly detected"). */
function noteAt(id, text, colour) {
  const part = scene.parts[id];
  if (!part || !document.body.classList.contains("demo")) return;   // the engineer view has the event record instead
  const box = part.getBBox();
  const below = id === "plc";       // the PLC's own badge and name sit above it
  const x = box.x + box.width / 2;
  const y = clearSpot(x, below ? box.y + box.height + 22 : box.y - 10, text, below ? 21 : -21);
  const node = label(scene.packetLayer, [x, y], text, "signal-label halo");
  node.setAttribute("fill", colour);
  node.dataset.packet = "note";
}

/** A baseline for a centred event label that does not cover any visible text already in the scene. */
function clearSpot(x, y, text, step) {
  const width = text.length * 8.8, height = 18;
  const taken = [...document.querySelectorAll("#scene text")].filter((n) => n.textContent && n.getAttribute("opacity") !== "0")
    .map((n) => n.getBBox()).filter((b) => b.width > 0);
  const clash = (cy) => taken.some((b) => Math.abs(b.x + b.width / 2 - x) < (b.width + width) / 2 && Math.abs(b.y + b.height / 2 - (cy - 6)) < (b.height + height) / 2);
  for (let tries = 0; tries < 8 && clash(y); tries++) y += step;
  return y;
}

/** Remove every packet, mark and label (a new run, or a jump in a replay). */
function clearSignals() {
  for (const p of scene.packets) [p.dot, p.glow, p.mark].forEach((x) => x && x.remove());
  scene.packets = [];
  scene.packetLayer.replaceChildren();
}

function flash(id, colour) {
  const part = scene.parts[id];
  if (!part) return;
  part.style.setProperty("--flash", colour);
  part.classList.remove("flash");
  void part.getBoundingClientRect();
  part.classList.add("flash");
}

/** The PLC drove an output: pulse from the PLC to that equipment. */
function signalOutput(device, colour) {
  sendSignal({ routes: [{ id: device === "inlet_valve" ? "io-valve" : "io-pump" }], colour, size: 5, stopAt: device });
}

/* ------------------------------------------------------------ per frame */
function renderScene(dt, s, stale, context = {}) {
  const sim = s.sim;
  const simLive = !stale && sim.age !== null && sim.age < 1 && sim.actual_level !== undefined;
  scene.frozen.textContent = simLive ? "" : "Simulator Not Responding: Scene Frozen";
  if (!simLive) return;
  const svg = document.getElementById("scene");
  scene.time += dt;

  // Smoothed spill rate (L/s).
  const now = performance.now();
  if (sim.spilled_litres > scene.lastSpill) {
    const seconds = scene.spillAt ? (now - scene.spillAt) / 1000 : 0.1;
    const rate = (sim.spilled_litres - scene.lastSpill) / Math.max(0.05, seconds);
    scene.spillRate += (rate - scene.spillRate) * 0.5;
    scene.spillAt = now;
  } else if (now - scene.spillAt > 500) {
    scene.spillRate = 0;
  }
  if (sim.spilled_litres < scene.lastSpill) scene.spillRate = 0;
  scene.lastSpill = sim.spilled_litres;
  const spilling = scene.spillRate > 0;

  // Water surface follows the actual level.
  const target = sim.actual_level;
  scene.shownLevel = scene.shownLevel === null ? target : scene.shownLevel + (target - scene.shownLevel) * Math.min(1, dt / 0.1);
  const level = scene.shownLevel, sy = levelY(level), wet = level > 0.3;
  const qIn = sim.q_in, qOut = sim.q_out;
  const activity = Math.min(1.5, qIn / 150 + 0.35 * (qOut / 50) + (spilling ? 0.6 : 0));
  const paths = waterPaths(sy, 1.6 * activity);
  for (const node of [scene.water, scene.caustics, scene.waterDepth]) node.setAttribute("d", paths.body);
  scene.flows.caustic = (scene.flows.caustic || 0) + dt * (3 + 16 * activity);
  scene.causticPattern.setAttribute("patternTransform", `translate(${(scene.flows.caustic % 120).toFixed(1)},${((scene.flows.caustic * 0.4) % 60).toFixed(1)})`);
  scene.caustics.setAttribute("opacity", level > 3 ? (0.25 + 0.3 * Math.min(1, activity)).toFixed(2) : 0);
  scene.surface.setAttribute("d", paths.surface);
  scene.surface.setAttribute("opacity", wet ? 0.95 : 0);
  scene.surfaceLift.setAttribute("transform", `translate(0,${(sy - OY).toFixed(1)})`);
  scene.surfaceLift.setAttribute("opacity", wet ? 1 : 0);
  scene.meniscus.setAttribute("d", frontArc(sy, RX - 3, RY - 2, scene.cut.l, scene.cut.r));
  scene.meniscus.setAttribute("opacity", wet ? 0.9 : 0);
  scene.reflections.forEach((node, i) => {
    node.setAttribute("transform", `translate(${(Math.sin(scene.time * (0.5 + i * 0.17) + i) * 7 * (0.3 + activity)).toFixed(1)},0)`);
    node.setAttribute("opacity", (0.1 + 0.08 * Math.min(1, activity) + 0.04 * Math.sin(scene.time * 1.3 + i * 2)).toFixed(2));
  });
  scene.sparkles.forEach((node, i) => {
    const phase = Math.sin(scene.time * (2.1 + (i % 5) * 0.7) + i * 1.9);
    node.setAttribute("opacity", (Math.max(0, phase) ** 6 * (0.15 + 0.75 * Math.min(1, activity))).toFixed(2));
  });
  scene.flows.drift = ((scene.flows.drift || 0) - qOut * 0.9 * dt) % 1000;
  for (const path of scene.drift) {
    path.setAttribute("opacity", qOut > 0 && wet ? 0.4 : 0);
    path.style.strokeDashoffset = scene.flows.drift;
  }
  svg.dataset.actualLevel = level.toFixed(2);
  scene.gaugeFill.setAttribute("y", sy);
  scene.gaugeFill.setAttribute("height", Math.max(0, OY - sy));
  scene.beam.setAttribute("y2", iso(1.3, -1.9, levelZ(sim.sensor_level))[1]);
  scene.sensorText.textContent = `LT-101 ${sceneFmt(sim.sensor_level)}%`;

  // Reported-level indicator when readings diverge.
  const op = s.operator;
  const opLive = op.connected && op.age < 1;
  const reported = opLive ? op.level_reported / 10 : null;
  const diverged = reported !== null && Math.abs(reported - sim.actual_level) > 2;
  const ry = levelY(reported ?? 0);
  scene.reportedRing.setAttribute("opacity", diverged ? 1 : 0);
  scene.reportedRing.setAttribute("cy", ry);
  scene.reportedTag.setAttribute("x", OX - RX - 22);
  scene.reportedTag.setAttribute("y", ry + 6);
  scene.reportedTag.textContent = diverged ? `Operator HMI: ${sceneFmt(reported, 0)}%` : "";
  svg.dataset.reportedLevel = reported === null ? "" : reported.toFixed(1);

  // Equipment states and PLC output transitions.
  for (const [key, device] of [["inlet_open", "inlet_valve"], ["pump_on", "pump"]]) {
    if (scene.last[key] !== undefined && scene.last[key] !== sim[key]) {
      signalOutput(device, context.outputColour ? context.outputColour(device) : "#67e8f9");
    }
    scene.last[key] = sim[key];
  }
  scene.valveBody.classList.toggle("open", sim.inlet_open);
  scene.valveLamp.classList.toggle("on", sim.inlet_open);
  scene.pumpLamp.classList.toggle("on", sim.pump_on);
  scene.pumpLamp.classList.toggle("off", !sim.pump_on);
  scene.ftIn.textContent = `${scene.ftIn.dataset.name} ${sceneFmt(sim.metered_q_in, 0)} L/s`;
  scene.ftOut.textContent = `${scene.ftOut.dataset.name} ${sceneFmt(sim.metered_q_out, 0)} L/s`;
  scene.rotorSpeed = (scene.rotorSpeed || 0) + ((sim.pump_on ? 540 : 0) - (scene.rotorSpeed || 0)) * Math.min(1, dt * 3);
  scene.rotorAngle = ((scene.rotorAngle || 0) + scene.rotorSpeed * dt) % 360;
  scene.rotor.setAttribute("transform", `rotate(${scene.rotorAngle.toFixed(1)})`);

  pipeFlow(scene.inlet, qIn, dt);
  pipeFlow(scene.outlet, qOut, dt);
  pipeFlow(scene.outlet2, qOut, dt);
  scene.flows.intake = ((scene.flows.intake || 0) - qIn * 0.25 * dt) % 1000;
  for (const path of scene.intakeFlow) {
    path.style.strokeDashoffset = scene.flows.intake;
    path.setAttribute("opacity", qIn > 0 ? 0.8 : 0.15);
  }

  // Downstream demand follows the simulated pump outflow (sim.supply).
  const supply = sim.supply || { in_service: qOut > 0, supplied_lps: qOut, outage_s: 0 };
  scene.flows.service = ((scene.flows.service || 0) - supply.supplied_lps * 0.6 * dt) % 1000;
  for (const path of scene.services) {
    path.style.strokeDashoffset = scene.flows.service;
    path.setAttribute("opacity", supply.supplied_lps > 0 ? 0.95 : 0);
  }
  scene.supplyLamp.classList.toggle("on", supply.in_service);
  scene.supplyLamp.classList.toggle("off", !supply.in_service);
  scene.supplyTag.textContent = "";     // the Downstream supply readout carries the outage clock
  scene.parts.downstream.classList.toggle("dimmed", !supply.in_service);
  svg.dataset.supply = supply.in_service ? "on" : "off";

  // Animate the inflow jet from valve state and flow.
  const [sx, top] = scene.streamTop;
  const impactY = sy - 18;                    // where the jet meets the surface, at (-1.2, 0) on plan
  const fall = Math.max(0, impactY - top);
  const inflow = qIn > 0;
  if (!scene.jet) scene.jet = { on: inflow, head: inflow ? fall : 0, tail: 0, vh: 0, vt: 0 };
  const jet = scene.jet;
  if (inflow && !jet.on) Object.assign(jet, { on: true, head: 0, tail: 0, vh: 90 });
  if (!inflow && jet.on) Object.assign(jet, { on: false, vt: 90 });
  if (jet.head < fall) { jet.vh += GRAVITY * dt; jet.head = Math.min(fall, jet.head + jet.vh * dt); } else { jet.head = fall; }
  if (!jet.on && jet.tail < jet.head) { jet.vt += GRAVITY * dt; jet.tail = Math.min(jet.head, jet.tail + jet.vt * dt); }
  const jetVisible = jet.head - jet.tail > 1;
  const landed = jet.on && jet.head >= fall - 0.5 && wet;
  const w0 = 4 + 6 * Math.min(1, qIn / 150 || 1);
  const left = [], right = [];
  for (let i = 0; i <= 12; i++) {
    const d = jet.tail + ((jet.head - jet.tail) * i) / 12, y = top + d;
    const v = Math.sqrt(90 * 90 + 2 * GRAVITY * d), w = w0 * (0.68 + 0.32 * Math.sqrt(90 / v));
    const wob = Math.sin(scene.time * 15 + d * 0.11) * 1.4 * Math.min(1, d / 40);
    left.push([sx - w / 2 + wob, y]);
    right.unshift([sx + w / 2 + wob * 0.6, y]);
  }
  scene.stream.setAttribute("d", "M" + pts(left.concat(right)) + "Z");
  scene.stream.setAttribute("opacity", jetVisible ? 0.88 : 0);
  const y0 = (top + jet.tail).toFixed(1), y1 = (top + jet.head).toFixed(1);
  scene.streamCore.setAttribute("d", `M${sx},${y0} L${sx},${y1}`);
  scene.streamAir.setAttribute("d", `M${sx - w0 / 4},${y0} L${sx - w0 / 4},${y1} M${sx + w0 / 5},${y0} L${sx + w0 / 5},${y1}`);
  for (const node of [scene.streamCore, scene.streamAir]) node.setAttribute("opacity", jetVisible ? 0.9 : 0);
  scene.flows.stream = ((scene.flows.stream || 0) - (qIn || 60) * 2.2 * dt) % 1000;
  scene.streamCore.style.strokeDashoffset = scene.flows.stream;
  scene.streamAir.style.strokeDashoffset = scene.flows.stream * 1.3;

  // Inflow impact effects.
  const [ix, iy] = iso(-1.2, 0, 0);
  const pulse = 1 + 0.1 * Math.sin(scene.time * 9) + 0.05 * Math.sin(scene.time * 23);
  scene.foam.setAttribute("opacity", landed ? (0.55 + 0.4 * Math.min(1, qIn / 150)).toFixed(2) : 0);
  scene.foam.setAttribute("transform", `translate(${ix},${iy}) scale(${pulse.toFixed(3)}) translate(${-ix},${-iy})`);
  if (landed) {
    ripples.timer += dt * 2.6 * Math.min(1, qIn / 150);
    while (ripples.timer >= 1) {
      ripples.timer -= 1;
      spawnRipple(ix + (Math.random() - 0.5) * 4, iy + (Math.random() - 0.5) * 2, 42 + Math.random() * 10, 1.7, 0.6);
    }
    scene.emitDebt.bubble = (scene.emitDebt.bubble || 0) + dt * qIn * 0.22;
    while (scene.emitDebt.bubble >= 1) {
      scene.emitDebt.bubble -= 1;
      emitBubble(sx + (Math.random() - 0.5) * 16, impactY + 6 + Math.random() * Math.min(80, OY - sy));
    }
    scene.emitDebt.spray += dt * qIn * 0.16;
    while (scene.emitDebt.spray >= 1) {
      scene.emitDebt.spray -= 1;
      emit("spray", sx + (Math.random() - 0.5) * 7, impactY - 2, (Math.random() - 0.5) * 70, -50 - Math.random() * 80,
           impactY + (Math.random() - 0.3) * 8, 1.2 + Math.random() * 1.2);
    }
  } else if (qOut > 0 && wet && Math.random() < dt * 0.8) {
    // Still water with the pump drawing: only faint, slow rings.
    const a = Math.random() * Math.PI * 2, r = Math.random() * 0.6;
    spawnRipple(OX + Math.cos(a) * RX * r, OY + Math.sin(a) * RY * r, 30, 2.4, 0.18);
  }
  stepRipples(dt);
  stepBubbles(dt, impactY);
  scene.flows.current = ((scene.flows.current || 0) - qOut * FLOW_PX_PER_LPS * dt) % 1000;
  for (const path of scene.currents) {
    path.setAttribute("opacity", qOut > 0 && level > 12 ? 0.3 : 0);
    path.style.strokeDashoffset = scene.flows.current;
  }

  // Overflow: water over the rim, streaming down the steel, droplets at the measured spill rate,
  // and a pool that spreads with the litres actually spilled.
  scene.rimWater.setAttribute("opacity", spilling ? 0.95 : 0);
  scene.curtain.setAttribute("opacity", spilling ? 0.8 + 0.15 * Math.sin(scene.time * 6) : 0);
  scene.flows.sheet = ((scene.flows.sheet || 0) - 220 * dt) % 1000;
  scene.sheets.forEach((line, i) => {
    line.setAttribute("opacity", spilling ? (0.45 + 0.25 * Math.sin(scene.time * 4 + i)).toFixed(2) : 0);
    line.style.strokeDashoffset = scene.flows.sheet + i * 37;
  });
  scene.splash.setAttribute("d", frontArc(OY + 6, RX + 8, RY + 5, -0.98, 0.98));
  scene.splash.setAttribute("opacity", spilling ? (0.6 + 0.3 * Math.sin(scene.time * 11)).toFixed(2) : 0);
  scene.splash.style.strokeWidth = spilling ? 5 + 2 * Math.sin(scene.time * 7) : 0;
  if (spilling) {
    scene.emitDebt.spill += dt * scene.spillRate * 0.45;
    while (scene.emitDebt.spill >= 1) {
      scene.emitDebt.spill -= 1;
      // Droplets leave the rim over the steel either side of the cut-away, not in front of the water.
      const c = scene.cut, side = Math.random() < 0.5 ? -1 : 1;
      const cos = side * (Math.max(-c.l, c.r) + Math.random() * (1 - Math.max(-c.l, c.r)));
      const a = Math.acos(cos);
      const x = OX + Math.cos(a) * (RX + 2), y = TOP + Math.sin(a) * (RY + 1);
      emit("spill", x, y, Math.cos(a) * (26 + Math.random() * 34), -10 - Math.random() * 34,
           OY + Math.sin(a) * (RY + 6) + 8 + Math.random() * 22, 1.8 + Math.random() * 2);
    }
  }
  const pool = sim.spilled_litres > 0 ? Math.min(115, 9 * Math.sqrt(sim.spilled_litres / 10)) : 0;
  if (pool) {
    const outline = (k, wobble) => {
      const points = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const r = 1 + 0.12 * Math.sin(3 * a + 1.3) + 0.07 * Math.sin(5 * a + 0.4) + wobble * Math.sin(7 * a + scene.time * 0.9);
        points.push([OX + 10 + Math.cos(a) * (RX + 22 + pool) * r * k, OY + 16 + Math.sin(a) * (RY + 13 + pool * 0.58) * r * k]);
      }
      return "M" + pts(points) + "Z";
    };
    scene.pool.setAttribute("d", outline(1, 0.02));
    scene.poolEdge.setAttribute("d", outline(1, 0.02));
    scene.poolSheen.setAttribute("d", outline(0.82, 0.04));
  }
  for (const node of [scene.pool, scene.poolEdge, scene.poolSheen]) node.setAttribute("opacity", pool ? 1 : 0);
  scene.poolEdge.setAttribute("opacity", pool ? 0.3 + 0.15 * Math.sin(scene.time * 3) : 0);
  scene.poolSheen.setAttribute("opacity", pool ? 0.18 + 0.08 * Math.sin(scene.time * 1.7) : 0);

  // What is drawn, published for the automated story check (evaluation/story_check.js).
  markDrawn(svg, {
    jet: jetVisible ? (landed ? "landed" : "moving") : "off",
    pump: scene.rotorSpeed > 270 ? "turning" : scene.rotorSpeed < 20 ? "still" : "changing",
    inflowPipe: qIn > 0 ? "flowing" : "still",
    outflowPipe: qOut > 0 ? "flowing" : "still",
    overflow: spilling ? "on" : "off",
    pool: pool ? "on" : "off",
  });

  renderControlSystem(s, dt, context);
  stepParticles(dt);
  stepSignals(dt);
}

/** Network and controller visuals: steady flows only for real continuous traffic. */
function renderControlSystem(s, dt, context) {
  const op = s.operator, v = s.verifier, g = s.guard;
  const polling = op.connected && op.age < 1;
  const checking = v.link && v.armed && v.connected && v.age < 1;
  flowOn("hmi", polling, dt, 60);
  flowOn("plant", polling, dt, 60);
  for (const id of ["safety", "meter-in", "meter-out"]) flowOn(id, checking, dt, 50);
  flowOn("io-sensor", polling, dt, 40);
  scene.routes["io-sensor"].path.classList.toggle("ignored", polling && op.override_enable === 1);

  const latched = polling && op.interlock_state === 1;
  const overridden = polling && op.override_enable === 1;
  setClass(scene.parts.plc, { "state-latched": latched, "state-forced": overridden && !latched });
  setText(scene.plcBadge, latched ? "Interlock" : overridden ? "Forced Reading" : "");
  setText(scene.hmiScreen, polling ? `${sceneFmt(op.level_reported / 10, 0)}%` : "--");
  const enforcing = g.connected && g.mode === "enforce";
  setClass(scene.parts.guard, { "state-off": !enforcing, "state-on": enforcing });
  setText(scene.guardBadge, "");     // its state shows in the equipment colour and the status line
  setClass(scene.parts.verifier, { "state-off": !(v.link && v.armed), "state-alarm": v.armed && v.alarm, "state-on": checking && !v.alarm });
  setText(scene.verifierBadge, v.armed && v.alarm ? "Anomaly" : "");
  setClass(scene.parts.attacker, { "state-active": Boolean(s.attack.running) });
  if (context.selected !== undefined) {
    for (const [id, part] of Object.entries(scene.parts)) part.classList.toggle("selected", id === context.selected);
  }
}

function flowOn(id, on, dt, speed) {
  const route = scene.routes[id];
  scene.flows[`cable-${id}`] = ((scene.flows[`cable-${id}`] || 0) - speed * dt) % 1000;
  route.flow.style.strokeDashoffset = scene.flows[`cable-${id}`];
  route.flow.style.opacity = on ? 1 : 0;
  route.path.classList.toggle("live", on);
}

function setClass(node, classes) {
  for (const [name, on] of Object.entries(classes)) node.classList.toggle(name, on);
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function pipeFlow(pipe, litresPerSecond, dt) {
  const speed = litresPerSecond * FLOW_PX_PER_LPS;
  scene.flows[pipe.id] = ((scene.flows[pipe.id] || 0) - speed * dt) % 1000;
  scene.flows[pipe.id + "w"] = ((scene.flows[pipe.id + "w"] || 0) - speed * 0.6 * dt) % 1000;
  pipe.fast.style.strokeDashoffset = scene.flows[pipe.id];
  pipe.slow.style.strokeDashoffset = scene.flows[pipe.id + "w"];
  const on = litresPerSecond > 0;
  pipe.wet.classList.toggle("on", on);
  pipe.fast.style.opacity = on ? 1 : 0;
  pipe.slow.style.opacity = on ? 0.6 : 0;
}

function markDrawn(svg, values) {
  for (const [key, value] of Object.entries(values)) if (svg.dataset[key] !== value) svg.dataset[key] = value;
}

function clock(seconds) {
  const s = Math.floor(seconds || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function resetSceneMemory() {
  clearSignals();
  scene.jet = null;
  scene.shownLevel = null;
  scene.lastSpill = 0;
  scene.spillAt = 0;
  scene.spillRate = 0;
  scene.last = {};
}

const SCENE_DEFS = `
  <linearGradient id="g-water" x1="0" x2="1">
    <stop offset="0" stop-color="#05394d"/><stop offset="0.22" stop-color="#0e7fa0"/>
    <stop offset="0.42" stop-color="#1fb6d6"/><stop offset="0.55" stop-color="#22c3e2"/>
    <stop offset="0.8" stop-color="#0b6684"/><stop offset="1" stop-color="#032f42"/></linearGradient>
  <pattern id="p-caustic" width="120" height="60" patternUnits="userSpaceOnUse">
    <path d="M0,12 C15,4 25,22 40,12 S65,2 80,14 S105,24 120,12 M-10,40 C8,30 22,50 38,40 S62,28 78,42 S100,52 130,38"
      fill="none" stroke="#e0fbff" stroke-width="1.6" stroke-linecap="round" opacity="0.55"/>
    <path d="M20,28 C30,22 38,34 50,28 M70,52 C80,46 92,58 104,50 M95,24 C100,20 108,26 116,22"
      fill="none" stroke="#ffffff" stroke-width="1.1" stroke-linecap="round" opacity="0.4"/></pattern>
  <linearGradient id="g-shell" x1="0" x2="1">
    <stop offset="0" stop-color="#3a4a5f"/><stop offset="0.12" stop-color="#6d7f96"/><stop offset="0.3" stop-color="#b9c6d6"/>
    <stop offset="0.42" stop-color="#8395ab"/><stop offset="0.7" stop-color="#53647a"/><stop offset="1" stop-color="#2a3647"/></linearGradient>
  <linearGradient id="g-inner" x1="0" x2="1">
    <stop offset="0" stop-color="#1b2a3e"/><stop offset="0.5" stop-color="#2c3d55"/><stop offset="1" stop-color="#16233a"/></linearGradient>
  <linearGradient id="g-concrete" x1="0" x2="1">
    <stop offset="0" stop-color="#2a3442"/><stop offset="0.4" stop-color="#4a5566"/><stop offset="1" stop-color="#232c38"/></linearGradient>
  <linearGradient id="g-intake" x1="0" x2="1">
    <stop offset="0" stop-color="#0b5d74"/><stop offset="1" stop-color="#1aa6c4"/></linearGradient>
  <linearGradient id="g-depth" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#020617" stop-opacity="0"/><stop offset="1" stop-color="#020617" stop-opacity="0.5"/></linearGradient>
  <radialGradient id="g-surface" cx="0.38" cy="0.35" r="0.8">
    <stop offset="0" stop-color="#9eeaf7"/><stop offset="0.3" stop-color="#4cc9e3"/><stop offset="0.7" stop-color="#1a9bbd"/>
    <stop offset="1" stop-color="#0d7393"/></radialGradient>
  <linearGradient id="g-wall" x1="0" x2="1">
    <stop offset="0" stop-color="#0a192e"/><stop offset="0.5" stop-color="#12284a"/><stop offset="1" stop-color="#081427"/></linearGradient>
  <linearGradient id="g-glass" x1="0" x2="1">
    <stop offset="0" stop-color="#e2e8f0" stop-opacity="0.14"/><stop offset="0.2" stop-color="#ffffff" stop-opacity="0.04"/>
    <stop offset="0.27" stop-color="#ffffff" stop-opacity="0.2"/><stop offset="0.33" stop-color="#ffffff" stop-opacity="0.03"/>
    <stop offset="0.85" stop-color="#94a3b8" stop-opacity="0.05"/><stop offset="1" stop-color="#cbd5e1" stop-opacity="0.18"/></linearGradient>
  <linearGradient id="g-steel" x1="0" x2="1">
    <stop offset="0" stop-color="#5b6b82"/><stop offset="0.35" stop-color="#c3cfdd"/><stop offset="1" stop-color="#3b4a60"/></linearGradient>
  <radialGradient id="g-shadow"><stop offset="0" stop-color="#000" stop-opacity="0.6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  <radialGradient id="g-glow"><stop offset="0" stop-color="#22d3ee" stop-opacity="0.16"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0"/></radialGradient>
  <radialGradient id="g-pool" cx="0.5" cy="0.45">
    <stop offset="0" stop-color="#67e8f9" stop-opacity="0.75"/><stop offset="0.7" stop-color="#22b8d8" stop-opacity="0.55"/>
    <stop offset="1" stop-color="#0e7490" stop-opacity="0.35"/></radialGradient>
  <linearGradient id="g-curtain" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#cffafe" stop-opacity="0.7"/><stop offset="1" stop-color="#22d3ee" stop-opacity="0.25"/></linearGradient>
  <linearGradient id="g-stream" x1="0" x2="1">
    <stop offset="0" stop-color="#0891b2"/><stop offset="0.45" stop-color="#ecfeff"/><stop offset="1" stop-color="#0891b2"/></linearGradient>`;
