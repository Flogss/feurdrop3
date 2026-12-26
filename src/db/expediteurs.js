// Expediteurs : creation, tarifs, dettes, fusions.
const { db, transaction } = require("./connexion");
const { journalise, euroTexte, plurielJournal } = require("./journal");
const { arrondiCentimes, priceForType, DEFAULT_PRICE, DEFAULT_LIT_PRICE, DEFAULT_BJ_PRICE, DEFAULT_KG_PRICE } = require("./montants");
const { CARRIER_GROUP_SQL } = require("./sql");

const nomPropre = (name) => (name || "Inconnu").trim().slice(0, 120) || "Inconnu";

// L'expediteur d'un compte Telegram. Le premier nom vu est retenu avec son
// identifiant : un changement de pseudo ne cree plus un second expediteur au
// tarif par defaut, et une fusion faite sur le site vaut aussi pour la suite.
function expediteurTelegram(telegramId, nom) {
  const id = String(telegramId);
  const connu = db.prepare("SELECT sender_name FROM expediteurs_telegram WHERE telegram_id = ?").get(id);
  if (connu) return connu.sender_name;
  const clean = nomPropre(nom);
  db.prepare("INSERT INTO expediteurs_telegram (telegram_id, sender_name) VALUES (?, ?)").run(id, clean);
  return clean;
}

function getOrCreateSender(name) {
  const clean = nomPropre(name);
  const existing = db.prepare("SELECT * FROM senders WHERE name = ?").get(clean);
  if (existing) return existing;
  db.prepare("INSERT INTO senders (name, price, lit_price, bj_price) VALUES (?, ?, ?, ?)").run(
    clean,
    DEFAULT_PRICE,
    DEFAULT_LIT_PRICE,
    DEFAULT_BJ_PRICE
  );
  return db.prepare("SELECT * FROM senders WHERE name = ?").get(clean);
}

// Les colis en attente d'un expediteur, remis a ses tarifs : chaque type suit
// le sien, plus son poids au prix du kilo ; les prix fixes manuellement via
// /prix ne sont pas ecrases. Un special suit le tarif normal (montants.js) ;
// ses codes-barres (images gratuites) ne sont pas « pending » et restent a 0.
// Un poids deja paye garde le montant regle.
function appliqueTarifs(sender) {
  const applyTo = db.prepare(
    `UPDATE colis SET price = round(? + COALESCE(poids_paye, poids_g / 1000.0 * ?, 0), 2)
     WHERE status = 'pending' AND price_locked = 0 AND type = ? AND sender_name = ?`
  );
  for (const type of ["normal", "special", "lit", "bj"]) {
    applyTo.run(priceForType(sender, type), sender.kg_price, type, sender.name);
  }
}

function updateSenderPrices(id, { price, litPrice, bjPrice, kgPrice }) {
  const current = db.prepare("SELECT * FROM senders WHERE id = ?").get(id);
  if (!current) return null;

  const nextPrice = price === undefined ? current.price : arrondiCentimes(price);
  const nextLitPrice = litPrice === undefined ? current.lit_price : arrondiCentimes(litPrice);
  const nextBjPrice = bjPrice === undefined ? current.bj_price : arrondiCentimes(bjPrice);
  const nextKgPrice = kgPrice === undefined ? current.kg_price : arrondiCentimes(kgPrice);
  db.prepare("UPDATE senders SET price = ?, lit_price = ?, bj_price = ?, kg_price = ? WHERE id = ?").run(
    nextPrice,
    nextLitPrice,
    nextBjPrice,
    nextKgPrice,
    id
  );

  appliqueTarifs(db.prepare("SELECT * FROM senders WHERE id = ?").get(id));
  if (
    nextPrice !== current.price ||
    nextLitPrice !== current.lit_price ||
    nextBjPrice !== current.bj_price ||
    nextKgPrice !== current.kg_price
  ) {
    journalise("expediteur", `Tarifs de ${current.name}`, {
      detail: `${euroTexte(nextPrice)} · LIT ${euroTexte(nextLitPrice)} · BJ ${euroTexte(nextBjPrice)} · ${euroTexte(nextKgPrice)}/kg`,
    });
  }

  return db.prepare("SELECT * FROM senders WHERE id = ?").get(id);
}

// Ce qu'un colis doit encore : son prix, moins le poids deja paye a part.
const RESTE_DU_SQL = "price - COALESCE(poids_paye, 0)";

function getDebtsBySender() {
  return db
    .prepare(
      `SELECT sender_name, ROUND(SUM(${RESTE_DU_SQL}), 2) AS owed, COUNT(*) AS count
       FROM colis WHERE status = 'dropped' AND paid = 0
       GROUP BY sender_name HAVING owed > 0 ORDER BY owed DESC`
    )
    .all();
}

