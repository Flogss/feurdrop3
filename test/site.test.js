// Le site servi : script et feuille de style assembles depuis leurs morceaux,
// en-tetes de securite, page sans script en ligne.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("node:http");
const path = require("path");
const { Linter } = require("eslint");
const { environnementDeTest, demarreApp } = require("./aide");

environnementDeTest();
const { PAQUETS } = require("../src/assemblage");
let app;
before(async () => (app = await demarreApp()));
after(() => app.ferme());

// Ce que le navigateur retient d'un script : chaque mot, sans les commentaires
// (aux espaces insecables de la ponctuation pres).
function mots(script) {
  const lecteur = new Linter();
  const erreurs = lecteur.verify(script, { languageOptions: { sourceType: "script", ecmaVersion: "latest" } });
  assert.deepEqual(erreurs.filter((x) => x.fatal), []);
  return lecteur.getSourceCode().ast.tokens.map((t) => t.value.replace(/\u00a0/g, " "));
}
// ... et d'une feuille de style : tout, sauf les commentaires et les retours a la ligne.
const regles = (css) => css.replace(/\/\*[^]*?\*\//g, "").replace(/\s+/g, " ").trim();

test("/app.js et /styles.css : les morceaux bout a bout, dans l'ordre, sans les commentaires, revalides par ETag", async () => {
  for (const [nom, def] of Object.entries(PAQUETS)) {
    const attendu = def.morceaux.map((m) => fs.readFileSync(path.join(__dirname, "..", "public", m), "utf8")).join("");
    const r = await app.appel(`/${nom}`);
    assert.equal(r.status, 200);
    if (nom.endsWith(".js")) {
      assert.deepEqual(mots(r.texte), mots(attendu), nom);
      assert.doesNotMatch(r.texte, /^\s*\/\//m);
    } else {
      assert.equal(regles(r.texte), regles(attendu));
      assert.ok(!r.texte.includes("/*"), nom);
    }
    assert.match(r.entetes.get("content-type"), nom.endsWith(".js") ? /javascript/ : /text\/css/);
    const encore = await app.appel(`/${nom}`, { entetes: { "If-None-Match": r.entetes.get("etag") } });
    assert.equal(encore.status, 304);
  }
  // chaque morceau du site est bien inscrit (un fichier oublie ne serait jamais charge)
  for (const dossier of ["js", "css"]) {
    // (un morceau partage par plusieurs paquets -- les outils des pages a part -- compte une fois)
    const inscrits = [...new Set(Object.values(PAQUETS).flatMap((p) => p.morceaux).filter((m) => m.startsWith(`${dossier}/`)))];
    // sous-dossiers compris (js/bdx/ : la page Bordereaux)
    const presents = fs
      .readdirSync(path.join(__dirname, "..", "public", dossier), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => path.relative(path.join(__dirname, "..", "public"), path.join(f.parentPath, f.name)).split(path.sep).join("/"));
    assert.deepEqual(presents.sort(), inscrits.sort());
  }
});

test("un navigateur recoit la feuille de style en brotli, plus legere qu'en gzip", async () => {
  // (fetch decompresse tout seul : le poids recu se lit avec http)
  const recu = (encodages) =>
    new Promise((resolve, reject) => {
      http
        .get(`${app.base}/styles.css`, { headers: { "Accept-Encoding": encodages } }, (r) => {
          let octets = 0;
          r.on("data", (d) => (octets += d.length)).on("end", () => resolve({ encodage: r.headers["content-encoding"], octets }));
        })
        .on("error", reject);
    });
  const navigateur = await recu("gzip, deflate, br, zstd");
  const gzip = await recu("gzip");
  assert.equal(navigateur.encodage, "br");
  assert.equal(gzip.encodage, "gzip");
  assert.ok(navigateur.octets < gzip.octets, `${navigateur.octets} octets en brotli, ${gzip.octets} en gzip`);
});

test("la ponctuation ne part jamais seule a la ligne : espace insecable devant « : ? ! € » et apres « « »", async () => {
  const { texte } = await app.appel("/app.js");
  assert.ok(/\p{L}\u00a0\?["`<]/u.test(texte), "« ... ? » reste d'un bloc");
  assert.ok(!/[\p{L}\d] [?!:]["`<]/u.test(texte), "plus d'espace ordinaire devant un signe en fin de texte");
  assert.ok(!/\} €/.test(texte), "plus d'espace ordinaire devant l'euro");
  assert.ok(!/« /.test(texte), "ni a l'interieur des guillemets");
});

test("les scripts assembles se lisent d'un bloc (pas d'erreur de syntaxe a la jointure)", async () => {
  const vm = require("vm");
  for (const nom of Object.keys(PAQUETS).filter((n) => n.endsWith(".js"))) {
    const r = await app.appel(`/${nom}`);
    assert.doesNotThrow(() => new vm.Script(r.texte, { filename: nom }));
  }
});

test("en-tetes de securite : CSP sur la page, rien en ligne dans le HTML", async () => {
  const page = await app.appel("/");
  const csp = page.entetes.get("content-security-policy");
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.ok(!/script-src[^;]*unsafe/.test(csp), "pas de script en ligne autorise");
  assert.equal(page.entetes.get("x-frame-options"), "DENY");
  assert.equal(page.entetes.get("x-content-type-options"), "nosniff");
  assert.equal(page.entetes.get("referrer-policy"), "same-origin");
  assert.equal(page.entetes.get("x-powered-by"), null);
  assert.ok(!/<script>(?!\s*<\/script>)/.test(page.texte), "aucun script en ligne dans index.html");
  assert.ok(!/\son[a-z]+="/.test(page.texte), "aucun gestionnaire d'evenement en ligne");

  const api = await app.appel("/api/config");
  assert.equal(api.entetes.get("x-content-type-options"), "nosniff");
  assert.equal(api.entetes.get("content-security-policy"), null, "pas de CSP sur le JSON ni les PDF");
});

test("jeton d'impression : l'en-tete, jamais l'adresse", async () => {
  const { getPrintToken } = require("../src/db");
  const jeton = getPrintToken();
  assert.equal((await app.appel(`/api/print/queue?token=${jeton}`)).status, 401);
  assert.equal((await app.appel("/api/print/queue", { entetes: { "X-Print-Token": jeton } })).status, 200);
  assert.equal((await app.appel("/api/print/queue", { entetes: { "X-Print-Token": "faux" } })).status, 401);
});
