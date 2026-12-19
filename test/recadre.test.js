const test = require("node:test");
const assert = require("node:assert/strict");
const { recadreEtiquette } = require("../src/recadre");
const { coupeRendu, isAvailable } = require("../src/rasterInk");
const { planche, plancheDpd, grandeEtiquette } = require("./fixtures/planche");

test("recadrage : le recu client DPD Pickup part, l'etiquette reste", async (t) => {
  if (!isAvailable()) return t.skip("poppler absent");
  const z = await coupeRendu(await plancheDpd(), 0);
  assert.ok(z, "une coupe est trouvee");
  assert.ok(z.left < 20 && z.right > 280 && z.right < 305, `zone ${JSON.stringify(z)}`);
  assert.ok(await recadreEtiquette(await plancheDpd()));
});

test("recadrage : une etiquette deja seule (grande image) n'est pas recadree", async (t) => {
  if (!isAvailable()) return t.skip("poppler absent");
  assert.equal(await recadreEtiquette(await grandeEtiquette()), null);
  assert.ok(await recadreEtiquette(await planche()), "une vraie planche l'est toujours");
});
