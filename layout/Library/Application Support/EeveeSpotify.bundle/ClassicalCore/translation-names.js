(function(root){
 'use strict';
 if (root.SpotifyClassicalTranslationNames && typeof module === "undefined") return;
 const key=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
 function createClient(owner=root){
  let loading=null;
  async function config(){
   if(!owner.MITMRepositoryApi){
    loading ||= owner.fetch('/extensions/mitm-lyrics-app/repository-api.js').then(async r=>{
     if(!r.ok)throw Error('无法加载歌词服务连接设置');(0,eval)(await r.text());
    }).catch(e=>{loading=null;throw e;});
    await loading;
   }
   if(!owner.MITMRepositoryApi?.getConfigAsync)throw Error('请先在歌词编辑器配置服务端');
   return owner.MITMRepositoryApi.getConfigAsync();
  }
  async function requestNow(method,body,path){
   const c=await config();if(!c?.base||!c.token)throw Error('请先在歌词编辑器配置服务端');
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),path==='/translate/classical-titles'?150000:path==='/translate/artists'?110000:12000);
   try {const r=await owner.fetch(c.base.replace(/\/+$/,'')+path,{method,headers:{'Content-Type':'application/json','X-MITM-Lyrics-Token':c.token},body:body?JSON.stringify(body):undefined,signal:controller.signal});
    const data=await r.json();if(!r.ok||data.ok!==true)throw Object.assign(Error((path==='/classical/library'?'我的古典乐：':'译名词库：')+(data.reason||r.status)),{status:r.status,retryAfter:r.headers?.get?.('Retry-After')});return data;
   }finally{clearTimeout(timer);}
  }
  function request(method,body,path='/translate/glossary',options={}) {
   const fn=()=>requestNow(method,body,path),gate=owner.SpotifyClassicalRequests;
   const label=path==='/classical/library'?'我的古典乐':path.startsWith('/classical/albums')?'专辑对应缓存':path==='/translate/artists'?'LLM 艺人译名':path==='/translate/classical-titles'?'LLM 乐章译名':path==='/translate/text'?'中文译名':'译名词库';
   return gate?gate.run(fn,{...options,label,write:method==='PUT'||method==='POST'}):fn();
  }
  return {library:body=>request(body?'POST':'GET',body,'/classical/library'),
   async titleBatch(items,options){return (await request('POST',{items,target:'zh-CN'},'/translate/classical-titles',options)).entries;},
   async titles(work,titles,options){return (await request('POST',{composer:work.composer,work:work.title,titles,target:'zh-CN'},'/translate/classical-titles',options)).entries;},
   async artists(names,options){return (await request('POST',{names,target:'zh-CN'},'/translate/artists',options)).entries;},async merge(entries,options){return (await request('POST',{entries},'/translate/glossary',options)).entries;},async album(id,options){return (await request('GET',null,'/classical/albums?appleAlbumId='+encodeURIComponent(id),options)).mapping;},async saveAlbum(mapping,options){return (await request('PUT',mapping,'/classical/albums?appleAlbumId='+encodeURIComponent(mapping.appleAlbumId),options)).mapping;},async load(options){return (await request('GET',null,undefined,options)).entries;},async save(source,translation){return (await request('PUT',{source,translation,target:'zh-CN'})).entry;},async translate(text,options){return (await request('POST',{text,target:'zh-CN'},'/translate/text',options)).translation;}};
 }
 function lookup(names,source){const id=key(source);return Object.entries(names||{}).reverse().find(([s])=>key(s)===id)?.[1]||'';}
 // Alias groups contain verified full identities; never infer an identity from a surname.
 function variants(source,aliases={}){
  const values=new Map([[key(source),source]]);let changed=true;
  while(changed){changed=false;for(const [canonical,others]of Object.entries(aliases)){
   const group=[canonical,...others];if(!group.some(name=>values.has(key(name))))continue;
   for(const name of group)if(!values.has(key(name))){values.set(key(name),name);changed=true;}
  }}return [...values.values()];
 }
 function lookupArtist(names,source,aliases={}){
  const direct=lookup(names,source);
  if(direct&&key(direct)!==key(source))return direct;
  const rows=variants(source,aliases).map(name=>({name,value:lookup(names,name)}));
  // Retaining the original spelling is a fallback, not a translation that
  // should hide a later verified name under a full-identity alias.
  const translated=[...new Set(rows.filter(r=>r.value&&key(r.value)!==key(r.name)).map(r=>r.value))];
  if(translated.length)return translated.length===1?translated[0]:'';
  const matches=[...new Set(rows.map(r=>r.value).filter(Boolean))];
  return direct||(matches.length===1?matches[0]:'');
 }
 const hasChinese=s=>/[\u3400-\u9fff]/u.test(s||'');
 function artistTranslation(names,source){
  const manual=lookupArtist(names.translations,source,names.aliases);
  if(hasChinese(manual))return manual;
  const reviewed=variants(source,names.aliases).map(n=>lookup(names.translations,n)).filter(hasChinese);
  if(new Set(reviewed).size>1)return '';
  return lookupArtist(names.automaticTranslations,source,names.aliases)||manual;
 }
 // Keep machine provenance separate. Loading a manual name later always wins,
 // including a translation attached to a verified full-identity alias.
 function applyAutomatic(names,entries){
  names.automaticNames={...names.automaticNames};names.automaticTranslations={};
  for(const e of entries||[])if(e?.provider==='llm'&&e.source)names.automaticNames[key(e.source)]=e;
  for(const e of Object.values(names.automaticNames))if(e.status==='translated'&&hasChinese(e.translation)&&Date.now()-Date.parse(e.updatedAt)<30*86400000)names.automaticTranslations[e.source]=e.translation;
 }
 async function translateMissing(adapter,items,names,check=()=>{}){
  if(!adapter.translateArtists)return [];
  applyAutomatic(names,[]);
  const requests=new Map();
  for(const item of items){names.aliases={...names.aliases,...item.performerAliases};}
  for(const item of items)for(const source of [...(item.people||[]),...(item.conductors||[]),...(item.ensembles||[])]){
   if(hasChinese(artistTranslation(names,source)))continue;
   const cached=names.automaticNames?.[key(source)];
   if(cached?.status==='unresolved'&&Date.now()-Date.parse(cached.updatedAt)<6*3600000)continue;
   const role=(item.conductors||[]).includes(source)?'conductor':(item.ensembles||[]).includes(source)?'ensemble':'performer';
   const prior=requests.get(key(source));
   if(!prior||prior.role==='performer')requests.set(key(source),{source,role,aliases:variants(source,names.aliases).filter(s=>key(s)!==key(source)).slice(0,8)});
  }
  if(!requests.size||Date.now()<(names.automaticRetryAfter||0))return [];
  const rows=[...requests.values()],results=[];
  for(let offset=0;offset<rows.length;offset+=32){
   check();const batch=rows.slice(offset,offset+32);
   try{
    const entries=await adapter.translateArtists(batch);check();
    if(!Array.isArray(entries)||entries.length!==batch.length||entries.some((e,i)=>key(e.source)!==key(batch[i].source)||!['llm','manual-glossary'].includes(e.provider)))throw Error('艺人译名响应与请求不一致');
    applyAutomatic(names,entries);
    for(const e of entries)if(e.provider==='manual-glossary'&&e.status==='translated')names.translations={...names.translations,[e.source]:e.translation};
    results.push(...entries);names.automaticError='';names.automaticRetryAfter=0;
   }catch(e){if(e.paused)throw e;names.automaticError=String(e.message||e);names.automaticRetryAfter=Date.now()+300000;break;}
  }
  return results;
 }
 function translationSources(names,people){
  return Object.fromEntries(people.map(source=>{
   const manual=lookupArtist(names.translations,source,names.aliases);
   if(hasChinese(manual))return [source,{provider:'manual-glossary'}];
   const e=variants(source,names.aliases).map(n=>names.automaticNames?.[key(n)]).find(e=>e?.translation===artistTranslation(names,source));
   return [source,e?{provider:e.provider,model:e.model,updatedAt:e.updatedAt}:{provider:'original'}];
  }));
 }
 const api={createClient,lookup,lookupArtist,variants,key,artistTranslation,applyAutomatic,translateMissing,translationSources};root.SpotifyClassicalTranslationNames=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis==='undefined'?this:globalThis);
