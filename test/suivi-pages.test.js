const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suivi-pages-"));
process.env.SUIVI_DB_PATH = path.join(dir, "suivi.db");

const JOUR = 24 * 3600 * 1000;
const ilYA = (jours) => new Date(Date.now() - jours * JOUR).toISOString();
const ANNONCE = "Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.";
const DEPOT = "Votre colis a été déposé dans un point postal.";
const TRANSIT = "Votre colis est en transit sur nos plateformes logistiques.";
const LIVRE = "Votre colis est livré.";

// une base d'avant la table numeros : seulement l'historique
const ancienne = new DatabaseSync(process.env.SUIVI_DB_PATH);
ancienne.exec(`CREATE TABLE jobs (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, message_id INTEGER, file_name TEXT,
    total INTEGER DEFAULT 0, invalid_count INTEGER DEFAULT 0, duplicates INTEGER DEFAULT 0, invalid_sample TEXT,
    checked INTEGER DEFAULT 0, errors INTEGER DEFAULT 0, state TEXT DEFAULT 'running', started_at TEXT NOT NULL,
    finished_at TEXT, error_message TEXT);
  CREATE TABLE job_results (job_id TEXT NOT NULL, tracking_number TEXT NOT NULL, milestone TEXT NOT NULL, rank INTEGER NOT NULL,
    found INTEGER NOT NULL DEFAULT 1, last_label TEXT, last_event_at TEXT, event_ts INTEGER, delivery_date TEXT,
    PRIMARY KEY (job_id, tracking_number));
  INSERT INTO jobs (id, chat_id, started_at) VALUES ('coupe', 'x', '2026-01-01T00:00:00Z')`);
const vieux = ancienne.prepare(
  "INSERT INTO job_results (job_id, tracking_number, milestone, rank, found, last_label, last_event_at, event_ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
);
const ligne = (job, n, etape, rang, label, date) => vieux.run(job, n, etape, rang, etape === "not_found" ? 0 : 1, label, date, date && Date.parse(date));
ligne("j0", "A", "info_received", 4, DEPOT, ilYA(20));
ligne("j1", "A", "in_transit", 3, TRANSIT, ilYA(12));
ligne("j1", "B", "in_transit", 3, TRANSIT, ilYA(2));
ligne("j1", "C", "not_found", 90, null, null);
ligne("j1", "SANSDATE", "in_transit", 3, null, null);
ancienne.close();

const store = require("../src/suivi/store");
const { suivants } = require("../src/suivi/engine");
const nums = (o) => store.liste(o).rows.map((r) => r.tracking_number);
const ecrivain = import("../src/suivi/bot/jobs.js").then(({ JobStore }) => new JobStore(process.env.SUIVI_DB_PATH));
const interprete = import("../src/suivi/bot/status.js").then((m) => m.interpret);

test("suite de numéros : les suivants, à longueur fixe, sans déborder", () => {
  assert.deepEqual(suivants("8R50386690036", 3), ["8R50386690037", "8R50386690038", "8R50386690039"]);
  assert.deepEqual(suivants("8R00000000009", 1), ["8R00000000010"]);
  assert.deepEqual(suivants("8R99999999998", 5), ["8R99999999999"]);
  assert.equal(suivants("8R50386690036", 999999).length, 300000);
  assert.deepEqual(suivants("8R50386690036", 0), []);
});

test("une ancienne base est reprise : dernier statut, dépôt retrouvé, total", () => {
  assert.equal(store.totalChecked(), 4);
  assert.deepEqual(store.summary().map((m) => [m.milestone, m.count]), [["in_transit", 3]]);
  // du plus recemment vu au plus ancien ; les numeros sans libelle ni date en dernier
  assert.deepEqual(store.labels().map((l) => [l.label, l.count, l.milestone, l.last_ts > 0]), [[TRANSIT, 2, "in_transit", true], [null, 1, "in_transit", false]]);
  const a = store.liste({ statut: "in_transit" }).rows.find((r) => r.tracking_number === "A");
  assert.equal(a.last_label, TRANSIT);
  assert.equal(a.depot_label, DEPOT);
  assert.deepEqual(nums({ label: null }), ["SANSDATE"]);
});

test("la 2e actualisation : la première qui n'est pas l'annonce", async () => {
  const interpret = await interprete;
  const event = [
    { date: ilYA(1), code: "ET1", label: TRANSIT },
    { date: ilYA(5), code: "PC1", label: DEPOT },
    { date: ilYA(9), code: "DR1", label: ANNONCE },
  ];
  assert.equal(interpret({ event }).depotLabel, DEPOT);
  assert.equal(interpret({ event }).lastLabel, TRANSIT);
  assert.equal(interpret({ event: event.slice(2) }).depotAt, null);
});

