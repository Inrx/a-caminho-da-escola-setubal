// Numbers and streets come from data/priorities.json (build_priorities.mjs). The measures follow the two GDCI guides cited on the page.
import { Network, KIND, REDESIGN_WORKS_UP_TO, CALM_SMALL, CALM_MAIN, CROSS_FAST } from "./router.js";
import { StreetMap } from "./map.js";
import { closest, stretch } from "./stretch.js";
import { request, askBox } from "./ask.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const get = async n => { const r = await fetch(`data/${n}.json`, { cache: "no-cache" }); if (!r.ok) throw new Error(n); return r.json(); };
const number = (v, d = 0) => v.toLocaleString("pt-PT", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: "always" });
const percent = v => v > 0 && v < 0.01 ? "<1%" : `${Math.floor(v * 100)}%`;
const km = m => `${number(m / 1000, m < 9950 ? 1 : 0)}\u00a0km`, tens = m => `${number(Math.max(Math.round(m / 10) * 10, 10))} m`;
const list = a => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} e ${a.at(-1)}`;

const COMPLETE_STREET_M = 17.4;  // as in app.js: two sidewalks, two bike tracks and two lanes
let data, schools, streets, plans, map, net, chosen, view = [];
const street = s => s < 0 ? "rua sem nome no mapa" : esc(streets[s]);
/** A street name that opens its place on the map. */
const place = (text, part, at) => `<a href="#map" class="place" data-part="${part}" ${Object.entries(at).map(([k, v]) => `data-${k}="${v}"`).join(" ")}>${text}</a>`;
const go = i => plans.some(p => p.school === i) ? `<button type="button" data-school="${i}">${esc(schools[i][0])}</button>` : esc(schools[i][0]);
const fill = (id, head, rows) => {
  $(id).tHead.innerHTML = `<tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr>`;
  $(id).tBodies[0].innerHTML = rows.map(r => `<tr>${r.map((c, k) => k ? `<td>${c}</td>` : `<th scope="row">${c}</th>`).join("")}</tr>`).join("");
};

async function start() {
  [data, schools, streets] = await Promise.all(["priorities", "schools", "streets"].map(get));
  plans = [...data.plans].sort((a, b) => schools[a.school][0].localeCompare(schools[b.school][0], "pt", { numeric: true }));
  overview(); tables();
  $("pick").innerHTML = plans.map(p => `<option value="${p.school}">${esc(schools[p.school][0])}</option>`).join("");
  $("pick").onchange = e => choose(+e.target.value);
  document.querySelector("main").addEventListener("click", e => {
    if (e.target.closest("#close")) { showMap(false); $("stretch").focus({ preventScroll: true }); return; }
    const b = e.target.closest("[data-part]"), whole = v => v === undefined ? undefined : +v;
    if (b) e.preventDefault();
    if (b) open({ part: b.dataset.part, street: whole(b.dataset.street), school: whole(b.dataset.at), index: whole(b.dataset.index) });
  });
  for (const id of ["schools", "crossings", "corridors"]) $(id).onclick = e => {
    const b = e.target.closest("[data-school]"); if (!b) return;
    choose(+b.dataset.school); $("one").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); $("pick").focus({ preventScroll: true });
  };
  $("in").onclick = () => map?.zoom(1.5); $("out").onclick = () => map?.zoom(1 / 1.5); $("fit").onclick = () => map?.fit(view);
  addEventListener("hashchange", fromHash);
  if (!fromHash()) choose(data.plans[0].school, false);
  await loadMap().catch(e => { console.error(e); $("map-note").hidden = false; $("map-note").textContent = "Não foi possível carregar o mapa. Verifique a ligação e recarregue a página."; });
}

function fromHash() {
  const id = +location.hash.match(/^#escola-(\d+)$/)?.[1];
  if (!plans.some(p => p.school === id)) return false;
  choose(id, false); return true;
}

function overview() {
  const t = data.total, of100 = v => number(v / t.near * 100), times = t.first / t.before;
  $("headline").textContent = times >= 2 ? "300 metros de rua por escola podem mais do que duplicar os percursos seguros" : "O que mudar primeiro junto às escolas";
  const bar = (title, v, text) => `<li><p><b>${title}</b><span>${text}</span></p><div><span class="full" aria-hidden="true"><i style="width:${v / t.near * 100}%"></i></span><strong>${of100(v)}</strong></div></li>`;
  $("figures").innerHTML = `<h2>De cada 100 pessoas que vivem a 10 minutos ou menos da escola, a pé, quantas têm um percurso seguro e direto?</h2><ul>`
    + bar("Agora, sem mudanças", t.before, "As ruas como estão.")
    + bar("Primeiro passo", t.first, `Mudar até 300 m por escola, em ruas pequenas e travessias. Ao todo, ${km(t.firstMetres)} de ruas.`)
    + bar("Segundo passo", t.second, `Continuar até 1 km por escola, incluindo o primeiro passo. Ao todo, ${km(t.secondMetres)}.`)
    + bar("Só obras grandes", t.bigOnly, `Mudar só as ruas principais e as travessias, e deixar as ruas pequenas como estão. Ao todo, ${km(t.bigMetres)}.`) + "</ul>";
  $("figures-note").innerHTML = `<b>Porque é que as obras grandes, sozinhas, só chegam a ${of100(t.bigOnly)}?</b> Porque ${of100(t.smallBlocks)} em cada 100 pessoas também passam por uma rua pequena perigosa no percurso mais rápido. Basta um troço perigoso para o percurso não ser seguro.`;
  $("figures-care").innerHTML = `<b>Atenção:</b> estas contas usam velocidades inferidas, não medidas. Se os carros andarem mais devagar nas ruas pequenas do que supomos, as obras grandes podem chegar a ${of100(t.typical.bigOnly)} em cada 100. Por isso, <a href="#medir">é preciso medir antes de decidir</a>.`;

  const y = t.typical, row = (name, a, b) => [name, a, b].map((v, k) => k ? `${of100(v)}` : v);
  fill("options", ["O que se faz", "Regra deste site (percentil 85)", "Se os carros forem à velocidade típica estimada"], [
    row("Nada", t.before, y.before), row(`Primeiro passo (${km(t.firstMetres)})`, t.first, y.first), row(`Segundo passo (${km(t.secondMetres)})`, t.second, y.second),
    row("Só as travessias", t.crossingsOnly, y.crossingsOnly), row(`Só obras grandes (${km(t.bigMetres)})`, t.bigOnly, y.bigOnly)]);
  $("options-text").innerHTML = `Com a regra prudente deste site, as ruas pequenas junto às escolas também travam o percurso, e o segundo passo dá ${t.second > t.bigOnly ? "mais resultado do que" : "quase o mesmo resultado que"} todas as obras grandes. <b>Se os carros já andarem mais devagar nas ruas pequenas</b>, o que falta são sobretudo as avenidas. Uma semana de medições diz qual dos dois casos é o de Setúbal, antes de gastar dinheiro em obras. No fim, são precisas as duas coisas.`;
}

function tables() {
  const best = data.plans.slice(0, 10);
  fill("schools", ["Escola", "Têm percurso seguro agora", "Teriam depois do primeiro passo", "Pessoas que ganham percurso seguro", "Ruas a mudar no primeiro passo"], best.map(p => [go(p.school), percent(p.before / p.near), percent(p.first.people / p.near), `+${number(p.first.people - p.before)}`,
    p.first.streets.slice(0, 3).map(s => place(`${street(s.street)} (${s.metres ? tens(s.metres) : s.crossings > 1 ? `${s.crossings} travessias` : "travessia"})`, s.metres ? "first" : "spot", { street: s.street, at: p.school })).join("; ")]));
  const e = best[0];
  $("schools-example").innerHTML = `<b>Exemplo:</b> ${number(e.near)} pessoas vivem a 10 minutos ou menos, a pé, da ${esc(schools[e.school][0])}. Agora, sem mudanças, ${number(e.before)} (${percent(e.before / e.near)}) têm um percurso seguro e direto. Depois do primeiro passo, seriam ${number(e.first.people)} (${percent(e.first.people / e.near)}), ou seja, mais ${number(e.first.people - e.before)} pessoas.`;
  fill("crossings", ["Travessia", "Pessoas que atravessam", "O que existe agora", "Velocidade inferida", "Escolas próximas"], data.crossings.map((c, i) => [place(street(c.street), "crossing", { index: i, at: c.schools[0] }) + (c.near >= 0 ? `<small>perto de ${street(c.near)}</small>` : ""), number(c.people), c.level === 1 ? "Passadeira sem semáforos" : "Sem passadeira no mapa", `${c.speed} km/h`, c.schools.slice(0, 2).map(go).join("; ")]));
  fill("corridors", ["Rua", "Pessoas", "Troço usado", "Velocidade inferida", "Escolas servidas"], data.corridors.map((c, i) => [place(street(c.street), "corridor", { index: i, at: c.schools[0] }), number(c.people), km(c.metres), `até ${c.speed} km/h`, `${c.schools.length}, como ${c.schools.slice(0, 2).map(go).join("; ")}`]));
}

function choose(id, link = true) {
  chosen = id; $("pick").value = id;
  if (link) history.replaceState(null, "", `#escola-${id}`);
  const p = plans.find(p => p.school === id), gain = p.first.people - p.before;
  const meter = (title, v, text) => `<div class="meter"><p><span>${title}</span><b>${percent(v / p.near)}</b></p><span class="track" aria-hidden="true"><i style="width:${v / p.near * 100}%"></i></span><small>${number(v)} de ${number(p.near)} pessoas${text}</small></div>`;
  const size = s => [s.metres ? tens(s.metres) : "", s.crossings ? `${s.crossings} ${s.crossings === 1 ? "travessia" : "travessias"}` : ""].filter(Boolean).join(" e ");
  const none = p.first.metres + p.first.crossings === 0;
  $("detail").innerHTML = `<p class="lead">${none ? "Aqui, as mudanças pequenas não chegam: os percursos mais rápidos passam quase todos por ruas principais. É preciso começar pelas travessias e pelas ruas principais." : gain < Math.max(20, p.near * 0.01) ? "Aqui, o primeiro passo ajuda pouca gente, porque quase todos os percursos passam por ruas principais. Vale a pena começar já a preparar essas obras." : `Com o primeiro passo, mais ${number(gain)} pessoas passam a ter um percurso a pé seguro e direto.`}</p>
    <div class="meters">${meter("Agora, sem mudanças", p.before, " têm um percurso seguro e direto")}${meter("Depois do primeiro passo", p.first.people, none ? "" : `, com ${size(p.first)}`)}${meter("Depois do segundo passo", p.second.people, p.second.metres > p.first.metres || p.second.crossings > p.first.crossings ? `, com ${size(p.second)} ao todo` : ". Não há mais ruas pequenas que ajudem.")}</div>`;
  $("plan").innerHTML = phases(p);
  askBox($("ask"), request(p, schools[id][0], s => s < 0 ? "uma rua sem nome no mapa" : streets[s], `${location.origin}${location.pathname}#escola-${id}`),
    { title: "Peça estas mudanças à Câmara", note: "O botão abre a sua aplicação de email, com a mensagem já escrita para a Divisão de Mobilidade Urbana da Câmara Municipal de Setúbal. Nada é enviado sem si: reveja o texto, escreva o seu nome e envie." });
  showMap();
}

