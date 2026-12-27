// Un numero long peut passer a la ligne sur telephone : on lui donne un point
// de coupure au milieu (invisible, sans effet sur le copier-coller), pour deux
// moities egales plutot qu'un « 29 » tout seul en dessous.
function numeroCoupe(numero) {
  const n = String(numero || "");
  if (n.length < 14) return escapeHtml(n);
  const milieu = Math.ceil(n.length / 2);
  return `${escapeHtml(n.slice(0, milieu))}<wbr>${escapeHtml(n.slice(milieu))}`;
}

// --- Controle des depots ------------------------------------------------------------
// Une question : le transporteur a-t-il pris en charge ce colis ? Le serveur
// interroge les API officielles (La Poste pour La Poste, Colissimo,
// Chronopost, DPD ; UPS et DHL quand leurs cles sont posees) ; l'app Drop du
// Mac lit seule les pages officielles de Mondial Relay, GLS (et DHL sans cle)
// des qu'elle est ouverte ; UPS sans API (lecture de son site interdite par
// ses conditions) se constate a la main. Ouvrir la page ne fait que lire la
// base. La liste ne garde que ce qui reste a trancher : un depot prouve passe
// dans l'historique (avec sa date de confirmation et sa preuve), un numero
// inconnu du transporteur en est retire (avec sa raison). Le statut FeurDrop
// et ce que dit le transporteur restent deux colonnes distinctes.

const depotsEtat = {
  donnees: null,
  filtre: "tous",
  transporteur: "",
  expediteur: "",
  recherche: "",
  tri: "pas_encore",
  charge: 0,
  lecture: null, // la derniere lecture (une promesse)
  suiviPassage: null,
  detail: null,
  serie: null, // constats a la suite : { ids, position }
  campagne: null,
  suiviCampagne: null,
  campagneMasquee: 0,
};

const DEPOTS_COURTS = { confirme: "Posté confirmé", non_confirme: "Pas encore scanné", a_verifier: "À vérifier", bloque: "Vérif. bloquée", en_attente: "En attente", incorrect: "Numéro incorrect" };
const DEPOTS_ICONES = { confirme: "check", non_confirme: "clock", a_verifier: "search", bloque: "lock", en_attente: "refresh", incorrect: "x" };
// « Pas encore scannés d'abord » : ce qui attend encore son premier scan, puis
// ce qui demande un regard, puis ce qui n'est pas tranche
const DEPOTS_RANG = { non_confirme: 0, incorrect: 1, a_verifier: 2, bloque: 3, en_attente: 4, confirme: 5 };
const DEPOTS_LECTURES = { laposte: "API La Poste (officielle)", ups: "API UPS (officielle)", dhl: "API DHL (officielle)", navigateur: "page officielle lue sur le Mac", manuel: "constat à la main" };
const DEPOTS_API = ["laposte", "ups", "dhl"];
// l'historique : les depots prouves, les numeros retires de la file
const DEPOTS_HISTORIQUE = { confirme: "confirmes", retires: "retires" };
const DEPOTS_ETAPES = {
  info_received: "Étiquette créée",
  in_transit: "Pris en charge / en transit",
  out_for_delivery: "En cours de livraison",
  available_for_pickup: "Disponible au retrait",
  delivered: "Livré",
  exception: "Suite après prise en charge",
  unknown: "Statut non reconnu",
};

