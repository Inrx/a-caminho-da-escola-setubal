// Routing and safety rules. Formulas are ports of setubal_safer_school_routes.py; anything marked ASSUMED is not in the notebook.

export const KIND = { NO_CARS: 0, SMALL_TOWN: 1, SMALL_RURAL: 2, MAIN: 3, ACROSS: 4, BESIDE_MAIN: 5 };
export const FLAG = { FORWARD: 1, BACK: 2, TRACK: 4, STEPS: 8, SERVICE: 16, BESIDE: 32 };  // BESIDE = a pavement drawn as its own line along a small street, judged like that street

export const CALM_SMALL = 35, CALM_MAIN = 31, CROSS_FAST = 33;
// Streets are judged by the 85th percentile speed: 85 in 100 cars go this fast or slower. It is INFERRED, not measured:
// typical speed + 1.0364 standard deviations, with the notebook's assumed spread of 8 km/h and a normal curve.
export const SPREAD = 8, P85_ABOVE = 1.0364 * SPREAD;
export const SMALL_TYPICAL = 32;              // ASSUMED in the notebook: typical speed on small streets in town
const REDESIGN = 14;                          // km/h slower after a street redesign
const WIDTH_EFFECT = 3;                       // km/h per 10 m wider than usual
export const REDESIGN_WORKS_UP_TO = 60;       // ASSUMED: faster roads need separation, not humps
// ASSUMED: up to this many metres in a row on a fast street is part of getting across a street, not a walk along it.
// Fast pieces this close to either end of the trip are part of leaving home or reaching the school.
export const STUB = 25;
// How a junction was reached: along a main street (0), by a side street or path (1), or part-way through getting
// across (2 and up, counting metres used in steps of 2.5, because the map often cuts one crossing into many pieces)
const ALONG = 0, SIDE = 1, STEP = 2.5, STATES = 2 + STUB / STEP;
// ASSUMED: leaving a fast street and rejoining it is not worth it if staying on means at most this many metres,
// and the way round is at least this many times longer
export const DODGE = { metres: 150, times: 1.5 };
// A real detour is only worth it for a fully safe route. An unsafe one must take less than 10% longer than the quickest.
// The schools summary uses the same limit for "safe and direct".
export const MAX_DETOUR = 0.1;
// ASSUMED: with fewer residents than this near a school, no percentage: a handful of people would swing it, and the population is modelled
export const MIN_PEOPLE = 200;
// ASSUMED: used only to choose between unsafe routes, in metres of quiet street. Never shown as a score.
const CROSS_PENALTY = [0, 150, 400];

const isMain = k => k === KIND.MAIN || k === KIND.BESIDE_MAIN;

/** Typical speed as in the notebook, plus `above` to reach the 85th percentile (0 = typical speed). */
export function carSpeed(kind, limit, widerDm, smallSpeed, gap, above = P85_ABOVE) {
  if (kind === KIND.NO_CARS || kind === KIND.ACROSS) return 0;
  let v = limit > 30 ? limit - gap : limit;
  if (kind === KIND.SMALL_TOWN) v = Math.min(v, smallSpeed);
  return Math.max(v + widerDm / 100 * WIDTH_EFFECT, 10) + above;
}

export function dangerPerMetre(kind, speed) {
  if (speed <= 0) return 0;
  return Math.sqrt(isMain(kind) ? 10 : 1) * Math.exp(0.08 * (Math.min(speed, 60) - 30));
}

export const isCalm = (kind, speed, flags = 0) => speed <= (isMain(kind) ? CALM_MAIN : CALM_SMALL) || (flags & FLAG.TRACK) > 0;

export function redesignedSpeed(kind, speed, widerDm) {
  const target = isMain(kind) ? 30 : 20;
  return speed <= target ? speed : Math.max(speed - REDESIGN - Math.max(widerDm / 100 * WIDTH_EFFECT, 0), target);
}

export function stoppingDistance(kmh, slope = 0) {
  const v = kmh / 3.6;
  return v * 1.5 + v * v / (2 * 9.81 * (0.7 + slope));
}
export const deathRisk = kmh => 1 / (1 + Math.exp(-Math.log(1.11) * (kmh - 59)));