test("filtre « pas actualisé depuis » et tri par dépôt, ensemble", async () => {
  const w = await ecrivain;
  const pose = (n, dernier, depot) =>
    w.addResult("j2", n, { found: true, milestone: "out_for_delivery", lastLabel: TRANSIT, lastEventAt: ilYA(dernier), depotLabel: DEPOT, depotAt: depot && ilYA(depot) });
  pose("V", 11, 15);
  pose("W", 13, 14);
  pose("X", 3, 30);
  pose("Y", 15, null);
  const statut = "out_for_delivery";
  assert.deepEqual(nums({ statut }), ["X", "V", "W", "Y"]);
  assert.deepEqual(nums({ statut, tri: "ancien" }), ["Y", "W", "V", "X"]);
  assert.deepEqual(nums({ statut, jours: 10, tri: "depot_recent" }), ["W", "V", "Y"]);
  assert.deepEqual(nums({ statut, jours: 10, tri: "depot_ancien" }), ["V", "W", "Y"]);
  assert.deepEqual(nums({ statut, jours: 10, tri: "depot_ancien", limit: 1, offset: 1 }), ["W"]);
  assert.equal(store.liste({ statut, jours: 10 }).total, 3);
  assert.equal(store.liste({ statut, jours: 10, tri: "depot_recent" }).sansDepot, 1);
  // un tri inconnu ne casse rien et n'atteint pas la requete
  assert.deepEqual(nums({ statut, tri: "constructor; DROP" }), ["X", "V", "W", "Y"]);
});

test("une nouvelle vérification met l'état à jour, sans compter deux fois ni perdre le dépôt", async () => {
  const w = await ecrivain;
  const total = store.totalChecked();
  w.addResult("j3", "A", { found: true, milestone: "delivered", lastLabel: LIVRE, lastEventAt: ilYA(0) });
  w.addResult("j3", "NOUVEAU", { found: false });
  assert.equal(store.totalChecked(), total + 1);
  // les regroupements gardes en memoire suivent, dans l'ordre des statuts
  assert.deepEqual(store.summary().map((m) => [m.milestone, m.count]), [["delivered", 1], ["out_for_delivery", 4], ["in_transit", 2]]);
  // un libelle montre le statut de sa ligne la plus recente (B), pas d'une autre
  assert.deepEqual(store.labels().map((l) => [l.label, l.count, l.milestone]), [[LIVRE, 1, "delivered"], [TRANSIT, 5, "in_transit"], [null, 1, "in_transit"]]);
  const [a] = store.liste({ label: LIVRE }).rows;
  assert.equal(a.tracking_number, "A");
  assert.equal(a.depot_label, DEPOT);
  // ni une erreur reseau, ni une actualisation plus ancienne n'effacent ce qu'on sait
  w.addResult("j4", "A", { found: false, lastLabel: "Erreur : réseau" });
  w.addResult("j5", "A", { found: true, milestone: "in_transit", lastLabel: TRANSIT, lastEventAt: ilYA(3) });
  assert.deepEqual(nums({ statut: "delivered" }), ["A"]);
});

test("revérifier : les récents, ou tous même immobiles depuis une semaine", async () => {
  const w = await ecrivain;
  w.addResult("j6", "FIGE", { found: true, milestone: "in_transit", lastLabel: TRANSIT, lastEventAt: ilYA(8) });
  assert.deepEqual(store.numbersToRecheck(["in_transit"]).sort(), ["B", "SANSDATE"]);
  // FIGE vient d'etre verifie : il passe apres ceux qui ne l'ont pas ete
  const tous = store.numbersToRecheck(["in_transit"], { tout: true });
  assert.deepEqual([...tous].sort(), ["B", "FIGE", "SANSDATE"]);
  assert.equal(tous.at(-1), "FIGE");
  const r = store.recheckable().find((m) => m.milestone === "in_transit");
  assert.deepEqual([r.count, r.tous], [2, 3]);
  assert.deepEqual(store.numbersToRecheck(["delivered"], { tout: true }), []);
});

test("une vérification coupée par un redémarrage n'est plus « en cours »", async () => {
  const w = await ecrivain;
  assert.equal(store.jobs().length, 1);
  w.fermeOrphelins();
  assert.equal(store.jobs().length, 0);
});
