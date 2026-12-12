(()=>{'use strict';try{
const script=document.currentScript,app=script.dataset.app,root=script.dataset.root;
if(location.origin!=='https://da20041110-del.github.io'||![root,root+'index.html'].includes(location.pathname))return;
const pref='acc-consent:'+app,key='acc-metrics:'+app;
let busy=false;
async function report(){
 if(busy||document.visibilityState!=='visible')return;
 busy=true;
 try{
  if(localStorage.getItem(pref)==='no'||navigator.globalPrivacyControl||navigator.doNotTrack==='1')return;
  const day=new Date(Date.now()+32400000).toISOString().slice(0,10),month=day.slice(0,7);
  let entry;try{entry=JSON.parse(localStorage.getItem(key)||'null');}catch{}
  if(!entry||entry.month!==month||!/^[a-f0-9]{32}$/.test(entry.id||'')){
   entry={month,id:Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join(''),last:''};
   localStorage.setItem(key,JSON.stringify(entry));
  }
  if(entry.last===day)return;
  const res=await fetch('https://app-control-center.d-a20041110.workers.dev/api/visit',{method:'POST',mode:'cors',credentials:'omit',headers:{'Content-Type':'text/plain'},body:JSON.stringify({app,id:entry.id}),keepalive:true,referrerPolicy:'no-referrer'});
  if(res.ok&&localStorage.getItem(pref)!=='no'){entry.last=day;localStorage.setItem(key,JSON.stringify(entry));}
 }catch{}finally{busy=false;}
}
function init(){
 const box=document.createElement('details');box.style.cssText='position:static;margin:0 auto 84px;padding:0 12px;max-width:520px;font:12px/1.5 system-ui;color:inherit;text-align:right;';
 const label=document.createElement('summary');label.setAttribute('aria-label','利用状況の計測について');label.style.cssText='display:flex;list-style:none;align-items:center;justify-content:center;width:44px;height:44px;margin-left:auto;cursor:pointer;opacity:.75;';
 const mark=document.createElement('span');mark.setAttribute('aria-hidden','true');mark.textContent='!';mark.style.cssText='display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border:1px solid currentColor;border-radius:50%;font:600 12px/1 system-ui;';label.append(mark);box.append(label);
 const panel=document.createElement('div');panel.style.cssText='border:1px solid currentColor;border-radius:10px;padding:12px;text-align:left;overflow-wrap:anywhere;';box.append(panel);
 const heading=document.createElement('strong');heading.textContent='利用状況について';panel.append(heading);
 const p=document.createElement('p');p.textContent='利用日と月ごとに変わるランダムなブラウザー識別子を管理センターへ送信します。氏名・検索内容・POS・画像は送信しません。利用人数の概算のため自動集計します。いつでも停止できます。';panel.append(p);
 const option=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.style.cssText='appearance:auto;width:auto;height:auto;min-height:0;margin:4px;';
 try{input.checked=localStorage.getItem(pref)!=='no';}catch{}
 option.append(input,document.createTextNode('利用状況の自動集計を有効にする'));panel.append(option);
 input.addEventListener('change',()=>{try{localStorage.setItem(pref,input.checked?'yes':'no');if(!input.checked)localStorage.removeItem(key);else void report();}catch{input.checked=false;}});
 document.body.append(box);void report();
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void report();});
 window.addEventListener('pageshow',()=>void report());
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
}catch{}})();