// Child cycling speed at constant effort, solved on a grid of slopes as in the notebook
const bikeTable = (() => {
  const drag = 0.5 * 1.2 * 0.45, weight = 50 * 9.81, flat = 15 / 3.6;
  const power = flat * (weight * 0.008 + drag * flat ** 2);
  return Array.from({ length: 161 }, (_, k) => {
    const s = -0.2 + k * 0.0025, need = v => v * (weight * (0.008 + s) + drag * v * v) - power;
    let v0 = 0.3, f0 = need(v0);
    if (f0 >= 0) return v0;
    for (let n = 1; n < 400; n++) {
      const v = 0.3 + n * 7.7 / 399, f = need(v);
      if (f >= 0) return v0 + (v - v0) * -f0 / (f - f0);
      v0 = v; f0 = f;
    }
    return 8;
  });
})();
export function bikeSpeed(slope) {
  const at = Math.min(Math.max((slope + 0.2) / 0.0025, 0), 160), k = Math.min(Math.floor(at), 159);
  return Math.min(Math.max((bikeTable[k] + (bikeTable[k + 1] - bikeTable[k]) * (at - k)) * 3.6, 4.5), 20);
}
const walkMinutes = (m, s) => m / 75 * Math.exp(3.5 * Math.abs(s + 0.05)) / Math.exp(0.175);

export class Network {
  constructor(mode, nodes, edges, gap) {
    Object.assign(this, { mode, nodes, edges, gap });
    const n = nodes.length, count = new Int32Array(n + 1);
    const arcs = [];
    edges.forEach(([a, b, m, , , , flags], e) => {
      const rise = (nodes[b][2] - nodes[a][2]) / 10, slope = Math.min(Math.max(rise / Math.max(m, 30), -0.2), 0.2);
      if (flags & FLAG.FORWARD) arcs.push([a, b, e, slope]);
      if (flags & FLAG.BACK) arcs.push([b, a, e, -slope]);
    });
    for (const [a] of arcs) count[a + 1]++;
    for (let i = 0; i < n; i++) count[i + 1] += count[i];
    this.first = count;
    const at = count.slice();
    this.to = new Int32Array(arcs.length); this.edge = new Int32Array(arcs.length);
    this.slope = new Float32Array(arcs.length); this.minutes = new Float64Array(arcs.length);
    for (const [a, b, e, s] of arcs) {
      const k = at[a]++, m = edges[e][2];
      this.to[k] = b; this.edge[k] = e; this.slope[k] = s;
      this.minutes[k] = mode === "walk" ? walkMinutes(m, s) : m / 1000 / bikeSpeed(s) * 60;
    }
    this.setSpeeds();
  }

  setSpeeds(smallSpeed = SMALL_TYPICAL, above = P85_ABOVE) {
    const { edges, nodes } = this;
    this.speed = new Float64Array(edges.length); this.danger = new Float64Array(edges.length); this.calm = new Uint8Array(edges.length);
    this.fastStreet = new Int32Array(nodes.length).fill(-1);  // a fast main street passes through this junction
    edges.forEach(([a, b, m, kind, limit, wider, flags], e) => {
      const v = this.speed[e] = carSpeed(kind, limit, wider, smallSpeed, this.gap, above);
      this.danger[e] = m * dangerPerMetre(kind, v);
      this.calm[e] = isCalm(kind, v, flags) ? 1 : 0;
      if (this.mode === "walk" && kind === KIND.MAIN && v > CROSS_FAST)
        for (const n of [a, b]) if (this.fastStreet[n] < 0 || v > this.speed[this.fastStreet[n]]) this.fastStreet[n] = e;
    });
  }

  // 0 = traffic lights within 30 m, 1 = marked only, 2 = nothing mapped, -1 = no fast main street here
  crossing(n) { return this.fastStreet[n] < 0 ? -1 : this.nodes[n][3]; }

