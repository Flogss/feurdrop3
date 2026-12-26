// Le poids se paie : poids en kg × le prix du kilo de l'expediteur (1 € par
// defaut), en plus du tarif du type. Lu dans la description (« 📦 mondial
// relay 5kg »), la liste du jour, ou pose avec /poids.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { environnementDeTest, videBase, demarreApp } = require("./aide");

environnementDeTest();
const db = require("../src/db");
const { lisPoids } = require("../src/poids");
let app;

before(async () => (app = await demarreApp()));
after(() => app.ferme());
beforeEach(() => videBase());

test("lecture d'un poids ecrit a la main", () => {
  assert.equal(lisPoids("📦 mondial relay\n5kg"), 5000);
  assert.equal(lisPoids("📦 mondial relay 5 kg"), 5000);
  assert.equal(lisPoids("colis 1,5kg fragile"), 1500);
  assert.equal(lisPoids("1.5 KG"), 1500);
  assert.equal(lisPoids("750 g"), 750);
  assert.equal(lisPoids("2 kilos"), 2000);
  // pas de poids : un numero de suivi, un prix, rien
  assert.equal(lisPoids("📦 mondial relay"), null);
  assert.equal(lisPoids("8R50345899012"), null);
  assert.equal(lisPoids("AB5KG123"), null);
  assert.equal(lisPoids("7.5 EUR"), null);
  assert.equal(lisPoids(null), null);
  // /poids 5 : un nombre seul est en kg ; une faute de frappe enorme est refusee
  assert.equal(lisPoids("5", { nombreSeulEnKg: true }), 5000);
  assert.equal(lisPoids("5"), null);
  assert.equal(lisPoids("5000kg"), null);
});

test("le prix d'un colis : tarif du type + poids au prix du kilo de l'expediteur", () => {
  const sans = db.addColis("Alice", { fileId: "a", fileKind: "pdf", carrier: "MR" });
  const avec = db.addColis("Alice", { fileId: "b", fileKind: "pdf", carrier: "MR", poidsG: 5000 });
  const lit = db.addColis("Alice", { fileId: "c", fileKind: "pdf", type: "lit", poidsG: 2000 });
  const g = (c) => db.getColisById(c.id);
  assert.equal(g(sans).price, 4);
  assert.equal(g(avec).price, 9, "4 € + 5 kg × 1 €");
  assert.equal(g(avec).poids_g, 5000);
  assert.equal(g(lit).price, 7.5, "5,50 € + 2 kg × 1 €");

  // le prix du kilo de l'expediteur change : ses colis en attente suivent
  const alice = db.db.prepare("SELECT * FROM senders WHERE name = 'Alice'").get();
  assert.equal(alice.kg_price, 1);
  db.updateSenderPrices(alice.id, { kgPrice: 2 });
  assert.equal(g(avec).price, 14, "4 € + 5 kg × 2 €");
  assert.equal(g(sans).price, 4);
  assert.equal(g(lit).price, 9.5);

  // le poids change (ou s'efface) : le prix suit
  assert.equal(db.setColisPoids(avec.id, 1500).price, 7);
  assert.equal(db.setColisPoids(avec.id, null).price, 4);

  // changer de type garde le poids
  db.setColisPoids(sans.id, 1000);
  assert.equal(db.setColisType(sans.id, "lit").price, 7.5, "5,50 € + 1 kg × 2 €");

  // un prix fixe a la main (/prix) n'est jamais ecrase par le poids
  db.setColisPrice(avec.id, 6);
  assert.equal(db.setColisPoids(avec.id, 3000).price, 6);
  assert.equal(g(avec).poids_g, 3000);
});

