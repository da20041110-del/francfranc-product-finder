// Offline replay of the 32 missing POS in scheduled run 50170623233.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buildSizeCatalog} from './storage-size-core.mjs';

const missing=new Set(`
1108060044206 1108060041205 1111100047303 1105180036104
1201170024554 1108010011197 1109010009580 1109020004117
1106080061982 1105170078169 1101090076056 1102050077083
1106060055451 1106060055437 1109020019197 1105170079814
1109100032061 1106080063511 1105160075574 1106060055857
1106060056144 1106010032181 1109100032771 1105170082258
1105170082326 1106030044829 1111070075740 1111070076815
1111070076969 1111070078772 1101090079583 1102050077113
`.trim().split(/\s+/));
const read=file=>JSON.parse(readFileSync(file));
const c='catalog.json',f='image-features.json',s='storage-sizes.json';
const published=read(c),vectors=read(f);
const removed=published.products.filter(p=>missing.has(p.itemCode));
assert.equal(removed.length,32);
const dir=mkdtempSync(join(tmpdir(),'verified-replay-'));
const save=(file,value)=>writeFileSync(join(dir,file),JSON.stringify(value));
const load=file=>read(join(dir,file));
const env={...process.env,CANDIDATE_DIR:resolve('data/verified-variant-additions')};
function run(command,args,expected){
  const result=spawnSync(command,args,{cwd:dir,env,encoding:'utf8'});
  if(expected){
    assert.equal(result.status,1);
    assert.match(result.stderr,expected);
  }else assert.equal(result.status,0,result.stderr);
  return result.stderr;
}
const script=(name,expected,...args)=>run(process.execPath,[resolve('scripts/'+name+'.mjs'),...args],expected);
const guard=expected=>script('check-catalog-publish',expected,'HEAD');
const restore=expected=>script('retain-verified-products',expected);
try{
  save(c,published);save(f,vectors);
  // The published baseline had no sidecar. Simulate prior measurements.
  const rows=removed.map(p=>({pos:p.itemCode,sourceType:'live_page_verified_pos',sourceUrl:p.url,
    sizeText:'W100×D100×H100mm',storageVolumeLiters:1,checkedAt:p.checkedAt}));
  save(s,{rows});
  run('git',['init','-q']);
  run('git',['add',c,f,s]);
  run('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','prior']);
  const url='https://francfranc.com/products/1108060041205';
  assert(removed.some(p=>p.url===url));
  const failed=[{url,reason:'HTTP 429 for '+url}];
  const fresh={...published,generatedAt:'fixture',failed,fetchFailed:failed.length,
    variantAudit:{...published.variantAudit,fetchFailed:0},products:published.products.filter(p=>!missing.has(p.itemCode))};
  const images=structuredClone(vectors);
  images.catalogGeneratedAt=fresh.generatedAt;
  for(const p of removed)delete images.features[p.image];
  save(c,fresh);save(f,images);save('storage-size-observed.tmp.json',[]);
  const errors=guard(/Previously verified POS missing/);
  assert.equal(errors.match(/Previously verified POS missing/g).length,32);
  save(f,{...images,dimension:1});restore(/dimension/);save(f,images);
  save(c,{...fresh,products:[]});restore(/Empty refresh/);
  save(c,{...fresh,products:[...fresh.products,fresh.products[0]]});restore(/Duplicate fresh POS/);
  save(c,{...fresh,products:[...fresh.products,{...removed[0],price:''}]});
  restore();guard(/product incomplete/);
  save(c,fresh);save(f,images);restore();restore();
  script('merge-verified-variant-additions');
  script('finalize-storage-sizes');
  const blocked=guard(/Incomplete refresh: product fetch failed/);
  assert.equal(blocked.trim(),'Incomplete refresh: product fetch failed');
  const final=load(c),features=load(f),sizes=load(s);
  assert.deepEqual(final.failed,failed);
  assert.equal(final.fetchFailed,1);
  assert.equal(final.variantAudit.fetchFailed,0);
  assert.equal(final.products.length,published.products.length);
  assert.equal(features.catalogGeneratedAt,final.generatedAt);
  assert.equal(sizes.catalogGeneratedAt,final.generatedAt);
  assert.equal(sizes.historicalRows.length,32);
  assert(!sizes.rows.some(r=>missing.has(r.pos)));
  for(const p of removed){
    assert.deepEqual(final.products.find(q=>q.itemCode===p.itemCode),{...p,listingStatus:'previously_verified'});
    assert.equal(features.features[p.image],vectors.features[p.image]);
    const prior=rows.find(r=>r.pos===p.itemCode);
    assert.deepEqual(sizes.historicalRows.find(r=>r.pos===p.itemCode),{...prior,freshness:'previous'});
  }
  const returned=buildSizeCatalog({products:removed},new Map(),sizes);
  assert.equal(returned.rows.filter(r=>r.freshness==='previous').length,32);
  console.log('Run 50170623233 conditions: 32 restored, main HTTP 429 x1, variant failures 0. PUBLICATION BLOCKED.');
  // Counterfactual control only. The failed run must never pass publication.
  save(c,{...final,failed:[],fetchFailed:0});
  guard();
  console.log('No-fetch-failure control only: publication guard accepted '+final.products.length+' products.');
  save(c,final);
  const archived=final.products.find(p=>missing.has(p.itemCode));
  const changed={...archived,checkedAt:'fixture'};
  save(c,{...final,products:final.products.map(p=>p===archived?changed:p)});guard(/Historical product changed/);save(c,final);
  save(s,{...sizes,rows:[...sizes.rows,...sizes.historicalRows],historicalRows:[]});guard(/partition mismatch/);
  save(s,{...sizes,historicalRows:[]});guard(/size incomplete/);save(s,sizes);
  delete features.features[removed[0].image];save(f,features);guard(/Missing image feature/);

}finally{rmSync(dir,{recursive:true,force:true});}