function markSenderPaid(senderName) {
  const du = db
    .prepare(`SELECT COUNT(*) AS c, ROUND(COALESCE(SUM(${RESTE_DU_SQL}), 0), 2) AS v FROM colis WHERE sender_name = ? AND status = 'dropped' AND paid = 0`)
    .get(senderName);
  if (du.c) journalise("paiement", "Paiement enregistré", { detail: `${senderName} · ${plurielJournal(du.c, "colis", "colis")}`, valeur: du.v, nombre: du.c });
  const info = db
    .prepare("UPDATE colis SET paid = 1, paid_at = datetime('now') WHERE sender_name = ? AND status = 'dropped' AND paid = 0")
    .run(senderName);
  return info.changes;
}

// Les colis avec un poids, pas encore payes en entier. `du` : ce que le poids
// ajoute au prix et qui reste a regler -- rien pour un prix fixe a la main
// (/prix), qui ne compte pas le poids.
// shortcut: calcule au prix du kilo actuel ; si ce prix change apres un drop, la part du poids affichee bouge (jamais le total du). Garder le supplement en base si ca gene.
function colisPeses() {
  return db
    .prepare(
      `SELECT c.id, c.sender_name, c.status, c.poids_g, c.poids_paye, ${CARRIER_GROUP_SQL} AS carrier,
              CASE WHEN c.price_locked = 1 OR c.poids_paye IS NOT NULL THEN 0
                   ELSE MIN(c.price, ROUND(c.poids_g / 1000.0 * COALESCE(s.kg_price, ?), 2)) END AS du
       FROM colis c LEFT JOIN senders s ON s.name = c.sender_name
       WHERE c.poids_g > 0 AND c.paid = 0 AND c.status IN ('pending', 'dropped') ORDER BY c.id`
    )
    .all(DEFAULT_KG_PRICE);
}

// Par expediteur : les poids a faire (colis en attente), ceux deja dropes mais
// pas payes, et le total a lui demander.
function getPoidsBySender() {
  const parNom = new Map();
  for (const c of colisPeses()) {
    const enAttente = c.status === "pending";
    if (!enAttente && !c.du) continue; // drope et regle : plus rien a montrer
    let e = parNom.get(c.sender_name);
    if (!e) parNom.set(c.sender_name, (e = { sender_name: c.sender_name, owed: 0, poids_g: 0, a_faire: [], dropes: { count: 0, poids_g: 0, owed: 0 } }));
    if (c.du) {
      e.owed = arrondiCentimes(e.owed + c.du);
      e.poids_g += c.poids_g;
    }
    if (enAttente) {
      e.a_faire.push({ poids_g: c.poids_g, carrier: c.carrier, owed: c.du, paye: c.poids_paye !== null });
    } else {
      e.dropes.count += 1;
      e.dropes.poids_g += c.poids_g;
      e.dropes.owed = arrondiCentimes(e.dropes.owed + c.du);
    }
  }
  return [...parNom.values()].sort((a, b) => b.owed - a.owed);
}

// L'expediteur a paye ses poids (a faire et deja dropes) : le montant est garde
// sur chaque colis et sort de sa dette ; le reste du prix reste du.
function markPoidsPaid(senderName) {
  const dus = colisPeses().filter((c) => c.sender_name === senderName && c.du > 0);
  if (!dus.length) return 0;
  return transaction(() => {
    const paye = db.prepare("UPDATE colis SET poids_paye = ? WHERE id = ?");
    for (const c of dus) paye.run(c.du, c.id);
    journalise("paiement", "Poids payés", {
      detail: `${senderName} · ${plurielJournal(dus.length, "colis", "colis")}`,
      valeur: arrondiCentimes(dus.reduce((s, c) => s + c.du, 0)),
      nombre: dus.length,
    });
    return dus.length;
  });
}

const MERGE_SAFETY_THRESHOLD = 0.25; // un expediteur au-dessus de 25% du CA ne peut pas etre fusionne

// Chiffre d'affaires total (colis drops) servant de reference pour le seuil
// de securite des fusions vers "Autre".
function getTotalRevenue() {
  return db.prepare("SELECT ROUND(COALESCE(SUM(price), 0), 2) AS t FROM colis WHERE status = 'dropped'").get().t;
}

