// Offline integration test. Run in a separate process with node --expose-gc.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { validPos } from "./storage-size-core.mjs";

// Follow the full-audit entry point, including the pre-publication artifact.
const workflow = await readFile(new URL("../.github/workflows/refresh-current-catalog.yml", import.meta.url), "utf8");
let cursor = -1;
for (const step of [
  "node scripts/build-catalog.mjs --all --storage-sizes",
  "node scripts/build-image-features.mjs",
  "node scripts/retain-verified-products.mjs",
  "node scripts/merge-verified-variant-additions.mjs",
  "node scripts/finalize-storage-sizes.mjs",
  "uses: actions/upload-artifact@v4",
  "path: storage-sizes.json",
  "node scripts/check-catalog-publish.mjs HEAD",
  "git add catalog.json image-features.json storage-sizes.json",
  "node scripts/check-catalog-publish.mjs origin/main",
  "git push origin HEAD:main",
]) {
  const index = workflow.indexOf(step);
  assert(index > cursor, "Missing or out-of-order refresh step: " + step);
  cursor = index;
}

const count = Number(process.env.TEST_PAGES || 160);
assert(Number.isInteger(count) && count > 0 && count <= 3785);
assert(global.gc, "Run with --expose-gc");
const variants = Math.min(count, 700);
function pos(i) {
  const base = String(110000000000 + i);
  for (let d = 0; d < 10; d++) if (validPos(base + d)) return base + d;
  throw Error("Invalid fixture");
}
const root = "https://francfranc.com/products/";
const urls = Array.from({length: count}, (_, i) => root + pos(i));
const material = "ポリエステル繊維とコットン生地";
const size = "W535×D195×H350mm";
const original = process.cwd();
const dir = await mkdtemp(join(tmpdir(), "catalog-test-"));
const log = console.log;
const nativeFetch = global.fetch;
const timer = global.setTimeout;
const argv = process.argv;
let requests = 0;
let maxRetained = 0;
try {
  process.chdir(dir);
  process.argv = [argv[0], argv[1], "--all", "--storage-sizes"];
  global.setTimeout = fn => queueMicrotask(fn);
  console.log = () => {};
  global.fetch = async url => {
    if (url === "https://francfranc.com/sitemap.xml")
      return new Response(urls.map(u => "<loc>" + u + "</loc>").join(""));
    const code = url.slice(root.length);
    assert(validPos(code));
    const index = Number(code.slice(0,12)) - 110000000000;
    const hint = index < variants ? JSON.stringify({variants:[{sku:pos(count+index)}]}) : "";
    requests++;
    if (requests % 40 === 0) {
      global.gc();
      maxRetained = Math.max(maxRetained, process.memoryUsage().heapUsed - baseline);
    }
    return new Response(`<html><script type="application/ld+json">{"@type":"Product","name":"テストバッグ","offers":{"price":"1200"}}</script>
      <script>${hint}</script><div>${"a".repeat(350000)}${code}</div>
      <img src="https://francfranc.com/cdn/shop/files/${code}_d1.jpg">
      <table><tr><th>品番</th><td>${code}</td></tr>
      <tr><th>サイズ</th><td>${size}</td></tr>
      <tr><th>素材</th><td>${material}</td></tr></table></html>`);
  };
  global.gc();
  const baseline = process.memoryUsage().heapUsed;
  await (await import("./build-catalog.mjs")).run();
  const read = async file => JSON.parse(await readFile(file, "utf8"));
  const catalog = await read("catalog.json");
  const sizes = new Map(await read("storage-size-observed.tmp.json"));
  assert.equal(requests, count + variants);
  assert.equal(catalog.variantAudit.added, variants);
  assert.equal(catalog.products.length, count + variants);
  assert.equal(sizes.size, catalog.products.length);
  for (const p of catalog.products) {
    assert(p.verifiedCode && p.imageStatus === "matched_visible_code");
    const row = sizes.get(p.itemCode);
    assert.equal(row.material, material);
    assert.equal(row.sizeText, size);
    assert.equal(row.storageVolumeLiters, 5.6175);
  }
  // Simulate a restored verified product with no readable size this time.
  const code = catalog.products[0].itemCode;
  await writeFile("storage-sizes.json", JSON.stringify({rows:[sizes.get(code)]}));
  sizes.delete(code);
  await writeFile("storage-size-observed.tmp.json", JSON.stringify([...sizes]));
  await import("./finalize-storage-sizes.mjs");
  const finalized = await read("storage-sizes.json");
  assert.equal(finalized.calculated, count + variants);
  assert.equal(finalized.observed, count + variants - 1);
  const retained = finalized.rows.find(row => row.pos === code);
  assert.equal(retained.freshness, "previous");
  assert.equal(retained.sizeText, size);
  log({count, variants, maxRetainedMiB:maxRetained / 2**20, peakRssKiB:process.resourceUsage().maxRSS});
  // Generous margin for live workers and compact rows. Retaining even one
  // page-sized string per record exceeds this at the default fixture count.
  assert(maxRetained < 64 * 2**20, "Page data retained across catalog iterations");
} finally {
  console.log = log;
  global.fetch = nativeFetch;
  global.setTimeout = timer;
  process.argv = argv;
  process.chdir(original);
  await rm(dir, {recursive:true, force:true});
}
