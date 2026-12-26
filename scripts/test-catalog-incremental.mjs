import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {collect,buildRelease,emptyState,plan,buildSizeTargets,shelfSizePriority,retryAt,officialResource,PAGE_LIMIT,SITE_REQUEST_LIMIT,SITEMAP_MAX,LIST_AGE} from './catalog-incremental-core.mjs';
import {exactOfferPrice,parseProducts} from './build-catalog.mjs';
import {captureSize,evaluate} from './storage-size-core.mjs';
const base=JSON.parse(await readFile('catalog.json','utf8'));
const features=JSON.parse(await readFile('image-features.json','utf8'));
const start=Date.parse(base.lastVerifiedAdditionAt||base.generatedAt)+86400000;
let time=start;
const sha='a'.repeat(40);
const opt={base,features,baseCommit:sha,size:()=>{},extract:async()=>Buffer.alloc(512,12).toString('base64'),now:()=>time};
const site='https://francfranc.com';
const product=code=>site+'/products/'+code;
const day=86400000;
const fixtureCode=(seed)=>{
 const digits=String(seed).padStart(12,'0');
 return digits+String((10-[...digits].reduce((a,x,i)=>a+Number(x)*(i%2?3:1),0)%10)%10);
};
const known=new Set(base.products.map(r=>r.itemCode));
const items=Array.from({length:60},(_,i)=>fixtureCode(119000000000+i)).filter(p=>!known.has(p));
assert(items.length>=50);
const order=items.map(product);
const [first,second]=order;
const html=code=>(
  '<script type="application/ld+json">{"@type":"Product","name":"テスト チェア ブラック","offers":{"price":1000,"priceCurrency":"JPY"}}</script>'+
  '<div>品番 | '+code+'</div><img src="'+site+'/cdn/shop/files/'+code+'_d1.jpg">'
);
const parse=(url,body)=>parseProducts(url,body).map(r=>({...r,checkedAt:new Date(time).toISOString()}));
assert.equal(parse(first,html(items[0]))[0].imageStatus,'matched_visible_code');
const sitemap=(urls)=>'<urlset>'+urls.map(u=>'<url><loc>'+u+'</loc><lastmod>2026-01-01</lastmod></url>').join('')+'</urlset>';
let calls=[];
const proof=await collect({...opt,parse,state:emptyState(),request:async(url,kind)=>{
 calls.push([url,kind]);time+=5;
 if(kind==='sitemap')return {status:200,text:sitemap(order)};
 if(kind==='product'&&url===second)return {status:429,retryAfter:new Date(start+3*day).toUTCString()};
 if(kind==='image')return {status:200,bytes:new Uint8Array([1])};
 return {status:200,text:html(url.split('/').pop())};
}});
assert.equal(calls.length,4);
assert.equal(proof.report.stop,'HTTP_429');
assert.equal(proof.bundle.products.length,1);
assert.equal(proof.state.blockedUntil,Math.floor((start+3*day)/1000)*1000);
assert(proof.state.seen[first]);
assert.equal(proof.state.seen[second],undefined);
const initial=buildRelease(base,features,{rows:[]},proof,sha,time);
assert.equal(initial.catalog.products.length,base.products.length+1);
assert.deepEqual(initial.catalog.products.slice(0,base.products.length),base.products);
assert.equal(initial.catalog.generatedAt,base.generatedAt);
assert.equal(initial.vectors.catalogGeneratedAt,features.catalogGeneratedAt);
for(const [k,v] of Object.entries(features.features))assert.equal(initial.vectors.features[k],v);
assert.throws(()=>buildRelease(base,features,{rows:[]},proof,'b'.repeat(40),time));
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,bundle:{...proof.bundle,fetchFailed:2}},sha,time));
calls=[];
time+=day;
const cooling=await collect({...opt,state:proof.state,parse,request:async(...x)=>{calls.push(x);throw Error('must not fetch');}});
assert.equal(cooling.report.stop,'cooldown');assert.equal(calls.length,0);
time=start+3*day+5;
const later=await collect({...opt,base:initial.catalog,features:initial.vectors,state:proof.state,parse,request:async(url,kind)=>{
 calls.push([url,kind]);time+=5;
 if(kind==='sitemap')return {status:200,text:sitemap(order)};
 if(kind==='image')return {status:200,bytes:new Uint8Array([1])};
 if(url===second)return {status:200,text:html(items[1])};
 return {status:404};
}});
assert.equal(later.report.pages,PAGE_LIMIT);
assert(later.report.requests<=SITE_REQUEST_LIMIT);
assert(!calls.some(([u])=>u===first));
assert(later.bundle.products.some(x=>x.itemCode===items[1]));
assert.equal(retryAt('7200',time),time+day);
assert.equal(retryAt('172800',time),time+2*day);
assert(!officialResource('https://francfranc.com.evil.test/products/abc','product'));
assert(!officialResource(site+'/cdn/shop/files/img.jpg','product'));
assert(officialResource(site+'/sitemap_products_1.xml?from=1&to=5','sitemap'));
const changed=base.products.find(p=>p.image&&p.verifiedCode&&p.imageStatus==='matched_visible_code'&&p.itemCodeSource==='visible_label'&&!p.urlCodeMismatch&&p.currency==='JPY'&&p.url===product(p.itemCode)&&p.listingStatus!=='previously_verified'&&p.visibleCodeCandidates?.length===1);
assert(changed);
const rp={...changed,exactOfferPos:changed.itemCode,checkedAt:proof.sourceGeneratedAt,price:changed.price==='987'?'988':'987'};
assert(exactOfferPrice('<script type="application/ld+json">'+JSON.stringify({'@type':'Product',sku:rp.itemCode,offers:{price:rp.price,priceCurrency:'JPY',url:rp.url}})+'</script>',rp));
assert(!exactOfferPrice('<script type="application/ld+json">'+JSON.stringify({'@type':'Product',sku:items[0],offers:{price:rp.price,priceCurrency:'JPY'}})+'</script>',rp));
const measured=new Map();
captureSize(measured,rp,'<table><tr><th>サイズ</th><td>W10×D20×H30mm</td></tr><tr><th>品番</th><td>'+rp.itemCode+'</td></tr></table>');
assert.equal(measured.get(rp.itemCode).storageVolumeLiters,0.006);
const size=evaluate({pos:changed.itemCode,title:changed.title,sourceUrl:changed.url,sizeText:'W10×D20×H30mm',packageText:null,material:'',checkedAt:proof.sourceGeneratedAt,sourceType:'live_page_verified_pos'});
const withSize=buildRelease(base,features,{rows:[]},{...proof,prices:[rp],sizes:[measured.get(rp.itemCode)]},sha,Date.parse(proof.sourceGeneratedAt));
assert.deepEqual(withSize.catalog.products.find(p=>p.itemCode===changed.itemCode),{...changed,price:rp.price});
assert.equal(withSize.sizes.rows[0].storageVolumeLiters,.006);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,prices:[{...rp,title:'別商品'}]},sha,Date.parse(proof.sourceGeneratedAt)));
assert.throws(()=>buildRelease(base,features,{rows:[]},{...proof,sizes:[{...size,storageVolumeLiters:999}]},sha,Date.parse(proof.sourceGeneratedAt)));
// Real failure class: a package dimension embedded inside the size text
// is derived by evaluate(); the independent package field was absent.
const inlineEvidence={pos:changed.itemCode,title:changed.title,sourceUrl:changed.url,
 sizeText:'パッケージサイズ:W157×D85×H146mm 商品サイズ:W80×D93×H117mm 容量:350ml',
 packageText:null,material:'ガラス',checkedAt:proof.sourceGeneratedAt,sourceType:'live_page_verified_pos'};
