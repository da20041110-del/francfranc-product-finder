import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stage } from './stage-verified-catalog-additions.mjs';

const DATA=['catalog.json','image-features.json'];
const MAX_BUNDLE=1000;
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});
const json=filename=>JSON.parse(fs.readFileSync(filename,'utf8'));
const readGit=(commit,file)=>JSON.parse(git('show',commit+':'+file));

export function apply(base,baseFeatures,bundle){
  if(bundle?.type!=='verified-additions-for-review'||
     bundle.baseGeneratedAt!==base.generatedAt||
     !Array.isArray(bundle.products)||bundle.products.length<1||bundle.products.length>MAX_BUNDLE||
     !Number.isFinite(Date.parse(bundle.sourceGeneratedAt))||
     Date.parse(bundle.sourceGeneratedAt)<=Date.parse(base.lastVerifiedAdditionAt||base.generatedAt)||
     !Number.isSafeInteger(bundle.fetchFailed)||bundle.fetchFailed<0||bundle.fetchFailed>1)
    throw new Error('Bundle is empty, stale, outside the tested failure limit, or not applicable to this baseline.');
  const codes=new Set(base.products.map(p=>p.itemCode));
  if(codes.size!==base.products.length)throw new Error('Existing catalog contains duplicate POS; no change made.');
  const rechecked=stage(base,baseFeatures,
    {products:bundle.products,generatedAt:bundle.sourceGeneratedAt,fetchFailed:bundle.fetchFailed},
    {...bundle.imageFeatures,catalogGeneratedAt:bundle.sourceGeneratedAt},bundle.baseCommit);
  if(!isDeepStrictEqual(rechecked.products,bundle.products)||
     !isDeepStrictEqual(rechecked.imageFeatures,bundle.imageFeatures))
    throw new Error('An addition failed the catalog or image checks; no change made.');
  const available=baseFeatures.features;
  if(!available||base.products.some(p=>p.image&&typeof available[p.image]!=='string')||
     Object.keys(rechecked.imageFeatures.features).some(key=>Object.hasOwn(available,key)))
    throw new Error('Existing image features are incomplete or would be replaced.');
  return {
    catalog:{...base,found:base.products.length+rechecked.products.length,
      lastVerifiedAdditionAt:bundle.sourceGeneratedAt,lastVerifiedAdditionCount:rechecked.products.length,
      products:[...base.products,...rechecked.products]},
    vectors:{...baseFeatures,features:{...available,...rechecked.imageFeatures.features}}
  };
}

function checkBase(bundle,baseRef){
  if(!/^[0-9a-f]{40}$/.test(bundle?.baseCommit||''))
    throw new Error('Invalid source commit.');
  const ref=git('rev-parse','--verify',baseRef+'^{commit}').trim();
  // Permit intervening app-only commits, not any change to the data baseline.
  git('merge-base','--is-ancestor',bundle.baseCommit,ref);
  for(const file of DATA)
    if(git('rev-parse',bundle.baseCommit+':'+file)!==git('rev-parse',ref+':'+file))
      throw new Error('Catalog data changed after acquisition; re-stage against the current baseline.');
  return [readGit(ref,DATA[0]),readGit(ref,DATA[1])];
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href) run();
function run(){
if(process.argv.includes('--self-test')){
  const generatedAt='2026-12-14T09:05:56Z', sourceGeneratedAt='2026-12-20T00:00:00Z';
  const old={itemCode:'1111030096303',title:'Keep',price:'4980',image:'prior.jpg',listingStatus:'previously_verified',checkedAt:generatedAt};
  const base={generatedAt,found:1,fetchFailed:0,products:[old]};
  const itemCode='1108040024938';
  const product={title:'Verified',price:'24800',currency:'JPY',itemCode,verifiedCode:true,codeStatus:'normal',itemCodeSource:'visible_label',imageStatus:'matched_visible_code',checkedAt:'2026-12-19T23:00:00Z',url:'https://francfranc.com/products/'+itemCode,image:'https://francfranc.com/cdn/shop/files/'+itemCode+'_a.jpg'};
  const model={model:'Xenova/clip-vit-base-patch32',dimension:512,quantization:'normalized-int8-base64'};
  const prior={...model,catalogGeneratedAt:generatedAt,features:{'prior.jpg':'existing-vector'}};
  const imageFeatures={...model,features:{[product.image]:Buffer.alloc(512,2).toString('base64')}};
  const bundle={type:'verified-additions-for-review',baseGeneratedAt:generatedAt,sourceGeneratedAt,baseCommit:'fixture',fetchFailed:1,products:[product],imageFeatures};
  const trial=apply(base,prior,bundle);
  assert.equal(trial.catalog.found,2);
  assert.deepEqual(trial.catalog.products,[old,product]);
  assert.deepEqual(base.products,[old]);
  assert.equal(trial.catalog.generatedAt,generatedAt,'do not refresh the full-catalog timestamp');
  assert.equal(trial.catalog.lastVerifiedAdditionAt,sourceGeneratedAt);
  assert.equal(trial.vectors.catalogGeneratedAt,generatedAt);
  assert.equal(trial.vectors.features['prior.jpg'],prior.features['prior.jpg']);
  assert.equal(trial.vectors.features[product.image],imageFeatures.features[product.image]);
  assert.equal(trial.catalog.fetchFailed,base.fetchFailed);
  for(const change of [{products:[]},{products:[product,product]},{baseGeneratedAt:sourceGeneratedAt},{imageFeatures:{...imageFeatures,features:{}}},{fetchFailed:2},{products:[{...product,url:'https://francfranc.com/'}]}])
    assert.throws(()=>apply(base,prior,{...bundle,...change}));
  assert.throws(()=>apply(trial.catalog,trial.vectors,bundle),/stale/);
  assert.throws(()=>apply(base,{...prior,features:{}},bundle),/Existing image features/);
  assert.throws(()=>apply(base,{...prior,features:{...prior.features,[product.image]:'different'}},bundle),/Existing image features/);
  console.log('Delta apply tests passed: preserve all previous data and freshness; reject failed, duplicate, stale, or conflicting additions.');
}else{
  const [, , mode,bundleFile,dir,baseRef='HEAD']=process.argv;
  if(!['--prepare','--verify'].includes(mode)||!bundleFile||!dir)
    throw new Error('Use --prepare or --verify BUNDLE DIRECTORY [BASE_REF]. Prepare only in a new directory.');
  const bundle=json(bundleFile);
  const [base,baseFeatures]=checkBase(bundle,baseRef);
  const next=apply(base,baseFeatures,bundle);
  if(mode==='--prepare'){
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,DATA[0]),JSON.stringify(next.catalog,null,2)+'\n',{flag:'wx'});
    fs.writeFileSync(path.join(dir,DATA[1]),JSON.stringify(next.vectors)+'\n',{flag:'wx'});
  }else{
    assert.deepEqual(json(path.join(dir,DATA[0])),next.catalog);
    assert.deepEqual(json(path.join(dir,DATA[1])),next.vectors);
  }
  console.log('Verified data-only patch: '+bundle.products.length+' additions; existing rows and full generation date unchanged.');
}

}
