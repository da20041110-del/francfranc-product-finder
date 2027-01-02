import assert from 'node:assert/strict';
import fs from 'node:fs';
import {nightWindow,nextNightRun,finishNight,nightPages,NIGHT_LEVELS,NIGHT_REQUEST_LIMIT,NIGHT_GAP} from './catalog-incremental-night.mjs';
import {collect,buildRelease,emptyState} from './catalog-incremental-core.mjs';
const start=Date.parse('2026-12-27T12:00:00Z'); // 21:00 JST
const H=3600000,M=60000;
assert.equal(nightWindow(start-1).start,start-24*H);
assert.equal(nightWindow(start).start,start);
assert.equal(nightWindow(start+11*H+59*M).slot,23);
assert.equal(nightWindow(start+12*H).slot,24); // 09:00 JST, now eligible
assert.equal(nightWindow(start+23*H+59*M).slot,47);
assert.equal(nightWindow(start+24*H).start,start+24*H);
assert.equal(nextNightRun(emptyState(),start+24*H-1000),null);
assert.equal(nextNightRun({...emptyState(),blockedUntil:start+H},start),null);
assert.equal(NIGHT_GAP,8000);
let state=emptyState(),limits=[];
for(let i=0;i<48;i++){
 const batch=nextNightRun(state,start+i*30*M+7*M);assert(batch);
 limits.push(batch.pageLimit);
 state.night=finishNight(batch,{pages:batch.pageLimit,requests:batch.pageLimit,stop:''});
 assert.equal(nextNightRun(state,batch.startedAt+M),null);
 assert(state.night.requests<=Math.min(NIGHT_REQUEST_LIMIT,(i+1)*100));
}
assert.deepEqual(limits.slice(0,16),NIGHT_LEVELS.slice(0,4).flatMap(n=>Array(4).fill(n)));
assert.equal(state.night.requests,NIGHT_REQUEST_LIMIT);
assert.equal(state.night.level,4);
assert.equal(nextNightRun(state,start+24*H-1000),null);
let next=nextNightRun(state,start+24*H+7*M);
assert.equal(next.pageLimit,100);assert.equal(next.used,0); // budget distributed, not reset to full 4800
const stopped=finishNight(next,{pages:1,requests:1,stop:'HTTP_429'});
assert.equal(stopped.level,3);assert.equal(stopped.streak,0);
assert.equal(nextNightRun({...state,night:stopped,blockedUntil:next.startedAt+24*H},next.startedAt+H),null);
assert.equal(nextNightRun({...state,night:stopped,blockedUntil:next.startedAt+24*H},next.startedAt+23*H),null);
const almost={...state,night:{start,lastStart:start+23*H,requests:4795,level:4,streak:0}};
assert.equal(nextNightRun(almost,start+23*H+37*M).requestLimit,5);
assert.equal(nextNightRun({...almost,night:{...almost.night,requests:4800}},start+23*H+37*M),null);
// Existing overnight progress is retained on first daytime use; no reset at 09:00.
const legacy={...emptyState(),night:{start,lastStart:start+10*H,requests:96,level:0,streak:2}};
let dayBatch=nextNightRun(legacy,start+13*H+7*M);
assert.equal(dayBatch.start,start);assert.equal(dayBatch.used,96);assert.equal(dayBatch.streak,2);assert.equal(dayBatch.pageLimit,48);
assert.equal(finishNight(dayBatch,{pages:48,requests:48,stop:''}).requests,144);
// Missed slots accumulate budget, but a delayed batch is still bounded and
// never permits repeated collection in the same slot or within 25 minutes.
const delayed={...emptyState(),night:{start,lastStart:start+7*M,requests:100,level:4,streak:0}};
const delayedRun=nextNightRun(delayed,start+3*H+23*M);
assert.equal(delayedRun.pageLimit,200);assert.equal(delayedRun.requestLimit,212);
const afterDelay={...delayed,night:finishNight(delayedRun,{pages:200,requests:212,stop:''})};
assert.equal(nextNightRun(afterDelay,start+3*H+37*M),null);
assert.equal(nextNightRun(afterDelay,start+3*H+29*M),null);
// Mature level: 3,785 discovered pages exactly once in 48 nominal slots;
// real delays, pending URLs, rate limits, images, and sitemap work can reduce this.
const urls=Object.fromEntries(Array.from({length:3785},(_,i)=>['https://francfranc.com/products/mock-'+i,start-i]));
state={...emptyState(),listAt:start-H,urls,night:{start:start-24*H,lastStart:start-24*H+H,requests:4800,level:4,streak:0}};
for(let i=0;i<48;i++){
 const batch=nextNightRun(state,start+i*30*M+7*M);if(!batch)continue;
 const pages=nightPages(state,batch);
 for(const page of pages){assert(!state.seen[page]);state.seen[page]=batch.startedAt;}
 state.night=finishNight(batch,{pages:pages.length,requests:pages.length,stop:''});
 assert(state.night.requests<=Math.min(NIGHT_REQUEST_LIMIT,(i+1)*100));
}
assert.equal(Object.keys(state.seen).length,3785);
// Larger stages preserve existing indices and only advance after four full
// successes. A capped partial batch cannot advance the level.
assert.deepEqual(NIGHT_LEVELS,[48,72,108,160,200,250,320,350]);
for(let level=4;level<7;level++){
 let b={start,startedAt:start+H,used:0,level,streak:0,pageLimit:NIGHT_LEVELS[level],requestLimit:NIGHT_LEVELS[level]+12};
 for(let i=0;i<4;i++){
  const n=finishNight(b,{pages:b.pageLimit,requests:b.pageLimit,stop:''});
  assert.equal(n.level,i===3?level+1:level);
  assert.equal(n.streak,i===3?0:i+1);
  b={...b,streak:n.streak};
 }
 const partial=finishNight({...b,streak:3},{pages:b.pageLimit-1,requests:b.pageLimit-1,stop:''});
 assert.equal(partial.level,level);
 assert.equal(finishNight({...b,streak:3},{pages:1,requests:1,stop:'HTTP_429'}).level,level-1);
}
// Simulate 12 actual two-hourly starts, including the narrowly paced first
// slot, and reserve up to 12 non-product requests per batch. No overlap,
// repeat listing visits, burst acceleration, or increase to the total cap.
const listed=Object.fromEntries(Array.from({length:3789},(_,i)=>['https://francfranc.com/products/two-hour-'+i,start-i]));
let mature={...emptyState(),listAt:start-H,urls:listed,night:{start:start-24*H,lastStart:start-2*H,requests:4800,level:7,streak:0}};
for(let i=0;i<12;i++){
 let b=nextNightRun(mature,start+i*2*H+7*M);assert(b);
 const extras=Math.min(12,b.requestLimit),pages=nightPages(mature,{...b,pageLimit:Math.min(b.pageLimit,b.requestLimit-extras)});
 assert(b.pageLimit<=350&&b.requestLimit<=362);
 for(const page of pages){assert(!mature.seen[page]);mature.seen[page]=b.startedAt;}
 assert((pages.length+extras)*NIGHT_GAP<65*M);
 mature.night=finishNight(b,{pages:pages.length,requests:pages.length+extras,stop:''});
 assert(mature.night.requests<=Math.min(NIGHT_REQUEST_LIMIT,(b.slot+1)*100));
}
assert.equal(Object.keys(mature.seen).length,3789);
assert(mature.night.requests<=4800);
const prioritize={urls:{a:start-5,b:start-2,c:start-1},seen:{a:0,b:start+1,c:0},pending:{c:start+2*H}};
assert.deepEqual(nightPages(prioritize,{start,startedAt:start+M,pageLimit:200}),['a']);
// End-to-end bounded collection with exact unchanged and changed price proof.
const base=JSON.parse(fs.readFileSync('catalog.json')),features=JSON.parse(fs.readFileSync('image-features.json'));
const chosen=base.products.filter(p=>p.verifiedCode&&p.itemCodeSource==='visible_label'&&p.currency==='JPY'&&p.imageStatus==='matched_visible_code'&&p.url==='https://francfranc.com/products/'+p.itemCode&&/^[1-9]\d{0,6}$/.test(p.price)).slice(0,3);
assert.equal(chosen.length,3);
base.products=chosen;
// Use a simulated cycle strictly after the most recent verified baseline.
// The scheduling geometry above remains fixed; this fixture must not age
// out when a real collection publishes new products.
const baselineTime=Math.max(Date.parse(base.generatedAt),Date.parse(base.lastVerifiedAdditionAt||base.generatedAt));
assert(Number.isFinite(baselineTime));
const integrationStart=nightWindow(baselineTime).start+24*H;
assert(integrationStart>baselineTime);
const before={...emptyState(),listAt:integrationStart-H,urls:Object.fromEntries(chosen.slice(0,2).map(p=>[p.url,integrationStart-H]))};
let time=integrationStart+7*M;const batch=nextNightRun(before,time),sha='b'.repeat(40),calls=[];
const proof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:batch,size:()=>{},extract:()=>{throw Error('no image download')},
 request:async url=>{calls.push(url);time+=10;return{status:200,text:url}},
 parse:(url)=>{const i=chosen.findIndex(p=>p.url===url),p=chosen[i];return[{...p,checkedAt:new Date(time).toISOString(),price:i===1?(p.price==='999'?'998':'999'):p.price}]},
 priceEvidence:(_text,p)=>p.itemCode!==chosen[2].itemCode});
