// Price-only, same-response observations. Never discover a POS or alter its
// identity from variant metadata. Verified historic visible POS remains required.
import {getJsonLdProducts,exactOfferPrice} from './build-catalog.mjs';
const ORIGIN='https://francfranc.com';
const codeOK=s=>typeof s==='string'&&/^\d{13}$/.test(s)&&[...s].reduce((n,d,i)=>n+Number(d)*(i%2?3:1),0)%10===0;
const priceOK=s=>typeof s==='string'&&/^[1-9]\d{0,6}$/.test(s);
const pageOK=u=>typeof u==='string'&&/^https:\/\/francfranc\.com\/products\/[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(u);
const verified=(p,features)=>{try{return p&&codeOK(p.itemCode)&&p.verifiedCode===true&&p.codeStatus==='normal'&&
 p.itemCodeSource==='visible_label'&&p.visibleCodeCandidates?.length===1&&p.visibleCodeCandidates[0]===p.itemCode&&
 p.listingStatus!=='previously_verified'&&p.currency==='JPY'&&p.imageStatus==='matched_visible_code'&&
 typeof p.image==='string'&&p.image.startsWith(ORIGIN+'/cdn/shop/')&&Object.hasOwn(features.features,p.image)&&
 new RegExp('(?:^|[^0-9])'+p.itemCode+'(?:[^0-9]|$)').test(new URL(p.image).pathname); }catch{return false}};
function variantId(p,page){
 if(!pageOK(page)||p?.variantAuditVerified!==true||p.sourceProductUrl!==page||typeof p.url!=='string')return null;
 const prefix=page+'?variant=';
 return p.url.startsWith(prefix)&&/^\d{5,20}$/.test(p.url.slice(prefix.length))?p.url.slice(prefix.length):null;
}
function exactNodeImage(n){
 const value=Array.isArray(n.image)?n.image.length===1?n.image[0]:null:n.image;
 return typeof value==='string'?value:value?.url||value?.contentUrl;
}
// Rechecked against the exact baseline during publication. A structured offer
// must identify the previously verified variant URL as well as its SKU, title,
// picture, currency and numeric sale price; no range or aggregate is accepted.
export function validateVariantOffer(record,byCode,features){
 const p=byCode.get(record?.pos);
 return !!(p&&verified(p,features)&&variantId(p,record.pageUrl)&&record.sku===p.itemCode&&
  record.offerType==='Offer'&&record.offerUrl===p.url&&record.nodeUrl===p.url&&
  record.title===p.title&&record.image===p.image&&record.currency==='JPY'&&priceOK(record.price));
}
export function exactVariantOffers(page,html,byCode,features,checkedAt){
 if(!pageOK(page)||typeof html!=='string')return [];
 const nodes=getJsonLdProducts(html);
 if(nodes.length>100)return [];
 const counts=new Map();
 for(const n of nodes)if(typeof n?.sku==='string')counts.set(n.sku,(counts.get(n.sku)||0)+1);
 const out=[];
 for(const n of nodes){
  if(counts.get(n.sku)!==1)continue;
  const o=Array.isArray(n.offers)?n.offers.length===1?n.offers[0]:null:n.offers;
  if(!o||typeof o.price!=='number'&&typeof o.price!=='string')continue;
  const row={pos:n.sku,sku:n.sku,pageUrl:page,offerUrl:o.url,nodeUrl:n.url??o.url,offerType:o['@type'],
   title:n.name,image:exactNodeImage(n),price:String(o.price),currency:o.priceCurrency,checkedAt};
  if(validateVariantOffer(row,byCode,features))out.push(row);
 }
 return out;
}
// Inline price arrays are for measurement ONLY. They may encode minor units,
// omit currency, or contain unrelated products. Use an exact visible-SKU
// JPY offer as an anchor before counting candidates, never publishing them.
function variantArrays(html){
 const out=[];
 for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)){
  const text=match[1];
  for(const m of text.matchAll(/"variants"\s*:\s*\[/g)){
   if(out.length>=16)return [];
   const start=m.index+m[0].length-1;
   let depth=0,quoted=false,escaped=false,end=-1;
   for(let i=start;i<Math.min(text.length,start+500000);i++){
    const ch=text[i];
    if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;continue;}
    if(ch==='"')quoted=true;
    else if(ch==='[')depth++;
    else if(ch===']'&&--depth===0){end=i+1;break;}
   }
   if(end<0)continue;
   try{const a=JSON.parse(text.slice(start,end));if(Array.isArray(a)&&a.length<=100)out.push(a);}catch{}
  }
 }
 return out;
}
export function shadowVariantOffers(page,html,rows,byCode,features){
 if(!pageOK(page)||rows.length!==1)return [];
 const [anchor]=rows;
 if(!codeOK(anchor?.itemCode)||anchor.visibleCodeCandidates?.length!==1||
  anchor.visibleCodeCandidates[0]!==anchor.itemCode||anchor.verifiedCode!==true||
  !exactOfferPrice(html,anchor))return [];
 const found=new Map(),conflicts=new Set();
 for(const a of variantArrays(html)){
  const anchors=a.filter(v=>v?.sku===anchor.itemCode);
  if(anchors.length!==1||!Number.isSafeInteger(anchors[0].price))continue;
  const unit=anchors[0].price/Number(anchor.price);
  if(unit!==1&&unit!==100)continue;
  const counts=new Map();
  for(const v of a)if(typeof v?.sku==='string')counts.set(v.sku,(counts.get(v.sku)||0)+1);
  for(const v of a){
   const p=byCode.get(v?.sku),id=String(v?.id??'');
   if(v?.sku===anchor.itemCode||counts.get(v?.sku)!==1||!verified(p,features)||!/^\d{5,20}$/.test(id)||
    !Number.isSafeInteger(v.price))continue;
   const expected=variantId(p,page);
   if(expected!==id&&p.url!==ORIGIN+'/products/'+p.itemCode)continue;
   const yen=String(v.price/unit);
   if(!priceOK(yen))continue;
   const record={pos:p.itemCode,pageUrl:page,variantId:id,price:yen,unit,anchorPos:anchor.itemCode};
   const before=found.get(p.itemCode);
   if(before&&(before.price!==yen||before.variantId!==id))conflicts.add(p.itemCode);
   else found.set(p.itemCode,record);
  }
 }
 return [...found.values()].filter(x=>!conflicts.has(x.pos));
}
