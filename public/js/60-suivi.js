// --- Suivi des colis ------------------------------------------------------------
// Lecture des verifications faites par le bot de suivi. Rien n'est recalcule
// ici : ce qui s'affiche est ce que le bot a releve, tel quel.

// cible : ce que la page de detail montre, un statut ou un libelle
const suiviState = { labels: [], tousLibelles: false, recheck: {}, cible: null, rows: [], total: 0, timer: null, charge: false, relance: null, demande: 0 };

const MILESTONE_FR = {
  delivered: "Livré",
  out_for_delivery: "En cours de livraison",
  in_transit: "En transit",
  info_received: "Pris en charge",
  pending: "En attente",
  final_other: "Clôturé",
  expired: "Expiré",
  not_found: "Introuvable",
  unknown: "Inconnu",
};
const ms = (milestone) => `ms ms-${escapeAttr(milestone || "unknown")}`;

function suiviDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 16).replace("T", " ");
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function suiviDuration(seconds) {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

async function loadSuivi() {
  clearTimeout(suiviState.relance);
  if (!suiviState.charge) for (const id of ["suivi-summary", "suivi-labels"]) $(id).innerHTML = squelettes(4);

  let data;
  try {
    data = await fetchJSON("/api/suivi/overview");
  } catch (err) {
    // une page vide ne dit rien : on l'annonce, et on reessaie tant qu'on y est
    if (!suiviState.charge) {
      $("suivi-summary").innerHTML = vide("alert", "Suivi injoignable", "Nouvel essai automatique…");
      $("suivi-labels").innerHTML = "";
    }
    suiviState.relance = setTimeout(() => currentView === "suivi" && loadSuivi(), 4000);
    return;
  }
  suiviState.charge = true;

  if (!data.ready) {
    $("suivi-total").textContent = "Base introuvable";
    $("suivi-summary").innerHTML = vide("alert", "Base du bot de suivi introuvable", "Indique son chemin dans la variable SUIVI_DB_PATH.");
    $("suivi-labels").innerHTML = "";
    $("suivi-labels-count").textContent = "";
    $("suivi-donut").innerHTML = "";
    return;
  }

  const total = data.totalChecked ?? data.db.numbers;
  $("suivi-total").textContent = pluriel(total, "numéro vérifié", "numéros vérifiés");
  $("suivi-link-count").textContent = pluriel(total, "numéro vérifié", "numéros vérifiés");

  suiviState.recheck = Object.fromEntries(data.recheckable.map((r) => [r.milestone, r]));
  renderSuiviSummary(data.summary);
  renderSuiviLabels(data.labels);
  renderSuiviDonut(data.labels);

  // Une verification peut partir d'ailleurs : un .txt envoye au bot Telegram.
  // Tant qu'on est sur cet onglet, on guette, et l'ecran s'allume tout seul.
  watchForExternal();
}

// Veille legere : une interrogation toutes les 3 s, uniquement au repos et
// uniquement sur cet onglet.
function watchForExternal() {
  clearInterval(suiviState.timer);
  suiviState.timer = setInterval(async () => {
    if (currentView !== "suivi") return clearInterval(suiviState.timer);
    if (live.timer) return; // un ecran de passage tourne deja
    try {
      const data = await fetchJSON("/api/suivi/live", {}, { essais: 1 });
      if (data.running) {
        live.since = 0;
        live.shown = 0;
        startLiveWatch();
      }
    } catch (err) {
      /* le serveur redemarre peut-etre : on retentera */
    }
  }, 3000);
}

function renderSuiviSummary(summary) {
  const box = $("suivi-summary");
  // seules les categories non finales reviennent de l'API : un colis livre ou
  // cloture ne bougera plus
  $("suivi-tout-reverifier").hidden = Object.keys(suiviState.recheck).length === 0;
  if (!summary || summary.length === 0) {
    box.innerHTML = vide("inbox", "Rien à afficher");
    return;
  }
  rendListe(box, summary.map((m) => ({ ...m, relance: suiviState.recheck[m.milestone] })), {
    cle: (m) => m.milestone,
    videHtml: "",
    html: (m) => {
      const cle = escapeAttr(m.milestone);
      const r = m.relance;
      const boutons = r
        ? `<div class="suivi-relance">
            ${r.count > 0 && r.count < r.tous ? `<button class="btn btn-sm btn-ghost" data-recheck="${cle}" type="button"
              title="Revérifier ceux qui ont bougé depuis moins d'une semaine">${ico("refresh")}<span>Récents <b>${entier(r.count)}</b></span></button>` : ""}
            <button class="btn btn-sm btn-ghost" data-recheck="${cle}" data-tout="1" type="button"
              title="Revérifier tous, même sans mouvement depuis une semaine">${ico("refresh")}<span>Tous <b>${entier(r.tous)}</b></span></button>
          </div>`
        : "";
      return `<div class="lrow lrow-pick ${ms(m.milestone)}" data-suivi-statut="${cle}" data-key="${cle}" role="button" tabindex="0">
        <span class="ms-dot"></span>
        <div class="lrow-main"><div class="lrow-title">${escapeHtml(m.milestoneLabel)}</div></div>
        <div class="lrow-actions"><span class="ms-count">${entier(m.count)}</span>${ico("chevron-right", "lrow-chev")}</div>
        ${boutons}
      </div>`;
    },
  });
}

// 10 numeros par seconde, le plafond de La Poste : au-dela de quelques minutes,
// on annonce la duree avant de partir.
async function reverifie(bouton, milestones, tout) {
  const n = milestones.reduce((t, m) => t + (suiviState.recheck[m]?.[tout ? "tous" : "count"] || 0), 0);
  if (n > 2000) {
    const ok = await confirmer({
      titre: `Revérifier ${entier(n)} numéros ?`,
      message: `Compte environ ${suiviDuration(Math.round(n / 10))}. Tu peux arrêter à tout moment : la fois suivante reprend par ceux qui n'ont pas été revus.`,
      action: "Revérifier",
    });
    if (!ok) return;
  }
  await agir(
    bouton,
    async () => {
      const res = await postJSON("/api/suivi/recheck", { milestones, tout });
      if (res.queued > 0) toast(`Vérification en cours : celle-ci passe en file d'attente (${res.queued}).`, "info");
      live.since = 0;
      live.shown = 0;
      startLiveWatch();
      $("suivi-check-panel").scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
    },
    { succes: "Revérification lancée" }
  );
}

$("suivi-tout-reverifier").addEventListener("click", (e) => reverifie(e.currentTarget, Object.keys(suiviState.recheck), true));

function clicStatut(e) {
  const btn = e.target.closest("[data-recheck]");
  if (btn) {
    if (e.type === "click") reverifie(btn, [btn.dataset.recheck], Boolean(btn.dataset.tout));
    return;
  }
  const row = e.target.closest("[data-suivi-statut]");
  if (!row || !toucheOuvre(e)) return;
  const statut = row.dataset.suiviStatut;
  ouvreDetail({ params: { statut }, titre: MILESTONE_FR[statut] || statut, sous: "Toutes les actualisations de ce statut" });
}
$("suivi-summary").addEventListener("click", clicStatut);
$("suivi-summary").addEventListener("keydown", clicStatut);

// un clic, ou Entree / Espace au clavier
function toucheOuvre(e) {
  if (e.type !== "keydown") return true;
  if (e.key !== "Enter" && e.key !== " ") return false;
  e.preventDefault();
  return true;
}

// les douze derniers suffisent d'habitude ; les autres sur demande (la page
// faisait huit ecrans de haut avec soixante-dix libelles)
const LIBELLES_VISIBLES = 12;

function renderSuiviLabels(labels) {
  suiviState.labels = labels;
  $("suivi-labels-count").textContent = pluriel(labels.length, "libellé", "libellés");
  const caches = suiviState.tousLibelles ? 0 : labels.length - LIBELLES_VISIBLES;
  const plus = $("suivi-labels-plus");
  plus.hidden = caches < 2;
  plus.textContent = `Afficher les ${entier(caches)} autres libellés`;

  const box = $("suivi-labels");
  if (labels.length === 0) {
    box.innerHTML = vide("inbox", "Aucune actualisation enregistrée");
    return;
  }

  rendListe(box, plus.hidden ? labels : labels.slice(0, LIBELLES_VISIBLES), {
    cle: (l) => l.label ?? "",
    videHtml: "",
    html: (l) => {
      const i = labels.indexOf(l);
      return `<div class="lrow lrow-pick ${ms(l.milestone)}" data-suivi-label="${i}" data-key="${escapeAttr(l.label ?? "")}" role="button" tabindex="0">
        <span class="ms-dot"></span>
        <div class="lrow-main">
          <div class="lrow-title">${escapeHtml(l.label || "(sans libellé)")}</div>
          <div class="lrow-sub">Dernière le ${suiviDate(l.last_event_at)}</div>
        </div>
        <div class="lrow-actions"><span class="ms-count">${entier(l.count)}</span>${ico("chevron-right", "lrow-chev")}</div>
      </div>`;
    },
  });
}

function ouvreLibelle(e) {
  const row = e.target.closest("[data-suivi-label]");
  if (!row || !toucheOuvre(e)) return;
  const l = suiviState.labels[Number(row.dataset.suiviLabel)];
  if (l) ouvreDetail({ params: { label: l.label ?? "" }, titre: MILESTONE_FR[l.milestone] || "Détail", sous: l.label || "(sans libellé)" });
}
$("suivi-labels").addEventListener("click", ouvreLibelle);
$("suivi-labels").addEventListener("keydown", ouvreLibelle);
$("suivi-labels-plus").addEventListener("click", () => {
  suiviState.tousLibelles = true;
  renderSuiviLabels(suiviState.labels);
  // le bouton vient de disparaitre : au clavier, on repart du premier libelle ajoute
  $("suivi-labels").children[LIBELLES_VISIBLES]?.focus({ preventScroll: true });
  haptique();
});

function ouvreDetail(cible) {
  suiviState.cible = cible;
  switchView("suivi-detail");
  $("suivi-detail-title").textContent = cible.titre;
  $("suivi-detail-label").textContent = cible.sous;
  $("suivi-filtres").reset();
  rechargeDetail();
}

function rechargeDetail() {
  suiviState.rows = [];
  $("suivi-detail-count").textContent = "—";
  $("suivi-note").hidden = true;
  $("suivi-more").hidden = true;
  $("suivi-rows").innerHTML = squelettes(4);
  $("suivi-rows")._signatures = null;
  const chargement = loadSuiviRows(true);
  const demande = suiviState.demande;
  chargement.catch(() => {
    if (demande !== suiviState.demande) return; // la liste d'un filtre plus recent reste
    $("suivi-rows").innerHTML = vide("alert", "Liste injoignable", "Change un filtre ou rouvre ce statut pour réessayer.");
  });
}

// le statut ou le libelle ouvert, avec le filtre et le tri choisis
function paramsDetail(plus) {
  const params = new URLSearchParams({ ...suiviState.cible.params, tri: $("suivi-tri").value, ...plus });
  const jours = Number($("suivi-jours").value);
  if (jours > 0) params.set("jours", jours);
  return params;
}

const triDepot = () => $("suivi-tri").value.startsWith("depot");

async function loadSuiviRows(reset = false) {
  const demande = ++suiviState.demande;
  const offset = reset ? 0 : suiviState.rows.length;
  const data = await fetchJSON(`/api/suivi/label?${paramsDetail({ limit: 200, offset })}`);
  // un filtre change entre-temps : sa reponse a lui fait foi
  if (demande !== suiviState.demande) return;

  suiviState.rows = reset ? data.rows : [...suiviState.rows, ...data.rows];
  suiviState.total = data.total;

  $("suivi-detail-count").textContent = `${entier(suiviState.rows.length)} sur ${pluriel(data.total, "numéro", "numéros")}`;
  $("suivi-more").hidden = suiviState.rows.length >= data.total;
  $("suivi-note").hidden = !triDepot() || data.sansDepot === 0;
  $("suivi-note").textContent = `${pluriel(data.sansDepot, "numéro", "numéros")} sans date de dépôt connue, en fin de liste : elle se remplit à la prochaine vérification.`;

  rendListe($("suivi-rows"), suiviState.rows, {
    cle: (r) => r.tracking_number,
    videHtml: vide("inbox", "Aucun numéro"),
    html: (r, i) => `<div class="lrow ${ms(r.milestone)}" data-key="${escapeAttr(r.tracking_number)}">
        <span class="ms-dot"></span>
        <div class="lrow-main">
          <div class="lrow-title suivi-row-num">${escapeHtml(r.tracking_number)}</div>
          ${suiviState.cible.params.statut ? `<div class="lrow-sub">${escapeHtml(r.last_label || "(sans libellé)")}</div>` : ""}
          <div class="lrow-sub suivi-row-dates"><span>Actualisé ${suiviDate(r.last_event_at)}</span>${r.depot_at ? `<span title="${escapeAttr(r.depot_label || "")}">${suiviDepot(r)}</span>` : ""}</div>
        </div>
        <button class="btn btn-icon btn-sm btn-ghost" data-suivi-copy="${i}" type="button" aria-label="Copier ${escapeAttr(r.tracking_number)}">${ico("copy")}</button>
      </div>`,
  });
}

$("suivi-more").addEventListener("click", (e) => agir(e.currentTarget, () => loadSuiviRows(false)));

let attenteFiltre = null;
$("suivi-filtres").addEventListener("input", () => {
  clearTimeout(attenteFiltre);
  attenteFiltre = setTimeout(rechargeDetail, 300);
});
$("suivi-filtres").addEventListener("submit", (e) => e.preventDefault());

// la 2e actualisation est presque toujours le depot ; sinon on ne le pretend pas
const suiviDepot = (r) => `${/dépos/i.test(r.depot_label || "") ? "déposé" : "2e actualisation"} ${suiviDate(r.depot_at)}`;

// Ce qu'on copie : le numero, la date de la derniere actualisation, et ce
// qu'elle dit. Les trois ensemble, c'est ce qui se colle dans un message.
function suiviLine(row) {
  const depot = triDepot() && row.depot_at ? ` — ${suiviDepot(row)}` : "";
  return `${row.tracking_number} — ${suiviDate(row.last_event_at)} — ${row.last_label || ""}${depot}`.trim();
}

async function copyText(text, button, message = "Copié") {
  if (!(await copie(text))) return toast("Copie impossible", "error");
  fait(button);
  haptique();
  toast(message);
}

$("suivi-rows").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-suivi-copy]");
  if (!btn) return;
  const row = suiviState.rows[Number(btn.dataset.suiviCopy)];
  copyText(suiviLine(row), btn, `${row.tracking_number} copié`);
});