assert.equal(calls.length,3);assert.equal(proof.report.variantPricePages,1);assert.equal(proof.state.variantPriceSeen[chosen[2].url]>integrationStart,true);assert.equal(proof.state.seen[chosen[2].url],undefined);assert.equal(proof.prices.length,1);assert.equal(proof.priceChecks.length,1);
const result=buildRelease(base,features,{rows:[]},proof,sha,time,before);
assert.equal(result.catalog.products.find(p=>p.itemCode===chosen[0].itemCode).priceCheckedAt,proof.sourceGeneratedAt);
assert.equal(result.catalog.products.find(p=>p.itemCode===chosen[1].itemCode).priceCheckedAt,proof.sourceGeneratedAt);
assert.deepEqual(result.catalog.products.find(p=>p.itemCode===chosen[2].itemCode),chosen[2]);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,night:{...batch,pageLimit:200}},sha,time,before));
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,priceChecks:[{...proof.priceChecks[0],exactOfferPos:chosen[2].itemCode}]},sha,time,before));
time=integrationStart+7*M;
const priceOnlyProof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:batch,size:()=>{},extract:()=>{throw Error('no images')},
 request:async url=>{time+=10;return{status:200,text:url}},parse:url=>[{...chosen.find(p=>p.url===url),checkedAt:new Date(time).toISOString()}],
 priceEvidence:(_text,p)=>p.itemCode===chosen[2].itemCode});
