import { Network, KIND, FLAG, REDESIGN_WORKS_UP_TO, P85_ABOVE, deathRisk, stoppingDistance } from "./router.js";
import { StreetMap } from "./map.js";
import { shortest, askBox } from "./ask.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const metres = m => m < 1000 ? `${m < 20 ? Math.max(Math.round(m), 1) : Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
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
  const files = await Promise.all(names.map(async n => { const f = await get(n); $("loading").textContent = `A carregar o mapa… ${++loaded} de ${names.length}`; return f; }));
  const d = Object.fromEntries(names.map((n, i) => [n, files[i]])), meta = d.meta[0];
  ({ streets, schools, search } = d);
  nets = { walk: new Network("walk", d["walk-nodes"], d["walk-edges"], meta.gapBelowLimit), bike: new Network("bike", d["bike-nodes"], d["bike-edges"], meta.gapBelowLimit) };
  $("built").textContent = `Dados exportados em ${meta.built.split("-").reverse().join("/")}.`;

  $("school").innerHTML = schools.map((s, i) => [s, i]).sort((a, b) => a[0][0].localeCompare(b[0][0], "pt", { numeric: true })).map(([s, i]) => `<option value="${i}">${esc(s[0])}</option>`).join("");
  map = new StreetMap($("map"), { onPick: pickHome, onSchool: pickSchool, onHazard: showHazard });
  map.load({ basemap: d.basemap, network: nets.walk, streets, places: search.filter(s => s[4] < 9), schools, meta });

  // From the schools page: ?escola=12 opens that school, with an example start about 500 m away
  const asked = new URLSearchParams(location.search).get("escola"), wanted = /^\d+$/.test(asked ?? "") ? schools[+asked] : null;
  state.school = wanted ? +asked : Math.max(schools.findIndex(s => s[0] === EXAMPLE.school), 0); $("school").value = state.school;
  const [name, area, x, y] = (wanted ? search.filter(s => s[4] === 9).map(s => [Math.abs(Math.hypot(s[2] - wanted[2], s[3] - wanted[3]) - 500), s]).sort((a, b) => a[0] - b[0])[0]?.[1] : search.find(s => s[0] === EXAMPLE.street)) ?? search.at(-1);
  state.home = [x, y]; state.homeName = name; $("home").value = `${name}, ${area}`;
  $("home-hint").textContent = "Isto é um exemplo. Escreva a sua rua, clique no mapa ou arraste o marcador. O seu ponto de partida nunca sai deste navegador.";
  update({ fit: true });
}

function pickHome(x, y, dragging) {
  state.home = [x, y]; state.homeName = "";
  $("home").value = "Ponto no mapa";
  $("home-hint").textContent = "Arraste o marcador para ajustar. O seu ponto de partida nunca sai deste navegador.";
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
    $(`${mode}-sum`).textContent = !p.route ? "Sem ligação" : `${mins(p.route.minutes)}, ${p.verdict === "safe" ? "seguro" : "não seguro"}`;
  }
  render();
  if (fit) fitRoute();
}

