// Classical business requests share one adaptive queue; playback is untouched.
(function(root) {
 'use strict';
 if (root.SpotifyClassicalRequestGate && typeof module === "undefined") return;
 const KEY='spotifyClassical.safeRequests.v1';
 const THROTTLE_KEY='spotifyClassical.adaptiveRequests.v1';
 const SLOW_INTERVAL_MS=5000, RECOVERY_INTERVAL_MS=1000, RECOVERY_SUCCESSES=10;
 const cancelled=()=>Object.assign(Error('已暂停，可继续'),{name:'AbortError',paused:true});
 function retryDelay(error,attempt,now=Date.now()) {
  const h=error?.headers||error?.response?.headers||error?.extensions?.http?.headers;
  const raw=h?.get?.('Retry-After')??h?.['retry-after']??h?.['Retry-After']??error?.retryAfter;
  const parsed=raw==null?0:(Number.isFinite(Number(raw))?Number(raw)*1000:Date.parse(raw)-now);
  return Math.max(30000*2**Math.min(attempt,6),Number(error?.retryAfterMs)||0,parsed||0);
 }
 function rateLimited(error) {
  const statuses=[error?.upstreamStatus,error?.status,error?.response?.status,error?.extensions?.http?.status];
  if(statuses.some(s=>Number(s)===429))return true;
  const codes=[error?.code,error?.extensions?.code,error?.reason];
  if(codes.some(c=>/^(?:RATE[_-]?LIMIT(?:ED|_EXCEEDED)?|TOO_MANY_REQUESTS)$/i.test(String(c||''))))return true;
  return /\b(?:rate[ -]?limit(?:ed|ing| exceeded)?|too many requests)\b/i.test(String(error?.message||''));
 }
 function retryable(error) {
  const status=Number(error?.upstreamStatus||error?.status||error?.response?.status||error?.extensions?.http?.status);
  return rateLimited(error)||error?.retryable===true||[408,425,500,502,503,504].includes(status)||/DEADLINE_EXCEEDED|CircuitBreaker|HALF_OPEN|network|fetch failed|Failed to fetch|timeout/i.test(String(error?.message||''));
 }
 function create(owner=root,opts={}) {
  const now=opts.now||Date.now,sleep=opts.sleep||(ms=>new Promise(r=>setTimeout(r,ms)));
  let enabled=true,saved=null;
  try{
   enabled=owner.localStorage?.getItem(KEY)!=='false';
   if(owner.localStorage?.getItem(KEY)==null)owner.localStorage?.setItem(KEY,'true');
   saved=JSON.parse(owner.localStorage?.getItem(THROTTLE_KEY)||'null');
  }catch(_){}
  const previous=opts.state||saved;
  const current=Number(now());
  const recent=previous?.policyVersion===2&&(Number(previous.cooldownUntil)>current||current-Number(previous.savedAt)<15*60*1000);
  // Old snapshots may contain the former mandatory 5s gap: only retain an actual error cooldown.
  let cooldown=recent?Number(previous.cooldownUntil)||0:previous?.reason?Number(previous.nextAt)||0:0;
  let adaptiveInterval=recent&&[0,RECOVERY_INTERVAL_MS,SLOW_INTERVAL_MS].includes(previous.intervalMs)?previous.intervalMs:0;
  let successes=recent?Math.max(0,Number(previous.successes)||0):0;
  let rateLimitCount=recent?Math.max(0,Number(previous.rateLimitCount)||0):0;
  let end=recent?Number(previous.lastEnd)||0:opts.state?.history?.at(-1)?.end??-Infinity;
  let active=false,pumping=false,reason=cooldown>current?String(previous?.reason||'等待服务端冷却'):'',label='',sequence=opts.state?.sequence||0;
  const jobs=[],listeners=new Set(),history=[...(opts.state?.history||[])];
  const interval=()=>enabled?adaptiveInterval:0;
  const nextAt=()=>Math.max(end+interval(),cooldown);
  const state=()=>({policyVersion:2,enabled,active,label,queued:jobs.length,nextAt:nextAt(),cooldownUntil:cooldown,intervalMs:adaptiveInterval,successes,rateLimitCount,lastEnd:end,savedAt:now(),mode:cooldown>now()?'cooldown':interval()?'slow':'normal',reason:cooldown>now()?reason:'',sequence,history:history.slice(-50)});
  function persist(){try{const s=state();delete s.history;owner.localStorage?.setItem(THROTTLE_KEY,JSON.stringify(s));}catch(_){}}
  function publish(){for(const cb of listeners){try{cb(state());}catch(_){}}}
  function recover(){
   if(!adaptiveInterval)return;
   if(++successes<RECOVERY_SUCCESSES)return;
   successes=0;
   adaptiveInterval=adaptiveInterval===SLOW_INTERVAL_MS?RECOVERY_INTERVAL_MS:0;
   if(!adaptiveInterval)rateLimitCount=0;
  }
  async function pump() {
   if(pumping)return;pumping=true;
   try{while(jobs.length){
    for(let i=jobs.length-1;i>=0;i--){const job=jobs[i];if(job.signal?.aborted||job.isActive?.()===false){jobs.splice(i,1);job.reject(cancelled());publish();}}
    if(!jobs.length)break;
    // Ordinary transport retries wait on their own job; they do not slow unrelated requests.
    const eligible=jobs.findIndex(job=>job.notBefore<=now());
    const jobReady=eligible<0?Math.min(...jobs.map(job=>job.notBefore)):now();
    const wait=Math.max(nextAt(),jobReady)-now();
    if(wait>0){publish();await sleep(Math.min(wait,250));continue;}
    const [job]=jobs.splice(eligible,1);
    active=true;label=job.label||'请求';reason='';sequence++;
    const hadThrottle=adaptiveInterval>0||rateLimitCount>0;
    const event={id:sequence,label,write:!!job.write,start:now(),intervalMs:interval()};publish();
    try{const value=await job.fn();recover();job.resolve(value);}catch(error){
     successes=0;
     if(rateLimited(error)){
      cooldown=Math.max(cooldown,now()+retryDelay(error,rateLimitCount,now()));
      rateLimitCount++;
      if(enabled)adaptiveInterval=SLOW_INTERVAL_MS;
      reason=String(error?.message||'服务限流，等待后重试');event.rateLimited=true;
     }
     job.reject(error);
    }finally{
     end=now();event.end=end;history.push(event);if(history.length>100)history.shift();active=false;
     if(hadThrottle||event.rateLimited)persist();
     publish();
    }
   }}finally{pumping=false;publish();}
  }
  async function run(fn,options={}) {
   const attempts=options.write?1:(options.attempts??4);let notBefore=0;
   for(let attempt=0;attempt<attempts;attempt++) {
    try{return await new Promise((resolve,reject)=>{jobs.push({...options,fn,attempt,notBefore,resolve,reject});publish();void pump();});}
    catch(e){
     if(e.paused||!retryable(e)||attempt===attempts-1)throw e;
     notBefore=rateLimited(e)?0:now()+retryDelay(e,attempt,now());
    }
   }
  }
  return {
   run,getState:state,
   subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
   setEnabled(value){enabled=!!value;try{owner.localStorage?.setItem(KEY,String(enabled));}catch(_){}publish();},
   cancelInactive(){for(let i=jobs.length-1;i>=0;i--)if(jobs[i].isActive?.()===false||jobs[i].signal?.aborted){const [job]=jobs.splice(i,1);job.reject(cancelled());}publish();},
  };
 }
 const api={create,retryable,retryDelay,rateLimited};
 root.SpotifyClassicalRequestGate=api;
 root.SpotifyClassicalRequests ||= create(root);
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(globalThis);
