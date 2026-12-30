/**
 * Francfranc official-site catalog prototype.
 *
 * Usage:
 *   node scripts/build-catalog.mjs --limit=5
 *   node scripts/build-catalog.mjs --all
 *
 * Uses only Node.js built-ins. Start with a small test. Run at low request
 * volume and only where company permission and site access rules allow it.
 */
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { captureSize } from "./storage-size-core.mjs";

const ORIGIN = "https://francfranc.com";
const args = process.argv.slice(2);
const all = args.includes("--all");
const selfTest = args.includes("--self-test");
const collectSizes = args.includes("--storage-sizes");
const observedSizes = new Map();
const limitArg = args.find((x) => x.startsWith("--limit="));
const limit = all ? Infinity : Math.max(1, Number(limitArg?.split("=")[1] || 5));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getText(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          "user-agent": "FrancfrancProductFinder/0.1 (authorized internal prototype)",
          "accept": "text/html,application/xml,application/xhtml+xml,*/*",
        },
        redirect: "follow",
      });
      if (response.ok) return await response.text();
      const error = new Error(`HTTP ${response.status} for ${url}`);
      // Retry only transient server/rate-limit responses.
      if (response.status !== 429 && response.status < 500) throw error;
      lastError = error;
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await sleep(Math.max(retryAfter * 1000, attempt * 1500));
    } catch (error) {
      lastError = error;
      if (/HTTP 4(?!29)/.test(error.message) || attempt === 3) throw error;
      await sleep(attempt * 1500);
    }
  }
  throw lastError || new Error(`Unable to fetch ${url}`);
}

function xmlLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) =>
    m[1].replaceAll("&amp;", "&")
  );
}

async function getProductUrls() {
  // Shopify may expose either a sitemap index or direct product URLs.
  // Walk sitemap indexes recursively so we don't silently miss product pages.
  const queue = [`${ORIGIN}/sitemap.xml`];
  const seenSitemaps = new Set();
  const productUrls = new Set();
  while (queue.length) {
    const sitemapUrl = queue.shift();
    if (seenSitemaps.has(sitemapUrl)) continue;
    seenSitemaps.add(sitemapUrl);
    let xml;
    try {
      xml = await getText(sitemapUrl);
    } catch (error) {
      console.warn(`Sitemap not available: ${sitemapUrl} (${error.message})`);
      continue;
    }
    for (const loc of xmlLocs(xml)) {
      let parsed;
      try { parsed = new URL(loc); } catch { continue; }
      if (parsed.hostname !== new URL(ORIGIN).hostname) continue;
      if (parsed.pathname.startsWith("/products/")) {
        productUrls.add(parsed.origin + parsed.pathname);
      } else if (/sitemap/i.test(parsed.pathname) && !seenSitemaps.has(loc)) {
        queue.push(loc);
      }
    }
    await sleep(300);
  }
  return [...productUrls];
}

function decodeHtml(value = "") {
  return value
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

export function getJsonLdProducts(html) {
  const out = [];
  const seen = new Set();
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
    if (types.includes("Product") && !seen.has(node)) {
      seen.add(node);
      out.push(node);
    }
    if (node["@graph"]) visit(node["@graph"]);
    if (node.hasVariant) visit(node.hasVariant);
    if (node.itemListElement) visit(node.itemListElement);
  }
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1].trim())); }
    catch { /* Ignore unrelated or invalid JSON-LD blocks. */ }
  }
  return out;
}

function getMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return decodeHtml(match[1]).trim();
  }
  return "";
}

function extractVisibleItemCodes(html) {
  const text = decodeHtml(html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " "));
  return [...new Set([...text.matchAll(/品番\s*[:：|]?\s*(\d{13})/g)].map((m) => m[1]))];
}
function extractVisibleItemCode(html) {
  const candidates = extractVisibleItemCodes(html);
  return candidates.length === 1 ? candidates[0] : "";
}
function hasValidEan13CheckDigit(code) {
  if (!/^\d{13}$/.test(String(code || ""))) return false;
  const digits = String(code).split("").map(Number);
  const sum = digits.slice(0, 12).reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === digits[12];
}

