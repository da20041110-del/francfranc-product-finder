import {readFile,writeFile} from "node:fs/promises";
import {extractSpec,storageRecord,validPos} from "./storage-volume-pilot.mjs";
const catalog=JSON.parse(await readFile("catalog.json","utf8"));
const groups=[
 ["食器",/マグ|プレート|ボウル|グラス/],
 ["タオル",/タオル/],
 ["クッションカバー",/クッションカバー/],
 ["クッション",/クッション(?!カバー)/],
 ["バッグ",/バッグ|トート/],
 ["フレグランス",/ディフューザー|ルームフレグランス/],
 ["収納・その他",/収納|バスケット|ボックス/],
 ["寝具",/ブランケット|掛け布団|毛布/]
];
const selected=[],seen=new Set(),urls=new Set();
for(const [group,re] of groups){
 let count=0;
 for(const p of catalog.products||[]){
  if(count>=4)break;
  if(!p.verifiedCode||p.itemCodeSource!=="visible_label"||!validPos(p.itemCode)||!re.test(p.title||"")||seen.has(p.itemCode)||urls.has(p.url))continue;
  let u;try{u=new URL(p.url)}catch{continue}
  if(u.origin!=="https://francfranc.com"||!u.pathname.startsWith("/products/"))continue;
  selected.push({group,pos:p.itemCode,title:p.title,sourceUrl:u.href});seen.add(p.itemCode);urls.add(p.url);count++;
 }
}
const results=[];
for(const row of selected){
 try{
  const response=await fetch(row.sourceUrl,{redirect:"error",signal:AbortSignal.timeout(12000),headers:{accept:"text/html","user-agent":"FrancfrancProductFinder/0.1 (size-data pilot)"}});
  if(!response.ok){
   results.push({...row,status:"http_"+response.status});
   if([403,429].includes(response.status))break;
  }else{
   const spec=extractSpec(await response.text(),row.pos);
   if(!spec)results.push({...row,status:"unconfirmed"});
   else if(!spec.sizeText&&!spec.packageText)results.push({...row,...spec,status:"size_missing"});
   else{
    const record=storageRecord({...row,...spec,sourceType:"live_page_verified_pos",checkedAt:new Date().toISOString()});
    results.push({...record,status:record.storageVolumeLiters===null?"size_unparsed":"calculated"});
   }
  }
 }catch(e){results.push({...row,status:"fetch_error",reason:String(e.message)});}
 await new Promise(r=>setTimeout(r,1500));
}
const summary=Object.fromEntries(groups.map(([group])=>[group,{planned:selected.filter(r=>r.group===group).length,attempted:results.filter(r=>r.group===group).length,calculated:results.filter(r=>r.group===group&&r.status==="calculated").length}]));
const report={version:1,scope:"Nonrepresentative category sample; no production changes; no new folding estimates",planned:selected.length,attempted:results.length,calculated:results.filter(r=>r.status==="calculated").length,summary,rows:results};
await writeFile("test/storage-volume-category-probe.json",JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify({...report,rows:results.map(r=>({group:r.group,pos:r.pos,status:r.status,method:r.method,sizeText:r.sizeText,packageText:r.packageText}))},null,2));
if(!selected.length||!report.calculated||results.some(r=>["http_403","http_429"].includes(r.status)))process.exitCode=1;
