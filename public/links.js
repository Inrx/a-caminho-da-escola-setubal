import { FLAG } from "./router.js";

/** Is this street piece drawn as part of the safe area? Only calm pieces between two junctions of the area are. */
export const drawn = (net, inside, e) => { const [a, b, , , , , flags] = net.edges[e]; return inside.has(a) && inside.has(b) && net.calm[e] === 1 && (flags & (FLAG.FORWARD | FLAG.BACK)) > 0; };

/**
 * The pieces of safe route that join separate patches of the area to the school, there and back.
 * Patches appear because the first and last 25 m and street crossings are excused but not calm, and because 10% is relative:
 * the same small detour can be under 10% for someone far away and over 10% for someone half-way.
 * A school can be reached from several sides. `doors` has one arrival point per patch around the grounds, nearest to `centre` first.
 * Returns the edges used, and `gaps`: only the stretches that leave the area as painted (25 m each side), so the map is not cluttered.
 */
export function links(net, inside, school, centre = net.nodes[school[0]]) {
  const next = new Map([...inside].map(n => [n, []])), reached = new Set(), edges = new Set(), runs = [];
  net.edges.forEach(([a, b], e) => { if (drawn(net, inside, e)) { next.get(a).push(b); next.get(b).push(a); } });
  const reach = start => { const queue = start.filter(n => inside.has(n) && !reached.has(n)); queue.forEach(n => reached.add(n)); while (queue.length) for (const n of next.get(queue.pop())) if (!reached.has(n)) { reached.add(n); queue.push(n); } };
  const [x, y] = centre, away = n => Math.hypot(net.nodes[n][0] - x, net.nodes[n][1] - y);
  const doors = [];
  for (const n of [...school].sort((a, b) => away(a) - away(b))) {
    if (!inside.has(n) || reached.has(n)) continue;
    const p = net.nodes[n], touches = [...reached].some(r => Math.hypot(net.nodes[r][0] - p[0], net.nodes[r][1] - p[1]) <= 50);
    reach([n]);
    if (!touches) doors.push(n);  // patches this close are painted as one
  }
  for (const n of [...inside].sort((a, b) => away(b) - away(a))) {  // furthest first: its route usually joins the nearer patches too
    if (reached.has(n)) continue;
    for (const route of [net.search(n, school, { strict: true }), net.search(school, n, { strict: true })])
    {
      let run = null;
      for (const s of route.steps) {
        reach([s.from, s.to]);
        if (drawn(net, inside, s.edge)) { run = null; continue; }
        edges.add(s.edge);
        if (!run) runs.push(run = []);
        run.push(...net.line(s));
        if (inside.has(s.to)) run = null;
      }
    }
    reach([n]);
  }
  const painted = [...inside].map(n => net.nodes[n]);
  net.edges.forEach(([a], e) => { if (drawn(net, inside, e)) painted.push(...points(net.line({ edge: e, from: a }))); });
  const gaps = runs.filter(run => points(run).some(([x, y]) => !painted.some(p => Math.abs(p[0] - x) <= 27 && Math.hypot(p[0] - x, p[1] - y) <= 27)));
  return { edges, gaps, doors };
}

/** Points at most 10 m apart along a line. */
function points(line) {
  const out = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]], n = Math.max(Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10), 1);
    for (let i = 1; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  }
  return out;
}