  nearest(x, y) {
    let best = -1, d = Infinity;
    this.nodes.forEach(([nx, ny], i) => {
      const q = (nx - x) ** 2 + (ny - y) ** 2;
      if (q < d && this.first[i + 1] > this.first[i]) { d = q; best = i; }
    });
    return { node: best, metres: Math.sqrt(d) };
  }

  /** Street pieces within STUB metres of either end of a trip. */
  ends(...points) {
    const near = new Set();
    for (const p of points) {
      const reach = new Map([[p, 0]]), queue = [p];
      while (queue.length) {
        const node = queue.shift();
        for (let k = this.first[node]; k < this.first[node + 1]; k++) {
          const m = reach.get(node) + this.edges[this.edge[k]][2];
          if (m > STUB) continue;
          near.add(this.edge[k]);
          if (m < (reach.get(this.to[k]) ?? Infinity)) { reach.set(this.to[k], m); queue.push(this.to[k]); }
        }
      }
    }
    return near;
  }

  /** One move from a junction: the state it leads to, whether it crosses a fast street, and whether it is safe. */
  move(state, node, k, ends, fixedNodes) {
    const e = this.edge[k], [, , m, kind] = this.edges[e], side = kind !== KIND.MAIN, calm = this.calm[e] === 1;
    // By bike the notebook allows no exceptions, so only the two ends of the trip are excused
    const used = state + Math.ceil(m / STEP), gate = ends.has(e);
    const stub = !calm && (gate || (state !== ALONG && used < STATES && this.mode === "walk"));
    const level = side && state !== ALONG && !fixedNodes?.has(node) ? this.crossing(node) : -1;
    return { next: stub && state !== ALONG ? (gate ? Math.max(state, 2) : used) : side ? SIDE : ALONG, level, stub, ok: calm || stub };
  }

  /** Cheapest path between two junctions, or between any of several (a school has more than one side). A junction has several states, because danger depends on whether you cross a street or follow it. */
  search(from, to, { strict = false, dangerWeight = 0, fixedEdges, fixedNodes } = {}) {
    const n = this.nodes.length, cost = new Float64Array(STATES * n).fill(Infinity), prev = new Int32Array(STATES * n).fill(-1), via = new Int32Array(STATES * n).fill(-1);
    const done = new Uint8Array(STATES * n), heap = new Heap(), ends = this.ends(...[from, to].flat()), goals = new Set([to].flat());
    for (const f of [from].flat()) { cost[f] = 0; heap.push(0, f); }
    let goal = -1;
    while (heap.size) {
      const s = heap.pop();
      if (done[s]) continue;
      done[s] = 1;
      const node = s % n, state = (s - node) / n;
      if (goals.has(node)) { goal = s; break; }
      for (let k = this.first[node]; k < this.first[node + 1]; k++) {
        const e = this.edge[k], fixed = fixedEdges?.has(e), { next, level, ok } = this.move(state, node, k, ends, fixedNodes);
        if (strict && ((!ok && !fixed) || level > 0)) continue;
        let step = this.minutes[k];
        if (dangerWeight) step += dangerWeight * ((fixed ? this.edges[e][2] : this.danger[e]) + (level > 0 ? CROSS_PENALTY[level] : 0));
        const t = this.to[k] + next * n, c = cost[s] + step;
        if (c < cost[t]) { cost[t] = c; prev[t] = s; via[t] = k; heap.push(c, t); }
      }
    }
    if (goal < 0) return null;
    const arcs = [];
    let s = goal;
    for (; prev[s] >= 0; s = prev[s]) arcs.push(via[s]);
    return this.describe(s, arcs.reverse(), ends);
  }

  describe(from, arcs, ends) {
    const steps = [], crossings = [];
    let node = from, state = ALONG, minutes = 0, metres = 0, danger = 0, climb = 0, calmMetres = 0;
    for (const k of arcs) {
      const e = this.edge[k], m = this.edges[e][2], { next, level, stub, ok } = this.move(state, node, k, ends);
      if (level >= 0) crossings.push({ node, level, metres, edge: this.fastStreet[node], speed: this.speed[this.fastStreet[node]] });
      steps.push({ arc: k, edge: e, from: node, to: this.to[k], slope: this.slope[k], at: metres, stub, ok });
      minutes += this.minutes[k]; metres += m; danger += this.danger[e];
      climb += Math.max(this.nodes[this.to[k]][2] - this.nodes[node][2], 0) / 10;
      if (ok) calmMetres += m;
      node = this.to[k]; state = next;
    }
    return { from, to: node, steps, crossings, minutes, metres, danger, climb, calmMetres };
  }

