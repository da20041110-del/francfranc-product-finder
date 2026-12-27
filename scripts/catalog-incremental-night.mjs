import assert from 'node:assert/strict';
export const NIGHT_LEVELS=[48,72,108,160,200];
export const NIGHT_REQUEST_LIMIT=4800;
export const NIGHT_GAP=8000;
const HOUR=3600000,HALF=30*60000,DAY=24*HOUR;
export function nightWindow(now){
 const jst=new Date(now+9*HOUR),hour=jst.getUTCHours();
 if(hour>=9&&hour<21)return null;
 const day=Date.UTC(jst.getUTCFullYear(),jst.getUTCMonth(),jst.getUTCDate());
 const start=day+12*HOUR-(hour<9?DAY:0);
 return {start,end:start+12*HOUR,slot:Math.floor((now-start)/HALF)};
}
export function validateNight(n){
 if(n===undefined)return;
 assert(n&&Number.isSafeInteger(n.start)&&n.start>=0&&Number.isSafeInteger(n.lastStart)&&n.lastStart>=n.start&&n.lastStart<n.start+12*HOUR);
 assert(nightWindow(n.lastStart)?.start===n.start);
 assert(Number.isSafeInteger(n.requests)&&n.requests>=0&&n.requests<=NIGHT_REQUEST_LIMIT);
 assert(Number.isSafeInteger(n.level)&&n.level>=0&&n.level<NIGHT_LEVELS.length);
 assert(Number.isSafeInteger(n.streak)&&n.streak>=0&&n.streak<=3);
}
export function nextNightRun(state,now){
 validateNight(state.night);
 const window=nightWindow(now);
 if(!window||state.blockedUntil>now||now+30000>=window.end)return null;
 const previous=state.night;
 // No catching up on late schedules or overlapping bursts. A new window
 // inherits the last demonstrated level, but not the prior night's budget.
 if(previous&&(now-previous.lastStart<25*60000||(previous.start===window.start&&nightWindow(previous.lastStart).slot===window.slot)))return null;
 const used=previous?.start===window.start?previous.requests:0;
 const level=previous?.level??0;
 const requestLimit=Math.min(NIGHT_LEVELS[level]+12,NIGHT_REQUEST_LIMIT-used);
 if(requestLimit<=0)return null;
 return {...window,startedAt:now,used,level,streak:previous?.streak??0,
  pageLimit:Math.min(NIGHT_LEVELS[level],requestLimit),requestLimit};
}
export function finishNight(batch,report){
 assert(report.requests<=batch.requestLimit&&report.pages<=batch.pageLimit);
 let level=batch.level,streak=batch.streak;
 if(/^HTTP_(401|403|429|503)$/.test(report.stop)){
   level=Math.max(0,level-1);streak=0;
 }else if(!report.stop&&report.pages===NIGHT_LEVELS[level]&&report.requests>=report.pages){
   if(++streak===4){level=Math.min(level+1,NIGHT_LEVELS.length-1);streak=0;}
 }else if(report.stop&&report.stop!=='night_end'&&report.stop!=='request_budget'){streak=0;}
 return {start:batch.start,lastStart:batch.startedAt,requests:batch.used+report.requests,level,streak};
}
export function nightPages(state,batch){
 return Object.keys(state.urls).filter(url=>(state.seen[url]||0)<batch.start&&(!state.pending[url]||state.pending[url]<=batch.startedAt))
 .sort((a,b)=>Number(state.urls[b]>(state.seen[b]||0))-Number(state.urls[a]>(state.seen[a]||0))||
  state.urls[b]-state.urls[a]||(state.seen[a]||0)-(state.seen[b]||0)||a.localeCompare(b)).slice(0,batch.pageLimit);
}
