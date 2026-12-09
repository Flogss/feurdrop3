// Le vrai bot, avec la vraie bibliotheque Telegram, face a un faux serveur
// Telegram : la liste blanche filtre fichiers, commandes et boutons, sans
// rien changer pour le groupe de travail ; et la pile HTTP de la bibliotheque
// (mise a jour de ses dependances) envoie toujours fichiers et erreurs comme
// avant.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { environnementDeTest } = require("./aide");
const { creeFauxTelegram } = require("./fixtures/faux-telegram");

environnementDeTest();
const GROUPE = -1004388459228;
const ADMIN = 111; // liste blanche
const MEMBRE = 222; // membre du groupe, hors liste
const faux = creeFauxTelegram({ membres: { [MEMBRE]: "member", 333: "left", 334: "kicked", 335: "introuvable" } });

let db;
let bot;
let numero = 1;
const maintenant = () => Math.floor(Date.now() / 1000);

function fichierPrive(userId) {
  return {
    message: {
      message_id: numero++,
      from: { id: userId, first_name: `U${userId}` },
      chat: { id: userId, type: "private" },
      date: maintenant(),
      document: { file_id: `F${numero}`, file_unique_id: `U${numero}`, file_name: "etiquette.pdf", mime_type: "application/pdf" },
    },
  };
}

function commande(userId, texte, chat = { id: userId, type: "private" }) {
  return { message: { message_id: numero++, from: { id: userId, first_name: `U${userId}` }, chat, date: maintenant(), text: texte } };
}

const arriveesDe = (chatId) => db.db.prepare("SELECT COUNT(*) AS n FROM arrivees WHERE chat_id = ?").get(chatId).n;
const messagesA = (chatId, motif) =>
  faux.appelsDe("sendMessage").filter((a) => Number(a.params.chat_id) === chatId && motif.test(String(a.params.text)));

before(async () => {
  process.env.TELEGRAM_API_URL = await faux.demarre();
  process.env.TELEGRAM_ALLOWED_USERS = String(ADMIN);
  process.env.FILE_REPRISES_MS = ""; // pas de reprise differee pendant les tests
  process.env.REPLY_TTL_MS = "20";
  process.env.GROUP_WRITE_INTERVAL_MS = "5";
  db = require("../src/db");
  const { startBot } = require("../src/bot");
  bot = startBot();
});

after(async () => {
  await bot.stopPolling({ cancel: true }).catch(() => {});
  await faux.ferme();
});

