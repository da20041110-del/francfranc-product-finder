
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

// Conservative fallback for previously unparsed official dimensions.
const axisName=Object.freeze({W:"W",幅:"W",D:"D",奥行:"D",奥行き:"D",H:"H",高さ:"H",L:"L",長さ:"L","φ":"R","ø":"R",直径:"R"});
const axisToken="(?:奥行き?|高さ|長さ|直径|幅|[WDHLφø])";
const measureToken="(?:約\\s*)?"+axisToken+"\\s*[:：]?\\s*(?:約\\s*)?\\d+(?:\\.\\d+)?\\s*(?:mm|cm)?";
const cross="\\s*[×x*]\\s*";
const measurePrefix=new RegExp("^("+measureToken+"(?:"+cross+measureToken+"){1,2})(?=$|[\\s、,。・;()])","i");
const measurePart=new RegExp("^(?:約\\s*)?("+axisToken+")\\s*[:：]?\\s*(?:約\\s*)?(\\d+(?:\\.\\d+)?)\\s*(mm|cm)?$","i");
const secondary=/\s*\(\s*(?:SH|FH|AH)\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:mm|cm)?\s*\)/gi;
function exactStoragePrefix(text,{round=false,longAxis=false}={}){
 const prepared=clean(text).replace(secondary,"").replace(/\(掛けた時\)(?=mm|cm)/gi,"");
 const m=prepared.match(measurePrefix);
 if(!m)return null;
 const segments=m[1].split(/[×x*]/i).map(t=>t.trim().match(measurePart));
 if(segments.some(x=>!x))return null;
 const tail=prepared.slice(m[0].length).trim();
 // Do not take part of a range or of a longer chain of dimensions.
 if(/^[×x*~–−-]/i.test(tail)||/^\(使用時/.test(tail))return null;
 const trailing=segments.at(-1)[3]?.toLowerCase();
 if(!trailing)return null;
 const explicit=new Set(segments.filter(x=>x[3]).map(x=>x[3].toLowerCase()));
 if(explicit.size>1&&segments.some(x=>!x[3]))return null;
 const vals=new Map();
 for(const [,axis,num,unit] of segments){
  const key=axisName[axis.toLowerCase()]||axisName[axis.toUpperCase()]||axisName[axis];
  // Unicode Greek capital phi is also covered by the case-insensitive regex.
  if(!key||vals.has(key))return null;
  const mm=Number(num)*((unit||trailing).toLowerCase()==="cm"?10:1);
  if(!Number.isFinite(mm)||mm<=0||mm>10000)return null;
  vals.set(key,mm);
 }
 if(round&&vals.size===2&&vals.has("R")&&vals.has("H"))
  return {widthMm:vals.get("R"),depthMm:vals.get("R"),heightMm:vals.get("H"),round:true};
 if(vals.size===3&&vals.has("W")&&vals.has("D")&&(vals.has("H")||(longAxis&&vals.has("L"))))
  return {widthMm:vals.get("W"),depthMm:vals.get("D"),heightMm:vals.get("H")??vals.get("L"),round:false};
 return null;
}
function labeledStorageSizes(text,labels){
 const re=new RegExp("(?:^|[\\s、,;・()])(?:"+labels+")\\s*:\\s*","gi");
 return [...clean(text).matchAll(re)].map(m=>exactStoragePrefix(clean(text).slice(m.index+m[0].length),{longAxis:true}));
}
function uniqueSize(hits){
 if(!hits.length||hits.some(x=>!x))return null;
 const first=hits[0];
 return hits.every(d=>d.widthMm===first.widthMm&&d.depthMm===first.depthMm&&d.heightMm===first.heightMm)?first:null;
}
const packageLabels="外箱|化粧箱|梱包(?:サイズ)?|パッケージ(?:サイズ)?|ボックス(?:サイズ)?|BOX(?:サイズ)?|箱(?:サイズ)?";
const foldedLabels="ボックス時サイズ|ケース収納時(?:の?サイズ)?|収納時(?:の?サイズ)?|折りたたみ時(?:の?サイズ)?|折り畳み時(?:の?サイズ)?|折畳み時(?:サイズ)?|折りたたんだサイズ|折り畳んだサイズ|たたんだサイズ|畳んだサイズ|折り(?:畳|たた)んだ際";
function recoverUnparsed(row){
 const raw=clean(row.sizeText),title=clean(row.title);
 const inline=labeledStorageSizes(raw,packageLabels);
 const packageRaw=clean(row.packageText);
 if(packageRaw){
  const separate=packageRaw.match(/^(?:梱包(?:サイズ)?|外箱|箱|パッケージ(?:サイズ)?)\s*:\s*/i);
  inline.unshift(exactStoragePrefix(separate?packageRaw.slice(separate[0].length):packageRaw,{longAxis:true}));
 }
 if(inline.length){
  const d=uniqueSize(inline);
  return d?{d,kind:"packageDims",method:"official_package_dimensions",confidence:"published"}:null;
 }
 const folded=labeledStorageSizes(raw,foldedLabels);
 if(folded.length){
  // An explicit larger packed measurement must not be silently ignored.
  if(/(?:外袋|持ち手)\S{0,12}含む\s*:\s*[WDHL]\d/i.test(raw))return null;
  const d=uniqueSize(folded);
  return d?{d,kind:"storageDims",method:"official_folded_dimensions",confidence:"published"}:null;
 }
 // Without explicit packaging, do not treat a component of a set or an opened umbrella as the stored item.
 if(/セット|[2-9][点個枚]組|傘|アンブレラ|カバー|カーテン|エコバッグ|トート/.test(title))return null;
 const leading=raw.split(/[、\n]/)[0];
 const direct=leading.replace(/^(?:本体|商品(?:サイズ)?|外形(?:寸法)?|外寸(?:サイズ)?)\s*:\s*/,"");
 const d=exactStoragePrefix(direct,{round:true});
 if(!d)return null;
 return {d,kind:"productDims",method:d.round?"official_round_bounding_box":"official_product_bounding_box",confidence:"approximate"};
}
const norm=s=>String(s??"").normalize("NFKC").trim();
export function evaluate(row){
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
 if(r.storageVolumeLiters===null){
  const recovered=recoverUnparsed(row);
  if(recovered){
   const {round,...d}=recovered.d;
   return {...r,[recovered.kind]:d,storageDimensionsMm:d,storageVolumeLiters:liters(d),
    method:recovered.method,confidence:recovered.confidence};
  }
 }
 return r;
}

export function captureSize(rows,product,html){
 if(!product?.verifiedCode||product.itemCodeSource!=="visible_label"||!validPos(product.itemCode))return;
 const pos=product.itemCode;
 try{
  const spec=extractSpec(html,pos);
  if(!spec||(!spec.sizeText&&!spec.packageText))return;
  const r=evaluate({pos,title:product.title,sourceUrl:product.url,...spec,checkedAt:product.checkedAt,sourceType:"live_page_verified_pos"});
  // A conflicting duplicate must not silently overwrite an already observed size.
  if(rows.has(pos)){
   const prev=rows.get(pos);
   if(!prev||prev.sizeText!==r.sizeText||prev.packageText!==r.packageText||prev.material!==r.material){rows.set(pos,null);return;}
  }
  // V8 can retain the entire stripped HTML through a short sliced material
  // or size string. Copy only the final record across the page lifetime.
  rows.set(pos,structuredClone(r));
 }catch{ /* Size parsing must never affect the primary catalog. */ }
}
export function buildSizeCatalog(catalog,observed,previous={}){
 const old=new Map([...(previous.rows||[]),...(previous.historicalRows||[])].filter(r=>validPos(r.pos)&&r.sourceType==="live_page_verified_pos").map(r=>[r.pos,r]));
 const rows=[],historicalRows=[],seen=new Set();
 for(const p of catalog.products||[]){
  const pos=p.itemCode;
  if(!p.verifiedCode||p.itemCodeSource!=="visible_label"||!validPos(pos)||seen.has(pos))continue;
  seen.add(pos);
  const prior=old.get(pos);
  if(p.listingStatus==="previously_verified"){
   // Archive separately so shelf consumers iterating rows cannot select these.
   if(prior?.sourceUrl===p.url)historicalRows.push({...prior,freshness:"previous"});
   continue;
  }
  const now=observed.get(pos);
  const known=now&&now.sourceUrl===p.url?now:(!observed.has(pos)&&prior?.sourceUrl===p.url?prior:null);
  if(known){
   rows.push({...known,title:p.title,status:known.storageVolumeLiters===null?"size_unparsed":"calculated",freshness:known===now?"current":"previous"});
  }else rows.push({pos,title:p.title,sourceUrl:p.url,status:"unknown",freshness:"unknown",storageVolumeLiters:null,confidence:"unknown"});
 }
 rows.sort((a,b)=>a.pos.localeCompare(b.pos));
 return {version:1,generatedAt:new Date().toISOString(),catalogGeneratedAt:catalog.generatedAt,targetCount:rows.length,calculated:rows.filter(r=>r.status==="calculated").length,observed:rows.filter(r=>r.freshness==="current").length,unknown:rows.filter(r=>r.status==="unknown").length,rows,historicalRows};
}
