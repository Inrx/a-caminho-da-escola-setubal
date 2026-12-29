// What to fix first around each school, from the school outwards. Writes public/data/priorities.json
//   node build_priorities.mjs         (run after build_data.py and build_summary.mjs)
// A family gains a safe route only when every dangerous piece between home and school is fixed. So the work grows from the
// school along people's quickest routes, each time adding the piece that gives most people a fully fixed route per metre.
// The result is then checked with the same rules as the schools page, there and back.
import { readFileSync, writeFileSync } from "node:fs";
import { Network, KIND, MAX_DETOUR, MIN_PEOPLE, REDESIGN_WORKS_UP_TO, SMALL_TYPICAL } from "./public/router.js";
import { coverage } from "./coverage.mjs";

const load = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
export const MINUTES = 10, SMALL_WORKS = 300, NEXT_WORKS = 1000;  // metres of street per school in the first and second step
const CROSSING_AS_METRES = 30;                                    // ASSUMED: fixing one crossing counts like this many metres of street
const NOT_DAILY_SCHOOLS = /^Academia|^Solisform/;                 // music, dance and training centres
const partlyMain = new Set();
const isMain = k => k === KIND.MAIN || k === KIND.BESIDE_MAIN;

const nodes = load("public/data/walk-nodes.json"), edges = load("public/data/walk-edges.json"), schools = load("public/data/schools.json"), residents = load("residents.json").walk;
edges.forEach(e => { if (isMain(e[3])) partlyMain.add(e[7]); });
const fresh = () => new Network("walk", nodes, edges, load("public/data/meta.json")[0].gapBelowLimit);
const net = fresh();
const into = nodes.map(() => []);
nodes.forEach((_, a) => { for (let k = net.first[a]; k < net.first[a + 1]; k++) into[net.to[k]].push([a, k]); });

/** Quickest walk to any of `targets`: minutes, and the next arc from every junction. */
function tree(targets, limit) {
  const cost = new Float64Array(nodes.length).fill(Infinity), next = new Int32Array(nodes.length).fill(-1), owner = new Map(), open = new Set();
  const buckets = Array.from({ length: Math.ceil(limit * 20) + 2 }, () => []);
  const put = (n, c) => { cost[n] = c; buckets[Math.floor(c * 20)].push([c, n]); };
  targets.forEach(t => put(t, 0));
  for (const bucket of buckets) for (let i = 0; i < bucket.length; i++) {
    bucket.sort((a, b) => a[0] - b[0]);
    const [c, v] = bucket[i];
    if (c > cost[v] || open.has(v)) continue;
    open.add(v);
    for (const [a, k] of into[v]) { const d = c + net.minutes[k]; if (d <= limit && d < cost[a]) { next[a] = k; put(a, d); } }
  }
  return { cost, next };
}

/** The dangerous pieces on one home's quickest route: street pieces ("e12") and crossings ("n34"). */
function dangers(home, next, ends) {
  const arcs = [];
  for (let v = home; next[v] >= 0; v = net.to[next[v]]) arcs.push(next[v]);
  const route = net.describe(home, arcs, new Set([...ends, ...net.ends(home)]));
  return { ids: [...route.steps.filter(s => !s.ok).map(s => "e" + s.edge), ...new Set(route.crossings.filter(c => c.level > 0).map(c => "n" + c.node))], steps: route.steps, end: route.to };
}
const size = id => id[0] === "e" ? edges[+id.slice(1)][2] : CROSSING_AS_METRES;
const small = id => id[0] === "n" ? net.speed[net.fastStreet[+id.slice(1)]] <= REDESIGN_WORKS_UP_TO : !isMain(edges[+id.slice(1)][3]) && net.speed[+id.slice(1)] <= REDESIGN_WORKS_UP_TO;

/** People with a safe and direct route there and back, once some pieces are fixed. */
function covered(school, homes, fixed, typical = false) {
  const n = fresh();
  if (typical) n.setSpeeds(SMALL_TYPICAL, 0);
  for (const id of fixed) if (id[0] === "e") n.calm[+id.slice(1)] = 1; else n.fastStreet[+id.slice(1)] = -1;
  const { quick, detour } = coverage(n, school[4], homes, MINUTES, MAX_DETOUR);
  return Math.round(homes.reduce((t, [, p], i) => t + (quick[i] <= MINUTES && detour[i] < MAX_DETOUR ? p : 0), 0));
}

