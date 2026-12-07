// Matching and legacy checkpoint reader for Apple Classical work groups.
(function(root){
 'use strict';
 if (root.SpotifyClassicalImportModel && typeof module === "undefined") return;
 const Library=root.SpotifyClassicalWorkLibrary||(typeof require==='function'?require('./work-library.js'):null);
 const KEY='spotifyClassical.libraryImport.v1', CACHE='spotifyClassical.importCache.v1', TTL=7*86400000;
 const MARK='苹果音乐编辑之选';
 const NameMemory=root.SpotifyClassicalTranslationNames||(typeof require==='function'?require('./translation-names.js'):null);
 const Cache=root.SpotifyClassicalRecordingCache||(typeof require==='function'?require('./recording-cache.js'):null);
 const Matcher=root.SpotifyClassicalRecordingMatch||(typeof require==='function'?require('./recording-match.js'):null);
 const Filing=root.SpotifyClassicalFiling||(typeof require==='function'?require('./library-filing.js'):null);
 const norm=s=>String(s||'').normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const workKey=s=>String(s||'').split('/').pop();
 const performerNames=s=>String(s||'').split(/,\s*|\s+&\s+/).map(x=>x.trim()).filter(Boolean);
 const catalogue=Library.catalogue;
 function catalogueMatches(title,cat){const key=catalogue(cat);return !!key&&catalogue(title)===key;}
 function artistMatches(name,actual,aliases={}){const clean=s=>norm(s).replace(/^(sir|dame) /,'');const variants=[name,...(aliases[name]||[])].map(clean).filter(Boolean);return actual.some(a=>variants.includes(clean(a)));}
 function options(value){const n=Number(value.recordingsPerWork),count=Number(value.workCount);if(!Number.isInteger(n)||n<1||n>10||!Number.isInteger(count)||count<1||(!value.allWorks&&count>50))throw Error('作品数量应为 1–50，每部录音应为 1–10');return {...value,recordingsPerWork:n,workCount:value.allWorks?Number.MAX_SAFE_INTEGER:count};}
 function description(text,editor){const parts=String(text||'').split('|').map(s=>s.trim()).filter(s=>s&&s!==MARK);return [...parts,...(editor?[MARK]:[])].join(' | ');}
 function recordingCandidates(work){const rows=[],seen=new Set();for(const r of [work.editorChoice,...(work.recordings||[])]){if(!r?.albumId)continue;const key=String(r.albumId);if(seen.has(key))continue;seen.add(key);rows.push({...r,editorChoice:String(work.editorChoice?.albumId)===key});}return rows;}
 function sameDurations(a,b){return a.length===b.length&&a.length>0&&a.every((t,i)=>t.durationMs>0&&b[i].ms>0&&Math.abs(t.durationMs-b[i].ms)<=Math.max(2500,t.durationMs*.01));}
 const matchRecording=(...args)=>Matcher.matchRecording(...args);
 function remaining(current,wanted){if(current.length>wanted.length||current.some((x,i)=>x!==wanted[i]))throw Error('已有歌单曲目与计划不同，已停止以避免覆盖');return wanted.slice(current.length);}
 function metadata(work,recording,apple,names){
  const people=performerNames(recording.performer);const roles=new Map((apple.performers||[]).map(p=>[norm(p.name),p.role]));
  people.sort((a,b)=>Number(!/conductor/i.test(roles.get(norm(a))||''))-Number(!/conductor/i.test(roles.get(norm(b))||'')));
  const groups=a=>a.length>1?[a[0],a.slice(1).join(' / ')]:a;
  const explicit=apple.title.match(/\b((?:19|20)\d{2})\s+(?:Recording|Gould)/i)||(/live/i.test(apple.title)?apple.title.match(/\/\s*((?:19|20)\d{2})\)/):null);
  const override=names.recordings?.[recording.albumId];const year=override?.year||explicit?.[1]||recording.year||apple.year;
  const isRecording=override?.yearKind==='recording'||!!explicit;
  const translations=people.map(p=>NameMemory.artistTranslation(names,p)||p);
  const missing=people.filter(p=>!NameMemory.artistTranslation(names,p));
  return {sessionYear:isRecording?String(year||''):'',name:[...groups(people),year?year+(isRecording?'':' (Release)'):''].filter(Boolean).join(' | '),description:description(groups(translations).join(' | '),recording.editorChoice),missingTranslations:missing,people,personTranslations:Object.fromEntries(people.map((p,i)=>[p,missing.includes(p)?'':translations[i]]))};
 }
 function findFolder(node,uri){if(node.uri===uri)return node;for(const item of node.items||[]){const found=findFolder(item,uri);if(found)return found;}return null;}
 function folders(node,prefix='',out=[]){if(node.type==='folder'&&node.uri){const name=[prefix,node.name].filter(Boolean).join(' / ');out.push({uri:node.uri,name});prefix=name;}for(const item of node.items||[])if(item.type==='folder')folders(item,prefix,out);return out;}
 function cacheGet(storage,key){try{const d=JSON.parse(storage?.getItem(key)||'null');if(d&&Date.now()-d.at<TTL)return d.value;}catch(_){}return null;}
 function cachePut(storage,key,value){try{storage?.setItem(key,JSON.stringify({at:Date.now(),value}));}catch(_){/* A cache miss must not fail a read operation. */}}
 function albumArtwork(album){
  const sources=(album.coverArt?.sources||[]).filter(s=>/^https:\/\//.test(s.url||'')).sort((a,b)=>(a.width||0)-(b.width||0));
  return (sources.find(s=>s.width>=352)||sources.at(-1))?.url||'';
 }
 function attachMatchCache(api,persistent){
  api.readMatch=async key=>{const entry=await persistent.read('verified.'+key);return entry&&Date.now()-entry.at<TTL?entry.value:null;};
  api.writeMatch=(key,value)=>persistent.put('verified.'+key,{...value,album:{uri:value.album.uri,name:value.album.name,total:value.album.total}});
  return api;
 }
 function makeAdapter(owner=root){
  const retiredWrite=async()=>{throw Error('旧文件夹收录已停用，请在作品页收录到「我的古典乐」');};
  if(owner.__classicalRecordingAdapter){const base=owner.__classicalRecordingAdapter;const api=base.fork?base.fork():base;return api.readMatch?api:attachMatchCache(api,Cache.create(owner));}
  const sp=owner.Spicetify, data=()=>owner.SpotifyClassicalData, storage=owner.localStorage;let definition;
  const inflight=new Map(),persistent=Cache.create(owner),gate=owner.SpotifyClassicalRequests;
  let isActive=()=>true;
  const scheduled=(fn,write=false,label='Spotify')=>gate?gate.run(fn,{write,label,isActive}):Promise.resolve().then(()=>{if(!isActive())throw Object.assign(Error('已暂停'),{paused:true});return fn();});
  async function read(key,fn){
   const record=await persistent.read(key);if(record&&Date.now()-record.at<TTL)return record.value;
   const cached=cacheGet(storage,CACHE+'.'+key);if(cached){await persistent.put(key,cached);return cached;}
   if(inflight.has(key))return inflight.get(key);
   const pending=(async()=>{const value=await fn();await persistent.put(key,value);return value;})();
   inflight.set(key,pending);try{return await pending;}finally{inflight.delete(key);}
  }
  async function query(def,variables){return scheduled(async()=>{const r=await sp.GraphQL.Request(def,variables);if(r.errors?.length)throw Object.assign(Error(r.errors[0].message),r.errors[0]);return r.data;},false,'Spotify 专辑/搜索');}
  const glossary=NameMemory.createClient(owner),library=Library.createStore(owner);
  const api={
   loadWorkName:id=>library.get('name.'+workKey(id)),saveWorkName:(id,text)=>library.put('name.'+workKey(id),text),
   rememberWork:state=>library.put('entry.'+workKey(state.items[0]?.workId),state),
   async existing(work,tree){
    if(!work.composer)return [];
    const prior=await library.get('entry.'+workKey(work.id));
    const p=Filing.plan(tree,{composer:work.composer,folderName:Library.baseName(work)})[0];
    const known=prior?.items?.flatMap(i=>i.placements||[]).find(p=>p.role==='composer')?.folderUri;
    const folder=Filing.findFolder(tree,known||p.segments.at(-1).uri);if(!folder)return [];
    const results=[];
    for(const row of (folder.items||[]).filter(i=>i.type==='playlist')){const actual=await api.playlist(row.uri);if(!actual.tracks.length)continue;const item=prior?.items?.find(i=>i.tracks.join(',')===actual.tracks.join(','));if(!item)throw Error('已有录音待核实，暂停以避免重复：'+row.name);
     const album=await api.album(item.spotifyAlbumUri);const trackDetails=item.tracks.map(uri=>album.tracks.find(t=>t.uri===uri));if(trackDetails.some(t=>!t||!t.playable))throw Error('已有录音暂不可核实');
     results.push({...item,trackDetails,existingVerified:true,status:'done'});
    }return results;
   },
   setActive:check=>{isActive=check;},cancelPending:()=>gate?.cancelInactive(),
   async loadNames(){
    let entries=await glossary.load({isActive});
    // Only curated defaults may seed the manual glossary. Historical job names
    // also contain machine translations and are not evidence of user approval.
    const seeds={...root.SpotifyClassicalImportNames?.translations};
    const known=new Set(entries.map(e=>NameMemory.key(e.source)));
    const missing=Object.entries(seeds).filter(([source,translation])=>translation&&source!==translation&&!known.has(NameMemory.key(source))).map(([source,translation])=>({source,translation}));
    for(let i=0;i<missing.length;i+=200)entries=await glossary.merge(missing.slice(i,i+200),{isActive});
    return entries;
   },translateArtists:values=>glossary.artists(values,{isActive}),translateText:text=>glossary.translate(text,{isActive}),saveName:(source,translation)=>glossary.save(source,translation),
   root:()=>scheduled(()=>sp.Platform.RootlistAPI.getContents()),
   work:id=>data().loadAppleWork(id,{isActive}),
   works:(slug,page)=>data().loadAppleArtistWorks(slug,{page,pages:1,isActive}),
   recordings:(id,page)=>data().loadAppleWorkRecordings(id,{page,pages:1,isActive}),
   apple:id=>read('apple.'+id,()=>data().loadImportAlbum(id,{isActive})),
   async readAlbumMapping(id){
    const key='album-mapping.v1.'+id,entry=await persistent.read(key);
    if(entry&&Date.now()-entry.at<(entry.value?TTL:3600000)){
     if(entry.value?.pendingSync){try{const saved=await glossary.saveAlbum(entry.value.mapping,{isActive});await persistent.put(key,{mapping:saved});}catch(e){if(e.paused)throw e;}}
     return entry.value?.mapping||null;
    }
    const mapping=await glossary.album(id,{isActive});
    // Never extend the lifetime of an old server observation by downloading it.
    const valid=mapping&&Date.now()-Date.parse(mapping.verifiedAt)<TTL?mapping:null;
    await persistent.put(key,valid?{mapping:valid}:null);return valid;
   },
   async writeAlbumMapping(mapping){
    const key='album-mapping.v1.'+mapping.appleAlbumId,entry=await persistent.read(key);
    const comparable=x=>JSON.stringify({...x,verifiedAt:undefined});
    if(entry?.value?.mapping&&Date.now()-entry.at<TTL&&!entry.value.pendingSync&&comparable(entry.value.mapping)===comparable(mapping))return;
    await persistent.put(key,{mapping:{...mapping,verifiedAt:new Date().toISOString()},pendingSync:true});
    try{const saved=await glossary.saveAlbum(mapping,{isActive});await persistent.put(key,{mapping:saved});}catch(e){if(e.paused)throw e;/* Local mapping remains usable; retry upload on its next read. */}
   },
   artistIdentity:uri=>read('spotify-artist-identity.v1.'+uri,()=>data().loadSpotifyArtistIdentity(uri,{isActive})),
   artistRole:name=>read('artist-role.'+name,async()=>{const identity=await library.get('artist.'+NameMemory.key(name));return data().loadAppleArtist(identity?.id||'',{artistName:name,isActive});}),
   async search(term){return read('search.'+term,async()=>{
    if(!definition){definition=sp.GraphQL.Definitions.searchAlbums;if(!definition){const text=await owner.fetch('/xpui-routes-search.js').then(r=>r.text());const sha=text.match(/new [\w.]+\("searchAlbums","query","([a-f0-9]{64})"/)?.[1];if(!sha)throw Error('Spotify 搜索接口已变化');definition=new sp.GraphQL.Definitions.getAlbum.constructor('searchAlbums','query',sha,null);}}
    const d=await query(definition,{searchTerm:term,offset:0,limit:20,numberOfTopResults:5,includeAudiobooks:false,includePreReleases:false});
    if(!d.searchV2?.albumsV2?.items)throw Error('Spotify 搜索数据不完整');return d.searchV2.albumsV2.items.map(i=>i.data).filter(i=>i?.uri).map(i=>({uri:i.uri,name:i.name,artists:(i.artists?.items||[]).map(a=>a.profile.name)}));});},
   async artwork(uri){
    if(!/^spotify:album:[A-Za-z0-9]{22}$/.test(uri||''))return null;
    const full=await persistent.read('album.'+uri);
    if(full&&Date.now()-full.at<TTL&&typeof full.value?.artwork==='string')return {uri,name:full.value.name,image:full.value.artwork};
    return read('artwork.v1.'+uri,async()=>{
     const d=await query(sp.GraphQL.Definitions.getAlbum,{uri,offset:0,limit:1}),a=d.albumUnion;
     if(a?.uri!==uri)throw Error('Spotify 专辑封面不可用');
     return {uri,name:a.name||'',image:albumArtwork(a)};
    });
   },
   async album(uri,options={}){
    const load=async()=>{let offset=0,tracks=[],album;
     while(true){const d=await query(sp.GraphQL.Definitions.getAlbum,{uri,offset,limit:100}),a=d.albumUnion;if(!a?.tracksV2)throw Error('Spotify 专辑数据不完整');
      album={uri:a.uri,name:a.name,total:a.tracksV2.totalCount,artwork:albumArtwork(a)};
      const batch=a.tracksV2.items.map(i=>{const t=i.track,credits=(t.artists?.items||[]).map(a=>({uri:a.uri||'',name:a.profile.name}));
       return {uri:t.uri,name:t.name,ms:t.duration?.totalMilliseconds,artists:credits.map(a=>a.name),artistCredits:credits,playable:!!t.playability?.playable};});
      tracks.push(...batch);offset+=batch.length;if(offset>=album.total)break;if(!batch.length)throw Error('Spotify 专辑分页不完整');
     }return {...album,tracks};
    };
    const cached=await read('album.'+uri,load);
    if(!options.artistCredits||cached.tracks.every(t=>Array.isArray(t.artistCredits)))return cached;
    // Upgrade old fingerprints only when a localized credit needs an artist ID.
    const enriched=await read('album-credits.v1.'+uri,load);await persistent.put('album.'+uri,enriched);return enriched;
   },
   async playlist(uri){const m=await scheduled(()=>sp.Platform.PlaylistAPI.getMetadata(uri));const tracks=[];let offset=0;while(true){const c=await scheduled(()=>sp.Platform.PlaylistAPI.getContents(uri,{offset,limit:100}));tracks.push(...c.items.map(i=>({uri:i.uri,playable:i.isPlayable})));offset+=c.items.length;if(offset>=c.totalLength)break;if(!c.items.length)throw Error('歌单分页不完整');}const textarea=owner.document?.createElement('textarea');const decode=s=>{if(!textarea)return s;textarea.innerHTML=s||'';return textarea.value;};return {uri,name:decode(m.name),description:decode(m.description),tracks:tracks.map(t=>t.uri),playable:tracks.every(t=>t.playable!==false)};},
   renameFolder:retiredWrite,createFolder:retiredWrite,createPlaylist:retiredWrite,update:retiredWrite,add:retiredWrite,
  };owner.__classicalRecordingAdapter=attachMatchCache(api,persistent);return api;
 }
 function forkAdapter(owner=root){return makeAdapter({__classicalRecordingAdapter:owner.__classicalRecordingAdapter,Spicetify:owner.Spicetify,SpotifyClassicalData:owner.SpotifyClassicalData,SpotifyClassicalRequests:owner.SpotifyClassicalRequests,indexedDB:owner.indexedDB,localStorage:owner.localStorage,document:owner.document,fetch:owner.fetch?.bind(owner),MITMRepositoryApi:owner.MITMRepositoryApi});}
 function createController(adapter,names={},storage){
  let state;try{state=JSON.parse(storage?.getItem(KEY)||'null');}catch(_){}state=state||{status:'idle',items:[],skipped:[],message:'',options:null,cursor:0};
  NameMemory.applyAutomatic(names,Object.values(state.automaticNames||{}));
  if(['discovering','applying'].includes(state.status))state.status='paused';
  const resolver=Matcher.createResolver(adapter,names.aliases||{});
  const listeners=new Set();let running=false,stop=false;
  function publish(){if(storage)storage.setItem(KEY,JSON.stringify(state));for(const cb of listeners)cb(state);}
  function check(){if(stop)throw Object.assign(Error('已暂停，可继续'),{paused:true});}
  function message(text){state={...state,message:text};publish();}
  async function operation(fn,phase){if(!adapter.collectionTask&&root.SpotifyClassicalCollection?.getState().status==='running')throw Error('批量收录正在运行，请先暂停');if(running)throw Error('已有收录任务运行中');running=true;stop=false;adapter.setActive?.(()=>!stop);state={...state,status:phase,error:''};try{publish();await fn();}catch(e){state={...state,status:e.paused?'paused':'error',error:e.paused?'':String(e.message||e),message:e.message};publish();}finally{running=false;}}
  function workFolderName(work) {return Library.folderName(work,names);}
  async function prepareWorkName(work) {
   if(!state.options?.requireWorkTranslation)return;
   if(!Library.translation(work,names)&&adapter.loadWorkName){const saved=await adapter.loadWorkName(work.id);if(saved)names.works={...names.works,[workKey(work.id)]:saved};}
   if(!Library.validTranslation(Library.translation(work,names))&&adapter.translateText){
    const translated=await adapter.translateText(work.title);if(Library.validTranslation(translated))names.works={...names.works,[workKey(work.id)]:translated};
   }
   if(!Library.validTranslation(Library.translation(work,names)))throw Error('缺少作品中文译名：'+work.title);
   await adapter.saveWorkName?.(work.id,Library.translation(work,names));
  }
  async function rolesForRecording(recording,apple,tracks) {
   const performers=[],notes=[],aliases={...names.aliases};
   const people=performerNames(recording.performer);
   const common=[...new Set(tracks.flatMap(t=>t.artists||[]))].filter(n=>tracks.every(t=>(t.artists||[]).includes(n)));
   for(const name of people) {
    const credit=(apple.performers||[]).find(p=>artistMatches(name,[p.name],aliases));
    if(credit?.role&&!/conductor|orchestra|ensemble|choir|chorus|quartet|quartett|quintet|sextet|trio/i.test(credit.role)){performers.push(credit);continue;}
    let resolved=false;
    if(adapter.artistRole){
     const alternatives=common.filter(n=>!people.some(p=>p!==name&&Matcher.artistMatches(p,[n],aliases))&&!(apple.performers||[]).some(p=>/composer/i.test(p.role)&&Matcher.artistMatches(p.name,[n],aliases)));
     for(const query of [...new Set([...(aliases[name]||[]).filter(n=>common.includes(n)),...alternatives,name])]){
      try{const h=(await adapter.artistRole(query))?.header;
       if(h?.role&&(Matcher.artistMatches(name,[h.name],aliases)||Matcher.artistMatches(name,[query],aliases)&&Matcher.artistMatches(h.name,[query],aliases))){
        aliases[name]=[...new Set([...(aliases[name]||[]),query,h.name])];performers.push({name,role:h.role});resolved=true;break;
       }
      }catch(e){if(e.paused||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;}
     }
    }else if(credit?.role){performers.push(credit);resolved=true;}
    if(!resolved)notes.push('未核实 '+name+' 的艺人身份，暂不加入指挥家或乐团分类');
   }
   if(!adapter.artistRole)for(const p of apple.performers||[])if(/orchestra|ensemble|choir|chorus|quartet|quartett/i.test(p.role)&&!performers.some(x=>x.name===p.name))performers.push(p);
   return {...Filing.contributors({...apple,performers},tracks,aliases),performerAliases:aliases,filingNotes:notes};
  }
  async function refreshRoles(item){
   const apple=await adapter.apple(item.appleAlbumId),album=await adapter.album(item.spotifyAlbumUri);
   const tracks=item.tracks.map(uri=>album.tracks.find(t=>t.uri===uri));if(tracks.some(t=>!t))throw Error('录音曲目已改变，无法重新归档');
   names.aliases={...names.aliases,...item.performerAliases};
   Object.assign(item,await rolesForRecording({performer:item.people.join(', ')},apple,tracks));return item;
  }
  async function resolve(work,r){
   check();const result=await resolver.resolve(work,r,{isActive:()=>!stop});
   if(!result.ok)return {reason:result.reason};
   const incomplete=Library.completeness(work,{tracks:result.tracks});if(incomplete)return {reason:incomplete};
   const {apple,album}=result,meta=metadata(work,r,apple,names);
   names.aliases={...names.aliases,...result.performerAliases};
   const roles=state.options?.filing==='auto'?await rolesForRecording(r,apple,result.tracks):{};
   check();
   return {workId:work.id,workName:work.title,composer:work.composer,catalogue:work.catalogue,folderName:workFolderName(work),...roles,editorChoice:r.editorChoice,appleAlbumId:r.albumId,appleSource:r.url,spotifyAlbumUri:album.uri,spotifyAlbumName:album.name,...meta,trackDetails:result.tracks.map(t=>({uri:t.uri,name:t.name,ms:t.ms,artists:t.artists})),tracks:result.tracks.map(t=>t.uri),match:result.method,status:'ready'};
  }
  async function discover(resume=false){
   return operation(async()=>{
    if(adapter.loadNames){try{const entries=await adapter.loadNames();names.translations={...names.translations,...Object.fromEntries(entries.map(e=>[e.source,e.translation]))};state.glossaryError='';}catch(e){if(e.paused||e.retryable||Number(e.status||e.upstreamStatus)>=429)throw e;state.glossaryError='译名词库暂不可用：'+String(e.message||e);}publish();}
    const opts=state.options;const tree=await adapter.root();if(opts.filing==='auto')Filing.inspect(tree);else if(!findFolder(tree,opts.parentUri))throw Error('目标文件夹不存在');
    if(!resume){state={...state,items:[],skipped:[],cursor:0,workEntries:[],nextPage:-1,doneWorks:0};publish();}
    if(!state.workEntries){state.workEntries=[];state.cursor=0;state.doneWorks=0;state.nextPage=-1;}
    if(!state.workEntries.length){if(opts.workId)state.workEntries=[{id:opts.workId}];else{const listing=await adapter.works(opts.composerSlug,0);state.workEntries=listing.works;state.nextPage=listing.hasMore?listing.nextPage:-1;}publish();}
    const limit=opts.allWorks?Infinity:Math.max(opts.workCount*4,opts.workCount);
    while(state.doneWorks<opts.workCount&&state.cursor<limit){check();if(state.cursor>=state.workEntries.length){if(state.nextPage<0)break;const listing=await adapter.works(opts.composerSlug,state.nextPage);state.workEntries.push(...listing.works);state.nextPage=listing.hasMore?listing.nextPage:-1;publish();if(state.cursor>=state.workEntries.length)break;}
     const entry=state.workEntries[state.cursor];message('读取作品 '+(entry.name||entry.id));const work=await adapter.work(entry.id);await prepareWorkName(work);
     const existing=adapter.existing?await adapter.existing(work,tree):[];
     const cursor=state.recordingPages?.[workKey(work.id)];
     let candidates=cursor?.candidates||recordingCandidates(work),page=cursor?.page??0,morePages=cursor?.morePages??true;
     const selected=state.items.filter(i=>workKey(i.workId)===workKey(work.id));
     for(const item of existing)if(!selected.some(i=>Library.performanceRelation(i,item,names.aliases)==='same')){selected.push(item);state.items.push(item);}
     const attempted=new Set(state.attempted?.[workKey(work.id)]||[]);
     while(selected.length<opts.recordingsPerWork){
      for(const r of candidates){check();if(selected.length>=opts.recordingsPerWork)break;if(attempted.has(String(r.albumId)))continue;
       message(work.title+'：核对 '+r.performer);const result=await resolve(work,r);
       attempted.add(String(r.albumId));state.attempted={...state.attempted,[workKey(work.id)]:[...attempted]};
       if(result.reason){state.skipped.push({work:work.title,recording:r.performer,reason:result.reason});publish();continue;}
       const relation=selected.map(i=>Library.performanceRelation(i,result,names.aliases));
       if(relation.some(r=>r!=='distinct')){state.skipped.push({work:work.title,recording:r.performer,reason:relation.includes('same')?'同一演出再版，不重复计算':'演奏者与时长过近，暂不计为独立录音'});publish();continue;}
       if(selected.some(i=>i.name===result.name))result.name+=' ('+result.appleAlbumId+')';
       if(opts.filing==='auto')result.placements=Filing.plan(tree,result,opts,names);
       state.items.push(result);selected.push(result);publish();
      }
      if(selected.length>=opts.recordingsPerWork||!morePages)break;
      const more=await adapter.recordings(work.id,page);candidates=recordingCandidates({...work,editorChoice:null,recordings:more.recordings});
      morePages=!!more.hasMore;
      if(morePages&&!(more.nextPage>page))throw Error('录音分页未前进，已暂停');
      page=morePages?more.nextPage:-1;state.recordingPages={...state.recordingPages,[workKey(work.id)]:{page,morePages,candidates}};publish();
     }
     if(!adapter.collectionTask&&adapter.translateArtists){
      await NameMemory.translateMissing(adapter,selected,names,check);check();state.automaticNames=names.automaticNames;state.artistTranslationError=names.automaticError||'';
      for(const item of selected){if(item.existingVerified)continue;
       const people=item.people||[];item.personTranslations=Object.fromEntries(people.map(p=>[p,NameMemory.artistTranslation(names,p)||'']));item.missingTranslations=people.filter(p=>!item.personTranslations[p]);item.personTranslationSources=NameMemory.translationSources(names,people);
       if(!item.descriptionEdited){const values=people.map(p=>item.personTranslations[p]||p);item.description=description((values.length>1?[values[0],values.slice(1).join(' / ')]:values).join(' | '),item.editorChoice);}
       if(opts.filing==='auto')item.placements=Filing.plan(tree,item,opts,names);
      }
     }
     if(selected.length){state.doneWorks++;if(selected.length<opts.recordingsPerWork)state.skipped.push({work:work.title,reason:'仅核实 '+selected.length+' / '+opts.recordingsPerWork+' 个录音'});}
     state.cursor++;publish();
    }
    state={...state,status:'preview',phase:'discover',message:'已核实 '+state.doneWorks+' 部作品、'+state.items.length+' 个录音；检查名称和备注后创建'};publish();
   },'discovering');
  }
  async function writePlaylist(item, target, folder) {
   const expectedDescription=description(item.description,item.editorChoice);
   const matches=(folder.items||[]).filter(p=>p.type==='playlist'&&(p.uri===target.playlistUri||p.name===item.name));
   if(matches.length>1)throw Error('存在同名歌单，请先确认');
   let playlist=matches[0];
   if(!playlist) {
    if(target.pendingPlaylist)throw Error('上次创建歌单结果未确认，已停止以避免重复');
    target.pendingPlaylist=true;publish();
    const uri=await adapter.createPlaylist(item.name,folder.uri);
    if(!uri)throw Error('创建歌单未返回地址');
    target.playlistUri=uri;target.pendingPlaylist=false;publish();playlist={uri};
   }
   target.playlistUri=playlist.uri;target.pendingPlaylist=false;publish();
   let current=await adapter.playlist(playlist.uri);
   const rest=remaining(current.tracks,item.tracks);
   if(current.description&&description(current.description,false)!==description(item.description,false)&&!(!item.descriptionEdited&&(item.previousGeneratedDescriptions||[]).some(old=>description(old,false)===description(current.description,false))))throw Error('已有歌单备注不同，未覆盖：'+item.name);
   if(current.name!==item.name||current.description!==expectedDescription)await adapter.update(playlist.uri,{name:item.name,description:expectedDescription});
   if(target.pendingAdd) {
    if(current.tracks.length<=target.pendingAdd.before)throw Error('上次添加曲目结果仍未确认，请稍后继续');
    target.pendingAdd=null;publish();
   }
   const initialLength=current.tracks.length;let verified=null;
   for(let offset=0;offset<rest.length;offset+=100) {
    check();const batch=rest.slice(offset,offset+100);
    target.pendingAdd={before:initialLength+offset,count:batch.length};publish();
    await adapter.add(playlist.uri,batch);
    const saved=await adapter.playlist(playlist.uri);
    if(saved.tracks.length<target.pendingAdd.before+batch.length)throw Error('曲目写入仍未确认，请稍后继续');
    remaining(saved.tracks,item.tracks);verified=saved;target.pendingAdd=null;publish();
   }
   current=verified||await adapter.playlist(playlist.uri);
   if(current.name!==item.name||current.description!==expectedDescription||current.tracks.join(',')!==item.tracks.join(',')||!current.playable)throw Error('写入后核验失败');
   const tree=await adapter.root();const savedFolder=findFolder(tree,folder.uri);
   if(!savedFolder?.items?.some(p=>p.uri===playlist.uri))throw Error('歌单不在目标作品文件夹');
   target.status='done';item.description=expectedDescription;publish();
  }
  async function apply(){return operation(async()=>{
   if(!state.items.length)throw Error('没有可收录的录音');
   const auto=state.options.filing==='auto';
   for(const item of state.items) {
    if(state.options.requireWorkTranslation&&!Library.validTranslation(Library.translation({id:item.workId,catalogue:item.catalogue},names)))throw Error('缺少作品中文译名：'+item.workName);
    if(item.name.length>100||!item.name.trim()||description(item.description,item.editorChoice).length>300)throw Error('歌单名称需 1–100 字符，备注最多 300 字符');
    if(item.missingTranslations?.length&&!item.descriptionEdited)throw Error('请补充中文备注：'+item.missingTranslations.join(' / '));
    if(auto&&!item.placements?.length)throw Error('归档预览缺失，请重新查找录音');
   }
   for(const item of state.items) {
    check();if(item.existingVerified)continue;message('收录 '+item.workName+' / '+item.name);
    if(auto) {
     for(const placement of item.placements) {
      check();message('归档到'+placement.label+'：'+item.name);
      const folder=await Filing.ensurePath(adapter,placement,publish,check,names);
      await writePlaylist(item,placement,folder);
     }
     item.playlistUri=item.placements[0].playlistUri;item.folderUri=item.placements[0].folderUri;
    } else {
     let tree=await adapter.root(),parent=findFolder(tree,state.options.parentUri);
     if(!parent)throw Error('目标文件夹不存在');
     const matches=(parent.items||[]).filter(f=>f.type==='folder'&&(f.uri===item.folderUri||f.name===item.folderName||(catalogue(item.catalogue)&&catalogue(f.name)===catalogue(item.catalogue))));
     if(matches.length>1)throw Error('同作品有多个文件夹，请先整理');
     let folder=matches[0];
     if(!folder) {
      if(item.pending==='folder')throw Error('上次创建文件夹结果未确认，已停止以避免重复');
      item.pending='folder';publish();const created=await adapter.createFolder(item.folderName,parent.uri);
      if(!created?.uri)throw Error('创建文件夹没有返回地址');
      item.folderUri=created.uri;item.pending='';publish();tree=await adapter.root();parent=findFolder(tree,state.options.parentUri);
      folder=parent?.items?.find(x=>x.uri===created.uri);
      if(!folder)throw Error('新文件夹尚未出现在目标目录，请稍后继续');
     }
     item.folderUri=folder.uri;item.pending='';publish();await writePlaylist(item,item,folder);
    }
    item.status='done';publish();await adapter.rememberWork?.({...state,items:state.items.filter(i=>i.workId===item.workId)});
   }
   const copies=state.items.reduce((n,item)=>n+(auto?item.placements.length:1),0);
   state={...state,status:'complete',phase:'apply',message:'已完成 '+state.items.length+' 个录音、'+copies+' 份歌单，曲目顺序和归档位置已核验'};publish();
  },'applying');}
  async function rememberName(source,translation){
   if(running)throw Error('任务运行中不能修改译名');
   if(!source||!translation.trim())throw Error('请填写中文译名');
   if(!adapter.saveName)throw Error('译名词库连接不可用');
   const saved=await adapter.saveName(source,translation.trim());
   names.translations={...names.translations,[saved.source]:saved.translation};
   for(const item of state.items){
    if(item.status==='done'||!item.people?.length)continue;
    item.personTranslations=Object.fromEntries(item.people.map(p=>[p,NameMemory.artistTranslation(names,p)||'']));
    item.missingTranslations=item.people.filter(p=>!item.personTranslations[p]);item.personTranslationSources=NameMemory.translationSources(names,item.people);
    if(!item.descriptionEdited){const values=item.people.map(p=>item.personTranslations[p]||p);item.description=description((values.length>1?[values[0],values.slice(1).join(' / ')]:values).join(' | '),item.editorChoice);}
   }
   state.glossaryError='';publish();return saved;
  }
  return {rememberName,refreshRoles,getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},pause(){stop=true;adapter.cancelPending?.();message('正在结束当前请求，随后暂停…');},async start(value){if(!adapter.collectionTask&&root.SpotifyClassicalCollection?.getState().status==='running')throw Error('批量收录正在运行，请先暂停');if(running)throw Error('已有任务正在运行');state={...state,options:options(value),items:[],skipped:[],phase:'discover',attempted:{},recordingPages:{}};publish();return discover(false);},resume(){return state.phase==='apply'?apply():discover(true);},apply(){state.phase='apply';publish();return apply();},edit(index,field,value){if(running)throw Error('任务运行中不能编辑');if(!['name','description','folderName'].includes(field))return;state.items[index][field]=String(value);if(field==='description')state.items[index].descriptionEdited=true;publish();},async getFolders(){return folders(await adapter.root());},async getLibrary(){return Filing.inspect(await adapter.root());},async previewRecording(work,recording){return resolve(work,recording);}};
 }
 const model={options,description,recordingCandidates,matchRecording,catalogueMatches,artistMatches,remaining,metadata,findFolder,folders,createController,makeAdapter,forkAdapter};
 if(typeof module!=='undefined'&&module.exports)module.exports=model;
 root.SpotifyClassicalImportModel=model;
 if(root.Spicetify&&root.localStorage&&!root.SpotifyClassicalImport)root.SpotifyClassicalImport=createController(forkAdapter(root),root.SpotifyClassicalImportNames||{},root.localStorage);
})(typeof globalThis==='undefined'?this:globalThis);
