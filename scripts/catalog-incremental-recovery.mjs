// A single owner-controlled issue edit can wake the existing collector when
// GitHub cron misses its start. Never treat issue text as shell or code.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {nextNightRun} from './catalog-incremental-night.mjs';

export const RECOVERY_STALE_MS=90*60_000;
export const SIGNAL_TTL_MS=45*60_000;
export function recoveryEligible(event,state,now){
  if(!Number.isSafeInteger(now)||event?.action!=='edited'||
    event?.sender?.id!==226241167||event?.issue?.id!==7326013764||
    event.issue.number!==70||event.issue.state!=='open'||event.issue.pull_request||
    typeof event.changes?.body?.from!=='string')return false;
  const body=event.issue.body;
  if(typeof body!=='string'||body===event.changes.body.from)return false;
  const m=/^Catalog recovery request: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/.exec(body);
  if(!m)return false;
  const at=Date.parse(m[1]);
  if(!Number.isFinite(at)||new Date(at).toISOString()!==m[1]||at>now||now-at>SIGNAL_TTL_MS)return false;
  if(!state?.night||!Number.isSafeInteger(state.night.lastStart)||now-state.night.lastStart<RECOVERY_STALE_MS)return false;
  // Identical normal collection eligibility: same budget and cooldown.
  try{return !!nextNightRun(state,now)}catch{return false}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const event=JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
    const state=JSON.parse(fs.readFileSync('data/catalog-refresh-progress.json','utf8'));
    process.exitCode=recoveryEligible(event,state,Date.now())?0:1;
  }catch{process.exitCode=1}
}
