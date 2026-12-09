const { execFileSync } = require("child_process");
const { PDFDocument, StandardFonts, degrees, rgb } = require("pdf-lib");
const { contentBoxes } = require("./pdfContent");
const { chargeImprimable } = require("./pdfLisible");
const { coupeRendu, rasterInkBox } = require("./rasterInk");

// Imprimante MUNBYN thermique 4x6 pouces = 101,6 x 152,4 mm.
// En points PDF (1 pt = 1/72 pouce) : 288 x 432. En generant des pages
// exactement a cette taille, l'impression "taille reelle" tombe juste, sans
// marge ni recadrage par le pilote.
const LABEL_WIDTH = Number(process.env.LABEL_WIDTH_PT || 288);
const LABEL_HEIGHT = Number(process.env.LABEL_HEIGHT_PT || 432);

function toBox(box) {
  return {
    left: box.x,
    bottom: box.y,
    right: box.x + box.width,
    top: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

// Recadrage automatique quand le PDF ne dit pas ou est l'etiquette.
// Sur une feuille A4, l'etiquette est soit une image collee dans un coin, soit
// une zone vectorielle systematiquement clippee par le meme rectangle. On
// retient le candidat dont les proportions ressemblent le plus a une etiquette,
// ce qui elimine les bandeaux, les logos et les blocs de mentions.
const MIN_SIDE_RATIO = 0.3; // au moins 30 % de la page dans les deux sens
const MIN_AREA_RATIO = 0.08; // et au moins 8 % de sa surface
const MAX_AREA_RATIO = 0.9; // au-dela, c'est la page elle-meme
const MAX_RATIO_GAP = 0.35; // au-dela, ce n'est pas une etiquette

// Ecart entre les proportions d'un candidat et celles de l'etiquette, dans un
// sens comme dans l'autre (une etiquette couchee reste une etiquette).
function ratioGap(width, height) {
  const target = LABEL_WIDTH / LABEL_HEIGHT;
  const ratio = width / height;
  return Math.min(Math.abs(ratio - target), Math.abs(ratio - 1 / target));
}

function autoCropBox(page, media) {
  let boxes;
  try {
    boxes = contentBoxes(page);
  } catch (err) {
    return null;
  }
  if (!boxes || boxes.length === 0) return null;

  const candidates = boxes
    .map((b) => ({
      kind: b.kind,
      left: Math.max(b.left, media.left),
      bottom: Math.max(b.bottom, media.bottom),
      right: Math.min(b.right, media.right),
      top: Math.min(b.top, media.top),
    }))
    .map((b) => ({ ...b, width: b.right - b.left, height: b.top - b.bottom }))
    .filter(
      (b) =>
        b.width >= media.width * MIN_SIDE_RATIO &&
        b.height >= media.height * MIN_SIDE_RATIO &&
        b.width * b.height >= media.width * media.height * MIN_AREA_RATIO &&
        b.width * b.height <= media.width * media.height * MAX_AREA_RATIO
    )
    .map((b) => ({ ...b, gap: ratioGap(b.width, b.height) }))
    .filter((b) => b.gap <= MAX_RATIO_GAP);

  if (candidates.length === 0) return null;

  // Proportions les plus proches d'abord. A proportions comparables, une zone
  // qui contient une image l'emporte : sur les feuilles qui portent deux
  // emplacements (etiquette + duplicata), c'est celui qui est rempli. En
  // dernier recours, le plus grand.
  candidates.sort((a, b) => {
    if (Math.abs(a.gap - b.gap) > 0.05) return a.gap - b.gap;
    if (a.kind !== b.kind) return a.kind === "image" ? -1 : 1;
    return b.width * b.height - a.width * a.height;
  });
  return candidates[0];
}

// Beaucoup d'etiquettes sont livrees sur une page A4 avec un grand vide
// autour. Trois sources, de la plus fiable a la plus deduite : la TrimBox /
// ArtBox declaree par le PDF, sinon l'image de l'etiquette reperee dans le
// contenu, sinon la page entiere.
// Une page deja au format d'une etiquette (10 x 15, 4 x 6) est l'etiquette :
// rien a y chercher. Sans ce garde-fou, une etiquette deja recadree se
// faisait recadrer une seconde fois sur un de ses pavés.
function auFormatEtiquette(media) {
  const [petit, grand] = [Math.min(media.width, media.height), Math.max(media.width, media.height)];
  return Math.abs(petit / LABEL_WIDTH - 1) < 0.08 && Math.abs(grand / LABEL_HEIGHT - 1) < 0.08;
}

function usableBox(page) {
  const media = toBox(page.getMediaBox());
  if (auFormatEtiquette(media)) return media;

  for (const getter of ["getTrimBox", "getArtBox", "getBleedBox", "getCropBox"]) {
    try {
      const box = page[getter]();
      if (!box || box.width <= 20 || box.height <= 20) continue;
      if (box.width * box.height < media.width * media.height * 0.95) return toBox(box);
    } catch (err) {
      // boite absente : pdf-lib retombe sur la MediaBox, rien a faire
    }
  }

  return autoCropBox(page, media) || media;
}

// Rotation propre de la page source. Attention : /Rotate tourne dans le sens
// HORAIRE alors que le `rotate` de pdf-lib tourne dans le sens ANTIHORAIRE.
// On renvoie donc l'angle antihoraire equivalent, sinon les pages pivotees
// ressortent a l'envers.
function pageRotation(page) {
  try {
    const clockwise = ((Math.round((page.getRotation().angle || 0) / 90) * 90) % 360 + 360) % 360;
    return (360 - clockwise) % 360;
  } catch (err) {
    return 0;
  }
}

// Choisit entre "tel quel" et "pivote d'un quart de tour" celui qui remplit le
// mieux l'etiquette, puis centre le resultat. C'est ce qui evite a la fois le
// trop-zoome et le timbre-poste au milieu de la page.
function fitScale(contentWidth, contentHeight, rotation, zoneH = LABEL_HEIGHT) {
  const rotated = rotation % 180 !== 0;
  const visibleW = rotated ? contentHeight : contentWidth;
  const visibleH = rotated ? contentWidth : contentHeight;
  const scale = Math.min(LABEL_WIDTH / visibleW, zoneH / visibleH);
  return { scale, footprintW: visibleW * scale, footprintH: visibleH * scale };
}

// Point d'ancrage de drawPage/drawImage selon la rotation : le contenu pivote
// autour de (x, y), donc l'origine change de coin.
function anchorFor(rotation, left, bottom, scaledW, scaledH) {
  switch (rotation) {
    case 90:
      return { x: left + scaledH, y: bottom };
    case 180:
      return { x: left + scaledW, y: bottom + scaledH };
    case 270:
      return { x: left, y: bottom + scaledW };
    default:
      return { x: left, y: bottom };
  }
}

// Tout le calcul geometrique en un seul endroit, sans dependre de pdf-lib :
// quelle rotation, quel agrandissement, et ou poser le contenu sur la page
// 4x6. `baseRotation` est la rotation propre de la page source (/Rotate).
// `reserveBas` garde une bande libre en bas de la page (le numero d'un
// special) : l'etiquette est posee dans ce qui reste, sans rien recouvrir.
// `calerEnHaut` pousse l'etiquette contre le haut au lieu de la centrer : le
// blanc qu'elle laisse -- une etiquette plus large que haute bute sur la
// largeur -- passe alors tout entier en bas, la ou va le numero.
function planPlacement(contentWidth, contentHeight, baseRotation = 0, { reserveBas = 0, calerEnHaut = false } = {}) {
  const zoneH = LABEL_HEIGHT - reserveBas;
  // Les quatre orientations possibles, par ordre de preference a agrandissement
  // egal : l'orientation d'origine d'abord, puis un quart de tour d'un cote ou
  // de l'autre, et en dernier le demi-tour (une etiquette a l'envers n'est
  // jamais preferable a une etiquette de cote).
  const candidates = [0, 90, 270, 180].map((delta) => {
    const rotation = ((baseRotation + delta) % 360 + 360) % 360;
    return { rotation, ...fitScale(contentWidth, contentHeight, rotation, zoneH) };
  });
  const best = candidates.reduce((a, b) => (b.scale > a.scale + 1e-9 ? b : a));

  const { rotation, scale, footprintW, footprintH } = best;

  const left = (LABEL_WIDTH - footprintW) / 2;
  const bottom = reserveBas + (calerEnHaut ? zoneH - footprintH : (zoneH - footprintH) / 2);
  const scaledW = contentWidth * scale;
  const scaledH = contentHeight * scale;

  return {
    rotation,
    scale,
    footprintW,
    footprintH,
    scaledW,
    scaledH,
    // taux de remplissage de l'etiquette, pour signaler les sources mal cadrees
    coverage: (footprintW * footprintH) / (LABEL_WIDTH * zoneH),
    ...anchorFor(rotation, left, bottom, scaledW, scaledH),
  };
}

// --- Numero des speciaux -------------------------------------------------
// Devant le locker, on prend un colis, on lit son numero, le telephone montre
// le code-barre du meme numero. Le numero s'imprime en petit, en bas a droite :
// l'etiquette est calee en haut de la page, si bien que le blanc qu'elle laisse
// souvent (elle bute sur la largeur) se retrouve en bas. Une marge minimale est
// gardee pour celles qui remplissent toute la page, qui perdent alors a peine 2 %.
// Discret (7 pt) : il se lit de pres, il n'a pas a se voir de loin.
const MARGE_NUMERO = 10;
const TAILLE_NUMERO = 7;

function placementSpecial(largeur, hauteur, rotation, numero) {
  return numero
    ? planPlacement(largeur, hauteur, rotation, { reserveBas: MARGE_NUMERO, calerEnHaut: true })
    : planPlacement(largeur, hauteur, rotation);
}

async function tamponneNumero(out, page, numero) {
  const gras = await out.embedFont(StandardFonts.HelveticaBold);
  const texte = `#${numero}`;
  const taille = TAILLE_NUMERO;
  const largeur = gras.widthOfTextAtSize(texte, taille);
  const x = LABEL_WIDTH - 5 - largeur;
  const y = 3;
  // un cadre fin le detache de ce qui l'entoure : on le trouve du premier coup
  page.drawRectangle({
    x: x - 2,
    y: y - 1.5,
    width: largeur + 4,
    height: taille + 1,
    borderColor: rgb(0, 0, 0),
    borderWidth: 0.6,
  });
  page.drawText(texte, { x, y: y + 0.5, size: taille, font: gras, color: rgb(0, 0, 0) });
}

async function addPdfPages(out, bytes, numero = null) {
  // un PDF protege ou mal compresse est relu par poppler ; illisible, il
  // echoue ici, seul (voir pdfLisible.js) -- jamais a l'enregistrement de
  // la liasse, ou il emportait toutes les autres
  const { doc: src } = await chargeImprimable(bytes);
  const pageCount = src.getPageCount();

  for (let i = 0; i < pageCount; i += 1) {
    const srcPage = src.getPage(i);
    const box = usableBox(srcPage);
    const plan = placementSpecial(box.width, box.height, pageRotation(srcPage), numero);

    const embedded = await out.embedPage(srcPage, {
      left: box.left,
      bottom: box.bottom,
      right: box.right,
      top: box.top,
    });

    const page = out.addPage([LABEL_WIDTH, LABEL_HEIGHT]);
    page.drawPage(embedded, {
      x: plan.x,
      y: plan.y,
      width: plan.scaledW,
      height: plan.scaledH,
      rotate: degrees(plan.rotation),
    });
    if (numero) await tamponneNumero(out, page, numero);
  }
  return pageCount;
}

async function addImagePage(out, bytes, numero = null) {
  const header = Buffer.from(bytes.slice(0, 4));
  const isPng = header[0] === 0x89 && header[1] === 0x50;
  const image = isPng ? await out.embedPng(bytes) : await out.embedJpg(bytes);

  const plan = placementSpecial(image.width, image.height, 0, numero);
  const page = out.addPage([LABEL_WIDTH, LABEL_HEIGHT]);
  page.drawImage(image, {
    x: plan.x,
    y: plan.y,
    width: plan.scaledW,
    height: plan.scaledH,
    rotate: degrees(plan.rotation),
  });
  if (numero) await tamponneNumero(out, page, numero);
  return 1;
}

// Une feuille ou trone une etiquette (instructions a cote, blanc dessous) :
// la meme etiquette seule, au format de l'imprimante, comme decoupee aux
// ciseaux -- ce que le bot republie. La zone vient du rendu seul (coupeRendu,
// sinon l'encre) : l'analyse du contenu de labelRegion a pris les icones d'une
// planche GLS pour un code-barres et n'en gardait qu'une bande. null quand il n'y a rien a
// recadrer (deja au format, ou zone introuvable) : on garde alors l'original.
// `large` : une etiquette La Poste / DHL couchee (Colissimo + DHL eRs) --
// tournee et reduite pour tenir en 10x15, ses codes-barres deviennent trop fins
// pour la thermique : elle s'imprime sur l'autre imprimante. Les DPD Pickup,
// couchees aussi, s'impriment bien : seul le texte les distingue.
const MM = 72 / 25.4;
const ETIQUETTE_MIN = 70 * MM;
const MARGE_ZONE = 1.5 * MM; // air autour de l'encre gardee

const LA_POSTE = /colissimo|la poste/i;

function textePage(bytes, i) {
  try {
    return execFileSync("pdftotext", ["-f", String(i + 1), "-l", String(i + 1), "-", "-"], { input: bytes, timeout: 5000 }).toString();
  } catch {
    return "";
  }
}

async function zoneRendue(bytes, i, page, media) {
  const rotation = page.getRotation().angle || 0;
  const z = (await coupeRendu(bytes, i, { rotation })) || (await rasterInkBox(bytes, i, { rotation }));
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
  let large = false;
  for (let i = 0; i < src.getPageCount(); i += 1) {
    const page = src.getPage(i);
    const media = toBox(page.getMediaBox());
    const region = auFormatEtiquette(media) ? null : await zoneRendue(lisibles, i, page, media).catch(() => null);
    const [l, h] = region ? [region.right - region.left, region.top - region.bottom] : [0, 0];
    // moins de 85 % de la feuille : il y a vraiment quelque chose a retirer ;
    // moins de 7 cm de cote : ce n'est pas une etiquette, on ne coupe pas
    const box = region && l * h < media.width * media.height * 0.85 && Math.min(l, h) >= ETIQUETTE_MIN
      ? { left: media.left + region.left, bottom: media.bottom + region.bottom, right: media.left + region.right, top: media.bottom + region.top }
      : null;
    if (box) {
      const [vueL, vueH] = pageRotation(page) % 180 ? [h, l] : [l, h];
      if (vueL > vueH * 1.1 && LA_POSTE.test(textePage(lisibles, i))) large = true;
    }
    if (!box) {
      const [copie] = await out.copyPages(src, [i]);
      out.addPage(copie);
      continue;
    }
    recadre = true;
    const largeur = box.right - box.left;
    const hauteur = box.top - box.bottom;
    const plan = planPlacement(largeur, hauteur, pageRotation(page));
    const embedded = await out.embedPage(page, box);
    out.addPage([LABEL_WIDTH, LABEL_HEIGHT]).drawPage(embedded, {
      x: plan.x,
      y: plan.y,
      width: plan.scaledW,
      height: plan.scaledH,
      rotate: degrees(plan.rotation),
    });
  }
  return { octets: recadre ? Buffer.from(await out.save()) : null, large };
}

// Assemble les etiquettes bout a bout, une par page au format de l'imprimante.
// `labels` : [{ bytes, kind: "pdf" | "image", label, numero? }]. `numero` est
// celui d'un special : il s'imprime en petit en bas a droite. Renvoie le PDF final et
// la liste des etiquettes qui n'ont pas pu etre lues.
async function mergeLabels(labels) {
  const out = await PDFDocument.create();
  const failed = [];
  let pages = 0;

  // Chaque echec est rattache a SON colis (et non a son nom de fichier :
  // deux etiquettes s'appellent souvent pareil, "label.pdf"). Un fichier qui
  // ne donne aucune page est un echec : il ne doit pas etre marque imprime.
  for (const item of labels) {
    try {
      const n =
        item.kind === "image"
          ? await addImagePage(out, item.bytes, item.numero)
          : await addPdfPages(out, item.bytes, item.numero);
      if (!n) throw new Error("aucune page dans le fichier");
      pages += n;
    } catch (err) {
      failed.push({ label: item.label, colisId: item.colisId, reason: err.message });
    }
  }

  if (pages === 0) return { pdf: null, pages: 0, failed };
  return { pdf: Buffer.from(await out.save()), pages, failed };
}

module.exports = { mergeLabels, recadreEtiquette, planPlacement, LABEL_WIDTH, LABEL_HEIGHT };
