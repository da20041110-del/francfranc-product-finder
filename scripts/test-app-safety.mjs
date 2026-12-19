import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync('index.html','utf8');
for(const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) new vm.Script(m[1]);
function section(start,end){const a=html.indexOf(start),b=html.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,start);return html.slice(a,b);}
const source=section('const appDataValidators=new Map();','let catalogProducts=[];');
const codes=section('function getProductCode(p){','function codeWarningText(p){')+section('function validJan(s){','function drawBarcode(s){');
const ctx=vm.createContext({URL,location:{href:'https://example.test/app/'},console});
vm.runInContext(source+codes+';globalThis.api={loadPublicData,getCodeStatus,getProductCode,validJan};',ctx);
const {loadPublicData,getCodeStatus,getProductCode,validJan}=ctx.api;
const good='1106010032266';
assert.equal(validJan(good),true);
assert.equal(getCodeStatus({itemCode:good,itemCodeSource:'visible_label',urlCodeMismatch:true}),'normal');
assert.equal(getCodeStatus({itemCode:good,itemCodeSource:'structured_sku'}),'blocked');
assert.equal(getCodeStatus({itemCode:'1106010032267',itemCodeSource:'visible_label'}),'blocked');
assert.equal(getProductCode({urlItemCode:good}),'');
const saved=new Map();let version='v1',calls=[],invalid=false;
const storage={open:async()=>({match:async u=>saved.get(u)?.clone(),put:async(u,r)=>{saved.set(u,r)}})};
function response(key,v,head=false){return new Response(head?null:JSON.stringify(invalid?{}:key==='catalog.json'?{generatedAt:v,products:[{itemCode:good}]}:{generatedAt:v,features:{x:'abc'}}),{headers:{etag:v}});}
const fetcher=async(u,o)=>{const key=new URL(u).pathname.split('/').pop();calls.push(o.method||'GET');return response(key,version,o.method==='HEAD');};
for(const key of ['catalog.json','image-features.json']){
  version='v1';calls=[];await loadPublicData(key,fetcher,storage);assert.deepEqual(calls,['GET']);
  calls=[];await loadPublicData(key,fetcher,storage);assert.deepEqual(calls,['HEAD']);
  version='v2';calls=[];assert.equal((await loadPublicData(key,fetcher,storage)).generatedAt,'v2');assert.deepEqual(calls,['HEAD','GET']);
  calls=[];await loadPublicData(key,fetcher,{open:async()=>{throw Error('quota')}});assert.deepEqual(calls,['GET']);
  version='v3';invalid=true;await assert.rejects(loadPublicData(key,fetcher,storage),/Invalid product data/);invalid=false;
}
await assert.rejects(loadPublicData('staff-photo.jpg',fetcher,storage),/Unexpected data key/);
// Exercise actual foreground reload closure without a browser or network.
const updater=section('(function installAutoRefresh(){','</script>');
for(const scenario of ['untouched','search','camera','input','hidden']){
 let reloads=0;const listeners={};const el={textContent:'old'};
 const doc={hidden:scenario==='hidden',title:'app',querySelectorAll:()=>[el],addEventListener:(n,f)=>listeners[n]=f};
 const sandbox=vm.createContext({URL,Date,console,document:doc,window:{addEventListener(){}},location:{href:'https://example.test/app/',replace(){reloads++}},imageSearchBusy:scenario==='search',cameraStream:scenario==='camera'?{}:null,cameraGuide:{classList:{contains:()=>false}},selectedPhotoFile:null,catalogQuery:{value:''},jan:{value:''},appDataValidators:new Map(),fetch:async()=>({ok:true,text:async()=>{if(scenario==='input')listeners.pointerdown();return 'new'}}),DOMParser:class{parseFromString(){return {title:'app',querySelector:()=>true,querySelectorAll:()=>[{textContent:'new'}]}}}});
 vm.runInContext(updater,sandbox);await new Promise(r=>setImmediate(r));assert.equal(reloads,scenario==='untouched'?1:0,scenario);
}
console.log('App safety checks passed: syntax, POS rules, both cache paths, storage failure, invalid payload, no photo cache, and foreground reload protection.');

