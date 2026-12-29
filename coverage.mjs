// Minutes from many homes to one school and back: `quick` and `safe` are the longer of the two trips, and `detour` is how
// much longer the safe route takes than the quickest one, in the worse direction (0 = no longer, 0.1 = 10% longer).
// `limit` applies to the quickest trip; safe trips are followed up to `maxDetour` beyond it.
// Same moves as Network.search, but for all homes at once.

class Queue {  // binary heap of [cost, item]
  h = [];
  push(c, v) { const h = this.h; let i = h.length; h.push([c, v]); while (i) { const p = (i - 1) >> 1; if (h[p][0] <= c) break; h[i] = h[p]; i = p; } h[i] = [c, v]; }
  pop() { const h = this.h, top = h[0], x = h.pop(); if (h.length) { let i = 0; for (;;) { let k = 2 * i + 1; if (k >= h.length) break; if (k + 1 < h.length && h[k + 1][0] < h[k][0]) k++; if (h[k][0] >= x[0]) break; h[i] = h[k]; i = k; } h[i] = x; } return top; }
}

function spread(size, seeds, limit, moves) {
  const cost = new Float64Array(size).fill(Infinity), q = new Queue();
  for (const [s, c] of seeds) if (c < cost[s]) { cost[s] = c; q.push(c, s); }
  while (q.h.length) {
    const [c, s] = q.pop();
    if (c > cost[s]) continue;
    moves(s, (t, step) => { const v = c + step; if (v <= limit && v < cost[t]) { cost[t] = v; q.push(v, t); } });
  }
  return cost;
}

export function coverage(net, school, homes, limit, maxDetour = 0) {
  const safeLimit = limit * (1 + maxDetour), longer = (safe, quick) => safe === quick ? 0 : safe / quick - 1;
  const n = net.nodes.length, STATES = 12, none = new Set();
  net.into ??= (() => { const into = Array.from({ length: n }, () => []); for (let a = 0; a < n; a++) for (let k = net.first[a]; k < net.first[a + 1]; k++) into[net.to[k]].push([a, k]); return into; })();
  const atSchool = net.ends(...school);
  const step = (state, node, k, ends) => { const m = net.move(state, node, k, ends); return m.ok && !(m.level > 0) ? m.next : -1; };
  const out = (node, f) => { for (let k = net.first[node]; k < net.first[node + 1]; k++) f(k); };

  const quickTo = spread(n, school.map(s => [s, 0]), limit, (b, go) => net.into[b].forEach(([a, k]) => go(a, net.minutes[k])));
  const quickBack = spread(n, school.map(s => [s, 0]), limit, (a, go) => out(a, k => go(net.to[k], net.minutes[k])));
  const allStates = school.flatMap(s => Array.from({ length: STATES }, (_, q) => [s + q * n, 0]));
  const safeTo = spread(n * STATES, allStates, safeLimit, (t, go) => {
    const b = t % n, want = (t - b) / n;
    for (const [a, k] of net.into[b]) for (let q = 0; q < STATES; q++) if (step(q, a, k, atSchool) === want) go(a + q * n, net.minutes[k]);
  });
  const safeBack = spread(n * STATES, school.map(s => [s, 0]), safeLimit, (s, go) => {
    const a = s % n;
    out(a, k => { const q = step((s - a) / n, a, k, atSchool); if (q >= 0) go(net.to[k] + q * n, net.minutes[k]); });
  });

  const quick = [], safe = [], detour = [];
  for (const [home] of homes) {
    const q = Math.max(quickTo[home], quickBack[home]);
    quick.push(q);
    if (q > limit) { safe.push(Infinity); detour.push(Infinity); continue; }
    // The last 25 m at home are excused too. Those rules differ per home, so finish each trip with a tiny local search.
    const near = net.ends(home), ends = near.size ? new Set([...atSchool, ...near]) : atSchool;
    const local = (seeds, enough) => {
      const cost = new Map(), queue = new Queue();
      for (const [s, c] of seeds) if (c <= safeLimit) { cost.set(s, c); queue.push(c, s); }
      let best = Infinity;
      while (queue.h.length) {
        const [c, s] = queue.pop(), a = s % n;
        if (c > cost.get(s)) continue;
        best = Math.min(best, enough(s, c));
        out(a, k => {
          if (!near.has(net.edge[k])) return;
          const next = step((s - a) / n, a, k, ends), t = net.to[k] + next * n, v = c + net.minutes[k];
          if (next >= 0 && v <= safeLimit && v < (cost.get(t) ?? Infinity)) { cost.set(t, v); queue.push(v, t); }
        });
      }
      return best;
    };
    const there = local([[home, 0]], (s, c) => c + safeTo[s]);
    const around = new Set([home]);
    for (const e of near) { around.add(net.edges[e][0]); around.add(net.edges[e][1]); }
    const back = local([...around].flatMap(a => Array.from({ length: STATES }, (_, x) => [a + x * n, safeBack[a + x * n]])), (s, c) => s % n === home ? c : Infinity);
    safe.push(Math.max(there, back));
    detour.push(Math.max(longer(there, quickTo[home]), longer(back, quickBack[home])));
  }
  return { quick, safe, detour };
}
