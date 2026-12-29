import { Network, MIN_PEOPLE } from "./router.js";
import { drawn, links } from "./links.js";
import { StreetMap } from "./map.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const COLUMNS = [["walk", 0, "A pé", "10 min"], ["walk", 1, "A pé", "20 min"], ["bike", 0, "De bicicleta", "15 min"], ["bike", 1, "De bicicleta", "30 min"]];
const people = n => n.toLocaleString("pt-PT", { useGrouping: "always" });
const share = (r, mode, k) => r[mode].reach[k] >= MIN_PEOPLE ? r[mode].covered[k] / r[mode].reach[k] : null;
const percent = v => v === null ? "–" : v > 0 && v < 0.01 ? "<1%" : `${Math.floor(v * 100)}%`;
const bar = v => `<span class="track" aria-hidden="true"><i style="width:${(v ?? 0) * 100}%"></i></span>`;

const get = async n => { const r = await fetch(`data/${n}.json`, { cache: "no-cache" });  // ask if it changed, so numbers and text never disagree after an update
  if (!r.ok) throw new Error(n); return r.json(); };

let rows, schools, streets, sort = { by: 0, down: true }, chosen;
let map, areas, meta, mode = "walk", view = [];
const nets = {};

async function start() {
  let summary;
  [summary, schools, streets] = await Promise.all(["summary", "schools", "streets"].map(get));
  rows = summary.map(r => ({ ...r, name: schools[r.school][0], area: schools[r.school][1], ways: Object.fromEntries(["walk", "bike"].map(m => [m, r[m].streets.map(([s, p]) => [streets[s], p])])) }));
  rows.sort((a, b) => a.name.localeCompare(b.name, "pt", { numeric: true }));
  const count = (mode, k, test) => rows.filter(r => test(share(r, mode, k) ?? 0)).length, half = v => v >= 0.5;

  const good = count("walk", 0, half);
  $("headline").textContent = good ? `Só em ${good} das ${rows.length} escolas é que pelo menos metade dos vizinhos tem um percurso a pé seguro e direto` : `Em nenhuma das ${rows.length} escolas há um percurso a pé seguro e direto para pelo menos metade dos vizinhos`;
  const e = rows.find(r => r.name === "Escola Secundária D. João II") ?? rows[0], v = share(e, "walk", 0);
  $("example").innerHTML = `<b>Exemplo:</b> ${people(e.walk.reach[0])} pessoas vivem a 10 minutos ou menos, a pé, da ${esc(e.name)}. Destas, ${people(e.walk.covered[0])} (${percent(v)}) têm um percurso seguro e direto. Como ${v >= 0.5 ? "é pelo menos metade, esta escola conta" : "é menos de metade, esta escola não conta"} para o número abaixo.`;
  const few = (m, k) => { const n = rows.filter(r => share(r, m, k) === null).length; return n ? `<p>${n === 1 ? "1 escola não é avaliada, porque tem" : `${n} escolas não são avaliadas, porque têm`} menos de ${MIN_PEOPLE} pessoas a esta distância.</p>` : ""; };
  $("figures").innerHTML = COLUMNS.map(([m, k, mode, time]) => `<div><h3>${mode}, 0 a ${time}</h3><strong>${count(m, k, half)}<small> de ${rows.length} escolas</small></strong><p>onde pelo menos metade das pessoas que vivem até ${time} ${m === "walk" ? "a pé" : "de bicicleta"} tem um percurso seguro e direto</p><p>A melhor escola chega a <b>${percent(Math.max(...rows.map(r => share(r, m, k) ?? 0)))}</b>. Em <b>${rows.filter(r => r[m].covered[k] > 0).length}</b>, pelo menos uma pessoa tem.</p>${few(m, k)}</div>`).join("");
  $("pick").innerHTML = rows.map(r => `<option value="${r.school}">${esc(r.name)}</option>`).join("");
  $("pick").onchange = e => choose(+e.target.value);
  $("table").tHead.innerHTML = `<tr><th scope="col"><button type="button" data-by="name">Escola</button></th>${COLUMNS.map(([, , mode, time], i) => `<th scope="col"><button type="button" data-by="${i}">${mode}<br>até ${time}</button></th>`).join("")}</tr>`;
  $("table").tHead.onclick = e => { const b = e.target.closest("button"); if (!b) return; const by = b.dataset.by === "name" ? "name" : +b.dataset.by; sort = { by, down: sort.by === by ? !sort.down : by !== "name" }; table(); };
  $("table").tBodies[0].onclick = e => { const b = e.target.closest("button"); if (b) { choose(+b.dataset.school); $("one").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); $("pick").focus({ preventScroll: true }); } };
  addEventListener("hashchange", fromHash);
  document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { mode = b.dataset.mode; showArea(); });
  $("in").onclick = () => map?.zoom(1.5); $("out").onclick = () => map?.zoom(1 / 1.5); $("fit").onclick = () => map?.fit(view);
  if (!fromHash()) choose(rows.find(r => r.name === "Escola Secundária D. João II")?.school ?? rows[0].school, false);
  await loadMap().catch(mapFailed);
}

