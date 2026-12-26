// « Choisir » a cote de « Tout imprimer » : une seule liasse avec les
// transporteurs coches -- les annotees devant, jamais les LIT (rouleau).
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { environnementDeTest, demarreApp, videBase } = require("./aide");

environnementDeTest();
const db = require("../src/db");
const { rowsFor } = require("../src/routes/print");

let app;
before(async () => {
  app = await demarreApp();
});
after(() => app.ferme());
beforeEach(() => videBase());

const etiquette = (nom, carrier, extra = {}) => db.addColis("Alice", { fileId: `F-${nom}`, fileKind: "pdf", carrier, fileName: `${nom}.pdf`, ...extra });

test("seulement les transporteurs coches, les annotees en tete, sans les LIT", () => {
  const mr = etiquette("mr1", "MR");
  const lp = etiquette("lp1", "LP");
  const ups = etiquette("ups1", "UPS");
  const annotee = etiquette("lp2", "LP");
  db.setColisNote(annotee.id, "fragile");
  const lit = etiquette("lit1", null, { type: "lit" });

  const ids = rowsFor({ categories: ["LP", "MR"], scope: "new" }).map((r) => r.id);
  assert.deepEqual(new Set(ids), new Set([mr.id, lp.id, annotee.id]));
  assert.equal(ids[0], annotee.id, "l'annotee sur le dessus de la liasse");
  assert.ok(!ids.includes(ups.id) && !ids.includes(lit.id));

  // une etiquette deja sortie ne ressort pas avec les nouvelles
  db.markPrinted([mr.id], "test");
  assert.deepEqual(rowsFor({ categories: ["MR"], scope: "new" }), []);
  assert.deepEqual(rowsFor({ categories: ["MR"], scope: "printed" }).map((r) => r.id), [mr.id]);
});

test("la route refuse les LIT dans une selection, et une selection sans etiquette", async () => {
  etiquette("lp1", "LP");
  let r = await app.appel("/api/print/build", { methode: "POST", corps: { categories: ["LP", "LIT"] } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /rouleau/);
  r = await app.appel("/api/print/build", { methode: "POST", corps: { categories: ["DHL"] } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /aucune etiquette/);
});

test("une quantite par transporteur : les n premieres de sa file (annotees d'abord, puis par arrivee) ; toutes par defaut", () => {
  const lp = [1, 2, 3, 4, 5].map((i) => etiquette(`lp${i}`, "LP"));
  const mr = [1, 2].map((i) => etiquette(`mr${i}`, "MR"));
  db.setColisNote(lp[3].id, "fragile");

  const ids = (q) => rowsFor({ categories: ["LP", "MR"], scope: "new", quantites: q }).map((r) => r.id);
  // 2 La Poste : l'annotee, puis la premiere arrivee ; Mondial Relay entier
  assert.deepEqual(ids({ LP: 2 }), [lp[3].id, lp[0].id, mr[0].id, mr[1].id]);
  assert.deepEqual(ids({ LP: 1, MR: 1 }), [lp[3].id, mr[0].id]);
  // sans quantite, nulle, illisible ou trop grande : toutes
  for (const q of [null, {}, { LP: 0 }, { LP: "abc" }, { LP: 99 }]) assert.equal(ids(q).length, 7, JSON.stringify(q));
});

test("les poids ont leur categorie, comme les speciaux : jamais avec leur transporteur, et on choisit duquel", async () => {
  const dpd = etiquette("dpd", "DPD");
  // dans l'ordre d'arrivee Mondial Relay d'abord : la liasse sort transporteur par transporteur
  const poidsMr = etiquette("mr-2kg", "MR", { poidsG: 2000 });
  const poidsDpd = etiquette("dpd-3kg", "DPD", { poidsG: 3400 });
  const spLp = etiquette("sp-lp", "LP", { type: "special" });
  // un special, une BJ ou un LIT (rouleau) pese reste dans la sienne
  const spMr = etiquette("sp-mr", "MR", { type: "special", poidsG: 1000 });
  const bj = etiquette("bj-1kg", null, { type: "bj", poidsG: 1000 });
  const lit = etiquette("lit-5kg", "DHL", { type: "lit", poidsG: 5000 });

  const ids = (demande) => rowsFor({ scope: "new", ...demande }).map((r) => r.id);
  assert.deepEqual(ids({ categorie: "DPD" }), [dpd.id]);
  assert.deepEqual(ids({ categorie: "POIDS" }), [poidsDpd.id, poidsMr.id]);
  assert.deepEqual(ids({ categorie: "SPECIAL" }), [spLp.id, spMr.id]);
  assert.deepEqual(ids({ categorie: "BJ" }), [bj.id]);
  assert.deepEqual(ids({ categorie: "LIT" }), [lit.id]);
  // « Choisir » : ceux d'un seul transporteur, avec leur quantite
  assert.deepEqual(ids({ categories: ["POIDS:DPD"] }), [poidsDpd.id]);
  assert.deepEqual(ids({ categories: ["SPECIAL:MR"] }), [spMr.id]);
  assert.deepEqual(ids({ categories: ["DPD", "POIDS:MR"] }).sort(), [dpd.id, poidsMr.id].sort());
  const second = etiquette("dpd-1kg", "DPD", { poidsG: 1000 });
  assert.deepEqual(ids({ categories: ["POIDS:DPD"], quantites: { "POIDS:DPD": 1 } }), [poidsDpd.id]);
  // chaque etiquette une seule fois, meme demandee deux fois
  const toutes = [dpd, poidsMr, poidsDpd, spLp, spMr, bj, second].map((c) => c.id);
  assert.deepEqual(ids({ categorie: "*" }).sort((a, b) => a - b), toutes);
  assert.deepEqual(ids({ categories: ["POIDS", "POIDS:DPD"] }), [poidsDpd.id, second.id, poidsMr.id]);

  const { categories } = (await app.appel("/api/print/resume?scope=new")).json;
  const poids = categories.find((c) => c.code === "POIDS");
  assert.deepEqual([poids.label, poids.count], ["Poids", 3]);
  assert.deepEqual(poids.detail.map((d) => [d.code, d.label, d.count]), [["POIDS:DPD", "DPD", 2], ["POIDS:MR", "Mondial Relay", 1]]);
  assert.equal(categories.find((c) => c.code === "DPD").detail, undefined);
  const { colis } = (await app.appel("/api/print/colis?categorie=POIDS&scope=new")).json;
  assert.deepEqual(colis.map((c) => [c.carrier, c.poids]), [["DPD", 3400], ["DPD", 1000], ["MR", 2000]]);
});