const inline=JSON.parse(JSON.stringify(evaluate(inlineEvidence)));
assert.equal(inline.method,'official_package_dimensions');
assert.equal(inline.originalPackageText,null);
assert.equal(inline.packageText,'W157×D85×H146mm');
const publishInline=r=>buildRelease(base,features,{version:1,rows:[]},{...proof,sizes:[r]},sha,Date.parse(proof.sourceGeneratedAt));
assert.deepEqual(publishInline(inline).sizes.rows,[inline]);
const explicit=evaluate({...inlineEvidence,packageText:'W160×D90×H150mm'});
assert.equal(explicit.originalPackageText,'W160×D90×H150mm');
assert.deepEqual(publishInline(explicit).sizes.rows,[explicit]);
for(const bad of [{...inline,storageVolumeLiters:99},{...inline,packageText:'W1×D1×H1mm'},
 {...inline,originalPackageText:'W1×D1×H1mm'},{...inline,originalPackageText:7}])
 assert.throws(()=>publishInline(bad),/package evidence|Size evidence does not reproduce/);

assert.equal(plan({urls:Object.fromEntries(order.map(u=>[u,0])),seen:{},pending:{[first]:time+day}},new Set(),PAGE_LIMIT,time).includes(first),false);
let stopCalls=0;
const forbidden=await collect({...opt,parse,state:emptyState(),request:async()=>{stopCalls++;return {status:403};}});
assert.equal(stopCalls,1);
assert.equal(forbidden.report.stop,'HTTP_403');
assert.deepEqual(forbidden.bundle.products,[]);
console.log('Incremental coverage: published baseline, exact additions, restricted prices, independent sizes, 429 and 403 stop, Retry-After, zero traffic during cooldown, capped restart, and stale-base rejection.');

