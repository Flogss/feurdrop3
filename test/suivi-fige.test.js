const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

test("revérification : un suivi immobile depuis 7 jours ou plus n'est plus redemandé", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suivi-fige-"));
  process.env.SUIVI_DB_PATH = path.join(dir, "suivi.db");
  const w = new DatabaseSync(process.env.SUIVI_DB_PATH);
  w.exec(`CREATE TABLE job_results (job_id TEXT, tracking_number TEXT, milestone TEXT, rank INTEGER,
    found INTEGER DEFAULT 1, last_label TEXT, last_event_at TEXT, event_ts INTEGER, delivery_date TEXT);
    CREATE TABLE jobs (id TEXT, checked INTEGER DEFAULT 0)`);
  const jour = 24 * 3600 * 1000;
  const ajoute = w.prepare("INSERT INTO job_results (job_id, tracking_number, milestone, rank, event_ts) VALUES (?, ?, 'in_transit', 3, ?)");
  ajoute.run("j1", "RECENT", Date.now() - 2 * jour);
  ajoute.run("j1", "FIGE", Date.now() - 8 * jour);
  ajoute.run("j1", "SANSDATE", null);
  // un vieux job ne compte pas : seule la derniere actualisation decide
  ajoute.run("j0", "REPARTI", Date.now() - 30 * jour);
  ajoute.run("j1", "REPARTI", Date.now() - 1 * jour);
  w.close();

  const store = require("../src/suivi/store");
  assert.deepEqual(store.numbersToRecheck(["in_transit"]).sort(), ["RECENT", "REPARTI", "SANSDATE"]);
  assert.equal(store.recheckable().find((m) => m.milestone === "in_transit").count, 3);
});
