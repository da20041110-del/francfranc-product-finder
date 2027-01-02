// DIAGNOSTIC ONLY: price-only confirmation of a previously verified canonical
// POS. The returned observation is used only to count candidates, never published.
import {getJsonLdProducts,exactOfferPrice} from './build-catalog.mjs';
import {verifiedRecord} from './stage-verified-catalog-additions.mjs';
const site='https://francfranc.com';
const priceOK=s=>typeof s==='string'&&/^[1-9]\d{0,6}$/.test(s);
const canonical=p=>site+'/products/'+p.itemCode;
const titleKey=s=>typeof s==='string'?s.normalize('NFKC')
 .replace(/^\s*(?:【(?:SALE|セール|期間限定セール|EC限定セール)】|\[(?:SALE|セール|期間限定セール|EC限定セール)\])\s*/iu,'')
 .replace(/\s+/gu,'').toLowerCase():'';
function explicitImage(p) {
 try {
  const u=new URL(p.image);
  return u.origin===site&&!u.username&&!u.password&&!u.hash&&
   /^\/cdn\/shop\/(?:files|products)\//.test(u.pathname)&&
   new RegExp('(?:^|[^0-9])'+p.itemCode+'(?:[^0-9]|$)').test(u.pathname);
 } catch {return false}
}
function baselineOK(p,features){
 return p&&p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&p.codeStatus==='normal'&&
  p.visibleCodeCandidates?.length===1&&p.visibleCodeCandidates[0]===p.itemCode&&
  p.url===canonical(p)&&!p.urlCodeMismatch&&p.listingStatus!=='previously_verified'&&
  p.imageStatus==='matched_visible_code'&&p.currency==='JPY'&&priceOK(p.price)&&
  explicitImage(p)&&Object.hasOwn(features.features,p.image);
}
export function validatePriceOnly(record,old,features,after,before){
 const p=record?.product;
 if(!p||!baselineOK(old,features)||old.itemCode!==p.itemCode||
  !verifiedRecord(p,after,before)||p.visibleCodeCandidates?.length!==1||
  p.visibleCodeCandidates[0]!==p.itemCode||p.url!==canonical(p)||
  !explicitImage(p)||!priceOK(p.price)||!titleKey(old.title)||
  titleKey(old.title)!==titleKey(p.title))return false;
 // New/changed image is allowed only when independently labelled with the exact
 // same POS; retain the historical image and vector. No image evidence for a
 // different POS, no arbitrary title change, no estimate or aggregate offer.
 return record.sku===p.itemCode&&record.offerType==='Offer'&&
  record.offerUrl===p.url&&(record.nodeUrl===null||record.nodeUrl===p.url)&&record.currency==='JPY'&&record.price===p.price&&
  (old.title!==p.title||old.image!==p.image);
}
export function priceOnlyOffer(html,p,old,features,after,before){
 if(!exactOfferPrice(html,p))return null;
 const nodes=getJsonLdProducts(html);
 const n=nodes[0],o=Array.isArray(n?.offers)?n.offers[0]:n?.offers;
 if(nodes.length!==1||n?.sku!==p.itemCode||!o)return null;
 const record={product:structuredClone(p),sku:n.sku,offerType:o['@type'],
  offerUrl:o.url,nodeUrl:n.url??null,currency:o.priceCurrency,price:String(o.price)};
 return validatePriceOnly(record,old,features,after,before)?record:null;
}