const root=site+'/sitemap.xml';
assert.equal(LIST_AGE,2*day);
const listFreshness=async(age)=>{
 const requests=[];
 const state={...emptyState(),listAt:time-age,urls:{[first]:0}};
 const p=await collect({...opt,parse,state,request:async(url,kind)=>{
  requests.push(kind);return kind==='sitemap'?{status:200,text:sitemap([second])}:{status:404};
 }});
 return {p,requests};
};
const freshListing=await listFreshness(LIST_AGE-1);
assert.deepEqual(freshListing.requests,['product']);
assert.equal(freshListing.p.state.listAt,time-LIST_AGE+1);
const dueListing=await listFreshness(LIST_AGE);
assert.deepEqual(dueListing.requests,['sitemap','product']);
assert.equal(dueListing.p.state.listAt,time);
assert.equal(dueListing.p.report.sitemapComplete,true);
assert(dueListing.p.report.requests<=SITE_REQUEST_LIMIT);

const branches=Array.from({length:SITEMAP_MAX+3},(_,i)=>site+'/sitemap_products_'+(i+1)+'.xml?from='+i+'&to='+(i+1));
const makeIndex=urls=>'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(u=>'<sitemap><loc>'+u.replaceAll('&','&amp;')+'</loc></sitemap>').join('')+'</sitemapindex>';
const visited=[];
const largeRequest=async(url,kind)=>{
 visited.push([url,kind]);time+=5;
 if(url===root)return {status:200,text:makeIndex([...branches,branches[0],root,site+'/sitemap_collections_1.xml','https://different.example/sitemap.xml'])};
 if(kind==='sitemap'){
  assert(branches.includes(url));
  return {status:200,text:sitemap([order[branches.indexOf(url)]])};
 }
 assert.equal(kind,'product');
 return {status:404};
};
time+=day;
const leg1=await collect({...opt,parse,state:emptyState(),request:largeRequest});
assert.equal(leg1.report.sitemapReads,12);
assert.equal(leg1.report.sitemapPending,4);
assert.equal(leg1.report.stop,'');
assert.equal(leg1.report.pages,11);
assert(leg1.report.requests<=SITE_REQUEST_LIMIT);
assert.equal(leg1.state.listAt,0);
assert.deepEqual(leg1.state.urls,{});
assert.deepEqual(leg1.state.sitemapScan.todo,branches.slice(11));
assert.deepEqual(visited.filter(([,kind])=>kind==='sitemap').map(([url])=>url),[root,...branches.slice(0,11)]);
// Round-trip through the same production CLI publisher that persists checkpoints.
const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
const {tmpdir}=await import('node:os');
const {join}=await import('node:path');
const {fileURLToPath}=await import('node:url');
const {spawnSync}=await import('node:child_process');
const tmp=await mkdtemp(join(tmpdir(),'francfranc-checkpoint-test-'));
let recovered;
try{
 const {mkdir}=await import('node:fs/promises');
 await mkdir(join(tmp,'data'));
 const wall=Date.now();
 // Rebase fixture proof time to the actual wall clock for the CLI publisher's staleness guard.
 const publishedBase={...base,generatedAt:new Date(wall-2*day).toISOString(),lastVerifiedAdditionAt:new Date(wall-day).toISOString()};
 const cliProof={...leg1,sourceGeneratedAt:new Date(wall-1000).toISOString(),bundle:{...leg1.bundle,sourceGeneratedAt:new Date(wall-1000).toISOString()}};
 await Promise.all([['catalog.json',publishedBase],['image-features.json',features],['proof.json',cliProof]].map(([f,o])=>writeFile(join(tmp,f),JSON.stringify(o))));
 const cli=spawnSync(process.execPath,[fileURLToPath(new URL('./run-catalog-incremental.mjs',import.meta.url)),'apply',sha,'proof.json'],{cwd:tmp,encoding:'utf8'});
 assert.equal(cli.status,0,cli.stderr);
 recovered=JSON.parse(await readFile(join(tmp,'data/catalog-refresh-progress.json'),'utf8'));
 assert.deepEqual(recovered,leg1.state);
 assert.equal(await readFile(join(tmp,'catalog.json'),'utf8'),JSON.stringify(publishedBase));
 assert.equal(await readFile(join(tmp,'image-features.json'),'utf8'),JSON.stringify(features));
}finally{await rm(tmp,{recursive:true,force:true});}
visited.length=0;
time+=day;
const paused=await collect({...opt,parse,state:recovered,request:async(url,kind)=>{
 visited.push([url,kind]);
 return {status:429,retryAfter:'172800'};
}});
assert.deepEqual(visited,[[branches[11],'sitemap']]);
assert.equal(paused.report.stop,'HTTP_429');
assert.equal(paused.state.listAt,0);
assert.deepEqual(paused.state.sitemapScan,recovered.sitemapScan);
assert.equal(paused.state.blockedUntil,time+2*day);
let zero=0;
const during=await collect({...opt,parse,state:paused.state,request:async()=>{zero++;throw Error('cooldown');}});
assert.equal(during.report.stop,'cooldown');
assert.equal(zero,0);
const trash=structuredClone(paused.state);
trash.sitemapScan.todo[0]='https://different.example/sitemap.xml';
await assert.rejects(()=>collect({...opt,parse,state:trash,request:async()=>{throw Error('invalid checkpoint');}}));
visited.length=0;
time=paused.state.blockedUntil+5;
const leg2=await collect({...opt,parse,state:paused.state,request:largeRequest});
assert.equal(leg2.report.sitemapReads,4);
assert.equal(leg2.report.sitemapPending,0);
assert.equal(leg2.report.sitemapComplete,true);
assert(leg2.state.listAt>0);
assert.equal(leg2.state.sitemapScan,undefined);
assert.deepEqual(visited.filter(([,kind])=>kind==='sitemap').map(([url])=>url),branches.slice(11));
assert.equal(Object.keys(leg2.state.urls).length,branches.length);
assert(leg2.report.requests<=SITE_REQUEST_LIMIT);
const stable=buildRelease(base,features,{rows:[]},leg2,sha,time);
assert.equal(stable.catalog,base);assert.equal(stable.vectors,features);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...leg2,report:{...leg2.report,sitemapReads:13}},sha,time));
const badXml=await collect({...opt,parse,state:emptyState(),request:async()=>({status:200,text:'<html>Temporary page</html>'})});
assert.equal(badXml.report.stop,'sitemap_invalid');
assert.equal(badXml.state.listAt,0);
assert.deepEqual(badXml.state.sitemapScan.todo,[root]);
console.log('Sitemap coverage: legacy state migration, bounded first batch, production CLI checkpoint, restart at unread shard, HTTP 429 cooldown, invalid input, preserved publication.');

