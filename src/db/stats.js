// Statistiques de revenus : series par jour, par semaine et par mois (jours de
// Paris).
const { db } = require("./connexion");
const { arrondiCentimes } = require("./montants");
const { jourParis, aujourdhuiParis, ajouteJours, jourDeLaSemaine, lundiDe } = require("../dates");

// Les gains de chaque jour de travail, du plus ancien au plus recent (un drop
// du dimanche compte le lundi, comme BUSINESS_DAY_SQL). SQLite regroupe par
// heure et le jour de Paris se cherche une fois par heure : en le demandant
// pour chaque colis, chaque graphique etait un des appels les plus lents.
function gainsParJour() {
  const jours = new Map();
  const heures = db
    .prepare(
      `SELECT MIN(dropped_at) AS quand, SUM(price) AS value, COUNT(*) AS count
       FROM colis WHERE status = 'dropped' GROUP BY substr(dropped_at, 1, 13) ORDER BY quand`
    )
    .all();
  for (const h of heures) {
    const jour = jourParis(h.quand);
    if (!jour) continue; // date absente ou illisible
    ajoute(jours, jourDeLaSemaine(jour) === 0 ? ajouteJours(jour, 1) : jour, h);
  }
  return jours;
}

function ajoute(totaux, cle, { value, count }) {
  const deja = totaux.get(cle) || { value: 0, count: 0 };
  totaux.set(cle, { value: arrondiCentimes(deja.value + (value || 0)), count: deja.count + count });
}

const RIEN = { value: 0, count: 0 };

// Le premier jour a afficher : celui du premier colis drope, ou aujourd'hui.
const debutDe = (gains, today) => [today, ...gains.keys()].reduce((a, b) => (b < a ? b : a));

// Serie continue jour par jour (dimanche exclu) depuis le tout premier colis
// drope jusqu'a aujourd'hui, pour un scroll/swipe libre cote client (pas de
// pagination par semaine).
function getDailySeries() {
  const gains = gainsParJour();
  const today = aujourdhuiParis();
  const cles = [];
  for (let d = debutDe(gains, today); d <= today; d = ajouteJours(d, 1)) {
    if (jourDeLaSemaine(d) !== 0) cles.push(d);
  }
  // ~ un peu plus d'un an, garde-fou
  return { days: cles.slice(-420).map((date) => ({ date, ...(gains.get(date) || RIEN) })) };
}

// Serie continue semaine par semaine (lundi -> samedi) depuis la semaine du
// premier colis drope jusqu'a la semaine en cours.
function getWeeklySeries() {
  const gains = gainsParJour();
  const today = aujourdhuiParis();
  const parSemaine = new Map();
  for (const [jour, g] of gains) ajoute(parSemaine, lundiDe(jour), g);
  const lundis = [];
  for (let l = lundiDe(debutDe(gains, today)); l <= lundiDe(today); l = ajouteJours(l, 7)) lundis.push(l);
  // 2 ans, garde-fou
  return { weeks: lundis.slice(-104).map((start) => ({ start, end: ajouteJours(start, 5), ...(parSemaine.get(start) || RIEN) })) };
}

// « 2026-10 » -> « 2026-11 »
function moisSuivant(mois) {
  const [a, m] = mois.split("-").map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
}

// Serie continue mois par mois depuis le mois du premier colis drope jusqu'au
// mois en cours (jours ouvres comme les autres series : un drop du dimanche
// compte le lundi).
function getMonthlySeries() {
  const gains = gainsParJour();
  const today = aujourdhuiParis();
  const parMois = new Map();
  for (const [jour, g] of gains) ajoute(parMois, jour.slice(0, 7), g);
  const mois = [];
  for (let m = debutDe(gains, today).slice(0, 7); m <= today.slice(0, 7); m = moisSuivant(m)) mois.push(m);
  // 5 ans, garde-fou
  return { months: mois.slice(-60).map((month) => ({ month, ...(parMois.get(month) || RIEN) })) };
}

function getBestDay() {
  let meilleur;
  for (const [date, g] of gainsParJour()) {
    if (!meilleur || g.value > meilleur.value) meilleur = { date, ...g };
  }
  return meilleur;
}

module.exports = { getDailySeries, getWeeklySeries, getMonthlySeries, getBestDay };
