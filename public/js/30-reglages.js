// --- Reglages : dettes, prix, fusions -------------------------------------------

// Les listes par expediteur (dettes, espaces, prix, regroupement) : au-dela
// de quelques lignes, les premieres seulement, un champ de recherche et
// « Voir les N autres ». Avec 120 expediteurs, la page faisait 50 000 px de
// haut et les prix etaient introuvables (B06).
const LIGNES_REPLIEES = 8;
const replis = {}; // id de la liste -> { recherche, ouvert }
const normaliseNom = (t) =>
  String(t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

function rendRepliable(id, rows, { nom, ...options }) {
  const box = $(id);
  if (!box) return;
  const etat = (replis[id] ||= { recherche: "", ouvert: false });
  const long = rows.length > LIGNES_REPLIEES;

  let outils = box.previousElementSibling?.classList.contains("liste-recherche") ? box.previousElementSibling : null;
  if (long && !outils) {
    outils = document.createElement("label");
    outils.className = "senders-search liste-recherche";
    outils.innerHTML = `${ico("search")}<input type="search" placeholder="Rechercher un expéditeur" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Rechercher un expéditeur" />`;
    box.before(outils);
    outils.querySelector("input").addEventListener("input", (e) => {
      etat.recherche = e.target.value;
      box._rendre?.();
    });
  }
  if (outils) outils.hidden = !long;

  const q = normaliseNom(etat.recherche.trim());
  const trouves = long && q ? rows.filter((r) => normaliseNom(nom(r)).includes(q)) : rows;
  const visibles = !long || q || etat.ouvert ? trouves : trouves.slice(0, LIGNES_REPLIEES);
  rendListe(box, visibles, {
    ...options,
    videHtml: q ? vide("search", "Aucun expéditeur", `Rien ne correspond à « ${escapeHtml(etat.recherche.trim())} ».`) : options.videHtml,
  });

  let pied = box.nextElementSibling?.classList.contains("liste-plus") ? box.nextElementSibling : null;
  if (long && !q && !pied) {
    pied = document.createElement("button");
    pied.type = "button";
    pied.className = "btn btn-sm btn-ghost liste-plus";
    box.after(pied);
    pied.addEventListener("click", () => {
      etat.ouvert = !etat.ouvert;
      box._rendre?.();
    });
  }
  if (pied) {
    pied.hidden = !long || Boolean(q);
    const autres = rows.length - LIGNES_REPLIEES;
    pied.textContent = etat.ouvert ? "Replier" : `Voir ${autres > 1 ? `les ${autres} autres` : "l'autre"}`;
  }
  box._rendre = () => rendRepliable(id, rows, { nom, ...options });
}

async function loadDebts() {
  const rows = await fetchJSON("/api/debts");
  if (!hasChanged("debts", rows)) return;

  const total = rows.reduce((sum, d) => sum + d.owed, 0);
  $("debts-total").textContent = total > 0 ? euro(total) : "";
  rendRepliable("debts-rows", rows, {
    nom: (d) => d.sender_name,
    cle: (d) => d.sender_name,
    videHtml: vide("check", "Personne ne vous doit rien", "", true),
    html: (d) => `
      <div class="lrow" data-key="${escapeAttr(d.sender_name)}">
        ${avatar(d.sender_name)}
        <div class="lrow-main">
          <div class="lrow-title">${escapeHtml(d.sender_name)}</div>
          <div class="lrow-sub"><span class="debt">${euro(d.owed)}</span> · ${pluriel(d.count, "colis", "colis")}</div>
        </div>
        <button class="btn btn-sm btn-tinted" data-mark-paid="${escapeAttr(d.sender_name)}" data-owed="${d.owed}" type="button">Payé</button>
      </div>`,
  });
}

function champPrix(s, colonne, champ, libelle, classe) {
  return `
    <label class="price-field">
      <span class="price-tag"><i class="dot dot-${classe}"></i>${libelle}</span>
      <input class="field price-input" type="number" inputmode="decimal" step="0.5" min="0" value="${s[colonne]}"
             data-sender-id="${s.id}" data-field="${champ}" aria-label="Prix ${libelle} de ${escapeAttr(s.name)}" />
    </label>`;
}

async function loadSenders() {
  const rows = await fetchJSON("/api/senders");
  const box = $("settings-rows");
  // une saisie en cours ne doit pas disparaitre sous le doigt
  if (box.contains(document.activeElement)) return;
  if (!hasChanged("settings", rows)) return;

  rendRepliable("settings-rows", rows, {
    nom: (s) => s.name,
    cle: (s) => s.id,
    videHtml: vide("tag", "Aucun expéditeur", "Ajoute le premier ci-dessous."),
    // le nom occupe sa propre ligne : avec trois tarifs editables, tout mettre
    // sur une seule ligne rognait completement le nom de l'expediteur
    html: (s) => `
      <div class="lrow sender-price" data-key="${s.id}">
        <div class="sender-price-head">
          ${avatar(s.name)}
          <div class="lrow-title" title="${escapeAttr(s.name)}">${escapeHtml(s.name)}</div>
          <button class="btn btn-icon btn-sm btn-ghost" data-delete-sender="${s.id}" data-name="${escapeAttr(s.name)}" type="button" aria-label="Supprimer ${escapeAttr(s.name)}">${ico("trash")}</button>
        </div>
        <div class="sender-price-fields">
          ${champPrix(s, "price", "price", "Normal", "normal")}
          ${champPrix(s, "lit_price", "litPrice", "LIT", "lit")}
          ${champPrix(s, "bj_price", "bjPrice", "BJ", "bj")}
          ${champPrix(s, "kg_price", "kgPrice", "€/kg", "kg")}
        </div>
      </div>`,
  });
  renderMergePairSelects(rows);
  renderPortails(rows);
}

// --- Espaces expediteurs -------------------------------------------------------
// Le lien prive de chaque expediteur : le creer, le copier, l'ouvrir, le
// regenerer (l'ancien cesse de marcher) ou le desactiver.
// le serveur donne le lien complet (domaine du portail) ; en local, un chemin
const lienPortail = (s) => (s.portail?.lien ? new URL(s.portail.lien, location.origin).href : null);

function renderPortails(rows) {
  const box = $("portail-rows");
  if (!box) return;
  const actifs = rows.filter((s) => s.portail?.lien).length;
  $("portail-total").textContent = actifs ? pluriel(actifs, "lien actif", "liens actifs") : "";
  rendRepliable("portail-rows", rows, {
    nom: (s) => s.name,
    cle: (s) => s.id,
    videHtml: vide("tag", "Aucun expéditeur"),
    html: (s) => {
      const p = s.portail || {};
      const lien = lienPortail(s);
      const depuis = p.creeLe ? new Date(`${p.creeLe.replace(" ", "T")}Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "";
      const sous = !p.possible
        ? "Regroupe plusieurs expéditeurs : pas d'espace privé"
        : lien
          ? `Lien actif${depuis ? ` depuis le ${depuis}` : ""}`
          : "Pas encore de lien";
      const nom = escapeAttr(s.name);
      const actions = !p.possible
        ? ""
        : lien
          ? `<button class="btn btn-sm btn-primary" data-portail-copie="${escapeAttr(lien)}" data-name="${nom}" type="button">${ico("copy")}<span>Copier</span></button>
             <a class="btn btn-icon btn-sm btn-ghost" href="${escapeAttr(lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'espace de ${nom}">${ico("external")}</a>
             <button class="btn btn-icon btn-sm btn-ghost" data-portail-regenere="${s.id}" data-name="${nom}" type="button" aria-label="Régénérer le lien de ${nom}">${ico("refresh")}</button>
             <button class="btn btn-icon btn-sm btn-ghost" data-portail-coupe="${s.id}" data-name="${nom}" type="button" aria-label="Désactiver l'espace de ${nom}">${ico("x")}</button>`
          : `<button class="btn btn-sm btn-secondary" data-portail-cree="${s.id}" data-name="${nom}" type="button">${ico("plus")}<span>Créer le lien</span></button>`;
      return `
      <div class="lrow portail-row${lien ? " is-actif" : ""}" data-key="${s.id}">
        ${avatar(s.name)}
        <div class="lrow-main">
          <div class="lrow-title" title="${nom}">${escapeHtml(s.name)}</div>
          <div class="lrow-sub">${sous}</div>
        </div>
        <div class="portail-actions">${actions}</div>
      </div>`;
    },
  });
}

async function copieTexte(texte) {
  try {
    await navigator.clipboard.writeText(texte);
    return true;
  } catch {
    // Safari refuse parfois apres un appel reseau : la feuille de partage
    if (navigator.share) {
      try {
        await navigator.share({ url: texte });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-portail-copie], [data-portail-cree], [data-portail-regenere], [data-portail-coupe]");
  if (!b) return;
  const d = b.dataset;

  if (d.portailCopie) {
    haptique();
    if (await copieTexte(d.portailCopie)) {
      fait(b);
      toast(`Lien de ${d.name} copié`);
    } else {
      toast("Copie impossible : ouvre le lien et copie l'adresse", "error");
    }
    return;
  }

  if (d.portailCree) {
    return agir(
      b,
      async () => {
        const s = await postJSON(`/api/senders/${d.portailCree}/portail`);
        await loadSenders();
        const lien = lienPortail(s);
        if (lien && (await copieTexte(lien))) return `Espace de ${d.name} créé · lien copié`;
        return `Espace de ${d.name} créé`;
      },
      { succes: (texte) => texte, eclats: true }
    );
  }

  if (d.portailRegenere) {
    const ok = await confirmer({
      titre: `Nouveau lien pour ${d.name} ?`,
      message: "L'ancien lien cessera de marcher immédiatement. Il faudra lui envoyer le nouveau.",
      action: "Régénérer",
    });
    if (!ok) return;
    return agir(
      b,
      async () => {
        const s = await postJSON(`/api/senders/${d.portailRegenere}/portail`);
        await loadSenders();
        const lien = lienPortail(s);
        if (lien && (await copieTexte(lien))) return "Nouveau lien copié · l'ancien ne marche plus";
        return "Nouveau lien créé · l'ancien ne marche plus";
      },
      { succes: (texte) => texte }
    );
  }

  if (d.portailCoupe) {
    const ok = await confirmer({
      titre: `Désactiver l'espace de ${d.name} ?`,
      message: "Son lien cessera de marcher. Tu pourras en recréer un nouveau plus tard.",
      action: "Désactiver",
      danger: true,
    });
    if (!ok) return;
    return agir(
      b,
      async () => {
        await fetchJSON(`/api/senders/${d.portailCoupe}/portail`, { method: "DELETE" });
        await loadSenders();
      },
      { succes: `Espace de ${d.name} désactivé` }
    );
  }
});

// Remplit les deux listes deroulantes de fusion en conservant la selection
// courante si les noms existent toujours.
function renderMergePairSelects(rows) {
  for (const id of ["merge-source", "merge-target"]) {
    const select = $(id);
    if (!select) continue;
    const previous = select.value;
    select.innerHTML = rows.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("");
    if (rows.some((s) => String(s.id) === previous)) select.value = previous;
  }
  // deux fois le meme expediteur ne fusionne rien : la cible part sur un autre
  const source = $("merge-source");
  const cible = $("merge-target");
  if (rows.length > 1 && source.value === cible.value) cible.selectedIndex = source.selectedIndex === 0 ? 1 : 0;
}

async function loadMergeCandidates() {
  const rows = await fetchJSON("/api/senders/merge-candidates");
  if (!hasChanged("mergeCandidates", rows)) return;

  rendRepliable("merge-rows", rows, {
    nom: (s) => s.name,
    cle: (s) => s.id,
    videHtml: vide("layers", "Aucun expéditeur pour le moment"),
    html: (s) => `
      <label class="lrow merge-row${s.mergeable ? "" : " is-protected"}" data-key="${s.id}">
        <input type="checkbox" class="check merge-check" value="${s.id}" ${s.mergeable ? "" : "disabled"} ${s.mergeable && regroupesChoisis.has(s.id) ? "checked" : ""} aria-label="${escapeAttr(s.name)}" />
        <div class="lrow-main">
          <div class="lrow-title">${escapeHtml(s.name)}</div>
          <div class="lrow-sub">${pluriel(s.colisCount, "colis", "colis")} · ${Math.round(s.pct * 100)} % du CA${s.mergeable ? "" : " · protégé"}</div>
        </div>
      </label>`,
  });
  updateMergeButtonState();
}

// les expediteurs coches pour « Autre » : gardes quand la liste se redessine
// (recherche, « voir les autres »), meme ceux qui ne sont plus affiches
const regroupesChoisis = new Set();

function updateMergeButtonState() {
  for (const el of document.querySelectorAll(".merge-check")) {
    if (el.checked) regroupesChoisis.add(Number(el.value));
    else regroupesChoisis.delete(Number(el.value));
  }
  const checked = regroupesChoisis.size;
  const btn = $("merge-to-other-btn");
  btn.disabled = checked === 0;
  btn.textContent =
    checked > 0
      ? `Fusionner ${pluriel(checked, "expéditeur", "expéditeurs")} en « Autre »`
      : "Fusionner la sélection en « Autre »";
}

// --- Poids ------------------------------------------------------------------------
// Les colis payes au kilo : ce qu'il reste a faire, ce que ca rapporte, et le
// total a demander a chaque expediteur.

const nfKilos = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const kilos = (g) => `${nfKilos.format((Number(g) || 0) / 1000)} kg`;
const transporteurPoids = (code) => (code === "BJ" ? "BJ" : CARRIER_LABELS[code] || code);
let poidsParExpediteur = [];

async function loadPoids() {
  const instant = instantLecture();
  const lignes = await fetchJSON("/api/debts/poids");
  // partie avant une ecriture : peut-etre l'etat d'avant (B03)
  if (!lectureFraiche(instant) || !hasChanged("poids", lignes)) return;
  poidsParExpediteur = lignes;

  const aFaire = lignes.flatMap((e) => e.a_faire).reduce((s, c) => s + c.poids_g, 0);
  compte($("poids-a-faire"), aFaire, { format: kilos });
  compte($("poids-a-recevoir"), lignes.reduce((s, e) => s + e.owed, 0), { format: euro });

  rendListe($("poids-rows"), lignes, {
    cle: (e) => e.sender_name,
    videHtml: vide("check", "Aucun poids à faire", "Écris « 5 kg » dans la légende du fichier, ou réponds-lui /poids 5."),
    html: (e) => {
      const nom = escapeAttr(e.sender_name);
      return `
      <div class="lrow poids" data-key="${nom}">
        ${avatar(e.sender_name)}
        <div class="lrow-main">
          <div class="lrow-title" title="${nom}">${escapeHtml(e.sender_name)}</div>
          <div class="lrow-sub">${e.owed ? `<span class="debt">${euro(e.owed)}</span> · ${kilos(e.poids_g)}` : "Rien à payer"}</div>
        </div>
        ${
          e.owed
            ? `<button class="btn btn-icon btn-sm btn-ghost" data-poids-copie="${nom}" type="button" aria-label="Copier le total des poids de ${nom}" title="Copier le total à lui envoyer">${ico("copy")}</button>
               <button class="btn btn-sm btn-tinted" data-poids-paye="${nom}" type="button">Payé</button>`
            : ""
        }
        <ul class="poids-colis">
          ${e.a_faire
            .map(
              (c) => `<li class="carrier" data-carrier="${escapeAttr(c.carrier)}"><span class="carrier-dot"></span><b>${kilos(c.poids_g)}</b><span>${escapeHtml(transporteurPoids(c.carrier))}</span><span class="poids-prix">${c.paye ? "payé" : euro(c.owed)}</span></li>`
            )
            .join("")}
          ${e.dropes.count ? `<li class="is-drope"><b>${kilos(e.dropes.poids_g)}</b><span>${pluriel(e.dropes.count, "déjà dropé", "déjà dropés")}</span><span class="poids-prix">${euro(e.dropes.owed)}</span></li>` : ""}
        </ul>
      </div>`;
    },
  });
}

// Le message a envoyer a l'expediteur : chaque poids, puis le total.
function textePoids(e) {
  const lignes = e.a_faire.filter((c) => c.owed).map((c) => `• ${kilos(c.poids_g)} ${transporteurPoids(c.carrier)} : ${euro(c.owed)}`);
  if (e.dropes.count) lignes.push(`• ${pluriel(e.dropes.count, "colis déjà dropé", "colis déjà dropés")}, ${kilos(e.dropes.poids_g)} : ${euro(e.dropes.owed)}`);
  return [...lignes, `Total des poids : ${kilos(e.poids_g)} = ${euro(e.owed)}`].join("\n");
}

$("poids-rows").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-poids-copie], [data-poids-paye]");
  const e = b && poidsParExpediteur.find((x) => x.sender_name === (b.dataset.poidsCopie ?? b.dataset.poidsPaye));
  if (!e) return;

  if (b.dataset.poidsCopie !== undefined) {
    haptique();
    if (await copieTexte(textePoids(e))) {
      fait(b);
      toast(`Total de ${e.sender_name} copié`);
    } else {
      toast("Copie impossible sur cet appareil", "error");
    }
    return;
  }

  const ok = await confirmer({
    titre: `${e.sender_name} a payé ses poids ?`,
    message: `${euro(e.owed)} pour ${kilos(e.poids_g)}. Ce montant sera retiré de ce qu'il reste à payer ; le prix des colis eux-mêmes reste dû.`,
    action: "Marquer payé",
  });
  if (!ok) return;
  agir(
    b,
    async () => {
      // le montant confirme part avec : s'il a change, le serveur refuse
      try {
        await postJSON(`/api/debts/${encodeURIComponent(e.sender_name)}/pay-poids`, { owed: e.owed });
      } finally {
        await refreshAll().catch(() => {});
      }
    },
    { succes: `Poids de ${e.sender_name} payés`, eclats: true }
  );
});

