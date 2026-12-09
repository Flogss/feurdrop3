// Une planche A4 (l'etiquette d'un cote, les instructions de l'autre) recue
// par le bot est recadree sur l'etiquette, en 10x15 comme les autres ; une
// etiquette deja au format ne change pas.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PDFDocument } = require("pdf-lib");
const { planche, plancheLarge } = require("./fixtures/planche");
const { recadreEtiquette, LABEL_WIDTH, LABEL_HEIGHT } = require("../src/printer");
const { popplerDisponible } = require("../src/pdfLisible");

const sansPoppler = { skip: !popplerDisponible() && "poppler absent" };

test("une planche A4 devient une etiquette 10x15 seule", sansPoppler, async () => {
  const { octets, large } = await recadreEtiquette(await planche());
  assert.ok(octets, "recadree");
  assert.equal(large, false, "debout : la thermique l'imprime");
  const doc = await PDFDocument.load(octets);
  assert.equal(doc.getPageCount(), 1);
  const [page] = doc.getPages();
  assert.deepEqual([page.getWidth(), page.getHeight()], [LABEL_WIDTH, LABEL_HEIGHT]);
});

test("une etiquette deja au format n'est pas touchee", sansPoppler, async () => {
  const doc = await PDFDocument.create();
  doc.addPage([283, 425]).drawText("8R49853354359", { x: 20, y: 200, size: 14 });
  assert.deepEqual(await recadreEtiquette(await doc.save()), { octets: null, large: false });
});

test("une etiquette couchee (La Poste / DHL) est signalee large", sansPoppler, async () => {
  const { octets, large } = await recadreEtiquette(await plancheLarge());
  assert.ok(octets, "recadree quand meme");
  assert.equal(large, true);
});

test("une etiquette DPD Pickup couchee s'imprime sur la thermique : pas signalee", sansPoppler, async () => {
  const { octets, large } = await recadreEtiquette(await plancheLarge("DPD Pickup - Chronopost - Relais 75014 Paris"));
  assert.ok(octets, "recadree");
  assert.equal(large, false);
});
