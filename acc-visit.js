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
 const box=document.createElement('details');box.style.cssText='position:static;margin:12px auto 84px;padding:8px 12px;max-width:520px;font:12px/1.5 system-ui;color:inherit;text-align:center;';
 const label=document.createElement('summary');label.textContent='利用状況の計測について';box.append(label);
 const p=document.createElement('p');p.textContent='利用日と月ごとに変わるランダムなブラウザー識別子を管理センターへ送信します。氏名・検索内容・POS・画像は送信しません。利用人数の概算のため自動集計します。いつでも停止できます。';box.append(p);
 const option=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.style.cssText='appearance:auto;width:auto;height:auto;min-height:0;margin:4px;';
 try{input.checked=localStorage.getItem(pref)!=='no';}catch{}
 option.append(input,document.createTextNode('利用状況の自動集計を有効にする'));box.append(option);
 input.addEventListener('change',()=>{try{localStorage.setItem(pref,input.checked?'yes':'no');if(!input.checked)localStorage.removeItem(key);else void report();}catch{input.checked=false;}});
 document.body.append(box);void report();
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void report();});
 window.addEventListener('pageshow',()=>void report());
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
}catch{}})();
