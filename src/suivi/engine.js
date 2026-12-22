const { suiviDbPath } = require("./paths");

// Lancer des verifications depuis le site, avec le moteur du bot.
//
// runJob() ne connait ni Telegram ni le dashboard : il prend un store, un
// client et un limiteur, et previent a chaque numero. On s'en sert tel quel.
//
// Un seul limiteur pour tout le processus : le bot et le site tapent la meme
// cle Okapi, et La Poste met une cle au piquet plusieurs minutes quand on
// depasse. Deux limiteurs a 10/s feraient 20/s et donc un blocage.

const PER_SECOND = Number(process.env.SUIVI_MAX_PER_SEC) || 10;
const CONCURRENCY = Number(process.env.SUIVI_CONCURRENCY) || 5;
const FINDS_KEPT = 60; // de quoi alimenter l'animation sans gonfler la memoire

let modules = null;
let limiter = null;
let store = null;
let client = null;

let current = null; // job en cours, cote runtime
let queued = []; // verifications du site qui attendent leur tour
let finds = []; // dernieres trouvailles, pour l'animation
let seq = 0;

async function load() {
  if (modules) return modules;
  const [jobs, okapi, util, validate, status] = await Promise.all([
    import("./bot/jobs.js"),
    import("./bot/okapi.js"),
    import("./bot/util.js"),
    import("./bot/validate.js"),
    import("./bot/status.js"),
  ]);
  modules = { jobs, okapi, util, validate, status };
  return modules;
}

// Le limiteur est cree une fois et partage avec le bot (voir runner.js).
async function sharedLimiter() {
  if (limiter) return limiter;
  const { util } = await load();
  limiter = new util.RateLimiter(PER_SECOND * 60);
  return limiter;
}

async function resources() {
  const { jobs, okapi } = await load();
  if (!store) store = new jobs.JobStore(suiviDbPath());
  if (!client) {
    const key = process.env.OKAPI_KEY;
    if (!key) throw new Error("OKAPI_KEY absente : impossible de verifier quoi que ce soit.");
    client = new okapi.OkapiClient(key);
  }
  return { store, client, limiter: await sharedLimiter(), jobs };
}

function isRunning() {
  return Boolean(current && !current.done);
}

// Les numeros retenus d'un texte colle ou d'un fichier envoye.
async function parse(text) {
  const { validate } = await load();
  return validate.parseNumbers(text || "");
}

async function startCheck({ numbers, source = "dashboard" }) {
  if (!Array.isArray(numbers) || numbers.length === 0) throw new Error("aucun numero a verifier");

  // avant de regarder si une autre tourne : attendre ici apres coup laissait
  // deux demandes simultanees partir ensemble
  const { store: st, client: cl, limiter: lim, jobs } = await resources();

  // Une verification en cours ne fait plus echouer la suivante : elle attend
  // son tour. Le debit est de toute facon plafonne, les lancer ensemble ne
  // ferait rien gagner.
  if (isRunning()) {
    queued.push({ numbers, source });
    return { queued: queued.length, total: numbers.length, source };
  }

  const id = jobs.newJobId();
  st.create({
    id,
    chatId: "dashboard",
    fileName: source,
    total: numbers.length,
    invalidCount: 0,
    duplicates: 0,
    invalidSample: [],
  });

  const job = {
    id,
    numbers,
    checked: 0,
    errors: 0,
    counts: {},
    cancelled: false,
    source,
    total: numbers.length,
    startedAt: Date.now(),
    done: false,
  };
  current = job;
  finds = [];
  seq = 0;

  // On intercale un store qui previent a chaque resultat : c'est ce qui
  // alimente les notifications de l'ecran de chargement.
  const tap = {
    addResult(jobId, number, status) {
      st.addResult(jobId, number, status);
      seq += 1;
      finds.push({
        seq,
        number,
        milestone: status.found ? status.milestone : "not_found",
        found: Boolean(status.found),
        label: status.lastLabel || null,
      });
      if (finds.length > FINDS_KEPT) finds = finds.slice(-FINDS_KEPT);
    },
    setProgress: (...args) => st.setProgress(...args),
    finish: (...args) => st.finish(...args),
  };

  jobs
    .runJob(job, { store: tap, client: cl, limiter: lim }, { concurrency: CONCURRENCY })
    .catch((err) => {
      job.fatalError = err.message;
      job.state = "error";
    })
    .finally(() => {
      job.done = true;
      startNextQueued();
    });

  return { jobId: id, total: numbers.length, queued: 0 };
}