/** The three phases for one school, with its own streets. */
function phases(p) {
  const roads = p.first.streets.filter(s => s.metres && !s.main), spots = p.first.streets.filter(s => s.crossings), names = (a, part) => list(a.map(s => place(street(s.street), part, { street: s.street })));
  const later = p.second.streets.filter(s => s.metres && !s.main && !roads.some(r => r.street === s.street)).slice(0, 4), slow = p.main.streets.filter(s => s.speed <= REDESIGN_WORKS_UP_TO), fast = p.main.streets.filter(s => s.speed > REDESIGN_WORKS_UP_TO);
  const measured = roads.length ? roads.slice(0, 4) : p.main.streets, li = a => `<ul>${a.filter(Boolean).map(t => `<li>${t}</li>`).join("")}</ul>`;
  return `<div><h3>1. Testar</h3><p class="when">Horas ou dias · €</p>${li([
    measured.length && `Medir a velocidade durante uma semana: ${names(measured, roads.length ? "first" : "main")}.`,
    p.gate >= 0 && `Experimentar uma rua escolar na <b>${street(p.gate)}</b>: fechar ao trânsito à entrada e à saída, com cones e um agente. Confirme primeiro se é a rua do portão, se passam autocarros e como entram os moradores.`,
    spots.length ? `Encurtar com cones a travessia de ${names(spots, "spot")} e tirar o estacionamento junto à passadeira.` : roads.length && "Tirar o estacionamento junto às passadeiras e aos cruzamentos, e desenhar com giz e cones um percurso em S para os carros.",
  ])}</div>
  <div><h3>2. Melhorar</h3><p class="when">Semanas a meses, às vezes anos · €€</p>${li([
    roads.length && `Estreitar com tinta, floreiras e pilaretes flexíveis, e pôr almofadas redutoras de velocidade: ${roads.map(s => `${place(street(s.street), "first", { street: s.street })} (${tens(s.metres)})`).join(", ")}.`,
    spots.length && `Fazer uma ilha com lancis modulares e prolongar o passeio com tinta e pilaretes, na travessia de ${names(spots, "spot")}.`,
    slow.length && `Pôr ilhas provisórias e estreitar as vias para 3 m (3,3 m com autocarros): ${names(slow, "main")}.`,
  ])}<p class="goal"><b>Meta:</b> 85 em cada 100 carros a ${[roads.length && "35 km/h ou menos nas ruas pequenas", slow.length && "31 km/h ou menos ao longo das ruas principais", spots.length && "33 km/h ou menos nas travessias sem semáforos"].filter(Boolean).join("; a ") || "30 km/h ou menos"}.</p></div>
  <div><h3>3. Construir</h3><p class="when">Anos, para ficar · €€€€€</p>${li([
    roads.length && "Trocar a tinta por passadeiras sobrelevadas e passeios mais largos, com o desenho que resultou.",
    spots.length && `Pôr semáforos ou sobrelevar a passadeira: ${names(spots, "spot")}.`,
    later.length && `Continuar para fora, primeiro com tinta: ${names(later, "second")}.`,
    slow.length && `Redesenhar, com travessias seguras pelo menos de 200 em 200 m: ${names(slow, "main")}.`,
    fast.length && `Fazer um caminho separado dos carros: ${names(fast, "main")}, onde passam dos ${REDESIGN_WORKS_UP_TO} km/h.`,
  ])}</div>`;
}

