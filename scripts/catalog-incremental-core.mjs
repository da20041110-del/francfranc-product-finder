import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { apply } from './apply-verified-catalog-additions.mjs';
import { stage, verifiedRecord } from './stage-verified-catalog-additions.mjs';
import { evaluate, validPos } from './storage-size-core.mjs';

export const ORIGIN='https://francfranc.com';
export const PAGE_LIMIT=24;
export const SITE_REQUEST_LIMIT=64; // sitemap, product, and official images combined
const DAY=86400000;
const LIST_AGE=7*DAY;
const SITEMAP_MAX=12;
const iso=t=>new Date(t).toISOString();
export const emptyState=()=>({version:1,blockedUntil:0,listAt:0,urls:{},seen:{},pending:{}});
export function retryAt(header,now){
  const value=String(header||'').trim();
  const until=/^\d{1,10}$/.test(value)?now+Number(value)*1000:Date.parse(value);
  return Math.max(now+DAY,Number.isFinite(until)?until:0);
}
export function officialResource(s,kind){
  if(typeof s!=='string'||s.length>512)return false;
  try{
    const u=new URL(s);
    if(u.origin!==ORIGIN||u.username||u.password||u.hash)return false;
    if(kind==='sitemap')return u.search.length<140&&/^\/sitemap(?:_[a-z_\d]+)?\.xml$/i.test(u.pathname);
    if(kind==='image')return /^\/cdn\/shop\/(?:files|products)\//.test(u.pathname);
    return !u.search&&/^\/products\/[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(u.pathname);
  }catch{return false;}
}
const parseDate=s=>Date.parse(String(s||''));
export function sitemapEntries(xml,kind){
  const re=kind==='index'?/<sitemap>([\s\S]*?)<\/sitemap>/gi:/<url>([\s\S]*?)<\/url>/gi;
  return [...xml.matchAll(re)].flatMap(([,block])=>{
    const url=block.match(/<loc>\s*([^<]+?)\s*<\/loc>/i)?.[1].replaceAll('&amp;','&');
    if(!officialResource(url,kind==='index'?'sitemap':'product'))return [];
    const stamp=parseDate(block.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i)?.[1]);
    return [[url,Number.isFinite(stamp)&&stamp>0?stamp:0]];
  });
}
export function validateState(s){
  assert(s?.version===1&&Number.isSafeInteger(s.blockedUntil)&&s.blockedUntil>=0&&Number.isSafeInteger(s.listAt)&&s.listAt>=0);
  for(const obj of [s.urls,s.seen,s.pending]){
    assert(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length<=15000);
    for(const [url,v] of Object.entries(obj))assert(officialResource(url,'product')&&Number.isSafeInteger(v)&&v>=0);
  }
  return s;
}
// Neither a new-product rush nor slow audit should starve the other lane.
export function plan(state,known,limit=PAGE_LIMIT,now=Date.now(),baseline=0){
  const order=Object.keys(state.urls).sort((a,b)=>
    (state.seen[a]||0)-(state.seen[b]||0)||state.urls[b]-state.urls[a]||a.localeCompare(b));
  const deferred=order.filter(u=>state.pending[u]&&state.pending[u]<=now).slice(0,Math.floor(limit/3));
  const eligible=order.filter(u=>!state.pending[u]);
  const priority=eligible.filter(u=>!state.seen[u]?!known.has(u)||state.urls[u]>baseline:state.urls[u]>state.seen[u]);
  const front=[...deferred,...priority.slice(0,Math.ceil(limit*2/3)-deferred.length)];
  const picked=new Set(front);
  return [...front,...eligible.filter(u=>!picked.has(u))].slice(0,limit);
}
export async function collect({state,base,features,baseCommit,request,parse,priceEvidence=()=>false,size,extract,now=Date.now}){
  const start=now();
  state=structuredClone(validateState(state));
  const report={pages:0,requests:0,stop:'',deferredImages:0};
  const sizeRows=new Map(),candidates=[],addFeatures={},seenNewCodes=new Set(),usedImages=new Set(Object.keys(features.features));
  const prices=[];
  const byCode=new Map(base.products.map(p=>[p.itemCode,p]));
  const known=new Set(base.products.map(p=>String(p.url||'').split(/[?#]/)[0]));
  const stop=(msg)=>{report.stop=msg;};
  async function get(url,kind){
    assert(officialResource(url,kind));
    if(report.requests>=SITE_REQUEST_LIMIT){stop('request_budget');return null;}
    report.requests++;
    let r;
    try{r=await request(url,kind);}catch{stop('network_error');return null;}
    const status=r?.status;
    if([401,403,429,503].includes(status)){
      state.blockedUntil=retryAt(r.retryAfter,now());
      stop('HTTP_'+status);return null;
    }
    if(status===404||status===410)return {missing:true};
    if(status!==200){stop('HTTP_'+status);return null;}
    return r;
  }
  if(state.blockedUntil>start)stop('cooldown');
  if(!report.stop&&(!state.listAt||start-state.listAt>=LIST_AGE)){
    const map=new Map(),todo=[ORIGIN+'/sitemap.xml'],visited=new Set();
    while(todo.length&&!report.stop){
      const url=todo.shift();
      if(visited.has(url))continue;
      if(visited.size>=SITEMAP_MAX){stop('sitemap_budget');break;}
      visited.add(url);
      const r=await get(url,'sitemap');
      if(!r||r.missing||typeof r.text!=='string'){stop(report.stop||'sitemap_unavailable');break;}
      for(const [product,lastmod] of sitemapEntries(r.text,'products'))
        map.set(product,Math.max(map.get(product)||0,Math.min(lastmod,start)));
      for(const [entry] of sitemapEntries(r.text,'index'))
        if(!visited.has(entry)&&!todo.includes(entry)&&!/\/sitemap_(?:pages|blogs|collections)(?:[_\d.]|$)/i.test(new URL(entry).pathname))todo.push(entry);
    }
    if(!report.stop&&map.size){
      state.urls=Object.fromEntries(map);state.listAt=start;
      state.seen=Object.fromEntries(Object.entries(state.seen).filter(([u])=>map.has(u)));
      state.pending=Object.fromEntries(Object.entries(state.pending).filter(([u])=>map.has(u)));
    }else if(!report.stop)stop('empty_sitemap');
  }
  for(const url of report.stop?[]:plan(state,known,PAGE_LIMIT,start,Date.parse(base.generatedAt))){
    const r=await get(url,'product');
    report.pages++;
    if(!r)break;
    if(r.missing){state.seen[url]=now();delete state.pending[url];continue;}
    const rows=parse(url,r.text);
    const [p]=rows;
    if(rows.length===1&&p?.url===url&&p.itemCodeSource==='visible_label'&&p.verifiedCode&&p.itemCode===p.urlItemCode)size(sizeRows,p,r.text);
    delete state.pending[url];
    if(rows.length===1&&p.url===url&&verifiedRecord(p,Date.parse(base.generatedAt),now()+1)&&p.visibleCodeCandidates?.length===1){
      const old=byCode.get(p.itemCode);
      if(old){
        if(safePriceChange(old,p,features)&&priceEvidence(r.text,p))prices.push({...p,exactOfferPos:p.itemCode});
      }else if(!seenNewCodes.has(p.itemCode)&&!usedImages.has(p.image)&&/^[1-9]\d{0,6}$/.test(p.price)){
        const image=await get(p.image,'image');
        if(report.stop){state.pending[url]=Math.max(state.blockedUntil,now()+DAY);break;}
        if(image&&!image.missing){
          try{
            const vector=await extract(image);
            if(typeof vector==='string'&&Buffer.from(vector,'base64').length===features.dimension){
              candidates.push(structuredClone(p)); addFeatures[p.image]=vector;
              seenNewCodes.add(p.itemCode);usedImages.add(p.image);
            }else {report.deferredImages++;state.pending[url]=now()+DAY;}
          }catch{report.deferredImages++;state.pending[url]=now()+DAY;}
        }else {report.deferredImages++;state.pending[url]=now()+7*DAY;}
      }
    }
    state.seen[url]=now();
  }
  const end=now();
  if(state.blockedUntil<=end)state.blockedUntil=0;
  const sourceGeneratedAt=iso(end), raw={products:candidates,generatedAt:sourceGeneratedAt,fetchFailed:0};
  const bundle=stage(base,features,raw,{...features,catalogGeneratedAt:sourceGeneratedAt,features:addFeatures},baseCommit);
  return {version:1,baseCommit,sourceGeneratedAt,state,bundle,prices,sizes:[...sizeRows.values()].filter(Boolean),report};
}
function safePriceChange(old,p,features){
  return old?.itemCode===p.itemCode&&old.verifiedCode===true&&old.listingStatus!=='previously_verified'&&
    old.url===p.url&&old.title===p.title&&old.image===p.image&&old.currency===p.currency&&
    Object.hasOwn(features.features,p.image)&&typeof p.price==='string'&&
    /^[1-9]\d{0,6}$/.test(p.price)&&String(old.price)!==p.price;
}
export function buildRelease(base,features,sizes,proof,sha,now=Date.now()){
  assert(proof?.version===1&&proof.baseCommit===sha&&proof.bundle?.baseCommit===sha);
  const end=parseDate(proof.sourceGeneratedAt);
  assert(end>Date.parse(base.lastVerifiedAdditionAt||base.generatedAt)&&end<=now+60000&&end>=now-DAY);
  assert(proof.bundle?.sourceGeneratedAt===proof.sourceGeneratedAt&&proof.bundle?.products?.length<=PAGE_LIMIT&&proof.bundle?.fetchFailed===0);
  assert(Array.isArray(proof.prices)&&Array.isArray(proof.sizes)&&proof.prices.length+proof.bundle.products.length<=PAGE_LIMIT&&proof.sizes.length<=PAGE_LIMIT);
  validateState(proof.state);
  assert(Number.isSafeInteger(proof.report?.requests)&&proof.report.requests>=0&&proof.report.requests<=SITE_REQUEST_LIMIT);
  assert(Number.isSafeInteger(proof.report?.pages)&&proof.report.pages>=0&&proof.report.pages<=PAGE_LIMIT);
  let next=proof.bundle.products.length?apply(base,features,proof.bundle):{catalog:base,vectors:features};
  const exactPrices=new Map();
  const baseline=new Map(base.products.map(p=>[p.itemCode,p]));
  assert(baseline.size===base.products.length);
  for(const p of proof.prices){
    assert(verifiedRecord(p,Date.parse(base.generatedAt),end)&&p.visibleCodeCandidates?.length===1&&p.exactOfferPos===p.itemCode&&safePriceChange(baseline.get(p.itemCode),p,features)&&!exactPrices.has(p.itemCode));
    exactPrices.set(p.itemCode,p.price);
  }
  if(exactPrices.size)next={...next,catalog:{...next.catalog,lastVerifiedPriceUpdateAt:proof.sourceGeneratedAt,lastVerifiedPriceUpdateCount:exactPrices.size,
    products:next.catalog.products.map(p=>exactPrices.has(p.itemCode)?{...p,price:exactPrices.get(p.itemCode)}:p)}};
  const known=new Map(next.catalog.products.map(p=>[p.itemCode,p]));
  const seen=new Set();
  const sizeByPos=new Map((sizes.rows||[]).map(r=>[r.pos,r]));
  let sizeChanges=0;
  for(const r of proof.sizes){
    assert(r&&validPos(r.pos)&&!seen.has(r.pos)&&r.sourceType==='live_page_verified_pos'&&parseDate(r.checkedAt)>end-DAY&&parseDate(r.checkedAt)<=end);
    seen.add(r.pos);
    const p=known.get(r.pos);
    if(!p||p.itemCodeSource!=='visible_label'||p.verifiedCode!==true||p.url!==r.sourceUrl)continue;
    const recalculated=evaluate({pos:r.pos,title:r.title,sourceUrl:r.sourceUrl,sizeText:r.sizeText,packageText:r.packageText,material:r.material,checkedAt:r.checkedAt,sourceType:r.sourceType});
    assert(isDeepStrictEqual(recalculated,r));
    const prior=sizeByPos.get(r.pos);
    // First reliable measurement wins unless a later explicit package/folded measure is stronger.
    const rank=r=>!(r?.storageVolumeLiters>0)||r.confidence==='estimated'?0:(r.confidence==='published'?2:1);
    if(rank(r)>rank(prior)){sizeByPos.set(r.pos,r);sizeChanges++;}
  }
  return {...next,state:proof.state,sizes:sizeChanges?{version:1,lastVerifiedSizeAt:proof.sourceGeneratedAt,rows:[...sizeByPos.values()].sort((a,b)=>a.pos.localeCompare(b.pos))}:sizes,
    counts:{added:proof.bundle.products.length,prices:exactPrices.size,sizes:sizeChanges}};
}
