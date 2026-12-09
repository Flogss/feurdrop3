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
  const octets = await recadreEtiquette(await planche());
  assert.ok(octets, "recadree");
  const doc = await PDFDocument.load(octets);
  assert.equal(doc.getPageCount(), 1);
  const [page] = doc.getPages();
  assert.deepEqual([page.getWidth(), page.getHeight()], [LABEL_WIDTH, LABEL_HEIGHT]);
});

test("une etiquette deja au format n'est pas touchee", sansPoppler, async () => {
  const doc = await PDFDocument.create();
  doc.addPage([283, 425]).drawText("8R49853354359", { x: 20, y: 200, size: 14 });
  assert.equal(await recadreEtiquette(await doc.save()), null);
});

test("une etiquette couchee en haut d'un A4 est recadree aussi", sansPoppler, async () => {
  const octets = await recadreEtiquette(await plancheLarge());
  assert.ok(octets, "recadree");
  const [page] = (await PDFDocument.load(octets)).getPages();
  assert.deepEqual([page.getWidth(), page.getHeight()], [LABEL_WIDTH, LABEL_HEIGHT]);
});
