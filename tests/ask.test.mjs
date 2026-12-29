import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { request, mailto, asText, shortest, TO, CC, LONGEST_LINK } from "../public/ask.js";

const get = n => JSON.parse(readFileSync(new URL(`../public/data/${n}.json`, import.meta.url)));
const { plans } = get("priorities"), schools = get("schools"), streets = get("streets");
const street = s => s < 0 ? "uma rua sem nome no mapa" : streets[s];
const link = "https://a-caminho-da-escola-setubal.example-account.workers.dev/prioridades#escola-30";

test("every school has a complete email that fits in a link", () => {
  for (const p of plans) {
    const m = request(p, schools[p.school][0], street, link), url = mailto(m), name = schools[p.school][0];
    assert.ok(url.length <= LONGEST_LINK, `${name}: ${url.length}`);
    assert.ok(m.subject.includes(name) && m.body.includes(link) && m.body.includes("Medir a velocidade"), name);
    assert.doesNotMatch(m.body, /undefined|NaN|null/);
  }
});

test("the link opens with the same text, accents included", () => {
  const p = plans[0], m = request(p, schools[p.school][0], street, link), url = new URL(mailto(m));
  assert.equal(url.pathname, TO);
  assert.equal(url.searchParams.get("cc"), CC);
  assert.equal(url.searchParams.get("subject"), m.subject);
  assert.equal(url.searchParams.get("body").replaceAll("\r\n", "\n"), m.body);
  for (const part of [TO, CC, m.subject, m.body]) assert.ok(asText(m).includes(part));
});

test("a long message gives way to a shorter one", () => {
  const long = { subject: "a", body: "ã".repeat(1000) }, short = { subject: "a", body: "b" };
  assert.equal(shortest([long, short]), short);
});

test("every page links to the About page", () => {
  const pub = new URL("../public/", import.meta.url);
  for (const f of readdirSync(pub).filter(f => f.endsWith(".html"))) assert.match(readFileSync(new URL(f, pub), "utf8"), /<nav>.*href="sobre".*<\/nav>/, f);
});
