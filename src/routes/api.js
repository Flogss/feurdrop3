const express = require("express");
const { idempotence } = require("../idempotence");
const {
  db,
  transaction,
  DEFAULT_PRICE,
  DEFAULT_LIT_PRICE,
  DEFAULT_KG_PRICE,
  updateSenderPrices,
  setColisType,
  quickAddColis,
  quickRemoveColis,
  getDailySeries,
  getWeeklySeries,
  getMonthlySeries,
  getHeuresDrop,
  ajouteHeureDrop,
  modifieHeureDrop,
  retireHeureDrop,
  getBestDay,
  getDebtsBySender,
  markSenderPaid,
  getPoidsBySender,
  markPoidsPaid,
  getStocks,
  adjustStock,
  consumeStock,
  getMergeCandidates,
  mergeSendersIntoOther,
  mergeSenderInto,
  getCarrierSummary,
  dropByCarrier,
  dropDuGroupe,
  getDetailGroupe,
  dropAll,
  dropAllExceptLit,
  dropBySender,
  dropColis,
  getTourStart,
  getTourSelectionNoms,
  getTourChoix,
  getHorsTournee,
  startTour,
  endTour,
  recordTour,
  getDayTours,
  saveLastTour,
  getLastTour,
  clearLastTour,
  serverNow,
  tourScope,
  getArrivedDuringTour,
  saveSubscription,
  deleteSubscription,
  markPushSeen,
  summarizeNewColis,
  getPendingSummary,
  isAutoPrintEnabled,
  etatImpressionAuto,
  setFiltresAuto,
  compteFileAuto,
  setAutoPrintEnabled,
  countUnprintedLabels,
  countLitPrintable,
  journalise,
  avecSource,
  getJournal,
  undropColis,
  restoreStock,
  arrondiCentimes,
} = require("../db");
const { getPublicKey, sendToAll, countSubscriptions, notifyTourStart, notifyTourEnd, euro } = require("../push");
const { refreshGroupStats } = require("../bot");
const { lisAccesBot, autoriseBot, retireBot } = require("../bot/accesBot");
const { lisPassePas, reglePassePas, personnesConnues } = require("../bot/passePas");
const { creePortail, retirePortail, infoPortail } = require("../portail");
const { aujourdhuiParis } = require("../dates");

// SMIC horaire NET francais, sert de point de comparaison apres une tournee :
// c'est ce qu'on touche vraiment, donc comparable a l'argent des colis.
// (~9,40 EUR net pour 11,88 EUR brut depuis novembre 2024.)
// Revalorise regulierement : surchargeable sans redeploiement via la variable
// d'environnement SMIC_HOURLY.
const SMIC_HOURLY = Number(process.env.SMIC_HOURLY || 9.4);

const router = express.Router();

// D'ou vient chaque action, pour le journal : l'agent d'impression, l'app
// (iPhone, Mac : leurs requetes se presentent comme CFNetwork), ou le site.
function sourceDe(req) {
  return /CFNetwork|Darwin|DropKit/i.test(req.get("user-agent") || "") ? "app" : "site";
}
router.use((req, res, next) => avecSource(sourceDe(req), next));

// Une meme operation recue deux fois n'est appliquee qu'une fois (voir
// idempotence.js) : ajout de colis, stock...
router.use(idempotence());

// --- Journal ------------------------------------------------------------------
// L'historique affiche en bas du dashboard, du plus recent au plus ancien.
// ?avant=<id> pour la suite, ?filtre=recu|drop|impression|autres.
router.get("/journal", (req, res) => {
  res.json(getJournal({ avant: req.query.avant, limite: req.query.limite, filtre: req.query.filtre }));
});

// Toute modification de colis ou de tarifs faite depuis le site change le
// nombre / la valeur en attente : on met a jour l'image postee dans le groupe
// Telegram (les appels rapproches sont regroupes cote bot).
const STATS_AFFECTING = /^\/(colis|senders)/;
router.use((req, res, next) => {
  if (req.method === "GET" || !STATS_AFFECTING.test(req.path)) return next();
  res.on("finish", () => {
    if (res.statusCode < 400) refreshGroupStats();
  });
  next();
});