function extractItemCode(html) {
  // The user-confirmed source of truth is the single 13-digit 品番 visibly
  // displayed on the official product page. Do not substitute the URL slug.
  return extractVisibleItemCode(html);
}

function extractVariantImageByVisibleCode(html, code) {
  if (!/^\d{13}$/.test(String(code || ""))) return { image: "", candidateCount: 0 };

  // Shopify's JSON-LD/og:image can point to the first gallery image even when
  // another color is selected. Match the visible 品番 to the image filename.
  const normalizedHtml = String(html || "")
    .replace(/\u0026/gi, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&");
  const rawUrls = [...normalizedHtml.matchAll(/(?:https?:)?\/\/[^"'\s<>]+|\/cdn\/shop\/files\/[^"'\s<>]+/gi)]
    .map((match) => decodeHtml(match[0]).replace(/[),;]+$/, ""));
  const byPath = new Map();

  for (const raw of rawUrls) {
    try {
      const parsed = new URL(raw.startsWith("//") ? "https:" + raw : raw, ORIGIN);
      if (!/(^|\.)francfranc\.com$/i.test(parsed.hostname)) continue;
      const filename = decodeURIComponent(parsed.pathname.split("/").pop() || "");
      if (!new RegExp("^" + code + "(?:[_-][^/]*)?\\.(?:jpe?g|png|webp|avif)$", "i").test(filename)) continue;
      if (parsed.pathname.includes("/cdn/shop/files/") && parsed.searchParams.has("width")) {
        parsed.searchParams.set("width", "1200");
      }
      byPath.set(parsed.pathname, parsed.href);
    } catch {
      // Ignore malformed/non-image URLs embedded in page markup.
    }
  }

  const candidates = [...byPath.values()];
  if (!candidates.length) return { image: "", candidateCount: 0 };
  const preferred = candidates.find((value) => /_d1\./i.test(new URL(value).pathname))
    || candidates.sort((a, b) => a.localeCompare(b))[0];
  return { image: preferred, candidateCount: candidates.length };
}

function selectCatalogImage(html, code, urlItemCode, fallbackImage) {
  if (code && code !== urlItemCode) {
    const matched = extractVariantImageByVisibleCode(html, code);
    if (matched.image) {
      return { image: matched.image, imageSource: "visible_code_filename", imageStatus: "matched_visible_code", variantImageCandidatesCount: matched.candidateCount };
    }
    // Never pair a different visible variant code with a generic page image.
    return { image: "", imageSource: "none", imageStatus: "blocked_variant_image_mismatch", variantImageCandidatesCount: 0 };
  }
  if (code) {
    const matched = extractVariantImageByVisibleCode(html, code);
    if (matched.image) {
      return { image: matched.image, imageSource: "visible_code_filename", imageStatus: "matched_visible_code", variantImageCandidatesCount: matched.candidateCount };
    }
  }
  return {
    image: fallbackImage || "",
    imageSource: fallbackImage ? "page_default_image" : "none",
    imageStatus: fallbackImage ? "page_default" : "missing",
    variantImageCandidatesCount: 0,
  };
}

function diagnoseCodeMismatch(url, html, product) {
  const urlCode = url.match(/\/products\/(\d{13})(?:$|[/?#])/i)?.[1] || "";
  const code = product?.detectedItemCode || "";
  const occurrences = [];
  const patterns = [/品番/g, /\b\d{13}\b/g];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const start = Math.max(0, match.index - 220);
      const end = Math.min(html.length, match.index + match[0].length + 220);
      occurrences.push({
        kind: pattern.source === "品番" ? "label_context" : "13_digit_context",
        matched: match[0],
        snippet: html.slice(start, end).replace(/\s+/g, " ").slice(0, 480),
      });
      if (occurrences.length >= 12) break;
    }
    if (occurrences.length >= 12) break;
  }
  const structured = getJsonLdProducts(html).slice(0, 8).map((node) => ({
    name: node.name || "",
    sku: node.sku || "",
    mpn: node.mpn || "",
    productID: node.productID || "",
    description: String(node.description || "").slice(0, 500),
  }));
  return {
    url,
    urlItemCode: urlCode,
    detectedItemCode: code,
    title: product?.title || "",
    itemCodeSource: product?.itemCodeSource || "",
    htmlLength: html.length,
    occurrences,
    structured,
  };
}

// Incremental price publication requires one explicit, exact-POS structured offer.
export function exactOfferPrice(html, product) {
  const nodes=getJsonLdProducts(html);
  if(nodes.length!==1||String(nodes[0].sku||"")!==product.itemCode)return false;
  const offer=Array.isArray(nodes[0].offers)?nodes[0].offers.length===1?nodes[0].offers[0]:null:nodes[0].offers;
  if(offer?.url&&offer.url!==product.url)return false;
  return offer?.priceCurrency==="JPY"&&String(offer.price)===product.price&&/^[1-9]\d{0,6}$/.test(product.price);
}
export function parseProducts(url, html) {
  const nodes = getJsonLdProducts(html);
  const visibleCodeCandidates = extractVisibleItemCodes(html);
  const visibleCodeAmbiguous = visibleCodeCandidates.length > 1;
  const visibleCode = !visibleCodeAmbiguous ? extractVisibleItemCode(html) : "";
  const usableNodes = nodes.length ? nodes : [{}];
  const metaTitle = getMeta(html, "og:title") || getMeta(html, "twitter:title");
  const h1 = decodeHtml(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, " ") || "").trim();
  const metaImage = getMeta(html, "og:image") || getMeta(html, "twitter:image");
  const metaPrice = getMeta(html, "product:price:amount");
  return usableNodes.map((p) => {
    const offers = Array.isArray(p.offers) ? p.offers[0] : (p.offers || {});
    const rawImage = Array.isArray(p.image) ? p.image[0] : p.image;
    const image = typeof rawImage === "object" ? (rawImage?.url || rawImage?.contentUrl || "") : rawImage;
    const detectedCode = visibleCodeAmbiguous ? "" : extractItemCode(html);
    const detectedCodeSource = detectedCode ? "visible_label" : (visibleCodeAmbiguous ? "ambiguous_visible_labels" : "none");
    // Keep the URL number only for diagnostics; it never replaces the visible 品番.
    const urlItemCode = url.match(/\/products\/(\d{13})(?:$|[/?#])/i)?.[1] || "";
    const urlCodeMismatch = Boolean(detectedCode && urlItemCode && detectedCode !== urlItemCode);
    const itemCode = detectedCode;
    const itemCodeSource = detectedCodeSource;
    const fallbackImage = typeof image === "string" && image ? image : metaImage;
    const imageSelection = selectCatalogImage(html, detectedCode, urlItemCode, fallbackImage);
    return {
      title: decodeHtml(String(p.name || h1 || metaTitle).replace(/\s*[|｜].*$/, "")).trim(),
      price: offers.price != null ? String(offers.price) : (metaPrice || ""),
      currency: offers.priceCurrency || "JPY",
      image: imageSelection.image,
      imageSource: imageSelection.imageSource,
      imageStatus: imageSelection.imageStatus,
      variantImageCandidatesCount: imageSelection.variantImageCandidatesCount,
      url,
      urlItemCode,
      itemCode,
      detectedItemCode: detectedCode,
      itemCodeSource,
      visibleCodeCandidates,
      codeStatus: itemCode && hasValidEan13CheckDigit(itemCode) ? "normal" : "blocked",
      urlCodeMismatch,
      source: "Francfranc公式商品ページ",
      checkedAt: new Date().toISOString(),
      // This indicates extraction from the visible official label, not certification of the site's registration.
      verifiedCode: itemCodeSource === "visible_label" && Boolean(itemCode) && hasValidEan13CheckDigit(itemCode),
    };
  }).filter(p => p.title || p.itemCode || p.image);
}

// Variant metadata is a locator, never a source of official POS.
function variantLocators(html, pageUrl, parsed) {
  const out = new Map(), base = new URL(pageUrl);
  if (base.origin !== ORIGIN || !base.pathname.startsWith("/products/")) return [];
  const sourceTitle = parsed[0]?.title || "";
  function add(code,id="",label="") {
    code=String(code||"");
    if (!hasValidEan13CheckDigit(code)) return;
    const url=ORIGIN+base.pathname;
    const target=/^\d{5,20}$/.test(String(id))?url+"?variant="+id:ORIGIN+"/products/"+code;
    out.set(code+"|"+target,{code,url:target,sourceUrl:url,sourceTitle,label:String(label||"").slice(0,100)});
  }
  if(parsed.some(p=>p.urlCodeMismatch))add(base.pathname.split("/").pop());
  for(const m of html.matchAll(/"variants"\s*:\s*\[/g)){
    const start=m.index+m[0].length-1;
    let depth=0,quoted=false,escaped=false,end=-1;
    for(let i=start;i<Math.min(html.length,start+2000000);i++){
      const ch=html[i];
      if(quoted){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch==='"')quoted=false;continue;}
      if(ch==='"')quoted=true;else if(ch==="[")depth++;else if(ch==="]"&&--depth===0){end=i+1;break;}
    }
    if(end<0)continue;
    try{const list=JSON.parse(html.slice(start,end));for(const v of list)if(v&&typeof v==="object")add(v.sku,v.id,v.public_title||v.title||"");}catch{}
  }
  return [...out.values()];
}
function familyBase(title=""){
  return String(title).normalize("NFKC").toLowerCase()
    .replace(/(?:[\s・/（(]+(?:ライトピンク|ダークピンク|ライトブルー|ダークブルー|ライトグレー|ダークグレー|ライトベージュ|ダークブラウン|ライトブラウン|オフホワイト|アイボリー|ベージュ|ブラック|ホワイト|ピンク|ブルー|グレー|グリーン|イエロー|レッド|オレンジ|パープル|ブラウン|ネイビー|クリア|シルバー|ゴールド|マルチカラー|wh|iv|br|pk|lbl|bl|gy|bk|be|gr|ye|rd|nv|or|pu|sv|gd|xs|s|m|l|xl|ミニ|ラージ|スモール|シングル|ダブル|セミダブル)[）)]*)+$/i,"")
    .replace(/[\s　・･‐-‒–—―_/.,、。()（）［］【】]/g,"");
}
function acceptVerifiedVariant(candidate,html){
  const codes=extractVisibleItemCodes(html);
  if(codes.length!==1||codes[0]!==candidate.code||!hasValidEan13CheckDigit(codes[0]))return null;
  const row=parseProducts(candidate.url,html).find(p=>p.itemCode===candidate.code&&p.itemCodeSource==="visible_label"&&Number(p.price)>0&&p.title);
  if(!row)return null;
  const a=familyBase(row.title),b=familyBase(candidate.sourceTitle);
  if(a.length<4||a!==b)return null;
  const image=extractVariantImageByVisibleCode(html,candidate.code);
  if(!image.image||!image.image.startsWith(ORIGIN+"/cdn/shop/"))return null;
  return {...row,image:image.image,imageSource:"visible_code_filename",imageStatus:"matched_visible_code",variantImageCandidatesCount:image.candidateCount,verifiedCode:true,sourceProductTitle:candidate.sourceTitle,sourceProductUrl:candidate.sourceUrl,variantLabel:candidate.label,source:"Francfranc公式商品ページ（色・サイズ違い再照合）",variantAuditVerified:true};
}

// Preserve revalidation priority; rotate other candidates by oldest attempt.
function orderVariantGroups(groups,verified,history,priority){
  return [...groups.entries()].sort((a,b)=>{
    const x=a[0],y=b[0];
    return Number(verified.has(y))-Number(verified.has(x))
      || (Date.parse(history.get(x)||"")||0)-(Date.parse(history.get(y)||"")||0)
      || Number(priority.has(y))-Number(priority.has(x))
      || x.localeCompare(y);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await run();

export async function run() {
if (selfTest) {
  const queueFixture=new Map([["old",[]],["new",[]],["verified",[]],["older",[]]]);
  assert.deepEqual(orderVariantGroups(queueFixture,new Set(["verified"]),new Map([["old","2026-12-10T00:00:00Z"],["older","2026-12-09T00:00:00Z"]]),new Set(["old"])).map(([code])=>code),["verified","new","older","old"]);
  const fixture = `
    <html><head>
      <meta property="og:image" content="https://francfranc.com/cdn/shop/files/1111010041125_d1.jpg?v=1&amp;width=2000">
      <script type="application/ld+json">{"@type":"Product","name":"セラミック キルト フラワーベース M","image":"https://francfranc.com/cdn/shop/files/1111010041125_d1.jpg?v=1"}</script>
    </head><body>
      <img src="https://francfranc.com/cdn/shop/files/1111010041132_d1.jpg?v=2&amp;width=40">
      <div>カラー ライトブルー</div><div>品番 | 1111010041132</div>
    </body></html>`;
  const parsed = parseProducts("https://francfranc.com/products/1111010041125", fixture);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].itemCode, "1111010041132");
  assert.equal(parsed[0].imageStatus, "matched_visible_code");
  assert.ok(parsed[0].image.includes("1111010041132_d1.jpg"));
  assert.match(parsed[0].image, /width=1200/);

  const noMatchFixture = fixture.replace("1111010041132_d1.jpg?v=2&amp;width=40", "1111010041999_d1.jpg?v=2&amp;width=40");
  const noMatch = parseProducts("https://francfranc.com/products/1111010041125", noMatchFixture);
  assert.equal(noMatch[0].itemCode, "1111010041132");
  assert.equal(noMatch[0].image, "");
  assert.equal(noMatch[0].imageStatus, "blocked_variant_image_mismatch");
  const page="https://francfranc.com/products/1111050047828";
  const locators=variantLocators('<script>{"variants":[{"id":123456789,"sku":"1111050047828","featured_image":{"sizes":[1,2]}}]}</script>',page,[{title:"ラウンドミニテーブルクロック グリーン",urlCodeMismatch:true}]);
  const candidate=locators.find(x=>x.url===page+"?variant=123456789");
  assert.ok(candidate);
  const fixture2='<script type="application/ld+json">{"@type":"Product","name":"ラウンドミニテーブルクロック ピンク","offers":{"price":1000}}</script><div>品番 | 1111050047828</div><img src="https://francfranc.com/cdn/shop/files/1111050047828_d1.jpg">';
  assert.equal(acceptVerifiedVariant(candidate,fixture2)?.itemCode,"1111050047828");
  assert.equal(acceptVerifiedVariant(candidate,fixture2.replace("品番 | 1111050047828","品番 | 1111050047835")),null);
  assert.equal(acceptVerifiedVariant(candidate,fixture2.replace("1111050047828_d1.jpg","1111050047835_d1.jpg")),null);
  assert.equal(acceptVerifiedVariant(candidate,fixture2.replace("ラウンドミニテーブルクロック ピンク","別商品 テーブル")),null);
  assert.equal(acceptVerifiedVariant(candidate,fixture2+"<div>品番 | 1111050047835</div>"),null);
  console.log("Catalog parser self-tests passed: visible-code image mapping and fail-closed mismatch handling.");
  process.exit(0);
}

const urls = await getProductUrls();
if (!urls.length) {
  console.error("商品サイトマップから商品URLを取得できませんでした。サイト側の公開方式を確認する必要があります。");
  process.exitCode = 1;
} else {
  const selected = urls.slice(0, limit);
  const products = [];
  const variantHints = new Map();
  const failed = [];
  const noProductData = [];
  const concurrency = 3;
  let completed = 0;
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < selected.length) {
      const url = selected[nextIndex++];
      try {
        const html = await getText(url);
        // Detach regex captures from page-sized strings before retaining rows or hints.
        const parsed = structuredClone(parseProducts(url, html));
        if(collectSizes)for(const p of parsed)captureSize(observedSizes,p,html);
        if(all)for(const hint of structuredClone(variantLocators(html,url,parsed)))variantHints.set(hint.code+"|"+hint.url,hint);
        for (const product of parsed.filter((item) => item.urlCodeMismatch)) {
          console.warn("JAN_MISMATCH_DIAGNOSTIC " + JSON.stringify(diagnoseCodeMismatch(url, html, product)));
        }
        if (parsed.length) {
          products.push(...parsed);
          console.log(`${completed + 1}/${selected.length} found: ${parsed[0].title || url} (${parsed.length} record(s))`);
        } else {
          noProductData.push({ url, reason: "no_title_code_or_image", jsonLdProducts: getJsonLdProducts(html).length });
          console.warn(`${completed + 1}/${selected.length} no product data: ${url}`);
        }
      } catch (error) {
        failed.push({ url, reason: String(error?.message || error) });
        console.warn(`${completed + 1}/${selected.length} fetch failed: ${url} (${error.message})`);
      }
      completed++;
      await sleep(1200);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, () => worker()));
  const variantAudit={candidateCodes:0,checked:0,added:0,unconfirmed:0,fetchFailed:0,deferred:0,rows:[]};
  if(all){
    let previous={products:[]},durable={products:[]};
    try{previous=JSON.parse(await readFile("catalog.json","utf8"));}catch{}
    try{durable=JSON.parse(await readFile("data/verified-variant-additions/catalog-additions.json","utf8"));}catch{}
    const known=new Set([...products,...(durable.products||[])].map(p=>p.itemCode).filter(Boolean));
    const active=new Set(selected.map(u=>new URL(u).pathname));
    const priority=new Set();
    for(const p of previous.products||[]){
      if(!p.urlCodeMismatch||!hasValidEan13CheckDigit(p.urlItemCode))continue;
      try{const u=new URL(p.url);if(u.origin!==ORIGIN||!active.has(u.pathname))continue;
        const hint={code:p.urlItemCode,url:ORIGIN+"/products/"+p.urlItemCode,sourceUrl:ORIGIN+u.pathname,sourceTitle:p.title,label:""};
        priority.add(hint.code);if(!variantHints.has(hint.code+"|"+hint.url))variantHints.set(hint.code+"|"+hint.url,hint);
      }catch{}
    }
    // Re-check previously verified variants too, provided their source is still listed.
    for(const p of previous.products||[]){
      if(!p.variantAuditVerified||!hasValidEan13CheckDigit(p.itemCode))continue;
      try{const u=new URL(p.sourceProductUrl),v=new URL(p.url);if(u.origin!==ORIGIN||v.origin!==ORIGIN||!active.has(u.pathname))continue;
        const hint={code:p.itemCode,url:v.href,sourceUrl:u.href,sourceTitle:p.sourceProductTitle,label:p.variantLabel||""};
        priority.add(hint.code);if(!variantHints.has(hint.code+"|"+hint.url))variantHints.set(hint.code+"|"+hint.url,hint);
      }catch{}
    }
    const groups=new Map();
    for(const hint of variantHints.values())if(!known.has(hint.code)){if(!groups.has(hint.code))groups.set(hint.code,[]);groups.get(hint.code).push(hint);}
    const previousVerified=new Set((previous.products||[]).filter(p=>p.variantAuditVerified).map(p=>p.itemCode));
    const history=new Map(Object.entries(previous.variantAudit?.lastCheckedByCode||{}).filter(([code,date])=>groups.has(code)&&typeof date==="string"&&Number.isFinite(Date.parse(date))));
    for(const row of previous.variantAudit?.rows||[])if(groups.has(row.code)&&!history.has(row.code)&&previous.generatedAt)history.set(row.code,previous.generatedAt);
    const ordered=orderVariantGroups(groups,previousVerified,history,priority);
    variantAudit.lastCheckedByCode=Object.fromEntries(history);
    variantAudit.candidateCodes=ordered.length;
    const queue=ordered.slice(0,700);
    variantAudit.deferred=ordered.length-queue.length;
    for(const [code,hints] of queue){
      const first=hints.sort((a,b)=>Number(b.url.includes("?variant="))-Number(a.url.includes("?variant=")))[0];
      const fallback={...first,url:ORIGIN+"/products/"+code};
      const attempts=[first,...(first.url===fallback.url?[]:[fallback])];
      let result=null,errors=0;
      for(const candidate of attempts){
        try{const html=await getText(candidate.url);result=structuredClone(acceptVerifiedVariant(candidate,html));if(collectSizes&&result)captureSize(observedSizes,result,html);}
        catch(error){errors++;console.warn("Variant probe:",candidate.url,String(error.message||error));}
        await sleep(1200);if(result)break;
      }
      variantAudit.checked++;
      variantAudit.lastCheckedByCode[code]=new Date().toISOString();
      if(result&&!known.has(code)){
        products.push(result);known.add(code);variantAudit.added++;
        variantAudit.rows.push({code,status:"verified_added",url:result.url});
      }else{
        const status=errors===attempts.length?"fetch_failed":"unconfirmed";
        if(status==="fetch_failed")variantAudit.fetchFailed++;else variantAudit.unconfirmed++;
        variantAudit.rows.push({code,status,url:first.url});
      }
      if(variantAudit.checked%50===0)console.log("Variant audit",variantAudit.checked,"/",queue.length,"added",variantAudit.added);
    }
    console.log("VARIANT_AUDIT "+JSON.stringify({...variantAudit,rows:undefined}));
  }
  const output = {
    generatedAt: new Date().toISOString(),
    source: ORIGIN,
    attempted: selected.length,
    found: products.length,
    uniqueProductPagesFound: new Set(products.map(p => p.url)).size,
    // Count source and safety diagnostics by unique official product page, not Product JSON-LD nodes.
    visibleLabelCodeCount: new Set(products.filter(p => p.itemCodeSource === "visible_label" && /^\d{13}$/.test(p.itemCode || "")).map(p => p.url)).size,
    structuredSkuCodeCount: new Set(products.filter(p => p.itemCodeSource === "structured_sku").map(p => p.url)).size,
    // URL mismatch is informational only. It never changes codeStatus or barcode eligibility.
    visibleLabelMismatchCount: new Set(products.filter(p => p.urlCodeMismatch).map(p => p.url)).size,
    urlCodeMismatchProductCount: products.filter(p => p.urlCodeMismatch).length,
    urlCodeMismatchCount: new Set(products.filter(p => p.urlCodeMismatch).map(p => p.url)).size,
    missingCodeCount: new Set(products.filter(p => !/^\d{13}$/.test(p.itemCode || "")).map(p => p.url)).size,
    invalidCheckDigitCount: new Set(products.filter(p => p.itemCode && !hasValidEan13CheckDigit(p.itemCode)).map(p => p.url)).size,
    ambiguousVisibleLabelCount: new Set(products.filter(p => p.itemCodeSource === "ambiguous_visible_labels").map(p => p.url)).size,
    imageMatchedToVisibleCodeCount: new Set(products.filter(p => p.imageStatus === "matched_visible_code").map(p => p.url)).size,
    variantImageMismatchBlockedCount: new Set(products.filter(p => p.imageStatus === "blocked_variant_image_mismatch").map(p => p.url)).size,
    fetchFailed: failed.length,
    noProductData: noProductData.length,
    failed,
    noProductDataUrls: noProductData,
    note: "The single 13-digit 品番 visibly displayed on the official product page is the only accepted barcode source. URL-slug differences are diagnostic only and do not block barcode generation. Missing, ambiguous, non-13-digit, non-visible-label, or invalid EAN-13 codes remain blocked.",
    variantAudit,
    products,
  };
  await writeFile("catalog.json", JSON.stringify(output, null, 2) + "\n", "utf8");
  if(collectSizes)await writeFile("storage-size-observed.tmp.json",JSON.stringify([...observedSizes])+"\n","utf8");
  console.log(`Wrote catalog.json: ${products.length} products from ${selected.length} URLs.`);
}

}
