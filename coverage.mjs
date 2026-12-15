import fs from "node:fs";
import {buildSizeCatalog,validPos} from "./scripts/storage-size-core.mjs";
const read=f=>JSON.parse(fs.readFileSync(f+".json"));
const fresh=read("catalog"),base=read("baseline"),old=read("old");
const rows=new Map(read("storage-size-observed.tmp"));
const byPOS=new Map(base.products.map(p=>[p.itemCode,p]));
const seen=new Set();
const verified=p=>p.verifiedCode&&p.itemCodeSource==="visible_label"&&validPos(p.itemCode);
const historic=new Map(old.products.filter(p=>verified(p)&&!byPOS.has(p.itemCode)).map(p=>[p.itemCode,p]));
const added=[];
for(const p of fresh.products){
 if(seen.has(p.itemCode))console.log("DUPLICATE",p.itemCode);
 seen.add(p.itemCode);
 const prev=historic.get(p.itemCode);
 if(prev&&verified(p)&&p.title===prev.title&&p.image===prev.image&&p.imageStatus==="matched_visible_code"&&!base.products.some(q=>q.image===p.image||q.url===p.url)){
   added.push(p.itemCode);byPOS.set(p.itemCode,p);
 }
}
console.log("Historical exact with independent URL",JSON.stringify(added));
const missing=base.products.filter(p=>verified(p)&&!seen.has(p.itemCode));
console.log("Not seen before durable merge",missing.length);
for(const [name,products] of [["crawl",fresh.products],["baseline",base.products],["baselinePlus",Array.from(byPOS.values())]]){
 const s=buildSizeCatalog({products},rows);
 const count=fn=>s.rows.filter(fn).length;
 console.log("COVERAGE",name,JSON.stringify({total:products.length,target:s.targetCount,observed:s.observed,sizeText:count(r=>!!r.sizeText),volume:s.calculated,unknown:s.unknown,unparsed:count(r=>r.status==="size_unparsed"),published:count(r=>r.confidence==="published"),approximate:count(r=>r.confidence==="approximate"),estimated:count(r=>r.confidence==="estimated")}));
}