test("un inconnu en prive : fichier refuse, rien n'est enregistre", async () => {
  faux.livre(fichierPrive(333));
  assert.ok(await faux.attends(() => messagesA(333, /réservé à l'équipe/).length === 1), "message de refus");
  assert.ok(faux.appelsDe("getChatMember").some((a) => Number(a.params.user_id) === 333), "appartenance verifiee");
  assert.equal(arriveesDe(333), 0);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n, 0);
});

test("un membre du groupe en prive : son fichier est pris en charge", async () => {
  faux.livre(fichierPrive(MEMBRE));
  assert.ok(await faux.attends(() => arriveesDe(MEMBRE) === 1), "fichier inscrit");
  assert.equal(messagesA(MEMBRE, /réservé/).length, 0);
});

test("en prive, un PDF legende « MET ylui » part dans special", async () => {
  const envoi = fichierPrive(ADMIN);
  envoi.message.caption = "MET ylui";
  envoi.message.document.file_name = "colis-special.pdf";
  faux.livre(envoi);
  const colis = () => db.db.prepare("SELECT type FROM colis WHERE file_name = 'colis-special.pdf'").get();
  assert.ok(await faux.attends(() => colis()), "colis cree");
  assert.equal(colis().type, "special");
});

test("une planche A4 recue est republiee recadree, et c'est elle qui s'imprime", { skip: !require("../src/pdfLisible").popplerDisponible() && "poppler absent" }, async () => {
  const { PDFDocument } = require("pdf-lib");
  faux.fichier("PLANCHE", await require("./fixtures/planche").planche());
  const envoi = fichierPrive(ADMIN);
  envoi.message.document.file_id = "PLANCHE";
  envoi.message.document.file_name = "ER100037937300.PDF";
  faux.livre(envoi);
  const colis = () => db.db.prepare("SELECT * FROM colis WHERE file_name = 'ER100037937300.PDF'").get();
  assert.ok(await faux.attends(() => colis()?.message_id, 8000), "republie");
  const publie = faux.appelsDe("sendDocument").find((a) => a.params._fichiers?.document?.nom === "ER100037937300.PDF");
  assert.ok(publie, "envoye recadre, pas copie");
  const [page] = (await PDFDocument.load(publie.params._fichiers.document.octets)).getPages();
  assert.deepEqual([page.getWidth(), page.getHeight()], [288, 432]);
  assert.match(colis().file_id, /^DOC\d+$/, "l'impression part du fichier recadre");
});

test("passe pas : la photo (et sa description) puis le message partent au destinataire, aucun colis", async () => {
  const { reglePassePas, lisPassePas } = require("../src/bot/passePas");
  assert.throws(() => reglePassePas({ expediteur: "444", destinataire: "444" }), /différentes/);
  reglePassePas({ expediteur: "444", destinataire: "555" });
  assert.deepEqual(lisPassePas().destinataire, { id: "555", nom: "#555" });
  const colisAvant = db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n;
  const copiesVers555 = () => faux.appelsDe("copyMessage").filter((a) => Number(a.params.chat_id) === 555);
  const prive = (extra) => ({
    message: { message_id: numero++, from: { id: 444, first_name: "Passe" }, chat: { id: 444, type: "private" }, date: maintenant(), ...extra },
  });

  const photo = prive({ photo: [{ file_id: "PH1", file_unique_id: "UPH1", width: 90, height: 90 }], caption: "le colis du 3" });
  faux.livre(photo);
  assert.ok(await faux.attends(() => copiesVers555().length === 1), "photo transmise");
  assert.equal(Number(copiesVers555()[0].params.from_chat_id), 444);
  assert.equal(Number(copiesVers555()[0].params.message_id), photo.message.message_id);

  faux.livre(prive({ text: "il est devant la porte" }));
  assert.ok(await faux.attends(() => copiesVers555().length === 2), "message transmis");
  faux.livre(prive({ text: "/start" }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(copiesVers555().length, 2, "une commande n'est pas transmise");
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n, colisAvant, "pas un colis");
  assert.equal(arriveesDe(444), 0);
  const { personnesConnues } = require("../src/bot/passePas");
  assert.ok(personnesConnues().some((p) => p.id === "444" && p.nom === "Passe"), "l'expediteur est dans la liste du site");
  reglePassePas({});
});

test("acces depuis l'app : un refuse apparait dans les demandes, un appui l'autorise", async () => {
  const { lisAccesBot, autoriseBot, retireBot } = require("../src/bot/accesBot");
  faux.livre(fichierPrive(334));
  assert.ok(await faux.attends(() => lisAccesBot().demandes.some((d) => d.id === "334")), "demande notee");
  assert.equal(arriveesDe(334), 0);

  autoriseBot("334");
  assert.deepEqual(lisAccesBot().autorises.map((p) => [p.id, p.nom]), [["334", "U334"]]);
  assert.ok(!lisAccesBot().demandes.some((d) => d.id === "334"), "plus dans les demandes");
  faux.livre(fichierPrive(334));
  assert.ok(await faux.attends(() => arriveesDe(334) === 1), "fichier accepte apres l'ajout");

  retireBot("334");
  assert.equal(lisAccesBot().autorises.length, 0);
  assert.throws(() => autoriseBot("abc"), /invalide/);
  assert.throws(() => autoriseBot("0612345678"), /pas le numéro de téléphone/);
  assert.throws(() => autoriseBot("+33612345678"), /invalide/);
});

test("un PDF « label_<uuid>_… » : une etiquette par page dans l'onglet du mode locker, aucun colis", async () => {
  const { PDFDocument } = require("pdf-lib");
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i += 1) doc.addPage([200 + i, 300]);
  faux.fichier("CODES3", await doc.save());
  const colisAvant = db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n;
  const envoi = fichierPrive(ADMIN);
  envoi.message.document.file_id = "CODES3";
  envoi.message.document.file_name = "label_2db2d19f-f169-45bf-8cf7-2539e4ad936a_1795908847_1.pdf";
  faux.livre(envoi);
  const lot = () => db.db.prepare("SELECT * FROM paires_special WHERE lot IS NOT NULL ORDER BY id").all();
  assert.ok(await faux.attends(() => lot().length === 3, 8000), "3 etiquettes");
  assert.ok(lot().every((p) => p.code_file_kind === "pdf" && p.code_chat_id === GROUPE && p.code_message_id && p.seul === 1 && !p.colis_id));
  assert.deepEqual(lot().map((p) => [p.numero, p.lot]), [1, 2, 3].map((n) => [n, "label_2db2d19f-f169-45bf-8cf7-2539e4ad936a_1795908847_1"]));
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n, colisAvant, "pas de colis : rien a imprimer");
  const pages = faux.appelsDe("sendDocument").filter((a) => /_page\d\.pdf$/.test(a.params._fichiers?.document?.nom || ""));
  assert.deepEqual(pages.map((a) => a.params._fichiers.document.nom.slice(-9)), ["page1.pdf", "page2.pdf", "page3.pdf"]);
  assert.ok(pages.every((a) => Number(a.params.message_thread_id) === 5), "topic special");

  // les pages ne prennent pas les numeros des colis speciaux
  const { apparieColis, listePaires } = require("../src/specials");
  const pris = new Set(listePaires().filter((p) => !p.lot).map((p) => p.numero));
  let attendu = 1;
  while (pris.has(attendu)) attendu += 1;
  const special = db.addColis("Lot test", { type: "special", fileName: "s.pdf", fileId: "S1", fileKind: "pdf" });
  assert.equal(apparieColis(special.id, "Lot test").paire.numero, attendu);
});

test("boutons d'un code : changer de colis, puis supprimer", async () => {
  const sp = require("../src/specials");
  const a = db.addColis("Boutons", { type: "special", fileName: "a.pdf", fileId: "A1", fileKind: "pdf" });
  const b = db.addColis("Boutons", { type: "special", fileName: "b.pdf", fileId: "B1", fileKind: "pdf" });
  const pa = sp.apparieColis(a.id, "Boutons").paire;
  const pb = sp.apparieColis(b.id, "Boutons").paire;
  const code = sp.apparieCode("IMGCODE", "Boutons", "image").paire;
  assert.equal(code.id, pa.id, "le code va d'abord au premier colis");
  sp.setCodeMessage(code.id, GROUPE, 9001);
  const presse = (data, id) =>
    faux.livre({
      callback_query: {
        id,
        from: { id: ADMIN, first_name: "Flo" },
        chat_instance: "x",
        message: { message_id: 9001, chat: { id: GROUPE, type: "supergroup" }, date: maintenant() },
        data,
      },
    });
  const reponse = (id) => faux.appelsDe("answerCallbackQuery").find((r) => r.params.callback_query_id === id);

  presse(`sp:${code.id}:chg`, "cb-chg");
  assert.ok(await faux.attends(() => reponse("cb-chg")));
  const menu = faux.appelsDe("editMessageReplyMarkup").filter((r) => Number(r.params.message_id) === 9001).at(-1);
  assert.match(JSON.stringify(menu.params.reply_markup), new RegExp(`sp:${code.id}:to:${pb.numero}`), "le colis b est propose");

  presse(`sp:${code.id}:to:${pb.numero}`, "cb-to");
  assert.ok(await faux.attends(() => reponse("cb-to")));
  assert.match(reponse("cb-to").params.text, new RegExp(`relié au #${pb.numero}`));
  assert.equal(sp.getPaire(pb.id).code_file_id, "IMGCODE", "le code est passe au colis b");
  assert.equal(sp.getPaire(pa.id).code_file_id, null, "le colis a attend de nouveau son code");

  presse(`sp:${pb.id}:delok`, "cb-del");
  assert.ok(await faux.attends(() => reponse("cb-del")));
  assert.equal(sp.getPaire(pb.id).code_file_id, null, "code supprime");
  assert.ok(await faux.attends(() => faux.appelsDe("deleteMessage").some((r) => Number(r.params.message_id) === 9001)), "message efface");
});

test("le groupe de travail fonctionne comme avant, sans verification", async () => {
  const avant = faux.appelsDe("getChatMember").length;
  faux.livre({
    message: {
      message_id: numero++,
      message_thread_id: 2,
      is_topic_message: true,
      from: { id: 333, first_name: "Collegue" },
      chat: { id: GROUPE, type: "supergroup", is_forum: true },
      date: maintenant(),
      document: { file_id: "FG", file_unique_id: "UG", file_name: "MR123.pdf", mime_type: "application/pdf" },
    },
  });
  assert.ok(await faux.attends(() => arriveesDe(GROUPE) === 1), "fichier du groupe inscrit");
  assert.equal(faux.appelsDe("getChatMember").length, avant, "aucun appel d'appartenance pour le groupe");
});

test("/imprime d'un inconnu : refuse, aucun PDF ni menu", async () => {
  faux.livre(commande(334, "/imprime"));
  assert.ok(await faux.attends(() => messagesA(334, /réservé à l'équipe/).length === 1));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(faux.appelsDe("sendDocument").filter((a) => Number(a.params.chat_id) === 334).length, 0);
  assert.equal(messagesA(334, /etiquette/i).length, 0);
});

test("/regles_reset : refuse a un simple membre, accepte pour la liste blanche", async () => {
  db.saveCarrierRule("keyword", "DHL SCAN", "DHL");
  faux.livre(commande(MEMBRE, "/regles_reset"));
  assert.ok(await faux.attends(() => messagesA(MEMBRE, /réservée aux administrateurs/).length === 1));
  assert.equal(db.listCarrierRules().length, 1, "les regles sont intactes");

  faux.livre(commande(ADMIN, "/regles_reset"));
  assert.ok(await faux.attends(() => messagesA(ADMIN, /regle\(s\) oubliee\(s\)/).length === 1));
  assert.equal(db.listCarrierRules().length, 0);
});

test("un bouton presse par un inconnu ne touche a rien", async () => {
  const colis = db.addColis("Alice", { fileId: "fx", fileKind: "pdf", carrier: "MR" });
  db.markPrinted([colis.id], "test");
  faux.livre({
    callback_query: {
      id: "cb-inconnu",
      from: { id: 335, first_name: "Inconnu" },
      chat_instance: "x",
      message: { message_id: 77, chat: { id: 335, type: "private" }, date: maintenant() },
      data: `c:x:${colis.id}`,
    },
  });
  assert.ok(
    await faux.attends(() =>
      faux.appelsDe("answerCallbackQuery").some((a) => a.params.callback_query_id === "cb-inconnu" && /Non autorisé/.test(a.params.text))
    )
  );
  assert.equal(db.getColisById(colis.id).status, "pending");
});

// une etiquette 4x6 de test, avec de l'encre a recadrer
async function etiquettePdf(texte) {
  const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([288, 432]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 20, y: 20, width: 248, height: 392, borderColor: rgb(0, 0, 0), borderWidth: 2 });
  page.drawText(texte, { x: 40, y: 300, size: 24, font: police });
  return doc.save();
}

test("/imprime : l'equipe recoit le PDF fusionne, les etiquettes passent imprimees", async () => {
  const a = db.addColis("Alice", { fileId: "PDF-A", fileKind: "pdf", carrier: "UPS", fileName: "1Z999.pdf" });
  const b = db.addColis("Bob", { fileId: "PDF-B", fileKind: "pdf", carrier: "UPS", fileName: "1Z888.pdf" });
  faux.fichier("PDF-A", await etiquettePdf("ALICE"));
  faux.fichier("PDF-B", await etiquettePdf("BOB"));

  faux.livre(commande(ADMIN, "/imprime ups"));
  const recu = await faux.attends(
    () => faux.appelsDe("sendDocument").some((x) => Number(x.params.chat_id) === ADMIN && /etiquettes-ups\.pdf/.test(x.params._fichiers?.document?.nom || "")),
    15000
  );
  assert.ok(recu, "le PDF fusionne est envoye");
  const envoi = faux.appelsDe("sendDocument").find((x) => Number(x.params.chat_id) === ADMIN);
  assert.equal(envoi.params._fichiers.document.debut, "%PDF-");
  assert.ok(await faux.attends(() => db.getColisById(a.id).printed_at && db.getColisById(b.id).printed_at), "marquees imprimees");
});

test("/fusion puis /stopfusion : les fichiers ne comptent pas et reviennent fusionnes", async () => {
  const avant = db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n;
  faux.livre(commande(ADMIN, "/fusion"));
  await new Promise((r) => setTimeout(r, 400));
  faux.fichier("FUS-1", await etiquettePdf("UN"));
  faux.fichier("FUS-2", await etiquettePdf("DEUX"));
  for (const id of ["FUS-1", "FUS-2"]) {
    faux.livre({
      message: {
        message_id: numero++,
        from: { id: ADMIN, first_name: "Admin" },
        chat: { id: ADMIN, type: "private" },
        date: maintenant(),
        document: { file_id: id, file_unique_id: `u${id}`, file_name: `${id}.pdf`, mime_type: "application/pdf" },
      },
    });
  }
  await new Promise((r) => setTimeout(r, 600));
  faux.livre(commande(ADMIN, "/stopfusion"));
  const recu = await faux.attends(
    () => faux.appelsDe("sendDocument").some((x) => Number(x.params.chat_id) === ADMIN && /^fusion-/.test(x.params._fichiers?.document?.nom || "")),
    15000
  );
  assert.ok(recu, "le PDF de la fusion est envoye");
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n, avant, "aucun colis cree");
});

const documentsA = (chatId, motif) =>
  faux.appelsDe("sendDocument").filter((x) => Number(x.params.chat_id) === chatId && motif.test(x.params._fichiers?.document?.nom || ""));

test("/save : refuse a un simple membre, rien n'est envoye", async () => {
  faux.livre(commande(MEMBRE, "/save"));
  assert.ok(await faux.attends(() => messagesA(MEMBRE, /réservée aux administrateurs/).length >= 1));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(documentsA(MEMBRE, /feurdrop-backup/).length, 0);
});

test("/save : la liste blanche recoit le JSON en prive, lisible et verifie", async () => {
  faux.livre(commande(ADMIN, "/save"));
  assert.ok(await faux.attends(() => documentsA(ADMIN, /^feurdrop-backup-.*\.json$/).length === 1, 8000), "document envoye");
  const envoi = documentsA(ADMIN, /feurdrop-backup/)[0];
  assert.match(envoi.params.caption, /✅ Sauvegarde FeurDrop terminée/);
  assert.match(envoi.params.caption, /colis \d+/);
  const { verifieSauvegarde } = require("../src/sauvegarde");
  const texte = envoi.params._fichiers.document.octets.toString("utf8");
  const controle = verifieSauvegarde(texte);
  assert.equal(JSON.parse(texte).donnees.colis.length, db.db.prepare("SELECT COUNT(*) AS n FROM colis").get().n);
  assert.ok(controle.total > 0);
  assert.ok(!texte.includes(process.env.TELEGRAM_BOT_TOKEN));
});

test("/save tape dans le groupe : le fichier part a la destination des sauvegardes, pas dans le groupe", async () => {
  process.env.TELEGRAM_BACKUP_CHAT_ID = "-1009999";
  try {
    faux.livre(commande(ADMIN, "/save", { id: GROUPE, type: "supergroup" }));
    assert.ok(await faux.attends(() => documentsA(-1009999, /feurdrop-backup/).length === 1, 8000));
    assert.equal(documentsA(GROUPE, /feurdrop-backup/).length, 0, "rien dans le groupe");
    assert.ok(await faux.attends(() => messagesA(GROUPE, /Sauvegarde envoyée/).length === 1));
  } finally {
    delete process.env.TELEGRAM_BACKUP_CHAT_ID;
  }
});

test("/save : un envoi rate est signale clairement", async () => {
  faux.forceReponse("sendDocument", 400, { ok: false, error_code: 400, description: "Bad Request: chat not found" });
  faux.livre(commande(ADMIN, "/save"));
  assert.ok(await faux.attends(() => messagesA(ADMIN, /❌ Sauvegarde créée mais envoi impossible : .*chat not found/).length === 1, 8000));
});

test("la bibliotheque Telegram envoie toujours les fichiers et rapporte les 429", async () => {
  await bot.sendDocument(GROUPE, Buffer.from("%PDF-1.4 essai"), { caption: "essai" }, { filename: "essai.pdf", contentType: "application/pdf" });
  const envoi = faux.appelsDe("sendDocument").at(-1);
  assert.equal(envoi.params._fichiers.document.nom, "essai.pdf");
  assert.equal(envoi.params._fichiers.document.debut, "%PDF-");
  assert.equal(envoi.params.caption, "essai");

  const { delaiDemande } = require("../src/throttle");
  faux.forceReponse("sendMessage", 429, {
    ok: false,
    error_code: 429,
    description: "Too Many Requests: retry after 3",
    parameters: { retry_after: 3 },
  });
  const erreur = await bot.sendMessage(GROUPE, "trop vite").catch((e) => e);
  assert.ok(erreur instanceof Error);
  assert.equal(delaiDemande(erreur), 3);
});