// Copie toute la liste (dates comprises), pas seulement les lignes affichees.
async function toutesLesLignes() {
  if (suiviState.rows.length >= suiviState.total) return suiviState.rows;
  return (await fetchJSON(`/api/suivi/label?${paramsDetail({ tout: 1, limit: suiviState.total })}`)).rows;
}

function copieListe(bouton, ligne, un, des) {
  const rows = toutesLesLignes();
  const copiee = copie(rows.then((liste) => liste.map(ligne).join("\n")));
  return agir(
    bouton,
    async () => {
      if (!(await copiee)) throw new Error("Copie impossible");
      return pluriel((await rows).length, un, des);
    },
    { succes: (texte) => texte }
  );
}
$("suivi-copy-all").addEventListener("click", (e) => copieListe(e.currentTarget, suiviLine, "ligne copiée", "lignes copiées"));
$("suivi-copy-numbers").addEventListener("click", (e) => copieListe(e.currentTarget, (r) => r.tracking_number, "numéro copié", "numéros copiés"));

$("settings-link").addEventListener("click", () => switchView("colis"));
$("settings-back").addEventListener("click", () => switchView("dashboard"));
$("suivi-link").addEventListener("click", () => switchView("suivi"));
$("suivi-back").addEventListener("click", () => switchView("dashboard"));
$("suivi-detail-back").addEventListener("click", () => switchView("suivi"));