async function loadMap() {
  const [[meta], basemap, search, nodes, edges] = await Promise.all(["meta", "basemap", "search", "walk-nodes", "walk-edges"].map(get));
  net = new Network("walk", nodes, edges, meta.gapBelowLimit);
  map = new StreetMap($("map"), { onPick: pickLine, onHazard: (_, m) => pickCrossing(m.node, { n: m.people }), onSchool: i => plans.some(p => p.school === i) && choose(i), inPage: true });
  map.load({ basemap, network: net, streets, places: search.filter(s => s[4] < 9), schools, meta });
  map.over = (x, y) => !!lineAt(x, y) || map.marks.some(m => Math.hypot(m.at[0] - x, m.at[1] - y) < 16 / map.view.s);
  document.fonts?.ready.then(() => map.draw());
  showMap();
  if (waiting) { open(waiting); waiting = null; }
}

function showMap(refit = true) {
  const p = plans.find(p => p.school === chosen), item = (c, t) => `<li><i class="${c}"></i><span>${t}</span></li>`;
  $("legend").innerHTML = (p.first.edges.length ? item("first", "Primeiro passo") : "") + (p.first.nodes.length ? item("spot", "Travessia do primeiro passo") : "") + (p.second.edges.length ? item("second", "Segundo passo") : "") + (p.joins.length ? item("link", "Liga as mudanças à escola, sem precisar de obras") : "") + (p.main.edges.length ? item("big", "Ruas principais mais usadas: preparar a obra") : "");
  if (!map) return;
  const line = e => net.line({ edge: e, from: net.edges[e][0] }), at = n => net.nodes[n].slice(0, 2), school = schools[p.school];
  map.school = [school[2], school[3]];
  map.route = [...p.main.edges.map(e => ({ pts: line(e), bad: true })), ...p.first.edges.map(e => ({ pts: line(e), bad: false }))];
  map.links = [...p.joins.map(line), ...p.doors.map(n => [at(n), map.school])];
  map.other = p.second.edges.length ? p.second.edges.map(line) : null;
  // Two sides of the same crossing get one dot
  map.marks = p.first.nodes.map((n, i) => ({ at: at(n), node: n, people: p.first.nodePeople[i], n: "", fixed: true })).filter((a, i, all) => !all.slice(0, i).some(b => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < 30));
  view = [[school[2] - 200, school[3] - 200], [school[2] + 200, school[3] + 200], ...map.route.filter(r => !r.bad).flatMap(r => r.pts), ...(map.other ?? []).flat(), ...map.marks.map(m => m.at)];
  map.focus = null; extra = null; hint();
  if (refit) map.fit(view); else map.draw();
  $("map-note").hidden = true;
}

