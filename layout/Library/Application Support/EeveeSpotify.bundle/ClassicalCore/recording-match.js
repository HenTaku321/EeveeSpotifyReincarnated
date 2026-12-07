// Shared recording verification for browse links and library imports.
(function(root){
 'use strict';
 if (root.SpotifyClassicalRecordingMatch && typeof module === "undefined") return;
 const WorkLibrary=root.SpotifyClassicalWorkLibrary||(typeof require==='function'?require('./work-library.js'):null);
 const VERSION='work-fingerprint-v8';
 const norm=s=>String(s||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const workKey=s=>String(s||'').split('/').pop();
 const names=s=>String(s||'').split(/,\s*|\s+&\s+|;\s*/).map(x=>x.trim()).filter(Boolean);
 const {catalogue,catalogues}=WorkLibrary;
 function artistKey(s){return norm(s).replace(/^(sir|dame|the) /,'').replace(/\b(philharmonic|symphony) orchestra$/,'$1');}
 function workCatalogues(work,recording){return catalogues([work.catalogue,recording.workName,work.title].filter(Boolean).join(' '));}
 // A collection's opus contains its numbered pieces. Missing subdivision text
 // is not a conflict; the complete timing/artist checks still decide the match.
 function compatibleCatalogue(a,b){return a===b||a.startsWith(b+'/')||b.startsWith(a+'/');}
 function catalogueConflict(title,expected){
  const actual=catalogues(title);
  if(expected.length&&actual.length&&!actual.some(a=>expected.some(e=>compatibleCatalogue(a,e))))return true;
  return expected.some(e=>{const family=e.split(' ')[0];return actual.some(a=>a.startsWith(family+' '))&&!actual.some(a=>expected.some(e=>compatibleCatalogue(a,e))&&a.startsWith(family+' '));});
 }
 function artistMatches(name,actual,aliases={}){
  const variants=[name,...(aliases[name]||[])].map(artistKey).filter(Boolean);
  return actual.some(a=>variants.includes(artistKey(a)));
 }
 function near(a,b){return a>0&&b>0&&Math.abs(a-b)<=Math.max(2500,a*.01);}
 function sameDurations(a,b){return a.length===b.length&&a.length>0&&a.every((t,i)=>near(t.durationMs,b[i].ms));}
 // An album fingerprint confirms the edition, not AM's assignment of each
 // movement. Recover a uniquely numbered group using explicit Spotify credits.
 function repairAlbumGroup(work,apple,spotify,aliases){
  if(work.albumScope||!work.composer||!sameDurations(apple.tracks||[],spotify.tracks||[]))return null;
  const expected=catalogues(String(work.catalogue||'').split(' ·')[0]);
  if(!expected.length)return null;
  const all=spotify.tracks||[],indices=[];
  for(let i=0;i<all.length;i++)if(artistMatches(work.composer,all[i].artists||[],aliases)&&catalogues(all[i].name).some(c=>expected.some(e=>compatibleCatalogue(c,e)))&&!catalogueConflict(all[i].name,expected))indices.push(i);
  const current=apple.tracks.map((t,i)=>workKey(t.workId)===workKey(work.id)?i:-1).filter(i=>i>=0);
  if(current.length<2||indices.length<=current.length||!current.every(i=>indices.includes(i))||indices.some((n,i)=>i&&n!==indices[i-1]+1))return null;
  const ordinal=text=>{const v=String(text).match(/:\s*(?:No\.?\s*)?(\d+|[IVXLCDM]+)[.,:](?:\s|$)/)?.[1];if(!v)return 0;if(/^\d+$/.test(v))return Number(v);const n={I:1,V:5,X:10,L:50,C:100,D:500,M:1000};return [...v].reduce((sum,c,i)=>sum+(n[c]<(n[v[i+1]]||0)?-n[c]:n[c]),0);};
  if(indices.some((n,i)=>ordinal(all[n].name)!==i+1))return null;
  return {...apple,tracks:apple.tracks.map((t,i)=>indices.includes(i)?{...t,workId:work.id,workTitle:work.title,composerName:work.composer}:t),groupRepair:{workId:work.id,source:'complete-album fingerprint and numbered Spotify catalogue group',count:indices.length}};
 }
 // Edition annotations can differ between catalogues without changing the
 // underlying album title. Keep work numbers and recording years significant.
 function albumTitleKey(s){return norm(String(s||'').replace(/\((?:live|remastered)\)|\[(?:live|remastered)\]/gi,'').replace(/\s+-\s+(?:live|remastered)$/i,'')).replace(/(\p{L})(\d)/gu,'$1 $2');}
 function candidateScore(candidate,apple){
  const a=albumTitleKey(apple.title),b=albumTitleKey(candidate.name);if(a&&a===b)return 100;
  const aa=new Set(a.split(' ').filter(Boolean)),bb=new Set(b.split(' ').filter(Boolean));
  const shared=[...aa].filter(x=>bb.has(x)).length;
  const numbers=s=>(s.match(/\b\d+\b/g)||[]).join(',');
  return 40*shared/Math.max(aa.size,bb.size,1)-(numbers(a)&&numbers(b)&&numbers(a)!==numbers(b)?20:0);
 }
 function albumTimingAlignment(apple,spotify){
  const a=apple.tracks||[],b=spotify.tracks||[];
  if(a.length<4||a.length!==b.length||!albumTitleKey(apple.title)||albumTitleKey(apple.title)!==albumTitleKey(spotify.name))return false;
  let tight=0,total=0,error=0;
  for(let i=0;i<a.length;i++){
   const am=a[i].durationMs,sm=b[i].ms;if(!(am>0&&sm>0))return false;
   const delta=Math.abs(am-sm);total+=am;error+=delta;if(delta<=2500)tight++;
   // Larger padding/applause differences are allowed only at a known work end,
   // with most of the entire album still matching to within 2.5 seconds.
   const end=!!a[i].workId&&(i===a.length-1||a[i].workId!==a[i+1].workId);
   const limit=end?Math.max(5000,Math.min(30000,am*.05)):5000;
   if(delta>limit)return false;
  }
  return tight>=Math.ceil(a.length*.75)&&error<=total*.01;
 }
 function splitFingerprint(a,b){
  if(a.length<3||b.length<3)return false;
  // Some editions split the choral finale into two or three tracks. Require
  // at least three independently matching blocks and bound all joins to three.
  const memo=new Map();
  function walk(i,j){if(i===a.length&&j===b.length)return 0;if(i>=a.length||j>=b.length)return -1000;
   const key=i+':'+j;if(memo.has(key))return memo.get(key);let best=-1000,am=0;
   for(let x=1;x<=3&&i+x<=a.length;x++){am+=a[i+x-1].durationMs;let sm=0;
    for(let y=1;y<=3&&j+y<=b.length;y++){sm+=b[j+y-1].ms;if(x!==1&&y!==1)continue;if(near(am,sm))best=Math.max(best,1+walk(i+x,j+y));}}
   memo.set(key,best);return best;
  }
  return a.every(t=>t.durationMs>0)&&b.every(t=>t.ms>0)&&walk(0,0)>=3;
 }
 function matchRecording(work,recording,apple,spotify,aliases={}){
  const repaired=repairAlbumGroup(work,apple,spotify,aliases);
  if(repaired){apple=repaired;recording={...recording,meta:String(recording.meta||'').replace(/\d+ tracks?\b/,repaired.groupRepair.count+' tracks')};}
  const key=workKey(work.id),reference=work.albumScope?(apple.tracks||[]):(apple.tracks||[]).filter(t=>workKey(t.workId)===key);
  const expected=work.albumScope?null:String(recording.meta||'').match(/(\d+) tracks?\b/);
  if(!reference.length||(expected&&reference.length!==Number(expected[1])))return {ok:false,reason:'AM 乐章不完整'};
  const all=spotify.tracks||[],cats=workCatalogues(work,recording);
  const fullDurations=sameDurations(apple.tracks||[],all),alignment=albumTimingAlignment(apple,spotify);
  let aligned=false;
  let tracks=work.albumScope?all:cats.length?all.filter(t=>catalogues(t.name).some(c=>cats.some(e=>compatibleCatalogue(c,e)))&&!catalogueConflict(t.name,cats)):[],method=work.albumScope?'album-fingerprint':'catalogue';
  if(work.albumScope&&!sameDurations(reference,tracks)&&!alignment)return {ok:false,reason:'完整专辑曲目或时长不符'};
  if(!sameDurations(reference,tracks)&&!splitFingerprint(reference,tracks)){
   if(fullDurations||alignment){tracks=work.albumScope?all:all.filter((_,i)=>workKey(apple.tracks[i].workId)===key);method=alignment&&!fullDurations?'full-album-boundary':'full-album';aligned=alignment;}
   else {
    // No catalogue on Spotify: only use a unique contiguous fingerprint of the
    // complete work. Short single-movement pieces require full-album evidence.
    const windows=[];
    if(reference.length>=3)for(let start=0;start<all.length;start++){
     const window=all.slice(start,start+reference.length);
     if(window.length===reference.length&&sameDurations(reference,window)&&window.every(t=>!catalogueConflict(t.name,cats)))windows.push(window);
    }
    if(windows.length===1){tracks=windows[0];method='work-fingerprint';}
    else return {ok:false,reason:windows.length>1?'同专辑存在多个相同时长的作品组':'乐章数量或时长不符'};
   }
  }
  if(!work.albumScope&&tracks.some(t=>catalogueConflict(t.name,cats)))return {ok:false,reason:'作品编号不符'};
  const composers=(apple.performers||[]).filter(p=>/composer/i.test(p.role)).map(p=>p.name);
  const explicitArrangement=t=>{
   const person=norm(work.composer).split(' '),family=person.at(-1),given=person[0];
   const credit=String(t.name||'').match(/\barr(?:anged)?\.?\s*(?:by\s+)?([^()]+?)(?:[),]|$)/i)?.[1];
   return !!credit&&norm(credit).split(' ').includes(family)&&(norm(credit).split(' ').includes(given)||norm(credit).split(' ').includes(given?.[0]));
  };
  if(work.composer&&tracks.some(t=>composers.some(c=>artistMatches(c,t.artists||[],aliases))&&!artistMatches(work.composer,t.artists||[],aliases)&&!explicitArrangement(t)))return {ok:false,reason:'曲目作曲家与作品不符'};
  const exact=sameDurations(reference,tracks);
  if(!exact&&!aligned&&!splitFingerprint(reference,tracks))return {ok:false,reason:'乐章数量或时长不符'};
  if(!exact&&!aligned)method+='-split';
  if(new Set(tracks.map(t=>t.uri)).size!==tracks.length||tracks.some(t=>!t.playable))return {ok:false,reason:'重复或不可播放的曲目'};
  const people=names(recording.performer);if(!people.length)return {ok:false,reason:'演奏者缺失'};
  for(const name of people)if(tracks.some(t=>!artistMatches(name,t.artists||[],aliases)))return {ok:false,reason:'演奏者不符：'+name,tracks};
  return {ok:true,tracks,method,...(repaired?{apple:repaired}:{}),fullAlbumMatched:fullDurations||alignment,albumTimingAdjusted:aligned&&!fullDurations,maxDifferenceMs:exact||aligned?Math.max(...tracks.map((t,i)=>Math.abs(t.ms-reference[i].durationMs))):null};
 }
 function workForRecording(recording,apple){
  if(/(?:^|\/)album\/\d+$/.test(String(recording.id||recording.url||'')))return {id:'album/'+recording.albumId,albumScope:true,title:apple.title};
  const fromId=String(recording.id||recording.url||'').match(/(?:^|\/)recording\/(.+)-\d+$/)?.[1]
   ||String(recording.id||'').replace(/-\d+$/,'').replace(/^.*\//,'');
  const workId=recording.workId||((apple.tracks||[]).find(t=>workKey(t.workId)===fromId)?.workId);
  if(workId)return {id:workId,catalogue:recording.workName,title:recording.workName,composer:recording.composer};
  const groups=[...new Set((apple.tracks||[]).map(t=>t.workId).filter(Boolean))];
  return groups.length===1?{id:groups[0],catalogue:recording.workName,title:recording.workName,composer:recording.composer}:null;
 }
 // Recording identity and release identity are different: a box set can contain
 // the right performance without being the album shown by Apple. Keep searching
 // after such a hit, and prefer close timings followed by the least extra music.
 function releaseRank(apple,album,match){
  const full=match.fullAlbumMatched;
  const difference=match.maxDifferenceMs;
  const precise=match.albumTimingAdjusted||(difference!=null&&difference<=2500);
  return [precise?0:1,full?0:1,Math.max(0,(album.tracks||[]).length-match.tracks.length),difference??Infinity];
 }
 function betterRelease(a,b){
  if(!b)return true;
  for(let i=0;i<a.releaseRank.length;i++){if(a.releaseRank[i]!==b.releaseRank[i])return a.releaseRank[i]<b.releaseRank[i];}
  return false;
 }
 function createResolver(adapter,aliases={}){
  const pending=new Map(),cache=new Map();
  const verifiedAliases={...aliases},profileCache=new Map(),identityCache=new Map();
  async function checkPerformerAliases(recording,apple,album,match){
   if((!adapter.artistRole&&!adapter.artistIdentity)||!String(match.reason).startsWith('演奏者不符：'))return false;
   const composers=(apple.performers||[]).filter(p=>/composer/i.test(p.role)).map(p=>p.name);
   const selected=match.tracks||album.tracks||[];
   const actual=[...new Set(selected.flatMap(t=>t.artists||[]))].filter(n=>!composers.some(c=>artistMatches(c,[n],verifiedAliases)));
   let changed=false;
   const profile=async name=>{if(!adapter.artistRole)return null;if(profileCache.has(name))return profileCache.get(name);try{const h=(await adapter.artistRole(name))?.header;profileCache.set(name,h);return h;}catch(e){if(e.paused||e.name==='AbortError'||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;profileCache.set(name,null);return null;}};
   for(const expected of names(recording.performer)){
    if(artistMatches(expected,actual,verifiedAliases))continue;
    let target=null;
    for(const candidate of actual.filter(n=>!names(recording.performer).some(p=>artistMatches(p,[n],verifiedAliases))).slice(0,5)){
     let originalName=candidate;
     if(adapter.artistIdentity){
      if(selected.some(t=>!t.artistCredits)&&adapter.album){const enriched=await adapter.album(album.uri,{artistCredits:true});
       for(const track of selected){const source=enriched.tracks.find(t=>t.uri===track.uri);if(source?.artistCredits)track.artistCredits=source.artistCredits;}
      }
      const credited=selected.filter(t=>(t.artists||[]).includes(candidate));
      const ids=[...new Set(credited.flatMap(t=>(t.artistCredits||[]).filter(a=>a.name===candidate).map(a=>a.uri).filter(Boolean)))];
      if(ids.length===1&&credited.every(t=>t.artistCredits?.some(a=>a.name===candidate&&a.uri===ids[0]))){
       const uri=ids[0];let identity=identityCache.get(uri);
       if(!identityCache.has(uri)){try{identity=await adapter.artistIdentity(uri);}catch(e){if(e.paused||e.name==='AbortError'||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;identity=null;}identityCache.set(uri,identity);}
       if(identity?.uri===uri&&identity.name){
        if(artistMatches(expected,[identity.name],verifiedAliases)){verifiedAliases[expected]=[...new Set([...(verifiedAliases[expected]||[]),candidate,identity.name])];changed=true;break;}
        originalName=identity.name;
       }
      }
     }
     const candidateProfile=await profile(originalName);
     if(!candidateProfile?.id)continue;
     // The canonical English display name on the candidate's Apple identity is
     // direct evidence; an extra fuzzy search for that same name is unnecessary.
     let same=artistMatches(expected,[candidateProfile.name],verifiedAliases);
     if(!same){target ||= await profile(expected);same=!!target?.id&&target.id===candidateProfile.id;}
     if(same){verifiedAliases[expected]=[...(verifiedAliases[expected]||[]),candidate];changed=true;break;}
    }
   }
   return changed;
  }
  async function resolve(work,recording,options={}){
   const sourceId=String(recording.id||recording.url||'');
   const inferred=/\/album\/\d+$/.test(sourceId)?sourceId:sourceId.replace(/-\d+$/,'');
   const key=VERSION+'|catalogue-v3-grouping|'+recording.albumId+'|'+workKey(work?.id||recording.workId||inferred)+'|'+recording.performer;
   if(cache.has(key)&&!WorkLibrary.completeness(work||{},cache.get(key)))return cache.get(key);
   if(pending.has(key))return pending.get(key);
   let fromPersistent=false;
   const task=(async()=>{
    const check=()=>{if(options.isActive?.()===false)throw Object.assign(Error('recording-match-cancelled'),{name:'AbortError'});};
    check();
    const listed=Number(String(recording.meta||'').match(/(\d+) tracks?\b/)?.[1]);
    if(!work?.albumScope&&listed>0&&listed<3&&!work?.completeness?.movements?.length){
     const incomplete=WorkLibrary.completeness(work||{},{tracks:Array(listed)});
     if(incomplete)return {ok:false,work,reason:incomplete,attempts:0,queries:[],rejections:[],version:VERSION};
    }
    if(adapter.readMatch){try{const saved=await adapter.readMatch(key);check();if(saved?.ok&&saved.version===VERSION&&!WorkLibrary.completeness(work||{},saved)){
      if(saved.fullAlbumMatched&&adapter.writeAlbumMapping){const album=await adapter.album(saved.album.uri);check();const match=matchRecording(saved.work||work,recording,saved.apple,album,saved.performerAliases||verifiedAliases);if(match.ok&&match.fullAlbumMatched){fromPersistent=true;return {...saved,...match,album};}}
      else {fromPersistent=true;return saved;}
     }}catch(e){if(e.paused||e.name==='AbortError'||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;}}
    let mapping=null;
    if(adapter.readAlbumMapping){try{mapping=await adapter.readAlbumMapping(String(recording.albumId));check();}catch(e){if(e.paused||e.name==='AbortError')throw e;}}
    if(mapping?.version!==1||![VERSION,'work-fingerprint-v7'].includes(mapping.matchVersion)||String(mapping.appleAlbumId)!==String(recording.albumId)||!mapping.apple?.tracks?.length||!mapping.album?.uri||!(Date.now()-Date.parse(mapping.verifiedAt)<7*86400000))mapping=null;
    let apple=mapping?.apple||await adapter.apple(recording.albumId);work=work?.id?work:workForRecording(recording,apple);
    if(work){const repaired=WorkLibrary.repairReference(work,apple);if(repaired.changed){apple=repaired.apple;recording={...recording,meta:String(recording.meta||'').replace(/\d+ tracks?\b/,repaired.count+' tracks')};}}
    if(!work)return {ok:false,reason:'无法确定 AM 作品组',apple};
    if(mapping){
     try{
      // The server's playability snapshot is not authority for this user's market.
      // The adapter supplies this client's cached/current Spotify album instead.
      const album=await adapter.album(mapping.album.uri);check();
      const mappedAliases={...mapping.performerAliases,...verifiedAliases};
      for(const [name,values]of Object.entries(mapping.performerAliases||{}))mappedAliases[name]=[...new Set([...(verifiedAliases[name]||[]),...values])];
      let match=matchRecording(work,recording,apple,album,mappedAliases);
      if(match.ok&&match.fullAlbumMatched){Object.assign(verifiedAliases,mappedAliases);const rank=releaseRank(apple,album,match);return {ok:true,apple,album,work,...match,releaseRank:rank,edition:'album',attempts:0,queries:[],rejections:[],version:VERSION,performerAliases:{...verifiedAliases},cacheSource:mapping.matchVersion===VERSION?'album-mapping':'album-mapping-revalidated'};}
      if(!match.ok&&['作品编号不符','曲目作曲家与作品不符'].includes(match.reason)&&sameDurations(apple.tracks,album.tracks))return {ok:false,apple,album,work,reason:'AM 作品分组待核实：'+match.reason,attempts:0,queries:[],rejections:[],version:VERSION};
     }catch(e){if(e.paused||e.name==='AbortError'||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;}
     // Refresh AM reference data too if the stored edition no longer verifies.
     apple=await adapter.apple(recording.albumId);
     const repaired=WorkLibrary.repairReference(work,apple);if(repaired.changed)apple=repaired.apple;
    }
    const reference=work.albumScope?(apple.tracks||[]):(apple.tracks||[]).filter(t=>workKey(t.workId)===workKey(work.id));
    const expected=work.albumScope?null:String(recording.meta||'').match(/(\d+) tracks?\b/);
    if(!reference.length||(expected&&reference.length!==Number(expected[1])))return {ok:false,apple,work,reason:'AM 乐章不完整',attempts:0,queries:[],rejections:[],version:VERSION};
    // Repair AM work grouping first. One/two-track excerpts cannot pass the
    // complete-work check: split fingerprint verification needs at least three
    // independent blocks. Keep longer references eligible for split editions.
    const incomplete=reference.length<3?WorkLibrary.completeness(work,{tracks:reference}):'';
    if(incomplete)return {ok:false,apple,work,reason:incomplete,attempts:0,queries:[],rejections:[],version:VERSION};
    const people=names(recording.performer),conductors=(apple.performers||[]).filter(p=>/conductor/i.test(p.role)).map(p=>p.name);
    const lead=people.find(p=>conductors.some(c=>artistMatches(p,[c],aliases)))||people.at(-1)||'';
    const composer=(work.composer||recording.composer||apple.tracks?.find(t=>workKey(t.workId)===workKey(work.id))?.composerName||'').split(' ').at(-1);
    // Use an additional credited soloist to distinguish sessions by the same
    // conductor. This is catalogue metadata, never a hand-maintained name list.
    const soloist=(apple.performers||[]).find(p=>p.name&&p.role&&!/composer|conductor|orchestra|choir|chorus|ensemble/i.test(p.role)&&!artistMatches(p.name,[lead],verifiedAliases))?.name;
    const baseQuery=apple.title+' '+lead;
    // Localized release titles can disappear under an over-specific English
    // query. The artist/composer fallback recalls them; fingerprints still verify.
    const performerQuery=[composer,lead].filter(Boolean).join(' ');
    const exactAlbumQuery='album:"'+String(apple.title||'').replace(/["\\]/g,' ')+'"';
    const queries=[baseQuery,exactAlbumQuery,...(soloist?[baseQuery+' '+soloist]:[]),performerQuery,[composer,workCatalogues(work,recording).join(' '),lead].filter(Boolean).join(' '),[composer,work.title||recording.workName,people[0]].filter(Boolean).join(' ')];
    const score=candidate=>candidateScore(candidate,apple)+8*people.filter(p=>artistMatches(p,Array.isArray(candidate.artists)?candidate.artists:names(candidate.artists),verifiedAliases)).length;
    const seen=new Set(),rejections=[],searched=[];let attempts=0,best=null;
    const finish=()=>({...best,attempts,queries:searched,rejections,version:VERSION,performerAliases:verifiedAliases});
    for(const term of [...new Set(queries)].slice(0,4)){
     let queryAttempts=0;
     check();searched.push(term);const candidates=(await adapter.search(term)).slice();
     if(term!==performerQuery)candidates.sort((a,b)=>score(b)-score(a));
     for(const candidate of candidates){check();if(seen.has(candidate.uri))continue;
      // Localized album credits are only a ranking hint. Fingerprint first,
      // then resolve artist IDs before accepting a recording.
      if(attempts>=12||queryAttempts>=5)break;seen.add(candidate.uri);attempts++;queryAttempts++;
      const album=await adapter.album(candidate.uri);check();let match=matchRecording(work,recording,apple,album,verifiedAliases);
      if(!match.ok&&['作品编号不符','曲目作曲家与作品不符'].includes(match.reason)&&(apple.tracks||[]).length>=3&&sameDurations(apple.tracks,album.tracks)&&albumTitleKey(apple.title)===albumTitleKey(album.name))return {ok:false,apple,album,work,reason:'AM 作品分组待核实：'+match.reason,attempts,queries:searched,rejections,version:VERSION};
      if(!match.ok&&await checkPerformerAliases(recording,apple,album,match))match=matchRecording(work,recording,apple,album,verifiedAliases);
      if(match.ok){
       const rank=releaseRank(apple,album,match);
       const result={ok:true,apple,album,work,...match,releaseRank:rank,edition:rank[0]===0&&rank[1]===0?'album':'recording'};
       if(betterRelease(result,best))best=result;
       // A verified complete album is decisive. A closely titled coupling with
       // one bonus track also avoids an exhaustive hunt; large boxes still wait.
       const compact=match.maxDifferenceMs!=null&&match.tracks.length>=3&&album.tracks.length===match.tracks.length+1&&candidateScore(candidate,apple)>=25;
       if(result.edition==='album'||compact)return finish();
      }else rejections.push({uri:candidate.uri,name:candidate.name,reason:match.reason});
     }
     if(attempts>=12)break;
    }
    if(best)return finish();
    return {ok:false,apple,work,queries:searched,reason:rejections[0]?.reason||'Spotify 未找到相同完整录音',attempts,rejections,version:VERSION};
   })();
   pending.set(key,task);
   try {
    const value=await task;
    if(value.ok){
     cache.set(key,value);
     if(adapter.writeAlbumMapping&&value.fullAlbumMatched&&value.album?.tracks?.length&&value.cacheSource!=='album-mapping'){
      try{await adapter.writeAlbumMapping({version:1,matchVersion:VERSION,appleAlbumId:String(recording.albumId),apple:value.apple,album:value.album,performerAliases:value.performerAliases||{}});}catch(e){if(e.paused||e.name==='AbortError')throw e;}
     }
     if(adapter.writeMatch&&!fromPersistent){try{await adapter.writeMatch(key,value);}catch(_){/* Cache failure must not discard a verified link. */}}
    }
    return value;
   }catch(error){
    const status=Number(error?.upstreamStatus||error?.status);
    if(!error?.paused&&error?.name!=='AbortError'&&!error?.retryable&&[404,410].includes(status)&&(error?.reason||error?.message)==='apple-import-album-http')return {ok:false,reason:'AM 专辑已不可用（HTTP '+status+'）',appleAlbumId:String(recording.albumId),attempts:0,queries:[],rejections:[],version:VERSION};
    throw error;
   }finally{pending.delete(key);}
  }
  return {resolve};
 }
 const api={VERSION,artistMatches,catalogue,catalogues,sameDurations,albumTimingAlignment,splitFingerprint,matchRecording,workForRecording,createResolver};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
 root.SpotifyClassicalRecordingMatch=api;
})(typeof globalThis==='undefined'?this:globalThis);