// --- Acces au bot -------------------------------------------------------------
// Qui peut envoyer ses PDF au bot sans etre dans le groupe : ceux qui lui ont
// ecrit sans acces (« demandes », un appui les autorise) et ceux autorises.
function ligneAccesBot(p, demande) {
  const nom = escapeAttr(p.nom);
  const quand = p.le ? new Date(p.le).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "";
  const action = demande
    ? `<button class="btn btn-sm btn-primary" data-bot-autorise="${escapeAttr(p.id)}" data-name="${nom}" type="button">${ico("check")}<span>Autoriser</span></button>`
    : `<button class="btn btn-icon btn-sm btn-ghost" data-bot-retire="${escapeAttr(p.id)}" data-name="${nom}" type="button" aria-label="Retirer l'accès de ${nom}">${ico("x")}</button>`;
  return `
    <div class="lrow portail-row${demande ? "" : " is-actif"}">
      ${avatar(p.nom)}
      <div class="lrow-main">
        <div class="lrow-title" title="${nom}">${escapeHtml(p.nom)}</div>
        <div class="lrow-sub">${demande ? `A écrit au bot${quand ? ` le ${quand}` : ""} · pas d'accès` : `Accès donné${quand ? ` le ${quand}` : ""}`} · ${escapeHtml(p.id)}</div>
      </div>
      <div class="portail-actions">${action}</div>
    </div>`;
}

function rendAccesBot(v) {
  $("acces-bot-total").textContent = v.autorises.length ? pluriel(v.autorises.length, "personne", "personnes") : "";
  $("acces-bot-demandes").innerHTML = v.demandes.map((p) => ligneAccesBot(p, true)).join("");
  $("acces-bot-rows").innerHTML = v.autorises.length
    ? v.autorises.map((p) => ligneAccesBot(p, false)).join("")
    : vide("tag", "Personne en plus du groupe", v.demandes.length ? "" : "Demande-lui d'écrire au bot, puis recharge");
}

async function loadAccesBot() {
  try {
    rendAccesBot(await fetchJSON("/api/acces-bot"));
  } catch {
    /* la carte garde son contenu */
  }
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-bot-autorise], [data-bot-retire]");
  if (!b) return;
  const d = b.dataset;
  if (d.botAutorise) {
    return agir(b, async () => rendAccesBot(await postJSON("/api/acces-bot", { id: d.botAutorise })), {
      succes: `${d.name} peut envoyer ses PDF au bot`,
    });
  }
  const ok = await confirmer({
    titre: `Retirer l'accès de ${d.name} ?`,
    message: "Le bot refusera ses fichiers, sauf s'il est membre du groupe de travail.",
    action: "Retirer",
    danger: true,
  });
  if (!ok) return;
  agir(b, async () => rendAccesBot(await fetchJSON(`/api/acces-bot/${encodeURIComponent(d.botRetire)}`, { method: "DELETE" })), {
    succes: `Accès de ${d.name} retiré`,
  });
});

