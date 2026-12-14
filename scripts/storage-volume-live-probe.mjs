import {readFile,writeFile} from "node:fs/promises";
import {extractSpec,storageRecord} from "./storage-volume-pilot.mjs";

// Small, read-only probe. Never writes the production catalog or follows external redirects.
const {rows}=JSON.parse(await readFile("test/storage-volume-seed.json","utf8"));
const results=[];
for(const row of rows.slice(0,6)){
 try{
  const url=new URL(row.sourceUrl);
  if(url.origin!=="https://francfranc.com"||!url.pathname.startsWith("/products/"))throw Error("Unexpected URL");
  const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{accept:"text/html","user-agent":"FrancfrancProductFinder/0.1 (size-data pilot)"}});
  if(!res.ok){results.push({pos:row.pos,status:"http_"+res.status});if(res.status===429||res.status===403)break;}
  else{
   const spec=extractSpec(await res.text(),row.pos);
   if(!spec||!spec.sizeText)results.push({pos:row.pos,status:"unconfirmed"});
   else{
    const record=storageRecord({...row,...spec,sourceType:"live_page_verified_pos",checkedAt:new Date().toISOString()});
    results.push({...record,status:record.storageVolumeLiters===null?"size_unparsed":"calculated"});
   }
  }
 }catch(e){results.push({pos:row.pos,status:"fetch_error",reason:String(e.message)});}
 await new Promise(r=>setTimeout(r,1500));
}
const report={version:1,scope:"Read-only sample; estimates are not measured storage volumes",planned:Math.min(rows.length,6),attempted:results.length,calculated:results.filter(r=>r.status==="calculated").length,rows:results};
await writeFile("test/storage-volume-live.json",JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify({planned:report.planned,attempted:report.attempted,calculated:report.calculated,rows:results.map(r=>({pos:r.pos,status:r.status,method:r.method,liters:r.storageVolumeLiters}))},null,2));
if(report.calculated!==report.planned)process.exitCode=1;