router.get("/stats", (req, res) => {
  // Pendant une tournee, tout ce qui est "a dropper" ne compte que le sac :
  // les colis arrives depuis le depart sont montres a part.
  const tour = tourScope();
  const pending = db
    .prepare(
      `SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis WHERE status = 'pending'${tour.clause}`
    )
    .get(...tour.params);
  const dropped = db
    .prepare("SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis WHERE status = 'dropped'")
    .get();
  const today = db
    .prepare(
      `SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis
       WHERE status = 'dropped' AND dropped_at >= datetime('now', '-2 days') AND jour_paris(dropped_at) = ?`
    )
    .get(aujourdhuiParis());
  // le "en attente" par expediteur suit la meme regle que le bouton Drop :
  // pendant une tournee, seulement ce qui est dans le sac
  const pendingInScope = `status = 'pending'${tour.clause}`;
  const bySender = db
    .prepare(
      `SELECT sender_name,
              SUM(CASE WHEN ${pendingInScope} THEN 1 ELSE 0 END) AS pending_count,
              ROUND(SUM(CASE WHEN ${pendingInScope} THEN price ELSE 0 END), 2) AS pending_value,
              -- les seuls que le bouton « − » peut retirer (voir quickRemoveColis)
              SUM(CASE WHEN status = 'pending' AND file_id IS NULL THEN 1 ELSE 0 END) AS manual_count,
              SUM(CASE WHEN status = 'dropped' THEN 1 ELSE 0 END) AS dropped_count,
              ROUND(SUM(CASE WHEN status = 'dropped' THEN price ELSE 0 END), 2) AS dropped_value
       FROM colis GROUP BY sender_name ORDER BY pending_count DESC`
    )
    .all(...tour.params, ...tour.params);
  const litPending = db
    .prepare(
      `SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis WHERE status = 'pending' AND type = 'lit'${tour.clause}`
    )
    .get(...tour.params);
  const bjPending = db
    .prepare(
      `SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis WHERE status = 'pending' AND type = 'bj'${tour.clause}`
    )
    .get(...tour.params);
  const arrived = getArrivedDuringTour();
  const horsSac = getHorsTournee();

  res.json({
    pendingCount: pending.count,
    pendingValue: pending.value,
    droppedCount: dropped.count,
    droppedValue: dropped.value,
    todayCount: today.count,
    todayValue: today.value,
    litPendingCount: litPending.count,
    litPendingValue: litPending.value,
    bjPendingCount: bjPending.count,
    bjPendingValue: bjPending.value,
    bySender,
    byCarrier: getCarrierSummary(),
    // quand on compte poster (le bouton a cote de « En direct »)
    heuresDrop: getHeuresDrop(),
    autoPrint: { enabled: isAutoPrintEnabled(), pending: isAutoPrintEnabled() ? compteFileAuto() : countUnprintedLabels() },
    // etiquettes jamais imprimees, LIT compris : la pastille de l'onglet Imprime
    aImprimer: countUnprintedLabels() + countLitPrintable({ scope: "new" }),
    tour: {
      startedAt: getTourStart(),
      arrivedCount: arrived.count,
      arrivedValue: arrived.value,
      // les transporteurs emportes (null : tout), et ce qui reste en attente
      // hors du sac (arrive depuis, ou pas dans la selection)
      selection: getTourSelectionNoms(),
      horsSacCount: horsSac.count,
      horsSacValue: horsSac.value,
      // heure du serveur : le chrono du navigateur s'y recale pour ne pas
      // deriver si les deux horloges different
      now: serverNow(),
      last: getLastTour(),
    },
  });
});

// --- Tournee ----------------------------------------------------------------
// Ce qu'on peut emporter, pour choisir avant de partir.
router.get("/tour/choix", (req, res) => {
  res.json(getTourChoix());
});

