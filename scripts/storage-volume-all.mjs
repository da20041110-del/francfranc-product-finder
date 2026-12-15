import {readFile,writeFile,mkdir} from "node:fs/promises";
import assert from "node:assert/strict";
import {extractSpec,storageRecord,validPos,dimensions} from "./storage-volume-pilot.mjs";

const norm=s=>String(s??"").normalize("NFKC").trim();
function evaluate(row){
 const raw=norm(row.sizeText),title=norm(row.title),mat=norm(row.material);
 const inlinePackage=raw.match(/(?:梱包|パッケージ)(?:サイズ)?\s*:\s*(W\s*(?:約)?\d+(?:\.\d+)?\s*(?:mm|cm)?\s*[×xX]\s*D\s*(?:約)?\d+(?:\.\d+)?\s*(?:mm|cm)?\s*[×xX]\s*H\s*(?:約)?\d+(?:\.\d+)?\s*(?:mm|cm))/i);
 let r=storageRecord({...row,packageText:row.packageText||inlinePackage?.[1]||null});
 if(["official_package_dimensions","official_folded_dimensions"].includes(r.method))return {...r,originalPackageText:row.packageText||null};
 const head=raw.split(/[\n、]/)[0].trim();
 const firstIsMain=/^(?:(?:バッグ|本体|拡張前)\s*:\s*)?(?:約\s*)?W\s*(?:約\s*)?\d/i.test(head);
 // Never use a charm or inner pouch in place of the main item.
 const clear=firstIsMain&&dimensions(head).length===1&&!/(?:ポーチ|チャーム|パーツ|トレー|ボトル|スティック)\s*:/i.test(head);
 if(!clear)r={...r,productDims:null,storageVolumeLiters:null,storageDimensionsMm:null,method:"unknown",confidence:"unknown"};
 const flat=raw.match(/^W\s*(?:約\s*)?(\d+(?:\.\d+)?)\s*[×xX]\s*D\s*(?:約\s*)?(\d+(?:\.\d+)?)\s*(mm|cm)\s*$/i);
 // Provisional thickness model, not official dimensions or a measured value.
 const towel=/タオル/.test(title)&&!/ホルダー|ハンガー|ラック|ケース/.test(title);
 const cover=/クッションカバー/.test(title)&&!/セット/.test(title);
 const softBag=/バッグ|トート/.test(title)&&/ポリエステル|ナイロン|綿|コットン/.test(mat)&&!/キャリーケース|ハード|保冷|合成皮革|ポリウレタン|芯材/.test(title+" "+mat);
 if(flat&&(towel||cover)){
  const scale=flat[3].toLowerCase()==="cm"?10:1,w=Number(flat[1])*scale,d=Number(flat[2])*scale,h=towel?4:2;
  if(w>0&&d>0&&w<=10000&&d<=10000)return {...r,storageDimensionsMm:{widthMm:w,depthMm:d,heightMm:h},storageVolumeLiters:w*d*h/1e6,method:"estimated_flat_textile_thickness",confidence:"estimated",assumption:"Unmeasured flat thickness "+h+" mm; folding conserves approximate volume"};
 }
 if(clear&&softBag&&r.productDims){
  const d={...r.productDims,depthMm:Math.min(r.productDims.depthMm,30)};
  return {...r,storageDimensionsMm:d,storageVolumeLiters:d.widthMm*d.depthMm*d.heightMm/1e6,method:"estimated_folded_thickness",confidence:"estimated",assumption:"Provisional 30 mm folded depth; not measured"};
 }
 return r;
}
const fixture={pos:"1106010029150",sourceUrl:"https://francfranc.com/products/1106010029150",title:"バッグ",material:"ポリエステル"};
assert.equal(evaluate({...fixture,sizeText:"チャーム:W80×D40×H65mm、エコバッグ:W260×D110×H450mm"}).storageVolumeLiters,null);
assert.equal(evaluate({...fixture,sizeText:"バッグ:約W350×H340mm ポーチ:約W138×D100×H35mm"}).storageVolumeLiters,null);
assert.equal(evaluate({...fixture,sizeText:"パッケージ:W99×D59×H270mm ボトル:W90×D35×H90mm"}).method,"official_package_dimensions");
assert.equal(evaluate({...fixture,title:"フェイスタオル",sizeText:"W340×D800mm"}).storageVolumeLiters,1.088);
assert.equal(evaluate({...fixture,title:"クッションカバー",sizeText:"W450×D450mm"}).confidence,"estimated");
assert.equal(evaluate({...fixture,sizeText:"W535×D195×H350mm"}).storageVolumeLiters,5.6175);
if(process.argv.includes("--self-test")){console.log("Full collection safety assertions passed");process.exit(0);}