const current = () => plans.find(p => p.school === chosen), middle = e => { const l = net.line({ edge: e, from: net.edges[e][0] }), m = l.length >> 1; return l.length > 2 ? l[m] : [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2]; };
let extra = null, waiting = null;  // a street opened from a table that this school's plan does not include; a click made before the map was ready

/** Everything on the map that can be opened: { part, edges, people }. */
function layers() {
  const p = current();
  return [{ part: "main", edges: p.main.edges, people: p.main.people }, { part: "first", edges: p.first.edges, people: p.first.edgePeople }, { part: "second", edges: p.second.edges, people: p.second.edgePeople },
    ...(extra ? [{ part: "main", edges: extra.edges, people: null }] : [])];
}

function lineAt(x, y) {
  const reach = 14 / map.view.s;
  let best = null;
  for (const l of layers()) { const hit = closest(net, l.edges, [x, y], reach); if (hit && (!best || hit.d < best.d)) best = { ...l, ...hit }; }
  if (best) return best;
  const join = closest(net, current().joins, [x, y], reach);
  return join && { part: "join", edges: current().joins, people: null, ...join };
}

function hint() {
  $("stretch").className = "";
  $("stretch").innerHTML = "<p><b>Clique numa linha ou num ponto azul do mapa</b> para ver o que mudar nesse sítio. Também pode clicar no nome de uma rua, no plano abaixo ou nas tabelas.</p>";
}

