import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const valid=code=>typeof code==='string'&&/^\d{13}$/.test(code)&&[...code].reduce((s,d,i)=>s+Number(d)*(i%2?3:1),0)%10===0;
const safe=p=>p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&valid(p.itemCode);
export function inspect(previous,current,features){
  const errors=[],rows=current.products||[],seen=new Set();
  if(!rows.length)errors.push('Empty catalog');
  for(const p of rows){
    const code=p.itemCode;
    if(seen.has(code))errors.push('Duplicate POS '+code);
    seen.add(code);
    if(p.codeStatus==='normal'&&(!valid(code)||p.itemCodeSource!=='visible_label'))errors.push('Unsafe normal POS '+code);
    if(p.variantAuditVerified&&(!safe(p)||p.imageStatus!=='matched_visible_code'||!p.image))errors.push('Unverified variant '+code);
    if(p.image&&typeof features.features?.[p.image]!=='string')errors.push('Missing image feature '+code);
  }
  if(!current.generatedAt||current.generatedAt!==features.catalogGeneratedAt)errors.push('Catalog/image feature timestamp mismatch');
  for(const p of previous.products||[])if(safe(p)&&!seen.has(p.itemCode))errors.push('Previously verified POS missing: '+p.itemCode+' '+p.title);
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
  console.log('Publish guard self-tests passed.');
}else{
  const previous=JSON.parse(execFileSync('git',['show',(process.argv[2]||'HEAD')+':catalog.json'],{encoding:'utf8',maxBuffer:64*1024*1024}));
  const current=JSON.parse(fs.readFileSync('catalog.json','utf8')),features=JSON.parse(fs.readFileSync('image-features.json','utf8'));
  const errors=inspect(previous,current,features);
  if(errors.length){console.error(errors.join('\n'));process.exitCode=1;}else console.log('Catalog publish guard passed.');
}
