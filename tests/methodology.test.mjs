import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as R from "../public/router.js";

const text = p => readFileSync(new URL(p, import.meta.url), "utf8"), load = p => JSON.parse(text(p));
const router = text("../public/router.js"), build = text("../build_summary.mjs"), app = text("../public/app.js"), page = text("../public/metodologia.html");
const from = (source, pattern) => { const m = source.match(pattern); assert.ok(m, `not found: ${pattern}`); return m[1]; };
const pt = v => String(v).replace(".", ","), schools = load("../public/data/schools.json"), gap = load("../public/data/meta.json")[0].gapBelowLimit;
const crossing = from(router, /CROSS_PENALTY = \[0, ([\d, ]+)\]/).split(", "), times = m => from(build, new RegExp(`${m}: \\[([\\d, ]+)\\]`)).replace(", ", " ou ");

const main = R.carSpeed(R.KIND.MAIN, 50, 0, 32, gap);

const code = {
  small: Math.round(R.SMALL_TYPICAL + R.P85_ABOVE), smallTypical: R.SMALL_TYPICAL, above: pt(R.P85_ABOVE.toFixed(1)), calmSmall: R.CALM_SMALL, calmMain: R.CALM_MAIN, crossFast: R.CROSS_FAST, stub: R.STUB,
  gap: pt(gap.toFixed(1)), main50: main.toFixed(0), main50Typical: R.carSpeed(R.KIND.MAIN, 50, 0, 32, gap, 0).toFixed(0), mainAfter: R.redesignedSpeed(R.KIND.MAIN, main, 0).toFixed(0), limit30: R.carSpeed(R.KIND.SMALL_TOWN, 30, 0, 32, gap).toFixed(0), width: from(router, /WIDTH_EFFECT = (\d+)/),
  few: R.MIN_PEOPLE, traffic: Math.round((R.dangerPerMetre(R.KIND.MAIN, 30) / R.dangerPerMetre(R.KIND.SMALL_TOWN, 30)) ** 2),
  marked: crossing[0], unmarked: crossing[1], dodge: R.DODGE.metres, dodgeTimes: pt(R.DODGE.times), redesign: from(router, /const REDESIGN = (\d+)/), redesignLimit: R.REDESIGN_WORKS_UP_TO,
  complete: pt(from(app, /COMPLETE_STREET_M = ([\d.]+)/)), schools: schools.length, gates: schools.filter(s => s[6]).length,
  walkTimes: times("walk"), bikeTimes: times("bike"), detour: Math.round(R.MAX_DETOUR * 100), sample: from(build, /SAMPLE = (\d+)/),
};

test("methodology page: every number it quotes matches the code", () => {
  const quoted = [...page.matchAll(/<span data-n="(\w+)">([^<]+)<\/span>/g)];
  for (const [, name, value] of quoted) assert.equal(value, String(code[name]), name);
  assert.deepEqual([...new Set(quoted.map(q => q[1]))].sort(), Object.keys(code).sort());
});

test("methodology page: the comparison tables agree with the published summary", () => {
  const summary = load("../public/data/summary.json");
  for (const row of load("../public/data/sensitivity.json").filter(r => r.rule === "p85" && r.small === code.small)) for (const k of [0, 1])
    assert.equal(row.direct[k], summary.filter(s => s[row.mode].reach[k] >= R.MIN_PEOPLE && s[row.mode].covered[k] / s[row.mode].reach[k] >= 0.5).length, `${row.mode} ${k}`);
});
