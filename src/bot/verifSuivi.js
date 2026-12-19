// /suivi et /stopsuivi : des etiquettes dont on veut savoir si elles sont
// bien parties. Comme /bj, les fichiers envoyes pendant le mode ne sont pas des
// colis -- rien n'est compte ni republie --, on n'en garde que le numero.
// /stopsuivi : chaque numero est verifie par le controle des depots, avec sa
// regle (« Posté confirmé » = un scan physique du transporteur) :
//   - La Poste, Colissimo, Chronopost, DPD (et UPS / DHL si leurs cles sont
//     posees) : l'API officielle, tout de suite ;
//   - Mondial Relay, GLS, DHL sans cle : l'application du PC lit la page
//     officielle (seulement pour un colis drope dans l'app) ; on attend sa
//     lecture avant de repondre.
// Ceux qui ne sont pas drop, ou pas verifiables, reviennent avec leur lien.
const { getSetting, setSetting, colisAvecNumero } = require("../db");
const { batchKey, replyEphemeral, threadOpts, queueReaction } = require("./outils");
const { fusionPermise } = require("./fusion");
const { enBlocs } = require("./liensBj");
const { suiviDuColis } = require("../suiviColis");
const depots = require("../controle/depots");
const { analyseDepot } = require("../controle/analyse");

const ADAPTATEURS = {
  laposte: require("../controle/laposte"),
  ups: require("../controle/ups"),
  dhl: require("../controle/dhl"),
};
// le PC lit une page toutes les ~3 s : 15 min laissent le temps a 200 pages
const ATTENTE_PC_MS = 15 * 60 * 1000;
const POINTAGE_PC_MS = 20 * 1000;

