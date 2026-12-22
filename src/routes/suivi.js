const express = require("express");
const store = require("../suivi/store");
const engine = require("../suivi/engine");
const { routeAsync, echec: fail } = require("../http");

// Lecture des verifications de numeros de suivi faites par le bot
// suivi-colissimo. Rien ne s'ecrit ici : le dashboard regarde, le bot travaille.

const router = express.Router();

// Le corps de POST /verifier (une liste de numeros, jusqu'a 8 Mo) est lu par
// app.js, avant l'analyseur global limite a 100 Ko : voir LIMITE_LISTE_SUIVI.

// Vue d'ensemble : de quoi peindre l'ecran d'un coup, sans multiplier les
// allers-retours.
router.get("/overview", (req, res) => {
  const state = store.status();
  if (!state.ready) return res.json({ ready: false, reason: state.reason, tried: state.tried });

  res.json({
    ready: true,
    db: { path: state.path, jobs: state.jobs, results: state.results, numbers: state.numbers },
    totalChecked: store.totalChecked(),
    summary: store.summary(),
    labels: store.labels(),
    recheckable: store.recheckable(),
    running: store.jobs(),
  });
});

// Etat de la verification en cours. Appele plusieurs fois par seconde pendant
// l'animation : il ne touche pas la base, tout vient de la memoire.
router.get("/live", (req, res) => {
  res.json(engine.live({ since: Number(req.query.since) || 0 }));
});

// Ce qu'on peut relancer, et combien.
router.get("/recheck", (req, res) => {
  res.json({ categories: store.recheckable(), running: engine.isRunning() });
});

// Relance les numeros d'une ou plusieurs categories non finales. tout : meme
// ceux dont le suivi n'a pas bouge depuis une semaine.
router.post("/recheck", routeAsync(async (req, res) => {
  const wanted = Array.isArray(req.body?.milestones) ? req.body.milestones : [];
  const tout = req.body?.tout === true;
  try {
    const numbers = store.numbersToRecheck(wanted, { tout });
    if (numbers.length === 0) {
      return fail(res, new Error(tout ? "aucun numéro à revérifier" : "aucun numéro à revérifier : ceux de cette catégorie n'ont pas bougé depuis une semaine ou plus"));
    }
    const limit = Number(req.body?.limit) || 0;
    res.json(await engine.startCheck({
      numbers: limit > 0 ? numbers.slice(0, limit) : numbers,
      source: `recheck ${wanted.join("+")}${tout ? " (tous)" : ""}`,
    }));
  } catch (err) {
    fail(res, err);
  }
}));

// Mise en attente d'une liste collee ou d'un fichier depose.
router.post("/verifier", routeAsync(async (req, res) => {
  try {
    // une suite : le premier numero et combien le suivent
    if (req.body?.depart) {
      const depart = (await engine.parse(String(req.body.depart))).valid;
      if (depart.length !== 1) return fail(res, new Error("premier numéro invalide"));
      const nombre = Number(req.body.nombre);
      if (!Number.isInteger(nombre) || nombre < 1 || nombre > engine.SUIVANTS_MAX) {
        return fail(res, new Error(`nombre de suivants : entre 1 et ${engine.SUIVANTS_MAX}`));
      }
      const numbers = engine.suivants(depart[0], nombre);
      if (numbers.length === 0) return fail(res, new Error("aucun numéro après celui-là"));
      const started = await engine.startCheck({ numbers, source: req.body?.name || `${depart[0]} +${numbers.length}` });
      return res.json({ ...started, invalid: 0, duplicates: 0, lus: numbers.length });
    }

    const parsed = await engine.parse(req.body?.text);
    if (parsed.valid.length === 0) {
      return fail(res, new Error("aucun numero valide dans cette liste"));
    }
    const started = await engine.startCheck({
      numbers: parsed.valid,
      source: req.body?.name || "liste collee",
    });
    res.json({
      ...started,
      invalid: parsed.invalid.length,
      duplicates: parsed.duplicates,
      lus: parsed.total,
    });
  } catch (err) {
    fail(res, err);
  }
}));

router.post("/annuler", (req, res) => {
  res.json({ cancelled: engine.cancel() });
});

// Les numeros d'un statut (?statut=) ou d'une actualisation (?label=), filtres
// et tries : voir store.liste.
router.get("/label", (req, res) => {
  const { statut, label, tri } = req.query;
  // tout=1 : toute la liste d'un coup, pour la copier
  const max = req.query.tout === "1" ? 500000 : 1000;
  const limit = Math.min(max, Math.max(1, Number(req.query.limit) || 200));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const jours = Math.max(0, Number(req.query.jours) || 0);
  // un libelle vide, c'est « (sans libelle) »
  res.json(store.liste({ statut: statut ? String(statut) : null, label: label ? String(label) : null, jours, tri, limit, offset }));
});

router.get("/search", (req, res) => {
  res.json({ rows: store.search(req.query.q) });
});

// L'adresse IP que le monde exterieur voit quand ce serveur appelle une API.
// Rien a voir avec l'adresse interne de la machine : un conteneur heberge sort
// derriere une passerelle, et c'est CETTE adresse-la que La Poste compare a sa
// liste d'IP autorisees.
router.get("/ip-sortie", routeAsync(async (req, res) => {
  try {
    const answer = await fetch("https://api.ipify.org?format=json", {
      signal: AbortSignal.timeout(8000),
    });
    const { ip } = await answer.json();
    res.json({ ip, note: "adresse a autoriser dans la console La Poste" });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

module.exports = router;
