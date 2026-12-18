import assert from 'node:assert/strict';
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {execFileSync} from 'node:child_process';
const valid=code=>typeof code==='string'&&/^\d{13}$/.test(code)&&[...code].reduce((s,d,i)=>s+Number(d)*(i%2?3:1),0)%10===0;
const safe=p=>p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&valid(p.itemCode);
function lostSizes(previous,current){
  const all=data=>[...data.rows,...(data.historicalRows||[])];
  const currentArchive=new Set((current.historicalRows||[]).map(r=>r.pos));
  const byPos=new Map(all(current).map(r=>[r.pos,r]));
  const errors=[];
  if(byPos.size!==all(current).length)errors.push('Duplicate size POS');
  for(const old of all(previous)){
    if(old.sourceType!=='live_page_verified_pos')continue;
    const row=byPos.get(old.pos);
    if(currentArchive.has(old.pos)&&!isDeepStrictEqual(row,{...old,freshness:'previous'}))
      errors.push('Historical size changed: '+old.pos);
    if(row?.sourceType!==old.sourceType || row.sourceUrl!==old.sourceUrl ||
       (old.storageVolumeLiters>0 && !(row.storageVolumeLiters>0)) ||
       ['sizeText','packageText','material'].some(k=>old[k]?.trim() && !row[k]?.trim())){
      errors.push('Previously verified size incomplete or source changed: '+old.pos);
    }
  }
  return errors;
}
export function inspect(previous,current,features){
  const errors=[],rows=current.products||[],seen=new Map();
  if(!rows.length)errors.push('Empty catalog');
  if(rows.some(p=>p.listingStatus==='previously_verified')){
    if(current.fetchFailed>0)errors.push('Incomplete refresh: product fetch failed');
    if(!rows.some(p=>safe(p)&&p.listingStatus!=='previously_verified'))errors.push('No fresh verified products');
  }
  for(const p of rows){
    const code=p.itemCode;
    if(seen.has(code))errors.push('Duplicate POS '+code);
    seen.set(code,p);
    if(p.codeStatus==='normal'&&(!valid(code)||p.itemCodeSource!=='visible_label'))errors.push('Unsafe normal POS '+code);
    if(p.variantAuditVerified&&(!safe(p)||p.imageStatus!=='matched_visible_code'||!p.image))errors.push('Unverified variant '+code);
    if(p.image&&typeof features.features?.[p.image]!=='string')errors.push('Missing image feature '+code);
  }
  if(!current.generatedAt||current.generatedAt!==features.catalogGeneratedAt)errors.push('Catalog/image feature timestamp mismatch');
  for(const p of previous.products||[]){
    if(!safe(p))continue;
    const next=seen.get(p.itemCode);
    if(!next)errors.push('Previously verified POS missing: '+p.itemCode+' '+p.title);
    else if(next.listingStatus==='previously_verified'&&!isDeepStrictEqual(next,{...p,listingStatus:'previously_verified'}))
      errors.push('Historical product changed: '+p.itemCode);
    else if(!safe(next)||['title','url','image','price'].some(k=>p[k]?.trim()&&!next[k]?.trim()))
      errors.push('Previously verified product incomplete: '+p.itemCode);
  }
  return errors;
}
if(process.argv.includes('--self-test')){
  const p={itemCode:'1106010032266',itemCodeSource:'visible_label',verifiedCode:true,codeStatus:'normal',image:'x'};
  const c={generatedAt:'test',products:[p]},f={catalogGeneratedAt:'test',features:{x:'abc'}};
  assert.deepEqual(inspect(c,c,f),[]);
  assert.ok(inspect(c,{...c,products:[]},f).some(e=>e.includes('Previously verified')));
  assert.ok(inspect(c,{...c,products:[p,p]},f).some(e=>e.includes('Duplicate')));
  assert.ok(inspect(c,c,{...f,features:{}}).some(e=>e.includes('Missing image')));
  assert.ok(inspect(c,c,{...f,catalogGeneratedAt:'old'}).some(e=>e.includes('timestamp')));
  assert.ok(inspect({products:[]},{...c,products:[{...p,itemCode:'1106010032267'}]},f).some(e=>e.includes('Unsafe')));
  for(const change of [{verifiedCode:false},{image:''},{title:' '},{price:''}]){
    const original={...p,title:'バッグ',price:'1000'};
    assert.ok(inspect({products:[original]},{...c,products:[{...original,...change}]},f).some(e=>e.includes('incomplete')));
  }
  const size={pos:p.itemCode,sourceType:'live_page_verified_pos',sourceUrl:'product',sizeText:'W10×D10×H10cm',storageVolumeLiters:1};
  const prior={rows:[size]};
  assert.deepEqual(lostSizes(prior,prior),[]);
  for(const rows of [[],[{...size,sizeText:''}],[{...size,storageVolumeLiters:null}],[{...size,sourceUrl:'other'}]]){
    assert.equal(lostSizes(prior,{rows}).length,1);
  }
  console.log('Publish guard self-tests passed.');
}else{
  const previous=JSON.parse(execFileSync('git',['show',(process.argv[2]||'HEAD')+':catalog.json'],{encoding:'utf8',maxBuffer:64*1024*1024}));
  const current=JSON.parse(fs.readFileSync('catalog.json','utf8')),features=JSON.parse(fs.readFileSync('image-features.json','utf8'));
  const errors=inspect(previous,current,features);
  const archived=new Set(current.products.filter(p=>p.listingStatus==='previously_verified').map(p=>p.itemCode));
  const sizes=fs.existsSync('storage-sizes.json')?JSON.parse(fs.readFileSync('storage-sizes.json','utf8')):null;
  if(sizes?.rows.some(r=>archived.has(r.pos))||sizes?.historicalRows?.some(r=>!archived.has(r.pos)))
    errors.push('Historical size partition mismatch');
  // Compare against the same baseline again after rebase. First publication has no sidecar.
  const ref=process.argv[2]||'HEAD';
  if(execFileSync('git',['ls-tree','--name-only',ref,'--','storage-sizes.json'],{encoding:'utf8'}).trim()){
    const prior=JSON.parse(execFileSync('git',['show',ref+':storage-sizes.json'],{encoding:'utf8',maxBuffer:64*1024*1024}));
    errors.push(...lostSizes(prior,sizes));
  }
  if(errors.length){console.error(errors.join('\n'));process.exitCode=1;}else console.log('Catalog publish guard passed.');
}