$("acces-bot-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const champ = $("acces-bot-id");
  const id = champ.value.trim();
  agir(e.submitter || e.currentTarget.querySelector("button"), async () => {
    rendAccesBot(await postJSON("/api/acces-bot", { id }));
    champ.value = "";
  }, { succes: "Identifiant autorisé" });
});

// --- Passe pas ------------------------------------------------------------------
// Qui envoie, qui recoit : parmi les personnes qui ont ecrit au bot.
function optionsPassePas(personnes, choisi) {
  const liste = [...personnes];
  if (choisi && !liste.some((p) => p.id === choisi.id)) liste.push(choisi);
  return (
    `<option value="">Personne</option>` +
    liste.map((p) => `<option value="${escapeAttr(p.id)}"${choisi?.id === p.id ? " selected" : ""}>${escapeHtml(p.nom)} · ${escapeHtml(p.id)}</option>`).join("")
  );
}

function rendPassePas(v) {
  const personnes = [...(v.personnes || [])];
  for (const d of v.destinataires || []) if (!personnes.some((p) => p.id === d.id)) personnes.push(d);
  const coches = new Set((v.destinataires || []).map((d) => d.id));
  $("passe-pas-expediteur").innerHTML = optionsPassePas(personnes, v.expediteur);
  $("passe-pas-destinataires").innerHTML = personnes.length
    ? personnes
        .map(
          (p) => `<label class="passe-pas-case"><input type="checkbox" value="${escapeAttr(p.id)}"${coches.has(p.id) ? " checked" : ""} />
            <span>${escapeHtml(p.nom)} · ${escapeHtml(p.id)}</span></label>`
        )
        .join("")
    : `<span class="setting-sub">Personne n'a encore écrit au bot</span>`;
  $("passe-pas-etat").textContent = v.expediteur && v.destinataires?.length ? `Actif · ${pluriel(v.destinataires.length, "personne reçoit", "personnes reçoivent")}` : "";
}

