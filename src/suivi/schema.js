// L'etat courant de chaque numero, a cote de l'historique (job_results).
//
// Le site relisait tout l'historique (1,7 million de lignes) pour retrouver le
// dernier statut de chacun : 2,6 s pendant lesquelles tout le serveur etait
// fige. Le bot tient maintenant cet etat a jour a chaque resultat.
//   numeros : les colis trouves, avec leur derniere actualisation et leur depot
//   vus     : tout numero deja verifie, trouve ou non (compte dans suivi_total)
const TABLES = `
CREATE TABLE numeros (
  tracking_number TEXT PRIMARY KEY,
  milestone       TEXT NOT NULL,
  rank            INTEGER NOT NULL,
  last_label      TEXT,
  last_event_at   TEXT,
  event_ts        INTEGER,
  delivery_date   TEXT,
  depot_label     TEXT,
  depot_at        TEXT,
  depot_ts        INTEGER,
  verifie_ts      INTEGER
) WITHOUT ROWID;
CREATE TABLE vus (tracking_number TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE suivi_total (n INTEGER NOT NULL);
`;

// L'historique ne gardait que la derniere actualisation : le depot n'y est
// connu que si une verification est tombee pile a ce moment-la. Les autres se
// remplissent a la prochaine verification.
const REPRISE = `
INSERT INTO numeros
  WITH latest AS (
    SELECT tracking_number, milestone, rank, last_label, last_event_at, event_ts, delivery_date,
           ROW_NUMBER() OVER (
             PARTITION BY tracking_number ORDER BY COALESCE(event_ts, 0) DESC, rowid DESC
           ) AS rn
    FROM job_results WHERE found = 1
  ), depots AS (
    SELECT tracking_number, last_label, last_event_at, MIN(event_ts) AS ts
    FROM job_results
    WHERE found = 1 AND event_ts IS NOT NULL
      AND last_label LIKE 'Votre colis a été déposé dans un point postal%'
    GROUP BY tracking_number
  )
  SELECT l.tracking_number, l.milestone, l.rank, l.last_label, l.last_event_at, l.event_ts, l.delivery_date,
         d.last_label, d.last_event_at, d.ts, NULL
  FROM latest l LEFT JOIN depots d ON d.tracking_number = l.tracking_number
  WHERE l.rn = 1;
INSERT INTO vus SELECT DISTINCT tracking_number FROM job_results;
INSERT INTO suivi_total SELECT COUNT(*) FROM vus;
CREATE INDEX numeros_statut ON numeros(milestone, event_ts);
CREATE INDEX numeros_libelle ON numeros(last_label, event_ts);
`;

const aLaTable = (db, nom) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nom));

// Une seule fois par base ; tout ou rien.
function prepareEtat(db) {
  if (aLaTable(db, "numeros") || !aLaTable(db, "job_results")) return;
  const debut = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(TABLES);
    db.exec(REPRISE);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  const n = db.prepare("SELECT COUNT(*) AS n FROM numeros").get().n;
  if (n > 0) console.log(`[suivi] etat courant de ${n} numeros construit en ${Date.now() - debut} ms`);
}

module.exports = { prepareEtat };