assert.equal(priceOnlyProof.priceChecks.length,1);
assert.equal(buildRelease(base,features,{rows:[]},priceOnlyProof,sha,time,before).catalog.products[2].priceCheckedAt,priceOnlyProof.sourceGeneratedAt);
// Actual cycle boundary guard: no fetch starts near 21:00, even within a batch
// that started in its final slot.
time=integrationStart+23*H+29*M;const last=nextNightRun(before,time);let count=0;
const endProof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:last,size:()=>{},extract:()=>{},request:async()=>{count++;time=integrationStart+24*H-1000;return{status:404}},parse:()=>[]});
assert.equal(count,1);assert.equal(endProof.report.stop,'night_end');
console.log('Daily tests: JST cycle, 48 slots, paced budget, legacy migration, staged ramp, no catch-up, budget, cooldown, 3,785 distinct pages, 3,789 pages in 12 two-hourly starts, exact price confirmation and ending guard passed.');

// Multi-POS prices are accepted only for already verified variants with a
// separate exact JPY Offer on their previously verified same-page URL.
const {exactVariantOffers,shadowVariantOffers}=await import('./catalog-incremental-variant-price.mjs');
const full=JSON.parse(fs.readFileSync('catalog.json'));
const groups=new Map();
for(const p of full.products){
 if(p.variantAuditVerified&&p.verifiedCode&&p.codeStatus==='normal'&&p.imageStatus==='matched_visible_code'&&
    p.sourceProductUrl&&p.url.startsWith(p.sourceProductUrl+'?variant=')&&features.features[p.image]){
  if(!groups.has(p.sourceProductUrl))groups.set(p.sourceProductUrl,[]);
  groups.get(p.sourceProductUrl).push(p);
 }
}
const [source,group]=[...groups].find(([,g])=>g.length>=2);
const pair=group.slice(0,2),variantBase={...full,products:pair};
const variantMap=new Map(pair.map(p=>[p.itemCode,p]));
const node=(p,price)=>({'@type':'Product',sku:p.itemCode,name:p.title,image:p.image,url:p.url,
 offers:{'@type':'Offer',url:p.url,price,priceCurrency:'JPY'}});
