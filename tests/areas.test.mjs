import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Network } from "../public/router.js";
import { drawn, links } from "../public/links.js";

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const schools = load("../public/data/schools.json"), gap = load("../public/data/meta.json")[0].gapBelowLimit;
const residents = load("../residents.json"), summary = load("../public/data/summary.json"), areas = load("../public/data/areas.json");

for (const [mode, col, limits] of [["walk", 4, [10, 20]], ["bike", 5, [15, 30]]]) {
  test(`${mode}: people inside each mapped area add up to the published numbers, for every school`, () => {
    const people = new Map(residents[mode]);
    summary.forEach(row => {
      let sum = 0;
      areas[row.school][mode].forEach((nodes, k) => {
        sum += nodes.reduce((t, n) => t + (people.get(n) ?? 0), 0);
        assert.equal(Math.round(sum), row[mode].covered[k], `${schools[row.school][0]}, ${limits[k]} min`);
      });
    });
  });

  test(`${mode}: a junction is inside the area exactly when a safe route under 10% longer than the quickest exists both ways`, () => {
    const net = new Network(mode, load(`../public/data/${mode}-nodes.json`), load(`../public/data/${mode}-edges.json`), gap);
    let inside = 0, checked = 0;
    for (const k of [0, 5, 10, 13, 17, 25, 33, 40, 46, 52]) {
      const target = schools[k][col], [short, extra] = areas[k][mode], band = new Map([...short.map(n => [n, 0]), ...extra.map(n => [n, 1])]);
      const spread = (list, n) => list.filter((_, i) => i % Math.ceil(list.length / n) === 0);
      // Outside: junctions near the school, where a mistake is most likely
      const outside = net.nodes.map((p, i) => [Math.hypot(p[0] - schools[k][2], p[1] - schools[k][3]), i]).filter(([, i]) => !band.has(i)).sort((a, b) => a[0] - b[0]).slice(0, 800).map(x => x[1]);
      for (const n of [...spread(short, 15), ...spread(extra, 15), ...spread(outside, 20)]) {
        const trip = (a, b) => { const quickest = net.search(a, b), safe = net.search(a, b, { strict: true }); return safe && (safe.minutes === quickest.minutes || safe.minutes < quickest.minutes * 1.1) ? quickest.minutes : Infinity; }, minutes = Math.max(trip(n, target), trip(target, n));
        const want = minutes <= limits[0] ? 0 : minutes <= limits[1] ? 1 : undefined;
        checked++; if (want !== undefined) inside++;
        assert.equal(band.get(n), want, `${schools[k][0]}, junction ${n}: ${minutes} min`);
      }
    }
    console.log(`  ${mode}: ${checked} junctions compared, ${inside} inside`);
    assert.ok(checked > 100 && inside > 30);
  });
}

for (const [mode, col] of [["walk", 4], ["bike", 5]]) test(`${mode}: on the map, every part of every safe area is joined to its school`, () => {
  const net = new Network(mode, load(`../public/data/${mode}-nodes.json`), load(`../public/data/${mode}-edges.json`), gap);
  let joined = 0;
  schools.forEach((s, i) => {
    const inside = new Set(areas[i][mode].flat()), { edges: extra, gaps } = links(net, inside, s[col]), next = new Map();
    const add = e => { const [a, b] = net.edges[e]; for (const [p, q] of [[a, b], [b, a]]) (next.get(p) ?? next.set(p, []).get(p)).push(q); };
    net.edges.forEach((_, e) => { if (drawn(net, inside, e)) add(e); });
    for (const e of extra) add(e);
    if (gaps.length) joined++;
    const seen = new Set(s[col]), queue = [...seen];
    while (queue.length) for (const n of next.get(queue.pop()) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    assert.deepEqual([...inside].filter(n => !seen.has(n)), [], s[0]);
  });
  console.log(`  ${mode}: ${joined} schools show joining lines`);
});
