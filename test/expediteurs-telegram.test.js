const { test, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { environnementDeTest, videBase } = require("./aide");

environnementDeTest();
let db;
let extractSenderName;
before(() => {
  db = require("../src/db");
  ({ extractSenderName } = require("../src/bot/fichiers"));
});
beforeEach(() => {
  videBase();
  db.db.exec("DELETE FROM expediteurs_telegram");
  db.setSetting("acces_bot", JSON.stringify({ autorises: [{ id: "900", nom: "@client" }] }));
});

const CLIENT = { id: 900, username: "client" };
const PATRON = { id: 1, username: "patron" };
const prive = (from, plus) => ({ from, chat: { id: from.id, type: "private" }, ...plus });
const transfereDe = (u) => ({ forward_origin: { type: "user", sender_user: u } });
const expediteur = (nom) => db.db.prepare("SELECT * FROM senders WHERE name = ?").get(nom);

test("une personne qui a l'accès envoie en son nom ; l'équipe reste « Moi »", () => {
  assert.equal(extractSenderName(prive(CLIENT)), "@client");
  assert.equal(extractSenderName(prive(CLIENT, transfereDe({ id: 5, first_name: "Boutique" }))), "@client");
  assert.equal(extractSenderName(prive(PATRON)), "Moi");
  assert.equal(extractSenderName(prive(PATRON, transfereDe(CLIENT))), "@client");
});

test("un changement de pseudo garde le même expéditeur, donc son tarif", () => {
  assert.equal(extractSenderName(prive(PATRON, transfereDe(CLIENT))), "@client");
  assert.equal(extractSenderName(prive({ id: 900, username: "nouveau" })), "@client");
});

test("une fusion vaut pour les prochains colis, et remet ceux en attente au bon tarif", () => {
  const cible = db.getOrCreateSender("@maitre");
  db.updateSenderPrices(cible.id, { price: 3.5, kgPrice: 2 });
  const nom = extractSenderName(prive(CLIENT));
  const simple = db.addColis(nom, {});
  const lourd = db.addColis(nom, { poidsG: 2000 });
  const fixe = db.addColis(nom, {});
  db.db.prepare("UPDATE colis SET price = 9, price_locked = 1 WHERE id = ?").run(fixe.id);
  assert.equal(simple.price, 4);

  db.mergeSenderInto(expediteur("@client").id, cible.id);
  const prix = (c) => db.getColisById(c.id).price;
  assert.deepEqual([prix(simple), prix(lourd), prix(fixe)], [3.5, 7.5, 9]);
  assert.equal(extractSenderName(prive(CLIENT)), "@maitre");
  assert.equal(expediteur("@client"), undefined);
});