function startNextQueued() {
  const next = queued.shift();
  if (!next) return;
  // on laisse l'ecran afficher la fin du passage precedent avant d'enchainer
  setTimeout(() => {
    startCheck(next).catch((err) => {
      console.error("[suivi] file d'attente :", err.message);
      startNextQueued();
    });
  }, 2500);
}

// --- Verifications lancees depuis Telegram -----------------------------------
// Le bot a son propre moteur ; on se branche sur son store (voir runner.js)
// pour que l'ecran du site s'allume aussi quand un .txt part dans Telegram.
// Sans ca, une verification lancee depuis le telephone se deroulait a
// l'aveugle cote site.

function adoptExternal({ id, total, source }) {
  if (isRunning()) return; // une verification du site a la priorite d'affichage
  current = {
    id,
    total: total || 0,
    checked: 0,
    errors: 0,
    counts: {},
    cancelled: false,
    source: source || "Telegram",
    startedAt: Date.now(),
    done: false,
    external: true,
  };
  finds = [];
  seq = 0;
}

function noteExternalResult(jobId, number, status) {
  if (!current || current.id !== jobId) return;
  current.checked += 1;
  const key = status.found ? status.milestone : "not_found";
  current.counts[key] = (current.counts[key] ?? 0) + 1;
  seq += 1;
  finds.push({
    seq,
    number,
    milestone: key,
    found: Boolean(status.found),
    label: status.lastLabel || null,
  });
  if (finds.length > FINDS_KEPT) finds = finds.slice(-FINDS_KEPT);
}

function noteExternalFinish(jobId, state) {
  if (!current || current.id !== jobId) return;
  current.state = state;
  current.finishedAt = Date.now();
  current.done = true;
  // une verification du site a pu se mettre en attente derriere celle-ci
  startNextQueued();
}

let annuleExterne = () => {};
const arretExterne = (fn) => (annuleExterne = fn);

function cancel() {
  if (!isRunning()) return false;
  current.cancelled = true;
  if (current.external) annuleExterne(current.id);
  return true;
}

// Etat instantane, pour l'ecran de chargement. `since` permet au navigateur de
// ne recevoir que les trouvailles qu'il n'a pas encore affichees.
function live({ since = 0 } = {}) {
  if (!current) return { running: false, job: null, finds: [], seq: 0, queued: queued.length };

  // runJob horodate la fin : sans ca, le chrono d'un passage termine
  // continuerait de tourner a l'ecran
  const stop = current.finishedAt || Date.now();
  const elapsed = Math.max(0, Math.round((stop - current.startedAt) / 1000));
  const rate = elapsed > 0 ? current.checked / elapsed : 0;
  const left = Math.max(0, current.total - current.checked);

  return {
    running: !current.done,
    seq,
    queued: queued.length,
    job: {
      id: current.id,
      source: current.source,
      total: current.total,
      checked: current.checked,
      errors: current.errors,
      counts: current.counts,
      percent: current.total > 0 ? (current.checked / current.total) * 100 : 0,
      elapsed,
      rate: Math.round(rate * 10) / 10,
      // pas d'estimation tant qu'aucun debit n'a ete mesure
      eta: !current.done && rate > 0 ? Math.round(left / rate) : null,
      state: current.done ? current.state || "done" : "running",
      fatalError: current.fatalError || null,
      cancelled: current.cancelled,
    },
    finds: finds.filter((f) => f.seq > since),
  };
}

const SUIVANTS_MAX = 300000;

// Les `nombre` numeros qui suivent `depart` (lui exclu) : 8R50386690036 + 3
// donne ...037, ...038, ...039. Seule la suite de chiffres finale avance, a
// longueur fixe ; on s'arrete avant qu'elle deborde.
function suivants(depart, nombre) {
  const m = /^(.*?)(\d+)$/.exec(String(depart || "").replace(/\s+/g, "").toUpperCase());
  if (!m) return [];
  const [, prefixe, chiffres] = m;
  const n = Math.min(SUIVANTS_MAX, Math.floor(Number(nombre) || 0));
  const fin = 10n ** BigInt(chiffres.length);
  const numeros = [];
  for (let v = BigInt(chiffres) + 1n; numeros.length < n && v < fin; v++) {
    numeros.push(prefixe + v.toString().padStart(chiffres.length, "0"));
  }
  return numeros;
}

module.exports = {
  suivants,
  SUIVANTS_MAX,
  startCheck,
  cancel,
  live,
  isRunning,
  parse,
  sharedLimiter,
  adoptExternal,
  arretExterne,
  noteExternalResult,
  noteExternalFinish,
  PER_SECOND,
};