// --- Ecran de passage -----------------------------------------------------------
// Le compteur ne saute pas de 10 en 10 : il monte numero par numero, quitte a
// courir derriere la realite. Un compteur qui bondit ne dit rien du rythme ;
// un compteur qui defile, si.

const live = { since: 0, timer: null, shown: 0, target: 0, raf: null, queue: [], popping: false, fin: null };

function startLiveWatch() {
  $("suivi-live").hidden = false;
  $("suivi-idle").hidden = true;
  clearInterval(live.timer);
  clearTimeout(live.fin);
  live.fin = null;
  // pas d'elan vers le total de la verification d'avant
  live.target = live.shown;
  $("suivi-counter").textContent = entier(live.shown);
  live.timer = setInterval(pollLive, 700);
  pollLive();
  tickCounter();
}

function stopLiveWatch() {
  clearInterval(live.timer);
  live.timer = null;
  cancelAnimationFrame(live.raf);
  live.raf = null;
  $("suivi-live").hidden = true;
  $("suivi-idle").hidden = false;
}

async function pollLive() {
  let data;
  try {
    data = await fetchJSON(`/api/suivi/live?since=${live.since}`, {}, { essais: 1 });
  } catch (err) {
    return;
  }
  if (live.fin || !live.timer) return; // la fin est deja annoncee
  if (!data.job) return stopLiveWatch();

  const job = data.job;
  live.target = job.checked;
  // une liste en attente a pris la suite : le compteur repart avec elle
  // (il restait bloque sur le total de la precedente)
  if (live.shown > live.target) {
    live.shown = live.target;
    $("suivi-counter").textContent = entier(live.shown);
  }
  live.since = data.seq ?? live.since;

  $("suivi-live-source").textContent = job.source + (data.queued > 0 ? ` · ${data.queued} en attente` : "");
  $("suivi-counter-total").textContent = `/ ${entier(job.total)}`;
  const pct = job.percent;
  $("suivi-fill").style.width = `${pct.toFixed(1)}%`;
  $("suivi-head").style.left = `${pct.toFixed(1)}%`;
  $("suivi-pct").textContent = `${pct.toFixed(pct < 10 ? 1 : 0).replace(".", ",")} %`;

  // `running` est a la racine de la reponse, pas dans `job`
  const eta = job.eta !== null ? ` · reste ~${suiviDuration(job.eta)}` : "";
  $("suivi-live-sub").textContent = data.running
    ? `${String(job.rate).replace(".", ",")} /s · ${suiviDuration(job.elapsed)} écoulées${eta}`
    : job.fatalError
      ? `Erreur : ${job.fatalError}`
      : job.cancelled
        ? `Arrêté après ${suiviDuration(job.elapsed)}`
        : `Terminé en ${suiviDuration(job.elapsed)}`;

  renderLiveCounts(job.counts);
  // Les introuvables sont de loin les plus nombreux (9 sur 10 sur un gros
  // fichier) : les afficher noierait les vraies trouvailles. Ils restent
  // comptes dans les pastilles, mais ne defilent pas.
  for (const find of data.finds || []) {
    if (find.found && find.milestone !== "not_found") live.queue.push(find);
  }
  drainToasts();

  if (!data.running) {
    // on laisse l'animation finir sa course avant de rendre la main -- une
    // seule fois : la page se rechargeait 4 fois a chaque fin
    clearInterval(live.timer);
    live.fin = setTimeout(() => {
      live.fin = null;
      if (!job.fatalError && !job.cancelled) eclat($("suivi-counter"), { nombre: 18, force: 1.2 });
      stopLiveWatch();
      loadSuivi();
    }, 2500);
  }
}