test("le prix du kilo se regle par expediteur depuis le dashboard (et l'app)", async () => {
  db.addColis("Bob", { fileId: "x", fileKind: "pdf", poidsG: 2500 });
  let r = await app.appel("/api/senders");
  const bob = r.json.find((s) => s.name === "Bob");
  assert.equal(bob.kg_price, 1);

  r = await app.appel(`/api/senders/${bob.id}`, { methode: "PUT", corps: { kgPrice: 1.2 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.kg_price, 1.2);
  assert.equal(db.db.prepare("SELECT price FROM colis WHERE sender_name = 'Bob'").get().price, 7, "4 € + 2,5 kg × 1,20 €");

  assert.equal((await app.appel(`/api/senders/${bob.id}`, { methode: "PUT", corps: { kgPrice: -1 } })).status, 400);

  r = await app.appel("/api/senders", { methode: "POST", corps: { name: "Carla", price: 3, kgPrice: 0.5 } });
  assert.equal(r.json.kg_price, 0.5);
  r = await app.appel("/api/senders", { methode: "POST", corps: { name: "Dan", price: 3 } });
  assert.equal(r.json.kg_price, 1, "1 € le kilo par defaut");
});

test("B08 : un special en attente suit le tarif normal de son expediteur quand il change", () => {
  const sp = db.addColis("Eve", { fileId: "s", fileKind: "pdf", type: "special", poidsG: 1000 });
  assert.equal(db.getColisById(sp.id).price, 5, "4 € + 1 kg");
  const eve = db.db.prepare("SELECT * FROM senders WHERE name = 'Eve'").get();
  db.updateSenderPrices(eve.id, { price: 6 });
  assert.equal(db.getColisById(sp.id).price, 7, "6 € + 1 kg");
});

const poidsDe = async (nom) => (await app.appel("/api/debts/poids")).json.find((e) => e.sender_name === nom);
const detteDe = (nom) => db.getDebtsBySender().find((d) => d.sender_name === nom)?.owed || 0;
const paie = (nom, owed) => app.appel(`/api/debts/${encodeURIComponent(nom)}/pay-poids`, { methode: "POST", corps: { owed } });

test("les poids a faire et leur total, par expediteur", async () => {
  db.addColis("Alice", { fileId: "a", fileKind: "pdf", carrier: "DPD", poidsG: 3400 });
  db.addColis("Alice", { fileId: "b", fileKind: "pdf", carrier: "MR" }); // sans poids : pas dans la liste
  const drope = db.addColis("Alice", { carrier: "MR", poidsG: 2000 });
  db.dropColis(drope.id);
  const fixe = db.addColis("Bob", { fileId: "c", fileKind: "pdf", type: "bj", poidsG: 1000 });
  db.setColisPrice(fixe.id, 6); // prix fixe : le poids n'ajoute rien

  assert.deepEqual(await poidsDe("Alice"), {
    sender_name: "Alice",
    owed: 5.4,
    poids_g: 5400,
    a_faire: [{ poids_g: 3400, carrier: "DPD", owed: 3.4, paye: false }],
    dropes: { count: 1, poids_g: 2000, owed: 2 },
  });
  const bob = await poidsDe("Bob");
  assert.equal(bob.owed, 0);
  assert.deepEqual(bob.a_faire, [{ poids_g: 1000, carrier: "BJ", owed: 0, paye: false }]);
});

test("poids payes : ils sortent de la dette, le prix des colis reste du", async () => {
  const attente = db.addColis("Alice", { carrier: "DPD", poidsG: 3000 });
  const drope = db.addColis("Alice", { carrier: "MR", poidsG: 2000 });
  db.dropColis(drope.id);
  const deBob = db.addColis("Bob", { carrier: "MR", poidsG: 1000 });
  db.dropColis(deBob.id);
  assert.equal(detteDe("Alice"), 6, "4 € + 2 kg");

  // le montant a change depuis l'ecran (ou n'est pas dit) : refuse, rien ne bouge
  assert.equal((await paie("Alice", 2)).status, 409);
  assert.equal((await paie("Alice")).status, 409);
  assert.equal(detteDe("Alice"), 6);

  assert.equal((await paie("Alice", 5)).json.count, 2);
  assert.equal(detteDe("Alice"), 4, "il reste le colis");
  assert.equal(detteDe("Bob"), 5, "les autres ne bougent pas");
  const reste = await poidsDe("Alice");
  assert.equal(reste.owed, 0);
  assert.deepEqual(reste.a_faire, [{ poids_g: 3000, carrier: "DPD", owed: 0, paye: true }], "toujours a faire, mais paye");
  assert.equal((await paie("Alice", 5)).status, 409, "un second appui ne paie rien deux fois");

  // paye d'avance : une fois drope, seul le colis est du -- meme si le prix du kilo a change
  const alice = db.db.prepare("SELECT * FROM senders WHERE name = 'Alice'").get();
  db.updateSenderPrices(alice.id, { kgPrice: 2 });
  db.dropColis(attente.id);
  assert.equal(detteDe("Alice"), 8, "deux colis a 4 €");
  assert.equal(await poidsDe("Alice"), undefined);

  // le chiffre d'affaires compte toujours les poids ; tout payer solde le reste
  const { ca } = db.db.prepare("SELECT ROUND(SUM(price), 2) AS ca FROM colis WHERE status = 'dropped'").get();
  assert.equal(ca, 18, "7 + 6 + 5");
  db.markSenderPaid("Alice");
  assert.equal(detteDe("Alice"), 0);
  const paiements = db.db.prepare("SELECT texte, valeur FROM journal WHERE kind = 'paiement' ORDER BY id").all().map((l) => ({ ...l }));
  assert.deepEqual(paiements, [
    { texte: "Poids payés", valeur: 5 },
    { texte: "Paiement enregistré", valeur: 8 },
  ]);
});

test("une dette payee en entier emporte aussi ses poids", async () => {
  const c = db.addColis("Alice", { carrier: "MR", poidsG: 2000 });
  db.dropColis(c.id);
  db.markSenderPaid("Alice");
  assert.equal(await poidsDe("Alice"), undefined);
});

// --- « À poster » et la tournee : les poids a part, comme les speciaux ---------------

const pret = (carrier, extra = {}) => {
  const c = db.addColis("Alice", { fileId: `F-${Math.random()}`, fileKind: "pdf", carrier, ...extra });
  db.markPrinted([c.id], "test");
  return c.id;
};
const statut = (id) => db.getColisById(id).status;

test("« Dropper » DPD n'emporte pas ses poids ; on choisit les transporteurs de poids a dropper", async () => {
  const dpd = pret("DPD");
  const poidsDpd = pret("DPD", { poidsG: 3400 });
  const poidsMr = pret("MR", { poidsG: 2000 });
  const sansTransporteur = pret(null, { poidsG: 1000 });
  const special = pret("DPD", { type: "special" });

  const { byCarrier } = (await app.appel("/api/stats")).json;
  assert.equal(byCarrier.find((c) => c.carrier === "DPD").pending_count, 1);
  const ligne = byCarrier.find((c) => c.carrier === "POIDS");
  assert.equal(ligne.pending_count, 3);
  assert.deepEqual(ligne.detail.map((d) => d.carrier).sort(), ["DPD", "Inconnu", "MR"]);
  assert.deepEqual((await app.appel("/api/colis/poids")).json.poids, ligne.detail);

  const poste = (chemin, corps = {}) => app.appel(chemin, { methode: "POST", corps });
  assert.equal((await poste("/api/colis/drop-carrier/DPD")).json.count, 1);
  assert.deepEqual([dpd, poidsDpd, special].map(statut), ["dropped", "pending", "pending"]);

  // rien de choisi : refuse
  assert.equal((await poste("/api/colis/drop-poids", { carriers: [] })).status, 400);
  assert.equal((await poste("/api/colis/drop-poids", { carriers: ["DPD", "Inconnu"] })).json.count, 2);
  assert.deepEqual([poidsDpd, sansTransporteur, poidsMr, special].map(statut), ["dropped", "dropped", "pending", "pending"]);
  // l'app, qui n'a pas le choix : « POIDS » = tous ceux qui restent
  assert.equal((await poste("/api/colis/drop-carrier/POIDS")).json.count, 1);
  assert.deepEqual([poidsMr, special].map(statut), ["dropped", "pending"]);
});

test("en tournee, les poids s'emportent a part", () => {
  const mr = pret("MR");
  const poidsMr = pret("MR", { poidsG: 2000 });
  const litMr = pret("MR", { type: "lit", poidsG: 5000 });
  const groupes = db.getTourChoix().groupes.map((g) => [g.id, g.transporteurs.map((t) => `${t.cle} ${t.count}`)]);
  assert.deepEqual(groupes, [["normal", ["normal:MR 1"]], ["poids", ["poids:MR 1"]], ["lit", ["lit:MR 1"]]]);

  db.startTour(["normal:MR"]);
  assert.equal(db.dropAll().count, 1);
  assert.deepEqual([mr, poidsMr, litMr].map(statut), ["dropped", "pending", "pending"]);
  db.startTour(["poids:MR"]);
  assert.deepEqual(db.getTourSelectionNoms(), ["Poids Mondial Relay"]);
  assert.equal(db.dropAll().count, 1);
  assert.deepEqual([poidsMr, litMr].map(statut), ["dropped", "pending"]);
  db.endTour();
});
