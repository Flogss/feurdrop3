// Migrations versionnees : une base neuve, une base ancienne (schema d'avant
// les colonnes ajoutees au fil du temps), une migration qui echoue.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { appliqueMigrations, VERSION_SCHEMA, versionDe } = require("../src/db/migrations");
const { enregistreFonctionsSql } = require("../src/dates");

const silencieux = { log() {}, warn() {} };
const colonnes = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

function baseTemporaire() {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "drop-migr-"));
  const db = new DatabaseSync(path.join(dossier, "drop.db"));
  enregistreFonctionsSql(db);
  return db;
}

test("base neuve : toutes les migrations, puis plus rien a faire", () => {
  const db = baseTemporaire();
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux }), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(versionDe(db), VERSION_SCHEMA);
  for (const c of ["type", "file_id", "printed_at", "note", "source_message_id", "price_locked"]) {
    assert.ok(colonnes(db, "colis").includes(c), c);
  }
  assert.ok(colonnes(db, "senders").includes("portail_jeton"));
  assert.ok(colonnes(db, "push_subscriptions").includes("seen_at"));
  for (const t of ["arrivees", "journal", "paires_special", "tours", "carrier_rules"]) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t), t);
  }
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux }), []);
});

test("base ancienne : les donnees restent, les colonnes manquantes arrivent", () => {
  const db = baseTemporaire();
  // le schema des toutes premieres versions
  db.exec(`
    CREATE TABLE senders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, price REAL NOT NULL DEFAULT 4,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE colis (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_name TEXT NOT NULL, price REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), dropped_at TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), last_seen_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO senders (name, price) VALUES ('Alice', 4.5);
    INSERT INTO colis (sender_name, price, status, created_at, dropped_at) VALUES ('Alice', 4.5, 'dropped', datetime('now', '-2 days'), datetime('now', '-1 days'));
    INSERT INTO colis (sender_name, price) VALUES ('Alice', 4.5);
    INSERT INTO settings (key, value) VALUES ('stock', '12'), ('push_seen_at', '2026-01-01 10:00:00');
    INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES ('https://push/1', 'p', 'a');
  `);
  appliqueMigrations(db, { journal: silencieux });

  assert.equal(versionDe(db), VERSION_SCHEMA);
  const lignes = db.prepare("SELECT sender_name, price, status, type, paid FROM colis ORDER BY id").all();
  assert.deepEqual(
    lignes.map((l) => ({ ...l })),
    [
      { sender_name: "Alice", price: 4.5, status: "dropped", type: "normal", paid: 0 },
      { sender_name: "Alice", price: 4.5, status: "pending", type: "normal", paid: 0 },
    ]
  );
  assert.equal(db.prepare("SELECT lit_price FROM senders").get().lit_price, 5.5);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'stock'").get().value, "12");
  // le "vu le" commun passe a chaque appareil
  assert.equal(db.prepare("SELECT seen_at FROM push_subscriptions").get().seen_at, "2026-01-01 10:00:00");
  // le journal repart des 30 derniers jours
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM journal").get().n >= 2);
});

test("une migration qui echoue ne laisse rien a moitie fait", () => {
  const db = baseTemporaire();
  appliqueMigrations(db, { journal: silencieux });
  const essai = [
    {
      version: VERSION_SCHEMA + 1,
      nom: "essai",
      applique(base) {
        base.exec("ALTER TABLE colis ADD COLUMN essai TEXT");
        throw new Error("panne au milieu");
      },
    },
  ];
  assert.throws(
    () => appliqueMigrations(db, { journal: silencieux, migrations: essai, jusqua: VERSION_SCHEMA + 1 }),
    new RegExp(`migration ${VERSION_SCHEMA + 1} \\(essai\\) impossible : panne au milieu`)
  );
  assert.equal(versionDe(db), VERSION_SCHEMA);
  assert.ok(!colonnes(db, "colis").includes("essai"));
});

test("ouvrir la base par le module : migrations appliquees, rien au simple chargement", () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "drop-ouvre-"));
  const chemin = path.join(dossier, "drop.db");
  process.env.DB_PATH = chemin;
  const base = require("../src/db");
  assert.equal(fs.existsSync(chemin), false, "charger le module n'ouvre rien");
  base.ouvreBase();
  assert.equal(fs.existsSync(chemin), true);
  assert.equal(base.db.prepare("PRAGMA user_version").get().user_version, VERSION_SCHEMA);
  base.fermeBase();
});

