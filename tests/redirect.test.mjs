import test from "node:test";
import assert from "node:assert/strict";
import worker from "../redirect/worker.js";

test("the old address keeps the page and the parameters", () => {
  const r = worker.fetch(new Request("https://old.example/prioridades?a=1&b=2"));
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "https://a-caminho-da-escola-setubal.ines-garcia.workers.dev/prioridades?a=1&b=2");
});
