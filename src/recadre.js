// /recrop : une feuille ou trone une etiquette (instructions a cote, blanc
// dessous) devient la meme etiquette seule, au format de l'imprimante, comme
// decoupee aux ciseaux. Seulement a la demande : le recadrage automatique a la
// reception a ete retire (e9721f2), l'impression ne passe jamais par ici.
// La zone vient du rendu seul (coupeRendu, sinon l'encre). null quand il n'y a
// rien a recadrer (deja au format, ou zone introuvable).
const { PDFDocument, degrees } = require("pdf-lib");
const { chargeImprimable } = require("./pdfLisible");
const { coupeRendu, rasterInkBox } = require("./rasterInk");
const { planPlacement, toBox, pageRotation, LABEL_WIDTH, LABEL_HEIGHT } = require("./printer");

const MM = 72 / 25.4;
const ETIQUETTE_MIN = 70 * MM;
const MARGE_ZONE = 1.5 * MM; // air autour de l'encre gardee
const ENCRE_SEULE_MAX = 0.55;

// Une page deja au format d'une etiquette (10 x 15, 4 x 6) est l'etiquette.
function auFormatEtiquette(media) {
  const [petit, grand] = [Math.min(media.width, media.height), Math.max(media.width, media.height)];
  return Math.abs(petit / LABEL_WIDTH - 1) < 0.08 && Math.abs(grand / LABEL_HEIGHT - 1) < 0.08;
}

async function zoneRendue(bytes, i, page, media) {
  const rotation = page.getRotation().angle || 0;
  let z = await coupeRendu(bytes, i, { rotation });
  if (!z) {
    // sans coupe nette, seul le blanc partirait : ca ne vaut que sur une feuille
    // surtout vide. Mesure sur 299 bordereaux : les feuilles A4 gardent au plus
    // 47 %, les etiquettes deja seules (grandes images) 60 % et plus -- les
    // recadrer ne servait a rien, ou coupait leur haut.
    z = await rasterInkBox(bytes, i, { rotation });
    if (z && (z.right - z.left) * (z.top - z.bottom) > media.width * media.height * ENCRE_SEULE_MAX) return null;
  }
  if (!z) return null;
  return {
    left: Math.max(0, z.left - MARGE_ZONE),
    bottom: Math.max(0, z.bottom - MARGE_ZONE),
    right: Math.min(media.width, z.right + MARGE_ZONE),
    top: Math.min(media.height, z.top + MARGE_ZONE),
  };
}

async function recadreEtiquette(bytes) {
  const { doc: src, bytes: lisibles } = await chargeImprimable(bytes);
  const out = await PDFDocument.create();
  let recadre = false;
  for (let i = 0; i < src.getPageCount(); i += 1) {
    const page = src.getPage(i);
    const media = toBox(page.getMediaBox());
    const region = auFormatEtiquette(media) ? null : await zoneRendue(lisibles, i, page, media).catch(() => null);
    const [l, h] = region ? [region.right - region.left, region.top - region.bottom] : [0, 0];
    // moins de 85 % de la feuille : il y a vraiment quelque chose a retirer ;
    // moins de 7 cm de cote : ce n'est pas une etiquette, on ne coupe pas
    const box =
      region && l * h < media.width * media.height * 0.85 && Math.min(l, h) >= ETIQUETTE_MIN
        ? { left: media.left + region.left, bottom: media.bottom + region.bottom, right: media.left + region.right, top: media.bottom + region.top }
        : null;
    if (!box) {
      const [copie] = await out.copyPages(src, [i]);
      out.addPage(copie);
      continue;
    }
    recadre = true;
    const plan = planPlacement(box.right - box.left, box.top - box.bottom, pageRotation(page));
    const embedded = await out.embedPage(page, box);
    out.addPage([LABEL_WIDTH, LABEL_HEIGHT]).drawPage(embedded, {
      x: plan.x,
      y: plan.y,
      width: plan.scaledW,
      height: plan.scaledH,
      rotate: degrees(plan.rotation),
    });
  }
  return recadre ? Buffer.from(await out.save()) : null;
}

module.exports = { recadreEtiquette };