function pickLine(x, y) { const hit = lineAt(x, y); if (hit) showStretch(hit); }
function pickCrossing(node, people = null, move = false) {
  const street = net.edges[net.fastStreet[node]][7], edges = net.edges.map((_, e) => e).filter(e => net.edges[e][7] === street && net.edges[e][3] === KIND.MAIN);
  showStretch({ part: "spot", node, edges, people: null, passing: people, edge: net.fastStreet[node], at: net.nodes[node].slice(0, 2) }, move);
}

/** Open a street or crossing by name, from the plan or a table. */
function open({ part, street: id, school, index }) {
  if (!map) { waiting = { part, street: id, school, index }; if (school !== undefined && school !== chosen) choose(school); return; }
  if (school !== undefined && school !== chosen) choose(school); else if (extra) showMap();
  const p = current();
  if (part === "corridor") {
    const c = data.corridors[index];
    extra = { edges: c.edges };
    map.route = [...c.edges.map(e => ({ pts: net.line({ edge: e, from: net.edges[e][0] }), bad: true })), ...map.route];
    return showStretch({ part: "main", edges: c.edges, people: null, passing: c.people, any: true, edge: c.busiest, at: middle(c.busiest) }, true);
  }
  if (part === "crossing") { const c = data.crossings[index]; return pickCrossing(c.nodes[0], { n: c.people, any: true }, true); }
  if (part === "spot") { const k = p.first.nodes.findIndex(n => net.edges[net.fastStreet[n]][7] === id); return k >= 0 && pickCrossing(p.first.nodes[k], { n: p.first.nodePeople[k] }, true); }
  const l = layers().find(l => l.part === part), i = l.edges.map((_, i) => i).filter(i => net.edges[l.edges[i]][7] === id).sort((a, b) => l.people[b] - l.people[a])[0];
  if (i !== undefined) showStretch({ ...l, edge: l.edges[i], at: middle(l.edges[i]) }, true);
}

const li = a => `<ul>${a.filter(Boolean).map(t => `<li>${t}</li>`).join("")}</ul>`;
const WHEN = [["1. Testar", "Horas ou dias · €"], ["2. Melhorar", "Semanas a meses, às vezes anos · €€"], ["3. Construir", "Anos, para ficar · €€€€€"]];

