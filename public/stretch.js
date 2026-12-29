// What we know about one part of a street, for the priorities page: about 200 m around the point someone clicks.
import { KIND } from "./router.js";

export const AROUND = 100;  // metres each way. The guides want safe crossings at most 200 m apart
const isMain = k => k === KIND.MAIN || k === KIND.BESIDE_MAIN;

/** Nearest point on a line, and how far it is. */
function nearest(line, [x, y]) {
  let best = { d: Infinity };
  for (let k = 1; k < line.length; k++) {
    const [[ax, ay], [bx, by]] = [line[k - 1], line[k]], len = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len ? Math.min(Math.max(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len, 0), 1) : 0, p = [ax + t * (bx - ax), ay + t * (by - ay)], d = Math.hypot(p[0] - x, p[1] - y);
    if (d < best.d) best = { d, p };
  }
  return best;
}
const lineOf = (net, e) => net.line({ edge: e, from: net.edges[e][0] });

/** The closest of `edges` to a point, within `reach` metres: { edge, at } or null. */
export function closest(net, edges, point, reach = Infinity) {
  let best = null;
  for (const e of edges) { const { d, p } = nearest(lineOf(net, e), point); if (d <= reach && (!best || d < best.d)) best = { d, edge: e, at: p }; }
  return best;
}

function connected(net, start, edges) {
  const seen = new Set([start]), nodes = new Set(net.edges[start].slice(0, 2));
  for (let grew = true; grew;) {
    grew = false;
    for (const e of edges) { const [a, b] = net.edges[e]; if (!seen.has(e) && (nodes.has(a) || nodes.has(b))) { seen.add(e); nodes.add(a); nodes.add(b); grew = true; } }
  }
  return seen;
}

/** The part of a street around `at`. `edges` are the lines of one kind on the map; the facts also use the rest of that street nearby. */
export function stretch(net, edges, { edge, at }) {
  const street = net.edges[edge][7], main = isMain(net.edges[edge][3]);
  const alike = e => net.edges[e][7] === street && [KIND.NO_CARS, KIND.ACROSS].includes(net.edges[e][3]) === false && isMain(net.edges[e][3]) === main && nearest(lineOf(net, e), at).d <= AROUND;
  // Streets with no name on the map are only the same street if they touch
  const joined = street < 0 ? connected(net, edge, net.edges.map((_, e) => e).filter(alike)) : null, near = e => joined ? joined.has(e) : alike(e);
  // Cut the lines at the edge of the circle, so that a long piece is not all highlighted
  const inside = p => Math.hypot(p[0] - at[0], p[1] - at[1]) <= AROUND, lines = [], used = edges.filter(near);
  for (const e of used) {
    let run = null;
    const line = lineOf(net, e);
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [line[k - 1], line[k]], n = Math.max(Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 5), 1);
      for (let i = k > 1 ? 1 : 0; i <= n; i++) { const p = [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]; if (inside(p)) { if (!run) lines.push(run = []); run.push(p); } else run = null; }
    }
  }
  const all = net.edges.map((_, e) => e).filter(near), out = { street, main, used, lines, speed: 0, limit: 0, steep: 0, width: null, lights: false, marked: 0, unmarked: 0 };
  let wide = 0, metres = 0;
  const spots = [];
  for (const e of all) {
    const [a, b, m, kind, limit, , , , width] = net.edges[e];
    out.speed = Math.max(out.speed, Math.round(net.speed[e])); out.limit = Math.max(out.limit, limit);
    if (width != null) { wide += width * m; metres += m; }
    if (m >= 15) out.steep = Math.max(out.steep, Math.abs(net.nodes[a][2] - net.nodes[b][2]) / 10 / m);
    if (kind === KIND.MAIN) for (const n of [a, b]) {
      const level = net.crossing(n), p = net.nodes[n];
      if (!inside(p)) continue;
      if (level === 0) out.lights = true;
      if (level === 2) out.unmarked++;
      if (level === 1 && !spots.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) <= 60)) spots.push(p);  // both sides of one crossing count once
    }
  }
  out.marked = spots.length;
  if (metres) out.width = Math.round(wide / metres);
  return out;
}
