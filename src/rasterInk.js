const { spawn, spawnSync } = require("child_process");

// Zone encree d'une page, mesuree sur le RENDU et non sur le flux de contenu.
//
// Pourquoi : analyser le contenu d'un PDF pour deviner ce qui s'imprime est un
// puits sans fond. Un trace peut etre rogne par un cadre, peint en blanc, mis
// en opacite nulle, enferme dans un masque, ou servir uniquement de gabarit.
// Chaque correction en decouvre une autre. Le rendu, lui, ne ment pas : ce qui
// est noir a l'ecran est ce qui sortira de l'imprimante.
//
// pdftoppm (paquet poppler-utils) sait ecrire un PGM sur la sortie standard :
// un en-tete de trois lignes puis un octet par pixel. Aucune dependance npm,
// aucun decodeur d'image a ecrire.

// 100 ppp : assez fin pour un trait de 0,25 mm, assez grossier pour rester
// rapide. Mesure : environ 250 ms par etiquette, rendu compris.
const DPI = 100;
// Seuil d'encre. Les etiquettes scannees portent des salissures tres pales --
// bords de vitre, ombres, poussieres -- qui ne sont pas du papier blanc sans
// etre du contenu. A 225, un gris franc compte encore, un voile non.
const WHITE = 225;
const STEP = 2; // un pixel sur deux suffit a trouver les bords

// Une ligne ou une colonne ne compte que si elle porte assez d'encre. Une
// salissure laisse un ou deux pixels sur sa ligne ; une ligne de texte ou un
// code-barres en laisse des dizaines. Sans ce filtre, un point perdu dans un
// coin etirait le cadrage jusqu'a lui.
const MIN_PIXELS = 3;
const TIMEOUT_MS = 20000;

let available = null;

// poppler est-il installe ? La reponse ne change pas en cours d'execution.
function isAvailable() {
  if (available === null) {
    try {
      available = spawnSync("pdftoppm", ["-v"], { timeout: 5000 }).error === undefined;
    } catch (err) {
      available = false;
    }
    if (!available) {
      console.log("[print] pdftoppm absent : recadrage des etiquettes sur le contenu du PDF");
    }
  }
  return available;
}

function renderGray(bytes, pageIndex) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pdftoppm",
      ["-gray", "-r", String(DPI), "-f", String(pageIndex + 1), "-l", String(pageIndex + 1)],
      { timeout: TIMEOUT_MS }
    );

    const chunks = [];
    let size = 0;
    child.stdout.on("data", (c) => {
      chunks.push(c);
      size += c.length;
      // garde-fou : une page absurde ne doit pas remplir la memoire
      if (size > 80 * 1024 * 1024) child.kill();
    });
    child.on("error", reject);
    child.on("close", () => resolve(Buffer.concat(chunks)));
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(bytes));
  });
}

// En-tete PGM : "P5\n<largeur> <hauteur>\n255\n" puis les pixels.
function parsePgm(buffer) {
  if (buffer.length < 10 || buffer[0] !== 0x50 || buffer[1] !== 0x35) return null;
  let pos = 2;
  const nombres = [];
  while (nombres.length < 3 && pos < buffer.length) {
    while (pos < buffer.length && /\s/.test(String.fromCharCode(buffer[pos]))) pos += 1;
    if (buffer[pos] === 0x23) {
      while (pos < buffer.length && buffer[pos] !== 0x0a) pos += 1;
      continue;
    }
    let n = 0;
    let vu = false;
    while (pos < buffer.length && buffer[pos] >= 0x30 && buffer[pos] <= 0x39) {
      n = n * 10 + (buffer[pos] - 0x30);
      pos += 1;
      vu = true;
    }
    if (!vu) return null;
    nombres.push(n);
  }
  pos += 1; // l'unique blanc qui suit l'en-tete
  const [width, height] = nombres;
  if (!width || !height) return null;
  return { width, height, data: buffer.subarray(pos, pos + width * height) };
}


// Ecart tolere a l'interieur d'un meme bloc : un bordereau separe ses pavés de
// quelques millimetres, pas de dix centimetres.
const GAP_TOL_MM = 25;