// Size coverage is a priority inside, never in addition to, the daily budget.
const fakeBase={products:items.slice(0,40).map(pos=>({itemCode:pos,url:product(pos),verifiedCode:true,itemCodeSource:'visible_label'}))};
const observed=[items[0],items[1]],calculable=[items[0]];
const targets=buildSizeTargets(fakeBase,{version:1,observed,calculable},{rows:[{pos:items[2],storageVolumeLiters:1}]});
assert(!targets.has(product(items[0]))&&!targets.has(product(items[2])));
assert.equal(targets.get(product(items[1])),1);
assert.equal(targets.get(product(items[3])),0);
assert.throws(()=>buildSizeTargets(fakeBase,{version:1,observed,calculable:[items[3]]},{rows:[]}));
const misleading={products:[{...fakeBase.products[3],url:product(items[4])},{...fakeBase.products[4],verifiedCode:false},{...fakeBase.products[5],listingStatus:'previously_verified'}]};
assert.equal(buildSizeTargets(misleading,{version:1,observed:[],calculable:[]},{rows:[]}).size,0);
const sizeSet=new Map(order.slice(20,35).map((u,i)=>[u,i<10?0:1]));
sizeSet.set('https://francfranc.com/products/9999999999999',0);
const scan={urls:Object.fromEntries(order.map(u=>[u,0])),seen:{[order[20]]:time},pending:{[order[21]]:time+day}};
const selected=plan(scan,new Set(order.slice(0,40)),PAGE_LIMIT,time,0,sizeSet);
assert.equal(PAGE_LIMIT,48);assert.equal(SITE_REQUEST_LIMIT,64);
assert.equal(selected.length,PAGE_LIMIT);assert.equal(new Set(selected).size,PAGE_LIMIT);
assert(!selected.includes(order[20])&&!selected.includes(order[21]));
assert(selected.filter(u=>sizeSet.has(u)).length>=8);
assert(selected.filter(u=>!new Set(order.slice(0,40)).has(u)).length>=12);
assert(selected.some(u=>order.slice(0,20).includes(u)));
assert(selected.every(u=>Object.hasOwn(scan.urls,u)));
const bounded=await collect({...opt,state:{...emptyState(),urls:scan.urls,seen:scan.seen,pending:scan.pending,listAt:time},sizeTargets:sizeSet,parse,request:async()=>({status:404})});
assert.equal(bounded.report.pages,PAGE_LIMIT);assert(bounded.report.sizeTargetPages<=PAGE_LIMIT);assert(bounded.report.requests<=SITE_REQUEST_LIMIT);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...bounded,report:{...bounded.report,sizeTargetPages:PAGE_LIMIT+1}},sha,time));
// Image-heavy new products must still stop at the unchanged total request cap.
let budgetCalls=[];
const budget=await collect({...opt,state:{...emptyState(),urls:scan.urls,listAt:time},parse,request:async(url,kind)=>{
 budgetCalls.push([url,kind]);time+=5;
 return kind==='image'?{status:200,bytes:new Uint8Array([1])}:{status:200,text:html(url.split('/').pop())};
}});
assert.equal(budget.report.stop,'request_budget');
assert.equal(budget.report.requests,64);assert.equal(budgetCalls.length,64);
assert.equal(budget.report.pages,budgetCalls.filter(([,kind])=>kind==='product').length);
assert.equal(budget.report.pages,32);
assert.equal(Object.keys(budget.state.seen).length,32);
assert.equal(budget.bundle.products.length,32);
assert.equal(buildRelease(base,features,{rows:[]},budget,sha,time).catalog.products.length,base.products.length+32);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...budget,report:{...budget.report,requests:65}},sha,time));
assert.throws(()=>buildRelease(base,features,{rows:[]},{...budget,report:{...budget.report,pages:PAGE_LIMIT+1}},sha,time));
// Common shelf categories use at most two thirds of the reserved size lane; the remainder
// still includes ordinary missing products. No store assortment enters state.
const general=Array.from({length:30},(_,i)=>product(fixtureCode(110101000000+i)));
const compact=Array.from({length:30},(_,i)=>product(fixtureCode(110503000000+i)));
const all=[...general,...compact];
const shelfTargets=new Map(all.map(u=>[u,0]));
assert(shelfSizePriority(compact[0])&&!shelfSizePriority(general[0]));
const mixedScan={urls:Object.fromEntries(all.map(u=>[u,0])),seen:{[compact[0]]:time},pending:{[compact[1]]:time+day}};
const biased=plan(mixedScan,new Set(all),PAGE_LIMIT,time,0,shelfTargets);
assert.equal(biased.length,PAGE_LIMIT);
assert(biased.slice(0,11).every(u=>compact.includes(u)));
assert(biased.slice(11,16).every(u=>general.includes(u)));
assert(!biased.includes(compact[0])&&!biased.includes(compact[1]));
console.log('Size coverage priority: verified direct POS only, missing/unknown first, normal audit and new products preserved, no additional page requests.');

