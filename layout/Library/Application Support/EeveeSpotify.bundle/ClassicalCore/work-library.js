(function(root){
 'use strict';
 if (root.SpotifyClassicalWorkLibrary && typeof module === "undefined") return;
 const id=value=>String(value||'').split('/').pop();
 const normalized=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 // Preserve every catalogue identifier supplied by the work, including parallel
 // systems (Dvořák B 63 / Op. 33); the first-only API remains for legacy callers.
 function catalogues(value){return [...new Set([...String(value||'').matchAll(/\b(BWV|KV|K|RV|D|B|Hob|Op|WoO|Anh|Hess|Bia)\.?\s*(?:posth\.?\s*)?([IVX]+[a-z]?\/\d+|\d+[a-z]?(?:[/:.]\d+[a-z]?)*)(?:\s*,?\s*(?:No\.?|Nr\.?|N[º°])\s*(\d+[a-z]?))?/gi)].map(m=>m[1].toLowerCase()+' '+m[2].toLowerCase()+(m[3]?'/'+m[3].toLowerCase():'')))];}
 function catalogue(value){return catalogues(value)[0]||'';}
 const baseName=w=>[String(w.catalogue||w.subtitle||'').split(' ·')[0],w.title||w.workName||w.name].filter(Boolean).join(', ');
 const stripTranslation=s=>String(s||'').replace(/[（(][^()（）]*[\u3400-\u9fff][^()（）]*[）)]\s*$/u,'').trim();
 function translation(work,names={}){return names.works?.[id(work.id||work.workId)]||names.works?.[work.id||work.workId]||(/^bwv /.test(catalogue(work.catalogue))?names.works?.[catalogue(work.catalogue).slice(4)]:'')||'';}
 function folderName(work,names={}){const chinese=translation(work,names);return baseName(work)+(chinese?'('+chinese+')':'');}
 function validTranslation(text){return !!String(text||'').trim()&&/[\u3400-\u9fff]/.test(text)&&!/[\r\n|]/.test(text)&&String(text).length<=160;}
 function sameWork(a,b){if(id(a.id||a.workId)&&id(a.id||a.workId)===id(b.id||b.workId))return true;return normalized(a.composer)===normalized(b.composer)&&catalogue(a.catalogue)===catalogue(b.catalogue)&&normalized(a.title||a.workName||a.name)===normalized(b.title||b.workName||b.name);}
 function fingerprints(item){return item.trackDetails||[];}
 function performanceRelation(a,b,aliases={}){
  if(a.tracks?.length&&a.tracks.join(',')===b.tracks?.join(','))return 'same';
  if(a.spotifyAlbumUri&&a.spotifyAlbumUri===b.spotifyAlbumUri)return 'same';
  const canonical=n=>{const name=normalized(n).replace(/^(sir|dame|the) /,'').replace(/philharmonic orchestra/g,'philharmonic');for(const [k,v]of Object.entries(aliases))if([k,...v].some(x=>normalized(x)===normalized(n)))return normalized(k);return name;};
  const people=x=>[...new Set((x.people||[]).map(canonical))].sort().join('|');
  const pa=people(a),pb=people(b);
  if(!pa||!pb)return 'uncertain';
  if(pa!==pb){const aa=new Set(pa.split('|')),bb=new Set(pb.split('|'));
   const overlaps=[...aa].some(p=>bb.has(p)),x=fingerprints(a),y=fingerprints(b);
   if(overlaps&&x.length&&x.length===y.length&&x.every((t,i)=>t.ms>0&&y[i].ms>0&&Math.abs(t.ms-y[i].ms)<=2500))return 'uncertain';
   return 'distinct';
  }
  if(a.sessionYear&&b.sessionYear&&a.sessionYear!==b.sessionYear)return 'distinct';
  const x=fingerprints(a),y=fingerprints(b);if(!x.length||!y.length)return 'uncertain';
  if(x.length===y.length&&x.every((t,i)=>t.ms>0&&y[i].ms>0&&Math.abs(t.ms-y[i].ms)<=Math.max(2500,t.ms*.005)))return 'same';
  const sum=ts=>ts.reduce((n,t)=>n+(t.ms||0),0),total=sum(x);
  if(total>0&&Math.abs(total-sum(y))<Math.max(5000,total*.015))return 'uncertain';
  return 'distinct';
 }
 function completeness(work,item){
  const rule=work.completeness;
  if(!rule)return '';
  const n=item.tracks?.length||0;
  if(rule.exact&&n!==rule.exact)return `完整作品应有 ${rule.exact} 首，当前 ${n} 首`;
  if(rule.minimum&&n<rule.minimum)return `完整作品至少 ${rule.minimum} 首，当前 ${n} 首`;
  return '';
 }
 function collectionEvidence(work,item){
  const expected=catalogues(String(work.catalogue||'').split(' ·')[0]);
  if(!expected.length)return '';
  const positive=(item.tracks||[]).some(t=>catalogues(t.name||t.original).some(a=>expected.some(e=>a===e||a.startsWith(e+'/')||e.startsWith(a+'/'))));
  return positive?'':'收录前缺少可核对的作品编号，暂不采用 AM 分组';
 }
 function repairReference(work,apple){
  const known=new Set([id(work.id),...(work.sourceIds||[]).map(id)]);
  let aliased=false;const tracks=(apple.tracks||[]).map(t=>{if(known.has(id(t.workId))&&id(t.workId)!==id(work.id)){aliased=true;return {...t,workId:work.id};}return t;});
  if(aliased)apple={...apple,tracks};
  const expected=work?.completeness?.movements||[],n=expected.length,original={apple,changed:aliased,count:tracks.filter(t=>id(t.workId)===id(work.id)).length};
  if(n<2||n>64)return original;
  if(tracks.filter(t=>known.has(id(t.workId))).length===n)return original;
  const number=text=>{const match=String(text||'').match(/^No\.?\s*([IVX]+|\d+)[.,: ]/i);if(!match)return 0;if(/^\d+$/.test(match[1]))return Number(match[1]);const values={I:1,V:5,X:10};let count=0;for(let i=0;i<match[1].length;i++){const a=values[match[1][i].toUpperCase()],b=values[match[1][i+1]?.toUpperCase()]||0;count+=a<b?-a:a;}return count;};
  const candidates=[];
  for(let start=0;start+n<=tracks.length;start++){
   const window=tracks.slice(start,start+n);if(window.some((t,i)=>number(t.movement||t.title)!==i+1))continue;
   if(window.filter(t=>known.has(id(t.workId))).length<Math.ceil(n*.75))continue;
   if(window.some((t,i)=>!known.has(id(t.workId))&&!normalized(t.movement||t.title).includes(normalized(expected[i].split(/\.\s*(?:op|WoO)\b/i)[0]))))continue;
   candidates.push(start);
  }
  if(candidates.length!==1)return original;
  const start=candidates[0];return {changed:true,count:n,apple:{...apple,tracks:tracks.map((t,i)=>i>=start&&i<start+n?{...t,workId:work.id}:t),groupRepair:{workId:work.id,start,count:n,source:work.completeness.source}}};
 }
 function createStore(owner=root){
  let opening;
  const open=()=>opening||=(new Promise((resolve,reject)=>{if(!owner.indexedDB){reject(Error('收录任务需要 IndexedDB，未保存前不会写入音乐库'));return;}const r=owner.indexedDB.open('spotifyClassical.library',1);r.onupgradeneeded=()=>r.result.createObjectStore('records',{keyPath:'key'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('收录数据库被占用'));}));
  async function operation(mode,key,value){const db=await open();return new Promise((resolve,reject)=>{let result;const tx=db.transaction('records',mode),store=tx.objectStore('records'),r=mode==='readonly'?store.get(key):store.put({key,value});r.onsuccess=()=>{result=r.result?.value;};tx.oncomplete=()=>resolve(mode==='readonly'?result:true);tx.onerror=()=>reject(tx.error||Error('收录进度保存失败'));tx.onabort=()=>reject(tx.error||Error('收录进度未保存'));});}
  return {get:key=>operation('readonly',key),put:(key,value)=>operation('readwrite',key,value)};
 }
 const api={id,normalized,catalogue,catalogues,baseName,stripTranslation,translation,folderName,validTranslation,sameWork,performanceRelation,completeness,collectionEvidence,repairReference,createStore};root.SpotifyClassicalWorkLibrary=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(globalThis);
