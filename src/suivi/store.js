const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");
const { suiviDbPath } = require("./paths");
const { prepareEtat } = require("./schema");

// Lecture de la base du bot de suivi (projet suivi-colissimo). Ce module ne
// fait que LIRE (a part la mise a niveau du schema a l'ouverture) : le bot
// reste seul maitre de ses donnees.
//
// Un numero verifie plusieurs fois existe dans plusieurs jobs : l'historique
// (job_results) garde tout, la table numeros n'a que l'etat le plus recent de
// chacun. C'est elle que les ecrans lisent, voir schema.js.

const MILESTONE_FR = {
  pending: "En attente",
  info_received: "Pris en charge",
  in_transit: "En transit",
  out_for_delivery: "En cours de livraison",
  delivered: "Livré",
  final_other: "Clôturé (retour/échec)",
  expired: "Expiré (sans suite)",
  not_found: "Introuvable",
  unknown: "Inconnu",
};

const MILESTONE_ICON = {
  delivered: "✅",
  out_for_delivery: "🚚",
  in_transit: "📦",
  info_received: "📥",
  pending: "🕓",
  final_other: "↩️",
  expired: "⌛",
  not_found: "❓",
  unknown: "❔",
};

// Le bot ecrit ici, nous lisons ici : une seule verite, voir paths.js.
function candidatePaths() {
  return [suiviDbPath()];
}

let db = null;
let dbPath = null;
let openError = null;

function open() {
  if (db) return db;
  for (const candidate of candidatePaths()) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const ecriture = new DatabaseSync(candidate);
      try {
        prepareEtat(ecriture);
      } finally {
        ecriture.close();
      }
      // readonly : le bot ecrit, nous seulement lisons
      db = new DatabaseSync(candidate, { readOnly: true });
      dbPath = candidate;
      openError = null;
      return db;
    } catch (err) {
      openError = `${candidate} : ${err.message}`;
    }
  }
  if (!openError) openError = "base du bot de suivi introuvable";
  return null;
}

function isReady() {
  return Boolean(open());
}

function status() {
  const ready = isReady();
  if (!ready) {
    return { ready: false, path: null, reason: openError, tried: candidatePaths() };
  }
  const counts = db
    .prepare(
      // rowid : compter 1,7 million de lignes pour un ordre de grandeur ne vaut
      // pas de figer le serveur
      `SELECT (SELECT COUNT(*) FROM jobs) AS jobs,
              (SELECT COALESCE(MAX(rowid), 0) FROM job_results) AS results`
    )
    .get();
  return { ready: true, path: dbPath, ...counts, numbers: totalChecked() };
}

// Un regroupement sur toute la table, garde tant que la base n'a pas change
// (data_version avance a chaque ecriture faite par une autre connexion).
let garde = { version: null };

function retenu(nom, calcule) {
  const { data_version: version } = db.prepare("PRAGMA data_version").get();
  if (version !== garde.version) garde = { version };
  return (garde[nom] ??= calcule());
}

function decorate(row) {
  return {
    ...row,
    milestoneLabel: MILESTONE_FR[row.milestone] || row.milestone,
    icon: MILESTONE_ICON[row.milestone] || "❔",
  };
}

// Ces trois comptes ne lisent que des colonnes presentes dans les index : une
// seule autre colonne (rank...) faisait relire la table ligne par ligne, soit
// 3 s pendant lesquelles tout le site etait fige.

// Les libelles de derniere actualisation, du plus recemment vu au plus ancien,
// avec le statut de leur actualisation la plus recente.
function labels() {
  if (!isReady()) return [];
  return retenu("labels", () => db
    .prepare(
      `SELECT g.label, g.count, n.rank, g.last_ts, n.last_event_at, n.milestone
       FROM (SELECT last_label AS label, COUNT(*) AS count, COALESCE(MAX(event_ts), 0) AS last_ts
             FROM numeros GROUP BY last_label) g
       JOIN numeros n ON n.tracking_number =
         (SELECT tracking_number FROM numeros WHERE last_label IS g.label ORDER BY event_ts DESC LIMIT 1)
       ORDER BY g.last_ts DESC`
    )
    .all()
    .map(decorate));
}

// Le rang ne depend que du statut : une seule ligne suffit a le connaitre.
const RANG_SQL = "(SELECT rank FROM numeros WHERE milestone = g.milestone LIMIT 1) AS rank";

// Repartition par categorie de statut.
function summary() {
  if (!isReady()) return [];
  return retenu("summary", () => db
    .prepare(
      `SELECT g.*, ${RANG_SQL}
       FROM (SELECT milestone, COUNT(*) AS count, MAX(event_ts) AS last_ts FROM numeros GROUP BY milestone) g
       ORDER BY rank`
    )
    .all()
    .map(decorate));
}

const JOUR_MS = 24 * 3600 * 1000;

// Les dates inconnues passent toujours a la fin ; le numero departage, sinon
// deux pages successives pourraient se recouvrir. (En DESC, SQLite met deja
// les NULL a la fin, et peut suivre l'index.)
const TRIS = {
  recent: "event_ts DESC, tracking_number DESC",
  ancien: "event_ts IS NULL, event_ts, tracking_number",
  depot_recent: "depot_ts DESC, tracking_number DESC",
  depot_ancien: "depot_ts IS NULL, depot_ts, tracking_number",
};