// Depart. `selection` : les transporteurs emportes ("normal:MR", "lit:DHL",
// "bj:BJ"...) ; sans selection (ancienne app), la tournee prend tout. Tout
// cocher revient a tout prendre.
router.post("/tour/start", (req, res) => {
  // deja parti (double appui, deux appareils) : la tournee en cours reste telle quelle
  if (getTourStart()) return res.json({ ok: true, startedAt: getTourStart(), selection: getTourSelectionNoms() });
  let selection = null;
  if (Array.isArray(req.body?.selection)) {
    selection = req.body.selection.filter((c) => typeof c === "string");
    if (selection.length === 0) return res.status(400).json({ error: "Choisis au moins un transporteur" });
    const tout = getTourChoix().groupes.flatMap((g) => g.transporteurs.map((t) => t.cle));
    if (tout.every((cle) => selection.includes(cle))) selection = null;
  }
  const startedAt = startTour(selection);
  const scope = tourScope();
  const sac = db
    .prepare(`SELECT COUNT(*) AS count, ROUND(COALESCE(SUM(price), 0), 2) AS value FROM colis WHERE status = 'pending'${scope.clause}`)
    .get(...scope.params);
  const noms = getTourSelectionNoms();
  journalise("tournee", "Départ en tournée", {
    detail: [`${sac.count} colis dans le sac`, noms ? noms.join(", ") : null].filter(Boolean).join(" · ").slice(0, 200),
    valeur: sac.value,
    nombre: sac.count,
  });
  notifyTourStart(sac);
  res.json({ ok: true, startedAt, count: sac.count, value: sac.value, selection: noms });
});

// Retour de tournee : ce qu'on a emporte a ete poste, donc on le marque drope
// et la tournee se referme (les colis recus pendant redeviennent droppables).
//
// Seulement s'il y a une tournee, et seulement CELLE que l'ecran montrait.
// Sans tournee, dropAll() n'a plus de sac pour le limiter : un second appui,
// ou un deuxieme appareil reste sur l'ancien ecran (la tournee s'etant
// refermee toute seule apres le dernier drop a l'unite), droppait TOUT ce qui
// etait pret -- colis arrives pendant la tournee et imprimes automatiquement
// compris -- et retirait autant de pochettes du stock.
// `startedAt` : l'heure de depart de la tournee affichee (facultatif pour les
// anciennes versions de l'app) ; si une autre tournee a commence depuis, ce
// n'est pas a cet ecran de la terminer.
function verifieTournee(req, res) {
  const startedAt = getTourStart();
  if (!startedAt) {
    res.status(409).json({ error: "Aucune tournée en cours : rien n'a été dropé.", code: "aucune_tournee" });
    return null;
  }
  const affichee = req.body?.startedAt;
  if (affichee != null && affichee !== startedAt) {
    res.status(409).json({
      error: "Cette tournée est déjà terminée et une autre a commencé depuis : rien n'a été dropé.",
      code: "tournee_perimee",
    });
    return null;
  }
  return startedAt;
}

const dureeTexte = (seconds) =>
  seconds < 3600
    ? `${Math.max(1, Math.round(seconds / 60))} min`
    : `${Math.floor(seconds / 3600)} h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}`;