test("base existante a migrer : copie verifiee d'abord, a cote de la base", () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "drop-sauve-"));
  const chemin = path.join(dossier, "drop.db");
  const ancienne = new DatabaseSync(chemin);
  ancienne.exec(`
    CREATE TABLE senders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, price REAL NOT NULL DEFAULT 4,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE colis (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_name TEXT NOT NULL, price REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), dropped_at TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO colis (sender_name, price) VALUES ('Alice', 4), ('Bob', 5.5);
  `);
  ancienne.close();

  process.env.DB_PATH = chemin;
  const base = require("../src/db");
  base.fermeBase();
  base.ouvreBase();
  const copies = fs.readdirSync(path.join(dossier, "sauvegardes"));
  assert.equal(copies.length, 1);
  assert.match(copies[0], /^drop-avant-migration-v0-.*\.db$/);
  const copie = new DatabaseSync(path.join(dossier, "sauvegardes", copies[0]), { readOnly: true });
  assert.equal(copie.prepare("SELECT COUNT(*) AS n FROM colis").get().n, 2);
  assert.equal(copie.prepare("PRAGMA user_version").get().user_version, 0, "la copie est l'etat d'AVANT");
  copie.close();
  assert.equal(base.db.prepare("PRAGMA user_version").get().user_version, VERSION_SCHEMA);

  // rouverte a jour : plus de copie
  base.fermeBase();
  base.ouvreBase();
  assert.equal(fs.readdirSync(path.join(dossier, "sauvegardes")).length, 1);
  base.fermeBase();
});

test("v9 : la lecture automatique de Mondial Relay est rallumee, les autres interrupteurs restent", () => {
  const db = baseTemporaire();
  appliqueMigrations(db, { journal: silencieux, jusqua: 8 });
  db.prepare("INSERT INTO settings (key, value) VALUES ('controle_lecture_coupee', 'MR,DHL')").run();
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux, jusqua: 9 }), [9]);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'controle_lecture_coupee'").get().value, "DHL");
});

test("v10 : poids et prix du kilo ajoutes, rien de ce qui existe ne change", () => {
  const db = baseTemporaire();
  appliqueMigrations(db, { journal: silencieux, jusqua: 9 });
  db.prepare("INSERT INTO senders (name, price, lit_price, bj_price) VALUES ('Alice', 4.5, 6, 4.5)").run();
  db.prepare("INSERT INTO colis (sender_name, type, price, status) VALUES ('Alice', 'normal', 4.5, 'pending')").run();
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux, jusqua: 10 }), [10]);
  const colis = db.prepare("SELECT * FROM colis").get();
  assert.equal(colis.price, 4.5);
  assert.equal(colis.poids_g, null);
  const alice = db.prepare("SELECT * FROM senders").get();
  assert.deepEqual([alice.price, alice.lit_price, alice.bj_price, alice.kg_price], [4.5, 6, 4.5, 1]);
});

test("v12 : redrop et suivi garde ajoutes, rien de ce qui existe ne change ; Mondial Relay relu de nouveau", () => {
  const db = baseTemporaire();
  appliqueMigrations(db, { journal: silencieux, jusqua: 11 });
  db.prepare("INSERT INTO colis (sender_name, type, price, status) VALUES ('Alice', 'normal', 4.5, 'dropped')").run();
  db.prepare("INSERT INTO controle_suivis (numero, transporteur, methode, statut) VALUES ('4278870015', 'MR', 'manuel', 'non_confirme')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('controle_lecture_coupee', 'GLS,MR')").run();
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux, jusqua: 12 }), [12]);
  const colis = db.prepare("SELECT * FROM colis").get();
  assert.deepEqual([colis.price, colis.status, colis.redrop_de], [4.5, "dropped", null]);
  const s = db.prepare("SELECT * FROM controle_suivis").get();
  assert.deepEqual([s.statut, s.garde_le], ["non_confirme", null]);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'controle_lecture_coupee'").get().value, "GLS");
});

test("v13 : les sessions existantes restent ouvertes ; parent_id ajoute, vide", () => {
  const db = baseTemporaire();
  appliqueMigrations(db, { journal: silencieux, jusqua: 12 });
  db.prepare("INSERT INTO sessions (id, type, appareil, cree_le, expire_le, vu_le, mdp) VALUES ('s1', 'app', 'Mac', 1, 2, 1, 'v')").run();
  assert.deepEqual(appliqueMigrations(db, { journal: silencieux, jusqua: 13 }), [13]);
  const s = db.prepare("SELECT * FROM sessions").get();
  assert.deepEqual([s.id, s.type, s.revoque_le, s.parent_id], ["s1", "app", null, null]);
});
