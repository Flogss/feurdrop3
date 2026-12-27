// ============================================================================
// DROP.ctrl -- le dashboard
// Le site doit sembler vivant : chaque geste a un retour (onde au toucher,
// roue pendant l'appel, coche et etincelles a la fin), les chiffres montent
// pour de vrai, les pages se croisent au lieu de se remplacer, et rien ne
// s'anime pour rien -- seul ce qui vient de changer bouge.
// ============================================================================

const $ = (id) => document.getElementById(id);
const attends = (ms) => new Promise((r) => setTimeout(r, ms));

// « 1 234 » : l'espace fine d'Intl se devine a peine dans la police du
// systeme, une insecable ordinaire separe vraiment les milliers
const nombreFr = (options) => {
  const f = new Intl.NumberFormat("fr-FR", options);
  return { format: (n) => f.format(n).replace(/\u202f/g, "\u00a0") };
};
const nf2 = nombreFr({ minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = nombreFr({ maximumFractionDigits: 0 });
const euro = (n) => `${nf2.format(Number(n) || 0)} €`;
// Les cartes du dashboard sont etroites : au-dela de 1000 € on laisse tomber
// les centimes pour que le montant tienne en entier.
const euroCompact = (n) =>
  Math.abs(Number(n) || 0) >= 1000 ? `${nf0.format(Math.round(Number(n) || 0))} €` : euro(n);
const entier = (n) => nf0.format(Math.round(Number(n) || 0));
const pluriel = (n, mot, motPluriel = `${mot}s`) => `${entier(n)} ${Number(n) > 1 ? motPluriel : mot}`;
// sans centimes quand ils n'apportent rien : graphiques serres, cumuls
const euroGraphe = (v) => (v >= 100 || Number.isInteger(Math.round(v * 100) / 100) ? `${entier(v)} €` : euro(v));

const DAY_LABELS = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
// Le violet d'abord, puis des teintes qui se distinguent bien de lui.
const CATEGORICAL_COLORS = ["#9162ff", "#40d0d6", "#ff7ac6", "#c4aaff", "#78b0ff", "#ffb048", "#6e40f0", "#5ee6b0"];
const CARRIER_LABELS = {
  MR: "Mondial Relay",
  LP: "La Poste",
  CHRONO: "Chronopost",
  UPS: "UPS",
  DPD: "DPD",
  GLS: "GLS",
  DHL: "DHL",
  BJ: "BJ (boîtes jaunes)",
  // les categories des speciaux et des poids (leur ligne a part dans « À poster »)
  SPECIAL: "Spéciaux",
  POIDS: "Poids",
  Inconnu: "Non reconnu",
};

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const avecSouris = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

const ico = (nom, classe = "") =>
  `<svg class="icon${classe ? ` ${classe}` : ""}" aria-hidden="true"><use href="#i-${nom}"/></svg>`;

// un texte du serveur : son « : », son « ? » ou son « ×3 » ne part pas seul a la ligne
const insecable = (texte) => String(texte).replace(/ (?=[:;!?»×])/g, "\u00a0");

function escapeHtml(str) {
  // null / undefined : rien (et non « null » a l'ecran), comme sur les pages bordereaux
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function escapeAttr(str) { return escapeHtml(str); }

// Courbes de temps, partagees par tout ce qui s'anime en JS.
const easeOutCubic = (p) => 1 - Math.pow(1 - p, 3);
const easeOutQuart = (p) => 1 - Math.pow(1 - p, 4);
const easeInOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const easeOutBack = (p, s = 1.5) => 1 + (s + 1) * Math.pow(p - 1, 3) + s * Math.pow(p - 1, 2);

// --- Reseau -------------------------------------------------------------------
// Un appel qui traine finit en erreur au lieu de pendre ; une lecture qui
// echoue sur le reseau est retentee une fois avant d'abandonner.

class ErreurReseau extends Error {}

// La session : un cookie HttpOnly que cette page ne voit pas. Ce qu'elle voit,
// c'est le jeton anti-CSRF (un second cookie, signe par le serveur) : toute
// ecriture vers le serveur le renvoie en en-tete, sans quoi elle est refusee.
// Une session expiree (72 h) ou revoquee renvoie a la page de connexion.
const jetonCsrf = () => (/(?:^|;\s*)(?:__Host-)?feurdrop_csrf=([^;]+)/.exec(document.cookie) || [])[1] || "";
let sessionPerdue = false;
// Les ecritures qui changent le dashboard (stock, colis, tournee, impression,
// expediteurs, dettes, codes) : compteur monte au depart ET a l'arrivee de
// chacune. Une lecture qui en a croise une (`lectureFraiche`) arrive peut-etre
// avec l'etat d'avant : elle est ignoree, la relecture qui suit l'ecriture fait
// foi. Sans ca, le rafraichissement de 5 s parti juste avant un appui sur
// « + » remettait l'ancien stock pendant quelques secondes (B03).
let ecrituresDashboard = 0;
const ECRITURES_DASHBOARD = /^\/api\/(stock|colis|tour|print|senders|debts|special)\b/;
const instantLecture = () => ecrituresDashboard;
const lectureFraiche = (instant) => instant === ecrituresDashboard;
{
  const fetchServeur = window.fetch.bind(window);
  window.fetch = async (ressource, opts = {}) => {
    const url = new URL(typeof ressource === "string" ? ressource : ressource.url, location.href);
    const ici = url.origin === location.origin;
    const methode = String(opts.method || ressource.method || "GET").toUpperCase();
    if (ici && methode !== "GET" && methode !== "HEAD") {
      const entetes = new Headers(opts.headers || {});
      entetes.set("X-CSRF-Token", jetonCsrf());
      opts = { ...opts, headers: entetes };
    }
    const ecrit = ici && methode !== "GET" && methode !== "HEAD" && ECRITURES_DASHBOARD.test(url.pathname);
    if (ecrit) ecrituresDashboard += 1;
    let reponse;
    try {
      reponse = await fetchServeur(ressource, opts);
    } finally {
      if (ecrit) ecrituresDashboard += 1;
    }
    if (ici && reponse.status === 401 && url.pathname.startsWith("/api/") && !sessionPerdue) {
      sessionPerdue = true;
      location.replace("/connexion");
    }
    return reponse;
  };
}

async function fetchJSON(url, opts = {}, { delai = 12000, essais } = {}) {
  const lecture = !opts.method || opts.method === "GET";
  const maxEssais = essais ?? (lecture ? 2 : 1);
  for (let essai = 1; ; essai++) {
    const ctrl = new AbortController();
    const minuteur = setTimeout(() => ctrl.abort(), delai);
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      // le corps est lu SOUS le meme delai : une reponse qui arrive au
      // compte-gouttes ne tient pas un chargement indefiniment
      if (!res.ok) {
        const message = (await res.json().catch(() => ({}))).error || res.statusText;
        clearTimeout(minuteur);
        throw new Error(message);
      }
      const corps = await res.json();
      clearTimeout(minuteur);
      return corps;
    } catch (err) {
      clearTimeout(minuteur);
      const reseau = err.name === "AbortError" || err instanceof TypeError;
      if (!reseau) throw err;
      if (essai < maxEssais) {
        await attends(700 * essai);
        continue;
      }
      throw new ErreurReseau(err.name === "AbortError" ? "Le serveur met trop de temps à répondre" : "Connexion impossible");
    }
  }
}

const postJSON = (url, corps, options) =>
  fetchJSON(
    url,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps || {}) },
    { delai: 30000, ...options }
  );

