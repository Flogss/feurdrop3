// « Passe pas » : tout ce qu'une personne envoie au bot en prive (une photo,
// avec ou sans description, puis ses messages) est recopie aussitot a une ou
// plusieurs autres. Tous sont choisis dans les reglages du site, parmi les
// personnes qui ont ecrit au bot (bot/accesBot.js). Jamais des colis.
const { getSetting, setSetting, journalise } = require("../db");
const { lisAccesBot } = require("./accesBot");

const CLE = "passe_pas";

function lisPassePas() {
  try {
    const v = JSON.parse(getSetting(CLE, "{}"));
    // un reglage d'avant (un seul destinataire) reste valable
    const destinataires = Array.isArray(v?.destinataires) ? v.destinataires : v?.destinataire ? [v.destinataire] : [];
    return { expediteur: v?.expediteur || null, destinataires };
  } catch {
    return { expediteur: null, destinataires: [] };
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

function reglePassePas({ expediteur, destinataires = [] }) {
  const qui = personne(expediteur);
  const ids = [...new Set((Array.isArray(destinataires) ? destinataires : [destinataires]).map(String))];
  const pour = ids.map(personne).filter(Boolean);
  if (qui && pour.some((p) => p.id === qui.id)) throw new Error("Celui qui envoie ne peut pas aussi recevoir");
  const v = { expediteur: qui, destinataires: pour };
  setSetting(CLE, JSON.stringify(v));
  journalise(
    "reglage",
    qui && pour.length ? `Passe pas : ${qui.nom} → ${pour.map((p) => p.nom).join(", ")}` : "Passe pas désactivé"
  );
  return v;
}

// un message prive de l'expediteur « passe pas » (hors commandes)
function estPassePas(msg) {
  if (msg?.chat?.type !== "private" || msg.from?.is_bot) return false;
  if ((msg.text || "").startsWith("/")) return false;
  const { expediteur, destinataires } = lisPassePas();
  return Boolean(expediteur && destinataires.length && String(msg.from?.id) === expediteur.id);
}

// Recopie le message tel quel (photo et sa description, texte) a chaque
// destinataire. Telegram refuse tant qu'un destinataire n'a jamais ecrit au
// bot : l'envoyeur est prevenu, pour lui seul.
async function transmetPassePas(bot, msg) {
  const { destinataires } = lisPassePas();
  const rates = [];
  for (const d of destinataires) {
    try {
      await bot.copyMessage(d.id, msg.chat.id, msg.message_id);
    } catch (err) {
      console.error(`[bot] passe pas vers ${d.id} :`, err.message);
      rates.push(d.nom);
    }
  }
  if (rates.length) {
    await bot
      .sendMessage(msg.chat.id, `⚠️ Pas transmis à ${rates.join(", ")} : il faut d'abord écrire un message au bot.`, {
        reply_to_message_id: msg.message_id,
        allow_sending_without_reply: true,
      })
      .catch(() => {});
  }
  return rates.length < destinataires.length;
}

module.exports = { lisPassePas, reglePassePas, estPassePas, transmetPassePas, personnesConnues };