// Previously verified exact-POS variants missing from the sitemap may use at
// most eleven existing size slots, but never enter the listing count or prices.
const variants=base.products.filter(p=>p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&p.listingStatus!=='previously_verified'&&p.url===product(p.itemCode)&&shelfSizePriority(p.url)).slice(0,14);
assert(variants.length===14);
const offTargets=new Map(variants.map(p=>[p.url,0]));
offTargets.set(product(items[45]),0); // not a verified catalog product
const offState={...emptyState(),listAt:time,urls:Object.fromEntries(order.slice(0,40).map(u=>[u,0]))};
const offCalls=[];
const off=await collect({...opt,parse,state:offState,sizeTargets:offTargets,request:async(url,kind)=>{
 offCalls.push([url,kind]);time+=1;
 if(variants.some(p=>p.url===url))return {status:url===variants[0].url?302:200,text:html(url.split('/').pop())};
 return {status:404};
},size:(rows,p)=>rows.set(p.itemCode,evaluate({pos:p.itemCode,title:p.title,sourceUrl:p.url,sizeText:'W10×D20×H30mm',packageText:null,material:'',checkedAt:new Date(time).toISOString(),sourceType:'live_page_verified_pos'}))});
assert.equal(off.report.pages,PAGE_LIMIT);
assert.equal(off.report.sizeOnlyPages,11);
assert.equal(off.report.requests,PAGE_LIMIT);
assert.equal(off.report.stop,'');
assert.equal(Object.keys(off.state.sizeOnlySeen).length,11);
assert.equal(Object.keys(off.state.urls).length,40);
assert(!offCalls.some(([u])=>u===product(items[45])));
assert(offCalls.every(([,k])=>k==='product'));
assert(off.sizes.length>0&&off.sizes.length<=11);
assert(off.sizes.every(r=>variants.some(p=>p.itemCode===r.pos)));
assert.equal(off.prices.length,0);assert.equal(off.bundle.products.length,0);
assert.equal(buildRelease(base,features,{rows:[]},off,sha,time).catalog,base);
assert.throws(()=>buildRelease(base,features,{rows:[]},{...off,report:{...off.report,sizeOnlyPages:12}},sha,time));
const secondOff=await collect({...opt,parse,state:off.state,sizeTargets:offTargets,request:async(url,kind)=>{time+=1;assert(!off.state.sizeOnlySeen[url]);return {status:404}}});
assert(secondOff.report.sizeOnlyPages<=3);
const limited=await collect({...opt,parse,state:offState,sizeTargets:offTargets,request:async(url,kind)=>{
 if(variants.some(p=>p.url===url))return {status:429,retryAfter:'90000'};
 return {status:404};
}});
assert.equal(limited.report.stop,'HTTP_429');
assert(limited.state.blockedUntil>=time+day);
assert.equal(limited.report.sizeOnlyPages,1);
const singleOnly=new Map([[variants[0].url,0]]);
const noCapture=async(status,body)=>collect({...opt,parse,state:offState,sizeTargets:singleOnly,size:()=>{throw Error('must not capture mismatched or redirected size')},request:async(url,kind)=>url===variants[0].url?{status,text:body}:{status:404}});
const redirected=await noCapture(302,html(variants[0].itemCode));
assert.equal(redirected.report.sizeOnlyPages,1);assert.equal(redirected.report.stop,'');
assert.equal(redirected.sizes.length,0);
const wrongPos=await noCapture(200,html(variants[1].itemCode));
assert.equal(wrongPos.report.sizeOnlyPages,1);assert.equal(wrongPos.sizes.length,0);
const furniture=fixtureCode(110801000000);
assert.equal(buildSizeTargets({products:[{itemCode:furniture,url:product(furniture),verifiedCode:true,itemCodeSource:'visible_label'}]},{version:1,observed:[],calculable:[]},{rows:[]}).size,0);
const oldPartial=await collect({...opt,parse,state:{...offState,listAt:0,sitemapScan:{todo:[root],visited:[],urls:{}}},sizeTargets:offTargets,request:async(url,kind)=>kind==='sitemap'?{status:403}:{status:404}});
assert.equal(oldPartial.report.sizeOnlyPages,0);
assert.equal(oldPartial.report.stop,'HTTP_403');
console.log('Verified off-sitemap size-only lane: capped, independent progress, no price/addition changes, exact POS and no retries or redirect-following, 429 stop.');

