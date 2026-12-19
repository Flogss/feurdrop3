// Une planche A4 de transporteur, fabriquee : voir recadrage.test.js
const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");

const MM = 72 / 25.4;
// A4 paysage : a gauche une etiquette (cadre, codes-barres), a droite du texte
async function planche() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([842, 595]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 60, y: 90, width: 280, height: 420, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  for (const y of [150, 300]) {
    for (let x = 90, i = 0; x < 300; i += 1) {
      const l = (i % 3 === 0 ? 0.9 : 0.45) * MM;
      page.drawRectangle({ x, y, width: l, height: 25 * MM, color: rgb(0, 0, 0) });
      x += l + (i % 2 ? 0.9 : 0.5) * MM;
    }
  }
  page.drawText("COLISSIMO", { x: 80, y: 470, size: 18, font: police });
  for (let i = 0; i < 14; i += 1) {
    page.drawText("Instructions d'emballage : fermez bien le colis.", { x: 470, y: 500 - i * 26, size: 11, font: police });
  }
  return doc.save();
}

// A4 portrait, une etiquette couchee en haut (Colissimo + DHL), blanc dessous
async function plancheLarge() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 20, y: 440, width: 555, height: 380, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  for (let i = 0; i < 10; i += 1) page.drawText("Colissimo - DHL eRs - Retoure - Wohlrabedamm 28 13629 Berlin", { x: 40, y: 790 - i * 20, size: 14, font: police });
  for (let x = 60, i = 0; x < 520; i += 1) {
    const l = (i % 3 === 0 ? 0.9 : 0.45) * MM;
    page.drawRectangle({ x, y: 500, width: l, height: 25 * MM, color: rgb(0, 0, 0) });
    x += l + (i % 2 ? 0.9 : 0.5) * MM;
  }
  return doc.save();
}

// barres verticales fines : un code-barres pour coupeRendu
function codeBarres(page, x0, x1, y) {
  for (let x = x0, i = 0; x < x1; i += 1) {
    const l = (i % 3 === 0 ? 0.9 : 0.45) * MM;
    page.drawRectangle({ x, y, width: l, height: 25 * MM, color: rgb(0, 0, 0) });
    x += l + (i % 2 ? 0.9 : 0.5) * MM;
  }
}

// A4 portrait DPD Pickup : etiquette en haut a gauche, recu client (texte seul)
// a 9 mm a sa droite, blanc dessous
async function plancheDpd() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 12, y: 450, width: 274, height: 375, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  codeBarres(page, 30, 270, 480);
  for (let i = 0; i < 12; i += 1) page.drawText("DE-DPD-0114  DPD Depot 114 Magdeburger", { x: 30, y: 800 - i * 20, size: 13, font: police });
  page.drawRectangle({ x: 312, y: 560, width: 270, height: 265, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  for (let i = 0; i < 10; i += 1) page.drawText("Recu client - Receipt for customer", { x: 325, y: 800 - i * 22, size: 11, font: police });
  return doc.save();
}

// une etiquette deja seule, livree en grande image (Colissimo 1178 x 1806)
async function grandeEtiquette() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1178, 1806]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 20, y: 400, width: 1140, height: 1390, borderWidth: 3, borderColor: rgb(0, 0, 0) });
  for (let i = 0; i < 8; i += 1) page.drawText("CENTRE PENITENTIAIRE 42 RUE DE LA SANTE", { x: 60, y: 1700 - i * 60, size: 40, font: police });
  codeBarres(page, 60, 1100, 450);
  return doc.save();
}

module.exports = { planche, plancheLarge, plancheDpd, grandeEtiquette };
