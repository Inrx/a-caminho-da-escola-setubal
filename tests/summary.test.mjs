import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Network } from "../public/router.js";
import { coverage } from "../coverage.mjs";

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const schools = load("../public/data/schools.json"), gap = load("../public/data/meta.json")[0].gapBelowLimit, residents = load("../residents.json");

for (const [mode, col, limit] of [["walk", 4, 20], ["bike", 5, 30]]) test(`${mode}: school coverage equals the calculator, home by home`, () => {
  const net = new Network(mode, load(`../public/data/${mode}-nodes.json`), load(`../public/data/${mode}-edges.json`), gap);
  let safeCount = 0, checked = 0;
  for (const k of [3, 13, 20, 27, 41]) {
    const target = schools[k][col], homes = residents[mode], { quick, safe, detour } = coverage(net, target, homes, limit, 0.1);
    const near = homes.map((h, i) => i).filter(i => quick[i] <= limit);
    const some = (list, n) => list.filter((_, x) => x % Math.ceil(list.length / n) === 0);
    for (const i of new Set([...some(near, 50), ...some(near.filter(i => safe[i] <= limit), 20)])) {
      const there = net.search(homes[i][0], target, { strict: true })?.minutes ?? Infinity, back = net.search(target, homes[i][0], { strict: true })?.minutes ?? Infinity, want = Math.max(there, back);
      const fast = [net.search(homes[i][0], target).minutes, net.search(target, homes[i][0]).minutes], longer = Math.max(...[there, back].map((m, d) => m === fast[d] ? 0 : m / fast[d] - 1));
      if (want <= limit * 1.1) assert.ok(Math.abs(detour[i] - longer) < 1e-6, `${schools[k][0]} home ${homes[i][0]}: safe route is ${detour[i]} vs ${longer} longer`);
      checked++;
      if (want <= limit * 1.1) { safeCount++; assert.ok(Math.abs(safe[i] - want) < 1e-6, `${schools[k][0]} home ${homes[i][0]}: ${safe[i]} vs ${want}`); } else assert.equal(safe[i], Infinity);
    }
  }
  console.log(`  ${mode}: ${checked} homes compared, ${safeCount} with a safe route`);
  assert.ok(checked > 100 && safeCount > 10);
});
