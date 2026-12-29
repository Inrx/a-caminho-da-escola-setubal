import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closest, stretch, AROUND } from "../public/stretch.js";
import { Network, KIND, MIN_PEOPLE, MAX_DETOUR, REDESIGN_WORKS_UP_TO, CALM_SMALL, CALM_MAIN, CROSS_FAST } from "../public/router.js";

const text = p => readFileSync(new URL(p, import.meta.url), "utf8"), load = p => JSON.parse(text(p));
const { total, plans, corridors, crossings } = load("../public/data/priorities.json"), summary = load("../public/data/summary.json"), schools = load("../public/data/schools.json");
const build = text("../build_priorities.mjs"), page = text("../public/prioridades.html"), constant = n => +build.match(new RegExp(`${n} = (\\d+)`))[1];
const network = () => new Network("walk", load("../public/data/walk-nodes.json"), load("../public/data/walk-edges.json"), load("../public/data/meta.json")[0].gapBelowLimit);

test("priorities: today's numbers are the ones on the schools page", () => {
  for (const p of plans) {
    const s = summary.find(r => r.school === p.school).walk;
    assert.equal(p.near, s.reach[0], schools[p.school][0]); assert.equal(p.before, s.covered[0], schools[p.school][0]);
  }
  for (const [k, f] of Object.entries({ near: p => p.near, before: p => p.before, first: p => p.first.people, second: p => p.second.people, bigOnly: p => p.bigOnly, smallBlocks: p => p.smallBlocks })) assert.equal(total[k], plans.reduce((t, p) => t + f(p), 0), k);
});

test("priorities: steps stay within their size, use only small works, and never lose people", () => {
  const net = network();
  for (const p of plans) {
    assert.ok(p.first.metres + p.first.crossings * constant("CROSSING_AS_METRES") <= constant("SMALL_WORKS") + 1);
    assert.ok(p.second.metres + p.second.crossings * constant("CROSSING_AS_METRES") <= constant("NEXT_WORKS") + 1);
    assert.ok(p.before <= p.first.people && p.first.people <= p.second.people && p.second.people <= p.near, schools[p.school][0]);
    for (const e of [...p.first.edges, ...p.second.edges]) assert.ok(![KIND.MAIN, KIND.BESIDE_MAIN].includes(net.edges[e][3]) && net.speed[e] <= REDESIGN_WORKS_UP_TO && !net.calm[e]);
    for (const n of [...p.first.nodes, ...p.second.nodes]) assert.ok(net.crossing(n) > 0, "already has traffic lights");
    if (p.gate >= 0) assert.ok(!net.edges.some(e => e[7] === p.gate && e[3] === KIND.MAIN), "school street on a main street");
  }
  for (const c of crossings) for (const n of c.nodes) assert.ok(net.crossing(n) > 0);
  for (const l of [corridors, crossings]) l.forEach((c, i) => assert.ok(!i || l[i - 1].people >= c.people));
});

test("priorities: the calculator agrees with the first step at the ten schools listed first", () => {
  // Independent of build_priorities: the calculator's own search, one home at a time
  const homes = load("../residents.json").walk;
  for (const p of plans.slice(0, 10)) {
    const net = network(), to = schools[p.school][4], here = schools[p.school];
    p.first.edges.forEach(e => { net.calm[e] = 1; }); p.first.nodes.forEach(n => { net.fastStreet[n] = -1; });
    let people = 0;
    for (const [h, n] of homes) {
      if (Math.hypot(net.nodes[h][0] - here[2], net.nodes[h][1] - here[3]) > 1000) continue;
      const trips = [[h, to], [to, h]].map(([a, b]) => { const quick = net.search(a, b); return quick && quick.minutes <= 10 && { quick, safe: net.search(a, b, { strict: true }) }; });
      if (trips.every(t => t && t.safe && (t.safe.minutes === t.quick.minutes || t.safe.minutes / t.quick.minutes - 1 < MAX_DETOUR))) people += n;
    }
    assert.ok(Math.abs(people - p.first.people) <= Math.max(3, p.first.people * 0.02), `${here[0]}: ${people} against ${p.first.people}`);
  }
});