/** Grow the works from the school until `budget` metres. `allowed` limits which pieces may be used. */
function grow(routes, fixed, budget, allowed) {
  let used = [...fixed].reduce((t, id) => t + size(id), 0);
  for (;;) {
    const left = routes.map(r => ({ ...r, left: r.ids.filter(id => !fixed.has(id)) })).filter(r => r.left.length && r.left.every(allowed));
    let best = null;
    const tried = new Set();
    for (const r of left) {
      const key = r.left.join();
      if (tried.has(key)) continue;
      tried.add(key);
      const cost = r.left.reduce((t, id) => t + size(id), 0);
      if (used + cost > budget) continue;
      const add = new Set(r.left), gain = left.reduce((t, o) => t + (o.left.every(id => add.has(id)) ? o.people : 0), 0);
      if (!best || gain / cost > best.rate) best = { rate: gain / cost, add, cost };
    }
    if (!best) return fixed;
    best.add.forEach(id => fixed.add(id)); used += best.cost;
  }
}

/** Fixed pieces by street, for the page: [street, metres, kind, fastest speed, crossings]. */
function byStreet(ids) {
  const out = new Map();
  for (const id of ids) {
    const e = id[0] === "e" ? +id.slice(1) : net.fastStreet[+id.slice(1)], [, , m, kind, limit, , , street] = edges[e], key = `${street}|${isMain(kind)}`;
    const o = out.get(key) ?? out.set(key, { street, main: isMain(kind), limit, speed: 0, metres: 0, crossings: 0 }).get(key);
    o.speed = Math.max(o.speed, Math.round(net.speed[e])); o.limit = Math.max(o.limit, limit);
    if (id[0] === "e") o.metres += m; else o.crossings++;
  }
  return [...out.values()].map(o => ({ ...o, metres: Math.round(o.metres) })).sort((a, b) => b.metres + b.crossings * CROSSING_AS_METRES - a.metres - a.crossings * CROSSING_AS_METRES);
}

// Across all schools: who passes along each main street, and over each unprotected crossing. Each resident counts once
const bigEdges = new Set(), mains = new Map(), spots = new Map(), firstEdges = new Set(), secondEdges = new Set();
const see = (map, key, id, home, people, school) => { const o = map.get(key) ?? map.set(key, { ids: new Set(), homes: new Map(), schools: new Map(), busy: new Map() }).get(key); o.busy.set(id, (o.busy.get(id) ?? 0) + people); o.ids.add(id); o.homes.set(home, people); o.schools.set(school, (o.schools.get(school) ?? 0) + people); };