const catalog=JSON.parse(await readFile("catalog.json","utf8"));
const targets=new Map(),duplicates=new Set();
for(const p of catalog.products||[]){
 if(!validPos(p.itemCode)||p.verifiedCode!==true||p.itemCodeSource!=="visible_label")continue;
 let u;try{u=new URL(p.url)}catch{continue}
 if(u.origin!=="https://francfranc.com"||!u.pathname.startsWith("/products/"))continue;
 const row={pos:p.itemCode,title:p.title,sourceUrl:u.href};
 if(targets.has(row.pos)&&targets.get(row.pos).sourceUrl!==row.sourceUrl){duplicates.add(row.pos);continue;}
 targets.set(row.pos,row);
}
for(const pos of duplicates)targets.delete(pos);
const list=[...targets.values()],results=[];
let cursor=0,stop="",errors=0;
const deadline=Date.now()+155*60*1000;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await mkdir("test",{recursive:true});
async function report(){
 const counts={};for(const r of results)counts[r.status]=(counts[r.status]||0)+1;
 const data={version:1,generatedAt:new Date().toISOString(),catalogGeneratedAt:catalog.generatedAt,catalogRows:catalog.products.length,targetCount:list.length,ambiguousPos:[...duplicates],attempted:results.length,remaining:list.length-results.length,stopReason:stop||null,counts,rows:results.slice().sort((a,b)=>a.pos.localeCompare(b.pos))};
 await writeFile("test/storage-volume-all.json",JSON.stringify(data,null,2)+"\n");
 console.log("SIZE_COLLECTION "+JSON.stringify({...data,rows:undefined,ambiguousPos:duplicates.size}));
}
async function worker(){
 while(!stop&&cursor<list.length){
  if(Date.now()>deadline){stop="time_budget";break;}
  const row=list[cursor++];
  try{
   const response=await fetch(row.sourceUrl,{redirect:"error",signal:AbortSignal.timeout(15000),headers:{accept:"text/html","user-agent":"FrancfrancProductFinder/0.1 (size-data pilot)"}});
   if(!response.ok){
    results.push({...row,status:"http_"+response.status});
    if([403,429].includes(response.status))stop="site_access_or_rate_limit";
    if(response.status>=500&&++errors>=10)stop="repeated_server_errors";
   }else{
    const spec=extractSpec(await response.text(),row.pos);
    if(!spec)results.push({...row,status:"unconfirmed_pos_or_specs"});
    else if(!spec.sizeText&&!spec.packageText)results.push({...row,...spec,status:"size_missing"});
    else{
     const record=evaluate({...row,...spec,checkedAt:new Date().toISOString(),sourceType:"live_page_verified_pos"});
     results.push({...record,status:record.storageVolumeLiters===null?"size_unparsed":"calculated"});
    }
   }
  }catch(e){results.push({...row,status:"fetch_error",reason:String(e.message)});if(++errors>=10)stop="repeated_fetch_errors";}
  if(results.length%100===0)console.log("Progress "+results.length+"/"+list.length);
  await sleep(1500);
 }
}
await Promise.all(Array.from({length:3},worker));
await report();
if(stop||!list.length||results.length!==list.length)process.exitCode=1;