const price=pair[0].price==='987'?'988':'987';
const nodes=[node(pair[0],price),node(pair[1],pair[1].price)];
const ld=a=>'<script type="application/ld+json">'+JSON.stringify(a)+'</script>';
const variants=exactVariantOffers(source,ld(nodes),variantMap,features,new Date(integrationStart+7*M).toISOString());
assert.equal(variants.length,2);
for(const bad of [
 n=>({...n,sku:'9999999999999'}),n=>({...n,name:'違う商品'}),n=>({...n,image:pair[1].image}),
 n=>({...n,url:pair[1].url}),n=>({...n,offers:{...n.offers,url:pair[1].url}}),
 n=>({...n,offers:{...n.offers,priceCurrency:'USD'}}),n=>({...n,offers:{...n.offers,price:'0'}}),
 n=>({...n,offers:{...n.offers,'@type':'AggregateOffer'}}),n=>({...n,offers:[n.offers,n.offers]})
])assert.equal(exactVariantOffers(source,ld([bad(nodes[0])]),variantMap,features,'').length,0);
assert.equal(exactVariantOffers(source,ld([nodes[0],nodes[0]]),variantMap,features,'').length,0);
assert.equal(exactVariantOffers(source+'-other',ld(nodes),variantMap,features,'').length,0);
const vs={...emptyState(),listAt:integrationStart-H,urls:{[source]:integrationStart-H}};
time=integrationStart+7*M;const vb=nextNightRun(vs,time),vcalls=[];
const vp=await collect({state:vs,base:variantBase,features,baseCommit:sha,now:()=>time,night:vb,
 size:()=>{},extract:()=>{throw Error('no images')},parse:()=>[],
 request:async url=>{vcalls.push(url);time+=10;return {status:200,text:ld(nodes)}}});
assert.deepEqual(vcalls,[source]);assert.equal(vp.report.requests,1);assert.equal(vp.report.samePagePriceVerified,2);
assert.equal(vp.report.samePagePriceChanged,1);assert.equal(vp.prices.length,0);
const vr=buildRelease(variantBase,features,{rows:[]},vp,sha,time,vs);
assert.equal(vr.counts.prices,1);assert.equal(vr.catalog.products[0].price,price);
assert.equal(vr.catalog.products[1].price,pair[1].price);
for(let i=0;i<2;i++)assert.deepEqual(vr.catalog.products[i],{...pair[i],price:i===0?price:pair[i].price,priceCheckedAt:vp.sourceGeneratedAt});
for(const invalid of [
 r=>({...r,offerUrl:pair[1].url}),r=>({...r,sku:pair[1].itemCode}),r=>({...r,title:'bad'}),
 r=>({...r,pageUrl:source+'-other'}),r=>({...r,checkedAt:new Date(integrationStart-H).toISOString()}),
 r=>({...r,currency:'USD'}),r=>({...r,price:'0'})
])assert.throws(()=>buildRelease(variantBase,features,{rows:[]},{...vp,variantOffers:[invalid(vp.variantOffers[0]),vp.variantOffers[1]]},sha,time,vs));
assert.throws(()=>buildRelease(variantBase,features,{rows:[]},{...vp,variantOffers:[vp.variantOffers[0],vp.variantOffers[0]]},sha,time,vs));
// Inline JSON may express minor units; even anchored data is diagnostic only.
const anchor=full.products.find(p=>p.url===source&&p.verifiedCode&&p.visibleCodeCandidates?.length===1);
assert(anchor);
const anchorNode=node(anchor,anchor.price);
const array=[{sku:anchor.itemCode,id:123456789,price:Number(anchor.price)*100},
 {sku:pair[0].itemCode,id:pair[0].url.split('=')[1],price:123400}];
const inline=a=>'<script type="application/json">'+JSON.stringify({variants:a})+'</script>';
const sh=shadowVariantOffers(source,ld(anchorNode)+inline(array),[anchor],variantMap,features);
assert.equal(sh.length,1);assert.equal(sh[0].price,'1234');
assert.equal(shadowVariantOffers(source,ld(anchorNode)+inline([{...array[0],price:3},array[1]]),[anchor],variantMap,features).length,0);
assert.equal(shadowVariantOffers(source,ld(anchorNode)+inline([array[0],{...array[1],id:'123456789'}]),[anchor],variantMap,features).length,0);
time=integrationStart+7*M;
const sp=await collect({state:vs,base:variantBase,features,baseCommit:sha,now:()=>time,night:vb,
 size:()=>{},extract:()=>{throw Error('no images')},parse:()=>[anchor],
 request:async ()=>{time+=10;return {status:200,text:ld(anchorNode)+inline(array)}}});
assert.equal(sp.report.shadowVariantCandidates,1);assert.equal(sp.report.samePagePriceVerified,0);
assert.deepEqual(buildRelease(variantBase,features,{rows:[]},sp,sha,time,vs).catalog.products,pair);
console.log('Same-page variants: two exact offers in one response; immutable identities, no inferred or inline-shadow price publication.');

// Price-only diagnostic uses already-fetched pages; it must never change publication.
await import('./test-catalog-incremental-price-only.mjs');