// Le compteur monte REGULIEREMENT, pas par a-coups : chaque paquet de l'API
// est etale sur l'intervalle qui vient, ce qui donne un defilement continu.
const POLL_MS = 700;

function tickCounter() {
  const el = $("suivi-counter");
  let last = performance.now();

  const step = (now) => {
    const dt = now - last;
    last = now;

    const gap = live.target - live.shown;
    if (gap > 0) {
      // vitesse calee pour absorber le retard d'ici la prochaine reponse,
      // avec un plancher pour que les tout petits lots avancent quand meme
      const perMs = Math.max(gap / POLL_MS, 0.004);
      live.progress = (live.progress || 0) + perMs * dt;
      const pas = Math.floor(live.progress);
      if (pas >= 1) {
        live.progress -= pas;
        live.shown = Math.min(live.shown + pas, live.target);
        el.textContent = entier(live.shown);
      }
    }
    live.raf = requestAnimationFrame(step);
  };
  cancelAnimationFrame(live.raf);
  live.raf = requestAnimationFrame(step);
}

// Les trouvailles apparaissent une par une : en rafale elles seraient
// illisibles, et c'est justement le defile qui rend le passage vivant.
function drainToasts() {
  if (live.popping || live.queue.length === 0) return;
  live.popping = true;

  const pop = () => {
    const find = live.queue.shift();
    if (!find) {
      live.popping = false;
      return;
    }
    // en cas d'embouteillage on accelere plutot que de prendre du retard
    const delay = live.queue.length > 12 ? 90 : live.queue.length > 5 ? 180 : 320;
    showFind(find);
    setTimeout(pop, delay);
  };
  pop();
}