const minuteurs = new Map();
const cle = (msg) => `verif_suivi:${batchKey(msg.chat.id, msg.message_thread_id)}`;
const pluriel = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`;
const attends = (ms) => new Promise((r) => setTimeout(r, ms));

function lis(msg) {
  try {
    return JSON.parse(getSetting(cle(msg), "") || "null");
  } catch {
    return null;
  }
}

function ecris(msg, etat) {
  setSetting(cle(msg), etat ? JSON.stringify(etat) : "");
}

function texteCompteur(etat) {
  const n = etat.fichiers.length;
  const sans = etat.illisibles.length;
  return (
    `🔎 Mode suivi\n` +
    `${n === 0 && !sans ? "Envoie tes étiquettes" : pluriel(n, "numéro lu", "numéros lus")}` +
    `${sans ? ` · ${pluriel(sans, "fichier sans numéro", "fichiers sans numéro")}` : ""} : elles ne comptent pas.\n` +
    `/stopsuivi pour vérifier si elles sont bien drop.`
  );
}

async function handleSuivi(bot, msg) {
  if (!fusionPermise(msg)) return;
  const deja = lis(msg);
  if (deja) {
    replyEphemeral(bot, msg, `Déjà en mode suivi (${pluriel(deja.fichiers.length, "numéro", "numéros")}). /stopsuivi pour vérifier.`, {}, 8000);
    return;
  }
  // l'etat d'abord : un fichier envoye juste apres la commande est deja pris
  ecris(msg, { fichiers: [], illisibles: [], doublons: 0, messageId: null });
  const envoye = await bot.sendMessage(msg.chat.id, texteCompteur(lis(msg)), threadOpts(msg)).catch(() => null);
  const etat = lis(msg);
  if (etat && envoye) {
    etat.messageId = envoye.message_id;
    ecris(msg, etat);
    if (etat.fichiers.length || etat.illisibles.length) majCompteur(bot, msg);
  } else if (envoye) {
    bot.deleteMessage(msg.chat.id, envoye.message_id).catch(() => {});
  }
}

// Vrai si le fichier a ete pris par le mode suivi en cours.
function ajouteASuivi(bot, msg, attachment) {
  if (!fusionPermise(msg)) return false;
  const etat = lis(msg);
  if (!etat) return false;
  const s = suiviDuColis({ file_name: attachment.fileName, caption: msg.caption });
  if (!s) etat.illisibles.push(attachment.fileName || `message ${msg.message_id}`);
  else if (etat.fichiers.some((f) => f.numero === s.numero)) etat.doublons += 1;
  else etat.fichiers.push({ numero: s.numero, code: s.transporteur, nom: s.nom, lien: s.lien || s.page, messageId: msg.message_id });
  ecris(msg, etat);
  queueReaction(bot, msg.chat.id, msg.message_id, s ? "✍" : "🤔", "👌");
  majCompteur(bot, msg);
  return true;
}

function majCompteur(bot, msg) {
  const k = cle(msg);
  clearTimeout(minuteurs.get(k));
  minuteurs.set(
    k,
    setTimeout(() => {
      minuteurs.delete(k);
      const etat = lis(msg);
      if (etat?.messageId) bot.editMessageText(texteCompteur(etat), { chat_id: msg.chat.id, message_id: etat.messageId }).catch(() => {});
    }, 800)
  );
}

// Le verdict du controle : « Posté confirmé » = drop ; sans lecture possible
// (bloque, en attente, numero incorrect) = impossible a verifier.
function verdict(controle) {
  if (controle.categorie === "confirme") return { etat: "drop", raison: controle.preuve?.statut || controle.libelle };
  const impossible = ["bloque", "en_attente", "incorrect"].includes(controle.categorie);
  return { etat: impossible ? "impossible" : "pas_drop", raison: controle.raison || controle.libelle };
}

/** Un numero : { etat: drop | pas_drop | impossible | pc, raison, colisId? } */
async function verifieNumero(f, par) {
  const t = depots.infoTransporteur(f.code);
  const colis = colisAvecNumero(f.numero);
  if (colis?.status === "dropped") {
    // un colis drope dans l'app : la verification du site (« Vérifier »),
    // qui enregistre la lecture et, pour MR / GLS, la confie au PC
    try {
      const d = await depots.verifieColis(colis.id, { par });
      if (d.controle.categorie !== "confirme" && d.enAttenteDuMac) return { etat: "pc", colisId: colis.id };
      return verdict(d.controle);
    } catch (err) {
      return { etat: "impossible", raison: err.message };
    }
  }
  const adaptateur = ADAPTATEURS[t.methode];
  if (adaptateur?.estConfigure()) {
    try {
      const lecture = await adaptateur.verifie(f.numero);
      return verdict(analyseDepot({ colis: colis || { created_at: null, dropped_at: null }, evenements: lecture.evenements || [], transporteur: t }));
    } catch (err) {
      return { etat: "impossible", raison: err.message };
    }
  }
  if (t.methode === "navigateur") return { etat: "impossible", raison: "pas dropé dans l'app : ton PC ne lit que les colis dropés" };
  return { etat: "impossible", raison: t.raison || "pas de vérification automatique" };
}

// Les numeros confies au PC : on repasse jusqu'a ce qu'il les ait lus.
async function attendsLePc(resultats, { attente = ATTENTE_PC_MS, pointage = POINTAGE_PC_MS } = {}) {
  const fin = Date.now() + attente;
  while (resultats.some((r) => r.etat === "pc") && Date.now() < fin) {
    await attends(pointage);
    for (const r of resultats.filter((x) => x.etat === "pc")) {
      try {
        const d = depots.detail(r.colisId);
        if (d.controle.categorie === "confirme" || !d.enAttenteDuMac) Object.assign(r, verdict(d.controle));
      } catch (err) {
        Object.assign(r, { etat: "impossible", raison: err.message });
      }
    }
  }
  for (const r of resultats.filter((x) => x.etat === "pc")) Object.assign(r, { etat: "impossible", raison: "ton PC ne l'a pas lu (éteint ou application fermée ?)" });
}

function rapport(resultats, illisibles, doublons) {
  const de = (etat) => resultats.filter((r) => r.etat === etat);
  const drop = de("drop");
  const pas = de("pas_drop");
  const imp = de("impossible");
  const entete = [
    `🔎 Vérification de ${pluriel(resultats.length, "numéro", "numéros")}`,
    `✅ ${drop.length} bien drop · ❌ ${pas.length} pas drop · ❔ ${imp.length + illisibles.length} impossible à vérifier`,
    doublons ? `(${pluriel(doublons, "doublon ignoré", "doublons ignorés")})` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const ligne = (r) => `${r.numero} · ${r.nom}${r.raison ? ` — ${r.raison.slice(0, 140)}` : ""}\n${r.lien || ""}`;
  const lignes = [
    ...(pas.length ? ["", "❌ Pas drop :", ...pas.map(ligne)] : []),
    ...(imp.length ? ["", "❔ Impossible à vérifier :", ...imp.map(ligne)] : []),
    ...(illisibles.length ? ["", "❔ Sans numéro lisible :", ...illisibles.map((n) => `📄 ${n}`)] : []),
    ...(drop.length ? ["", "✅ Bien drop :", ...drop.map((r) => `${r.numero} · ${r.nom}`)] : []),
  ];
  return enBlocs(`${entete}\n`, lignes);
}

async function handleStopSuivi(bot, msg, options = {}) {
  if (!fusionPermise(msg)) return;
  const etat = lis(msg);
  if (!etat) {
    replyEphemeral(bot, msg, "Pas de mode suivi en cours. /suivi pour en commencer un.", {}, 8000);
    return;
  }
  // fin du mode : les fichiers suivants redeviennent des colis
  ecris(msg, null);
  clearTimeout(minuteurs.get(cle(msg)));
  minuteurs.delete(cle(msg));
  if (etat.messageId) bot.deleteMessage(msg.chat.id, etat.messageId).catch(() => {});
  const envoie = (texte) => bot.sendMessage(msg.chat.id, texte, { ...threadOpts(msg), disable_web_page_preview: true }).catch(() => {});

  const fichiers = [...etat.fichiers].sort((a, b) => a.messageId - b.messageId);
  if (!fichiers.length) {
    await envoie(`Mode suivi arrêté : aucun numéro lu.${etat.illisibles.length ? `\nSans numéro : ${etat.illisibles.slice(0, 5).join(", ")}` : ""}`);
    return;
  }
  await envoie(`⏳ Je vérifie ${pluriel(fichiers.length, "numéro", "numéros")}…`);

  const par = msg.from?.username ? `@${msg.from.username}` : msg.from?.first_name || "Telegram";
  const { intervalleMs } = depots.reglages();
  const resultats = [];
  for (let i = 0; i < fichiers.length; i++) {
    // le rythme du controle : La Poste ralentit au-dela
    if (i > 0) await attends(options.intervalleMs ?? intervalleMs);
    resultats.push({ ...fichiers[i], ...(await verifieNumero(fichiers[i], par)) });
  }
  const auPc = resultats.filter((r) => r.etat === "pc").length;
  if (auPc) {
    await envoie(`🖥 ${pluriel(auPc, "numéro envoyé", "numéros envoyés")} à l'application de ton PC (Mondial Relay, GLS…) : je réponds dès qu'ils sont lus.`);
    await attendsLePc(resultats, options);
  }
  for (const bloc of rapport(resultats, etat.illisibles, etat.doublons)) await envoie(bloc);
}

module.exports = { handleSuivi, handleStopSuivi, ajouteASuivi, verifieNumero, rapport };
