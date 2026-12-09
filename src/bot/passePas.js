// « Passe pas » : tout ce qu'une personne envoie au bot en prive (une photo,
// avec ou sans description, puis ses messages) est recopie aussitot a une
// autre. Les deux sont choisis dans les reglages du site, parmi les personnes
// qui ont ecrit au bot (bot/accesBot.js). Ces messages ne sont jamais des colis.
const { getSetting, setSetting, journalise } = require("../db");
const { lisAccesBot } = require("./accesBot");

const CLE = "passe_pas";

function lisPassePas() {
  try {
    const v = JSON.parse(getSetting(CLE, "{}"));
    return { expediteur: v?.expediteur || null, destinataire: v?.destinataire || null };
  } catch {
    return { expediteur: null, destinataire: null };
  }
}

// ceux qui ont ecrit au bot (acces au bot), une fois chacun
function personnesConnues() {
  const { autorises, demandes, vus } = lisAccesBot();
  const parId = new Map();
  for (const p of [...vus, ...demandes, ...autorises]) parId.set(p.id, { id: p.id, nom: p.nom });
  return [...parId.values()];
}

// le nom connu d'un identifiant (accès au bot), sinon « #id »
function personne(idBrut) {
  const id = String(idBrut ?? "").trim();
  if (!id) return null;
  if (!/^[1-9]\d{0,14}$/.test(id)) throw new Error("Identifiant Telegram invalide");
  const connu = personnesConnues().find((p) => p.id === id);
  return { id, nom: connu?.nom || `#${id}` };
}

function reglePassePas({ expediteur, destinataire }) {
  const v = { expediteur: personne(expediteur), destinataire: personne(destinataire) };
  if (v.expediteur && v.destinataire && v.expediteur.id === v.destinataire.id) {
    throw new Error("Choisis deux personnes différentes");
  }
  setSetting(CLE, JSON.stringify(v));
  journalise(
    "reglage",
    v.expediteur && v.destinataire ? `Passe pas : ${v.expediteur.nom} → ${v.destinataire.nom}` : "Passe pas désactivé"
  );
  return v;
}

// un message prive de l'expediteur « passe pas » (hors commandes)
function estPassePas(msg) {
  if (msg?.chat?.type !== "private" || msg.from?.is_bot) return false;
  if ((msg.text || "").startsWith("/")) return false;
  const { expediteur, destinataire } = lisPassePas();
  return Boolean(expediteur && destinataire && String(msg.from?.id) === expediteur.id);
}

// Recopie le message tel quel (photo et sa description, texte) au destinataire.
// Telegram refuse tant que le destinataire n'a jamais ecrit au bot : on le dit.
async function transmetPassePas(bot, msg) {
  const { destinataire } = lisPassePas();
  try {
    await bot.copyMessage(destinataire.id, msg.chat.id, msg.message_id);
    return true;
  } catch (err) {
    console.error("[bot] passe pas :", err.message);
    await bot
      .sendMessage(msg.chat.id, `⚠️ Pas transmis à ${destinataire.nom} : il doit d'abord écrire un message au bot.`, {
        reply_to_message_id: msg.message_id,
        allow_sending_without_reply: true,
      })
      .catch(() => {});
    return false;
  }
}

module.exports = { lisPassePas, reglePassePas, estPassePas, transmetPassePas, personnesConnues };