// Une operation qui compte (ajout de colis, stock) porte une cle unique : si le
// reseau coupe, on la renvoie (jusqu'a 3 fois) sans risque de la compter deux
// fois -- le serveur reconnait la cle et rejoue sa premiere reponse.
const cleOperation = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const postOperation = (url, corps) =>
  fetchJSON(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": cleOperation() },
      body: JSON.stringify(corps || {}),
    },
    { delai: 20000, essais: 3 }
  );

// --- Retour haptique -----------------------------------------------------------
// Android sait vibrer. L'iPhone non, mais basculer un interrupteur natif le
// fait tressaillir : on en garde un, invisible, juste pour ca.
const surIPhone = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
function haptique() {
  if (navigator.vibrate) {
    navigator.vibrate(8);
    return;
  }
  if (!surIPhone) return;
  const avant = document.activeElement;
  document.querySelector("label.haptique")?.click();
  // l'interrupteur ne doit pas voler le focus d'un champ en cours de saisie
  if (document.activeElement?.id === "haptique" && avant?.focus) avant.focus({ preventScroll: true });
}

// --- Son des nouveaux colis ----------------------------------------------------
// Le "cha-ching" de Shopify, version maison : il sonne des que des colis
// arrivent, quelle que soit la page ouverte. Les navigateurs ne laissent
// jouer un son qu'apres un geste : le premier appui sur la page ouvre le canal
// audio (et charge le son), les suivants le reveillent s'il s'est endormi.
const son = { ctx: null, buffer: null, chargement: null };
const sonActif = () => localStorage.getItem("drop.son") !== "0";

