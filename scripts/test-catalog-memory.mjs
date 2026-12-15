// Offline integration test. Run in a separate process with node --expose-gc.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validPos } from "./storage-size-core.mjs";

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
  await import("./build-catalog.mjs");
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
