import fs from "node:fs";
import assert from "node:assert/strict";
import {validPos} from "./scripts/storage-size-core.mjs";
const read=f=>JSON.parse(fs.readFileSync(f+".json"));
const c=read("catalog"), f=read("image-features"), s=read("storage-sizes"), base=read("baseline"), old=read("old");
const verified=p=>p.verifiedCode===true&&p.itemCodeSource==="visible_label"&&validPos(p.itemCode);
const codes=products=>new Set(products.map(p=>p.itemCode));
const now=codes(c.products), before=codes(base.products), safe=codes(c.products.filter(verified));
const lost=old.products.filter(p=>verified(p)&&!before.has(p.itemCode));
const count=fn=>s.rows.filter(fn).length;
console.log("TOTALS",JSON.stringify({total:c.products.length,unique:now.size,verified:safe.size,images:c.products.filter(p=>p.image).length,vectors:Object.keys(f.features).length,missing:base.products.filter(p=>verified(p)&&!now.has(p.itemCode)).length,added:c.products.filter(p=>!before.has(p.itemCode)).length,returned:lost.filter(p=>now.has(p.itemCode)).map(p=>p.itemCode)}));
console.log("SIZES",JSON.stringify({target:s.rows.length,current:count(r=>r.freshness==="current"),sizeText:count(r=>!!r.sizeText),volume:count(r=>r.storageVolumeLiters!=null),noVolume:count(r=>r.storageVolumeLiters==null),methods:Object.fromEntries([...new Set(s.rows.map(r=>r.method||"unknown"))].map(m=>[m,count(r=>(r.method||"unknown")===m)]))}));
assert.equal(s.catalogGeneratedAt,c.generatedAt);
assert.equal(f.catalogGeneratedAt,c.generatedAt);
assert.deepEqual(new Set(s.rows.map(r=>r.pos)),safe);
assert.equal(now.size,c.products.length);
assert.equal(f.dimension,512);
assert.deepEqual(new Set(Object.keys(f.features)),new Set(c.products.map(p=>p.image).filter(Boolean)));
for(const v of Object.values(f.features)){
 const b=Buffer.from(v,"base64"); assert(b.length===512&&b.toString("base64")===v&&b.some(x=>x));
}
for(const p of lost)if(now.has(p.itemCode)){
 const r=c.products.find(q=>q.itemCode===p.itemCode);
 console.log("RETURNED",p.itemCode,verified(r),r.imageStatus,r.image===p.image,r.title===p.title);
 assert(verified(r)&&r.imageStatus==="matched_visible_code"&&f.features[r.image]);
}
assert.equal(c.fetchFailed,0);
assert.equal(c.noProductData,0);
console.log("CROSS CHECK OK");