function preparerSon() {
  if (!son.ctx) {
    const Contexte = window.AudioContext || window.webkitAudioContext;
    if (!Contexte) return;
    son.ctx = new Contexte();
  }
  if (son.ctx.state !== "running") son.ctx.resume().catch(() => {});
  if (!son.buffer && !son.chargement) {
    son.chargement = fetch("/cha-ching.m4a")
      .then((r) => r.arrayBuffer())
      .then((octets) => son.ctx.decodeAudioData(octets))
      .then((tampon) => (son.buffer = tampon))
      .catch(() => (son.chargement = null));
  }
}
for (const geste of ["pointerdown", "keydown"]) document.addEventListener(geste, preparerSon, { passive: true, capture: true });

async function chaChing({ force = false } = {}) {
  if ((!force && !sonActif()) || !son.ctx) return;
  try {
    if (son.ctx.state !== "running") await son.ctx.resume();
    if (!son.buffer) await son.chargement;
  } catch {
    return;
  }
  if (!son.buffer || son.ctx.state !== "running") return;
  const source = son.ctx.createBufferSource();
  source.buffer = son.buffer;
  const volume = son.ctx.createGain();
  volume.gain.value = 0.9;
  source.connect(volume).connect(son.ctx.destination);
  source.start();
}

// Le dernier nombre de colis en attente connu : toute hausse fait cha-ching.
let dernierEnAttente = null;
function noteEnAttente(n) {
  const hausse = dernierEnAttente !== null && n > dernierEnAttente;
  dernierEnAttente = n;
  if (hausse) chaChing();
  return hausse;
}

// --- Retours d'action ---------------------------------------------------------

const TOAST_ICONES = { success: "check", error: "alert", info: "info" };

// `lien` : le message devient un lien (un PDF a ouvrir d'un appui)
function toast(message, type = "success", duree = type === "error" ? 5200 : 3400, { lien } = {}) {
  const pile = $("toasts");
  const el = document.createElement(lien ? "a" : "div");
  // la classe d'abord : `className =` remplacerait celles posees avant
  el.className = `toast toast-${type}`;
  if (lien) {
    el.href = lien;
    el.target = "_blank";
    el.rel = "noopener";
    el.classList.add("toast-lien");
  }
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.innerHTML = `<span class="toast-icon">${ico(TOAST_ICONES[type] || "info")}</span><span></span><span class="toast-temps"></span>`;
  el.children[1].textContent = insecable(message);
  el.lastChild.style.animationDuration = `${duree}ms`;
  // le meme message deja a l'ecran : il est remplace, pas empile
  for (const t of [...pile.children]) if (t.children[1].textContent === el.children[1].textContent) t.remove();
  pile.appendChild(el);
  // trois messages au plus : le plus ancien laisse sa place
  while (pile.children.length > 3) pile.firstElementChild.remove();

  const ferme = () => {
    if (el.classList.contains("out")) return;
    el.classList.add("out");
    setTimeout(() => el.remove(), 260);
  };
  el.addEventListener("click", ferme);
  setTimeout(ferme, duree);
}

function occupe(bouton, oui) {
  if (!bouton) return;
  if (oui) {
    bouton.setAttribute("aria-busy", "true");
    bouton.disabled = true;
  } else {
    bouton.removeAttribute("aria-busy");
    bouton.disabled = false;
  }
}

// relance une animation CSS portee par une classe
function rejoue(el, classe, duree) {
  if (!el?.isConnected) return;
  el.classList.remove(classe);
  void el.offsetWidth;
  el.classList.add(classe);
  clearTimeout(el[`_t_${classe}`]);
  el[`_t_${classe}`] = setTimeout(() => el.classList.remove(classe), duree);
}
const fait = (bouton) => rejoue(bouton, "is-done", 900);
const secoue = (el) => rejoue(el, "is-shake", 400);

