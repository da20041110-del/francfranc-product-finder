import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";

const clean=s=>String(s??"").normalize("NFKC").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").trim();
export function validPos(pos){
 return /^\d{13}$/.test(pos)&&((10-[...pos.slice(0,12)].reduce((n,c,i)=>n+Number(c)*(i%2?3:1),0)%10)%10)===Number(pos[12]);
}
export function dimensions(text){
 const s=clean(text);
 const pattern=/W\s*約?\s*(\d+(?:\.\d+)?)\s*(mm|cm)?\s*[×xX*]\s*D\s*約?\s*(\d+(?:\.\d+)?)\s*(mm|cm)?\s*[×xX*]\s*H\s*約?\s*(\d+(?:\.\d+)?)\s*(mm|cm)/gi;
 return [...s.matchAll(pattern)].map(m=>{
  const vals=[1,3,5].map(i=>Number(m[i])*((m[i+1]||m[6]).toLowerCase()==="cm"?10:1));
  return vals.every(v=>Number.isFinite(v)&&v>0&&v<=10000)?{widthMm:vals[0],depthMm:vals[1],heightMm:vals[2]}:null;
 }).filter(Boolean);
}
export const liters=d=>d?d.widthMm*d.depthMm*d.heightMm/1e6:null;
function single(text){const ds=dimensions(text);return ds.length===1?ds[0]:null;}
export function storageRecord(row){
 if(!validPos(row.pos))throw Error("Invalid POS");
 const url=new URL(row.sourceUrl);
 if(url.origin!=="https://francfranc.com"||!url.pathname.startsWith("/products/"))throw Error("Invalid source");
 const raw=clean(row.sizeText);
 const storage=raw.match(/(?:収納時|折りたたみ時|折り畳み時)の?サイズ\s*[:：]?\s*([^、\n]+)/);
 const storageDims=storage?single(storage[1]):null;
 const packageDims=single(row.packageText);
 // Only the leading main-size clause, never inner parts or an expanded size.
 const leading=raw.split(/[\n、]/)[0];
 const productDims=single(leading);
 let used=null,method="unknown",confidence="unknown";
 if(packageDims){used=packageDims;method="official_package_dimensions";confidence="published";}
 else if(storageDims){used=storageDims;method="official_folded_dimensions";confidence="published";}
 else if(productDims&&Number.isFinite(row.estimatedFoldedDepthMm)&&row.estimatedFoldedDepthMm>0&&row.estimatedFoldedDepthMm<=productDims.depthMm){
  used={...productDims,depthMm:row.estimatedFoldedDepthMm};method="estimated_folded_thickness";confidence="estimated";
 }else if(productDims){used=productDims;method="official_product_bounding_box";confidence="approximate";}
 return {...row,productDims,packageDims,storageDims,storageVolumeLiters:liters(used),storageDimensionsMm:used,method,confidence};
}
function plain(s){return clean(s.replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]*>/g," ")).replace(/[ \t]+/g," ");}
export function extractSpec(html,expectedPos){
 const body=html.replace(/<script\b[\s\S]*?<\/script>/gi,"").replace(/<style\b[\s\S]*?<\/style>/gi,"");
 const codes=[...new Set([...plain(body).matchAll(/品番\s*[:：|]?\s*(\d{13})/g)].map(m=>m[1]))];
 if(codes.length!==1||codes[0]!==expectedPos||!validPos(expectedPos))return null;
 const fields=new Map();
 for(const m of body.matchAll(/<tr\b[^>]*>\s*<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi)){
  const key=plain(m[1]),value=plain(m[2]);
  if(!["サイズ","梱包サイズ","素材"].includes(key))continue;
  if(fields.has(key)&&fields.get(key)!==value)return null;
  fields.set(key,value);
 }
 return {sizeText:fields.get("サイズ")||null,packageText:fields.get("梱包サイズ")||null,material:fields.get("素材")||null};
}
if(import.meta.url===pathToFileURL(process.argv[1]||"").href){
const sample=JSON.parse(await readFile("test/storage-volume-seed.json","utf8"));
const rows=sample.rows.map(storageRecord);
assert.equal(rows.length,6);
assert.equal(new Set(rows.map(r=>r.pos)).size,6);
assert.equal(rows[0].storageVolumeLiters,5.6175);
assert.equal(rows[1].storageVolumeLiters,4.815);
assert.equal(rows[2].storageVolumeLiters,1.6875);
assert.equal(rows[3].storageVolumeLiters,0.896);
assert.equal(rows[4].storageVolumeLiters,2.394);
assert.equal(rows[5].storageVolumeLiters,0.468);
assert.equal(dimensions("W10×D20×H30cm")[0].heightMm,300);
assert.equal(dimensions("W10×H20cm").length,0);
assert.equal(dimensions("W10×D3～10×H20cm").length,0);
const fixture='<table><tr><th>サイズ</th><td>W10×D20×H30mm</td></tr><tr><th>品番</th><td>1106010029150</td></tr></table>';
assert.equal(extractSpec(fixture,"1106010029150").sizeText,"W10×D20×H30mm");
assert.equal(extractSpec(fixture,"1106010029174"),null);
assert.equal(extractSpec(fixture+"<div>品番 1106010029174</div>","1106010029150"),null);
assert.equal(storageRecord({...sample.rows[0],sizeText:"W20×H40cm"}).storageVolumeLiters,null);
assert.equal(storageRecord({...sample.rows[0],packageText:"W10×D20×H30cm"}).storageVolumeLiters,6);
await writeFile("test/storage-volume-pilot.json",JSON.stringify({version:1,scope:sample.scope,rows},null,2)+"\n");
console.log("Storage volume pilot assertions passed; six sample records:",rows.map(r=>({pos:r.pos,liters:r.storageVolumeLiters,method:r.method})));

}