const plans = schools.flatMap((school, index) => {
  if (NOT_DAILY_SCHOOLS.test(school[0])) return [];
  const { cost, next } = tree(school[4], MINUTES), homes = residents.filter(([h]) => cost[h] <= MINUTES), ends = net.ends(...school[4]);
  const before = covered(school, homes, []);
  const { quick } = coverage(net, school[4], homes, MINUTES, MAX_DETOUR), people = Math.round(homes.reduce((t, [, p], i) => t + (quick[i] <= MINUTES ? p : 0), 0));
  if (people < MIN_PEOPLE) return [];
  const routes = homes.map(([h, p], i) => ({ home: h, near: quick[i] <= MINUTES, people: p, ...dangers(h, next, ends) })).filter(r => r.ids.length);
  for (const { home, people: p, ids } of routes) for (const id of ids) {
    const i = +id.slice(1);
    if (id[0] === "n") see(spots, i, i, home, p, index);
    else if (isMain(edges[i][3])) see(mains, edges[i][7], i, home, p, index);
  }
  const first = new Set(grow(routes, new Set(), SMALL_WORKS, small)), second = new Set(grow(routes, new Set(first), NEXT_WORKS, small)), all = new Set(routes.flatMap(r => r.ids));
  // What joins the works to the school without needing works itself, so the map shows whole routes and not loose pieces
  const joins = new Set(), doors = new Set();
  for (const r of routes) if (r.ids.every(id => second.has(id))) {
    const from = r.steps.findIndex(s => second.has("e" + s.edge) || second.has("n" + s.from));
    r.steps.slice(from).forEach(s => { if (!second.has("e" + s.edge)) joins.add(s.edge); }); doors.add(r.end);
  }
  const step = ids => ({ people: covered(school, homes, ids), metres: Math.round([...ids].filter(i => i[0] === "e").reduce((t, i) => t + size(i), 0)), crossings: [...ids].filter(i => i[0] === "n").length, streets: byStreet(ids) });
  first.forEach(id => id[0] === "e" && firstEdges.add(id)); second.forEach(id => id[0] === "e" && secondEdges.add(id));
  const big = [...all].filter(id => id[0] === "n" || isMain(edges[+id.slice(1)][3])), top = byStreet(big).filter(o => o.main).slice(0, 3);
  big.forEach(id => id[0] === "e" && bigEdges.add(id));
  // The small street at the school with most people arriving, for a school street
  const arriving = new Map();
  for (const { home, people: p } of homes.map(([home, people]) => ({ home, people }))) for (let v = home; next[v] >= 0; v = net.to[next[v]]) {
    const [, , , kind, limit, , , street] = edges[net.edge[next[v]]];
    if (cost[v] <= 1 && street >= 0 && !partlyMain.has(street) && [KIND.SMALL_TOWN, KIND.SMALL_RURAL].includes(kind) && limit <= 50) { arriving.set(street, (arriving.get(street) ?? 0) + p); }
  }
  const gate = [...arriving].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
  // How many people pass along each piece on the quickest route to this school
  const passing = new Map();
  for (const r of routes) if (r.near) for (const id of new Set([...r.steps.map(s => "e" + s.edge), ...r.ids])) passing.set(id, (passing.get(id) ?? 0) + r.people);
  const flow = ids => ids.map(id => Math.round(passing.get(id) ?? 0)), flows = part => ({ ...part, edgePeople: flow(part.edges.map(e => "e" + e)), nodePeople: flow(part.nodes.map(n => "n" + n)) });
  const split = ids => ({ edges: ids.filter(i => i[0] === "e").map(i => +i.slice(1)), nodes: ids.filter(i => i[0] === "n").map(i => +i.slice(1)) });
  const red = split(big).edges.filter(e => top.some(o => o.street === edges[e][7]));
  return [{
    school: index, near: people, before, gate, joins: [...joins], doors: [...doors], first: { ...step(first), ...flows(split([...first])) }, second: { ...step(second), ...flows(split([...second].filter(i => !first.has(i)))) },
    // People whose quickest route has at least one dangerous small street: works on main streets alone cannot help them
    smallBlocks: Math.round(routes.reduce((t, r) => t + (r.near && r.ids.some(id => id[0] === "e" && !isMain(edges[+id.slice(1)][3])) ? r.people : 0), 0)),
    main: { streets: top, edges: red, people: flow(red.map(e => "e" + e)) },
    smallOnly: covered(school, homes, [...all].filter(small)), bigOnly: covered(school, homes, big),
    crossingsOnly: covered(school, homes, [...all].filter(i => i[0] === "n")),
    typical: { before: covered(school, homes, [], true), second: covered(school, homes, second, true), crossingsOnly: covered(school, homes, [...all].filter(i => i[0] === "n"), true), first: covered(school, homes, first, true), bigOnly: covered(school, homes, big, true) },
  }];
});
plans.sort((a, b) => (b.first.people - b.before) - (a.first.people - a.before));