// Etendue du contenu sur un axe. On regroupe les lignes encrees en blocs, et
// on ne garde que ceux qui pesent vraiment : une feuille porte souvent un
// trait de coupe isole a l'autre bout, dense mais sans rapport avec
// l'etiquette. Prendre du premier au dernier pixel sombre revenait a garder
// tout ce qui les separe.
function etendue(profil, seuil) {
  const tol = Math.round((GAP_TOL_MM / 25.4) * DPI);
  const blocs = [];
  let debut = -1;
  let vide = 0;

  for (let i = 0; i < profil.length; i += 1) {
    if (profil[i] >= seuil) {
      if (debut < 0) debut = i;
      vide = 0;
    } else if (debut >= 0) {
      vide += 1;
      if (vide > tol) {
        blocs.push({ debut, fin: i - vide });
        debut = -1;
      }
    }
  }
  if (debut >= 0) blocs.push({ debut, fin: profil.length - 1 });
  if (blocs.length === 0) return [-1, -1];

  for (const bloc of blocs) {
    bloc.masse = 0;
    for (let i = bloc.debut; i <= bloc.fin; i += 1) bloc.masse += profil[i];
  }
  const plusLourd = Math.max(...blocs.map((b) => b.masse));
  // un bloc qui ne pese pas 15 % du principal est un accessoire, pas du contenu
  const gardes = blocs.filter((b) => b.masse >= plusLourd * 0.15);
  return [Math.min(...gardes.map((b) => b.debut)), Math.max(...gardes.map((b) => b.fin))];
}

// Rectangle encre, en points PDF, origine en bas a gauche. Renvoie null si on
// ne sait pas mesurer : l'appelant garde alors son analyse du contenu.
async function rasterInkBox(bytes, pageIndex, { rotation = 0 } = {}) {
  // une page pivotee se rend dans un autre repere que celui de son MediaBox :
  // plutot que de risquer un cadrage a l'envers, on laisse la main
  if (!isAvailable() || rotation % 360 !== 0) return null;

  let image;
  try {
    image = parsePgm(await renderGray(bytes, pageIndex));
  } catch (err) {
    return null;
  }
  if (!image || image.data.length < image.width * image.height) return null;

  const { width, height, data } = image;

  // On compte l'encre par ligne et par colonne plutot que de retenir le
  // premier pixel sombre venu : c'est ce qui distingue une salissure d'un
  // contenu.
  const parLigne = new Int32Array(height);
  const parColonne = new Int32Array(width);

  for (let y = 0; y < height; y += STEP) {
    const row = y * width;
    for (let x = 0; x < width; x += STEP) {
      if (data[row + x] > WHITE) continue;
      parLigne[y] += 1;
      parColonne[x] += 1;
    }
  }

  // Le seuil se regle sur la page elle-meme : une ligne de bordereau porte des
  // dizaines de pixels d'encre, un cheveu qui traverse la feuille en laisse un
  // ou deux. Un seuil fixe ne separait pas les deux ; 2 % de la ligne la plus
  // chargee, si.
  const seuilDe = (profil) => {
    let max = 0;
    for (const n of profil) if (n > max) max = n;
    return Math.max(MIN_PIXELS, Math.round(max * 0.02));
  };

  const [minY, maxY] = etendue(parLigne, seuilDe(parLigne));
  const [minX, maxX] = etendue(parColonne, seuilDe(parColonne));
  if (maxX < 0 || maxY < 0) return null; // page blanche : rien a en tirer

  const toPt = 72 / DPI;
  const pageHeight = height * toPt;
  return {
    left: Math.max(0, minX - STEP) * toPt,
    right: Math.min(width, maxX + STEP + 1) * toPt,
    // l'image a son origine en haut, le PDF en bas
    bottom: pageHeight - Math.min(height, maxY + STEP + 1) * toPt,
    top: pageHeight - Math.max(0, minY - STEP) * toPt,
    // la page telle qu'elle a ete rendue, pour ceux qui recadrent un rendu
    pageWidth: width * toPt,
    pageHeight,
  };
}

