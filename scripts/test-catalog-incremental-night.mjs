import assert from 'node:assert/strict';
import fs from 'node:fs';
import {nightWindow,nextNightRun,finishNight,nightPages,NIGHT_LEVELS,NIGHT_REQUEST_LIMIT,NIGHT_GAP} from './catalog-incremental-night.mjs';
import {collect,buildRelease,emptyState} from './catalog-incremental-core.mjs';
const start=Date.parse('2026-12-27T12:00:00Z'); // 21:00 JST
const H=3600000,M=60000;
assert.equal(nightWindow(start-1),null);
assert.equal(nightWindow(start).start,start);
assert.equal(nightWindow(start+11*H+59*M).slot,23);
assert.equal(nightWindow(start+12*H),null);
assert.equal(nextNightRun(emptyState(),start+12*H-1000),null);
assert.equal(nextNightRun({...emptyState(),blockedUntil:start+H},start),null);
assert.equal(NIGHT_GAP,8000);
let state=emptyState(),limits=[];
for(let i=0;i<24;i++){
 const batch=nextNightRun(state,start+i*30*M+7*M);assert(batch);
 limits.push(batch.pageLimit);
 state.night=finishNight(batch,{pages:batch.pageLimit,requests:batch.pageLimit,stop:''});
 assert.equal(nextNightRun(state,batch.startedAt+M),null);
}
assert.deepEqual(limits.slice(0,20),NIGHT_LEVELS.flatMap(n=>Array(4).fill(n)));
assert(state.night.requests<=NIGHT_REQUEST_LIMIT);
assert.equal(state.night.level,4);
assert.equal(nextNightRun(state,start+12*H),null);
let next=nextNightRun(state,start+24*H);
assert.equal(next.pageLimit,200);assert.equal(next.used,0);
const stopped=finishNight(next,{pages:1,requests:1,stop:'HTTP_429'});
assert.equal(stopped.level,3);assert.equal(stopped.streak,0);
assert.equal(nextNightRun({...state,night:stopped,blockedUntil:next.startedAt+24*H},next.startedAt+H),null);
const almost={...state,night:{start,lastStart:start,requests:4795,level:4,streak:0}};
assert.equal(nextNightRun(almost,start+H).requestLimit,5);
assert.equal(nextNightRun({...almost,night:{...almost.night,requests:4800}},start+H),null);
// Mature level: all 3,785 discovered pages exactly once inside 24 nominal slots;
// real delays, pending URLs, rate limits, images, and sitemap work can reduce this.
const urls=Object.fromEntries(Array.from({length:3785},(_,i)=>['https://francfranc.com/products/mock-'+i,start-i]));
state={...emptyState(),listAt:start-H,urls,night:{start:start-24*H,lastStart:start-24*H+H,requests:4800,level:4,streak:0}};
for(let i=0;i<24;i++){
 const batch=nextNightRun(state,start+i*30*M+7*M);assert(batch);
 const pages=nightPages(state,batch);
 for(const page of pages){assert(!state.seen[page]);state.seen[page]=batch.startedAt;}
 state.night=finishNight(batch,{pages:pages.length,requests:pages.length,stop:''});
}
assert.equal(Object.keys(state.seen).length,3785);
const prioritize={urls:{a:start-5,b:start-2,c:start-1},seen:{a:0,b:start+1,c:0},pending:{c:start+2*H}};
assert.deepEqual(nightPages(prioritize,{start,startedAt:start+M,pageLimit:200}),['a']);
// End-to-end bounded collection with exact unchanged and changed price proof.
const base=JSON.parse(fs.readFileSync('catalog.json')),features=JSON.parse(fs.readFileSync('image-features.json'));
const chosen=base.products.filter(p=>p.verifiedCode&&p.itemCodeSource==='visible_label'&&p.currency==='JPY'&&p.imageStatus==='matched_visible_code'&&p.url==='https://francfranc.com/products/'+p.itemCode&&/^[1-9]\d{0,6}$/.test(p.price)).slice(0,3);
assert.equal(chosen.length,3);
base.products=chosen;
const before={...emptyState(),listAt:start-H,urls:Object.fromEntries(chosen.slice(0,2).map(p=>[p.url,start-H]))};
let time=start+7*M;const batch=nextNightRun(before,time),sha='b'.repeat(40),calls=[];
const proof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:batch,size:()=>{},extract:()=>{throw Error('no image download')},
 request:async url=>{calls.push(url);time+=10;return{status:200,text:url}},
 parse:(url)=>{const i=chosen.findIndex(p=>p.url===url),p=chosen[i];return[{...p,checkedAt:new Date(time).toISOString(),price:i===1?(p.price==='999'?'998':'999'):p.price}]},
 priceEvidence:(_text,p)=>p.itemCode!==chosen[2].itemCode});
assert.equal(calls.length,3);assert.equal(proof.report.variantPricePages,1);assert.equal(proof.state.variantPriceSeen[chosen[2].url]>start,true);assert.equal(proof.state.seen[chosen[2].url],undefined);assert.equal(proof.prices.length,1);assert.equal(proof.priceChecks.length,1);
const result=buildRelease(base,features,{rows:[]},proof,sha,time,before);
assert.equal(result.catalog.products.find(p=>p.itemCode===chosen[0].itemCode).priceCheckedAt,proof.sourceGeneratedAt);
assert.equal(result.catalog.products.find(p=>p.itemCode===chosen[1].itemCode).priceCheckedAt,proof.sourceGeneratedAt);
assert.deepEqual(result.catalog.products.find(p=>p.itemCode===chosen[2].itemCode),chosen[2]);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,night:{...batch,pageLimit:200}},sha,time,before));
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,priceChecks:[{...proof.priceChecks[0],exactOfferPos:chosen[2].itemCode}]},sha,time,before));
time=start+7*M;
const priceOnlyProof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:batch,size:()=>{},extract:()=>{throw Error('no images')},
 request:async url=>{time+=10;return{status:200,text:url}},parse:url=>[{...chosen.find(p=>p.url===url),checkedAt:new Date(time).toISOString()}],
 priceEvidence:(_text,p)=>p.itemCode===chosen[2].itemCode});
assert.equal(priceOnlyProof.priceChecks.length,1);
assert.equal(buildRelease(base,features,{rows:[]},priceOnlyProof,sha,time,before).catalog.products[2].priceCheckedAt,priceOnlyProof.sourceGeneratedAt);
// Actual closing-time guard: no fetch starts near 09:00, even within a batch
// that started in its final slot.
time=start+11*H+29*M;const last=nextNightRun(before,time);let count=0;
const endProof=await collect({state:before,base,features,baseCommit:sha,now:()=>time,night:last,size:()=>{},extract:()=>{},request:async()=>{count++;time=start+12*H-1000;return{status:404}},parse:()=>[]});
assert.equal(count,1);assert.equal(endProof.report.stop,'night_end');
console.log('Nightly tests: JST bounds, 24 slots, staged ramp, no catch-up, budget, cooldown, 3,785 distinct pages, exact price confirmation and ending guard passed.');