// Etincelles : quelques eclats violets qui partent d'un element et
// retombent. Le succes se voit, sans feu d'artifice.
// `source` : un element, ou sa position deja relevee (un bouton redessine
// par le rafraichissement n'est plus dans la page quand le succes arrive).
function eclat(source, { nombre = 12, force = 1 } = {}) {
  if (prefersReducedMotion || !source) return;
  const r = source instanceof Element ? (source.isConnected ? source.getBoundingClientRect() : null) : source;
  if (!r || !r.width) return;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const scene = $("eclats");
  for (let i = 0; i < nombre; i++) {
    const p = document.createElement("span");
    p.className = `eclat${i % 3 === 0 ? " etoile" : ""}`;
    p.style.left = `${cx}px`;
    p.style.top = `${cy}px`;
    scene.appendChild(p);
    const angle = (Math.PI * 2 * i) / nombre + Math.random() * 0.6;
    const portee = (36 + Math.random() * 46) * force;
    const dx = Math.cos(angle) * portee;
    const dy = Math.sin(angle) * portee - 14 * force;
    const anim = p.animate(
      [
        { transform: "translate3d(0,0,0) scale(0.4) rotate(0deg)", opacity: 1 },
        { transform: `translate3d(${dx * 0.7}px, ${dy * 0.7}px, 0) scale(1.1) rotate(90deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate3d(${dx}px, ${dy + 22 * force}px, 0) scale(0) rotate(160deg)`, opacity: 0 },
      ],
      { duration: 780 + Math.random() * 380, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
    );
    anim.onfinish = () => p.remove();
  }
}

// Le geste type : le bouton tourne, l'action part, puis une coche (ou une
// secousse), et un message dit ce qui s'est passe.
async function agir(bouton, action, { succes, eclats = false } = {}) {
  if (bouton?.getAttribute("aria-busy") === "true") return undefined;
  const position = bouton?.getBoundingClientRect();
  occupe(bouton, true);
  try {
    const resultat = await action();
    occupe(bouton, false);
    fait(bouton);
    haptique();
    if (eclats) eclat(bouton?.isConnected ? bouton : position, typeof eclats === "object" ? eclats : {});
    const texte = typeof succes === "function" ? succes(resultat) : succes;
    if (texte) toast(texte);
    return resultat;
  } catch (err) {
    occupe(bouton, false);
    secoue(bouton);
    toast(err.message || "Action impossible", "error");
    return undefined;
  }
}

// +1 / -1 colis a la main : CHAQUE appui compte. Avant, un appui fait pendant
// l'envoi du precedent etait ignore (verrou "anti double clic") : taper cinq
// fois vite pouvait n'ajouter qu'un ou deux colis. Les appuis d'un expediteur
// partent maintenant un envoi a la fois, ceux faits pendant un envoi sont
// cumules et partent ensemble juste apres (+3 en une operation).
const colisMain = new Map(); // nom -> { ajouts, retraits, boucle }

function colisALaMain(nom, sens, bouton) {
  let e = colisMain.get(nom);
  if (!e) colisMain.set(nom, (e = { ajouts: 0, retraits: 0, boucle: null }));
  if (sens > 0) e.ajouts += 1;
  else e.retraits += 1;
  if (!e.boucle) e.boucle = envoieColisMain(nom, e, bouton);
  return e.boucle;
}

async function envoieColisMain(nom, e, bouton) {
  const chemin = (sens) => `/api/colis/${sens > 0 ? "quick-add" : "quick-remove"}/${encodeURIComponent(nom)}`;
  while (e.ajouts || e.retraits) {
    if (e.ajouts) {
      const n = e.ajouts;
      e.ajouts = 0;
      try {
        await postOperation(chemin(1), { n });
        toast(`+${pluriel(n, "colis", "colis")} · ${nom}`);
      } catch (err) {
        if (bouton?.isConnected) secoue(bouton);
        toast(
          err instanceof ErreurReseau
            ? `Connexion instable pendant l'ajout pour ${nom} : compte revérifié`
            : `${pluriel(n, "colis non ajouté", "colis non ajoutés")} pour ${nom} : ${err.message}`,
          "error"
        );
      }
    }
    if (e.retraits) {
      const n = e.retraits;
      e.retraits = 0;
      try {
        const r = await postOperation(chemin(-1), { n });
        toast(`−${pluriel(r.removed ?? n, "colis", "colis")} · ${nom}`);
      } catch (err) {
        if (bouton?.isConnected) secoue(bouton);
        // rien a retirer a la main : les vraies etiquettes ne partent pas par
        // ce bouton, le serveur dit par ou passer
        toast(err.message, /Aucun colis/.test(err.message) ? "info" : "error");
      }
    }
    // le compte affiche vient du serveur, quoi qu'il arrive
    await loadStats(false, true).catch(() => {});
  }
  e.boucle = null;
}

// Un drop groupe ne solde que les colis deja imprimes : la reponse dit combien
// sont restes en attente faute d'impression.
function messageDrop(r, suffixe = "") {
  const reste = r.restants ? pluriel(r.restants, "colis pas encore imprimé reste", "colis pas encore imprimés restent") : "";
  if (!r.count) {
    toast(r.restants ? `Rien de dropé : ${reste}` : "Aucun colis à dropper", "info");
    return null;
  }
  return `${pluriel(r.count, "colis dropé", "colis dropés")}${suffixe}${reste ? ` · ${reste}` : ""}`;
}

// Copie dans le presse-papiers ; vrai si c'est fait. `texte` : une chaine, ou la
// promesse d'une chaine (un lien ou une liste a aller chercher). Safari
// n'accepte la copie que PENDANT l'appui : on lui confie la promesse, il attend.
async function copie(texte) {
  try {
    if (typeof texte !== "string" && window.ClipboardItem) {
      const blob = texte.then((t) => new Blob([t], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } else {
      await navigator.clipboard.writeText(await texte);
    }
    return true;
  } catch {
    // refuse (hors HTTPS) : l'ancienne methode
    const zone = document.createElement("textarea");
    zone.value = await texte;
    zone.style.cssText = "position:fixed;opacity:0";
    document.body.append(zone);
    zone.select();
    const ok = document.execCommand("copy");
    zone.remove();
    return ok;
  }
}

// Une zone qui defile : son bord s'estompe tant qu'il reste quelque chose
// au-dela (classes .a-haut / .a-bas). `listes` : ce qui se remplit dedans.
function bordsEstompes(zone, ...listes) {
  const bords = () => {
    zone.classList.toggle("a-haut", zone.scrollTop > 4);
    zone.classList.toggle("a-bas", zone.scrollTop + zone.clientHeight < zone.scrollHeight - 4);
  };
  zone.addEventListener("scroll", bords, { passive: true });
  zone.addEventListener("animationend", bords); // une ligne qui arrive depasse un instant
  new ResizeObserver(bords).observe(zone);
  const contenu = new MutationObserver(bords);
  for (const liste of [zone, ...listes]) contenu.observe(liste, { childList: true });
}

// --- Feuilles ---------------------------------------------------------------------
// Toutes s'ouvrent, se tirent et se referment de la meme facon. Tant qu'une
// feuille est la, la page dessous est inerte : ni defilement, ni tabulation.
// Le voile de chacune porte son « fermer » : Echap et le geste passent par lui.
const feuilles = [...document.querySelectorAll(".sheet-layer")];
const feuilleOuverte = () => feuilles.findLast((c) => !c.hidden && !c.classList.contains("closing"));
const fermeParLeVoile = (couche) => couche.querySelector(".sheet-backdrop").click();

function ouvreFeuille(couche, cible = couche.querySelector(".sheet")) {
  const feuille = couche.querySelector(".sheet");
  clearTimeout(couche.fin);
  feuille.removeAttribute("style");
  feuille.classList.remove("is-dragging", "is-releasing");
  if (couche.hidden) couche.retour = document.activeElement;
  couche.classList.remove("closing");
  couche.hidden = false;
  document.querySelector(".app").inert = true;
  haptique();
  requestAnimationFrame(() => cible.focus({ preventScroll: true }));
}

function fermeFeuille(couche) {
  if (couche.hidden || couche.classList.contains("closing")) return;
  couche.classList.add("closing");
  document.querySelector(".app").inert = Boolean(feuilleOuverte());
  if (couche.retour?.isConnected) couche.retour.focus?.({ preventScroll: true });
  couche.fin = setTimeout(() => {
    couche.hidden = true;
    couche.classList.remove("closing");
  }, prefersReducedMotion ? 0 : 260);
}

document.addEventListener("keydown", (e) => {
  const couche = e.key === "Escape" && feuilleOuverte();
  if (couche) fermeParLeVoile(couche);
});

for (const couche of feuilles) {
  const feuille = couche.querySelector(".sheet");
  const liste = couche.querySelector(".tour-groupes, .depot-sheet-contenu");
  feuille.tabIndex = -1;
  if (liste) bordsEstompes(liste, ...liste.querySelectorAll("[id]"));
  // la molette au-dessus du voile ne fait pas defiler la page dessous
  couche.addEventListener("wheel", (e) => !liste?.contains(e.target) && e.preventDefault(), { passive: false });

  // tirer vers le bas : elle suit le doigt, et part au-dela d'un seuil
  let depart = null;
  feuille.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || e.target.closest("button, a, input") || liste?.contains(e.target)) return;
    depart = { y: e.clientY, t: performance.now(), dy: 0 };
    feuille.classList.add("is-dragging");
    try {
      feuille.setPointerCapture(e.pointerId);
    } catch {
      /* pointeur deja relache : on suit quand meme les mouvements */
    }
  });
  feuille.addEventListener("pointermove", (e) => {
    if (!depart) return;
    const dy = e.clientY - depart.y;
    // vers le haut, ca resiste ; vers le bas, ca suit
    depart.dy = dy > 0 ? dy : dy / 6;
    feuille.style.transform = `translate3d(0, ${depart.dy}px, 0)`;
  });
  const lache = () => {
    if (!depart) return;
    const vitesse = depart.dy / Math.max(1, performance.now() - depart.t);
    const part = depart.dy > 110 || (depart.dy > 30 && vitesse > 0.5);
    feuille.classList.remove("is-dragging");
    feuille.classList.add("is-releasing");
    feuille.style.transform = part ? "translate3d(0, 110%, 0)" : "";
    depart = null;
    if (!part) return;
    feuille.style.animation = "none"; // deja partie : pas de second depart
    setTimeout(() => fermeParLeVoile(couche), 180);
  };
  feuille.addEventListener("pointerup", lache);
  feuille.addEventListener("pointercancel", lache);
}