  /** The fast parts of a route, merged by street, plus unprotected crossings of fast main streets. */
  hazards(route) {
    const stretches = new Map(), spots = [];
    for (const s of route.steps) {
      const [, , m, kind, limit, wider, flags, street, width] = this.edges[s.edge];
      if (s.ok) continue;
      const key = `${street}|${isMain(kind)}`;
      const h = stretches.get(key) ?? { type: "stretch", street, main: isMain(kind), rural: kind === KIND.SMALL_RURAL, edges: [], nodes: [], metres: 0, danger: 0, speed: 0, limit: 0, steep: 0, width: 0, widthMetres: 0, wider: 0, beside: 0, at: s.at };
      h.edges.push(s.edge); h.metres += m; h.danger += this.danger[s.edge];
      h.speed = Math.max(h.speed, this.speed[s.edge]); h.limit = Math.max(h.limit, limit);
      if (m >= 15) h.steep = Math.max(h.steep, Math.abs(s.slope));
      if (width != null) { h.width += width * m; h.widthMetres += m; }
      h.wider = Math.max(h.wider, wider / 10);
      if (kind === KIND.BESIDE_MAIN || flags & FLAG.BESIDE) h.beside += m;
      stretches.set(key, h);
    }
    for (const c of route.crossings) {
      if (c.level < 1) continue;
      const [, , , , limit, , , street, width] = this.edges[c.edge];
      const half = spots.findLast(o => o.street === street && c.metres - o.last < 50);  // the other side of a dual carriageway
      if (half) { half.nodes.push(c.node); half.last = c.metres; half.level = Math.max(half.level, c.level); half.speed = Math.max(half.speed, c.speed); continue; }
      spots.push({ last: c.metres, type: "crossing", street, main: true, level: c.level, edges: [], nodes: [c.node], speed: c.speed, limit, width, at: c.metres, steep: this.steepAt(c.node) });
    }
    const list = [...stretches.values(), ...spots];
    for (const h of list) if (h.widthMetres) h.width /= h.widthMetres;
    return list.sort((a, b) => a.at - b.at);
  }

  steepAt(node) {
    let steep = 0;
    for (let k = this.first[node]; k < this.first[node + 1]; k++)
      if (this.edges[this.edge[k]][3] === KIND.MAIN && this.edges[this.edge[k]][2] >= 15) steep = Math.max(steep, Math.abs(this.slope[k]));
    return steep;
  }

  /** Danger of a route once some hazards are fixed. */
  dangerAfter(route, fixedEdges) {
    let total = 0;
    for (const { edge: e } of route.steps) {
      const [, , m, kind, , wider] = this.edges[e];
      if (!fixedEdges.has(e)) total += this.danger[e];
      else if (this.speed[e] > REDESIGN_WORKS_UP_TO) total += m;  // a separate path counts like a quiet street, as tracks do in the notebook
      else total += m * dangerPerMetre(kind, redesignedSpeed(kind, this.speed[e], wider));
    }
    return total;
  }

  /**
   * The best route for a child. `extra` = minutes the family accepts on top of the quickest route, if that makes it safe.
   * verdict: "safe" | "far" (a safe route exists, but is longer than that) | "none" | "unreachable"
   */
  plan(from, to, extra) {
    const quickest = this.search(from, to);
    if (!quickest) return { verdict: "unreachable" };
    const safe = this.search(from, to, { strict: true });
    if (safe && safe.minutes <= quickest.minutes + extra + 1e-9) return { verdict: "safe", route: safe, quickest, safe, hazards: [] };
    const risk = r => r.danger + r.crossings.reduce((t, c) => t + CROSS_PENALTY[c.level], 0);
    let route = quickest;
    for (const dangerWeight of [0.0001, 0.0003, 0.001, 0.003, 0.01, 0.03, 0.1, 1]) {
      const r = this.search(from, to, { dangerWeight });
      if (r.minutes <= quickest.minutes + extra && r.minutes < quickest.minutes * (1 + MAX_DETOUR) && risk(r) < risk(route) - 1e-6) route = r;
    }
    route = this.straighten(route, risk, quickest);
    return { verdict: safe ? "far" : "none", route, quickest, safe, hazards: this.hazards(route) };
  }

