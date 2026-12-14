const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suivi-pages-"));
process.env.SUIVI_DB_PATH = path.join(dir, "suivi.db");
const w = new DatabaseSync(process.env.SUIVI_DB_PATH);
w.exec(`CREATE TABLE job_results (job_id TEXT, tracking_number TEXT, milestone TEXT, rank INTEGER,
  found INTEGER DEFAULT 1, last_label TEXT, last_event_at TEXT, event_ts INTEGER, delivery_date TEXT);
  CREATE TABLE jobs (id TEXT, checked INTEGER DEFAULT 0)`);
const ajoute = w.prepare(
  "INSERT INTO job_results (job_id, tracking_number, milestone, rank, last_label, event_ts) VALUES (?, ?, 'delivered', 6, ?, ?)"
);
const LIVRE = "Votre colis est livré.";
const RECU = "La réception de votre Colissimo a bien été confirmée.";
// 10 mars 23 h 30 a Paris (22 h 30 UTC) et 11 mars 00 h 30 a Paris (10 mars 23 h 30 UTC)
ajoute.run("j1", "A", LIVRE, Date.parse("2026-03-10T22:30:00Z"));
ajoute.run("j1", "B", LIVRE, Date.parse("2026-03-10T23:30:00Z"));
// l'ete (+2 h) : 1er juillet 00 h 30 a Paris
ajoute.run("j1", "C", LIVRE, Date.parse("2026-06-30T22:30:00Z"));
ajoute.run("j1", "D", RECU, Date.parse("2026-03-10T12:00:00Z"));

const store = require("../src/suivi/store");
const { suivants } = require("../src/suivi/engine");

test("suite de numéros : les suivants, à longueur fixe, sans déborder", () => {
  assert.deepEqual(suivants("8R50386690036", 3), ["8R50386690037", "8R50386690038", "8R50386690039"]);
  assert.deepEqual(suivants("8R00000000009", 1), ["8R00000000010"]);
  assert.deepEqual(suivants("8R99999999998", 5), ["8R99999999999"]);
  assert.equal(suivants("8R50386690036", 999999).length, 300000);
  assert.deepEqual(suivants("8R50386690036", 0), []);
});

test("un libellé filtré par jour de Paris, sans mélanger « livré » et « réception confirmée »", () => {
  const nums = (o) => store.byLabel(LIVRE, o).rows.map((r) => r.tracking_number).sort();
  assert.deepEqual(nums({}), ["A", "B", "C"]);
  assert.deepEqual(nums({ du: "2026-03-10", au: "2026-03-10" }), ["A"]);
  assert.deepEqual(nums({ du: "2026-03-11", au: "2026-03-11" }), ["B"]);
  assert.deepEqual(nums({ du: "2026-07-01" }), ["C"]);
  assert.deepEqual(nums({ au: "2026-06-30" }), ["A", "B"]);
  assert.equal(store.byLabel(LIVRE, { du: "2026-03-11", au: "2026-03-11" }).total, 1);
  // une date invalide est ignoree
  assert.equal(store.byLabel(LIVRE, { du: "hier" }).total, 3);
  assert.deepEqual(store.byLabel(RECU).rows.map((r) => r.tracking_number), ["D"]);
});

test("le cache se refait quand la base change", () => {
  assert.equal(store.summary().find((m) => m.milestone === "delivered").count, 4);
  assert.equal(store.totalChecked(), 4);
  ajoute.run("j2", "E", LIVRE, Date.now());
  // une nouvelle actualisation d'un numero deja vu ne le compte pas deux fois
  ajoute.run("j2", "A", LIVRE, Date.now());
  assert.equal(store.summary().find((m) => m.milestone === "delivered").count, 5);
  assert.equal(store.labels().find((l) => l.label === LIVRE).count, 4);
  assert.equal(store.totalChecked(), 5);
});