// Liste des expediteurs (hors "Autre") avec leur part du CA total, et si oui
// ou non ils peuvent etre fusionnes dans "Autre" sans risque.
function getMergeCandidates() {
  const total = getTotalRevenue();
  // une seule lecture groupee plutot que deux sous-requetes par expediteur
  const rows = db
    .prepare(
      `SELECT s.id, s.name, COALESCE(t.ca, 0) AS ca, COALESCE(t.colisCount, 0) AS colisCount
       FROM senders s
       LEFT JOIN (
         SELECT sender_name,
                ROUND(SUM(CASE WHEN status = 'dropped' THEN price ELSE 0 END), 2) AS ca,
                COUNT(*) AS colisCount
         FROM colis GROUP BY sender_name
       ) t ON t.sender_name = s.name
       WHERE s.name != 'Autre' ORDER BY s.name ASC`
    )
    .all();
  return rows.map((r) => {
    const pct = total > 0 ? r.ca / total : 0;
    return { id: r.id, name: r.name, ca: r.ca, colisCount: r.colisCount, pct, mergeable: pct <= MERGE_SAFETY_THRESHOLD };
  });
}

// Fusionne les expediteurs donnes dans un expediteur generique "Autre",
// en ignorant silencieusement ceux qui depassent le seuil de securite (protection
// meme si la liste envoyee par le client est perimee). Tout ou rien : une
// erreur en cours de route laisse chaque expediteur comme il etait.
function mergeSendersIntoOther(senderIds) {
  return transaction(() => {
    const total = getTotalRevenue();
    const other = getOrCreateSender("Autre");
    let merged = 0;
    const noms = [];

    for (const id of senderIds) {
      const sender = db.prepare("SELECT * FROM senders WHERE id = ?").get(id);
      if (!sender || sender.name === "Autre") continue;
      const ca = db
        .prepare("SELECT ROUND(COALESCE(SUM(price), 0), 2) AS t FROM colis WHERE sender_name = ? AND status = 'dropped'")
        .get(sender.name).t;
      const pct = total > 0 ? ca / total : 0;
      if (pct > MERGE_SAFETY_THRESHOLD) continue;

      deplaceExpediteur(sender.name, other.name);
      db.prepare("DELETE FROM senders WHERE id = ?").run(sender.id);
      merged += 1;
      noms.push(sender.name);
    }
    if (merged) {
      journalise("expediteur", `${plurielJournal(merged, "expéditeur regroupé", "expéditeurs regroupés")} dans « Autre »`, {
        detail: noms.join(", ").slice(0, 200),
        nombre: merged,
      });
    }
    return merged;
  });
}

// Tout ce qui porte le nom d'un expediteur passe sous un autre nom : ses
// colis, et ses paires du topic special -- sans quoi un code-barre en attente
// de son PDF ne retrouverait plus son colis (l'appairage se fait par
// expediteur). Les numeros des paires sont uniques pour tous les expediteurs :
// les regrouper ne cree aucun doublon.
function deplaceExpediteur(source, cible) {
  const moved = db.prepare("UPDATE colis SET sender_name = ? WHERE sender_name = ?").run(cible, source).changes;
  db.prepare("UPDATE paires_special SET sender_name = ? WHERE sender_name = ?").run(cible, source);
  return moved;
}

// Fusionne un expediteur dans un autre (cas typique : la meme personne a
// recree un compte Telegram). Tous les colis - dropes comme en attente -
// passent sous le nom cible, puis l'expediteur source est supprime. Le seuil
// de securite de "Autre" ne s'applique pas ici : c'est un choix explicite et
// rien n'est perdu, tout est deplace vers un expediteur existant. Tout ou
// rien, comme ci-dessus.
function mergeSenderInto(sourceId, targetId) {
  return transaction(() => {
    const source = db.prepare("SELECT * FROM senders WHERE id = ?").get(sourceId);
    const target = db.prepare("SELECT * FROM senders WHERE id = ?").get(targetId);
    if (!source) throw new Error("Expéditeur source introuvable");
    if (!target) throw new Error("Expéditeur cible introuvable");
    if (source.id === target.id) throw new Error("Choisis deux expéditeurs différents");

    const moved = deplaceExpediteur(source.name, target.name);
    // ses prochains fichiers iront aussi a la cible, et ses colis en attente
    // passent au tarif de la cible
    db.prepare("UPDATE expediteurs_telegram SET sender_name = ? WHERE sender_name = ?").run(target.name, source.name);
    appliqueTarifs(target);
    db.prepare("DELETE FROM senders WHERE id = ?").run(source.id);
    journalise("expediteur", `${source.name} fusionné dans ${target.name}`, { detail: plurielJournal(moved, "colis déplacé", "colis déplacés"), nombre: moved });
    return { moved, source: source.name, target: target.name };
  });
}

module.exports = {
  expediteurTelegram,
  getOrCreateSender,
  updateSenderPrices,
  getDebtsBySender,
  markSenderPaid,
  getPoidsBySender,
  markPoidsPaid,
  MERGE_SAFETY_THRESHOLD,
  getTotalRevenue,
  getMergeCandidates,
  mergeSendersIntoOther,
  deplaceExpediteur,
  mergeSenderInto,
};
