// Run only in the scheduled refresh checkout, before the older variant archive.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {validPos} from './storage-size-core.mjs';

const baseline=file=>JSON.parse(execFileSync('git',['show','HEAD:'+file],{maxBuffer:64*1024*1024}));
const previous=baseline('catalog.json'), old=baseline('image-features.json');
const catalog=JSON.parse(readFileSync('catalog.json')), images=JSON.parse(readFileSync('image-features.json'));
assert(catalog.products.length && catalog.attempted>0,'Empty refresh');
assert.equal(old.catalogGeneratedAt,previous.generatedAt);
assert.equal(images.catalogGeneratedAt,catalog.generatedAt);
for(const key of ['model','dimension','quantization'])assert.equal(images[key],old[key],key);
const seen=new Set(catalog.products.map(p=>p.itemCode));
assert.equal(seen.size,catalog.products.length,'Duplicate fresh POS');
const prior=new Set();
let retained=0;
for(const p of previous.products){
  const code=p.itemCode;
  if(p.verifiedCode!==true || p.itemCodeSource!=='visible_label' || typeof code!=='string' || !validPos(code))continue;
  assert(!prior.has(code),'Duplicate prior POS '+code);
  prior.add(code);
  // A partial or conflicting current row must still reach the publication guard.
  if(seen.has(code))continue;
  if(p.image){
    const vector=old.features[p.image];
    assert(typeof vector==='string' && Buffer.from(vector,'base64').length===images.dimension,'Invalid prior feature '+code);
    if(Object.hasOwn(images.features,p.image))assert.equal(images.features[p.image],vector,'Conflicting feature '+code);
    images.features[p.image]=vector;
  }
  catalog.products.push({...p,listingStatus:'previously_verified'});
  retained++;
}
catalog.found=catalog.products.length;
catalog.uniqueProductPagesFound=new Set(catalog.products.map(p=>p.url)).size;
writeFileSync('catalog.json',JSON.stringify(catalog,null,2)+'\n');
writeFileSync('image-features.json',JSON.stringify(images,null,2)+'\n');
console.log('Retained previously verified products:',retained);