const metres = ids => Math.round([...ids].reduce((t, id) => t + size(id), 0)), once = o => Math.round([...o.homes.values()].reduce((a, b) => a + b, 0)), top = o => [...o.schools].sort((a, b) => b[1] - a[1]).map(s => s[0]);
const corridors = [...mains].filter(([street]) => street >= 0).map(([street, o]) => {
  const ids = [...o.ids];
  return { street, people: once(o), metres: metres(ids.map(i => "e" + i)), speed: Math.round(Math.max(...ids.map(i => net.speed[i]))), limit: Math.max(...ids.map(i => edges[i][4])), schools: top(o), edges: ids, busiest: ids.reduce((a, b) => o.busy.get(b) > o.busy.get(a) ? b : a) };
}).sort((a, b) => b.people - a.people).slice(0, 10);
// Crossings of one street within 60 m of each other are one place (two sides of an avenue, or of a junction)
const places = [];
for (const [node, o] of [...spots].sort((a, b) => once(b[1]) - once(a[1]))) {
  const [x, y, , level] = nodes[node], e = net.fastStreet[node], street = edges[e][7];
  const same = places.find(p => p.street === street && Math.hypot(nodes[p.nodes[0]][0] - x, nodes[p.nodes[0]][1] - y) <= 60);
  if (same) { same.nodes.push(node); same.level = Math.max(same.level, level); o.homes.forEach((p, h) => same.homes.set(h, p)); o.schools.forEach((p, i) => same.schools.set(i, (same.schools.get(i) ?? 0) + p)); }
  else places.push({ street, nodes: [node], level, speed: Math.round(net.speed[e]), homes: new Map(o.homes), schools: new Map(o.schools) });
}
/** The closest other named street, to tell crossings of one avenue apart. */
function nearby(p) {
  const [x, y] = nodes[p.nodes[0]];
  let best = -1, d = 120;
  edges.forEach(([a, b, , kind, , , , street], e) => {
    if (street < 0 || street === p.street || kind === KIND.NO_CARS || kind === KIND.ACROSS) return;
    for (const [px, py] of net.line({ edge: e, from: a })) { const m = Math.hypot(px - x, py - y); if (m < d) { d = m; best = street; } }
  });
  return best;
}
const crossings = places.map(p => ({ place: p, street: p.street, nodes: p.nodes, level: p.level, speed: p.speed, people: once(p), schools: top(p) })).filter(p => p.street >= 0).sort((a, b) => b.people - a.people).slice(0, 10).map(({ place, ...c }) => ({ ...c, near: nearby(place) }));
const sum = f => plans.reduce((t, p) => t + f(p), 0);
const total = { schools: plans.length, near: sum(p => p.near), before: sum(p => p.before), first: sum(p => p.first.people), second: sum(p => p.second.people), smallOnly: sum(p => p.smallOnly), smallBlocks: sum(p => p.smallBlocks), bigOnly: sum(p => p.bigOnly), crossingsOnly: sum(p => p.crossingsOnly), bigMetres: metres(bigEdges),
  firstMetres: metres(firstEdges), secondMetres: metres(secondEdges), typical: { before: sum(p => p.typical.before), second: sum(p => p.typical.second), crossingsOnly: sum(p => p.typical.crossingsOnly), first: sum(p => p.typical.first), bigOnly: sum(p => p.typical.bigOnly) } };
const rows = list => "[\n" + list.map(p => JSON.stringify(p)).join(",\n") + "\n]";
writeFileSync(new URL("public/data/priorities.json", import.meta.url), `{"total":${JSON.stringify(total)},\n"corridors":${rows(corridors)},\n"crossings":${rows(crossings)},\n"plans":${rows(plans)}}\n`);


if (process.argv.includes("--print")) {
  const names = load("public/data/streets.json"), who = l => l.slice(0, 2).map(i => schools[i][0]).join("; ");
  console.log(total);
  for (const c of corridors) console.log("main", names[c.street], c.people, `${c.metres}m ${c.speed}km/h limit ${c.limit}`, c.schools.length, who(c.schools));
  for (const c of crossings) console.log("crossing", names[c.street], "/", names[c.near], c.people, `L${c.level} ${c.speed}km/h x${c.nodes.length}`, nodes[c.nodes[0]].slice(0, 2).join(), who(c.schools));
  for (const p of plans.slice(0, 12)) console.log(schools[p.school][0], p.near, p.before, p.first.people, p.second.people, "| small", p.smallOnly, "big", p.bigOnly, "| typical", Object.values(p.typical).join(" "), "| gate", names[p.gate]);
  console.log("no gate", plans.filter(p => p.gate < 0).map(p => schools[p.school][0]));
}