function showFind(find) {
  const box = $("suivi-toasts");
  const el = document.createElement("div");
  const etape = find.found ? find.milestone : "not_found";
  el.className = `suivi-toast ${ms(etape)}`;
  el.innerHTML = `<span class="ms-dot"></span>
    <span class="suivi-toast-main">
      <span class="suivi-toast-num">${escapeHtml(find.number)}</span>
      <span class="suivi-toast-cat">${escapeHtml(MILESTONE_FR[find.milestone] || find.milestone)}</span>
    </span>`;
  box.prepend(el);
  while (box.children.length > 5) box.lastChild.remove();
  setTimeout(() => el.classList.add("out"), 2600);
  setTimeout(() => el.remove(), 3100);
}

function renderLiveCounts(counts) {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  $("suivi-live-counts").innerHTML = entries
    .map(([key, n]) => `<span class="chip chip-tinted chip-sm ${ms(key)}"><b>${entier(n)}</b> ${escapeHtml(MILESTONE_FR[key] || key)}</span>`)
    .join("");
}

// --- Depot d'une liste --------------------------------------------------------------

async function acceptFile(file) {
  if (!file) return;
  const text = await file.text();
  $("suivi-add-text").value = text;
  $("suivi-drop-title").textContent = file.name;
  const lignes = text.split("\n").filter((l) => l.trim()).length;
  $("suivi-drop-sub").textContent = pluriel(lignes, "ligne lue", "lignes lues");
  $("suivi-drop").classList.add("loaded");
  haptique();
}