const current = () => state.plans[state.mode]?.[state.way];
const net = () => nets[state.mode];
const streetName = (id, fallback = "Rua sem nome") => id >= 0 ? streets[id] : fallback;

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
    $("result").innerHTML = `<div class="verdict"><h2>Não há ligação ${walk ? "a pé" : "de bicicleta"}</h2><p>O mapa não tem um caminho contínuo entre estes dois pontos. Experimente mover o marcador para uma rua próxima.</p></div>`;
    return;
  }
  const { edges, nodes } = fixedSets(p), n = net(), r = p.route, total = p.hazards.length;
  const same = r.steps.length === p.quickest.steps.length && r.steps.every((q, i) => q.edge === p.quickest.steps[i].edge);
  map.route = r.steps.map(q => ({ pts: n.line(q), bad: !q.ok && !edges.has(q.edge) }));
  map.link = n.nodes[state.way === "to" ? r.from : r.to].slice(0, 2);
  map.other = same ? null : p.quickest.steps.map(q => n.line(q));
  map.marks = p.hazards.map((h, i) => ({ n: i + 1, fixed: state.fixed.has(i), at: h.type === "crossing" ? n.nodes[h.nodes[0]].slice(0, 2) : middle(h) }));
  map.draw();

  const verdictOf = q => !q.route ? "sem ligação" : q.verdict === "safe" ? `${mins(q.route.minutes)}, seguro` : `${mins(q.route.minutes)}, não seguro`;
  const after = n.dangerAfter(r, edges);
  let html = `<div class="ways">${[["to", "Ida"], ["back", "Volta"]].map(([k, t]) => `<button type="button" id="way-${k}" aria-pressed="${state.way === k}" data-way="${k}">${t}: ${verdictOf(both[k])}</button>`).join("")}</div>`;
  html += verdict(p, same, walk);
  html += `<div class="strip" aria-hidden="true">${r.steps.map(q => `<i class="${q.ok || edges.has(q.edge) ? "" : "bad"}" style="flex:${n.edges[q.edge][2]} 0 0"></i>`).join("")}</div>
    <div class="ends"><span>${state.way === "to" ? "Partida" : "Escola"}</span><span>${metres(r.metres)}, ${Math.round(r.climb)} m a subir, ${Math.floor((r.metres ? r.calmMetres / r.metres : 1) * 100)}% seguro</span><span>${state.way === "to" ? "Escola" : "Casa"}</span></div>`;

  if (total) html += hazardList(p, walk, n);
  html += dangerBars(p, same, after, edges.size > 0);
  if (total) html += `<div id="ask" class="ask"></div>`;
  html += `<details><summary>Rua a rua</summary><ol>${directions(r).map(([t, m]) => `<li>${esc(t)}, ${metres(m)}</li>`).join("")}</ol></details>`;
  $("result").innerHTML = html;
  $("result").querySelectorAll("[data-way]").forEach(b => b.onclick = () => { state.way = b.dataset.way; state.fixed.clear(); render(); fitRoute(); $(`way-${state.way}`).focus(); });
  $("result").querySelectorAll("[data-fix]").forEach(c => c.onchange = () => { const i = +c.dataset.fix; state.fixed[c.checked ? "add" : "delete"](i); render(); $(`fix-${i}`).focus(); });
  $("result").querySelectorAll("[data-show]").forEach(b => b.onclick = () => { const m = map.marks[+b.dataset.show]; map.view = { x: m.at[0], y: m.at[1], s: Math.max(map.view.s, 1.1) }; map.draw(); });
  $("fix-all")?.addEventListener("click", () => { const all = state.fixed.size === total; state.fixed.clear(); if (!all) p.hazards.forEach((_, i) => state.fixed.add(i)); render(); $("fix-all").focus(); });
  if (total) askBox($("ask"), message(p, walk), { title: "Peça estas mudanças à Câmara", note: "O botão abre a sua aplicação de email, com a mensagem já escrita. Refere a escola e as ruas perigosas, não o seu ponto de partida. Nada é enviado sem si." });

  function verdict() {
    const longer = Math.round(r.minutes - p.quickest.minutes), tooFar = r.minutes > 30 ? `<p>É um percurso longo para uma criança. ${walk ? "Veja também a opção de bicicleta." : "Haverá uma escola mais perto?"}</p>` : "";
    const gate = s[6] ? "" : "<p>O portão desta escola não está no mapa, por isso o percurso termina onde chega ao recinto. Confirme o último troço.</p>";
    const off = both.off > 150 ? `<p>O ponto de partida fica a ${metres(both.off)} da rua mais próxima no mapa, e essa parte não foi avaliada.</p>` : "";
    if (p.verdict === "safe") {
      const hz = n.hazards(p.quickest).length;
      return `<div class="verdict safe"><h2>Há um percurso seguro: ${mins(r.minutes)}</h2><p>${walk ? "Só ruas calmas e caminhos, com semáforos sempre que atravessa uma rua rápida." : "Só ruas calmas, caminhos e ciclovias."} ${same ? "É também o mais rápido." : `Demora ${longer < 1 ? "menos de um minuto" : `${longer} min`} a mais do que o percurso mais rápido${hz ? `, que tem ${hz === 1 ? "um ponto perigoso" : `${hz} pontos perigosos`}` : ""}.`}</p>${gate}${tooFar}${off}</div>`;
    }
    if (state.fixed.size) {
      const open = n.search(...p.ends, { strict: true, fixedEdges: edges, fixedNodes: nodes }), one = state.fixed.size === 1;
      if (open && open.minutes <= p.quickest.minutes + state.extra) return `<div class="verdict safe"><h2>Com ${one ? "esta solução" : `estas ${state.fixed.size} soluções`}, passa a haver um percurso seguro: ${mins(open.minutes)}</h2><p>É o que a rua poderia ser, não o que é hoje.</p></div>`;
      return `<div class="verdict"><h2>${state.fixed.size} de ${total} ${one ? "resolvido" : "resolvidos"}, ainda sem percurso seguro</h2><p>Basta um troço perigoso para que todo o percurso deixe de ser seguro para uma criança.</p></div>`;
    }
    const far = p.verdict === "far" ? `<p>Existe um percurso seguro, mas demora ${mins(p.safe.minutes)}, mais ${Math.round(p.safe.minutes - p.quickest.minutes)} min do que o mais rápido. Para o usar, aumente o tempo extra acima.</p>` : "";
    return `<div class="verdict"><h2>${p.verdict === "far" ? "Não há percurso seguro nesse tempo" : "Hoje não há um percurso seguro"}</h2><p>Mostramos o percurso menos perigoso que demora menos de 10% a mais do que o mais rápido: ${mins(r.minutes)}, com ${total === 1 ? "um ponto perigoso" : `${total} pontos perigosos`}. ${same ? "É também o percurso mais rápido." : mins(r.minutes) === mins(p.quickest.minutes) ? "O mais rápido (linha pontilhada) demora quase o mesmo." : `O mais rápido demora ${mins(p.quickest.minutes)} (linha pontilhada).`}</p>${far}${gate}${tooFar}${off}</div>`;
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
  const name = streetName(h.street, h.main ? "Rua principal sem nome" : "Rua sem nome");
  const crash = `A essa velocidade, um carro precisa de cerca de ${Math.round(stoppingDistance(h.speed))} m para parar, e o risco de morte de uma pessoa atropelada é de cerca de ${Math.max(risk, 1)}%${v > 35 ? `, em vez de ${Math.round(deathRisk(30) * 100)}% a 30 km/h` : ""}.`;
  if (h.type === "crossing") return {
    title: `Atravessamento: ${name}`,
    why: `${h.level === 2 ? "Não há nenhuma passadeira no mapa a menos de 30 m" : "Há uma passadeira, mas sem semáforos"}, e há carros que chegam a cerca de ${v} km/h. ${crash}`,
    fix: h.level === 2 ? "Criar uma passadeira protegida" : "Proteger a passadeira",
    how: `${steep ? "Semáforos, um refúgio para peões a meio e pavimento antiderrapante. A rua é demasiado inclinada para uma passadeira sobrelevada" : `${h.level === 2 ? "Uma nova passadeira sobrelevada" : "Sobrelevar a passadeira existente"}, com semáforos e um refúgio para peões a meio com pelo menos 1,8 m de profundidade`}. Retirar o estacionamento nos 6 a 8 m mais próximos, para que condutores e crianças se vejam.`,
  };
  const why = [`${metres(h.metres)} ${walk ? (h.beside > h.metres / 2 ? "num passeio ao lado de" : "junto a") : "a partilhar a via com"} carros que chegam a cerca de ${v} km/h${Math.abs(h.limit - v) >= 3 ? ` (limite: ${h.limit})` : ""}.`];
  if (h.main) why.push("Assumimos que as ruas principais têm cerca de 10 vezes mais carros do que as pequenas.");
  if (h.rural) why.push("Vive aqui pouca gente, por isso nada faz os condutores abrandar.");
  if (h.wider >= 5) why.push("A rua é mais larga do que o habitual, o que convida a acelerar.");
  if (!walk && steep) why.push("É inclinada, por isso uma criança pedala devagar no meio de carros mais rápidos.");
  why.push(crash);
  const room = h.main && h.width >= COMPLETE_STREET_M ? ` Pode haver espaço: os edifícios estão a cerca de ${Math.round(h.width)} m uns dos outros, e bons passeios, duas ciclovias e duas vias de trânsito precisam de ${Math.round(COMPLETE_STREET_M)} m.` : "";
  let fix, how;
  if (h.speed > REDESIGN_WORKS_UP_TO) { fix = walk ? "Criar um caminho pedonal separado" : "Criar uma ciclovia separada"; how = "Os carros circulam aqui demasiado depressa para lombas. Separar as crianças do trânsito com uma faixa verde ou uma barreira, e baixar o limite junto às casas."; }
  else if (h.main) { fix = "Redesenhar a rua para 30 km/h"; how = `${steep ? "Vias estreitadas para 3 m, refúgios para peões e pavimento antiderrapante antes das passadeiras. É demasiado inclinada para lombas." : "Passadeiras sobrelevadas a cada 80 a 100 m, vias estreitadas para 3 m e refúgios para peões."}${walk ? "" : " Ou uma ciclovia protegida."}${room} O projeto tem de garantir que 85 em cada 100 carros não passam dos 30 km/h. Só mudar os sinais reduz a velocidade em apenas cerca de 1 km/h.`; }
  else { fix = "Redesenhar a rua para 20 km/h"; how = steep ? "Chicanes ou estreitamentos e um passeio mais largo. É demasiado inclinada para lombas." : "Zona de coexistência com entradas sobrelevadas e esquinas apertadas, sem estacionamento nos 6 a 8 m junto às esquinas."; }
  return { title: name, why: why.join(" "), fix, how };
}

