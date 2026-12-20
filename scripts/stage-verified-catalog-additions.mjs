import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const schemaFields=['model','dimension','quantization'];
const validCode=s=>typeof s==='string' && /^\d{13}$/.test(s) &&
  [...s].reduce((sum,d,i)=>sum+Number(d)*(i%2?3:1),0)%10===0;
const instant=s=>Date.parse(s||'');
const validFeature=(value,dimension)=>typeof value==='string' &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value) &&
  Buffer.from(value,'base64').length===dimension &&
  Buffer.from(value,'base64').toString('base64')===value;

export function verifiedRecord(p,after,before){
  const pos=p?.itemCode;
  if(!validCode(pos)||p.verifiedCode!==true||p.codeStatus!=='normal'||
     p.itemCodeSource!=='visible_label'||p.imageStatus!=='matched_visible_code'||
     p.listingStatus==='previously_verified'||p.urlCodeMismatch||
     !p.title?.trim()||!/^\d+$/.test(String(p.price))||p.currency!=='JPY'||
     !(instant(p.checkedAt)>after&&instant(p.checkedAt)<=before))return false;
  try{
    const url=new URL(p.url),image=new URL(p.image);
    return [url,image].every(u=>u.origin==='https://francfranc.com'&&!u.username&&!u.password) &&
      url.pathname==='/products/'+pos && !url.search && !url.hash &&
      /^\/cdn\/shop\/(?:files|products)\//.test(image.pathname) &&
      new RegExp('(?:^|[^0-9])'+pos+'(?:[^0-9]|$)').test(image.pathname);
  }catch{return false;}
}
export function stage(base,baseVectors,next,nextVectors,baseCommit){
  const since=instant(base.generatedAt),until=instant(next.generatedAt);
  if(!Number.isFinite(since)||!Number.isFinite(until)||until<since||
     nextVectors.catalogGeneratedAt!==next.generatedAt||baseVectors.catalogGeneratedAt!==base.generatedAt||
     !schemaFields.every(k=>nextVectors[k]===baseVectors[k])||
     baseVectors.dimension!==512||baseVectors.quantization!=='normalized-int8-base64'||
     !Array.isArray(base.products)||!Array.isArray(next.products))
    throw new Error('Catalog and image feature metadata mismatch.');
  const seen=new Set(base.products.map(p=>p.itemCode));
  const used=new Set(base.products.map(p=>p.image).filter(Boolean));
  const counts=new Map();
  for(const p of next.products)counts.set(p.itemCode,(counts.get(p.itemCode)||0)+1);
  const products=[],features={};
  for(const p of next.products){
    if(seen.has(p.itemCode)||counts.get(p.itemCode)!==1||used.has(p.image)||
       !verifiedRecord(p,since,until)||!validFeature(nextVectors.features?.[p.image],baseVectors.dimension))continue;
    used.add(p.image);seen.add(p.itemCode);
    products.push(p);features[p.image]=nextVectors.features[p.image];
  }
  return {type:'verified-additions-for-review',baseCommit,baseGeneratedAt:base.generatedAt,sourceGeneratedAt:next.generatedAt,fetchFailed:next.fetchFailed??null,products,imageFeatures:{model:baseVectors.model,dimension:baseVectors.dimension,quantization:baseVectors.quantization,features}};
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href) runCli();
function runCli(){
if(process.argv.includes('--self-test')){
  const since='2026-12-14T09:05:56Z',until='2026-12-19T00:00:00Z';
  const itemCode='1108040024938';
  const valid={title:'チェア',price:'24800',currency:'JPY',itemCode,verifiedCode:true,codeStatus:'normal',itemCodeSource:'visible_label',imageStatus:'matched_visible_code',checkedAt:'2026-12-18T23:00:00Z',url:'https://francfranc.com/products/'+itemCode,image:'https://francfranc.com/cdn/shop/files/'+itemCode+'_a.jpg'};
  const old={products:[],generatedAt:since},meta={model:'Xenova/clip-vit-base-patch32',dimension:512,quantization:'normalized-int8-base64'};
  const before={...meta,catalogGeneratedAt:since,features:{}};
  const after={...meta,catalogGeneratedAt:until,features:{[valid.image]:Buffer.alloc(512,1).toString('base64')}};
  const pick=(products,base=old,f=after)=>stage(base,before,{products,generatedAt:until,fetchFailed:1},f,'fixture');
  assert.deepEqual(pick([valid]).products,[valid]);
  assert.equal(pick([valid]).fetchFailed,1);
  for(const variant of [{listingStatus:'previously_verified'},{imageStatus:'unknown'},{urlCodeMismatch:true},{url:'https://francfranc.com/products/other'},{image:valid.image.replace(itemCode,'1111030096303')},{checkedAt:since},{codeStatus:'blocked'},{itemCodeSource:'structured_sku'}])
    assert.equal(pick([{...valid,...variant}]).products.length,0);
  assert.equal(pick([valid,valid]).products.length,0);
  assert.equal(pick([valid],{...old,products:[valid]}).products.length,0);
  assert.equal(pick([valid],old,{...after,features:{[valid.image]:'abc'}}).products.length,0);
  assert.throws(()=>pick([valid],old,{...after,catalogGeneratedAt:since}),/metadata mismatch/);
  assert.deepEqual(old.products,[]);
  console.log('Delta staging tests passed.');
}else{
  const ref=process.argv[2]||'HEAD';
  const baseCommit=execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{encoding:'utf8'}).trim();
  const atHead=name=>JSON.parse(execFileSync('git',['show',baseCommit+':'+name],{encoding:'utf8',maxBuffer:64*1024*1024}));
  const current=name=>JSON.parse(fs.readFileSync(name,'utf8'));
  const bundle=stage(atHead('catalog.json'),atHead('image-features.json'),current('catalog.json'),current('image-features.json'),baseCommit);
  const count=bundle.products.length;
  if(count)fs.writeFileSync(process.argv[3]||'verified-catalog-additions.json',JSON.stringify(bundle));
  if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'count='+count+'\n');
  console.log('Verified new products retained for review: '+count);
}
}
