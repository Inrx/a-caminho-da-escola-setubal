// The tables come from the same code and data as the calculator, so they cannot fall behind it. The text is checked by tests/methodology.test.mjs
import { bikeSpeed, stoppingDistance, deathRisk, dangerPerMetre, carSpeed, KIND, SMALL_TYPICAL, P85_ABOVE, MIN_PEOPLE } from "./router.js";

const $ = id => document.getElementById(id), get = async n => { const r = await fetch(`data/${n}.json`, { cache: "no-cache" }); if (!r.ok) throw new Error(n); return r.json(); };
const number = (v, digits = 0) => v.toLocaleString("pt-PT", { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: "always" });
const fill = (id, head, rows, on = -1) => {
  $(id).tHead.innerHTML = `<tr>${head.map(h => `<th scope="col">${h}</th>`).join("")}</tr>`;
  $(id).tBodies[0].innerHTML = rows.map((r, i) => `<tr class="${i === on ? "on" : ""}">${r.map((c, k) => k ? `<td>${c}</td>` : `<th scope="row">${c}</th>`).join("")}</tr>`).join("");
};
const TIMES = ["A pé, até 10 min", "A pé, até 20 min", "De bicicleta, até 15 min", "De bicicleta, até 30 min"];

const walkSpeed = s => 4.5 * Math.exp(0.175) / Math.exp(3.5 * Math.abs(s + 0.05));
fill("by-slope", ["Inclinação", "A pé", "De bicicleta"], [[-0.04, "Descida de 4%"], [0, "Plano"], [0.02, "Subida de 2%"], [0.04, "Subida de 4%"], [0.06, "Subida de 6%"]].map(([s, t]) => [t, number(walkSpeed(s), 1), number(bikeSpeed(s), 1)]));
fill("by-car", ["Velocidade", "Distância para parar", "Risco de morte num atropelamento", "Perigo por metro, rua pequena", "Perigo por metro, rua principal"],
  [20, 30, 40, 50, 60].map(v => [`${v} km/h`, `${number(stoppingDistance(v))} m`, `${number(deathRisk(v) * 100)}%`, number(dangerPerMetre(KIND.SMALL_TOWN, v), 1), number(dangerPerMetre(KIND.MAIN, v), 1)]));

const [sensitivity, summary, schools, [meta], ...edges] = await Promise.all(["sensitivity", "summary", "schools", "meta", "walk-edges", "bike-edges"].map(get));
const used = Math.round(SMALL_TYPICAL + P85_ABOVE), at = (small, which, rule = "p85") => ["walk", "bike"].flatMap(m => sensitivity.find(r => r.mode === m && r.rule === rule && r.small === small)[which]);
const speeds = [...new Set(sensitivity.filter(r => r.rule === "p85").map(r => r.small))], main = above => Math.round(carSpeed(KIND.MAIN, 50, 0, SMALL_TYPICAL, meta.gapBelowLimit, above));
fill("by-speed", ["Percentil 85 nas ruas pequenas", ...TIMES], speeds.map(v => [`${v} km/h${v === used ? " (usado aqui)" : ""}`, ...at(v, "direct")]), speeds.indexOf(used));
fill("by-measure", ["Velocidade usada", "Ruas pequenas", "Ruas principais (limite 50)", ...TIMES], [["Típica (metade dos carros vai mais depressa)", `${SMALL_TYPICAL} km/h`, `${main(0)} km/h`, ...at(SMALL_TYPICAL, "direct", "typical")], ["Percentil 85 (usado aqui)", `${used} km/h`, `${main(P85_ABOVE)} km/h`, ...at(used, "direct")]], 1);
fill("by-rule", ["Regra", ...TIMES], [["O percurso mais rápido tem de ser seguro", "quickest"], ["Menos de 10% a mais (usado aqui)", "direct"], ["Qualquer percurso seguro dentro do tempo", "any"]].map(([t, r]) => [t, ...at(used, r)]), 1);

const passing = least => ["walk", "bike"].flatMap(m => [0, 1].map(k => summary.filter(r => r[m].reach[k] >= MIN_PEOPLE && r[m].covered[k] / r[m].reach[k] >= least).length));
const anyone = ["walk", "bike"].flatMap(m => [0, 1].map(k => summary.filter(r => r[m].covered[k] > 0).length));
fill("by-half", ["Têm de estar servidas", ...TIMES], [["Pelo menos uma pessoa", ...anyone], ["Um quarto (25%)", ...passing(0.25)], ["Metade (50%, usado aqui)", ...passing(0.5)], ["Três quartos (75%)", ...passing(0.75)]], 2);

const id = schools.findIndex(s => s[0] === "Escola Secundária D. João II"), { reach: [near], covered: [safe] } = summary.find(r => r.school === id).walk;
$("example").innerHTML = `<b>Exemplo:</b> ${number(near)} pessoas vivem a 10 minutos ou menos, a pé, da Escola Secundária D. João II. Destas, ${number(safe)} têm um percurso seguro e direto: ${number(safe)} ÷ ${number(near)} = ${Math.floor(safe / near * 100)}%.`;
const km = edges.map(e => number(e.reduce((t, x) => t + x[2], 0) / 1000));
$("network").textContent = `Ao todo, são ${km[0]} km de ruas e caminhos a pé e ${km[1]} km de bicicleta.`;
$("built").textContent = `Dados exportados em ${meta.built.split("-").reverse().join("/")}.`;