// "2026-10-09 12:32:00" (UTC du serveur) ou ISO -> "09/10 14:32"
function depotHeure(valeur) {
  if (!valeur) return "—";
  const d = /^\d{4}-\d{2}-\d{2} /.test(valeur) ? dateServeur(valeur) : new Date(valeur);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

// l'heure d'un evenement telle que le transporteur la donne (heure locale) ;
// un constat fait ici est en UTC : il passe par l'heure du navigateur. Un
// evenement donne au jour seulement (`jourSeul`) : sa date, sans heure.
function depotHeureTransporteur(texte, jourSeul = false) {
  if (!texte) return "—";
  if (jourSeul) return depotHeureTransporteur(texte).slice(0, 5);
  if (/Z$/.test(texte)) return depotHeure(texte);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(texte);
  if (!m) return escapeHtml(texte);
  return m[4] ? `${m[3]}/${m[2]} ${m[4]}:${m[5]}` : `${m[3]}/${m[2]}`;
}

function depotIlYa(valeur) {
  if (!valeur) return "jamais";
  const d = /^\d{4}-\d{2}-\d{2} /.test(valeur) ? dateServeur(valeur) : new Date(valeur);
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

const depotManuel = (l) => l.transporteur.methode === "manuel";

// Ce que le transporteur dit, en quelques mots (colonne "Contrôle").
function depotStatutTransporteur(l) {
  const c = l.controle;
  if (c.dernierStatut) return c.dernierStatut.libelle;
  if (depotManuel(l)) return c.constat ? "Constaté à la main" : "Pas de lecture automatique";
  if (l.lecture?.statutBrut && l.erreur) return l.lecture.statutBrut;
  if (l.controle.erreurTechnique) return "Lecture en échec, nouvel essai";
  return l.verifieLe ? "Inconnu du transporteur" : l.transporteur.methode === "navigateur" ? "En attente du Mac" : "Pas encore vérifié";
}

// Une lecture de moins de 15 s suffit : la meme promesse, reussie ou non. Le
// rafraichissement attend sa reponse pour dire « En direct » (il le disait sans
// avoir rien demande, serveur injoignable) ; les gestes, eux, n'attendent rien.
const loadDepots = (force) => litDepots(force).catch(() => {});
function litDepots(force = false) {
  if (force || Date.now() - depotsEtat.charge >= 15000) {
    depotsEtat.charge = Date.now();
    depotsEtat.lecture = litDepotsServeur();
  }
  return depotsEtat.lecture;
}

async function litDepotsServeur() {
  const box = $("depots-lignes");
  if (!depotsEtat.donnees) box.innerHTML = squelettes(4);
  try {
    const d = await fetchJSON("/api/depots");
    depotsEtat.donnees = d;
    rendDepots();
    majBadgeDepots(d.compteurs);
    if (d.etat.enCours) suisPassageDepots();
    rendCampagne(d.etat.campagne);
    if (d.etat.campagne?.campagne?.statut === "active") suisCampagne();
  } catch (err) {
    depotsEtat.charge = 0; // le prochain tour reessaie, sans attendre 15 s
    if (!depotsEtat.donnees) box.innerHTML = vide("alert", "Contrôle indisponible", escapeHtml(err.message));
    throw err;
  }
}

// La pastille de l'outil, sur le dashboard : combien de colis demandent un
// regard. Leger, et pas plus d'une fois par minute.
let depotsBadgeCharge = 0;
async function loadDepotsBadge() {
  if (Date.now() - depotsBadgeCharge < 60000) return;
  depotsBadgeCharge = Date.now();
  try {
    const r = await fetchJSON("/api/depots/resume", {}, { essais: 1 });
    majBadgeDepots(r.compteurs);
  } catch {
    /* la pastille attendra */
  }
}

function majBadgeDepots(c, etat = depotsEtat.donnees?.etat) {
  const badge = $("depots-link-count");
  const sub = $("depots-link-sub");
  if (!badge || !c) return;
  badge.textContent = c.attention ? entier(c.attention) : "";
  if (etat && !etat.methodes.laposte.configure) sub.textContent = "API La Poste à configurer";
  else if (c.attention) sub.textContent = pluriel(c.attention, "colis à regarder", "colis à regarder");
  else if (c.total) sub.textContent = c.actifs ? `${pluriel(c.actifs, "colis en contrôle", "colis en contrôle")} · ${pluriel(c.confirme, "confirmé", "confirmés")}` : `${pluriel(c.confirme, "dépôt confirmé", "dépôts confirmés")}`;
  else sub.textContent = "Preuves de prise en charge";
}

function rendDepots() {
  const d = depotsEtat.donnees;
  if (!d) return;
  const { compteurs: c, etat } = d;

  for (const cat of ["confirme", "non_confirme", "a_verifier", "bloque", "incorrect"]) compte($(`depots-n-${cat}`), c[cat] || 0);
  $("depots-n-a-verifier-sous").textContent = c.en_attente ? `+ ${pluriel(c.en_attente, "en attente de lecture", "en attente de lecture")}` : "statut illisible ou en échec répété";
  $("depots-n-incorrect-sous").textContent = c.incorrect ? "refusés ou inconnus du transporteur" : "aucun numéro refusé";
  $("depots-n-confirme-sous").textContent = c.retires ? `sortis de la liste · ${pluriel(c.retires, "numéro retiré", "numéros retirés")}` : "sortis de la liste, gardés dans l'historique";
  $("depots-n-hors-delai").textContent = c.nonConfirmeHorsDelai
    ? `dont ${pluriel(c.nonConfirmeHorsDelai, "hors délai", "hors délai")}`
    : "étiquette seule, pas de prise en charge";
  // le « dont » ne compte que les bloques (B02 : aConstater compte aussi des
  // non confirmes, et le « dont » depassait le total)
  const constatBloques = c.aConstaterBloques ?? Math.min(c.aConstater || 0, c.bloque || 0);
  $("depots-n-a-constater").textContent = constatBloques ? `dont ${pluriel(constatBloques, "à constater", "à constater")}` : "site protégé, en pause ou à la main";
  document.querySelectorAll(".depot-metric").forEach((b) => b.classList.toggle("active", b.dataset.depotsFiltre === depotsEtat.filtre));

  $("depots-sub").textContent = c.total
    ? `${pluriel(c.actifs, "colis en contrôle", "colis en contrôle")} · ${pluriel(c.confirme, "confirmé", "confirmés")} sur ${entier(etat.affichageJours)} jours${c.attention ? ` · ${pluriel(c.attention, "à regarder", "à regarder")}` : ""}`
    : `Aucun colis dropé avec un numéro de suivi sur ${entier(etat.affichageJours)} jours`;

  rendPassageDepots(etat, c);
  rendMacDepots(etat);
  rendBandeauDepots(etat);
  rendMethodesDepots(etat);
  rendChoixDepots([...d.lignes, ...d.historique.confirmes, ...d.historique.retires]);
  rendLignesDepots();
}

// Le Mac : en ligne (il lit seul les pages officielles), ou hors ligne (les
// pages l'attendent). Le site ne lit jamais ces pages lui-meme.
function rendMacDepots(etat) {
  const mac = etat.mac || { actif: false, pagesDues: 0 };
  const box = $("depots-mac");
  const lisibles = (etat.lecture || []).filter((l) => l.active).map((l) => l.nom);
  if (!lisibles.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle("is-actif", Boolean(mac.actif));
  const pages = mac.pagesDues ? pluriel(mac.pagesDues, "page à lire", "pages à lire") : "rien à lire";
  $("depots-mac-texte").innerHTML = mac.actif
    ? `<b>Mac en ligne</b> · ${escapeHtml(mac.nom || "app Drop")} lit ${escapeHtml(lisibles.join(", "))} · ${pages}`
    : `<b>Mac hors ligne${mac.le ? ` depuis ${escapeHtml(depotIlYa(mac.le).replace("il y a ", ""))}` : ""}</b> (app Drop fermée, ou à reconnecter avec le mot de passe) · ${mac.pagesDues ? `${pluriel(mac.pagesDues, "page attend", "pages attendent")} l'app Drop du Mac (${escapeHtml(lisibles.join(", "))})` : `${escapeHtml(lisibles.join(", "))} se lisent quand l'app Drop du Mac est ouverte`}`;
  $("depots-mac-ouvrir").hidden = Boolean(mac.actif) || !mac.pagesDues;
}

function rendPassageDepots(etat, c) {
  const apis = DEPOTS_API.map((m) => etat.methodes[m]).filter((m) => m?.configure);
  $("depots-synchro-point").classList.toggle("is-busy", etat.enCours);
  $("depots-synchro").textContent = etat.enCours
    ? "Vérifications en cours…"
    : etat.derniereSynchro
      ? `Dernier passage : ${depotHeure(etat.derniereSynchro)} (${depotIlYa(etat.derniereSynchro)})`
      : "Pas encore de passage";
  const morceaux = [];
  const b = etat.dernierBilan;
  if (b && !etat.enCours) {
    const faits = [];
    if (b.verifies) faits.push(pluriel(b.verifies, "colis vérifié", "colis vérifiés"));
    if (b.nouveauxEvenements) faits.push(pluriel(b.nouveauxEvenements, "nouvel événement", "nouveaux événements"));
    if (b.erreurs) faits.push(pluriel(b.erreurs, "erreur", "erreurs"));
    if (b.reportes) faits.push(pluriel(b.reportes, "reporté", "reportés"));
    if (faits.length) morceaux.push(faits.join(" · "));
  }
  morceaux.push(etat.file.enAttente ? pluriel(etat.file.enAttente, "vérification en attente", "vérifications en attente") : "rien en attente");
  for (const m of apis) if (m.pause) morceaux.push(`${m.nom} en pause jusqu'à ${depotHeure(m.pause.jusqua)}`);
  $("depots-synchro-detail").textContent = morceaux.join(" · ");

  const bouton = $("depots-relancer");
  const enPause = apis.length && apis.every((m) => m.pause);
  bouton.disabled = !apis.length || enPause;
  bouton.title = !apis.length ? "Aucune API officielle configurée" : enPause ? "Pause demandée par le transporteur : la file reprendra seule" : "";
  bouton.setAttribute("aria-busy", etat.enCours ? "true" : "false");
  $("depots-constater").hidden = !c.aConstater;
  $("depots-constater-n").textContent = entier(c.aConstater);
}

function rendBandeauDepots(etat) {
  const lp = etat.methodes.laposte;
  const bandeau = $("depots-bandeau");
  let html = "";
  if (!lp.configure) {
    html = `${ico("info")}<span><b>L'API La Poste n'est pas configurée.</b> Ajoute la variable <code>OKAPI_KEY</code> sur le serveur (Railway) : sans elle, aucun colis n'est vérifié automatiquement.</span>`;
  } else if (lp.pause) {
    html = `${ico("lock")}<span><b>Vérifications La Poste en pause jusqu'à ${escapeHtml(depotHeure(lp.pause.jusqua))}</b> : ${escapeHtml(lp.pause.motif)}. Rien n'est forcé : les colis sans lecture passent en « Vérification bloquée », leur suivi officiel reste accessible, et la file reprend seule ensuite.</span>`;
  } else if (etat.derniereErreur) {
    html = `${ico("alert")}<span><b>Dernier passage interrompu</b> (${escapeHtml(depotHeure(etat.derniereErreur.at))}) : ${escapeHtml(etat.derniereErreur.message)}</span>`;
  }
  // une lecture automatique coupee : on le voit, et on la rallume d'un clic
  const coupees = (etat.lecture || []).filter((l) => !l.active);
  if (!html && coupees.length) {
    html =
      `${ico("info")}<span><b>Lecture automatique coupée pour ${escapeHtml(coupees.map((l) => l.nom).join(", "))}</b> : ces colis ne sont pas lus par l'app du Mac et restent à vérifier à la main.</span>` +
      coupees.map((l) => `<button class="btn btn-sm btn-primary depots-bandeau-action" type="button" data-lecture="${escapeAttr(l.code)}" data-nom="${escapeAttr(l.nom)}" data-active="0">Rallumer ${escapeHtml(l.nom)}</button>`).join("");
  }
  bandeau.hidden = !html;
  bandeau.classList.toggle("is-info", !lp.configure || (!lp.pause && !etat.derniereErreur && (etat.lecture || []).some((l) => !l.active)));
  bandeau.innerHTML = html;
}

// Une puce par transporteur present : comment ses colis sont verifies (et,
// pour les pages lues sur le Mac, l'interrupteur de lecture automatique).
function rendMethodesDepots(etat) {
  const box = $("depots-methodes");
  const lp = etat.methodes.laposte;
  const lectures = new Map((etat.lecture || []).map((l) => [l.code, l]));
  const html = etat.transporteurs
    .map((t) => {
      const lecture = lectures.get(t.code);
      let etatPuce;
      if (lecture && !lecture.active) etatPuce = ["is-manuel", "edit", "lecture coupée", "La lecture automatique sur le Mac est coupée : constat à la main"];
      else if (t.methode === "manuel") etatPuce = ["is-manuel", "edit", "à la main", "Consultation automatisée interdite par les conditions du transporteur : constat sur la page officielle"];
      else if (t.methode === "navigateur")
        etatPuce = t.pause
          ? ["is-pause", "lock", "bloqué", `Le site a affiché une vérification anti-robot : nouvel essai après ${depotHeure(t.pause.jusqua)} (ou « Tout vérifier »)`]
          : ["is-auto", "bolt", "lu sur le Mac", "La page officielle est lue par l'app Drop du Mac, seule, dès qu'elle est ouverte"];
      else {
        const api = etat.methodes[t.methode] || lp;
        if (!api.configure) etatPuce = ["is-pause", "info", "non configuré", `${api.nom} : clé manquante sur le serveur`];
        else if (api.pause) etatPuce = ["is-pause", "clock", "en pause", `Pause demandée par le transporteur jusqu'à ${depotHeure(api.pause.jusqua)}`];
        else etatPuce = ["is-auto", "bolt", "API officielle", api.nom];
      }
      const [classe, icone, texte, titre] = etatPuce;
      // un vrai bouton, qui dit ce qu'il fait (l'ancienne pastille « auto »
      // ressemblait a un statut et coupait la lecture d'un clic)
      const bascule = lecture
        ? `<button class="depot-methode-bascule${lecture.active ? "" : " is-rallumer"}" type="button" data-lecture="${escapeAttr(t.code)}" data-nom="${escapeAttr(t.nom)}" data-active="${lecture.active ? "1" : "0"}" title="${lecture.active ? "Couper la lecture automatique sur le Mac" : "Rallumer la lecture automatique sur le Mac"}">${lecture.active ? "couper" : "rallumer"}</button>`
        : "";
      return (
        `<span class="depot-methode ${classe}" title="${escapeAttr(titre)}">` +
        `<span class="carrier depot-transporteur" data-carrier="${escapeAttr(t.code)}"><i class="carrier-dot"></i>${escapeHtml(t.nom)}</span>` +
        `<span class="depot-methode-etat">${ico(icone)}${texte}</span><span class="depot-methode-n">${entier(t.colis)}</span>${bascule}</span>`
      );
    })
    .join("");
  if (box._html !== html) {
    box.innerHTML = html;
    box._html = html;
  }
  box.hidden = !html;
}

// Couper (apres confirmation) ou rallumer la lecture automatique d'un
// transporteur : depuis sa puce, le bandeau ou le detail d'un colis.
async function basculeLecture(b) {
  const active = b.dataset.active !== "1";
  const nom = b.dataset.nom || b.dataset.lecture;
  if (!active) {
    const ok = await confirmer({
      titre: `Couper la lecture automatique de ${nom} ?`,
      message: `L'app du Mac ne lira plus les pages de ${nom} : ses colis seront à vérifier à la main sur la page officielle. Tu pourras la rallumer ici.`,
      action: "Couper",
      danger: true,
    });
    if (!ok) return;
  }
  return agir(
    b,
    async () => {
      await postJSON(`/api/depots/lecture/${b.dataset.lecture}`, { active });
      await loadDepots(true);
      if (!$("depot-sheet").hidden && depotsEtat.detail) rendDetailDepot(await fetchJSON(`/api/depots/${depotsEtat.detail.colisId}`));
    },
    { succes: active ? `${nom} : lecture automatique rallumée, l'app du Mac s'en charge` : `${nom} : lecture automatique coupée, constat à la main` }
  );
}
for (const zone of ["depots-methodes", "depots-bandeau", "depot-sheet-contenu"]) {
  $(zone).addEventListener("click", (e) => {
    const b = e.target.closest("[data-lecture]");
    if (b) basculeLecture(b);
  });
}

function rendChoixDepots(lignes) {
  const remplit = (select, valeurs, tous, actuel) => {
    const html =
      `<option value="">${tous}</option>` +
      valeurs.map(([v, libelle]) => `<option value="${escapeAttr(v)}"${v === actuel ? " selected" : ""}>${escapeHtml(libelle)}</option>`).join("");
    if (select._html !== html) {
      select.innerHTML = html;
      select._html = html;
    }
  };
  const transporteurs = new Map(lignes.map((l) => [l.transporteur.code, l.transporteur.nom]));
  const expediteurs = new Map(lignes.map((l) => [l.expediteur, l.expediteur]));
  const tri = (m) => [...m].sort((a, b) => a[1].localeCompare(b[1], "fr"));
  remplit($("depots-transporteur"), tri(transporteurs), "Tous les transporteurs", depotsEtat.transporteur);
  remplit($("depots-expediteur"), tri(expediteurs), "Tous les expéditeurs", depotsEtat.expediteur);
}

const depotsHistorique = () => DEPOTS_HISTORIQUE[depotsEtat.filtre] || null;
const depotsRecherche = () => depotsEtat.recherche.replace(/\s+/g, "").toUpperCase();

// Les lignes affichees, chacune avec sa sorte : « actif » (la liste a
// trancher), « confirmes » ou « retires » (l'historique). Une recherche sur
// « Tous » fouille aussi l'historique : un numero se retrouve ou qu'il soit.
function depotsFiltrees() {
  const d = depotsEtat.donnees;
  const historique = depotsHistorique();
  const q = depotsRecherche();
  const garde = (l) =>
    (!depotsEtat.transporteur || l.transporteur.code === depotsEtat.transporteur) &&
    (!depotsEtat.expediteur || l.expediteur === depotsEtat.expediteur) &&
    (!q || l.numero.includes(q));
  if (historique) return trieDepots(d.historique[historique].filter(garde).map((l) => ({ sorte: historique, l })));
  const actifs = d.lignes
    .filter((l) => {
      if (depotsEtat.filtre === "attention" && !l.attention) return false;
      if (!["tous", "attention"].includes(depotsEtat.filtre) && l.controle.categorie !== depotsEtat.filtre) return false;
      return garde(l);
    })
    .map((l) => ({ sorte: "actif", l }));
  if (!q || depotsEtat.filtre !== "tous") return trieDepots(actifs);
  const anciens = ["confirmes", "retires"].flatMap((h) => d.historique[h].filter(garde).map((l) => ({ sorte: h, l })));
  return [...trieDepots(actifs), ...trieDepots(anciens)];
}

const dropeDe = (x) => String(x.l.dropeLe || x.l.statutInterne?.dropeLe || "");
function trieDepots(liste) {
  const tri = depotsEtat.tri;
  if (tri === "recents") return liste.sort((a, b) => dropeDe(b).localeCompare(dropeDe(a)));
  if (tri === "anciens") return liste.sort((a, b) => dropeDe(a).localeCompare(dropeDe(b)));
  if (tri === "verification") return liste.sort((a, b) => String(a.l.verifieLe || "").localeCompare(String(b.l.verifieLe || "")) || dropeDe(a).localeCompare(dropeDe(b)));
  // pas encore scannes d'abord : par statut, le plus ancien drop en tete (le plus en retard)
  const rang = (x) => (x.sorte === "actif" ? DEPOTS_RANG[x.l.controle.categorie] ?? 9 : 9);
  return liste.sort((a, b) => rang(a) - rang(b) || dropeDe(a).localeCompare(dropeDe(b)));
}

function ligneDepot(l) {
  const c = l.controle;
  const dernier = c.dernierEvenement;
  const manuel = depotManuel(l);
  const verdict = DEPOTS_COURTS[c.categorie] || c.libelle;
  // « hors délai » : dans la ligne du dessous (le badge reste court)
  const horsDelai = c.categorie === "non_confirme" && c.enRetard;
  const lu = l.verifieLe || l.essaiLe;
  const quand = manuel
    ? c.constat ? `constaté ${depotIlYa(c.constat.le)}` : "à constater"
    : lu ? `<span class="depot-mot">vérifié </span>${depotIlYa(lu)}` : `jamais<span class="depot-mot"> vérifié</span>`;
  const numero = escapeAttr(l.numero);
  return `
    <div class="depot-ligne cat-${escapeAttr(c.categorie)}${l.attention ? " attention" : ""}" data-key="${l.colisId}" data-depot="${l.colisId}">
      <div class="depot-cell depot-colis">
        <button class="depot-numero" type="button" aria-label="Détail du colis ${numero}">${numeroCoupe(l.numero)}</button>
        <span class="depot-sous"><span class="carrier depot-transporteur" data-carrier="${escapeAttr(l.transporteur.code)}"><i class="carrier-dot"></i>${escapeHtml(l.transporteur.nom)}</span> · ${escapeHtml(l.expediteur)}</span>
      </div>
      <div class="depot-cell depot-interne">
        <span class="depot-interne-statut">Dropé</span>
        <span class="depot-sous">${escapeHtml(depotHeure(l.statutInterne.dropeLe))}</span>
      </div>
      <div class="depot-cell depot-verdict">
        <span class="depot-badge cat-${escapeAttr(c.categorie)}">${ico(DEPOTS_ICONES[c.categorie] || "info")}${escapeHtml(verdict)}</span>
        ${redropPuce(l)}
        <span class="depot-sous">${horsDelai ? `<span class="depot-hors-delai">hors délai</span> · ` : ""}${escapeHtml(depotStatutTransporteur(l))}${c.suite ? ` · ${escapeHtml(c.suite.retour ? "retour" : c.suite.etape === "delivered" ? "livré" : "suite")}` : c.livre ? " · livré" : ""}</span>
      </div>
      <div class="depot-cell depot-evenement">
        <span class="depot-evenement-texte">${dernier ? escapeHtml(dernier.statut) : manuel && !c.constat ? "À constater sur la page officielle" : ""}</span>
        <span class="depot-sous">${dernier ? `${depotHeureTransporteur(dernier.le, dernier.jourSeul)}${dernier.lieu ? ` · ${escapeHtml(dernier.lieu)}` : ""}` : escapeHtml(c.raison)}</span>
      </div>
      <div class="depot-cell depot-verifie">
        <span class="depot-sous">${l.erreur ? `<span class="depot-erreur">${ico("alert")}erreur</span> · ` : ""}${quand}</span>
      </div>
      <div class="depot-actions">
        ${manuel ? "" : `<button class="icon-btn icon-btn-sm" type="button" data-depot-verifier title="Vérifier maintenant" aria-label="Vérifier ${numero} maintenant">${ico("refresh")}</button>`}
        ${l.lien ? `<a class="icon-btn icon-btn-sm" href="${escapeAttr(l.lien)}" target="_blank" rel="noopener noreferrer" title="Suivi officiel" aria-label="Suivi officiel de ${numero}">${ico("external")}</a>` : ""}
      </div>
    </div>`;
}

// Un redrop : en attente (le colis oublie est de retour « à poster »), ou
// cette ligne suit deja le redrop
function redropPuce(l) {
  if (l.redrop?.enAttente) return `<span class="depot-redrop is-attente" title="Le colis est de retour dans « À poster », à 0 €">${ico("package")}Redrop à poster</span>`;
  if (l.redrop?.de) return `<span class="depot-redrop" title="Ce colis a été redropé (le drop d'origine était oublié)">${ico("package")}Redrop</span>`;
  return "";
}

// Une ligne de l'historique : un depot prouve (sa date de confirmation et sa
// preuve), ou un numero retire de la file (sa raison, discretement).
function ligneHistorique(h) {
  const numero = escapeAttr(h.numero);
  const retire = Boolean(h.retire);
  const incorrect = retire && h.retire.incorrect;
  const cat = incorrect ? "incorrect" : retire ? "retire" : "confirme";
  const suite = h.suite ? (h.suite.retour ? "puis retour à l'expéditeur" : h.suite.etape === "delivered" ? "puis livré" : "puis suite") : h.livre ? "puis livré" : "";
  return `
    <div class="depot-ligne is-histo cat-${cat}" data-key="h${h.colisId}" data-depot="${h.colisId}">
      <div class="depot-cell depot-colis">
        <button class="depot-numero" type="button" aria-label="Détail du colis ${numero}">${numeroCoupe(h.numero)}</button>
        <span class="depot-sous"><span class="carrier depot-transporteur" data-carrier="${escapeAttr(h.transporteur.code)}"><i class="carrier-dot"></i>${escapeHtml(h.transporteur.nom)}</span> · ${escapeHtml(h.expediteur)}</span>
      </div>
      <div class="depot-cell depot-interne">
        <span class="depot-interne-statut">Dropé</span>
        <span class="depot-sous">${escapeHtml(depotHeure(h.dropeLe))}</span>
      </div>
      <div class="depot-cell depot-verdict">
        <span class="depot-badge cat-${cat}">${ico(incorrect ? "x" : retire ? "inbox" : "check")}${incorrect ? "Numéro incorrect" : retire ? "Retiré" : "Posté confirmé"}</span>
        <span class="depot-sous">${retire ? `retiré ${escapeHtml(depotIlYa(h.retire.le))}` : `confirmé ${escapeHtml(depotIlYa(h.confirmeLe))}`}</span>
      </div>
      <div class="depot-cell depot-evenement">
        <span class="depot-evenement-texte" title="${escapeAttr(retire ? h.retire.motif || "" : h.preuve?.statut || "")}">${retire ? escapeHtml(h.retire.motif || "retiré de la file") : h.preuve ? escapeHtml(h.preuve.statut) : "—"}</span>
        <span class="depot-sous">${retire ? "le colis et son étiquette sont gardés" : h.preuve ? `${depotHeureTransporteur(h.preuve.le)}${suite ? ` · ${escapeHtml(suite)}` : ""}` : ""}</span>
      </div>
      <div class="depot-cell depot-verifie"></div>
      <div class="depot-actions">
        ${retire ? `<button class="icon-btn icon-btn-sm" type="button" data-depot-verifier title="Remettre en contrôle (relire maintenant)" aria-label="Remettre ${numero} en contrôle">${ico("refresh")}</button>` : ""}
        ${h.lien ? `<a class="icon-btn icon-btn-sm" href="${escapeAttr(h.lien)}" target="_blank" rel="noopener noreferrer" title="Suivi officiel" aria-label="Suivi officiel de ${numero}">${ico("external")}</a>` : ""}
      </div>
    </div>`;
}

function rendLignesDepots() {
  const lignes = depotsFiltrees();
  const d = depotsEtat.donnees;
  const historique = depotsHistorique();
  const filtreActif = (depotsEtat.filtre !== "tous" && !historique) || depotsEtat.transporteur || depotsEtat.expediteur || depotsEtat.recherche;
  const dansHistorique = !historique && lignes.filter((x) => x.sorte !== "actif").length;
  const entete = $("depots-entete");
  const titres = historique === "retires" ? ["Colis", "FeurDrop", "Contrôle", "Raison du retrait", "", ""] : historique ? ["Colis", "FeurDrop", "Contrôle", "Preuve de dépôt", "", ""] : ["Colis", "FeurDrop", "Contrôle", "Dernier statut transporteur", "Vérifié", ""];
  const enteteHtml = titres.map((t) => `<span>${t}</span>`).join("");
  if (entete._html !== enteteHtml) {
    entete.innerHTML = enteteHtml;
    entete._html = enteteHtml;
  }
  rendListe($("depots-lignes"), lignes, {
    cle: (x) => `${x.sorte}-${x.l.colisId}`,
    html: (x) => (x.sorte === "actif" ? ligneDepot(x.l) : ligneHistorique(x.l)),
    videHtml: filtreActif
      ? vide("search", "Aucun colis ne correspond", "Change de filtre ou de recherche.")
      : historique === "retires"
        ? vide("inbox", "Aucun numéro retiré", "Un numéro que le transporteur dit inconnu à plusieurs reprises sort de la liste et apparaît ici.")
        : historique
          ? vide("check", "Aucun dépôt confirmé pour l'instant", "Un colis pris en charge par le transporteur quitte la liste et apparaît ici, avec sa preuve.")
          : vide("check", "Rien à contrôler", d.compteurs.confirme ? "Tous les dépôts sont confirmés : ils sont dans l'historique." : "Les colis dropés avec un numéro de suivi apparaîtront ici."),
  });
  const pied = [];
  if (filtreActif) pied.push(`${pluriel(lignes.length - dansHistorique, "colis affiché", "colis affichés")} sur ${entier((historique ? d.historique[historique] : d.lignes).length)}`);
  if (dansHistorique) pied.push(`${pluriel(dansHistorique, "trouvé dans l'historique", "trouvés dans l'historique")}`);
  for (const h of d.compteurs.horsControle || []) pied.push(pluriel(h.colis, `colis ${h.nom} non contrôlé`, `colis ${h.nom} non contrôlés`));
  if (d.compteurs.sansNumero) pied.push(`${pluriel(d.compteurs.sansNumero, "colis dropé sans numéro de suivi lisible", "colis dropés sans numéro de suivi lisible")} (non contrôlables)`);
  $("depots-pied").textContent = pied.join(" · ");
}

// --- Passages ------------------------------------------------------------------------

function suisPassageDepots() {
  if (depotsEtat.suiviPassage) return;
  const debut = Date.now();
  depotsEtat.suiviPassage = setInterval(async () => {
    await loadDepots(true);
    const fini = !depotsEtat.donnees?.etat.enCours;
    if (fini || Date.now() - debut > 10 * 60 * 1000 || currentView !== "depots") {
      clearInterval(depotsEtat.suiviPassage);
      depotsEtat.suiviPassage = null;
      if (fini && currentView === "depots") toast("Vérifications terminées", "info");
    }
  }, 3000);
}

$("depots-relancer").addEventListener("click", (e) =>
  agir(
    e.currentTarget,
    async () => {
      await postJSON("/api/depots/relancer");
      await loadDepots(true);
      suisPassageDepots();
    },
    { succes: "Vérifications relancées, au rythme de chaque transporteur : la page se met à jour au fil de l'eau" }
  )
);

// --- « Tout vérifier » : la campagne -------------------------------------------------------

function rendCampagne(etat) {
  depotsEtat.campagne = etat;
  const panneau = $("depots-campagne");
  const c = etat?.campagne;
  // une campagne finie depuis longtemps (ou masquee) ne s'affiche plus
  const recente = c && (c.statut === "active" || Date.now() - dateServeur(c.finLe || c.creeLe).getTime() < 6 * 3600 * 1000);
  if (!c || !recente || depotsEtat.campagneMasquee === c.id) {
    panneau.hidden = true;
    $("depots-tout").disabled = false;
    return;
  }
  panneau.hidden = false;
  // une campagne arretee : ce qu'elle n'a pas eu le temps de lire reste a faire
  const n = { ...etat.compteurs, restants: etat.compteurs.restants + etat.compteurs.annules };
  const active = c.statut === "active";
  panneau.classList.toggle("is-active", active);
  $("depots-tout").disabled = active;
  $("depots-tout").querySelector("span").textContent = active ? "Vérification en cours…" : "Tout vérifier";
  for (const k of ["total", "verifies", "restants", "confirmes", "nonConfirmes", "incorrects", "bloques", "erreurs", "aConstater"]) {
    const el = $(`campagne-n-${k}`);
    if (el._valeur !== (n[k] || 0)) compte(el, n[k] || 0);
    el.parentElement.classList.toggle("is-zero", !n[k] && !["total", "verifies", "restants"].includes(k));
  }
  const faits = n.total - n.restants;
  $("campagne-barre").style.setProperty("--p", n.total ? (faits / n.total).toFixed(4) : 1);
  const mac = etat.agent;
  const macActif = mac?.actif;
  $("campagne-titre").textContent = active ? "Vérification de tous les colis" : c.statut === "annulee" ? "Vérification annulée" : "Vérification terminée";
  let sous;
  if (active && etat.attendMac) {
    sous = macActif ? `L'app Drop du Mac lit les pages officielles (${escapeHtml(mac.nom)})…` : "En attente de l'app Drop sur le Mac : les pages officielles (Mondial Relay, GLS…) seront lues dès qu'elle sera ouverte.";
  } else if (active) {
    sous = "Les API officielles vérifient leurs colis…";
  } else {
    sous = `${c.statut === "annulee" ? "Arrêtée" : "Finie"} ${depotIlYa(c.finLe)} · ${pluriel(n.verifies, "colis vérifié", "colis vérifiés")}`;
  }
  $("campagne-sous").innerHTML = sous;
  $("campagne-app").hidden = !(active && etat.attendMac && !macActif);
  $("campagne-annuler").hidden = !active;
  $("campagne-fermer").hidden = active;
  $("campagne-transporteurs").innerHTML = etat.parTransporteur
    .map((t) => {
      const methode = t.methode === "navigateur" ? "Mac" : DEPOTS_API.includes(t.methode) ? "API" : "à la main";
      const detail = t.restants
        ? `${entier(t.faits)} / ${entier(t.total)}`
        : [t.faits && `${entier(t.faits)} vérifié${t.faits > 1 ? "s" : ""}`, t.bloques && `${entier(t.bloques)} bloqué${t.bloques > 1 ? "s" : ""}`, t.erreurs && `${entier(t.erreurs)} erreur${t.erreurs > 1 ? "s" : ""}`, t.aConstater && `${entier(t.aConstater)} à constater`, t.annules && `${entier(t.annules)} pas ${t.annules > 1 ? "vérifiés" : "vérifié"}`]
            .filter(Boolean)
            .join(" · ") || "—";
      const enCours = t.restants && active && (t.methode !== "navigateur" || macActif);
      return `
        <div class="campagne-ligne${t.bloques ? " is-bloque" : ""}${enCours ? " is-encours" : ""}">
          <span class="carrier depot-transporteur" data-carrier="${escapeAttr(t.code)}"><i class="carrier-dot"></i>${escapeHtml(t.nom)}</span>
          <span class="campagne-methode">${methode}</span>
          <span class="campagne-detail">${detail}</span>
          ${t.message ? `<span class="campagne-message" title="${escapeAttr(t.message)}">${escapeHtml(insecable(t.message))}</span>` : ""}
          <span class="campagne-mini" style="--p:${t.total ? ((t.total - t.restants - t.annules) / t.total).toFixed(3) : 1}"></span>
        </div>`;
    })
    .join("");
}

function suisCampagne() {
  if (depotsEtat.suiviCampagne) return;
  depotsEtat.suiviCampagne = setInterval(async () => {
    if (currentView !== "depots" || document.hidden) return;
    try {
      const etat = await fetchJSON("/api/depots/campagne", {}, { essais: 1 });
      const avant = depotsEtat.campagne?.compteurs?.verifies;
      rendCampagne(etat);
      // de nouveaux resultats : les lignes et les compteurs suivent
      if (etat.compteurs?.verifies !== avant || etat.campagne?.statut !== "active") loadDepots(true);
      if (etat.campagne?.statut !== "active") {
        clearInterval(depotsEtat.suiviCampagne);
        depotsEtat.suiviCampagne = null;
        const n = etat.compteurs;
        toast(
          `Vérification terminée : ${pluriel(n.confirmes, "posté confirmé", "postés confirmés")}, ${pluriel(n.nonConfirmes, "pas encore scanné", "pas encore scannés")}${n.incorrects ? `, ${pluriel(n.incorrects, "numéro incorrect", "numéros incorrects")}` : ""}${n.bloques ? `, ${pluriel(n.bloques, "bloqué", "bloqués")}` : ""}`,
          "success"
        );
      }
    } catch {
      /* la prochaine fois */
    }
  }, 2000);
}

$("depots-tout").addEventListener("click", (e) =>
  agir(
    e.currentTarget,
    async () => {
      depotsEtat.campagneMasquee = 0;
      const etat = await postJSON("/api/depots/campagne", {});
      rendCampagne(etat);
      suisCampagne();
      return etat;
    },
    { succes: (etat) => (etat.compteurs?.total ? `${pluriel(etat.compteurs.total, "colis à vérifier", "colis à vérifier")} : c'est parti` : "Rien à vérifier : tous les dépôts sont déjà confirmés ou lus à l'instant") }
  )
);
$("campagne-annuler").addEventListener("click", (e) =>
  agir(
    e.currentTarget,
    async () => {
      rendCampagne(await postJSON("/api/depots/campagne/annuler", {}));
      loadDepots(true);
    },
    { succes: "Vérification annulée : ce qui a été lu est gardé" }
  )
);
$("campagne-fermer").addEventListener("click", () => {
  depotsEtat.campagneMasquee = depotsEtat.campagne?.campagne?.id || 0;
  $("depots-campagne").hidden = true;
});

// --- Filtres -----------------------------------------------------------------------------

function choisisFiltreDepots(filtre) {
  depotsEtat.filtre = filtre;
  document.querySelectorAll("#depots-filtres .journal-filtre").forEach((b) => {
    const actif = b.dataset.filtre === filtre;
    b.classList.toggle("active", actif);
    b.setAttribute("aria-selected", String(actif));
  });
  document.querySelectorAll(".depot-metric").forEach((b) => b.classList.toggle("active", b.dataset.depotsFiltre === filtre));
  rendLignesDepots();
}

$("depots-filtres").addEventListener("click", (e) => {
  const b = e.target.closest(".journal-filtre");
  if (b) choisisFiltreDepots(b.dataset.filtre);
});
document.querySelectorAll(".depot-metric").forEach((b) =>
  b.addEventListener("click", () => {
    choisisFiltreDepots(depotsEtat.filtre === b.dataset.depotsFiltre ? "tous" : b.dataset.depotsFiltre);
    $("depots-lignes").scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  })
);
$("depots-transporteur").addEventListener("change", (e) => {
  depotsEtat.transporteur = e.target.value;
  rendLignesDepots();
});
$("depots-expediteur").addEventListener("change", (e) => {
  depotsEtat.expediteur = e.target.value;
  rendLignesDepots();
});
$("depots-tri").addEventListener("change", (e) => {
  depotsEtat.tri = e.target.value;
  rendLignesDepots();
});
let depotsRechercheMinuteur = null;
$("depots-recherche").addEventListener("input", (e) => {
  clearTimeout(depotsRechercheMinuteur);
  depotsRechercheMinuteur = setTimeout(() => {
    depotsEtat.recherche = e.target.value;
    rendLignesDepots();
  }, 120);
});

// --- Detail d'un colis --------------------------------------------------------------------

function evenementDepot(e, preuve) {
  const estPreuve = preuve && e.survenuLe === preuve.le && e.code === preuve.code;
  const manuel = e.source === "manuel";
  const statut = e.libelle || DEPOTS_ETAPES[e.etape] || e.code || "—";
  const origine = manuel
    ? "constat sur la page officielle"
    : e.source === "navigateur"
      ? "page officielle lue sur le Mac"
      : `${{ ups: "API UPS", dhl: "API DHL" }[e.source] || "La Poste"} · ${e.code || "?"}${e.etape === "unknown" ? " (code non reconnu)" : ""}`;
  return `
    <li class="depot-evt${estPreuve ? " is-preuve" : ""}${e.incident || e.etape === "exception" ? " is-suite" : ""}${manuel ? " is-manuel" : ""}">
      <span class="depot-evt-point" aria-hidden="true"></span>
      <div class="depot-evt-corps">
        <span class="depot-evt-statut">${escapeHtml(statut)}${estPreuve ? `<span class="depot-evt-preuve">preuve de dépôt</span>` : ""}</span>
        <span class="depot-evt-meta">${depotHeureTransporteur(e.survenuLe, e.jourSeul)}${e.lieu ? ` · ${escapeHtml(e.lieu)}` : ""}</span>
        <span class="depot-evt-code">${escapeHtml(origine)}</span>
      </div>
    </li>`;
}

// Les boutons de constat : pour les transporteurs a verifier a la main, et
// pour un colis La Poste que l'API ne permet pas de trancher.
function constatDepot(d) {
  const c = d.controle;
  const manuel = d.transporteur.methode === "manuel";
  if (!manuel && !["bloque", "a_verifier"].includes(c.categorie) && !c.constat) return "";
  // (pour un transporteur a la main, la raison est deja dite en tete)
  const aide = manuel
    ? ""
    : d.transporteur.methode === "navigateur"
      ? "La lecture automatique n'a pas pu trancher pour ce colis : tu peux noter ce que montre la page officielle. "
      : "L'API officielle ne permet pas de trancher pour ce colis : tu peux noter ce que montre la page officielle. ";
  return `
    <section class="depot-constat">
      <h3 class="depot-detail-titre">Constat sur la page officielle</h3>
      <p class="depot-constat-aide">${aide}Ouvre le suivi officiel, puis note ce que tu y vois :</p>
      <div class="depot-constat-choix">
        <button class="btn btn-sm depot-constat-btn cat-non_confirme" type="button" data-constat="etiquette">${ico("clock")}Étiquette créée</button>
        <button class="btn btn-sm depot-constat-btn cat-non_confirme" type="button" data-constat="pas_encore">${ico("clock")}En attente de dépôt</button>
        <button class="btn btn-sm depot-constat-btn cat-confirme" type="button" data-constat="pris">${ico("check")}Pris en charge</button>
        <button class="btn btn-sm depot-constat-btn cat-confirme" type="button" data-constat="transit">${ico("check")}En transit</button>
        <button class="btn btn-sm depot-constat-btn cat-confirme" type="button" data-constat="livre">${ico("check")}Livré</button>
        <button class="btn btn-sm depot-constat-btn cat-a_verifier" type="button" data-constat="inconnu">${ico("alert")}Statut inconnu</button>
        <button class="btn btn-sm depot-constat-btn cat-bloque" type="button" data-constat="bloque">${ico("alert")}Page bloquée</button>
        <button class="btn btn-sm depot-constat-btn cat-a_verifier" type="button" data-constat="probleme">${ico("alert")}Problème</button>
      </div>
      <p class="depot-constat-aide">Seuls « Pris en charge », « En transit » et « Livré » confirment le dépôt.</p>
      ${c.constat ? `<button class="depot-constat-annule" type="button" data-constat="annule">Effacer le constat (${escapeHtml(depotIlYa(c.constat.le))})</button>` : ""}
    </section>`;
}

// le transporteur de ce colis se lit sur le Mac, mais sa lecture est coupee
function rallumerDepot(d) {
  const lecture = (depotsEtat.donnees?.etat.lecture || []).find((l) => l.code === d.transporteur.code);
  if (!lecture || lecture.active) return "";
  return `
    <div class="depots-bandeau is-info depot-rallumer">${ico("info")}<span>La lecture automatique de <b>${escapeHtml(lecture.nom)}</b> est coupée : l'app du Mac ne lit pas sa page.</span>
      <button class="btn btn-sm btn-primary depots-bandeau-action" type="button" data-lecture="${escapeAttr(lecture.code)}" data-nom="${escapeAttr(lecture.nom)}" data-active="0">Rallumer</button>
    </div>`;
}

function rendDetailDepot(d) {
  depotsEtat.detail = d;
  const c = d.controle;
  const manuel = d.transporteur.methode === "manuel";
  const serie = depotsEtat.serie;
  $("depot-sheet-titre").textContent = d.numero || "Colis";
  $("depot-sheet-serie").textContent = serie ? `${serie.position + 1} / ${serie.ids.length}` : "";
  const lien = $("depot-lien");
  const url = d.liens?.transporteur || d.liens?.page;
  lien.hidden = !url;
  if (url) lien.href = url;
  const preuve = c.preuve ? { le: c.preuve.le, code: c.preuve.code } : null;
  const verifie = manuel
    ? c.constat
      ? `constaté ${depotIlYa(c.constat.le)}`
      : "jamais (à la main)"
    : d.enAttenteDuMac
      ? "le Mac va lire la page officielle"
      : `${depotIlYa(d.verifieLe || d.essaiLe)}${d.prochaineLe ? ` · prochaine ${depotHeure(d.prochaineLe)}` : ""}`;
  const methode = DEPOTS_LECTURES[d.lecture?.methode] || DEPOTS_LECTURES[d.transporteur.methode];
  const suite = c.suite
    ? `<div class="depot-detail-suite"><dt>Après la prise en charge</dt><dd>${escapeHtml(c.suite.libelle || "")}${c.suite.le ? ` · ${depotHeureTransporteur(c.suite.le)}` : ""}<span class="depot-sous"> — sans effet sur le dépôt, déjà prouvé</span></dd></div>`
    : "";
  // retire de la liste (numero inconnu) : on le dit d'abord, le verdict suit
  const tete = d.retire
    ? `<span class="depot-badge cat-${d.retire.incorrect ? "incorrect" : "retire"}">${ico(d.retire.incorrect ? "x" : "inbox")}${d.retire.incorrect ? "Numéro incorrect · retiré de la liste" : "Retiré de la liste"}</span>
      <p class="depot-detail-raison">${escapeHtml(d.retire.motif || "Retiré de la file de contrôle")}. Le colis et son étiquette sont gardés ; « Vérifier » le remet en contrôle.</p>`
    : `<span class="depot-badge cat-${escapeAttr(c.categorie)}">${ico(DEPOTS_ICONES[c.categorie] || "info")}${escapeHtml(c.libelle)}</span>${redropPuce(d)}
      <p class="depot-detail-raison">${escapeHtml(c.raison)}</p>`;
  const redrop = d.redrop?.enAttente
    ? `<div class="depots-bandeau is-info depot-redrop-bandeau">${ico("package")}<span><b>Redrop à poster</b> : le colis est de retour dans « À poster », à 0 €. Son suivi reprendra après son nouveau drop.</span></div>`
    : "";
  $("depot-sheet-contenu").innerHTML = `
    <div class="depot-detail-tete">
      ${tete}
    </div>
    <dl class="depot-detail-grille">
      <div><dt>FeurDrop</dt><dd>Dropé le ${escapeHtml(depotHeure(d.statutInterne.dropeLe))}</dd></div>
      <div><dt>Transporteur</dt><dd><span class="carrier depot-transporteur" data-carrier="${escapeAttr(d.transporteur.code)}"><i class="carrier-dot"></i>${escapeHtml(d.transporteur.nom)}</span></dd></div>
      <div><dt>Expéditeur</dt><dd>${escapeHtml(d.expediteur)}</dd></div>
      <div><dt>Vérification</dt><dd>${escapeHtml(methode)}${d.lecture?.par ? ` · ${escapeHtml(d.lecture.par)}` : ""}</dd></div>
      <div><dt>Statut transporteur</dt><dd>${escapeHtml(d.lecture?.statutBrut || depotStatutTransporteur(d))}</dd></div>
      <div><dt>Vérifié</dt><dd>${escapeHtml(verifie)}</dd></div>
      ${c.categorie === "confirme" && d.confirmeLe ? `<div><dt>Confirmé</dt><dd>${escapeHtml(depotHeure(d.confirmeLe))} · sorti de la liste</dd></div>` : ""}
      ${d.retire ? `<div><dt>Retiré de la liste</dt><dd>${escapeHtml(depotHeure(d.retire.le))}</dd></div><div><dt>Dernier verdict</dt><dd>${escapeHtml(c.libelle)}</dd></div>` : ""}
      ${suite}
      ${d.erreur ? `<div class="depot-detail-erreur"><dt>Dernière erreur</dt><dd>${escapeHtml(d.erreur.message)}</dd></div>` : ""}
    </dl>
    ${redrop}
    ${rallumerDepot(d)}
    ${constatDepot(d)}
    <h3 class="depot-detail-titre">Chronologie</h3>
    ${
      d.evenements?.length
        ? `<ol class="depot-chrono">${d.evenements.map((e) => evenementDepot(e, preuve)).join("")}</ol>`
        : vide(
            "clock",
            "Aucun événement pour l'instant",
            manuel
              ? "Rien n'est lu automatiquement chez ce transporteur."
              : d.transporteur.methode === "navigateur"
                ? "La page officielle n'a pas encore été lue par le Mac."
                : "Le transporteur n'a encore rien remonté pour ce numéro."
          )
    }`;
  $("depot-verifier-un").hidden = manuel;
  // Redrop : un colis dropé jamais pris en charge (oublie) ; pas un depot prouve
  $("depot-redrop").hidden = c.categorie === "confirme" || Boolean(d.redrop?.enAttente);
  const api = depotsEtat.donnees?.etat.methodes[d.transporteur.methode];
  $("depot-verifier-un").disabled = DEPOTS_API.includes(d.transporteur.methode) && (!api?.configure || Boolean(api?.pause));
  $("depot-suivant").hidden = !serie;
}

let detailDemande = null; // le dernier colis touche : une reponse plus lente ne le remplace pas
async function ouvreDetailDepot(colisId) {
  detailDemande = colisId;
  try {
    const d = await fetchJSON(`/api/depots/${colisId}`);
    if (detailDemande !== colisId) return;
    rendDetailDepot(d);
  } catch (err) {
    if (detailDemande === colisId) toast(err.message || "Détail indisponible", "error");
    return;
  }
  ouvreFeuille($("depot-sheet"));
}

function fermeDetailDepot() {
  depotsEtat.serie = null;
  fermeFeuille($("depot-sheet"));
}

// « Vérifier » : une lecture tout de suite (le serveur refuse poliment si La
// Poste a demande une pause, ou si le colis vient d'etre lu).
function verifieDepot(colisId, bouton) {
  return agir(
    bouton,
    async () => {
      const d = await postJSON(`/api/depots/${colisId}/verifier`, {}, { delai: 45000 });
      if (!$("depot-sheet").hidden && depotsEtat.detail?.colisId === d.colisId) rendDetailDepot(d);
      loadDepots(true);
      if (d.enAttenteDuMac) suisCampagne();
      return d;
    },
    { succes: (d) => (d.enAttenteDuMac ? `${d.numero} : l'app Drop du Mac va lire la page officielle` : `${d.numero} : ${d.controle.libelle.toLowerCase()}${d.controle.categorie === "confirme" ? " (dans l'historique)" : ""}`) }
  );
}

$("depots-lignes").addEventListener("click", (e) => {
  if (e.target.closest("a")) return; // le suivi officiel s'ouvre dans un onglet
  const ligne = e.target.closest("[data-depot]");
  if (!ligne) return;
  const verifier = e.target.closest("[data-depot-verifier]");
  if (verifier) verifieDepot(ligne.dataset.depot, verifier);
  else ouvreDetailDepot(ligne.dataset.depot);
});
$("depot-sheet").addEventListener("click", (e) => {
  if (e.target.closest("[data-depot-fermer]")) fermeDetailDepot();
});
$("depot-verifier-un").addEventListener("click", (e) => {
  const id = depotsEtat.detail?.colisId;
  if (id) verifieDepot(id, e.currentTarget);
});

// « Redrop » : le colis a ete oublie. Il revient dans « À poster » a 0 € ;
// son suivi et son historique restent, rien d'autre ne bouge. Rejoue, le
// serveur rend le meme redrop (jamais deux).
$("depot-redrop").addEventListener("click", async (e) => {
  const d = depotsEtat.detail;
  if (!d) return;
  const bouton = e.currentTarget;
  const ok = await confirmer({
    titre: "Redrop ce colis ?",
    message: `${d.numero} (${d.expediteur}) revient dans « À poster », à 0 € pour cette opération. Son suivi et son historique sont gardés.`,
    action: "Redrop",
  });
  if (!ok) return;
  agir(
    bouton,
    async () => {
      const r = await postJSON(`/api/depots/${d.colisId}/redrop`, {});
      rendDetailDepot(r);
      loadDepots(true);
      // le dashboard (« À poster ») suit
      renderCache.clear();
      refreshAll().catch(() => {});
      return r;
    },
    { succes: (r) => (r.deja ? `${r.numero} : déjà de retour dans « À poster »` : `${r.numero} : de retour dans « À poster » (0 €)`), eclats: { nombre: 8, force: 0.6 } }
  );
});

// --- Constats a la main, un colis apres l'autre ------------------------------------------

async function suivantSerie() {
  const s = depotsEtat.serie;
  if (!s) return false;
  if (s.position + 1 >= s.ids.length) {
    fermeDetailDepot();
    toast("Tous les colis à constater sont passés", "info");
    return true;
  }
  s.position += 1;
  await ouvreDetailDepot(s.ids[s.position]);
  return true;
}

$("depot-sheet-contenu").addEventListener("click", (e) => {
  const b = e.target.closest("[data-constat]");
  const id = depotsEtat.detail?.colisId;
  if (!b || !id) return;
  agir(
    b,
    async () => {
      const d = await postJSON(`/api/depots/${id}/constat`, { resultat: b.dataset.constat });
      loadDepots(true);
      if (!(b.dataset.constat !== "annule" && (await suivantSerie()))) rendDetailDepot(d);
      return d;
    },
    { succes: (d) => `${d.numero} : ${d.controle.libelle.toLowerCase()}` }
  );
});
$("depot-suivant").addEventListener("click", () => suivantSerie());
$("depots-constater").addEventListener("click", () => {
  const ids = (depotsEtat.donnees?.lignes || []).filter((l) => l.aConstater).map((l) => l.colisId);
  if (!ids.length) return;
  depotsEtat.serie = { ids, position: 0 };
  ouvreDetailDepot(ids[0]);
});

$("depots-link").addEventListener("click", () => switchView("depots"));
$("depots-back").addEventListener("click", () => switchView("dashboard"));
