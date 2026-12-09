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

// A4 portrait, une etiquette couchee en haut, blanc dessous ; `texte` dit le
// transporteur (Colissimo + DHL : a imprimer ailleurs ; DPD Pickup : non)
async function plancheLarge(texte = "Colissimo - DHL eRs - Retoure - Wohlrabedamm 28 13629 Berlin") {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const police = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 20, y: 440, width: 555, height: 380, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  for (let i = 0; i < 10; i += 1) page.drawText(texte, { x: 40, y: 790 - i * 20, size: 14, font: police });
  for (let x = 60, i = 0; x < 520; i += 1) {
    const l = (i % 3 === 0 ? 0.9 : 0.45) * MM;
    page.drawRectangle({ x, y: 500, width: l, height: 25 * MM, color: rgb(0, 0, 0) });
    x += l + (i % 2 ? 0.9 : 0.5) * MM;
  }
  return doc.save();
}

module.exports = { planche, plancheLarge };