function showStretch(hit, move = false) {
  const s = stretch(net, hit.edges, hit), spot = hit.part === "spot", small = !s.main, fast = s.speed > REDESIGN_WORKS_UP_TO, steep = s.steep > 0.08;
  const count = spot ? hit.passing?.n : hit.passing ?? (hit.people ? Math.max(...s.used.map(e => hit.people[hit.edges.indexOf(e)])) : null), any = hit.any || hit.passing?.any;
  map.focus = spot ? [[hit.at, [hit.at[0] + 0.1, hit.at[1]]]] : s.lines;
  if (move) { map.view.x = hit.at[0]; map.view.y = hit.at[1]; map.view.s = Math.max(map.view.s, 0.7); }
  map.draw();
  const name = s.street < 0 ? "Rua sem nome no mapa" : street(s.street), level = spot ? net.crossing(hit.node) : 0;
  const box = (title, sub, facts, steps, goal) => {
    $("stretch").className = `open ${small ? "small" : ""}`;
    $("stretch").innerHTML = `<div class="top"><h3>${title}</h3><button type="button" id="close">Fechar</button></div><p class="when">${sub}</p>${li(facts)}${steps ? `<div class="steps">${steps.map((a, i) => `<div><h4>${WHEN[i][0]}</h4><p class="when">${WHEN[i][1]}</p>${li(a)}</div>`).join("")}</div>` : ""}${goal ? `<p class="goal"><b>Meta:</b> 85 em cada 100 carros a ${goal}.</p>` : ""}`;
    const smooth = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    if (move) { $("map").scrollIntoView({ block: "start", behavior: smooth }); $("stretch").focus({ preventScroll: true }); } else $("stretch").scrollIntoView({ block: "nearest", behavior: smooth });
  };
  if (hit.part === "join") return box(`${name}: sem obras neste troço`, "Contornado no mapa", ["Este troço já cumpre as nossas regras ou fica a menos de 25 m de casa, da escola ou de uma travessia.", "Aparece no mapa só para mostrar como as mudanças se ligam à escola."]);

  const passing = count == null ? null : `${count >= 10 ? `${any || spot ? "" : "Até "}<b>${number(count)} pessoas</b>` : "Poucas pessoas"} ${spot ? "atravessam" : "passam"} aqui no percurso mais rápido para ${any ? "uma escola" : "esta escola"}.`.replace("passam aqui", hit.any ? "passam nesta rua" : "passam aqui");
  const cars = `Os carros chegam a cerca de <b>${s.speed} km/h</b> (limite: ${s.limit}). É uma estimativa, não uma medição.`;
  const slope = steep && `É inclinada: cerca de ${Math.round(s.steep * 100)}%.`, width = s.width && s.width <= 60 && `Os edifícios estão a cerca de ${s.width} m uns dos outros.`;

  if (spot) return box(`Travessia: ${name}`, "Com um círculo no mapa", [passing, cars, level === 2 ? "Não há passadeira no mapa a menos de 30 m." : "Há uma passadeira, mas sem semáforos por perto.", slope], [
    ["Medir a velocidade durante uma semana.", level === 2 ? "Contar onde as pessoas atravessam, para escolher o sítio da passadeira." : "Marcar com cones uma ilha a meio e esquinas mais apertadas.", "Tirar o estacionamento nos 6 a 8 m mais próximos."],
    [level === 2 ? "Marcar uma passadeira com ilha provisória, só depois de os carros abrandarem ou com semáforos." : "Fazer a ilha com lancis modulares, com pelo menos 1,8 m de profundidade.", "Prolongar o passeio com tinta e pilaretes, para encurtar a travessia.", steep && "Pavimento antiderrapante antes da passadeira."],
    [steep ? "Pôr semáforos. É demasiado inclinada para sobrelevar a passadeira." : `${level === 2 ? "Fazer uma passadeira sobrelevada" : "Sobrelevar a passadeira"} e pôr semáforos.`, "Trocar tinta e pilaretes por ilha e lancis definitivos."]], "33 km/h ou menos, ou semáforos");

  const where = "Até cerca de 200 m à volta do ponto escolhido, contornados no mapa";
  if (small) {
    const over = s.speed - CALM_SMALL, gate = current().gate >= 0 && current().gate === s.street;
    return box(`${name}: o que mudar neste troço`, `${hit.part === "first" ? "Primeiro passo" : "Segundo passo"}. ${where}`, [passing, `${cars}${over > 0 ? ` Falta baixar cerca de ${over} km/h para chegar à meta.` : ""}`, slope, width], [
      ["Medir a velocidade durante uma semana. Se a meta já for cumprida, esta rua não precisa de obras.", gate && "Experimentar uma rua escolar: fechar ao trânsito à entrada e à saída, com cones e um agente.", "Desenhar com cones um percurso em S para os carros e medir outra vez.", "Tirar o estacionamento nos 6 a 8 m junto às esquinas."],
      ["Alternar o estacionamento entre os dois lados, com floreiras e pilaretes, para manter o percurso em S.", "Apertar as esquinas com tinta e pilaretes.", steep ? "É demasiado inclinada para lombas: usar só estreitamentos." : "Pôr almofadas redutoras de velocidade."],
      [steep ? "Fazer estreitamentos definitivos, com passeio mais largo." : "Fazer passadeiras sobrelevadas à entrada da rua e nos cruzamentos.", "Alargar os passeios e plantar árvores no espaço ganho.", gate && "Se a rua escolar resultar, fazer uma rua partilhada junto à escola."]], `${CALM_SMALL} km/h ou menos`);
  }

  const many = s.marked > 1;
  const crossing = s.marked ? `${many ? `${s.marked} passadeiras` : "Uma passadeira"} sem semáforos por perto${s.lights ? ". Há semáforos noutro ponto do troço" : ""}` : s.lights ? "Há semáforos neste troço" : s.unmarked ? "Não há passadeiras no mapa neste troço" : "Não temos dados sobre passadeiras neste troço";
  const room = !s.width || s.width > 60 ? "" : s.width >= COMPLETE_STREET_M ? "Alargar os passeios e fazer ciclovias protegidas: pela distância entre edifícios, pode haver espaço." : "Alargar primeiro os passeios: pela distância entre edifícios, pode não haver espaço para passeios largos, ciclovias e duas vias.";
  box(`${name}: o que mudar neste troço`, where, [passing, cars, `${crossing}.`, slope, width], fast ? [
    ["Medir a velocidade e contar quem passa a pé e de bicicleta.", "Não usar só cones ou tinta para proteger crianças ao lado destes carros."],
    ["Estreitar a entrada na zona de casas com pintura, sinais e ilhas, para os carros abrandarem antes.", "Rever o limite de velocidade com quem gere a estrada."],
    ["Fazer um caminho separado dos carros, para peões e bicicletas.", s.marked ? `Pôr semáforos ${many ? "nas passadeiras que já existem" : "na passadeira que já existe"}, com uma ilha a meio.` : "Pôr semáforos onde esse caminho atravessa a estrada."],
  ] : [
    ["Medir a velocidade neste ponto durante uma semana.", "Estreitar cada via para 3 m com cones (3,3 m com autocarros) e medir outra vez.",
      s.marked ? `Tirar o estacionamento nos 6 a 8 m junto ${many ? "às passadeiras" : "à passadeira"} e marcar com cones uma ilha a meio.` : !s.lights && "Contar onde as pessoas atravessam, para escolher o sítio de uma passadeira."],
    ["Fixar as vias de 3 m com tinta e pilaretes flexíveis.", s.marked ? "Fazer a ilha com lancis modulares, com pelo menos 1,8 m de profundidade, e prolongar o passeio com tinta e pilaretes." : !s.lights && "Marcar uma passadeira com ilha provisória, só depois de os carros abrandarem ou com semáforos.",
      s.lights && "Acertar os semáforos para dar mais tempo às crianças: contar 0,5 m por segundo.", steep ? "Pavimento antiderrapante antes das travessias. É demasiado inclinada para lombas." : "Pôr almofadas redutoras de velocidade, que deixam passar os autocarros."],
    [s.marked ? steep ? `Pôr semáforos ${many ? "nas passadeiras" : "na passadeira"}.` : `Sobrelevar ${many ? "as passadeiras" : "a passadeira"} e pôr semáforos.` : !s.lights && `Fazer uma passadeira ${steep ? "" : "sobrelevada "}com semáforos, a menos de 200 m da seguinte.`, "Trocar tinta e pilaretes por ilhas e lancis definitivos.", room],
  ], fast ? "" : `${CALM_MAIN} km/h ou menos ao longo da rua, e a ${CROSS_FAST} km/h ou menos nas travessias sem semáforos`);
}

start().catch(e => { console.error(e); $("detail").innerHTML = "<p>Não foi possível carregar os dados. Verifique a ligação e recarregue a página.</p>"; });
