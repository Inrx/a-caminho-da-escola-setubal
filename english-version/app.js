import { Network, KIND, FLAG, REDESIGN_WORKS_UP_TO, deathRisk, stoppingDistance } from "./router.js";
import { StreetMap } from "./map.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const metres = m => m < 1000 ? `${m < 20 ? Math.max(Math.round(m), 1) : Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
const mins = m => `${Math.max(Math.round(m), 1)} min`;
const KMH = v => `${Math.round(v)} km/h`;

// What the page opens with: a real case with no safe route
const EXAMPLE = { school: "Escola Secundária D. João II", street: "Avenida Pedro Álvares Cabral" };
const COMPLETE_STREET_M = 17.4;  // two sidewalks, two bike tracks, two lanes, from the notebook

const state = { mode: "walk", way: "to", school: 0, home: null, homeName: "", extra: 10, fixed: new Set(), plans: {} };
let nets, streets, schools, search, map;

async function get(name) {
  const r = await fetch(`data/${name}.json`);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.json();
}

async function start() {
  const names = ["walk-nodes", "walk-edges", "bike-nodes", "bike-edges", "streets", "schools", "search", "basemap", "meta"];
  let loaded = 0;
  const files = await Promise.all(names.map(async n => { const f = await get(n); $("loading").textContent = `Loading the street map… ${++loaded} of ${names.length}`; return f; }));
  const d = Object.fromEntries(names.map((n, i) => [n, files[i]])), meta = d.meta[0];
  ({ streets, schools, search } = d);
  nets = { walk: new Network("walk", d["walk-nodes"], d["walk-edges"], meta.gapBelowLimit), bike: new Network("bike", d["bike-nodes"], d["bike-edges"], meta.gapBelowLimit) };
  $("built").textContent = `Data exported ${meta.built}.`;

  $("school").innerHTML = schools.map((s, i) => [s, i]).sort((a, b) => a[0][0].localeCompare(b[0][0], "pt", { numeric: true })).map(([s, i]) => `<option value="${i}">${esc(s[0])}</option>`).join("");
  map = new StreetMap($("map"), { onPick: pickHome, onSchool: pickSchool, onHazard: showHazard });
  map.load({ basemap: d.basemap, network: nets.walk, streets, places: search.filter(s => s[4] < 9), schools, meta });

  state.school = Math.max(schools.findIndex(s => s[0] === EXAMPLE.school), 0); $("school").value = state.school;
  const [name, area, x, y] = search.find(s => s[0] === EXAMPLE.street) ?? search.at(-1);
  state.home = [x, y]; state.homeName = name; $("home").value = `${name}, ${area}`;
  $("home-hint").textContent = "This is an example. Type your street, click the map, or drag the pin. Your starting point never leaves this browser.";
  update({ fit: true });
}

function pickHome(x, y, dragging) {
  state.home = [x, y]; state.homeName = "";
  $("home").value = "Point on the map";
  $("home-hint").textContent = "Drag the pin to adjust. Your starting point never leaves this browser.";
  if (dragging) { state.waiting ??= requestAnimationFrame(() => { state.waiting = null; update(); }); } else update();
}
function pickSchool(i) { state.school = i; $("school").value = i; update({ fit: true }); }

/** Recalculate both modes, both directions. */
function update({ fit = false, keepFixes = false } = {}) {
  if (!nets || !state.home) return;
  if (!keepFixes) state.fixed.clear();
  for (const mode of ["walk", "bike"]) {
    const net = nets[mode], home = net.nearest(...state.home), school = schools[state.school][mode === "walk" ? 4 : 5];
    state.plans[mode] = { off: home.metres, to: { ...net.plan(home.node, school, state.extra), ends: [home.node, school] }, back: { ...net.plan(school, home.node, state.extra), ends: [school, home.node] } };
    const p = state.plans[mode].to;
    $(`${mode}-sum`).textContent = !p.route ? "No connection" : `${mins(p.route.minutes)}, ${p.verdict === "safe" ? "safe" : "no safe route"}`;
  }
  render();
  if (fit) fitRoute();
}

const current = () => state.plans[state.mode]?.[state.way];
const net = () => nets[state.mode];
const streetName = (id, fallback = "Unnamed street") => id >= 0 ? streets[id] : fallback;

function fitRoute() {
  const p = current(), s = schools[state.school], pts = [state.home, [s[2], s[3]]];
  if (p?.route) for (const st of p.route.steps) pts.push(...net().line(st));
  map.fit(pts);
}