router.post("/tour/finish", (req, res) => {
  const startedAt = verifieTournee(req, res);
  if (!startedAt) return;

  // Tout ou rien : le drop du sac, le stock, la cloture et le resume. Le
  // traitement est synchrone de bout en bout : une seconde demande ne peut
  // passer qu'apres, et trouve alors la tournee fermee (409).
  const { dropped, summary } = transaction(() => {
    // seulement ce qui etait pret a partir (imprime), et seulement le sac de
    // CETTE tournee : le reste attend la prochaine fois
    const dropped = dropAll({ finDeTournee: true });
    consumeStock(dropped);
    const endedAt = serverNow();
    endTour();

    const seconds = Math.max(
      0,
      Math.round((Date.parse(`${endedAt.replace(" ", "T")}Z`) - Date.parse(`${startedAt.replace(" ", "T")}Z`)) / 1000)
    );
    recordTour({ startedAt, endedAt, seconds, count: dropped.count, value: dropped.value });

    // le cumul du jour inclut la tournee qu'on vient d'enregistrer : une
    // deuxieme sortie s'ajoute a la premiere pour le taux horaire
    const day = getDayTours(endedAt);
    const summary = {
      startedAt,
      endedAt,
      seconds,
      count: dropped.count,
      value: dropped.value,
      smicHourly: SMIC_HOURLY,
      day: {
        sessions: day.sessions,
        seconds: day.seconds,
        count: day.count,
        value: day.value,
      },
    };
    saveLastTour(summary);
    const count = dropped.count;
    journalise("tournee", "Tournée terminée", {
      detail: [
        `${count} colis dropé${count > 1 ? "s" : ""}`,
        dureeTexte(seconds),
        dropped.restants ? `${dropped.restants} pas encore imprimé${dropped.restants > 1 ? "s" : ""}, resté${dropped.restants > 1 ? "s" : ""} en attente` : null,
      ].filter(Boolean).join(" · "),
      valeur: dropped.value,
      nombre: count,
    });
    return { dropped, summary };
  });

  const { count, value } = dropped;
  if (count > 0) notifyTourEnd({ count, value, seconds: summary.seconds, smicHourly: SMIC_HOURLY });

  res.json({
    ok: true,
    count,
    value,
    restants: dropped.restants,
    startedAt,
    endedAt: summary.endedAt,
    summary,
    stocks: getStocks(),
  });
});

// Fermeture du resume de tournee affiche sur le dashboard.
router.post("/tour/dismiss-summary", (req, res) => {
  clearLastTour();
  res.json({ ok: true });
});

// Annulation : on referme la tournee sans rien dropper (finalement pas parti,
// ou rien poste). Deja refermee : rien a faire. Un ecran perime n'annule pas
// la tournee suivante.
router.post("/tour/end", (req, res) => {
  if (!getTourStart()) return res.json({ ok: true, startedAt: null, deja: true });
  if (!verifieTournee(req, res)) return;
  endTour();
  journalise("tournee", "Tournée annulée", { detail: "rien n'a été dropé" });
  res.json({ ok: true, startedAt: null });
});

// --- Impression automatique -------------------------------------------------
// L'agent du Mac a ses propres routes, protegees par son jeton : voir
// routes/agent.js. Ici, seulement l'interrupteur du dashboard.

// Depuis le dashboard (donc depuis le telephone) : l'interrupteur, les
// filtres, et ce que fait l'agent du Mac. Le telephone ne parle jamais a
// l'agent : il ecrit des reglages ici, l'agent les execute a son prochain
// sondage, et seule sa confirmation compte comme impression.
router.get("/print/auto", (req, res) => {
  res.json(etatImpressionAuto(isAutoPrintEnabled()));
});

router.post("/print/auto", (req, res) => {
  if (req.body.filtres !== undefined) {
    if (typeof req.body.filtres !== "object" || req.body.filtres === null) {
      return res.status(400).json({ error: "Filtres invalides" });
    }
    setFiltresAuto(req.body.filtres);
  }
  const enabled = req.body.enabled === undefined ? isAutoPrintEnabled() : setAutoPrintEnabled(Boolean(req.body.enabled));
  res.json({ ok: true, ...etatImpressionAuto(enabled) });
});

