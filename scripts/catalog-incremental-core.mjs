import assert from 'node:assert/strict';
import {validateNight,nextNightRun,finishNight,nightPages} from './catalog-incremental-night.mjs';
import { isDeepStrictEqual } from 'node:util';
import { apply } from './apply-verified-catalog-additions.mjs';
import { stage, verifiedRecord } from './stage-verified-catalog-additions.mjs';
import { evaluate, validPos } from './storage-size-core.mjs';
import {exactVariantOffers,shadowVariantOffers,validateVariantOffer} from './catalog-incremental-variant-price.mjs';

import {priceOnlyOffer} from './catalog-incremental-price-only.mjs';

export const ORIGIN='https://francfranc.com';
export const PAGE_LIMIT=48;
export const SITE_REQUEST_LIMIT=64; // sitemap, product, and official images combined
const DAY=86400000;
export const LIST_AGE=2*DAY; // shared complete-list freshness: begin refresh at 48h, consumers expire at 72h
export const SITEMAP_MAX=12; // official sitemap requests per scheduled run
const MAX_SITEMAP_NODES=256;
const MAX_PRODUCT_URLS=15000;
const SITEMAP_ROOT=ORIGIN+'/sitemap.xml';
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
function validateProductTimes(obj){
  assert(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length<=MAX_PRODUCT_URLS);
  for(const [url,v] of Object.entries(obj))assert(officialResource(url,'product')&&Number.isSafeInteger(v)&&v>=0);
}
function productSitemap(url){
  return officialResource(url,'sitemap')&&!/\/sitemap_(?:pages|blogs|collections)(?:[_\d.]|$)/i.test(new URL(url).pathname);
}
export function validateState(s){
  assert(s?.version===1&&Number.isSafeInteger(s.blockedUntil)&&s.blockedUntil>=0&&Number.isSafeInteger(s.listAt)&&s.listAt>=0);
  for(const obj of [s.urls,s.seen,s.pending])validateProductTimes(obj);
  if(s.sizeOnlySeen!==undefined)validateProductTimes(s.sizeOnlySeen);
  if(s.variantPriceSeen!==undefined)validateProductTimes(s.variantPriceSeen);
  validateNight(s.night);
  if(s.sitemapScan!==undefined){
    const x=s.sitemapScan;
    assert(x&&Array.isArray(x.todo)&&x.todo.length>0&&Array.isArray(x.visited));
    assert(x.todo.length+x.visited.length<=MAX_SITEMAP_NODES);
    const all=[...x.todo,...x.visited];
    assert(all.includes(SITEMAP_ROOT)&&new Set(all).size===all.length&&all.every(productSitemap));
    validateProductTimes(x.urls);
  }
  return s;
}
// Neither a new-product rush nor slow audit should starve the other lane.
// The published coverage snapshot is de-duplicated by verified POS. Missing
// size acquisition reuses the same daily request budget. Previously verified
// exact-POS catalog URLs can use a dedicated size-only lane without being
// treated as discovered sitemap pages or used for additions/price changes.
export function buildSizeTargets(base,coverage,sizes){
  if(!coverage)return new Map();
  assert(coverage.version===1&&Array.isArray(coverage.observed)&&Array.isArray(coverage.calculable));
  const observed=new Set(coverage.observed),measured=new Set(coverage.calculable);
  assert(observed.size===coverage.observed.length&&measured.size===coverage.calculable.length&&
    [...observed].every(validPos)&&[...measured].every(pos=>observed.has(pos)));
  for(const r of sizes?.rows||[]){
    if(!validPos(r?.pos))continue;
    observed.add(r.pos);if(r.storageVolumeLiters>0)measured.add(r.pos);
  }
  const targets=new Map();
  for(const p of base.products){
    const pos=p.itemCode;
    if(!validPos(pos)||pos.startsWith('1108')||p.verifiedCode!==true||p.itemCodeSource!=='visible_label'||
       p.listingStatus==='previously_verified'||p.url!==ORIGIN+'/products/'+pos||measured.has(pos))continue;
    targets.set(p.url,observed.has(pos)?1:0);
  }
  return targets;
}
// Common compact retail categories with many size gaps. This is a public
// product-category preference, never an individual store assortment or stock list.
// One third of the size lane retains the normal oldest/first-time order.
const SHELF_SIZE_FAMILIES=new Set(["110111","111101","111107","110517","110606","110211","110408","110601","110203","110502","110608","110503","110109","110512","110604","110602","110209","110506"]);
export function shelfSizePriority(url){
  const code=String(url).split("/").at(-1);
  return validPos(code)&&SHELF_SIZE_FAMILIES.has(code.slice(0,6));
}
export function plan(state,known,limit=PAGE_LIMIT,now=Date.now(),baseline=0,sizeTargets=new Map(),sizeOnly=new Set()){
  const order=Object.keys(state.urls).sort((a,b)=>
    (state.seen[a]||0)-(state.seen[b]||0)||state.urls[b]-state.urls[a]||a.localeCompare(b));
  const deferred=order.filter(u=>state.pending[u]&&state.pending[u]<=now).slice(0,Math.floor(limit/3));
  const eligible=order.filter(u=>!state.pending[u]);
  const priority=eligible.filter(u=>!state.seen[u]?!known.has(u)||state.urls[u]>baseline:state.urls[u]>state.seen[u]);
  // First-time size checks outrank previously unparsed sizes; either waits at least
  // a week after an attempt. Reserve at most one third of the slots, keeping both new/price
  // candidates and oldest-page audit alive. No extra requests or retries.
  const candidates=eligible.filter(u=>sizeTargets.has(u)&&(!state.seen[u]||now-state.seen[u]>=7*DAY));
  const offSitemap=[...sizeOnly].filter(u=>!Object.hasOwn(state.urls,u)&&sizeTargets.has(u)&&!state.pending[u]&&
    (!state.sizeOnlySeen?.[u]||now-state.sizeOnlySeen[u]>=7*DAY)).sort((a,b)=>
      Number(shelfSizePriority(b))-Number(shelfSizePriority(a))||sizeTargets.get(a)-sizeTargets.get(b)||
      (state.sizeOnlySeen?.[a]||0)-(state.sizeOnlySeen?.[b]||0)||a.localeCompare(b));
  const reserved=candidates.length||offSitemap.length?Math.floor(limit/3):0;
  const frontLimit=reserved?Math.max(Math.ceil(limit/2),deferred.length):Math.ceil(limit*2/3);
  const front=[...deferred,...priority.slice(0,frontLimit-deferred.length)];
  const picked=new Set(front);
  const sizeOrder=candidates.filter(u=>!picked.has(u)).sort((a,b)=>sizeTargets.get(a)-sizeTargets.get(b)||
    (state.seen[a]||0)-(state.seen[b]||0)||a.localeCompare(b));
  // Prioritize missing size information in shelf categories without adding requests
  // or retrying a page before the existing cooldown. Never starve other products.
  const preferred=sizeOrder.filter(shelfSizePriority).sort((a,b)=>
    [...SHELF_SIZE_FAMILIES].indexOf(a.split("/").at(-1).slice(0,6))-
    [...SHELF_SIZE_FAMILIES].indexOf(b.split("/").at(-1).slice(0,6))||
    sizeTargets.get(a)-sizeTargets.get(b)).slice(0,Math.ceil(reserved*2/3));
  const preferredSet=new Set(preferred);
  // The new lane uses at most two thirds of the existing 16 size slots.
  // Preserve at least a third for listed, normally queued size pages.
  const extra=offSitemap.slice(0,Math.ceil(reserved*2/3));
  const sizeLane=[...extra,...preferred,...sizeOrder.filter(u=>!preferredSet.has(u))].slice(0,reserved);
  sizeLane.forEach(u=>picked.add(u));
  return [...front,...sizeLane,...eligible.filter(u=>!picked.has(u))].slice(0,limit);
}
export async function collect({state,base,features,baseCommit,request,parse,priceEvidence=()=>false,size,extract,now=Date.now,sizeTargets=new Map(),night=null}){
  const start=now();
  state=structuredClone(validateState(state));
  const report={pages:0,sizeTargetPages:0,sizeOnlyPages:0,requests:0,stop:'',deferredImages:0,sitemapReads:0,sitemapPending:0,sitemapComplete:false,...(night?{variantPricePages:0}:{})};
  const sizeRows=new Map(),candidates=[],addFeatures={},seenNewCodes=new Set(),usedImages=new Set(Object.keys(features.features));
  const prices=[],priceChecks=[],variantOffers=[],shadowOffers=new Map();
  const shadowPriceOnly=new Map();
  let shadowPriceOnlyErrors=0;
  function countPriceOnly(html,p,old){
    try{const candidate=priceOnlyOffer(html,p,old,features,Date.parse(base.generatedAt),now()+1);
      if(candidate)shadowPriceOnly.set(p.itemCode,{changed:String(old.price)!==candidate.price,title:old.title!==p.title,image:old.image!==p.image});
    }catch{shadowPriceOnlyErrors++;/* Diagnostics must not stop normal collection. */}
  }
  const pageLimit=night?.pageLimit??PAGE_LIMIT,requestLimit=night?.requestLimit??SITE_REQUEST_LIMIT;
  if(night){assert(start>=night.startedAt&&start-night.startedAt<60000);assert(isDeepStrictEqual(night,nextNightRun(state,night.startedAt)));}
  const byCode=new Map(base.products.map(p=>[p.itemCode,p]));
  const known=new Set(base.products.map(p=>String(p.url||'').split(/[?#]/)[0]));
  const stop=(msg)=>{report.stop=msg;};
  async function get(url,kind,{sizeOnlyPage=false}={}){
    assert(officialResource(url,kind));
    if(night&&now()+30000>=night.end){stop('night_end');return null;}
    if(report.requests>=requestLimit){stop('request_budget');return null;}
    report.requests++;
    let r;
    try{r=await request(url,kind);}catch{stop('network_error');return null;}
    const status=r?.status;
    if([401,403,429,503].includes(status)){
      state.blockedUntil=retryAt(r.retryAfter,now());
      stop('HTTP_'+status);return null;
    }
    if(status===404||status===410)return {missing:true};
    // A catalog-only variant may now redirect to another variant. Do not follow,
    // do not infer a size, and do not treat it as a completed listing check.
    if(sizeOnlyPage&&[301,302,303,307,308].includes(status))return {missing:true};
    if(status!==200){stop('HTTP_'+status);return null;}
    return r;
  }
  if(state.blockedUntil>start)stop('cooldown');
  if(!report.stop&&(state.sitemapScan||!state.listAt||start-state.listAt>=LIST_AGE)){
    const checkpoint=state.sitemapScan??={todo:[SITEMAP_ROOT],visited:[],urls:{}};
    const found=new Map(Object.entries(checkpoint.urls));
    const seenNodes=new Set([...checkpoint.visited,...checkpoint.todo]);
    while(checkpoint.todo.length&&!report.stop&&report.sitemapReads<SITEMAP_MAX){
      const url=checkpoint.todo[0];
      report.sitemapReads++;
      const r=await get(url,'sitemap');
      if(!r||r.missing||typeof r.text!=='string'){stop(report.stop||'sitemap_unavailable');break;}
      const xml=r.text;
      // A login/error response with status 200 must not become a completed list.
      if(!/<(sitemapindex|urlset)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$/i.test(xml)){
        stop('sitemap_invalid');break;
      }
      const children=[...new Set(sitemapEntries(xml,'index').map(([entry])=>entry))]
        .filter(entry=>productSitemap(entry)&&!seenNodes.has(entry));
      const entries=sitemapEntries(xml,'products');
      const newProducts=new Set(entries.map(([product])=>product).filter(product=>!found.has(product)));
      if(seenNodes.size+children.length>MAX_SITEMAP_NODES||found.size+newProducts.size>MAX_PRODUCT_URLS){
        stop('sitemap_too_large');break;
      }
      for(const [product,lastmod] of entries)found.set(product,Math.max(found.get(product)||0,Math.min(lastmod,start)));
      for(const entry of children)seenNodes.add(entry);
      checkpoint.visited.push(checkpoint.todo.shift());
      checkpoint.todo.push(...children);
    }
    checkpoint.urls=Object.fromEntries(found);
    if(!report.stop&&!checkpoint.todo.length){
      delete state.sitemapScan;
      if(!found.size)stop('empty_sitemap');
      else {
        state.urls=checkpoint.urls;
        state.listAt=start;
        state.seen=Object.fromEntries(Object.entries(state.seen).filter(([u])=>found.has(u)));
        state.pending=Object.fromEntries(Object.entries(state.pending).filter(([u])=>found.has(u)));
        report.sitemapComplete=true;
      }
    }
  }
  report.sitemapPending=state.sitemapScan?.todo.length??0;
  // Partial discovery is never treated as a completed list. Every candidate selected
  // from it must still pass the same live POS, image, price and size checks.
  const partial=state.sitemapScan?.urls??{};
  const scanUrls={...state.urls};
  for(const [url,t] of Object.entries(partial))scanUrls[url]=Math.max(scanUrls[url]||0,t);
  const scanPlan={...state,urls:scanUrls};
  // Only canonical exact-POS URLs that the already-published public catalog
  // independently verified. A completed recent listing is still required.
  // This is NOT a new sitemap, discovery crawl, or retry outside the budget.
  const sizeOnly=new Set();
  if(state.listAt>0&&start-state.listAt<=3*DAY&&!state.sitemapScan){
    for(const p of base.products){
      const pos=p.itemCode;
      if(validPos(pos)&&!pos.startsWith('1108')&&p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&p.listingStatus!=='previously_verified'&&
        p.url===ORIGIN+'/products/'+pos&&sizeTargets.has(p.url)&&!Object.hasOwn(scanUrls,p.url))sizeOnly.add(p.url);
    }
  }
  // In the 24-hour price-first pass, each listed page is visited at most
  // once per 24-hour cycle. Only spare capacity after listed pages goes to size-only POS.
  const nightlyPages=night?nightPages(scanPlan,night):null;
  // Spare daily slots can revisit previously verified, exact canonical
  // variant URLs that are not in the sitemap. This is price/size evidence
  // only, not listing discovery; redirects are never followed.
  const priceOnly=new Set();
  if(night&&nightlyPages.length<pageLimit&&state.listAt>0&&start-state.listAt<=3*DAY&&!state.sitemapScan){
    const candidates=base.products.filter(p=>validPos(p.itemCode)&&p.verifiedCode===true&&p.itemCodeSource==='visible_label'&&
      p.listingStatus!=='previously_verified'&&p.url===ORIGIN+'/products/'+p.itemCode&&!Object.hasOwn(scanUrls,p.url)&&
      (state.variantPriceSeen?.[p.url]||0)<night.start)
      .sort((a,b)=>Number(parseDate(a.priceCheckedAt)>=night.start)-Number(parseDate(b.priceCheckedAt)>=night.start)||
        (state.variantPriceSeen?.[a.url]||0)-(state.variantPriceSeen?.[b.url]||0)||a.url.localeCompare(b.url));
    for(const p of candidates){if(priceOnly.size>=pageLimit-nightlyPages.length)break;priceOnly.add(p.url);}
  }
  const selected=night?[...nightlyPages,...priceOnly]:
    plan(scanPlan,known,pageLimit,start,Date.parse(base.generatedAt),sizeTargets,sizeOnly);
  for(const url of report.stop?[]:selected){
    // A product page withheld by the total request budget was not attempted.
    if(night&&now()+30000>=night.end){stop('night_end');break;}
    if(report.requests>=requestLimit){stop('request_budget');break;}
    const variant=priceOnly.has(url),only=!variant&&sizeOnly.has(url);
    const r=await get(url,'product',{sizeOnlyPage:only||variant});
    report.pages++;
    if(sizeTargets.has(url))report.sizeTargetPages++;
    if(only)report.sizeOnlyPages++;
    if(variant)report.variantPricePages++;
    if(!r)break;
    if(variant){
      (state.variantPriceSeen??={})[url]=now();
      if(!r.missing){
        const rows=parse(url,r.text),[p]=rows;
        if(rows.length===1&&p?.url===url&&p.itemCodeSource==='visible_label'&&p.verifiedCode&&
          p.itemCode===p.urlItemCode&&url===ORIGIN+'/products/'+p.itemCode){
          size(sizeRows,p,r.text);
          const old=byCode.get(p.itemCode);
          if(verifiedRecord(p,Date.parse(base.generatedAt),now()+1)&&p.visibleCodeCandidates?.length===1&&safePriceIdentity(old,p,features)&&priceEvidence(r.text,p)){
            const confirmed={...p,exactOfferPos:p.itemCode};
            if(String(old.price)!==p.price)prices.push(confirmed);else priceChecks.push(confirmed);
          }else if(night)countPriceOnly(r.text,p,old);
        }
      }
      continue;
    }
    if(only){
      // Keep a separate checkpoint so the normal listing progress is unchanged.
      (state.sizeOnlySeen??={})[url]=now();
      if(!r.missing){
        const rows=parse(url,r.text),[p]=rows;
        if(rows.length===1&&p?.url===url&&p.itemCodeSource==='visible_label'&&p.verifiedCode&&
          p.itemCode===p.urlItemCode&&url===ORIGIN+'/products/'+p.itemCode)size(sizeRows,p,r.text);
      }
      continue;
    }
    if(r.missing){state.seen[url]=now();delete state.pending[url];continue;}
    const rows=parse(url,r.text);
    const [p]=rows;
    if(rows.length===1&&p?.url===url&&p.itemCodeSource==='visible_label'&&p.verifiedCode&&p.itemCode===p.urlItemCode)size(sizeRows,p,r.text);
    delete state.pending[url];
    if(rows.length===1&&p.url===url&&verifiedRecord(p,Date.parse(base.generatedAt),now()+1)&&p.visibleCodeCandidates?.length===1){
      const old=byCode.get(p.itemCode);
      if(old){
        if(safePriceIdentity(old,p,features)&&priceEvidence(r.text,p)){
          const confirmed={...p,exactOfferPos:p.itemCode};
          if(String(old.price)!==p.price)prices.push(confirmed);
          else if(night)priceChecks.push(confirmed);
        }else if(night)countPriceOnly(r.text,p,old);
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
    if(night){
      // Reuse only this already-budgeted listed response. No extra fetch.
      for(const offer of exactVariantOffers(url,r.text,byCode,features,iso(now())))variantOffers.push(offer);
      for(const observation of shadowVariantOffers(url,r.text,rows,byCode,features))
        if(!shadowOffers.has(observation.pos)&&shadowOffers.size<2000)shadowOffers.set(observation.pos,observation);
    }
    state.seen[url]=now();
  }
  if(Object.keys(state.seen).length>MAX_PRODUCT_URLS)
    state.seen=Object.fromEntries(Object.entries(state.seen).sort((a,b)=>b[1]-a[1]).slice(0,MAX_PRODUCT_URLS));
  if(Object.keys(state.pending).length>MAX_PRODUCT_URLS)
    state.pending=Object.fromEntries(Object.entries(state.pending).sort((a,b)=>a[1]-b[1]).slice(0,MAX_PRODUCT_URLS));
  if(Object.keys(state.sizeOnlySeen||{}).length>MAX_PRODUCT_URLS)
    state.sizeOnlySeen=Object.fromEntries(Object.entries(state.sizeOnlySeen).sort((a,b)=>b[1]-a[1]).slice(0,MAX_PRODUCT_URLS));
  if(Object.keys(state.variantPriceSeen||{}).length>MAX_PRODUCT_URLS)
    state.variantPriceSeen=Object.fromEntries(Object.entries(state.variantPriceSeen).sort((a,b)=>b[1]-a[1]).slice(0,MAX_PRODUCT_URLS));
  if(night)state.night=finishNight(night,report);
  validateState(state);
  const end=now();
  if(state.blockedUntil<=end)state.blockedUntil=0;
  const sourceGeneratedAt=iso(end), raw={products:candidates,generatedAt:sourceGeneratedAt,fetchFailed:0};
  const bundle=stage(base,features,raw,{...features,catalogGeneratedAt:sourceGeneratedAt,features:addFeatures},baseCommit);
  if(night){
    const normal=new Set([...prices,...priceChecks].map(p=>p.itemCode));
    const counts=new Map();
    for(const p of variantOffers)counts.set(p.pos,(counts.get(p.pos)||0)+1);
    // A primary exact check takes precedence, conflicting evidence is withheld.
    for(let i=variantOffers.length-1;i>=0;i--)if(normal.has(variantOffers[i].pos)||counts.get(variantOffers[i].pos)!==1)variantOffers.splice(i,1);
    report.samePagePriceVerified=variantOffers.length;
    report.samePagePriceChanged=variantOffers.filter(p=>String(byCode.get(p.pos).price)!==p.price).length;
    report.shadowVariantCandidates=shadowOffers.size;
    // Aggregate only, never include candidate price or POS in the proof,
    // publication inputs, or logs. Exclude already-confirmed normal/variant POS.
    for(const pos of normal)shadowPriceOnly.delete(pos);
    for(const r of variantOffers)shadowPriceOnly.delete(r.pos);
    const diagnostic=[...shadowPriceOnly.values()];
    report.shadowPriceOnlyCandidates=diagnostic.length;
    report.shadowPriceOnlyErrors=shadowPriceOnlyErrors;
    report.shadowPriceOnlyChanged=diagnostic.filter(r=>r.changed).length;
    report.shadowPriceOnlyTitle=diagnostic.filter(r=>r.title).length;
    report.shadowPriceOnlyImage=diagnostic.filter(r=>r.image).length;
  }
  return {version:1,baseCommit,sourceGeneratedAt,state,bundle,prices,...(night?{night,priceChecks,variantOffers,shadowVariantOffers:[...shadowOffers.values()]}:{}),sizes:[...sizeRows.values()].filter(Boolean),report};
}
function safePriceIdentity(old,p,features){
  return old?.itemCode===p.itemCode&&old.verifiedCode===true&&old.listingStatus!=='previously_verified'&&
    old.url===p.url&&old.title===p.title&&old.image===p.image&&old.currency===p.currency&&
    Object.hasOwn(features.features,p.image)&&typeof p.price==='string'&&
    /^[1-9]\d{0,6}$/.test(p.price);
}
function safePriceChange(old,p,features){return safePriceIdentity(old,p,features)&&String(old.price)!==p.price;}
export function buildRelease(base,features,sizes,proof,sha,now=Date.now(),priorState=null){
  assert(proof?.version===1&&proof.baseCommit===sha&&proof.bundle?.baseCommit===sha);
  const end=parseDate(proof.sourceGeneratedAt);
  const night=proof.night??null;
  if(night){
    assert(priorState&&isDeepStrictEqual(night,nextNightRun(priorState,night.startedAt)));
    assert(isDeepStrictEqual(proof.state.night,finishNight(night,proof.report)));
    assert(Array.isArray(proof.priceChecks));
  }
  const pageLimit=night?.pageLimit??PAGE_LIMIT,requestLimit=night?.requestLimit??SITE_REQUEST_LIMIT;
  assert(end>Date.parse(base.lastVerifiedAdditionAt||base.generatedAt)&&end<=now+60000&&end>=now-DAY);
  assert(proof.bundle?.sourceGeneratedAt===proof.sourceGeneratedAt&&proof.bundle?.products?.length<=pageLimit&&proof.bundle?.fetchFailed===0);
  assert(Array.isArray(proof.prices)&&Array.isArray(proof.sizes)&&proof.prices.length+(proof.priceChecks?.length??0)+proof.bundle.products.length<=pageLimit&&proof.sizes.length<=pageLimit);
  validateState(proof.state);
  assert(Number.isSafeInteger(proof.report?.requests)&&proof.report.requests>=0&&proof.report.requests<=requestLimit);
  assert(Number.isSafeInteger(proof.report?.pages)&&proof.report.pages>=0&&proof.report.pages<=pageLimit);
  assert(proof.report.sizeTargetPages===undefined||(Number.isSafeInteger(proof.report.sizeTargetPages)&&proof.report.sizeTargetPages>=0&&proof.report.sizeTargetPages<=proof.report.pages));
  assert(proof.report.sizeOnlyPages===undefined||(Number.isSafeInteger(proof.report.sizeOnlyPages)&&proof.report.sizeOnlyPages>=0&&proof.report.sizeOnlyPages<=Math.ceil(Math.floor(pageLimit/3)*2/3)&&proof.report.sizeOnlyPages<=proof.report.sizeTargetPages));
  assert(proof.report.variantPricePages===undefined||(night&&Number.isSafeInteger(proof.report.variantPricePages)&&proof.report.variantPricePages>=0&&proof.report.variantPricePages<=proof.report.pages));
  const {sitemapReads,sitemapPending,sitemapComplete}=proof.report;
  assert(Number.isSafeInteger(sitemapReads)&&sitemapReads>=0&&sitemapReads<=SITEMAP_MAX&&sitemapReads<=proof.report.requests);
  assert(sitemapPending===(proof.state.sitemapScan?.todo.length??0)&&typeof sitemapComplete==='boolean');
  assert(!sitemapComplete||(sitemapReads>0&&!sitemapPending&&proof.state.listAt>0));
  let next=proof.bundle.products.length?apply(base,features,proof.bundle):{catalog:base,vectors:features};
  const exactPrices=new Map();
  const baseline=new Map(base.products.map(p=>[p.itemCode,p]));
  assert(baseline.size===base.products.length);
  for(const p of proof.prices){
    assert(verifiedRecord(p,Date.parse(base.generatedAt),end)&&p.visibleCodeCandidates?.length===1&&p.exactOfferPos===p.itemCode&&safePriceChange(baseline.get(p.itemCode),p,features)&&!exactPrices.has(p.itemCode));
    exactPrices.set(p.itemCode,p.price);
  }
  const checkedPrices=new Set(exactPrices.keys());
  for(const p of proof.priceChecks??[]){
    assert(night&&verifiedRecord(p,Date.parse(base.generatedAt),end)&&p.visibleCodeCandidates?.length===1&&p.exactOfferPos===p.itemCode&&safePriceIdentity(baseline.get(p.itemCode),p,features)&&
      String(baseline.get(p.itemCode).price)===p.price&&!checkedPrices.has(p.itemCode));
    checkedPrices.add(p.itemCode);
  }
  const variants=proof.variantOffers??[];
  assert(Array.isArray(variants)&&variants.length<=Math.min(base.products.length,pageLimit*100));
  if(variants.length)assert(night&&proof.report.samePagePriceVerified===variants.length);
  const variantPages=new Map();
  let changedVariants=0;
  for(const r of variants){
    const recorded=proof.state.seen[r.pageUrl],evidenceAt=parseDate(r.checkedAt);
    assert(night&&validateVariantOffer(r,baseline,features)&&!checkedPrices.has(r.pos)&&
      Number.isSafeInteger(recorded)&&recorded>=night.startedAt&&recorded<=end&&
      evidenceAt>=night.startedAt&&evidenceAt<=recorded&&
      (priorState.seen[r.pageUrl]??0)<night.start&&
      (Object.hasOwn(proof.state.urls,r.pageUrl)||Object.hasOwn(proof.state.sitemapScan?.urls??{},r.pageUrl)));
    variantPages.set(r.pageUrl,(variantPages.get(r.pageUrl)||0)+1);
    assert(variantPages.get(r.pageUrl)<=100&&variantPages.size<=proof.report.pages);
    checkedPrices.add(r.pos);
    if(String(baseline.get(r.pos).price)!==r.price){exactPrices.set(r.pos,r.price);changedVariants++;}
  }
  if(proof.report.samePagePriceVerified!==undefined)assert(proof.report.samePagePriceVerified===variants.length&&proof.report.samePagePriceChanged===changedVariants);
  if(checkedPrices.size)next={...next,catalog:{...next.catalog,
    ...(exactPrices.size?{lastVerifiedPriceUpdateAt:proof.sourceGeneratedAt,lastVerifiedPriceUpdateCount:exactPrices.size}:{}),
    products:next.catalog.products.map(p=>checkedPrices.has(p.itemCode)?{...p,...(exactPrices.has(p.itemCode)?{price:exactPrices.get(p.itemCode)}:{}),...(night?{priceCheckedAt:proof.sourceGeneratedAt}:{})}:p)}};
  const known=new Map(next.catalog.products.map(p=>[p.itemCode,p]));
  const seen=new Set();
  const sizeByPos=new Map((sizes.rows||[]).map(r=>[r.pos,r]));
  let sizeChanges=0;
  for(const r of proof.sizes){
    assert(r&&validPos(r.pos)&&!seen.has(r.pos)&&r.sourceType==='live_page_verified_pos'&&parseDate(r.checkedAt)>end-DAY&&parseDate(r.checkedAt)<=end);
    seen.add(r.pos);
    const p=known.get(r.pos);
    if(!p||p.itemCodeSource!=='visible_label'||p.verifiedCode!==true||p.url!==r.sourceUrl)continue;
    // evaluate() may derive packageText from the original sizeText. Feed the
    // original independent packaging field back to the parser, not its derived
    // output, so a JSON round-trip reproduces the same evidence and provenance.
    const packageText=Object.hasOwn(r,'originalPackageText')?r.originalPackageText:r.packageText;
    assert(packageText===null||typeof packageText==='string','Invalid original package evidence');
    const recalculated=evaluate({pos:r.pos,title:r.title,sourceUrl:r.sourceUrl,sizeText:r.sizeText,packageText,material:r.material,checkedAt:r.checkedAt,sourceType:r.sourceType});
    assert(isDeepStrictEqual(recalculated,r),'Size evidence does not reproduce for '+r.pos);
    const prior=sizeByPos.get(r.pos);
    // First reliable measurement wins unless a later explicit package/folded measure is stronger.
    const rank=r=>!(r?.storageVolumeLiters>0)||r.confidence==='estimated'?0:(r.confidence==='published'?2:1);
    if(rank(r)>rank(prior)){sizeByPos.set(r.pos,r);sizeChanges++;}
  }
  return {...next,state:proof.state,sizes:sizeChanges?{version:1,lastVerifiedSizeAt:proof.sourceGeneratedAt,rows:[...sizeByPos.values()].sort((a,b)=>a.pos.localeCompare(b.pos))}:sizes,
    counts:{added:proof.bundle.products.length,prices:exactPrices.size,sizes:sizeChanges}};
}