// Les numeros d'un statut ou d'un libelle. `jours` : sans nouvelle actualisation
// depuis au moins ce nombre de jours. sansDepot : combien n'ont pas de date de
// depot connue, pour le dire quand on trie dessus (0 sinon).
function liste({ statut, label = null, jours = 0, tri = "recent", limit = 200, offset = 0 } = {}) {
  if (!isReady()) return { rows: [], total: 0, sansDepot: 0 };
  let where = statut ? "milestone = ?" : "last_label IS ?";
  const args = [statut || label];
  if (jours > 0) {
    where += " AND event_ts <= ?";
    args.push(Date.now() - jours * JOUR_MS);
  }
  const ordre = Object.hasOwn(TRIS, tri) ? TRIS[tri] : TRIS.recent;

  const manque = ordre.startsWith("depot") ? "COUNT(*) - COUNT(depot_ts)" : "0";

  const { total, sansDepot } = db.prepare(`SELECT COUNT(*) AS total, ${manque} AS sansDepot FROM numeros WHERE ${where}`).get(...args);
  const rows = db
    .prepare(
      `SELECT tracking_number, milestone, last_label, last_event_at, event_ts, delivery_date, depot_label, depot_at
       FROM numeros WHERE ${where}
       ORDER BY ${ordre}
       LIMIT ? OFFSET ?`
    )
    .all(...args, limit, offset);

  return { total, sansDepot, rows: rows.map(decorate) };
}

// Categories qu'il vaut la peine de reinterroger : un colis livre ou clos ne
// bougera plus, le redemander gaspille le quota.
const RECHECKABLE = ["pending", "info_received", "in_transit", "out_for_delivery"];

// Un suivi sans nouvel evenement depuis une semaine ne bougera sans doute plus :
// on ne le redemande que si on le demande expres (tout). Sans date d'evenement,
// on ne sait pas : il reste.
const FIGE_MS = 7 * JOUR_MS;
const PAS_FIGE = "(event_ts IS NULL OR event_ts >= ?)";

// Combien de numeros sont reinterrogeables, par categorie : count sans les
// immobiles, tous avec.
function recheckable() {
  if (!isReady()) return [];
  const marks = RECHECKABLE.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT g.*, ${RANG_SQL}
       FROM (SELECT milestone, SUM(${PAS_FIGE}) AS count, COUNT(*) AS tous
             FROM numeros WHERE milestone IN (${marks}) GROUP BY milestone) g
       ORDER BY rank`
    )
    .all(Date.now() - FIGE_MS, ...RECHECKABLE)
    .map(decorate);
}

// Les numeros eux-memes, pour une ou plusieurs categories. Les moins recemment
// verifies d'abord : relancer un passage interrompu (arret, redemarrage) reprend
// la ou il en etait.
function numbersToRecheck(milestones, { tout = false } = {}) {
  if (!isReady()) return [];
  const wanted = (milestones || []).filter((m) => RECHECKABLE.includes(m));
  if (wanted.length === 0) return [];
  const marks = wanted.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT tracking_number FROM numeros
       WHERE milestone IN (${marks}) ${tout ? "" : `AND ${PAS_FIGE}`}
       ORDER BY verifie_ts, event_ts`
    )
    .all(...wanted, ...(tout ? [] : [Date.now() - FIGE_MS]))
    .map((r) => r.tracking_number);
}

// Total de numeros distincts deja verifies, toutes verifications confondues.
function totalChecked() {
  if (!isReady()) return 0;
  return db.prepare("SELECT n FROM suivi_total").get().n;
}

// Recherche d'un numero precis, avec tout son historique de verifications.
function search(query) {
  if (!isReady()) return [];
  const clean = String(query || "").replace(/\s+/g, "").toUpperCase();
  if (clean.length < 4) return [];
  return db
    .prepare(
      `SELECT r.tracking_number, r.milestone, r.last_label, r.last_event_at, r.event_ts,
              r.found, r.job_id, j.file_name, j.started_at
       FROM job_results r LEFT JOIN jobs j ON j.id = r.job_id
       WHERE r.tracking_number LIKE ?
       ORDER BY COALESCE(r.event_ts, 0) DESC LIMIT 50`
    )
    .all(`%${clean}%`)
    .map(decorate);
}

// Les verifications en cours, avec de quoi afficher une progression honnete
// (rien n'est extrapole, tout vient du bot).
function jobs() {
  if (!isReady()) return [];
  return db
    .prepare(
      `SELECT j.*,
              (SELECT COUNT(*) FROM job_results r WHERE r.job_id = j.id AND r.found = 1) AS found,
              (SELECT COUNT(*) FROM job_results r WHERE r.job_id = j.id AND r.found = 0) AS missing
       FROM jobs j WHERE j.state = 'running'
       ORDER BY j.started_at DESC`
    )
    .all()
    .map((job) => {
      const started = Date.parse(job.started_at);
      const finished = job.finished_at ? Date.parse(job.finished_at) : Date.now();
      const elapsed = Math.max(0, Math.round((finished - started) / 1000));
      const rate = elapsed > 0 ? job.checked / elapsed : 0;
      const left = Math.max(0, job.total - job.checked);
      return {
        ...job,
        running: job.state === "running",
        percent: job.total > 0 ? Math.round((job.checked / job.total) * 100) : 0,
        elapsed,
        rate: Math.round(rate * 10) / 10,
        // estimation affichee seulement si elle repose sur un debit mesure
        eta: job.state === "running" && rate > 0 ? Math.round(left / rate) : null,
      };
    });
}

module.exports = {
  status,
  labels,
  summary,
  liste,
  search,
  jobs,
  recheckable,
  numbersToRecheck,
  totalChecked,
  RECHECKABLE,
  MILESTONE_FR,
  MILESTONE_ICON,
};