// Test the same link resolver used for text, photo, barcode and related cards.
const resolver=section('const productRoot=', 'function productIdentity(p)');
const link=vm.runInContext(resolver+';productLink',ctx);
const root='https://francfranc.com/products/';
const gray='1105120068479';
for(const itemCode of [gray,'1105120068486','1105120068493','1102020068325']){
  const row=Object.freeze({itemCode,url:root+itemCode});
  assert.equal(link(row).direct,false);
  assert.equal(link(row).href,'https://francfranc.com/search?q='+itemCode);
}
for(const url of [undefined,'','https://francfranc.com/','https://francfranc.com/collections/all',
  'javascript:alert(1)','https://francfranc.com.example.org/products/'+good,
  root+'1105120068462?variant=45959014252567']){
  assert.equal(link({itemCode:gray,url}).direct,false);
}
assert.equal(link({itemCode:good,url:root+good}).href,root+good);
assert.equal(link({itemCode:'1105120068561',url:root+'1105120068561'}).href,root+'1105120068554?variant=45959016579095');
assert.equal(link({itemCode:'1105120068523',url:root+'1105120068523'}).href,root+'1105120068516?variant=45959015202839');
const variant=root+'1101010047050?variant=45959062388759';
for(const itemCode of ['1101010047074',gray,'1105120068523']){
  assert.equal(link({itemCode,url:variant}).href,variant);
}
console.log('Product link checks passed.');
const historical={itemCode:gray,title:'ベルティーク',url:root+gray,listingStatus:'previously_verified'};
const display=vm.runInContext('displayProductTitle',ctx);
assert.match(display(historical),/現在の掲載は未確認/);
assert.equal(display({...historical,listingStatus:undefined}),historical.title);
assert.equal(link(historical).direct,false);
assert.equal(link({...historical,url:variant}).href,variant);
const priceLabel=vm.runInContext('displayPrice',ctx);
const matchLabel=vm.runInContext('barcodeMatchText',ctx);
assert.equal(priceLabel({...historical,price:'3980'}),'過去の参考価格：3,980円');
assert.equal(priceLabel({price:'3980'}),'価格：3,980円');
assert.equal(priceLabel(historical),'過去の参考価格：未取得');
assert.match(matchLabel(historical),/以前に公式ページで照合済みの品番と一致/);
assert.equal(matchLabel({}),'公式ページの品番と一致');

// Focus geometry is applied to native photo pixels, never the letterboxed preview.
const focusRect=vm.runInContext(section('function focusCropRect(', 'function displayedPhotoRect()')+';focusCropRect',ctx);
const rect=(...args)=>({...focusRect(...args)});
assert.deepEqual(rect(960,720,.73,.66,.55),{left:503,top:277,side:396});
assert.deepEqual(rect(720,960,0,0,.50),{left:0,top:0,side:360});
assert.deepEqual(rect(720,960,1,1,.50),{left:360,top:600,side:360});
assert.deepEqual(rect(640,400,.5,.5,1),{left:120,top:0,side:400});
assert.deepEqual(rect(1,1,.5,.5,.25),{left:0,top:0,side:1});
const photoSearch=section('async function runPhotoSearch(outline=null){','const jan=');
assert.ok(photoSearch.indexOf('detectEan13FromPhoto(barcodePhoto)')<photoSearch.indexOf('await focusedSearchPhoto(focus)'));
assert.match(photoSearch,/const searchPhoto=outline\?await outlineBlob\(outline\):focus\?await focusedSearchPhoto\(focus\):photoFile/);
assert.match(photoSearch,/createCropDataUrls\(searchPhoto\)/);
console.log('Photo focus checks passed: original-pixel geometry, edge bounds, barcode precedence and unmodified default source.');

const {readTapMask}=await import('../photo-outline.mjs');
const mask=Uint8Array.from([
  0,0,0,0,0,0,
  0,1,1,0,1,0,
  0,1,1,0,1,0,
  0,0,0,0,0,0
]);
const s=readTapMask(mask,6,4,.2,.3);
assert.deepEqual([s.left,s.top,s.right,s.bottom],[1,1,3,3]);
assert.equal(s.keep[10],0,'do not include separate foreground objects');
assert.equal(readTapMask(mask,6,4,.5,.5),null,'do not infer a selection from background');
assert.equal(readTapMask(mask,6,4,NaN,.5),null);
assert.equal(readTapMask(mask,5,4,.2,.3),null);
assert.equal(readTapMask(new Uint8Array(24).fill(1),6,4,.2,.3),null,'reject whole photo mask');
assert.ok(photoSearch.indexOf('detectEan13FromPhoto(barcodePhoto)')<photoSearch.indexOf('await outlineBlob(outline)'),'barcode priority uses original photo');
console.log('Outline mask checks passed: tap ownership, disconnected region rejection, malformed or broad mask rejection, and original-image POS precedence.');