test("priorities: every piece of the works is joined to its school on the map", () => {
  const { edges } = network();
  for (const p of plans) {
    const next = new Map(), add = (a, b) => next.set(a, [...(next.get(a) ?? []), b]);
    for (const e of [...p.joins, ...p.first.edges, ...p.second.edges]) { const [a, b] = edges[e]; add(a, b); add(b, a); }
    const seen = new Set(p.doors), queue = [...p.doors];
    while (queue.length) for (const b of next.get(queue.pop()) ?? []) if (!seen.has(b)) { seen.add(b); queue.push(b); }
    for (const e of [...p.first.edges, ...p.second.edges]) assert.ok(seen.has(edges[e][0]), `${schools[p.school][0]}: loose piece`);
    for (const n of [...p.first.nodes, ...p.second.nodes]) assert.ok(seen.has(n), `${schools[p.school][0]}: loose crossing`);
  }
});

test("priorities: every street in the tables and plans can be opened on the map", () => {
  const net = network(), on = (list, street) => list.some(e => net.edges[e][7] === street);
  for (const p of plans) {
    for (const [part, n] of [[p.first, "first"], [p.second, "second"]]) {
      assert.equal(part.edges.length, part.edgePeople.length); assert.equal(part.nodes.length, part.nodePeople.length);
      [...part.edgePeople, ...part.nodePeople].forEach(v => assert.ok(v >= 0 && v <= p.near, n));
    }
    for (const s of p.first.streets) assert.ok(s.metres ? on(p.first.edges, s.street) : p.first.nodes.some(n => net.edges[net.fastStreet[n]][7] === s.street), schools[p.school][0]);
    for (const s of p.second.streets.filter(s => s.metres && !on(p.first.edges, s.street))) assert.ok(on(p.second.edges, s.street));
    for (const s of p.main.streets.filter(s => s.metres)) assert.ok(on(p.main.edges, s.street), schools[p.school][0]);
    for (const e of [...p.first.edges, ...p.second.edges]) {
      const [a, b] = net.edges[e], hit = closest(net, [...p.first.edges, ...p.second.edges], net.nodes[a].slice(0, 2)), s = stretch(net, [...p.first.edges, ...p.second.edges], hit);
      assert.ok(!s.main && s.speed > CALM_SMALL && s.speed <= REDESIGN_WORKS_UP_TO + 0.5 && s.lines.length);
      if (e % 5) break;
    }
  }
  for (const c of corridors) { assert.ok(c.edges.includes(c.busiest)); assert.ok(plans.some(p => p.school === c.schools[0])); }
  for (const c of crossings) assert.ok(plans.some(p => p.school === c.schools[0]));
});

test("priorities page: numbers in the text match the code", () => {
  const code = { minutes: constant("MINUTES"), first: constant("SMALL_WORKS"), second: constant("NEXT_WORKS"), crossing: constant("CROSSING_AS_METRES"), tactical: REDESIGN_WORKS_UP_TO, few: MIN_PEOPLE };
  const quoted = [...page.matchAll(/<span data-n="(\w+)">([^<]+)<\/span>/g)];
  for (const [, n, v] of quoted) assert.equal(v, String(code[n]), n);
  assert.equal(new Set(quoted.map(q => q[1])).size, Object.keys(code).length);
  assert.ok(page.includes(`${CALM_SMALL} km/h nas ruas pequenas, ${CALM_MAIN} km/h ao longo das principais e ${CROSS_FAST} km/h nas travessias`));
});

test("priorities: clicking any red line describes that part of that street", () => {
  const net = network(), done = new Set();
  for (const p of plans) {
    assert.equal(p.main.people.length, p.main.edges.length);
    p.main.people.forEach(n => assert.ok(n >= 0 && n <= p.near));
    for (const e of p.main.edges.filter((e, i) => i % 6 === 0 && !done.has(e))) {
      done.add(e);
      const [a, b] = net.edges[e], at = [(net.nodes[a][0] + net.nodes[b][0]) / 2, (net.nodes[a][1] + net.nodes[b][1]) / 2], hit = closest(net, p.main.edges, at), s = stretch(net, p.main.edges, hit);
      assert.equal(s.street, net.edges[hit.edge][7]);
      assert.ok(s.used.includes(hit.edge) && s.lines.length && s.speed > CALM_MAIN && s.limit > 0);
      for (const q of s.lines.flat()) assert.ok(Math.hypot(q[0] - hit.at[0], q[1] - hit.at[1]) <= AROUND + 0.01);
    }
  }
  assert.ok(done.size > 100);
  assert.equal(closest(net, plans[0].main.edges, [-9999, -9999], 50), null);
});
