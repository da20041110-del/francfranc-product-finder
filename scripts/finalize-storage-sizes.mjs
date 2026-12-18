import {readFile,writeFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {buildSizeCatalog,validPos} from "./storage-size-core.mjs";
const catalog=JSON.parse(await readFile("catalog.json","utf8"));
const observed=new Map(JSON.parse(await readFile("storage-size-observed.tmp.json","utf8")));
let previous={};
try{previous=JSON.parse(await readFile("storage-sizes.json","utf8"));}catch(e){if(e.code!=="ENOENT")throw e;}
const data=buildSizeCatalog(catalog,observed,previous);
assert(data.targetCount>0);
assert.equal(new Set(data.rows.map(r=>r.pos)).size,data.targetCount);
for(const r of [...data.rows,...data.historicalRows]){
 assert(validPos(r.pos));
 assert(r.storageVolumeLiters===null||(Number.isFinite(r.storageVolumeLiters)&&r.storageVolumeLiters>0));
 assert(["current","previous","unknown"].includes(r.freshness));
}
assert.equal(data.rows.length,new Set(catalog.products.filter(p=>p.listingStatus!=="previously_verified"&&p.verifiedCode===true&&p.itemCodeSource==="visible_label"&&validPos(p.itemCode)).map(p=>p.itemCode)).size);
await writeFile("storage-sizes.json",JSON.stringify(data)+"\n","utf8");
console.log("SIZE_CATALOG "+JSON.stringify({...data,rows:undefined,historicalRows:undefined}));
