import assert from 'node:assert/strict';
import {nextNightRun,NIGHT_GAP} from './catalog-incremental-night.mjs';
import { readFile,writeFile } from 'node:fs/promises';
import { exactOfferPrice,parseProducts } from './build-catalog.mjs';
import { captureSize } from './storage-size-core.mjs';
import { emptyState,collect,buildRelease,buildSizeTargets } from './catalog-incremental-core.mjs';

const [, , mode,sha,file]=process.argv;
assert(/^[a-f0-9]{40}$/.test(sha||'')&&file&&['collect','apply'].includes(mode),'Usage: collect|apply BASE_SHA PROOF_FILE');
const json=async(path,fallback)=>{
  try{return JSON.parse(await readFile(path,'utf8'));}
  catch(e){if(e.code==='ENOENT'&&fallback!==undefined)return fallback;throw e;}
};
const base=await json('catalog.json'),features=await json('image-features.json');
const stateFile='data/catalog-refresh-progress.json';
const sizeFile='data/verified-size-observations.json';
const sizes=await json(sizeFile,{version:1,rows:[]});
const now=Date.now;
if(mode==='collect'){
  const state=await json(stateFile,emptyState());
  const night=nextNightRun(state,now());
  assert(night,'No eligible daily batch; skip before any official request.');
  let sizeTargets=new Map();
  try{sizeTargets=buildSizeTargets(base,await json("data/size-coverage-baseline.json",null),sizes);}
  catch{console.warn("Size coverage unavailable; keep the normal bounded catalog plan.");}
  let last=0,engine;
  const request=async(url,kind)=>{
    const gap=Math.max(0,last+NIGHT_GAP-now());
    if(gap)await new Promise(r=>setTimeout(r,gap));
    assert(now()+20000<night.end,'Daily collection cycle ended');
    last=now();
    const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(20000),
      headers:{'user-agent':'FrancfrancProductFinder/0.2 (authorized internal catalog; bounded request rate)',
        accept:kind==='image'?'image/*':kind==='sitemap'?'application/xml,text/xml':'text/html'}});
    if(r.status!==200){await r.body?.cancel();return {status:r.status,retryAfter:r.headers.get('retry-after')};}
    const max=kind==='sitemap'?8_000_000:kind==='image'?6_000_000:5_000_000;
    const mime=r.headers.get('content-type')||'';
    if(kind==='image'&&!mime.startsWith('image/')){await r.body?.cancel();return {status:415};}
    const reader=r.body.getReader();
    const parts=[];let length=0;
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>max){await reader.cancel();return {status:413};}
      parts.push(Buffer.from(value));
    }
    const bytes=Buffer.concat(parts);
    return kind==='image'?{status:200,bytes,mime}:{status:200,text:bytes.toString('utf8')};
  };
  async function extract({bytes,mime}){
    if(!engine){
      engine=(async()=>{
        const {pipeline,RawImage,env}=await import('@xenova/transformers');
        env.allowLocalModels=false;
        const model=await pipeline('image-feature-extraction','Xenova/clip-vit-base-patch32');
        return async(bytes,mime)=>(await model(await RawImage.fromBlob(new Blob([bytes],{type:mime})))).data;
      })();
    }
    const vector=await (await engine)(bytes,mime);
    assert(vector?.length===512&&vector.every(Number.isFinite));
    const norm=Math.hypot(...vector);assert(norm>0);
    const q=Int8Array.from(vector,x=>Math.max(-127,Math.min(127,Math.round(127*x/norm))));
    return Buffer.from(q.buffer).toString('base64');
  }
  const proof=await collect({state,base,features,baseCommit:sha,request,parse:parseProducts,priceEvidence:exactOfferPrice,size:captureSize,extract,now,sizeTargets,night});
  await writeFile(file,JSON.stringify(proof)+'\n',{flag:'wx'});
  console.log(JSON.stringify({...proof.report,additions:proof.bundle.products.length,priceCandidates:proof.prices.length+(proof.report.samePagePriceChanged??0),sizeCandidates:proof.sizes.length,unchangedPricesConfirmed:(proof.priceChecks?.length??0)+(proof.report.samePagePriceVerified??0)-(proof.report.samePagePriceChanged??0),nightPageLimit:night.pageLimit,nightRequests:proof.state.night.requests,nextLevel:proof.state.night.level}));
}else{
  const proof=await json(file);
  const release=buildRelease(base,features,sizes,proof,sha,now(),await json(stateFile,emptyState()));
  if(release.catalog!==base)await writeFile('catalog.json',JSON.stringify(release.catalog,null,2)+'\n');
  if(release.vectors!==features)await writeFile('image-features.json',JSON.stringify(release.vectors)+'\n');
  if(release.sizes!==sizes)await writeFile(sizeFile,JSON.stringify(release.sizes)+'\n');
  if(JSON.stringify(await json(stateFile,emptyState()))!==JSON.stringify(release.state))await writeFile(stateFile,JSON.stringify(release.state)+'\n');
  console.log(JSON.stringify(release.counts));
}
