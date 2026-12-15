import fs from 'node:fs';
const read = f => JSON.parse(fs.readFileSync(f)).products;
const current = new Set(read("baseline.json").map(p => p.itemCode));
const lost = read("old.json").filter(p => p.verifiedCode && !current.has(p.itemCode));
const urls = new Set(lost.flatMap(p => [p.url, "https://francfranc.com/products/"+p.itemCode]));
const fetchPage = global.fetch;
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
let gate = Promise.resolve(), rateLimited = false;
global.fetch = (url, options) => {
  if (!/^(?:https:)?\/\/francfranc\.com\//.test(String(url))) return fetchPage(url,options);
  async function get() {
    await sleep(1350);
    let response = await fetchPage(url,options);
    if (response.status===429 && !rateLimited) {
      rateLimited=true;
      const retry=response.headers.get('retry-after');
      const ms=Number.isFinite(Number(retry))?Number(retry)*1000:Date.parse(retry)-Date.now();
      const delay=Math.max(300000,ms||0);
      console.log("Pausing queue (ms)",delay);
      await response.body?.cancel();
      await sleep(delay);
      response=await fetchPage(url,options);
    }
    if ([403,429].includes(response.status)) {
      console.error("Stop on access restriction",response.status);
      process.exit(2);
    }
    if(response.ok && response.url===url && urls.has(url))
      fs.writeFileSync("page-"+url.split("/").pop(),await response.clone().text());
    return response;
  }
  const result=gate.then(get);
  gate=result.then(()=>{},()=>{});
  return result;
};
