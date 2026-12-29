// For every school: which share of nearby residents has a safe and direct route, there and back?
// Direct = less than 10% longer than the quickest route, because people rarely take a real detour to be safe. Writes public/data/summary.json
// Also which junctions make up the safe area around each school, for the map. Writes public/data/areas.json
//   node build_summary.mjs            (run after build_data.py)
// And how the main result changes with other assumptions, for the methodology page. Writes public/data/sensitivity.json
// It uses the rules in public/router.js, so this page and the calculator cannot disagree.
import { readFileSync, writeFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { Network, MAX_DETOUR, MIN_PEOPLE, P85_ABOVE, SMALL_TYPICAL } from "./public/router.js";
import { coverage } from "./coverage.mjs";

export const LIMITS = { walk: [10, 20], bike: [15, 30] };
const SAMPLE = 40;  // starting points per school and mode, used only to name the streets in the way

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));

function summarise(mode) {
  const net = new Network(mode, load(`public/data/${mode}-nodes.json`), load(`public/data/${mode}-edges.json`), load("public/data/meta.json")[0].gapBelowLimit);
  const people = new Map(load("residents.json")[mode]), everywhere = net.nodes.map((_, i) => [i, people.get(i) ?? 0]);
  return load("public/data/schools.json").map(school => {
    const targets = school[mode === "walk" ? 4 : 5], limits = LIMITS[mode], { quick: allQuick, detour } = coverage(net, targets, everywhere, limits.at(-1), MAX_DETOUR);
    const allSafe = allQuick.map((q, i) => detour[i] < MAX_DETOUR ? q : Infinity);  // minutes by the quickest route, where a safe and direct one exists
    const homes = everywhere.filter(h => people.has(h[0])), quick = homes.map(h => allQuick[h[0]]), safe = homes.map(h => allSafe[h[0]]);
    // Junctions with a safe and direct trip there and back: first those within the short time, then the extra ones within the long time
    const area = limits.map((l, k) => everywhere.flatMap(([i]) => allSafe[i] <= l && !(k && allSafe[i] <= limits[k - 1]) ? [i] : []));
    const total = (times, limit) => homes.reduce((t, [, people], i) => t + (times[i] <= limit ? people : 0), 0);
    const reach = limits.map(l => Math.round(total(quick, l))), covered = limits.map(l => Math.round(total(safe, l)));

    // Streets in the way: the dangers on the quickest routes, there or back, of residents picked in proportion to where people live
    const without = homes.filter((_, i) => quick[i] <= limits.at(-1) && !(safe[i] <= limits.at(-1))), peopleWithout = without.reduce((t, h) => t + h[1], 0), streets = new Map();
    let sum = 0, next = peopleWithout / SAMPLE / 2, picks = 0;
    for (const [node, n] of without) {
      sum += n;
      let times = 0;
      while (sum > next && picks < SAMPLE) { times++; picks++; next += peopleWithout / SAMPLE; }
      if (!times) continue;
      const names = new Set([net.search(node, targets), net.search(targets, node)].flatMap(r => net.hazards(r)).map(h => h.street).filter(s => s >= 0));
      for (const s of names) streets.set(s, (streets.get(s) ?? 0) + times);
    }
    return { area, reach, covered, streets: [...streets].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s, n]) => [s, Math.round(n / picks * 100)]) };
  });
}

/** Schools where at least half of nearby residents have a safe and direct route, under other assumptions. */
function sensitivity({ mode, speed, above }) {
  const net = new Network(mode, load(`public/data/${mode}-nodes.json`), load(`public/data/${mode}-edges.json`), load("public/data/meta.json")[0].gapBelowLimit);
  net.setSpeeds(speed, above);
  const homes = load("residents.json")[mode], limits = LIMITS[mode], rules = { quickest: 1e-6, direct: MAX_DETOUR, any: Infinity };
  const count = Object.fromEntries(Object.keys(rules).map(r => [r, limits.map(() => 0)]));
  for (const school of load("public/data/schools.json")) {
    const { quick, safe, detour } = coverage(net, school[mode === "walk" ? 4 : 5], homes, limits.at(-1), MAX_DETOUR);
    limits.forEach((l, k) => {
      const near = homes.map((h, i) => i).filter(i => quick[i] <= l), people = list => Math.round(list.reduce((t, i) => t + homes[i][1], 0)), all = people(near);
      if (all < MIN_PEOPLE) return;  // as on the page: too few people for a percentage
      for (const [r, most] of Object.entries(rules)) if (people(near.filter(i => detour[i] < most && (r !== "any" || safe[i] <= l))) / all >= 0.5) count[r][k]++;
    });
  }
  return { mode, rule: above ? "p85" : "typical", small: Math.round(speed + above), ...count };
}

if (!isMainThread) parentPort.postMessage(workerData.speed ? sensitivity(workerData) : summarise(workerData));
else {
  const run = mode => new Promise((ok, no) => new Worker(fileURLToPath(import.meta.url), { workerData: mode }).on("message", ok).on("error", no));
  const [walk, bike] = await Promise.all([run("walk"), run("bike")]);
  const other = [];
  // Small streets slower or faster than assumed, all judged by the 85th percentile, and then the assumed speed judged by the typical car instead
  for (const [speed, above] of [[24, P85_ABOVE], [28, P85_ABOVE], [SMALL_TYPICAL, P85_ABOVE], [36, P85_ABOVE], [SMALL_TYPICAL, 0]]) other.push(...await Promise.all(["walk", "bike"].map(mode => run({ mode, speed, above }))));
  writeFileSync(new URL("public/data/sensitivity.json", import.meta.url), "[\n" + other.map(r => JSON.stringify(r)).join(",\n") + "\n]\n");
  other.forEach(r => console.log(JSON.stringify(r)));
  const areas = walk.map((w, i) => ({ walk: w.area, bike: bike[i].area })), noArea = ({ area, ...rest }) => rest;
  writeFileSync(new URL("public/data/areas.json", import.meta.url), "[\n" + areas.map(r => JSON.stringify(r)).join(",\n") + "\n]\n");
  const rows = walk.map((w, i) => ({ school: i, walk: noArea(w), bike: noArea(bike[i]) }));
  writeFileSync(new URL("public/data/summary.json", import.meta.url), "[\n" + rows.map(r => JSON.stringify(r)).join(",\n") + "\n]\n");
  for (const [mode, limits] of Object.entries(LIMITS)) limits.forEach((l, k) => {
    const share = rows.filter(r => r[mode].reach[k] > 0).map(r => r[mode].covered[k] / r[mode].reach[k]).sort((a, b) => a - b);
    const all = f => rows.reduce((t, r) => t + r[mode][f][k], 0);
    console.log(mode, l, "min | any safe:", share.filter(s => s > 0).length, "| half or more:", share.filter(s => s >= .5).length, "| median", (share[share.length >> 1] * 100).toFixed(0) + "%", "| overall", (all("covered") / all("reach") * 100).toFixed(0) + "%");
  });
}