function fixedSets(p) {
  const on = p.hazards.filter((_, i) => state.fixed.has(i));
  return { edges: new Set(on.flatMap(h => h.edges)), nodes: new Set(on.flatMap(h => h.nodes)) };
}

function render() {
  const p = current(), both = state.plans[state.mode], walk = state.mode === "walk", s = schools[state.school];
  map.home = state.home; map.school = [s[2], s[3]];
  if (!p.route) {
    map.route = map.other = map.link = null; map.marks = []; map.draw();
    $("result").innerHTML = `<div class="verdict"><h2>No ${walk ? "walking" : "cycling"} connection found</h2><p>The map has no continuous way between these two points. Try moving the pin to a street nearby.</p></div>`;
    return;
  }
  const { edges, nodes } = fixedSets(p), n = net(), r = p.route, total = p.hazards.length;
  const same = r.steps.length === p.quickest.steps.length && r.steps.every((q, i) => q.edge === p.quickest.steps[i].edge);
  map.route = r.steps.map(q => ({ pts: n.line(q), bad: !q.ok && !edges.has(q.edge) }));
  map.link = n.nodes[state.way === "to" ? r.from : r.to].slice(0, 2);
  map.other = same ? null : p.quickest.steps.map(q => n.line(q));
  map.marks = p.hazards.map((h, i) => ({ n: i + 1, fixed: state.fixed.has(i), at: h.type === "crossing" ? n.nodes[h.nodes[0]].slice(0, 2) : middle(h) }));
  map.draw();

  const verdictOf = q => !q.route ? "no connection" : q.verdict === "safe" ? `${mins(q.route.minutes)}, safe` : `${mins(q.route.minutes)}, not safe`;
  const after = n.dangerAfter(r, edges);
  let html = `<div class="ways">${[["to", "To school"], ["back", "Back home"]].map(([k, t]) => `<button type="button" id="way-${k}" aria-pressed="${state.way === k}" data-way="${k}">${t}: ${verdictOf(both[k])}</button>`).join("")}</div>`;
  html += verdict(p, same, walk);
  html += `<div class="strip" aria-hidden="true">${r.steps.map(q => `<i class="${q.ok || edges.has(q.edge) ? "" : "bad"}" style="flex:${n.edges[q.edge][2]} 0 0"></i>`).join("")}</div>
    <div class="ends"><span>${state.way === "to" ? "Start" : "School"}</span><span>${metres(r.metres)}, ${Math.round(r.climb)} m uphill, ${Math.floor((r.metres ? r.calmMetres / r.metres : 1) * 100)}% safe</span><span>${state.way === "to" ? "School" : "Home"}</span></div>`;

  if (total) html += hazardList(p, walk, n);
  html += dangerBars(p, same, after, edges.size > 0);
  if (total) html += `<div class="row"><button type="button" class="main" id="copy">Copy as a message to the city</button></div><p class="hint" id="copied" role="status"></p>`;
  html += `<details><summary>Street by street</summary><ol>${directions(r).map(([t, m]) => `<li>${esc(t)}, ${metres(m)}</li>`).join("")}</ol></details>`;
  $("result").innerHTML = html;
  $("result").querySelectorAll("[data-way]").forEach(b => b.onclick = () => { state.way = b.dataset.way; state.fixed.clear(); render(); fitRoute(); $(`way-${state.way}`).focus(); });
  $("result").querySelectorAll("[data-fix]").forEach(c => c.onchange = () => { const i = +c.dataset.fix; state.fixed[c.checked ? "add" : "delete"](i); render(); $(`fix-${i}`).focus(); });
  $("result").querySelectorAll("[data-show]").forEach(b => b.onclick = () => { const m = map.marks[+b.dataset.show]; map.view = { x: m.at[0], y: m.at[1], s: Math.max(map.view.s, 1.1) }; map.draw(); });
  $("fix-all")?.addEventListener("click", () => { const all = state.fixed.size === total; state.fixed.clear(); if (!all) p.hazards.forEach((_, i) => state.fixed.add(i)); render(); $("fix-all").focus(); });
  $("copy")?.addEventListener("click", async () => {
    const text = message(p, walk);
    try { await navigator.clipboard.writeText(text); $("copied").textContent = "Copied. It names the school and the streets, not your starting point."; }
    catch { $("copied").textContent = "Your browser blocked copying."; }
  });

  function verdict() {
    const longer = Math.round(r.minutes - p.quickest.minutes), tooFar = r.minutes > 30 ? `<p>That is a long ${walk ? "walk for a child. Check the bike option too." : "ride for a child. Is there a school closer to you?"}</p>` : "";
    const gate = s[6] ? "" : "<p>This school's gate is not on the map, so the route ends where it first reaches the school grounds. Check the last stretch.</p>";
    const off = both.off > 150 ? `<p>Your starting point is ${metres(both.off)} from the nearest mapped street, and that part is not checked.</p>` : "";
    if (p.verdict === "safe") {
      const hz = n.hazards(p.quickest);
      return `<div class="verdict safe"><h2>There is a safe route: ${mins(r.minutes)}</h2><p>${walk ? "Calm streets and paths all the way, with traffic lights wherever it crosses a fast street." : "Calm streets, paths and cycle tracks all the way."} ${same ? "It is also the quickest." : `It takes ${longer < 1 ? "less than a minute" : `${longer} min`} longer than the quickest route${hz.length ? `, which has ${hz.length === 1 ? "a danger point" : `${hz.length} danger points`}` : ""}.`}</p>${gate}${tooFar}${off}</div>`;
    }
    if (state.fixed.size) {
      const open = n.search(...p.ends, { strict: true, fixedEdges: edges, fixedNodes: nodes });
      if (open && open.minutes <= p.quickest.minutes + state.extra) return `<div class="verdict safe"><h2>With ${state.fixed.size === 1 ? "this fix" : `these ${state.fixed.size} fixes`}, a safe route opens: ${mins(open.minutes)}</h2><p>This is what the street could be, not what it is today.</p></div>`;
      return `<div class="verdict"><h2>${state.fixed.size} of ${total} fixed, still no safe route</h2><p>One unsafe stretch is enough to make a whole route unsafe for a child.</p></div>`;
    }
    const far = p.verdict === "far" ? `<p>A safe route exists, but it takes ${mins(p.safe.minutes)}, which is ${Math.round(p.safe.minutes - p.quickest.minutes)} min more than the quickest. Raise the extra time above to use it.</p>` : "";
    return `<div class="verdict"><h2>No safe route${p.verdict === "far" ? " within your time" : " today"}</h2><p>The least dangerous practical option takes ${mins(r.minutes)} and has ${total === 1 ? "one danger point" : `${total} danger points`}. ${same ? "It is also the quickest route." : longer < 1 ? "It takes about as long as the quickest route (dotted line)." : `The quickest takes ${mins(p.quickest.minutes)} (dotted line).`}</p>${far}${gate}${tooFar}${off}</div>`;
  }
}