// --- Feuille de confirmation ---------------------------------------------------
// Remplace confirm(), qui bloque tout et jure avec le reste sur iPhone.
// Renvoie une promesse : true si on confirme.
let sheetResolve = null;

function confirmer({ titre, message = "", action = "Confirmer", retour = "Annuler", danger = false }) {
  const couche = $("sheet");
  if (sheetResolve) sheetResolve(false);

  $("sheet-title").textContent = titre;
  $("sheet-message").textContent = message;
  const ok = $("sheet-confirm");
  ok.textContent = action;
  ok.className = `btn btn-lg ${danger ? "btn-danger-solid" : "btn-primary"}`;
  couche.querySelector(".sheet-actions [data-sheet-cancel]").textContent = retour;
  ouvreFeuille(couche, ok);

  return new Promise((resolve) => {
    sheetResolve = (valeur) => {
      sheetResolve = null;
      fermeFeuille(couche);
      resolve(valeur);
    };
  });
}

$("sheet").addEventListener("click", (e) => {
  if (!sheetResolve) return;
  if (e.target.closest("#sheet-confirm")) sheetResolve(true);
  else if (e.target.closest("[data-sheet-cancel]")) sheetResolve(false);
});

// Fait disparaitre un element en douceur avant de le cacher.
async function masque(el) {
  if (!el || el.hidden) return;
  if (!prefersReducedMotion && el.animate) {
    await el
      .animate(
        [
          { opacity: 1, transform: "none", filter: "blur(0)" },
          { opacity: 0, transform: "translateY(-8px) scale(0.97)", filter: "blur(6px)" },
        ],
        { duration: 260, easing: "cubic-bezier(0.55, 0, 0.75, 0.2)" }
      )
      .finished.catch(() => {});
  }
  el.hidden = true;
}

function montre(el) {
  if (!el || !el.hidden) return false;
  el.hidden = false;
  rejoue(el, "revele", 900);
  return true;
}

