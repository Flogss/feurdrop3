const path = require("path");
const express = require("express");
const compression = require("compression");
const { FORME_JETON, PUBLIC, pageHtml, ENTETES, ENTETES_PAGE, limiteur } = require("./portailCommun");
const { servirPaquets } = require("./assemblage");
const { entetesSecurite } = require("./securite");
const { gestionErreurs } = require("./http");

// Le portail des expediteurs, sur son propre domaine : un service Railway a
// part (DROP_ROLE=portail), pour que l'adresse du dashboard n'apparaisse
// jamais chez un expediteur -- ni dans son lien, ni dans la page, ni dans ses
// requetes.
//
// Ce serveur n'a ni base, ni bot, ni dashboard. Il sert la page
// (https://<domaine>/<jeton>) et transmet la demande de colis au dashboard
// par le reseau prive de Railway (DROP_INTERNE), qui verifie le jeton et ne
// renvoie que les colis de cet expediteur.

const DASHBOARD = (process.env.DROP_INTERNE || "http://feurdrop3.railway.internal:8080").replace(/\/+$/, "");
// les seuls fichiers que la page utilise : le systeme de design du
// dashboard (styles.css, assemble depuis public/css/ -- voir assemblage.js --
// et les particules du fond), et ceux du portail
const FICHIERS = ["particules.js", "portail.css", "portail.js", "portail-stats.js", "portail-recherche.js", "favicon.svg", "icon-192.png"];

const app = express();
// derriere le proxy de Railway : l'adresse du visiteur vient de ses en-tetes
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(entetesSecurite);
app.use(compression());

// revalides a chaque chargement (304 s'ils n'ont pas change) : la page les
// appelle de toute facon par leur empreinte
app.use(servirPaquets({ seulement: ["styles.css"] }));
for (const fichier of FICHIERS) {
  app.get(`/${fichier}`, (req, res) => res.sendFile(path.join(PUBLIC, fichier), { cacheControl: false, headers: { "Cache-Control": "no-cache" } }));
}

const essais = limiteur({ fenetreMs: 15 * 60 * 1000, max: 30 });

// Les colis : la demande part telle quelle au dashboard, avec l'adresse du
// visiteur (son propre limiteur d'essais) et l'empreinte deja recue (304).
app.get("/api/portail/:jeton", async (req, res) => {
  res.set(ENTETES);
  const jeton = req.params.jeton;
  if (essais.bloque(req.ip)) return res.status(429).json({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
  if (!FORME_JETON.test(jeton)) {
    essais.echec(req.ip);
    return res.status(404).json({ error: "Ce lien n'est pas valide, ou n'est plus actif." });
  }
  const n = Math.max(0, Math.min(2000, Math.floor(Number(req.query.n)) || 0));
  try {
    const reponse = await fetch(`${DASHBOARD}/api/portail/${encodeURIComponent(jeton)}${n ? `?n=${n}` : ""}`, {
      headers: {
        "x-forwarded-for": req.ip,
        ...(req.get("if-none-match") ? { "if-none-match": req.get("if-none-match") } : {}),
      },
      signal: AbortSignal.timeout(10000),
    });
    if (reponse.status === 404) essais.echec(req.ip);
    const etag = reponse.headers.get("etag");
    if (etag) res.set("ETag", etag);
    res.status(reponse.status);
    if (reponse.status === 304) return res.end();
    res.type("application/json").send(await reponse.text());
  } catch (err) {
    console.error("[portail] dashboard injoignable :", err.message);
    res.status(502).json({ error: "Service momentanément indisponible" });
  }
});

// « Actualiser statuts La Poste » (et sa progression), « Redrop » d'un colis,
// les stats : la demande passe telle quelle au dashboard, qui ne lit et ne
// touche que les colis de ce jeton. Seul le corps attendu est relaye (la
// reference d'un colis pour le redrop), jamais autre chose.
app.use(express.json({ limit: "1kb" }));
function relaie(chemin, methode, { corps = () => undefined } = {}) {
  app[methode](`/api/portail/:jeton/${chemin}`, async (req, res) => {
    res.set(ENTETES);
    const jeton = req.params.jeton;
    if (essais.bloque(req.ip)) return res.status(429).json({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
    if (!FORME_JETON.test(jeton)) {
      essais.echec(req.ip);
      return res.status(404).json({ error: "Ce lien n'est pas valide, ou n'est plus actif." });
    }
    try {
      const reponse = await fetch(`${DASHBOARD}/api/portail/${encodeURIComponent(jeton)}/${chemin}`, {
        method: methode.toUpperCase(),
        headers: {
          "x-forwarded-for": req.ip,
          "content-type": "application/json",
          ...(req.get("if-none-match") ? { "if-none-match": req.get("if-none-match") } : {}),
        },
        body: methode === "post" ? JSON.stringify(corps(req) || {}) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      if (reponse.status === 404) essais.echec(req.ip);
      const etag = reponse.headers.get("etag");
      if (etag) res.set("ETag", etag);
      res.status(reponse.status);
      if (reponse.status === 304) return res.end();
      res.type("application/json").send(await reponse.text());
    } catch (err) {
      res.status(502).json({ error: "Service momentanément indisponible" });
    }
  });
}
relaie("actualisation", "get");
relaie("actualisation", "post");
relaie("stats", "get");
relaie("redrop", "post", { corps: (req) => ({ ref: typeof req.body?.ref === "string" ? req.body.ref.slice(0, 40) : null }) });

app.use("/api", (req, res) => res.status(404).json({ error: "Introuvable" }));

// La page : la meme pour tous les jetons (elle ne contient aucune donnee) ;
// un lien faux le decouvre a la premiere demande de colis.
app.get("/:jeton", (req, res) => {
  res.set(ENTETES_PAGE);
  res.status(FORME_JETON.test(req.params.jeton) ? 200 : 404).type("html").send(pageHtml());
});
app.use((req, res) => {
  res.set(ENTETES_PAGE);
  res.status(404).type("html").send(pageHtml());
});
// en dernier : une demande mal formee recoit un message, jamais la pile
// d'erreur (elle montrait les dossiers du serveur a n'importe qui)
app.use(gestionErreurs);

const PORT = process.env.PORT || 3001;
const serveur = app.listen(PORT, () => {
  console.log(`[portail] http://localhost:${PORT} -> colis demandes a ${DASHBOARD}`);
});

module.exports = { serveur };
