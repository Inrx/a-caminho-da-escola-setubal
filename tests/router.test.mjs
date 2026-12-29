import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Network, KIND, FLAG, P85_ABOVE, isCalm, deathRisk, stoppingDistance, bikeSpeed } from "../public/router.js";

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const parity = load("./parity.json"), gap = load("../public/data/meta.json")[0].gapBelowLimit, schools = load("../public/data/schools.json");
const net = Object.fromEntries(["walk", "bike"].map(m => [m, new Network(m, load(`../public/data/${m}-nodes.json`), load(`../public/data/${m}-edges.json`), gap)]));

test("published curves match the notebook", () => {
  assert.equal(Math.round(deathRisk(50) / deathRisk(30)), 6);
  assert.ok(Math.abs(stoppingDistance(50) - 34.9) < 0.1);
  assert.ok(Math.abs(bikeSpeed(0) - 15) < 0.05);
});

for (const mode of ["walk", "bike"]) {
  const g = net[mode];
  test(`${mode}: typical car speed and danger match the notebook, and streets are judged 8.3 km/h above it`, () => {
    const judged = g.speed.slice();
    g.setSpeeds(32, 0);  // the notebook uses the typical speed
    const index = new Map();
    g.edges.forEach(([a, b], e) => { const k = `${Math.min(a, b)}-${Math.max(a, b)}`; index.set(k, [...(index.get(k) ?? []), e]); });
    let compared = 0;
    for (const [i, j, m, speed, weight] of parity[mode].edges) {
      const same = (index.get(`${Math.min(i, j)}-${Math.max(i, j)}`) ?? []).filter(e => Math.abs(g.edges[e][2] - m) < 0.6 && g.edges[e][3] !== KIND.ACROSS && !(g.edges[e][6] & FLAG.BESIDE));  // two website rules the notebook does not have
      if (!same.length) continue;
      compared++;
      assert.ok(same.some(e => Math.abs(g.speed[e] - speed) < 0.05 && Math.abs(g.danger[e] / g.edges[e][2] - weight) < 0.02 * Math.max(weight, 1)), `edge ${i}-${j}: ${same.map(e => g.speed[e])} vs ${speed}`);
    }
    assert.ok(compared > 1000, `only ${compared} compared`);
    judged.forEach((v, e) => assert.ok(Math.abs(v - g.speed[e] - (g.speed[e] > 0 ? 8.2912 : 0)) < 1e-6));
    g.setSpeeds();
  });

  test(`${mode}: longest of both trips matches the notebook`, () => {
    const off = parity[mode].times.slice(0, 200).map(([home, school, minutes]) => Math.abs(Math.max(g.search(home, school)?.minutes ?? 0, g.search(school, home)?.minutes ?? 0) - minutes)).sort((a, b) => a - b);
    console.log(`  ${mode} minutes off: median ${off[100].toFixed(3)}, worst ${off.at(-1).toFixed(3)}`);
    assert.ok(off.at(-1) < 0.15);
  });

  test(`${mode}: no route leaves a fast street just to rejoin it nearby`, () => {
    for (let k = 0; k < 60; k++) {
      const p = g.plan(parity[mode].times[k][0], schools[k % 57][mode === "walk" ? 4 : 5], 10);
      if (p.verdict !== "none" && p.verdict !== "far") continue;
      const risk = r => r.danger + r.crossings.reduce((t, c) => t + [0, 150, 400][c.level], 0);
      assert.equal(g.straighten(p.route, risk, p.quickest).metres, p.route.metres);
      for (let i = 1; i < p.route.steps.length; i++) assert.equal(p.route.steps[i].from, p.route.steps[i - 1].to);
    }
  });

  // At the 85th percentile almost no trip is safe, so typical speeds are tried too, to exercise the safe verdict
  for (const above of [P85_ABOVE, 0]) test(`${mode}, ${above ? "85th percentile" : "typical speed"}: a safe verdict never contains a hazard, and fixing every hazard is always enough`, () => {
    g.setSpeeds(32, above);
    const col = mode === "walk" ? 4 : 5, tally = {};
    let longest = 0;
    for (let k = 0; k < 120; k++) {
      const [home] = parity[mode].times[k], school = schools[k % 57][col];
      const t = performance.now(), p = g.plan(home, school, 10);
      longest = Math.max(longest, performance.now() - t);
      tally[p.verdict] = (tally[p.verdict] ?? 0) + 1;
      if (p.verdict === "unreachable") continue;
      assert.ok(p.route.minutes <= p.quickest.minutes + 10 + 1e-6);
      if (p.verdict === "safe") {
        assert.equal(g.hazards(p.route).length, 0);
        let run = 0;  // fast metres in a row, away from the two ends
        const ends = g.ends(home, ...school);
        for (const s of p.route.steps) { run = s.stub && !ends.has(s.edge) ? run + g.edges[s.edge][2] : 0; assert.ok(run <= 25); }
        assert.ok(p.route.steps.every(s => (s.stub && g.edges[s.edge][2] <= 25) || isCalm(g.edges[s.edge][3], g.speed[s.edge], g.edges[s.edge][6])));
      } else {
        assert.ok(p.route.minutes === p.quickest.minutes || p.route.minutes < p.quickest.minutes * 1.1, "an unsafe route is never a real detour");
        assert.ok(p.hazards.length > 0);
        const edges = new Set(p.hazards.flatMap(h => h.edges)), nodes = new Set(p.hazards.flatMap(h => h.nodes));
        assert.ok(g.search(home, school, { strict: true, fixedEdges: edges, fixedNodes: nodes }), "fixing all hazards should open a safe route");
        assert.ok(g.dangerAfter(p.route, edges) < p.route.danger || edges.size === 0);
      }
    }
    g.setSpeeds();
    if (!above) assert.ok(tally.safe > 0);
    console.log(`  ${mode}`, tally, `slowest plan ${longest.toFixed(0)} ms`);
  });
}
