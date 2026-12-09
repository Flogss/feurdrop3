// Les personnes ajoutees depuis les parametres de l'app : elles se servent du
// bot comme un membre du groupe (fichiers, commandes d'equipe), sans toucher a
// TELEGRAM_ALLOWED_USERS, qui reste la liste des administrateurs.
//
// Personne ne connait son identifiant Telegram : quelqu'un qui ecrit au bot
// sans acces est note dans « demandes », et un appui dans l'app l'autorise.
const { getSetting, setSetting, journalise } = require("../db");

const CLE = "acces_bot";
const MAX_DEMANDES = 15;

function lisAccesBot() {
  try {
    const v = JSON.parse(getSetting(CLE, "{}"));
    return {
      autorises: Array.isArray(v?.autorises) ? v.autorises : [],
      demandes: Array.isArray(v?.demandes) ? v.demandes : [],
      // tous ceux qui ont ecrit au bot en prive, acces ou pas : la liste du
      // « passe pas » (bot/passePas.js)
      vus: Array.isArray(v?.vus) ? v.vus : [],
    };
  } catch {
    return { autorises: [], demandes: [], vus: [] };
  }
}

const ecris = (v) => setSetting(CLE, JSON.stringify(v));

function estAutoriseBot(userId) {
  return userId != null && lisAccesBot().autorises.some((p) => p.id === String(userId));
}

function nomDe(from) {
  if (from?.username) return `@${from.username}`;
  return [from?.first_name, from?.last_name].filter(Boolean).join(" ").slice(0, 60) || `#${from?.id}`;
}

// quelqu'un a ecrit au bot sans y avoir acces : il apparait dans l'app
function noteDemande(from) {
  if (!from?.id || from.is_bot) return;
  const id = String(from.id);
  const v = lisAccesBot();
  if (v.autorises.some((p) => p.id === id)) return;
  v.demandes = [{ id, nom: nomDe(from), le: new Date().toISOString() }, ...v.demandes.filter((d) => d.id !== id)].slice(0, MAX_DEMANDES);
  ecris(v);
}

// quelqu'un ecrit au bot en prive : retenu une fois (une ecriture par
// nouvelle personne, pas par message)
function noteVu(from) {
  if (!from?.id || from.is_bot) return;
  const id = String(from.id);
  const v = lisAccesBot();
  if (v.vus.some((p) => p.id === id)) return;
  v.vus = [{ id, nom: nomDe(from), le: new Date().toISOString() }, ...v.vus].slice(0, 50);
  ecris(v);
}

function autoriseBot(idBrut, nomBrut) {
  const id = String(idBrut ?? "").trim();
  // un identifiant ne commence jamais par 0 ni par + : c'est alors un numero de telephone
  if (!/^[1-9]\d{0,14}$/.test(id)) throw new Error("Identifiant Telegram invalide : pas le numéro de téléphone, le nombre qui apparaît quand la personne écrit au bot");
  const v = lisAccesBot();
  const demande = v.demandes.find((d) => d.id === id);
  const nom = String(nomBrut || demande?.nom || "").trim().slice(0, 60) || `#${id}`;
  v.autorises = [...v.autorises.filter((p) => p.id !== id), { id, nom, le: new Date().toISOString() }];
  v.demandes = v.demandes.filter((d) => d.id !== id);
  ecris(v);
  journalise("reglage", `Accès au bot donné à ${nom}`);
  return v;
}

function retireBot(idBrut) {
  const id = String(idBrut ?? "").trim();
  const v = lisAccesBot();
  const personne = v.autorises.find((p) => p.id === id);
  if (!personne) return v;
  v.autorises = v.autorises.filter((p) => p.id !== id);
  ecris(v);
  journalise("reglage", `Accès au bot retiré à ${personne.nom}`);
  return v;
}

module.exports = { lisAccesBot, estAutoriseBot, noteDemande, noteVu, autoriseBot, retireBot };