function hazardList(p, walk) {
  const all = state.fixed.size === p.hazards.length;
  return `<h3>O que é perigoso e o que o resolveria</h3><p>Assinale uma solução para ver o que mudaria.</p><ol class="hazards">${p.hazards.map((h, i) => {
    const e = explain(h, walk), on = state.fixed.has(i);
    return `<li id="hazard-${i + 1}" class="${on ? "fixed" : ""}"><button type="button" class="num" data-show="${i}" aria-label="Mostrar o ponto perigoso ${i + 1} no mapa">${i + 1}</button><div><h4>${esc(e.title)}</h4><p>${esc(e.why)}</p><label class="fix"><input type="checkbox" id="fix-${i}" data-fix="${i}" ${on ? "checked" : ""}><span><b>${esc(e.fix)}</b>${esc(e.how)}</span></label></div></li>`;
  }).join("")}</ol>${p.hazards.length > 1 ? `<div class="row"><button type="button" id="fix-all">${all ? "Anular todas as soluções" : "Aplicar todas as soluções"}</button></div>` : ""}`;
}

function dangerBars(p, same, after, fixed) {
  const rows = [];
  if (!same) rows.push(["Mais rápido", p.quickest.danger, ""]);
  rows.push([p.verdict === "safe" ? "Percurso seguro" : same ? "Este percurso" : "Menos perigoso", p.route.danger, p.verdict === "safe" ? "ok" : ""]);
  if (fixed) rows.push(["Com as soluções", after, "ok"]);
  const top = Math.max(...rows.map(r => r[1]), 1);
  return `<h3>Perigo do trânsito ao longo do percurso</h3><dl class="bars">${rows.map(([t, v, c]) => `<dt>${t}</dt><dd class="${c}"><i style="width:${v / top * 60}%"></i>${metres(v)}</dd>`).join("")}</dl><p class="hint">Expresso em metros de rua calma a 30 km/h com o mesmo perigo. Os atravessamentos não entram neste valor.</p>`;
}