function fromHash() {
  const id = +location.hash.match(/^#escola-(\d+)$/)?.[1];
  if (!rows.some(r => r.school === id)) return false;
  choose(id, false);
  return true;
}

function choose(id, link = true) {
  chosen = id; $("pick").value = id;
  if (link) history.replaceState(null, "", `#escola-${id}`);
  detail(rows.find(r => r.school === id)); table(); showArea();
}

function detail(r) {
  const w = share(r, "walk", 0), b = share(r, "bike", 0), of = v => v === null ? `não há percentagem, porque são menos de ${MIN_PEOPLE}` : v === 0 ? "ninguém tem um percurso seguro e direto" : `${percent(v)} têm um percurso seguro e direto`;
  const block = (mode, title) => `<div><h3>${title}</h3>${COLUMNS.filter(c => c[0] === mode).map(([, k, , time]) => {
    const v = share(r, mode, k);
    return `<div class="meter"><p><span>Até ${time}</span><b>${percent(v)}</b></p>${bar(v)}<small>${v === null ? (r[mode].reach[k] ? `${people(r[mode].covered[k])} de ${people(r[mode].reach[k])} pessoas. São menos de ${MIN_PEOPLE}, por isso não damos uma percentagem.` : "Não vive ninguém a esta distância.") : `${people(r[mode].covered[k])} de ${people(r[mode].reach[k])} pessoas têm um percurso seguro e direto`}</small></div>`;
  }).join("")}${r.ways[mode].length && share(r, mode, 1) !== null ? `<p><b>Ruas que mais tornam inseguro o percurso mais rápido</b></p><ol>${r.ways[mode].map(([s, p]) => `<li>${esc(s)} <span class="none">(em ${p}% dos percursos não seguros)</span></li>`).join("")}</ol>` : ""}</div>`;
  $("detail").innerHTML = `<p class="wide">Das pessoas que vivem a 10 minutos ou menos a pé, ${of(w)}. Das que vivem a 15 minutos ou menos de bicicleta, ${of(b)}.</p>${block("walk", "A pé")}${block("bike", "De bicicleta")}`;
  $("go").href = `./?escola=${r.school}`; $("works").href = `prioridades#escola-${r.school}`;
}

const mapFailed = e => { console.error(e); $("map-note").hidden = false; $("map-note").textContent = "Não foi possível carregar o mapa. Verifique a ligação e recarregue a página."; };

async function network(m) {
  return nets[m] ??= Promise.all([get(`${m}-nodes`), get(`${m}-edges`)]).then(([nodes, edges]) => new Network(m, nodes, edges, meta.gapBelowLimit)).catch(e => { delete nets[m]; throw e; });
}

async function loadMap() {
  let basemap, search;
  [[meta], areas, basemap, search] = await Promise.all(["meta", "areas", "basemap", "search"].map(get));
  const walk = await network("walk");
  map = new StreetMap($("map"), { onPick() {}, onHazard() {}, onSchool: i => choose(i), inPage: true });
  map.load({ basemap, network: walk, streets, places: search.filter(s => s[4] < 9), schools, meta });
  document.fonts?.ready.then(() => map.draw());
  showArea();
}

/** The words and the legend come from the summary, so they are there before the map is. */
function showArea() {
  const r = rows.find(r => r.school === chosen), times = COLUMNS.filter(c => c[0] === mode), how = mode === "walk" ? "a pé" : "de bicicleta";
  document.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed", b.dataset.mode === mode));
  $("legend").innerHTML = times.map(([, k, , time]) => { const v = share(r, mode, k); return `<li><i class="area${k + 1}"></i><span><b>Até ${time} ${how}</b>${v === null ? "" : `: ${percent(v)} das pessoas que vivem até este tempo`}</span></li>`; }).join("");
  const only = areas && Object.values(areas[chosen][mode]).flat().every(n => schools[chosen][mode === "walk" ? 4 : 5].includes(n));
  $("area-text").textContent = r[mode].covered[1] === 0
    ? `Ninguém tem um percurso seguro e direto ${how} para esta escola, por isso não há uma área segura para mostrar além da própria escola.`
    : only ? `A área segura ${how} é só a zona mesmo junto à escola: a partir de mais longe, não há nenhum que demore menos de 10% a mais do que o mais rápido. Por isso, as duas áreas são iguais no mapa.`
    : `Quem vive na área colorida tem um percurso seguro ${how} que demora menos de 10% a mais do que o mais rápido, à ida e à volta. A área de ${times[0][3]} está por cima da de ${times[1][3]}, que a inclui.`;
  if (map) drawArea().catch(mapFailed);
}

async function drawArea() {
  const id = chosen, m = mode;
  if (!nets[m]) { $("map-note").textContent = "A carregar o mapa…"; $("map-note").hidden = false; }
  const net = await network(m);
  if (id !== chosen || m !== mode) return;  // another school or mode was picked while this one loaded
  const [short, extra] = areas[id][m], school = schools[id], none = rows.find(r => r.school === id)[m].covered[1] === 0;
  const outline = nodes => {
    const inside = new Set(nodes), path = new Path2D();
    for (const n of inside) { const [x, y] = net.nodes[n]; path.moveTo(x, y); path.lineTo(x + 0.1, y); }  // canvas skips lines of zero length
    net.edges.forEach(([a], e) => {
      if (!drawn(net, inside, e)) return;
      net.line({ edge: e, from: a }).forEach(([x, y], k) => k ? path.lineTo(x, y) : path.moveTo(x, y));
    });
    return path;
  };
  map.school = [school[2], school[3]];
  const { gaps, doors } = none ? { gaps: [], doors: [] } : links(net, new Set([...short, ...extra]), school[m === "walk" ? 4 : 5], map.school);
  map.links = gaps; map.doors = doors.map(n => net.nodes[n].slice(0, 2));
  $("link-key")?.remove(); $("door-key")?.remove();
  if (doors.length) $("legend").insertAdjacentHTML("beforeend", `<li id="door-key"><i class="door"></i><span>Onde os percursos chegam ao recinto da escola</span></li>`);
  if (map.links.length) $("legend").insertAdjacentHTML("beforeend", `<li id="link-key"><i class="link"></i><span>Percurso seguro que liga as zonas separadas à escola</span></li>`);
  map.areas = none ? [] : [{ path: outline([...short, ...extra]), color: "area2", edge: "area1" }, { path: outline(short), color: "area1", edge: "safe" }];
  // Always show at least 250 m around the school, so that a tiny area still has streets around it
  view = [[school[2] - 250, school[3] - 250], [school[2] + 250, school[3] + 250], ...(none ? [] : [...short, ...extra].map(n => net.nodes[n])), ...map.links.flat()];
  map.fit(view);
  $("map-note").hidden = true;
}

function table() {
  const { by, down } = sort, list = [...rows];
  if (by === "name") { if (down) list.reverse(); }
  else {  // schools without data always go last
    const [m, k] = COLUMNS[by], v = r => share(r, m, k);
    list.sort((a, b) => (v(a) === null) - (v(b) === null) || (down ? v(b) - v(a) : v(a) - v(b)));
  }
  [...$("table").tHead.rows[0].cells].forEach((th, i) => (i ? i - 1 : "name") === by ? th.setAttribute("aria-sort", down ? "descending" : "ascending") : th.removeAttribute("aria-sort"));
  $("table").tBodies[0].innerHTML = list.map(r => `<tr class="${r.school === chosen ? "on" : ""}"><td><button type="button" data-school="${r.school}">${esc(r.name)}</button></td>${COLUMNS.map(([m, k]) => { const v = share(r, m, k); return `<td>${percent(v)}${bar(v)}</td>`; }).join("")}</tr>`).join("");
}

start().catch(e => { console.error(e); $("detail").innerHTML = "<p>Não foi possível carregar os dados. Verifique a ligação e recarregue a página.</p>"; });
