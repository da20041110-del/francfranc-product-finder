import assert from 'node:assert/strict';
import fs from 'node:fs';
import {collect,buildRelease,emptyState} from './catalog-incremental-core.mjs';
import {nextNightRun,nightWindow} from './catalog-incremental-night.mjs';
import {parseProducts,exactOfferPrice} from './build-catalog.mjs';
import {priceOnlyOffer,validatePriceOnly} from './catalog-incremental-price-only.mjs';
const base=JSON.parse(fs.readFileSync('catalog.json')),features=JSON.parse(fs.readFileSync('image-features.json'));
const site='https://francfranc.com',sha='a'.repeat(40),day=86400000,H=3600000;
const oldRows=base.products.filter(p=>p.verifiedCode&&p.itemCodeSource==='visible_label'&&p.currency==='JPY'&&p.codeStatus==='normal'&&p.visibleCodeCandidates?.length===1&&p.visibleCodeCandidates[0]===p.itemCode&&p.imageStatus==='matched_visible_code'&&p.url===site+'/products/'+p.itemCode&&p.listingStatus!=='previously_verified'&&/^[1-9]\d{0,6}$/.test(p.price)&&Object.hasOwn(features.features,p.image)&&!/[<>&"']/u.test(p.title)).slice(0,6);
assert.equal(oldRows.length,6);base.products=oldRows;
const beforeTime=Math.max(Date.parse(base.generatedAt),Date.parse(base.lastVerifiedAdditionAt||base.generatedAt));
const start=nightWindow(beforeTime).start+day+7*60000;
let t=start;const before={...emptyState(),listAt:start-H,urls:Object.fromEntries(oldRows.map(p=>[p.url,start-H]))};
const night=nextNightRun(before,t);
const priceFor=(old,i)=>i===0?(old.price==='999'?'998':'999'):old.price;
function htmlFor(old,i,override={}){
 const title=i===2?old.title+' 別商品':i===0?'【SALE】'+old.title:old.title.replace(/ /g,'　');
 const node={'@type':'Product',name:title,sku:i===3?oldRows[0].itemCode:old.itemCode,url:old.url,offers:{'@type':'Offer',url:i===4?oldRows[0].url:old.url,price:priceFor(old,i),priceCurrency:i===5?'USD':'JPY'}};
 Object.assign(node,override);
 const image=site+'/cdn/shop/files/'+old.itemCode+'_test-new-view.jpg';
 return '<script type="application/ld+json">'+JSON.stringify(node)+'</script><div>品番 | '+old.itemCode+'</div><img src="'+image+'">';
}
let calls=[];
const proof=await collect({state:before,base,features,baseCommit:sha,night,now:()=>t,
 request:async url=>{calls.push(url);t+=10;const i=oldRows.findIndex(p=>p.url===url);assert(i>=0);return{status:200,text:htmlFor(oldRows[i],i)}},
 parse:(url,html)=>parseProducts(url,html).map(p=>({...p,checkedAt:new Date(t).toISOString()})),
 priceEvidence:exactOfferPrice,size:()=>{},extract:()=>{throw Error('unexpected image access')}});
assert.equal(calls.length,6);assert.equal(proof.report.requests,6);
assert.equal(proof.priceChecks.length,0);assert.equal(proof.prices.length,0);
assert.equal(proof.report.shadowPriceOnlyCandidates,2);assert.equal(proof.report.shadowPriceOnlyErrors,0);assert.equal(proof.report.shadowPriceOnlyChanged,1);
assert.equal(proof.report.shadowPriceOnlyTitle,2);assert.equal(proof.report.shadowPriceOnlyImage,2);
assert(!('priceOnlyOffers' in proof));
assert.equal(proof.variantOffers.length,0);
const result=buildRelease(base,features,{rows:[]},proof,sha,t,before);
assert.deepEqual(result.catalog,base);
assert.equal(result.vectors,features);assert.deepEqual(result.sizes,{rows:[]});
// Even tampering with aggregate counts cannot change any price or freshness.
const altered=structuredClone(proof);altered.report.shadowPriceOnlyCandidates=100;
altered.report.shadowPriceOnlyChanged=100;
assert.deepEqual(buildRelease(base,features,{rows:[]},altered,sha,t,before).catalog,base);
const old=oldRows[0],validHtml=htmlFor(old,0),p=parseProducts(old.url,validHtml)[0];p.checkedAt=new Date(t).toISOString();
assert(priceOnlyOffer(validHtml,p,old,features,beforeTime,t));
assert(!priceOnlyOffer(htmlFor(old,0,{offers:[{'@type':'Offer',url:old.url,price:priceFor(old,0),priceCurrency:'JPY'},{'@type':'Offer',url:old.url,price:priceFor(old,0),priceCurrency:'JPY'}]}),p,old,features,beforeTime,t));
assert(!priceOnlyOffer(htmlFor(old,0,{offers:{'@type':'AggregateOffer',url:old.url,price:priceFor(old,0),priceCurrency:'JPY'}}),p,old,features,beforeTime,t));
assert(!priceOnlyOffer(validHtml,p,{...old,verifiedCode:false},features,beforeTime,t));
assert(!priceOnlyOffer(validHtml,p,{...old,image:site+'/cdn/shop/files/'+old.itemCode+'_unverified.jpg'},features,beforeTime,t));
assert(!priceOnlyOffer(validHtml,{...p,imageStatus:'page_default'},old,features,beforeTime,t));
assert(!priceOnlyOffer(validHtml,{...p,visibleCodeCandidates:[]},old,features,beforeTime,t));
console.log('PASS: 6 mocked already-budgeted pages; 2 diagnostic candidates, 1 change candidate; 4 mismatches withheld; no candidate POS/price persisted, no price/freshness/metadata/vector/size change, identical requests.');