function middle(h) {
  const n = net(), pts = n.line({ edge: h.edges[Math.floor(h.edges.length / 2)], from: n.edges[h.edges[Math.floor(h.edges.length / 2)]][0] });
  const k = Math.floor((pts.length - 1) / 2), a = pts[k], b = pts[k + 1];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** Title, reason and remedy for one hazard. The remedies follow the notebook's treatment table. */
function explain(h, walk) {
  const v = Math.round(h.speed), risk = Math.round(deathRisk(h.speed) * 100), steep = h.steep > 0.08;
  const name = streetName(h.street, h.main ? "Unnamed main street" : "Unnamed street");
  const crash = `At that speed a car needs about ${Math.round(stoppingDistance(h.speed))} m to stop, and the risk of dying for a person hit is roughly ${Math.max(risk, 1)}%${v > 35 ? `, against ${Math.round(deathRisk(30) * 100)}% at 30 km/h` : ""}.`;
  if (h.type === "crossing") return {
    title: `Crossing ${name}`,
    why: `${h.level === 2 ? "No crossing is mapped within 30 m" : "There is a marked crossing but no traffic lights"}, and cars drive at about ${v} km/h. ${crash}`,
    fix: h.level === 2 ? "Build a protected crossing" : "Protect the crossing",
    how: `${steep ? "Traffic lights, a refuge island and high-grip surface. The street is too steep for a raised crossing" : `${h.level === 2 ? "A new raised crossing" : "Raise the existing crossing"} with traffic lights, and a refuge island at least 1.8 m deep`}. Remove parking within 6 to 8 m so drivers and children can see each other.`,
  };
  const why = [`${metres(h.metres)} ${walk ? (h.beside > h.metres / 2 ? "on a sidewalk beside" : "next to") : "sharing the road with"} cars at about ${v} km/h${h.limit >= v + 3 ? ` (limit ${h.limit})` : ""}.`];
  if (h.main) why.push("Main streets are assumed to carry about 10 times as many cars as small ones.");
  if (h.rural) why.push("Few people live here, so nothing slows drivers down.");
  if (h.wider >= 5) why.push("The street is wider than usual, which invites speed.");
  if (!walk && steep) why.push("It is steep, so a child rides slowly among faster cars.");
  why.push(crash);
  const room = h.main && h.width >= COMPLETE_STREET_M ? ` There may be space: buildings are about ${Math.round(h.width)} m apart, and good sidewalks, two bike tracks and two lanes need ${Math.round(COMPLETE_STREET_M)} m.` : "";
  let fix, how;
  if (h.speed > REDESIGN_WORKS_UP_TO) { fix = walk ? "Build a separate footpath" : "Build a separate cycle track"; how = "Cars are too fast here for humps. Keep children apart from them with a verge or barrier, and lower the limit near homes."; }
  else if (h.main) { fix = "Redesign for 30 km/h"; how = `${steep ? "Lanes narrowed to 3 m, refuge islands and high-grip surface before crossings. It is too steep for humps." : "Raised crossings every 80 to 100 m, lanes narrowed to 3 m and refuge islands."}${walk ? "" : " Or a protected cycle track."}${room} New signs alone slow cars by only about 1 km/h.`; }
  else { fix = "Redesign for 20 km/h"; how = steep ? "Chicanes or pinch points and a wider sidewalk. It is too steep for humps." : "Shared street with raised entrances and tight corners, and no parking within 6 to 8 m of corners."; }
  return { title: name, why: why.join(" "), fix, how };
}

function hazardList(p, walk) {
  const all = state.fixed.size === p.hazards.length;
  return `<h3>What is dangerous, and what would fix it</h3><p>Tick a fix to see what it would change.</p><ol class="hazards">${p.hazards.map((h, i) => {
    const e = explain(h, walk), on = state.fixed.has(i);
    return `<li id="hazard-${i + 1}" class="${on ? "fixed" : ""}"><button type="button" class="num" data-show="${i}" aria-label="Show danger point ${i + 1} on the map">${i + 1}</button><div><h4>${esc(e.title)}</h4><p>${esc(e.why)}</p><label class="fix"><input type="checkbox" id="fix-${i}" data-fix="${i}" ${on ? "checked" : ""}><span><b>${esc(e.fix)}</b>${esc(e.how)}</span></label></div></li>`;
  }).join("")}</ol>${p.hazards.length > 1 ? `<div class="row"><button type="button" id="fix-all">${all ? "Undo all fixes" : "Apply all fixes"}</button></div>` : ""}`;
}

function dangerBars(p, same, after, fixed) {
  const rows = [];
  if (!same) rows.push(["Quickest", p.quickest.danger, p.verdict === "safe" ? "" : ""]);
  rows.push([p.verdict === "safe" ? "Safe route" : same ? "This route" : "Least dangerous", p.route.danger, p.verdict === "safe" ? "ok" : ""]);
  if (fixed) rows.push(["With your fixes", after, "ok"]);
  const top = Math.max(...rows.map(r => r[1]), 1);
  return `<h3>Danger from traffic along the way</h3><dl class="bars">${rows.map(([t, v, c]) => `<dt>${t}</dt><dd class="${c}"><i style="width:${v / top * 60}%"></i>${metres(v)}</dd>`).join("")}</dl><p class="hint">Shown as the length of quiet 30 km/h street with the same danger. Crossings are not included in this number.</p>`;
}

function directions(route) {
  const n = net(), out = [];
  for (const s of route.steps) {
    const [, , m, kind, , , flags, street] = n.edges[s.edge];
    const label = kind === KIND.ACROSS ? "Crossing" : streetName(street, kind !== KIND.NO_CARS ? "Unnamed street" : flags & FLAG.STEPS ? "Steps" : flags & FLAG.SERVICE ? "Service road" : "Path");
    if (out.at(-1)?.[0] === label) out.at(-1)[1] += m; else out.push([label, m]);
  }
  return out.filter(([, m]) => m >= 8);
}

function message(p, walk) {
  const list = p.hazards.map((h, i) => { const e = explain(h, walk); return `${i + 1}. ${e.title}\n   Problem: ${e.why}\n   To study: ${e.fix}. ${e.how}`; }).join("\n\n");
  return `Safety of the ${walk ? "walking" : "cycling"} route to ${schools[state.school][0]}, Setúbal\n\nFrom our area there is no safe ${walk ? "walking" : "cycling"} route to this school${p.verdict === "far" ? " without a long detour" : ""}. The least dangerous one has ${p.hazards.length === 1 ? "this danger point" : "these danger points"}:\n\n${list}\n\nCar speeds are estimates from the speed limit, street type and street width, not measurements. We ask the city to measure speeds here first.\nMap data: OpenStreetMap contributors.`;
}

function showHazard(n) {
  const el = $(`hazard-${n}`);
  el?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// Search box: matches our own list of streets and places, so nothing is sent anywhere
let hits = [], active = -1;
function suggest() {
  const words = plain($("home").value).split(/[\s,]+/).filter(Boolean);
  const at = schools?.[state.school] ?? [0, 0, 0, 0], away = h => Math.hypot(h[2] - at[2], h[3] - at[3]);
  if (!search) return;
  hits = words.join("").length < 2 ? [] : search.filter(s => { const t = plain(`${s[0]} ${s[1]}`); return words.every(w => t.includes(w)); })
    .sort((a, b) => a[4] - b[4] || plain(b[0]).startsWith(words[0]) - plain(a[0]).startsWith(words[0]) || away(a) - away(b)).slice(0, 12);
  active = hits.length ? 0 : -1;
  if (words.length && !hits.length) $("home-hint").textContent = "No street by that name. Leave out the door number, or click the map instead.";
  list();
}
function list() {
  $("hits").hidden = !hits.length; $("home").setAttribute("aria-expanded", hits.length > 0);
  $("hits").innerHTML = hits.map((h, i) => `<li role="option" id="hit-${i}" aria-selected="${i === active}" data-i="${i}">${esc(h[0])}<small>${esc(h[1])}</small></li>`).join("");
  active >= 0 ? $("home").setAttribute("aria-activedescendant", `hit-${active}`) : $("home").removeAttribute("aria-activedescendant");
  $(`hit-${active}`)?.scrollIntoView({ block: "nearest" });
}
function choose(h) {
  state.home = [h[2], h[3]]; state.homeName = h[0]; $("home").value = h[1] ? `${h[0]}, ${h[1]}` : h[0]; hits = []; active = -1; list();
  $("home-hint").textContent = "This is the middle of the street. Drag the pin to your door.";
  update({ fit: true });
}
$("home").addEventListener("input", suggest);
$("home").addEventListener("focus", e => e.target.select());
$("home").addEventListener("blur", () => setTimeout(() => { hits = []; list(); }, 150));
$("home").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (hits.length) active = (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; list(); e.preventDefault(); }
  else if (e.key === "Enter") { e.preventDefault(); if (hits[active]) choose(hits[active]); }
  else if (e.key === "Escape") { hits = []; list(); }
});
$("hits").addEventListener("pointerdown", e => { const li = e.target.closest("li"); if (li) { e.preventDefault(); choose(hits[+li.dataset.i]); $("home").blur(); } });

$("form").addEventListener("submit", e => e.preventDefault());
document.querySelectorAll("[name=mode]").forEach(r => r.addEventListener("change", () => { state.mode = r.value; state.fixed.clear(); if (nets) { render(); fitRoute(); } }));
$("school").addEventListener("change", e => pickSchool(+e.target.value));
$("extra").addEventListener("input", e => { state.extra = +e.target.value; $("extra-out").textContent = `${state.extra} min`; update(); });
$("small").addEventListener("input", e => {
  $("small-out").textContent = `${e.target.value} km/h`;
  if (!nets) return;
  for (const n of Object.values(nets)) n.setSpeeds(+e.target.value);
  map.updateFast(); update();
});
$("in").onclick = () => map?.zoom(1.5);
$("out").onclick = () => map?.zoom(1 / 1.5);
$("fit").onclick = () => map && fitRoute();
$("fast").onchange = e => { if (map) { map.showFast = e.target.checked; map.draw(); } };
document.fonts?.ready.then(() => map?.draw());

start().catch(e => { console.error(e); $("result").innerHTML = `<div class="verdict"><h2>The street map did not load</h2><p>Check your connection and reload the page.</p></div>`; });