// A checkpoint-only change must not be reported as published when Pages still
// serves the previous progress/cooldown file (all other public files match).
const wf=await readFile(new URL('../.github/workflows/refresh-catalog-incremental.yml',import.meta.url),'utf8');
const matchFn=wf.match(/^ {10}matches\(\) \{\n[\s\S]*?^ {10}\}/m)?.[0];
assert(matchFn,'Missing production Pages comparison');
const compareTmp=await mkdtemp(join(tmpdir(),'ff-pages-progress-test-'));
try{
 const {mkdir}=await import('node:fs/promises');
 await mkdir(join(compareTmp,'local','data'),{recursive:true});
 await mkdir(join(compareTmp,'host','data'),{recursive:true});
 for(const f of ['catalog.json','image-features.json','data/verified-size-observations.json','data/catalog-refresh-progress.json']){
  const content=f.endsWith('progress.json')?JSON.stringify({seen:{one:1,two:2},blockedUntil:123}):'same';
  await writeFile(join(compareTmp,'local',f),content);
  await writeFile(join(compareTmp,'host',f),f.endsWith('progress.json')?JSON.stringify({seen:{one:1},blockedUntil:0}):content);
 }
 const runMatches=()=>spawnSync('bash',['-c',[
  'root=https://pages.example.test; nonce=offline-regression',
  'curl(){ local url="" target=""; while [ "$#" -gt 0 ]; do case "$1" in https://*) url="$1";shift;; -o) target="$2";shift 2;; --max-time) shift 2;; *) shift;; esac; done; local path="${url#"$root/"}"; path="${path%%[?]*}"; cp "$HOSTED/$path" "$target"; }',
  matchFn,'matches'
 ].join('\n')],{cwd:join(compareTmp,'local'),encoding:'utf8',env:{...process.env,RUNNER_TEMP:compareTmp,HOSTED:join(compareTmp,'host')}});
 const stale=runMatches();
 assert.equal(stale.status,1,stale.stderr);
 await writeFile(join(compareTmp,'host','data/catalog-refresh-progress.json'),await readFile(join(compareTmp,'local','data/catalog-refresh-progress.json')));
 const updated=runMatches();
 assert.equal(updated.status,0,updated.stderr);
}finally{await rm(compareTmp,{recursive:true,force:true});}
console.log('Pages coverage: reject stale progress/cooldown even when other published files match.');
