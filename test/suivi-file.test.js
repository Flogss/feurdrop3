const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.SUIVI_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "suivi-file-")), "suivi.db");
process.env.OKAPI_KEY = "test";
const engine = require("../src/suivi/engine");
globalThis.fetch = async () => new Response(JSON.stringify({ shipment: null }), { status: 200 });

const jusqua = async (vrai) => {
  for (let i = 0; i < 100 && !vrai(); i++) await new Promise((r) => setTimeout(r, 60));
  assert.ok(vrai());
};

test("une vérification du site attend celle de Telegram, puis part ; « Arrêter » atteint celle de Telegram", async () => {
  let arrete = null;
  engine.arretExterne((id) => (arrete = id));
  engine.adoptExternal({ id: "tg", total: 5, source: "liste.txt" });
  const r = await engine.startCheck({ numbers: ["8R00000000001"] });
  assert.equal(r.queued, 1);
  engine.cancel();
  assert.equal(arrete, "tg");
  engine.noteExternalFinish("tg", "cancelled");
  await jusqua(() => engine.live().job.id !== "tg" && !engine.isRunning());
  assert.equal(engine.live().queued, 0);
});

test("deux demandes simultanées : une seule tourne, l'autre attend", async () => {
  const r = await Promise.all([engine.startCheck({ numbers: ["8R00000000002"] }), engine.startCheck({ numbers: ["8R00000000003"] })]);
  assert.deepEqual(r.map((x) => x.queued), [0, 1]);
});