// --- Coupe sur le rendu -------------------------------------------------------
// Une feuille livree en une seule image (Chronopost : instructions a gauche,
// pointille, bordereau a droite) ne dit rien dans son contenu : seul le rendu
// montre ou passe la coupe. Meme regle que labelRegion : on ne jette un morceau
// que s'il est separe par une vraie gouttiere ET qu'il ne porte aucun
// code-barres, alors que l'autre en porte.
const MM_PX = DPI / 25.4;
// entre une etiquette et ses instructions : 26 a 44 mm sur les planches vues ;
// un blanc plus etroit est interieur a l'etiquette, on n'y coupe pas
const GOUTTIERE_PX = Math.round(15 * MM_PX);
// cote a cote, rien ne traverse une etiquette de bord a bord en hauteur : le
// recu client des feuilles DPD Pickup n'est qu'a 9 mm de l'etiquette
const GOUTTIERE_X_PX = Math.round(8 * MM_PX);
const MORCEAU_MIN_PX = Math.round(35 * MM_PX);
const BARRE_MAX_PX = Math.round(1.5 * MM_PX);
const BARRE_HAUTEUR_PX = Math.round(6 * MM_PX);
const TRAIT_FIN_PX = Math.round(1 * MM_PX); // un pointille de coupe, pas du contenu
const BARRES_CODE = 12; // barres alignees sur une meme ligne : un code-barres
// les barres d'un code se suivent de pres ; deux bords de cadre, non
const ECART_BARRES_PX = Math.round(3 * MM_PX);

// Nombre maximal de barres de code-barres croisees d'affilee par une meme ligne
// (ou colonne, pour un code pivote) du rectangle [x0,x1[ x [y0,y1[.
function scoreCodeBarres(image, x0, x1, y0, y1) {
  const { width, data } = image;
  const noir = (x, y) => data[y * width + x] <= WHITE;
  let meilleur = 0;
  for (const sens of ["h", "v"]) {
    const [a0, a1, b0, b1] = sens === "h" ? [y0, y1, x0, x1] : [x0, x1, y0, y1];
    const px = sens === "h" ? (b, a) => noir(b, a) : (b, a) => noir(a, b);
    for (let a = a0; a + BARRE_HAUTEUR_PX < a1; a += 3) {
      let barres = 0;
      let finBarre = -Infinity;
      let b = b0;
      while (b < b1) {
        if (!px(b, a)) {
          b += 1;
          continue;
        }
        const debut = b;
        while (b < b1 && px(b, a)) b += 1;
        if (b - debut > BARRE_MAX_PX) continue;
        // une barre reste noire sur toute sa hauteur ; une lettre, non
        const milieu = (debut + b) >> 1;
        let tient = true;
        for (let k = 2; k <= BARRE_HAUTEUR_PX && tient; k += 2) tient = px(milieu, a + k);
        if (!tient) continue;
        barres = debut - finBarre > ECART_BARRES_PX ? 1 : barres + 1;
        finBarre = b;
        if (barres > meilleur) meilleur = barres;
      }
      if (meilleur >= BARRES_CODE) return meilleur;
    }
  }
  return meilleur;
}

