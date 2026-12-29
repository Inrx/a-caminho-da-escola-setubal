// A small canvas map: pan, zoom, pinch, labels. Draws our own data, so no tile server sees where people look.
import { KIND, FLAG } from "./router.js";

const CELL = 1000;

export class StreetMap {
  constructor(box, { onPick, onSchool, onHazard, inPage = false }) {
    this.box = box; this.canvas = box.querySelector("canvas"); this.ctx = this.canvas.getContext("2d"); this.tip = box.querySelector("#tip");
    this.on = { onPick, onSchool, onHazard };
    this.view = { x: 0, y: 0, s: 0.1 };
    this.route = this.other = null; this.marks = []; this.home = null; this.school = null; this.showFast = false;
    this.links = [];  // lines that join separate areas
    this.doors = [];  // where routes reach the school grounds
    this.focus = null; this.over = null;  // highlighted lines, and a test for what else can be clicked
    this.areas = [];  // [{ path, color }], painted in order, so put the largest first
    this.inPage = inPage;  // the page scrolls: leave the wheel to it unless Ctrl or Cmd is held
    new ResizeObserver(() => this.resize()).observe(box);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { this.colors = null; this.draw(); });
    this.input();
  }

  load({ basemap, network, streets, places, schools, meta }) {
    this.meta = meta; this.network = network; this.streets = streets; this.places = places; this.schools = schools;
    this.shapes = {};
    for (const [name, rings] of basemap) {
      if (name === "building") { this.buildings = this.cells(rings, r => [r[0], r[1]], (p, r) => ring(p, r)); continue; }
      const p = this.shapes[name] = new Path2D();
      rings.forEach(r => ring(p, r, name !== "rail"));
    }
    const lines = network.edges.map((e, i) => ({ i, kind: e[3], beside: e[3] === KIND.BESIDE_MAIN || (e[6] & FLAG.BESIDE) > 0, pts: network.line({ edge: i, from: e[0] }), street: e[7], m: e[2] }));
    const draw = (p, l) => l.pts.forEach(([x, y], k) => k ? p.lineTo(x, y) : p.moveTo(x, y));
    const pick = f => this.cells(lines.filter(f), l => l.pts[0], draw);
    this.roads = {
      path: pick(l => l.beside || [KIND.NO_CARS, KIND.ACROSS].includes(l.kind)),
      small: pick(l => !l.beside && [KIND.SMALL_TOWN, KIND.SMALL_RURAL].includes(l.kind)), main: pick(l => l.kind === KIND.MAIN),
    };
    this.lines = lines; this.drawLine = draw;
    this.names = lines.filter(l => l.street >= 0 && l.m > 40 && !l.beside && l.kind !== KIND.ACROSS).sort((a, b) => (b.kind === KIND.MAIN) - (a.kind === KIND.MAIN) || b.m - a.m);
    this.updateFast();
  }

  updateFast() {
    this.fast = this.cells(this.lines.filter(l => !this.network.calm[l.i]), l => l.pts[0], this.drawLine);
  }

  cells(items, at, add) {
    const map = new Map();
    for (const it of items) {
      const [x, y] = at(it), key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      if (!map.has(key)) map.set(key, { x: Math.floor(x / CELL) * CELL, y: Math.floor(y / CELL) * CELL, path: new Path2D() });
      add(map.get(key).path, it);
    }
    return [...map.values()];
  }

  resize() {
    const r = this.box.getBoundingClientRect(), d = devicePixelRatio || 1;
    if (!r.width || !r.height) return;
    const first = !this.w;
    this.w = r.width; this.h = r.height; this.canvas.width = Math.round(r.width * d); this.canvas.height = Math.round(r.height * d); this.dpr = d;
    if (first && this.pending) this.fit(this.pending);
    this.draw(true);
  }

  toScreen(x, y) { return [(x - this.view.x) * this.view.s + this.w / 2, (this.view.y - y) * this.view.s + this.h / 2]; }
  toWorld(px, py) { return [(px - this.w / 2) / this.view.s + this.view.x, this.view.y - (py - this.h / 2) / this.view.s]; }

  fit(points) {
    if (!this.w) { this.pending = points; return; }
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const [l, r, b, t] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    this.view = { x: (l + r) / 2, y: (b + t) / 2, s: Math.min((this.w - 90) / Math.max(r - l, 150), (this.h - 130) / Math.max(t - b, 150), 1.6) };
    // Do not show the blank beyond our data if moving the map a little avoids it
    const v = this.view, keep = (at, half, lo, hi) => half * 2 > hi - lo ? (lo + hi) / 2 : Math.min(Math.max(at, lo + half), hi - half);
    if (this.meta) { v.x = keep(v.x, this.w / 2 / v.s, Math.min(0, l), Math.max(this.meta.width, r)); v.y = keep(v.y, this.h / 2 / v.s, Math.min(0, b), Math.max(this.meta.height, t)); }
    this.draw();
  }

  zoom(factor, px = this.w / 2, py = this.h / 2) {
    const [x, y] = this.toWorld(px, py), s = this.view.s = Math.min(Math.max(this.view.s * factor, 0.02), 6);
    this.view.x = x - (px - this.w / 2) / s; this.view.y = y + (py - this.h / 2) / s;
    this.draw();
  }

  draw(now) {
    if (now) return this.paint();
    this.frame ??= requestAnimationFrame(() => { this.frame = null; this.paint(); });
  }

  color(name) {
    if (!this.colors) {
      // Canvas cannot read light-dark(), so let the browser resolve each colour once per theme
      const probe = document.createElement("i"); this.box.append(probe); this.colors = {};
      for (const n of ["land", "sea", "wood", "beach", "building", "road", "roadline", "path", "rail", "maplabel", "halo", "safe", "bad", "ink", "bg", "sign", "area1", "area2"]) {
        probe.style.color = `var(--${n})`; this.colors[n] = getComputedStyle(probe).color;
      }
      probe.remove();
    }
    return this.colors[name];
  }

  paint() {
    if (!this.w || !this.lines) return;
    const c = this.ctx, { x, y, s } = this.view, d = this.dpr, col = n => this.color(n);
    const world = () => c.setTransform(s * d, 0, 0, -s * d, (this.w / 2 - x * s) * d, (this.h / 2 + y * s) * d);
    const [l, t] = this.toWorld(0, 0), [r, b] = this.toWorld(this.w, this.h);
    const seen = q => q.x < r + 300 && q.x + CELL > l - 300 && q.y < t + 300 && q.y + CELL > b - 300;
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = col("bg"); c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    world(); c.fillStyle = col("sea"); c.fillRect(0, 0, this.meta.width, this.meta.height);  // beyond this we have no data: leave it blank, not blue
    c.lineJoin = c.lineCap = "round";
    for (const [n, k] of [["land", "land"], ["wood", "wood"], ["park", "wood"], ["beach", "beach"], ["water", "sea"]]) { c.fillStyle = col(k); c.fill(this.shapes[n], "evenodd"); }
    if (s > 0.18) { c.fillStyle = col("building"); for (const q of this.buildings) if (seen(q)) c.fill(q.path); }
    // Streets widened by 25 m, as in the isochrone notebook. The darker edge first, so the areas merge into one outline
    const wide = Math.max(50, 5 / s);
    for (const a of this.areas) for (const [color, width] of [[a.edge, wide + 3 / s], [a.color, wide]]) { c.strokeStyle = col(color); c.lineWidth = width; c.stroke(a.path); }
    const stroke = (cells, color, px) => { c.strokeStyle = color; c.lineWidth = px / s; for (const q of cells) if (seen(q)) c.stroke(q.path); };
    if (s > 0.15) stroke(this.roads.path, col("path"), 1);
    c.strokeStyle = col("rail"); c.lineWidth = 1.5 / s; c.stroke(this.shapes.rail);
    const small = Math.max(0.7, 6.5 * s), main = Math.max(1.8, 11 * s);
    if (s > 0.12) stroke(this.roads.small, col("roadline"), small + 1.4);
    stroke(this.roads.main, col("roadline"), main + 1.6);
    if (s > 0.3) stroke(this.roads.small, col("road"), small);
    stroke(this.roads.main, col("road"), main);
    if (this.showFast) { c.globalAlpha = 0.55; stroke(this.fast, col("bad"), Math.max(1.6, 5 * s)); c.globalAlpha = 1; }

    const line = (parts, color, px, dash = []) => {
      c.strokeStyle = color; c.lineWidth = px / s; c.setLineDash(dash.map(v => v / s)); c.beginPath();
      for (const pts of parts) pts.forEach(([a, e], k) => k ? c.lineTo(a, e) : c.moveTo(a, e));
      c.stroke(); c.setLineDash([]);
    };
    if (this.doors.length && this.school) line(this.doors.map(p => [this.school, p]), col("ink"), 1.5, [3, 4]);
    if (this.links.length) { line(this.links, col("bg"), 6); line(this.links, col("safe"), 3); }
    if (this.other) { line(this.other, col("bg"), 6); line(this.other, col("ink"), 2.5, [2, 6]); }
    if (this.home && this.link) line([[this.home, this.link]], col("ink"), 1.5, [3, 4]);
    if (this.route) {
      if (this.focus) line(this.focus, col("ink"), 17);
      line(this.route.map(q => q.pts), col("bg"), 11);
      line(this.route.filter(q => !q.bad).map(q => q.pts), col("safe"), 6.5);
      line(this.route.filter(q => q.bad).map(q => q.pts), col("bad"), 6.5);
    }
    c.setTransform(d, 0, 0, d, 0, 0);
    this.labels(l, r, b, t);
    this.pins();
  }

  labels(l, r, b, t) {
    const c = this.ctx, s = this.view.s, taken = [];
    const free = (x, y, w, h) => {
      const q = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
      if (taken.some(o => q[0] < o[2] && q[2] > o[0] && q[1] < o[3] && q[3] > o[1])) return false;
      taken.push(q); return true;
    };
    const write = (text, x, y) => { c.lineWidth = 3.5; c.strokeStyle = this.color("halo"); c.strokeText(text, x, y); c.fillText(text, x, y); };
    c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = this.color("maplabel"); c.lineJoin = "round";
    for (const p of [this.home, this.school, ...this.marks.map(m => m.at)]) if (p) { const [x, y] = this.toScreen(p[0], p[1]); taken.push([x - 20, y - 36, x + 20, y + 16]); }
    const inside = (x, y) => x > l && x < r && y > b && y < t;
    if (s < 0.9) for (const [name, , x, y, rank] of this.places) {
      if (!inside(x, y) || (rank > 2 && s < 0.06) || (rank > 3 && s < 0.12)) continue;
      c.font = `${rank < 2 ? 800 : 600} ${rank < 2 ? 18 : 14}px Overpass, sans-serif`;
      const [px, py] = this.toScreen(x, y);
      if (free(px, py, c.measureText(name).width + 14, 22)) write(name, px, py);
    }
    if (s > 0.42) {
      c.font = "600 13px Overpass, sans-serif"; const near = new Map(); let n = 0;
      for (const q of this.names) {
        const a = q.pts[0], e = q.pts.at(-1), mx = (a[0] + e[0]) / 2, my = (a[1] + e[1]) / 2;
        if (!inside(mx, my) || (q.kind !== KIND.MAIN && s < 0.75)) continue;
        const name = this.streets[q.street], [px, py] = this.toScreen(mx, my), w = c.measureText(name).width;
        if (w > q.m * s * 1.5 || (near.get(q.street) ?? []).some(o => Math.hypot(o[0] - px, o[1] - py) < 320)) continue;
        let angle = -Math.atan2(e[1] - a[1], e[0] - a[0]);
        if (angle > Math.PI / 2) angle -= Math.PI; if (angle < -Math.PI / 2) angle += Math.PI;
        if (!free(px, py, Math.abs(Math.cos(angle)) * w + 16, Math.abs(Math.sin(angle)) * w + 16)) continue;
        near.set(q.street, [...(near.get(q.street) ?? []), [px, py]]);
        c.save(); c.translate(px, py); c.rotate(angle); write(name, 0, 0); c.restore();
        if (++n > 60) break;
      }
    }
  }

  pins() {
    const c = this.ctx, dot = (x, y, r, fill) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = fill; c.fill(); c.lineWidth = 2; c.strokeStyle = this.color("bg"); c.stroke(); };
    if (this.view.s > 0.05) for (const q of this.schools) { const [x, y] = this.toScreen(q[2], q[3]); dot(x, y, 6, this.color("sign")); }
    c.textAlign = "center"; c.textBaseline = "middle";
    this.marks.forEach(m => {
      const [x, y] = this.toScreen(...m.at);
      dot(x, y, 13, this.color(m.fixed ? "safe" : "bad")); c.fillStyle = this.color("bg"); c.font = "800 15px Overpass, sans-serif"; c.fillText(m.n, x, y + 1.5);
    });
    if (this.school) {  // a road sign for the school
      const [x, y] = this.toScreen(...this.school);
      c.fillStyle = this.color("ink"); c.fillRect(x - 1.5, y - 12, 3, 12);
      c.beginPath(); c.roundRect(x - 13, y - 37, 26, 26, 4); c.fillStyle = this.color("sign"); c.fill(); c.lineWidth = 2; c.strokeStyle = "#fff"; c.stroke();
      c.beginPath(); c.moveTo(x, y - 32); c.lineTo(x + 8, y - 26); c.lineTo(x + 8, y - 16); c.lineTo(x - 8, y - 16); c.lineTo(x - 8, y - 26); c.closePath(); c.fillStyle = "#fff"; c.fill();
    }
    if (this.home) {
      const [x, y] = this.toScreen(...this.home);
      c.beginPath(); c.moveTo(x, y); c.bezierCurveTo(x - 4, y - 10, x - 13, y - 14, x - 13, y - 23); c.arc(x, y - 23, 13, Math.PI, 0); c.bezierCurveTo(x + 13, y - 14, x + 4, y - 10, x, y);
      c.fillStyle = this.color("ink"); c.fill(); c.lineWidth = 2; c.strokeStyle = this.color("bg"); c.stroke();
      c.beginPath(); c.arc(x, y - 23, 5, 0, 7); c.fillStyle = this.color("bg"); c.fill();
    }
  }

  input() {
    const el = this.canvas, down = new Map(); let moved = 0, drag = false, gap = 0;
    const at = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const onHome = ([px, py]) => { if (!this.home) return false; const [x, y] = this.toScreen(...this.home); return Math.abs(px - x) < 20 && py > y - 44 && py < y + 10; };
    const hit = (list, get, [px, py], r) => list.find(q => { const [x, y] = this.toScreen(...get(q)); return Math.hypot(px - x, py - y) < r; });
    el.addEventListener("pointerdown", e => { el.setPointerCapture(e.pointerId); down.set(e.pointerId, at(e)); if (down.size === 1) { moved = 0; drag = onHome(at(e)); } else { drag = false; moved = 99; gap = 0; } });
    el.addEventListener("pointermove", e => {
      if (!this.lines) return;
      const p = at(e), q = down.get(e.pointerId);
      if (!q) return this.hover(p, hit(this.schools, s => [s[2], s[3]], p, 11), onHome(p));
      down.set(e.pointerId, p);
      if (down.size === 2) {
        const [a, b] = [...down.values()], g = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (gap) this.zoom(g / gap, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        gap = g;
      }
      const dx = p[0] - q[0], dy = p[1] - q[1]; moved += Math.abs(dx) + Math.abs(dy);
      if (drag) { this.home = this.toWorld(p[0], p[1]); this.draw(); if (moved > 5) this.on.onPick(...this.home, true); }
      else if (moved > 5) { this.view.x -= dx / this.view.s / down.size; this.view.y += dy / this.view.s / down.size; this.tip.hidden = true; this.draw(); }
    });
    const up = e => {
      if (!down.delete(e.pointerId)) return;
      gap = 0;
      if (down.size || e.type === "pointercancel" || !this.lines) return;
      const p = at(e);
      if (drag) { if (moved > 5) this.on.onPick(...this.toWorld(...p), false); }
      else if (moved <= 5) {
        const mark = hit(this.marks, m => m.at, p, 16), school = hit(this.schools, s => [s[2], s[3]], p, 12);
        if (mark) this.on.onHazard(mark.n, mark); else if (school) this.on.onSchool(this.schools.indexOf(school)); else this.on.onPick(...this.toWorld(...p), false);
      }
      drag = false;
    };
    el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", () => { this.tip.hidden = true; });
    el.addEventListener("wheel", e => { if (this.inPage && !e.ctrlKey && !e.metaKey) return; e.preventDefault(); this.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), ...at(e)); }, { passive: false });
    el.addEventListener("keydown", e => {
      const step = 80 / this.view.s, move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      if (move) { this.view.x += move[0]; this.view.y += move[1]; this.draw(); } else if (e.key === "+" || e.key === "=") this.zoom(1.4); else if (e.key === "-") this.zoom(1 / 1.4); else return;
      e.preventDefault();
    });
  }

  hover([px, py], school, onHome) {
    this.canvas.style.cursor = onHome ? "grab" : school || this.over?.(...this.toWorld(px, py)) ? "pointer" : "";
    this.tip.hidden = !school;
    if (school) { this.tip.textContent = school[0]; this.tip.style.left = `${Math.min(Math.max(px, 120), this.w - 120)}px`; this.tip.style.top = `${Math.max(py, 60)}px`; }
  }
}

function ring(p, r, close = true) {
  for (let k = 0; k < r.length; k += 2) k ? p.lineTo(r[k], r[k + 1]) : p.moveTo(r[0], r[1]);
  if (close) p.closePath();
}