function directions(route) {
  const n = net(), out = [];
  for (const s of route.steps) {
    const [, , m, kind, , , flags, street] = n.edges[s.edge];
    const label = kind === KIND.ACROSS ? "Atravessamento" : streetName(street, kind !== KIND.NO_CARS ? "Rua sem nome" : flags & FLAG.STEPS ? "Escadas" : flags & FLAG.SERVICE ? "Via de serviço" : "Caminho");
    if (out.at(-1)?.[0] === label) out.at(-1)[1] += m; else out.push([label, m]);
  }
  return out.filter(([, m]) => m >= 8);
}

/** The same request in shorter and shorter versions, because an email link has a limited length. */
function message(p, walk) {
  const how = walk ? "a pé" : "de bicicleta", name = schools[state.school][0], all = p.hazards.map(h => explain(h, walk)), one = all.length === 1;
  const write = (item, n = all.length) => ({
    subject: `Segurança do percurso ${how} para a escola: ${name}`,
    body: `Exmos. Senhores,\n\nA partir da nossa zona, não há um percurso seguro ${how} para esta escola${p.verdict === "far" ? " sem um grande desvio" : ""}.\n\nEscola: ${name}, Setúbal\n\nO percurso menos perigoso tem ${one ? "este ponto perigoso" : n < all.length ? `${all.length} pontos perigosos. ${n === 1 ? "O primeiro é" : `Os primeiros ${n} são`}` : "estes pontos perigosos"}:\n\n${all.slice(0, n).map((e, i) => `${i + 1}. ${item(e)}`).join("\n")}\n\nPeço que comecem por medir as velocidades nestes locais e por testar mudanças pequenas e reversíveis. As velocidades usadas são inferidas, não medidas.\n\nQue medidas estão previstas, e quando?\n\nCom os melhores cumprimentos,\n[O seu nome]\n\nDados do mapa: contribuidores do OpenStreetMap.`,
  });
  const full = e => `${e.title}\n   Problema: ${e.why}\n   A estudar: ${e.fix}. ${e.how}\n`, brief = e => `${e.title}. A estudar: ${e.fix[0].toLowerCase()}${e.fix.slice(1)}.`, title = e => `${e.title}.`;
  return shortest([write(full), write(brief), write(title), ...all.map((_, i) => write(title, all.length - i))]);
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
  if (words.length && !hits.length) $("home-hint").textContent = "Não encontrámos essa rua. Retire o número da porta ou clique no mapa.";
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
  $("home-hint").textContent = "Este é o meio da rua. Arraste o marcador até à sua porta.";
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
  $("small-out").textContent = KMH(+e.target.value + P85_ABOVE);  // the slider moves the typical speed, the page shows the 85th percentile
  if (!nets) return;
  for (const n of Object.values(nets)) n.setSpeeds(+e.target.value);
  map.updateFast(); update();
});
$("in").onclick = () => map?.zoom(1.5);
$("out").onclick = () => map?.zoom(1 / 1.5);
$("fit").onclick = () => map && fitRoute();
$("fast").onchange = e => { if (map) { map.showFast = e.target.checked; map.draw(); } };
document.fonts?.ready.then(() => map?.draw());

start().catch(e => { console.error(e); $("result").innerHTML = `<div class="verdict"><h2>Não foi possível carregar o mapa</h2><p>Verifique a ligação à internet e recarregue a página.</p></div>`; });
