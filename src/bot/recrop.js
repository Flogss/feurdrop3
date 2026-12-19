// /recrop en reponse au fichier d'un colis : il est recadre sur son etiquette
// (src/recadre.js), le recadre prend sa place -- meme topic, meme legende, memes
// boutons -- et l'ancien message est efface. Le colis imprime desormais le
// recadre. /recropcancel en reponse au recadre remet l'original (son file_id
// est garde : Telegram le sert encore apres l'effacement du message).
const { findAnyColisByMessage, setColisMessage, getSetting, setSetting } = require("../db");
const { ecritureGroupe, replyEphemeral } = require("./outils");
const { boutonsDe, retiensBoutons, aDesBoutons } = require("./boutons");
const { recadreEtiquette } = require("../recadre");

const cleAvant = (colisId) => `recrop_avant:${colisId}`;

async function telecharge(bot, fileId) {
  const lien = await bot.getFileLink(fileId);
  const r = await fetch(lien, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`téléchargement du PDF : HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

// Le colis vise par la reponse, sur SA copie (celle qu'on remplace) ; sinon
// un message d'explication et null.
function colisVise(bot, msg, commande) {
  const dit = (texte) => {
    replyEphemeral(bot, msg, texte, {}, 8000);
    return null;
  };
  const reply = msg.reply_to_message;
  if (!reply) return dit(`Réponds au fichier avec ${commande}.`);
  const colis = findAnyColisByMessage(msg.chat.id, reply.message_id);
  if (!colis) return dit("Ce message n'est pas un colis.");
  if (colis.chat_id !== msg.chat.id || colis.message_id !== reply.message_id) return dit(`Réponds à la copie du fichier dans le groupe avec ${commande}.`);
  if (colis.file_kind !== "pdf") return dit("Seul un PDF se recadre.");
  return colis;
}

// Pose `fichier` (octets ou file_id) a la place du message du colis, puis
// efface l'ancien. En cas d'echec de l'envoi, rien n'est efface.
async function remplace(bot, msg, colis, fichier) {
  const reply = msg.reply_to_message;
  const clavier = aDesBoutons(colis) ? boutonsDe(colis) : null;
  const topic = reply.message_thread_id || msg.message_thread_id;
  const options = {
    ...(topic ? { message_thread_id: topic } : {}),
    ...(reply.caption ? { caption: reply.caption, caption_entities: reply.caption_entities } : {}),
    ...(clavier ? { reply_markup: clavier } : {}),
  };
  const nom = reply.document?.file_name || colis.file_name || "etiquette.pdf";
  const envoye = await ecritureGroupe(
    () => bot.sendDocument(colis.chat_id, fichier, options, typeof fichier === "string" ? {} : { filename: nom, contentType: "application/pdf" }),
    { envoi: true }
  );
  setColisMessage(colis.id, colis.chat_id, envoye.message_id, envoye.document?.file_id || (typeof fichier === "string" ? fichier : null));
  if (clavier) retiensBoutons(colis.chat_id, envoye.message_id, clavier);
  await ecritureGroupe(() => bot.deleteMessage(colis.chat_id, colis.message_id)).catch((err) =>
    console.error("[bot] /recrop : ancien fichier pas efface :", err.message)
  );
}

async function handleRecrop(bot, msg) {
  const colis = colisVise(bot, msg, "/recrop");
  if (!colis) return;
  let octets;
  try {
    octets = await recadreEtiquette(await telecharge(bot, colis.file_id));
  } catch (err) {
    replyEphemeral(bot, msg, `Recadrage impossible : ${err.message}`, {}, 10000);
    return;
  }
  if (!octets) {
    replyEphemeral(bot, msg, "Rien à recadrer : déjà au format, ou étiquette introuvable sur la feuille.", {}, 10000);
    return;
  }
  try {
    await remplace(bot, msg, colis, octets);
  } catch (err) {
    replyEphemeral(bot, msg, `Envoi du recadré impossible : ${err.message}`, {}, 10000);
    return;
  }
  // l'original, garde au premier recadrage : /recropcancel le rend toujours
  if (!getSetting(cleAvant(colis.id), "")) setSetting(cleAvant(colis.id), colis.file_id);
  replyEphemeral(bot, msg, "✂️ Recadré. /recropcancel en réponse au fichier pour remettre l'original.", {}, 10000);
}

async function handleRecropCancel(bot, msg) {
  const colis = colisVise(bot, msg, "/recropcancel");
  if (!colis) return;
  const original = getSetting(cleAvant(colis.id), "");
  if (!original) {
    replyEphemeral(bot, msg, "Ce fichier n'a pas été recadré (ou l'original est déjà remis).", {}, 8000);
    return;
  }
  try {
    await remplace(bot, msg, colis, original);
  } catch (err) {
    replyEphemeral(bot, msg, `Original pas remis : ${err.message}`, {}, 10000);
    return;
  }
  setSetting(cleAvant(colis.id), "");
  replyEphemeral(bot, msg, "↩️ Original remis.", {}, 8000);
}

module.exports = { handleRecrop, handleRecropCancel };