let passePasPersonnes = [];
async function loadPassePas() {
  // pas pendant qu'on choisit : le rafraichissement remettrait l'ancien choix
  if ($("passe-pas-form").contains(document.activeElement)) return;
  try {
    const v = await fetchJSON("/api/passe-pas");
    passePasPersonnes = v.personnes || [];
    rendPassePas(v);
  } catch {
    /* la carte garde son contenu */
  }
}

$("passe-pas-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const corps = {
    expediteur: $("passe-pas-expediteur").value,
    destinataires: [...document.querySelectorAll("#passe-pas-destinataires input:checked")].map((c) => c.value),
  };
  agir(e.submitter || e.currentTarget.querySelector("button"), async () => {
    const v = await fetchJSON("/api/passe-pas", { method: "PUT", body: JSON.stringify(corps), headers: { "Content-Type": "application/json" } });
    rendPassePas({ ...v, personnes: passePasPersonnes });
    return v.expediteur && v.destinataires.length
      ? `Passe pas : ${v.expediteur.nom} → ${v.destinataires.map((d) => d.nom).join(", ")}`
      : "Passe pas désactivé";
  }, { succes: (texte) => texte });
});

// --- Connexion : cet appareil, les autres ----------------------------------------
// La session de cet appareil expire 72 h apres la connexion, quoi qu'il
// arrive ; « Déconnecter tous les appareils » ferme toutes les sessions cote
// serveur (celle-ci comprise).
async function loadSecurite() {
  try {
    const s = await fetchJSON("/api/auth/session");
    const fin = new Date(s.expireLe);
    const quand = fin.toLocaleString("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    $("securite-etat").textContent = `Connecté jusqu'à ${quand}${s.appareils > 1 ? ` · ${pluriel(s.appareils, "appareil connecté", "appareils connectés")}` : ""}`;
  } catch {
    /* la ligne garde son texte */
  }
}

$("deconnexion").addEventListener("click", (e) =>
  agir(e.currentTarget, async () => {
    await postJSON("/api/auth/deconnexion");
    location.replace("/connexion");
  })
);

$("deconnexion-partout").addEventListener("click", async (e) => {
  const ok = await confirmer({
    titre: "Déconnecter tous les appareils ?",
    message: "Toutes les sessions ouvertes (téléphones, ordinateurs, app) sont fermées tout de suite, celle-ci comprise. Le mot de passe sera redemandé partout.",
    action: "Tout déconnecter",
    danger: true,
  });
  if (!ok) return;
  agir(e.currentTarget, async () => {
    await postJSON("/api/auth/deconnexion-partout");
    location.replace("/connexion");
  });
});