// --- Acces au bot -----------------------------------------------------------
// Les personnes ajoutees depuis les parametres, et celles qui ont ecrit au bot
// sans acces (un appui les autorise). Voir bot/accesBot.js.
router.get("/acces-bot", (req, res) => res.json(lisAccesBot()));
router.post("/acces-bot", (req, res) => {
  try {
    res.json(autoriseBot(req.body?.id, req.body?.nom));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
router.delete("/acces-bot/:id", (req, res) => res.json(retireBot(req.params.id)));

// « Passe pas » : qui envoie, qui recoit (voir bot/passePas.js). La liste des
// personnes possibles est celle de l'acces au bot.
router.get("/passe-pas", (req, res) => res.json({ ...lisPassePas(), personnes: personnesConnues() }));
router.put("/passe-pas", (req, res) => {
  try {
    res.json(reglePassePas({ expediteur: req.body?.expediteur, destinataires: req.body?.destinataires || [] }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get("/colis", (req, res) => {
  const status = req.query.status === "dropped" ? "dropped" : "pending";
  const rows = db
    .prepare("SELECT * FROM colis WHERE status = ? ORDER BY created_at DESC LIMIT 500")
    .all(status);
  res.json(rows);
});

router.post("/colis/:id/drop", (req, res) => {
  const dropped = dropColis(req.params.id);
  if (!dropped) return res.status(404).json({ error: "Colis introuvable ou déjà dropé" });
  res.json({ ok: true, stocks: consumeStock(dropped) });
});

// Annule un drop : le colis repasse en attente (et sa pochette revient au stock).
router.post("/colis/:id/undrop", (req, res) => {
  const annule = undropColis(req.params.id);
  if (!annule) return res.status(404).json({ error: "Colis introuvable ou pas encore dropé" });
  if (annule.paye) return res.status(409).json({ error: "Colis déjà payé : il reste dropé" });
  res.json({ ok: true, stocks: restoreStock(annule) });
});

router.post("/colis/:id/type", (req, res) => {
  const type = req.body.type === "lit" ? "lit" : "normal";
  const updated = setColisType(req.params.id, type);
  if (!updated) return res.status(404).json({ error: "Colis introuvable ou déjà dropé" });
  res.json(updated);
});

router.post("/colis/drop-all", (req, res) => {
  const dropped = dropAll();
  res.json({ ok: true, count: dropped.count, value: dropped.value, restants: dropped.restants, stocks: consumeStock(dropped) });
});

router.post("/colis/drop-all-except-lit", (req, res) => {
  const dropped = dropAllExceptLit();
  res.json({ ok: true, count: dropped.count, value: dropped.value, restants: dropped.restants, stocks: consumeStock(dropped) });
});

router.post("/colis/drop-sender/:name", (req, res) => {
  const dropped = dropBySender(req.params.name);
  res.json({ ok: true, count: dropped.count, value: dropped.value, restants: dropped.restants, stocks: consumeStock(dropped) });
});

router.post("/colis/drop-carrier/:carrier", (req, res) => {
  const dropped = dropByCarrier(req.params.carrier);
  res.json({ ok: true, count: dropped.count, value: dropped.value, restants: dropped.restants, stocks: consumeStock(dropped) });
});

// Les speciaux, ou les poids, des seuls transporteurs choisis :
// { carriers: ["LP", "MR"] }.
for (const [nom, groupe] of [["specials", "SPECIAL"], ["poids", "POIDS"]]) {
  router.get(`/colis/${nom}`, (req, res) => {
    res.json({ [nom]: getDetailGroupe(groupe) });
  });

  router.post(`/colis/drop-${nom}`, (req, res) => {
    const dropped = dropDuGroupe(groupe, req.body?.carriers);
    if (!dropped) return res.status(400).json({ error: "Choisis au moins un transporteur à dropper" });
    res.json({ ok: true, count: dropped.count, value: dropped.value, restants: dropped.restants, stocks: consumeStock(dropped) });
  });
}

// +n / -n colis a la main. Plusieurs appuis rapides arrivent en une seule
// operation (`n`) : chacun compte, aucun n'est perdu.
const nombreDe = (req) => Math.min(Math.max(parseInt(req.body?.n ?? 1, 10) || 1, 1), 100);

router.post("/colis/quick-add/:sender", (req, res) => {
  const n = nombreDe(req);
  const colis = quickAddColis(req.params.sender, n);
  res.json({ ...colis, count: n });
});

// « − » ne retire que des colis comptes a la main : une vraie etiquette ne
// quitte jamais la file d'impression par ce bouton (voir quickRemoveColis).
router.post("/colis/quick-remove/:sender", (req, res) => {
  const removed = quickRemoveColis(req.params.sender, nombreDe(req));
  if (!removed) {
    return res.status(404).json({
      error: `Aucun colis compté à la main pour ${req.params.sender} : une étiquette reçue se retire depuis Imprime ou avec /del`,
    });
  }
  res.json({ ok: true, removed });
});

router.get("/stock", (req, res) => {
  res.json(getStocks());
});

router.post("/stock/adjust", (req, res) => {
  const delta = Number(req.body.delta);
  const kind = req.body.kind === "bj" ? "bj" : "normal";
  // des pochettes : un nombre entier (« 1.5 » donnait 1,5 pochette en stock)
  if (!Number.isInteger(delta) || Math.abs(delta) > 100000) return res.status(400).json({ error: "Quantité invalide : un nombre entier de pochettes" });
  const total = adjustStock(delta, kind);
  journalise("stock", `Stock ${kind === "bj" ? "BJ" : "normal"} ${delta > 0 ? "+" : "−"}${Math.abs(delta)}`, {
    detail: `${total} pochette${Math.abs(total) > 1 ? "s" : ""}`,
    nombre: delta,
  });
  res.json(getStocks());
});

router.get("/debts", (req, res) => {
  res.json(getDebtsBySender());
});

// `owed` : le montant que l'ecran a montre (et que l'on a confirme). Si un
// autre colis de cet expediteur a ete drope entre-temps, le du a change : on
// refuse au lieu de marquer paye plus que ce qui a ete confirme. (Sans
// `owed` -- ancienne app --, tout le du est marque, comme avant.)
router.post("/debts/:sender/pay", (req, res) => {
  const attendu = req.body?.owed;
  if (attendu !== undefined && attendu !== null) {
    const du = getDebtsBySender().find((d) => d.sender_name === req.params.sender);
    const actuel = du ? du.owed : 0;
    if (arrondiCentimes(Number(attendu)) !== arrondiCentimes(actuel)) {
      return res.status(409).json({
        error: `Le montant a changé : ${req.params.sender} doit maintenant ${euro(actuel)}. Vérifie avant de marquer payé.`,
        owed: actuel,
      });
    }
  }
  const count = markSenderPaid(req.params.sender);
  res.json({ ok: true, count });
});

// Les poids : ce qui reste a faire, et ce que chaque expediteur doit pour eux.
router.get("/debts/poids", (req, res) => {
  res.json(getPoidsBySender());
});

// `owed` : le montant confirme a l'ecran, comme pour une dette ci-dessus.
router.post("/debts/:sender/pay-poids", (req, res) => {
  const actuel = getPoidsBySender().find((e) => e.sender_name === req.params.sender)?.owed || 0;
  if (arrondiCentimes(Number(req.body?.owed)) !== actuel) {
    return res.status(409).json({
      error: `Le montant a changé : ${req.params.sender} doit maintenant ${euro(actuel)} de poids. Vérifie avant de marquer payé.`,
      owed: actuel,
    });
  }
  res.json({ ok: true, count: markPoidsPaid(req.params.sender) });
});

router.get("/stats/revenue", (req, res) => {
  res.json({ bestDay: getBestDay() || null });
});

router.get("/stats/revenue/daily-series", (req, res) => {
  res.json(getDailySeries());
});

router.get("/stats/revenue/weekly-series", (req, res) => {
  res.json(getWeeklySeries());
});

router.get("/stats/revenue/monthly-series", (req, res) => {
  res.json(getMonthlySeries());
});

// Les heures de drop : quand on compte poster, par transporteurs (voir
// db/heuresDrop.js). Chaque changement renvoie la liste a jour.
const repondHeures = (res, r) => (r.erreur ? res.status(r.status || 400).json({ error: r.erreur }) : res.json(r));
router.get("/heures-drop", (req, res) => res.json(getHeuresDrop()));
router.post("/heures-drop", (req, res) => repondHeures(res, ajouteHeureDrop(req.body || {})));
router.patch("/heures-drop/:id", (req, res) => repondHeures(res, modifieHeureDrop(String(req.params.id), req.body || {})));
router.delete("/heures-drop/:id", (req, res) => repondHeures(res, retireHeureDrop(String(req.params.id))));

// Un expediteur tel que le dashboard le voit : son jeton brut reste en base,
// le dashboard recoit le chemin de son espace prive (portail.chemin).
function vueSender({ portail_jeton, portail_cree_le, ...sender }) {
  return { ...sender, portail: infoPortail({ ...sender, portail_jeton, portail_cree_le }) };
}

router.get("/senders", (req, res) => {
  res.json(db.prepare("SELECT * FROM senders ORDER BY name ASC").all().map(vueSender));
});

// L'espace prive d'un expediteur : le creer, ou le regenerer (l'ancien lien
// cesse aussitot de marcher) ; le desactiver.
router.post("/senders/:id/portail", (req, res) => {
  const r = creePortail(Number(req.params.id));
  if (r.erreur) return res.status(r.status).json({ error: r.erreur });
  res.json(vueSender(r.sender));
});

router.delete("/senders/:id/portail", (req, res) => {
  const r = retirePortail(Number(req.params.id));
  if (r.erreur) return res.status(r.status).json({ error: r.erreur });
  res.json(vueSender(r.sender));
});

router.get("/senders/merge-candidates", (req, res) => {
  res.json(getMergeCandidates());
});

router.post("/senders/merge-to-other", (req, res) => {
  const ids = Array.isArray(req.body.senderIds) ? req.body.senderIds : [];
  const merged = mergeSendersIntoOther(ids);
  res.json({ ok: true, merged });
});

// --- Notifications push -----------------------------------------------------
router.get("/push/key", (req, res) => {
  res.json({ publicKey: getPublicKey(), devices: countSubscriptions() });
});

router.post("/push/subscribe", (req, res) => {
  const { endpoint, keys, label } = req.body || {};
  if (!endpoint || !keys || !keys.p256dh || !keys.auth) {
    return res.status(400).json({ error: "Abonnement invalide" });
  }
  saveSubscription({ endpoint, keys, label });
  res.json({ ok: true, devices: countSubscriptions() });
});

router.post("/push/unsubscribe", (req, res) => {
  const { endpoint } = req.body || {};
  if (!endpoint) return res.status(400).json({ error: "Endpoint manquant" });
  deleteSubscription(endpoint);
  res.json({ ok: true, devices: countSubscriptions() });
});

// Le dashboard signale qu'il est sous les yeux SUR CET APPAREIL : le "+N"
// des notifications de cet appareil repart de zero. Les autres appareils
// gardent leur propre compte.
router.post("/push/seen", (req, res) => {
  const endpoint = req.body && req.body.endpoint;
  res.json({ ok: true, updated: markPushSeen(endpoint) });
});

// Les colis arrives depuis une date (heure du serveur, "2026-10-03
// 10:20:00") : l'app iOS s'en sert pour compter, de son cote, ce qui est
// nouveau depuis que CE telephone a regarde.
router.get("/colis/nouveaux", (req, res) => {
  const depuis = String(req.query.depuis || "");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(depuis)) return res.status(400).json({ error: "Date invalide" });
  res.json(summarizeNewColis({ since: depuis }));
});

router.post("/push/test", async (req, res) => {
  const pending = getPendingSummary();
  const result = await sendToAll({
    title: "+3 nouveaux colis",
    body: `${euro(10.5)} · boxingmaestro ×2 · SRBOXING (exemple)\n${pending.count} à dropper · ${euro(pending.value)}`,
    tag: "colis",
    url: "/",
  });
  res.json({ ok: true, ...result });
});

router.post("/senders/merge", (req, res) => {
  const sourceId = Number(req.body.sourceId);
  const targetId = Number(req.body.targetId);
  if (!sourceId || !targetId) return res.status(400).json({ error: "Expéditeurs invalides" });
  try {
    res.json({ ok: true, ...mergeSenderInto(sourceId, targetId) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Un prix envoye par le site ou l'app : un nombre fini et positif (ou une
// chaine qui en est un). "" , null, "Infinity" ou "abc" sont refuses -- ils
// devenaient 0 € sans rien dire (Number("") vaut 0, et arrondiCentimes
// ramene l'infini a 0). Renvoie le nombre, ou null s'il est invalide.
function prixLu(valeur) {
  if (typeof valeur === "number") return Number.isFinite(valeur) && valeur >= 0 ? valeur : null;
  if (typeof valeur !== "string" || !valeur.trim()) return null;
  const n = Number(valeur.trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

router.post("/senders", (req, res) => {
  const name = String(req.body.name || "").trim();
  const price = prixLu(req.body.price);
  const litPrice = req.body.litPrice === undefined ? DEFAULT_LIT_PRICE : prixLu(req.body.litPrice);
  const bjPrice = req.body.bjPrice === undefined ? price : prixLu(req.body.bjPrice);
  const kgPrice = req.body.kgPrice === undefined ? DEFAULT_KG_PRICE : prixLu(req.body.kgPrice);
  if (!name || price === null || litPrice === null || bjPrice === null || kgPrice === null) {
    return res.status(400).json({ error: "Nom ou prix invalide" });
  }
  try {
    db.prepare("INSERT INTO senders (name, price, lit_price, bj_price, kg_price) VALUES (?, ?, ?, ?, ?)").run(
      name,
      arrondiCentimes(price),
      arrondiCentimes(litPrice),
      arrondiCentimes(bjPrice),
      arrondiCentimes(kgPrice)
    );
  } catch (err) {
    return res.status(400).json({ error: "Cet expéditeur existe déjà" });
  }
  journalise("expediteur", `Expéditeur ${name} ajouté`, { detail: `${euro(price)} · LIT ${euro(litPrice)} · BJ ${euro(bjPrice)}` });
  res.json(vueSender(db.prepare("SELECT * FROM senders WHERE name = ?").get(name)));
});

router.put("/senders/:id", (req, res) => {
  const patch = {};
  const erreurs = { price: "Prix invalide", litPrice: "Prix LIT invalide", bjPrice: "Prix BJ invalide", kgPrice: "Prix du kilo invalide" };
  for (const [champ, erreur] of Object.entries(erreurs)) {
    if (req.body[champ] === undefined) continue;
    const valeur = prixLu(req.body[champ]);
    if (valeur === null) return res.status(400).json({ error: erreur });
    patch[champ] = valeur;
  }
  const sender = updateSenderPrices(req.params.id, patch);
  if (!sender) return res.status(404).json({ error: "Expéditeur introuvable" });
  res.json(vueSender(sender));
});

router.delete("/senders/:id", (req, res) => {
  const sender = db.prepare("SELECT name FROM senders WHERE id = ?").get(req.params.id);
  db.prepare("DELETE FROM senders WHERE id = ?").run(req.params.id);
  if (sender) journalise("expediteur", `Expéditeur ${sender.name} supprimé`, { detail: "ses colis restent dans l'historique" });
  res.json({ ok: true });
});

// Etat des outils dont depend la qualite d'impression. Sert a repondre a la
// seule question qui compte quand les etiquettes reviennent mal recadrees :
// est-ce que le serveur sait rendre une page, ou travaille-t-il a l'aveugle ?
router.get("/diagnostic", (req, res) => {
  const { isAvailable } = require("../rasterInk");
  res.json({
    recadrageSurRendu: isAvailable(),
    note: isAvailable()
      ? "les etiquettes sont recadrees sur ce qui s'imprime vraiment"
      : "pdftoppm absent : recadrage a l'aveugle sur le contenu du PDF",
  });
});

router.get("/config", (req, res) => {
  res.json({ defaultPrice: DEFAULT_PRICE, defaultLitPrice: DEFAULT_LIT_PRICE });
});

module.exports = router;