  /** Metres and arcs from one junction to others nearby, using only fast streets. */
  alongFast(from) {
    const reach = new Map([[from, { m: 0, arcs: [] }]]), queue = [from];
    while (queue.length) {
      const node = queue.shift(), here = reach.get(node);
      for (let k = this.first[node]; k < this.first[node + 1]; k++) {
        const m = here.m + this.edges[this.edge[k]][2];
        if (this.calm[this.edge[k]] || m > DODGE.metres || m >= (reach.get(this.to[k])?.m ?? Infinity)) continue;
        reach.set(this.to[k], { m, arcs: [...here.arcs, k] }); queue.push(this.to[k]);
      }
    }
    return reach;
  }

  /** Remove impractical dodges: where a route leaves a fast street only to rejoin it nearby, stay on the street. */
  straighten(route, risk, quickest) {
    const crossings = r => risk(r) - r.danger;
    for (;;) {
      const { steps } = route, last = steps.length;
      const onFast = i => (i > 0 && !steps[i - 1].ok) || (i < last && !steps[i].ok);
      const nodes = [route.from, ...steps.map(s => s.to)], at = [...steps.map(s => s.at), route.metres], options = [];
      for (let i = 0; i < last; i++) {
        if (!onFast(i)) continue;
        const reach = this.alongFast(nodes[i]);
        for (let j = i + 2; j <= last; j++) {
          const direct = reach.get(nodes[j]), round = at[j] - at[i];
          if (direct && onFast(j) && round >= direct.m * DODGE.times) options.push({ i, j, arcs: direct.arcs, saves: round - direct.m });
        }
      }
      let better = null;
      for (const o of options.sort((a, b) => b.saves - a.saves)) {
        const arcs = [...steps.slice(0, o.i).map(s => s.arc), ...o.arcs, ...steps.slice(o.j).map(s => s.arc)];
        const r = this.describe(route.from, arcs, this.ends(route.from, route.to));
        // Never trade a detour for an extra unprotected crossing, lost time, or more danger than the quickest route
        if (r.minutes < route.minutes && crossings(r) <= crossings(route) && r.danger <= quickest.danger) { better = r; break; }
      }
      if (!better) return route;
      route = better;
    }
  }

  /** Coordinates of one route step, in travel order. */
  line({ edge, from }) {
    const [a, b, , , , , , , , mid] = this.edges[edge], points = [this.nodes[a].slice(0, 2)];
    for (let k = 0; k < mid.length; k += 2) points.push([mid[k], mid[k + 1]]);
    points.push(this.nodes[b].slice(0, 2));
    return from === a ? points : points.reverse();
  }
}

class Heap {
  constructor() { this.c = []; this.v = []; }
  get size() { return this.c.length; }
  push(c, v) {
    let i = this.c.length;
    while (i) {
      const p = (i - 1) >> 1;
      if (this.c[p] <= c) break;
      this.c[i] = this.c[p]; this.v[i] = this.v[p]; i = p;
    }
    this.c[i] = c; this.v[i] = v;
  }
  pop() {
    const top = this.v[0], c = this.c.pop(), v = this.v.pop(), n = this.c.length;
    if (n) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= n) break;
        if (k + 1 < n && this.c[k + 1] < this.c[k]) k++;
        if (this.c[k] >= c) break;
        this.c[i] = this.c[k]; this.v[i] = this.v[k]; i = k;
      }
      this.c[i] = c; this.v[i] = v;
    }
    return top;
  }
}