// Plus large bande vide le long d'un axe, a l'interieur du contenu. Un trait
// fin isole (le pointille de coupe) compte comme vide.
function gouttiere(profil, seuil, minimum = GOUTTIERE_PX) {
  const vide = profil.map((n) => n < seuil);
  for (let i = 0; i < vide.length; ) {
    if (vide[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < vide.length && !vide[j]) j += 1;
    if (j - i <= TRAIT_FIN_PX && i > 0 && j < vide.length) for (let k = i; k < j; k += 1) vide[k] = true;
    i = j;
  }
  const premier = vide.indexOf(false);
  const dernier = vide.lastIndexOf(false);
  let best = null;
  for (let i = premier; i <= dernier; ) {
    if (!vide[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j <= dernier && vide[j]) j += 1;
    if (!best || j - i > best[1] - best[0]) best = [i, j];
    i = j;
  }
  return best && best[1] - best[0] >= minimum ? best : null;
}

// Le morceau de page qui porte le bordereau, en points PDF (origine en bas a
// gauche), ou null si aucune coupe n'est evidente.
async function coupeRendu(bytes, pageIndex, { rotation = 0 } = {}) {
  if (!isAvailable() || rotation % 360 !== 0) return null;
  let image;
  try {
    image = parsePgm(await renderGray(bytes, pageIndex));
  } catch (err) {
    return null;
  }
  if (!image || image.data.length < image.width * image.height) return null;
  const { width, height, data } = image;

  let zone = { x0: 0, x1: width, y0: 0, y1: height };
  let coupe = false;
  for (const axe of ["x", "y"]) {
    const n = axe === "x" ? zone.x1 - zone.x0 : zone.y1 - zone.y0;
    const profil = new Array(n).fill(0);
    for (let y = zone.y0; y < zone.y1; y += 1) {
      for (let x = zone.x0; x < zone.x1; x += 1) {
        if (data[y * width + x] <= WHITE) profil[axe === "x" ? x - zone.x0 : y - zone.y0] += 1;
      }
    }
    const g = gouttiere(profil, MIN_PIXELS, axe === "x" ? GOUTTIERE_X_PX : GOUTTIERE_PX);
    if (!g) continue;
    const avant = axe === "x" ? { ...zone, x1: zone.x0 + g[0] } : { ...zone, y1: zone.y0 + g[0] };
    const apres = axe === "x" ? { ...zone, x0: zone.x0 + g[1] } : { ...zone, y0: zone.y0 + g[1] };
    const taille = (z) => (axe === "x" ? z.x1 - z.x0 : z.y1 - z.y0);
    const sAvant = scoreCodeBarres(image, avant.x0, avant.x1, avant.y0, avant.y1);
    const sApres = scoreCodeBarres(image, apres.x0, apres.x1, apres.y0, apres.y1);
    // l'autre cote peut marquer un peu (QR code, icones d'instructions GLS : 3)
    // sans porter de code-barres (12 et plus)
    if (sAvant >= BARRES_CODE && sApres < BARRES_CODE / 2 && taille(apres) >= MORCEAU_MIN_PX) zone = avant;
    else if (sApres >= BARRES_CODE && sAvant < BARRES_CODE / 2 && taille(avant) >= MORCEAU_MIN_PX) zone = apres;
    else continue;
    coupe = true;
  }
  if (!coupe) return null;

  // l'encre du morceau garde, au plus juste
  const parLigne = new Int32Array(height);
  const parColonne = new Int32Array(width);
  for (let y = zone.y0; y < zone.y1; y += 1) {
    for (let x = zone.x0; x < zone.x1; x += 1) {
      if (data[y * width + x] > WHITE) continue;
      parLigne[y] += 1;
      parColonne[x] += 1;
    }
  }
  const [minY, maxY] = etendue(parLigne, MIN_PIXELS);
  const [minX, maxX] = etendue(parColonne, MIN_PIXELS);
  if (maxX < 0 || maxY < 0) return null;
  const toPt = 72 / DPI;
  return {
    left: minX * toPt,
    right: (maxX + 1) * toPt,
    bottom: (height - maxY - 1) * toPt,
    top: (height - minY) * toPt,
  };
}

// Premiere page d'un PDF en PNG, recadree sur ce qu'elle porte. Sert au mode
// locker : un code d'ouverture envoye en PDF tient souvent dans un coin d'une
// page A4, et affiche tel quel sur un telephone il serait minuscule. La marge
// garde une zone blanche autour du code -- un lecteur en a besoin pour le lire.
async function renduPng(bytes, { dpi = 200, margePt = 14 } = {}) {
  if (!isAvailable()) return null;
  const boite = await rasterInkBox(bytes, 0).catch(() => null);

  const args = ["-png", "-r", String(dpi), "-f", "1", "-l", "1"];
  if (boite) {
    const px = (pt) => Math.max(0, Math.round((pt * dpi) / 72));
    const gauche = Math.max(0, boite.left - margePt);
    const haut = Math.max(0, boite.pageHeight - boite.top - margePt);
    const droite = Math.min(boite.pageWidth, boite.right + margePt);
    const bas = Math.min(boite.pageHeight, boite.pageHeight - boite.bottom + margePt);
    args.push("-x", String(px(gauche)), "-y", String(px(haut)));
    args.push("-W", String(px(droite - gauche)), "-H", String(px(bas - haut)));
  }

  return new Promise((resolve) => {
    const child = spawn("pdftoppm", args, { timeout: TIMEOUT_MS });
    const morceaux = [];
    child.stdout.on("data", (c) => morceaux.push(c));
    child.on("error", () => resolve(null));
    child.on("close", () => {
      const png = Buffer.concat(morceaux);
      resolve(png.length > 8 ? png : null);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(Buffer.from(bytes));
  });
}

module.exports = { rasterInkBox, coupeRendu, renduPng, isAvailable };