const autoOutline=section('async function selectOutline(x,y){','function outlineBlob(crop){');
assert.match(autoOutline,/if\(run!==outlineEpoch\|\|!outlineEnabled\|\|imageSearchBusy\)return;/);
assert.match(autoOutline,/if\(!pick\)[\s\S]+?return;/);
assert.equal([...autoOutline.matchAll(/await runPhotoSearch\(pick.cropped\)/g)].length,1);
assert.match(photoSearch,/if\(!outline&&outlineEnabled\)\{\s*outlineEpoch\+\+;/);
assert.match(html,/@media\(prefers-reduced-motion:reduce\)/);
console.log('Tap-to-search checks passed: one result per active tap, stop stale selections, preserve full-photo search and reduced motion.');

const products=JSON.parse(fs.readFileSync(new URL('../catalog.json',import.meta.url),'utf8')).products;
const displayImage=vm.runInContext(section('const verifiedResultImages=','function getCodeStatus(p){')+';resultProductImage',vm.createContext({getProductCode:p=>p.itemCode||''}));
for(const [code,suffix] of [['1108040024938',/_d1_.*_x600\.jpg/],['1111030096303',/_A_x600\.jpg/]]){
  const p=products.find(p=>p.itemCode===code);
  assert.ok(p);
  assert.match(displayImage(p),suffix);
  assert.match(displayImage(p),new RegExp(code));
  assert.equal(displayImage({...p,itemCodeSource:'structured_sku'}),p.image);
  assert.equal(displayImage({...p,imageStatus:'blocked_variant_image_mismatch'}),'');
}
assert.equal(displayImage({itemCode:'1108040024914',image:'existing'}),'existing');
assert.match(photoSearch,/productImage\.src=resultImageUrl/);
assert.match(photoSearch,/productImageFeatures\.get\(p\.image\)/);
assert.match(photoSearch,/height:210px;object-fit:contain/);

const rectStage={width:360,height:500,left:0,top:100};
const rectFrame={width:320,height:320,left:20,top:190,right:340,bottom:510};
const captureEvents=[];
let encode;
const mockCanvas={getContext:()=>({drawImage:(...args)=>captureEvents.push(args)}),toBlob:f=>{encode=f}};
const mockContext=vm.createContext({
  cameraStream:{},cameraMode:'product',pendingCapture:null,imageSearchBusy:false,
  cameraGuide:{classList:{contains:()=>true}},cameraVideo:{videoWidth:1920,videoHeight:1080,readyState:3},
  cameraStage:{getBoundingClientRect:()=>rectStage,querySelector:()=>({getBoundingClientRect:()=>rectFrame})},
  cameraFocusHelp:{textContent:''},cameraCanvas:mockCanvas,
  stopCamera:async()=>{mockContext.pendingCapture=null;mockContext.cameraStream=null;},File,
  handlePhotoFile:(file,message,mode,selection)=>captureEvents.push({file,mode,selection}),
});
const capture=vm.runInContext(section('async function captureCameraFrame(', 'if(libraryPick)')+';captureCameraFrame',mockContext);
await capture({x:1,y:100});
assert.equal(captureEvents.length,0,'ignore outside the frame');
const take=capture({x:100,y:430});
await capture({x:200,y:300});
assert.equal(captureEvents.length,1,'serialize taps while encoding');
encode(new Blob(['jpeg']));
await take;
const chosen=captureEvents[1];
assert.equal(chosen.mode,'product');
assert.ok(Math.abs(chosen.selection.x-.25)<.002 && Math.abs(chosen.selection.y-.75)<.002);
mockContext.cameraStream={};
const cancel=capture({x:100,y:430});
await mockContext.stopCamera();
encode(new Blob(['jpeg']));
await cancel;
assert.equal(captureEvents.length,3,'return before result if camera was closed');
mockContext.cameraStream={};
mockContext.cameraMode='barcode';
const barcodeCapture=capture();
encode(new Blob(['jpeg']));
await barcodeCapture;
assert.equal(captureEvents[4].file.name,'barcode-photo.jpg');
assert.equal(captureEvents[4].selection,null);
assert.match(html,/id="takePhoto" hidden/);
assert.match(html,/takePhoto\.hidden=!barcode/);
assert.match(html,/f===selectedPhotoFile[\s\S]{0,110}selectOutline\(selection.x,selection.y\)/);
console.log('Live camera and result image checks passed: in-frame coordinates, no double capture, close guard, barcode isolation, exact image matches and unchanged model input.');