$("suivi-add-file").addEventListener("change", (e) => acceptFile(e.target.files[0]));

// glisser-deposer : le navigateur ouvrirait le fichier si on ne l'en empechait pas
const drop = $("suivi-drop");
for (const type of ["dragenter", "dragover"]) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
}
for (const type of ["dragleave", "drop"]) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.remove("over");
  });
}
drop.addEventListener("drop", (e) => acceptFile(e.dataTransfer?.files?.[0]));

$("suivi-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const bouton = e.submitter || e.target.querySelector("[type=submit]");
  const zone = $("suivi-add-text");
  const text = zone.value.trim();
  const depart = $("suivi-depart").value.trim();

  // une suite : le premier numero et combien le suivent
  if (depart) {
    const nombre = Number($("suivi-nombre").value);
    if (!Number.isInteger(nombre) || nombre < 1 || nombre > 300000) {
      rejoue($("suivi-nombre"), "invalid", 1400);
      toast("Indique combien de numéros suivent (1 à 300 000).", "error");
      return;
    }
    await agir(bouton, async () => {
      const res = await postJSON("/api/suivi/verifier", { depart, nombre });
      $("suivi-depart").value = "";
      $("suivi-nombre").value = "";
      if (res.queued > 0) toast(`Vérification en cours : cette suite passe en file d'attente (${res.queued}).`, "info");
      live.since = 0;
      live.shown = 0;
      startLiveWatch();
    });
    return;
  }

  if (!text) {
    rejoue(zone, "invalid", 1400);
    toast("Colle des numéros ou choisis un fichier.", "error");
    return;
  }
  const name = $("suivi-drop").classList.contains("loaded") ? $("suivi-drop-title").textContent : "liste collée";

  await agir(bouton, async () => {
    const res = await postJSON("/api/suivi/verifier", { text, name });
    const ecartes = [res.invalid && pluriel(res.invalid, "numéro non reconnu", "numéros non reconnus"), res.duplicates && pluriel(res.duplicates, "doublon")].filter(Boolean);
    if (ecartes.length) toast(`Laissés de côté : ${ecartes.join(", ")}`, "info");
    zone.value = "";
    resetDrop();
    if (res.queued > 0) toast(`Vérification en cours : cette liste passe en file d'attente (${res.queued}).`, "info");
    live.since = 0;
    live.shown = 0;
    startLiveWatch();
  });
});

function resetDrop() {
  $("suivi-drop-title").textContent = "Déposer un fichier .txt";
  $("suivi-drop-sub").textContent = "ou choisis-le dans tes fichiers";
  $("suivi-drop").classList.remove("loaded");
  $("suivi-add-file").value = "";
}

$("suivi-cancel").addEventListener("click", (e) =>
  agir(e.currentTarget, () => postJSON("/api/suivi/annuler"), { succes: "Vérification arrêtée" })
);

// --- Anneau des actualisations ----------------------------------------------------

// Neuf parts au plus, le reste regroupe : au-dela l'anneau ne se lit plus (la
// liste complete est juste au-dessus).
function partsAnneau(labels, max = 9) {
  const items = (labels || [])
    .filter((l) => l.count > 0)
    .sort((a, b) => b.count - a.count)
    .map((l) => ({ name: l.label || "(sans libellé)", value: l.count }));
  const reste = items.length > max + 1 ? items.splice(max) : [];
  if (reste.length) items.push({ name: `Autres · ${reste.length} libellés`, value: reste.reduce((t, it) => t + it.value, 0), autres: true });
  return items;
}

function renderSuiviDonut(labels) {
  const items = partsAnneau(labels);
  const wrap = $("suivi-donut");
  const anime = !wrap._vu;
  wrap._vu = true;
  renderDonutInto(wrap, items, { animate: anime, label: "colis", format: entier });
}

