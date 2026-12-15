import fs from 'node:fs';
const read = f => JSON.parse(fs.readFileSync(f)).products;
const current = new Set(read("baseline.json").map(p => p.itemCode));
const lost = read("old.json").filter(p => p.verifiedCode && !current.has(p.itemCode));
const urls = new Set(lost.flatMap(p => [p.url, "https://francfranc.com/products/"+p.itemCode]));
const fetchPage = global.fetch;
global.fetch = async (url, options) => {
  const response = await fetchPage(url, options);
  if ([403,429].includes(response.status)) {
    console.error("Stop on access restriction",response.status);
    process.exit(2);
  }
  if (urls.has(url) && response.ok && response.url === url) {
    fs.writeFileSync("page-"+url.split("/").pop(), await response.clone().text());
  }
  return response;
};
