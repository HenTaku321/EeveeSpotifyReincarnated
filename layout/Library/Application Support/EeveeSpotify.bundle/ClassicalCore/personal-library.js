// Server-backed classical collection. Spotify's player accepts explicit context
// pages, which keeps a recording's own track sequence even on anthology albums.
(function (root) {
  "use strict";
 if (root.SpotifyClassicalPersonal && typeof module === "undefined") return;
  const key = value => String(value || "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
  const han = value => /\p{Script=Han}/u.test(value || "");
  const workID = value => String(value || "").split("/").pop();
  const movementOf = track => track.movement || track.original;
  const sharedTitle = track => "movement:" + key(movementOf(track));
  const localTitle = (recording, track) => "track:" + recording.id + ":" + track.uri;
  function trackTitle(titles, recording, track) {
    return titles[localTitle(recording,track)] || titles[sharedTitle(track)] || track.chinese || "";
  }
  function contextFor(recordings, start = 0, loop = false) {
    const items = recordings.flatMap(r => r.tracks.map(t => ({uri:t.uri})));
    if (!items.length || !Number.isInteger(start) || start < 0 || start >= items.length) throw Error("所选曲目不可用");
    return [{uri:"spotify:app:spotify-classical", pages:[{items}]},
      {featureIdentifier:"spotify-classical",viewURI:"spotify:app:spotify-classical"},
      {skipTo:{pageIndex:0,index:start}, shuffle:false, repeat:loop ? 1 : 0, alwaysPlaySomething:false}];
  }
  function categories(work, recording, kind) {
    if (kind === "composer") return [[work.composer,work.composerZh].filter(Boolean).join(" · ")];
    return recording[kind] || [];
  }
  function categoryKey(kind, value) {
    // A newly filled translation must not split one composer into two directories.
    return kind === "composer" ? key(value.split(" · ")[0]) : value;
  }
  function filtered(works, titles, kind, category, query) {
    const q = key(query);
    const matchesCategory = (w,r) => !category || categories(w,r,kind).some(v=>categoryKey(kind,v)===categoryKey(kind,category));
    return works.map(work => {
      const shared = [work.title, work.chinese, titles["work:"+work.id], work.catalogue, work.composer, work.composerZh];
      if (!work.recordings.length) {
        return matchesCategory(work,{}) && (!q || shared.some(s=>key(s).includes(q))) ? work : null;
      }
      const recordings = work.recordings.filter(r => {
        if (!matchesCategory(work,r)) return false;
        return !q || [...shared,r.name,r.note,...(r.conductors||[]),...(r.ensembles||[]),...(r.genres||[]),
          ...r.tracks.flatMap(t=>[t.original,movementOf(t),trackTitle(titles,r,t)])].some(s=>key(s).includes(q));
      });
      return recordings.length ? {...work,recordings} : null;
    }).filter(Boolean);
  }
  // Structured roles identify people. Unclassified historical credits must stay together.
  function namePair(value) {
    const name = String(value || "").trim();
    const translated = /^(.*?)\s*[（(]([^()（）]*\p{Script=Han}[^()（）]*)[）)]$/u.exec(name);
    return translated && translated[1].trim()
      ? {main:translated[2].trim(), original:translated[1].trim()}
      : {main:name, original:""};
  }
  function joinedNames(values) {
    const names = (values || []).filter(Boolean).map(namePair);
    const main = names.map(n => n.main).join(" / ");
    const original = names.map(n => n.original || n.main).join(" / ");
    return {main, original:original === main ? "" : original};
  }
  function recordingText(recording) {
    const parts = String(recording.name || "").split(/\s*\|\s*/u);
    const last = parts[parts.length - 1] || "";
    const suffix = /^(\d{4}(?:\s*[-–—]\s*\d{4})?)(?:\s*\((Release|Remaster(?:ed)?|Recording)\))?$/iu.exec(last);
    const year = recording.year || suffix?.[1] || "";
    if (suffix && parts.length > 1) parts.pop();
    const kind = recording.yearKind || (suffix?.[2]?.toLowerCase() === "release" ? "release" : "");
    const yearLabel = [year, year && ({release:"发行", recording:"录音"})[kind]].filter(Boolean).join(" ");
    const remaster = /^remaster/i.test(kind) || /^remaster/i.test(suffix?.[2] || "");
    const original = parts.join(" / ");
    const localized = String(recording.note || "").split(/\s*\|\s*/u)
      .filter(s => s && s !== "苹果音乐编辑之选").join(" / ");
    const hasTranslation = han(localized) && localized !== original;
    return {
      conductor:joinedNames(recording.conductors), ensemble:joinedNames(recording.ensembles),
      credit:{main:hasTranslation ? localized : original, original:hasTranslation ? original : ""},
      year:yearLabel, remaster
    };
  }
  function duration(ms) {
    if (!(ms > 0) || !Number.isFinite(ms)) return "—";
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
  function categoryLabel(kind, value) {
    if (kind === "composer") {
      const [original, chinese] = value.split(" · ");
      return chinese || original;
    }
    return namePair(value).main;
  }
  function composerSlug(work) {
    return String(work.appleWork || work.id || "").split("/").pop().match(/^([a-zA-Z0-9._-]+)-pp\d+$/)?.[1] || "";
  }
  const artistId = uri => /^spotify:artist:([A-Za-z0-9]{22})$/.exec(uri||"")?.[1] || "";
  const identities = new Map(), resolving = new Map();
  function savedArtist(work, owner=root) {
    if (artistId(work.spotifyArtist)) return work.spotifyArtist;
    const name = key(work.composer);
    try { return identities.get(name) || (owner.sessionStorage?.getItem("classical.composer."+name) || ""); }
    catch { return identities.get(name) || ""; }
  }
  function rememberArtist(work, uri, owner=root) {
    if (!artistId(uri) || !work.composer) return;
    const name=key(work.composer);
    identities.set(name,uri);
    try {owner.sessionStorage?.setItem("classical.composer."+name,uri);} catch {}
  }
  async function resolveComposer(work, owner=root) {
    const known=savedArtist(work,owner);
    if (artistId(known)) return known;
    const name=key(work.composer);
    if (resolving.has(name)) return resolving.get(name);
    const request=(async()=>{
      const aliases=new Set([work.composer,work.composerZh].filter(Boolean).map(key));
      const take=items=>{
        const matches=new Set(items.filter(item=>aliases.has(key(item.name))&&artistId(item.uri)).map(item=>item.uri));
        return matches.size===1?[...matches][0]:"";
      };
      const sp=owner.Spicetify, track=work.recordings?.[0]?.tracks?.[0]?.uri;
      const scheduled=fn=>owner.SpotifyClassicalRequests?.run(fn,{label:"Spotify 作曲家身份"})||fn();
      let uri="";
      if(track && owner.SpotifyClassicalRuntimeModel?.fetchTrackMetadata && owner.SpotifyClassicalClassifierModel?.parseTrackArtistWithRoles){
        try {
          const bytes=await scheduled(()=>owner.SpotifyClassicalRuntimeModel.fetchTrackMetadata(track.split(":").pop()));
          const role=owner.SpotifyClassicalClassifierModel.parseTrackArtistWithRoles(bytes);
          uri=take(role.filter(r=>r.role===5).map(r=>({name:r.artistName,uri:"spotify:artist:"+sp.URI.hexToId(r.artistGid)})));
        } catch(e) {if(Number(e.status)===429||/429/.test(e.message))throw e;}
      }
      if(!uri && sp.GraphQL?.Definitions?.searchArtists) {
        const response=await scheduled(()=>sp.GraphQL.Request(sp.GraphQL.Definitions.searchArtists,{searchTerm:work.composer,offset:0,limit:12,numberOfTopResults:5,includeAudiobooks:false,includePreReleases:false}));
        uri=take((response.data?.searchV2?.artists?.items||[]).map(x=>({uri:x.data?.uri,name:x.data?.profile?.name})));
      }
      if(!uri) throw Error("未能确认 "+work.composer+" 的 Spotify 艺人身份");
      rememberArtist(work,uri,owner);return uri;
    })();
    resolving.set(name,request);
    try{return await request;}finally{resolving.delete(name);}
  }
  function categoryGroups(works,kind) {
    const groups=new Map();
    for(const w of works) {
      const items=kind==="composer"?categories(w,{},kind):[...new Set(w.recordings.flatMap(r=>categories(w,r,kind)))];
      for(const value of items){
        const id=categoryKey(kind,value), group=groups.get(id);
        if(!group){groups.set(id,{value,count:1,work:w});continue;}
        group.count++;
        if(kind==="composer"){
          const prior=group.work, base=prior.recordings.length ? prior : w;
          group.work={...base,composerZh:prior.composerZh||w.composerZh,spotifyArtist:prior.spotifyArtist||w.spotifyArtist};
          group.value=categories(group.work,{},kind)[0];
        }
      }
    }
    return [...groups.values()].sort((a,b)=>categoryLabel(kind,a.value).localeCompare(categoryLabel(kind,b.value),"zh"));
  }
  async function compareCatalogue(info,local,fetchPage,active=()=>true,notify=()=>{}) {
    const rows=new Map(),known=new Map(), slug=info.slug;
    for(const w of local) if(w.appleWork) known.set(workID(w.appleWork),w);
    const siblings=local.filter(w=>composerSlug(w)===slug);
    const composer=siblings.find(w=>w.composer&&!han(w.composer))?.composer || info.composer;
    const composerZh=siblings.find(w=>w.composerZh)?.composerZh || info.composerZh ||
      root.SpotifyClassicalTranslationNames?.artistTranslation?.(root.SpotifyClassicalImportNames||{},composer) || "";
    const spotifyArtist=info.spotifyArtist || siblings.map(w=>savedArtist(w)).find(Boolean) || "";
    let page=0, total=0;
    for(;;) {
      if(!active())throw Error("目录同步已取消");
      const batch=await fetchPage(slug,{page,pages:8,force:true,isActive:active,artistId:info.appleArtist||""});
      if(!active())throw Error("目录同步已取消");
      total=Math.max(total,batch.total||0);
      for(const w of batch.works){
        const id=workID(w.id);
        if(!/^[a-zA-Z0-9._-]+$/.test(id)||!w.name)throw Error("作品目录含无效条目");
        rows.set(id,{appleWork:"work/"+id,title:w.name,catalogue:w.catalogue||""});
      }
      notify(rows.size,total);
      if(!batch.hasMore)break;
      if(!Number.isInteger(batch.nextPage)||batch.nextPage<=page||!batch.works.length)throw Error("作品目录分页不完整");
      page=batch.nextPage;
    }
    if(!rows.size || rows.size<total)throw Error("作品目录读取不完整（"+rows.size+"/"+total+"），请重试");
    let added=0,changed=0;
    for(const [id,r] of rows){
      const prior=known.get(id);
      if(!prior)added++;
      else if(prior.title!==r.title || (r.catalogue&&prior.catalogue!==r.catalogue) ||
              (spotifyArtist&&!prior.spotifyArtist) || (!prior.composerZh&&composerZh))changed++;
    }
    return {added,changed,total:rows.size,catalogue:{slug,composer,composerZh,spotifyArtist,works:[...rows.values()]}};
  }
  async function fillCatalogue(catalogue, local, target, io, active=()=>true, report=()=>{}) {
    if(!Number.isInteger(target)||target<1||target>10)throw Error("每部录音数量应为 1–10");
    const existing=new Map(local.filter(w=>w.appleWork).map(w=>[workID(w.appleWork),w]));
    let added=0,missing=0,skipped=0,finished=0;
    const pending=[];
    const check=()=>{if(!active())throw Error("已停止补录");};
    const flush=async()=>{
      if(!pending.length||!io.translateTitles)return;
      check();
      await io.translateTitles(pending,detail=>report({title:"中文标题",added,missing,skipped,finished,detail}),active,async changed=>{
        for(const work of changed){check();await io.save({op:"collect",work});}
      });
      pending.length=0;
    };
    const queue=async work=>{
      if(!io.translateTitles)return;
      pending.push(work);
      if(pending.length>=4||pending.reduce((n,w)=>n+w.recordings.reduce((m,r)=>m+r.tracks.length,0),0)>=48)await flush();
    };
    for(const row of catalogue.works) {
      check();
      const id=workID(row.appleWork), previous=existing.get(id)?.recordings||[];
      if(previous.length>=target){skipped++;await queue(existing.get(id));continue;}
      const work=await io.work(row.appleWork);
      check();
      if(workID(work.id)!==id)throw Error("作品详情与目录的 Apple ID 不一致");
      const notify=detail=>report({title:row.title,added,missing,skipped,finished,detail});
      notify("匹配中");
      const result=await io.preview(work,target-previous.length,null,"",notify,active,previous,{deferTitles:!!io.translateTitles});
      check();
      if(result.work.recordings.length) {
        await io.save({op:"collect",work:result.work});
        added+=result.work.recordings.length;
        await queue(result.work);
      }
      missing+=Math.max(0,target-previous.length-result.work.recordings.length);finished++;
      notify("已核对");
    }
    await flush();
    return {added,missing,skipped,finished};
  }
  function labelled(name, translations) {
    const zh=root.SpotifyClassicalTranslationNames.artistTranslation(translations,name);
    return zh && zh!==name ? name+"("+zh+")" : name;
  }
  function aligned(apple, tracks, id) {
    const selected=(apple?.tracks||[]).filter(t=>workID(t.workId)===workID(id));
    return selected.length===tracks.length && selected.every((t,i)=>t.durationMs>0 && tracks[i].ms>0 &&
      Math.abs(t.durationMs-tracks[i].ms)<=Math.max(2500,t.durationMs*.01)) ? selected : [];
  }
  function fallbackMovement(name) {
    return String(name||"").replace(/^.*?:\s+(?=(?:[IVXLCDM]+|\d+)[.)]\s)/u,"").replace(/^(?:[IVXLCDM]+|\d+)[.)]\s+/u,"").trim() || name;
  }
  // Work context stays attached to every title, even in cross-work batches.
  async function translateLibraryTitles(works, service, notify=()=>{}, active=()=>true, overrides={}, onBatch=async()=>{}) {
    const check=()=>{if(!active())throw Object.assign(Error("标题补译已取消"),{paused:true});};
    check();
    const requests=new Map(), changed=new Set();let filled=0;
    const workContext=w=>[w.title,w.catalogue].filter(Boolean).join(", ");
    const context=w=>[key(w.composer),key(workContext(w))];
    const add=(work,source,apply)=>{
      if(!source)return;
      const scope=JSON.stringify([...context(work),key(source)]);
      const row=requests.get(scope)||{id:"t"+requests.size,composer:work.composer,work:workContext(work),source,apply:[]};
      row.apply.push(value=>{apply(value);changed.add(work);});requests.set(scope,row);
    };
    for(const work of works) {
      const known=new Map(),tracks=(work.recordings||[]).flatMap(r=>r.tracks.map(t=>({r,t})));
      for(const {t} of tracks)if(han(t.chinese)) {
        const id=key(movementOf(t)),values=known.get(id)||new Set();values.add(t.chinese);known.set(id,values);
      }
      if(!han(work.chinese)) {
        if(han(work.title)){work.chinese=work.title;changed.add(work);}
        else if(!overrides["work:"+work.id])add(work,work.title,value=>{work.chinese=value;});
      }
      for(const {r,t} of tracks) {
        if(t.chinese||overrides[localTitle(r,t)]||overrides[sharedTitle(t)])continue;
        const source=movementOf(t),prior=known.get(key(source));
        const value=han(source)?source:prior?.size===1?[...prior][0]:"";
        if(value){t.chinese=value;filled++;changed.add(work);}
        else add(work,source,value=>{if(!t.chinese){t.chinese=value;filled++;}});
      }
    }
    const rows=[...requests.values()];let unresolved=0,batches=0,batchLimit=48;
    for(let offset=0;offset<rows.length;) {
      const batch=[];let size=0;
      while(offset+batch.length<rows.length&&batch.length<batchLimit) {
        const row=rows[offset+batch.length],cost=row.source.length+row.composer.length+row.work.length;
        if(batch.length&&size+cost>10000)break;
        batch.push(row);size+=cost;
      }
      check();notify("正在批量补译曲目标题 "+(offset+batch.length)+" / "+rows.length);
      let entries;
      try {
        entries=await service.titleBatch(batch.map(({id,composer,work,source})=>({id,composer,work,source})),{isActive:active});
      } catch(e) {
        check();
        if(!e?.paused&&batch.length>8&&([408,502,504].includes(Number(e?.status))||e?.name==="AbortError")) {
          batchLimit=Math.max(8,Math.floor(batch.length/2));
          notify("本批翻译未完成，缩小为每批 "+batchLimit+" 个标题后继续");continue;
        }
        throw e;
      }
      check();
      const byID=new Map((Array.isArray(entries)?entries:[]).map(e=>[e?.id,e]));
      if(!Array.isArray(entries)||entries.length!==batch.length||byID.size!==batch.length||batch.some(row=>{
        const e=byID.get(row.id);
        return e?.source!==row.source||e?.provider!=="llm"||typeof e?.translation!=="string"||(e.translation!==""&&(!han(e.translation)||/[\r\n\x00]/u.test(e.translation)));
      }))throw Error("曲目译名响应与请求不一致");
      for(const row of batch) {
        const value=byID.get(row.id).translation.trim();
        if(value)for(const apply of row.apply)apply(value);
        else unresolved++;
      }
      await onBatch([...changed]);changed.clear();check();offset+=batch.length;batches++;
    }
    if(changed.size){check();await onBatch([...changed]);}
    return {filled,requested:rows.length,unresolved,batches};
  }
  async function translateTitles(work,service,notify,active,overrides) {
    return translateLibraryTitles([work],service,notify,active,overrides);
  }
  async function preview(work, limit, selected, genre, notify=()=>{}, active=()=>true, previous=[], options={}) {
    if (!Number.isInteger(limit)||limit<1||limit>10) throw Error("每部可选 1–10 个版本");
    const api=root.SpotifyClassicalImportModel, adapter=api.forkAdapter(root);
    adapter.setActive?.(active);
    const names={...root.SpotifyClassicalImportNames,translations:{...root.SpotifyClassicalImportNames?.translations}};
    const service=root.SpotifyClassicalTranslationNames.createClient(root);
    const glossary=await service.load({isActive:active});
    for(const e of glossary) names.translations[e.source]=e.translation;
    const resolver=root.SpotifyClassicalRecordingMatch.createResolver(adapter,names.aliases||{});
    const workDoc={version:1,appleWork:work.id,title:work.title,composer:work.composer,catalogue:work.catalogue||"",
      chinese:"",composerZh:root.SpotifyClassicalTranslationNames.artistTranslation(names,work.composer)||"",recordings:[]};
    let rows=selected?[selected]:api.recordingCandidates(work), page=0;
    const seen=new Set(previous.map(r=>String(r.appleAlbum||"")).filter(Boolean));
    const orders=new Set(previous.map(r=>r.tracks.map(t=>t.uri).join("|"))),skipped=[];
    while(active()){
      for(const row of rows){
        if(!active()) throw Error("预览已取消");
        const id=String(row.albumId||"");if(!id||seen.has(id))continue;seen.add(id);
        notify("正在核对 "+(row.performer||row.albumTitle||id));
        const match=await resolver.resolve(work,row,{isActive:active});
        if(!match.ok){skipped.push((row.performer||id)+" · "+match.reason);continue;}
        const tracks=match.tracks,problem=root.SpotifyClassicalWorkLibrary.completeness(work,{tracks})||root.SpotifyClassicalWorkLibrary.collectionEvidence?.(work,{tracks});
        if(problem){skipped.push(problem);continue;}
        const order=tracks.map(t=>t.uri).join("|");if(orders.has(order))continue;orders.add(order);
        let cn;
        try {cn=await root.SpotifyClassicalData.loadImportAlbum(id,{storefront:"cn",isActive:active});}
        catch(e){if(e?.paused||e?.name==="AbortError"||e?.retryable||Number(e?.status)===429)throw e;}
        const en=aligned(match.apple,tracks,work.id),local=aligned(cn,tracks,work.id);
        const localizedWork=local.find(t=>han(t.workTitle))?.workTitle;
        if(localizedWork)workDoc.chinese=localizedWork;
        const editorial=String(work.editorChoice?.albumId)===id;
        const roles=root.SpotifyClassicalFiling.contributors(match.apple,tracks,match.performerAliases||{});
        const meta=api.metadata(work,{...row,editorChoice:editorial},match.apple,names);
        const year=String(meta.sessionYear||row.year||match.apple.year||"");
        workDoc.recordings.push({name:meta.name,note:meta.description,album:match.album.uri,appleAlbum:id,
          year,yearKind:meta.sessionYear?"recording":year?"release":"",editorial,
          conductors:roles.conductors.map(n=>labelled(n,names)),ensembles:roles.ensembles.map(n=>labelled(n,names)),genres:genre.trim()?[genre.trim()]:[],
          sources:[work.id,String(row.id||row.url||"album/"+id),String(match.method||"verified")],
          tracks:tracks.map((t,i)=>({uri:t.uri,original:t.name,ms:t.ms,movement:fallbackMovement(en[i]?.movement||t.name),
            chinese:han(local[i]?.movement)?local[i].movement:""}))});
        if(workDoc.recordings.length===limit)break;
      }
      if(selected||workDoc.recordings.length===limit)break;
      const more=await adapter.recordings(work.id,page);
      rows=more.recordings||[];
      if(!rows.length)break;
      // An exhausted final page must still be visited once.
      if(!more.hasMore) selected=true;
      else {if(!(more.nextPage>page))throw Error("AM 录音分页未前进");page=more.nextPage;}
    }
    if(!active())throw Error("预览已取消");
    try {
      const translated=options.deferTitles?{unresolved:0}:await translateTitles(workDoc,service,notify,active);
      if(translated.unresolved)skipped.push(translated.unresolved+" 个标题未能确定中文译名，已保留原文");
    } catch(e) {
      if(!active()||e?.paused)throw e;
      skipped.push("中文标题补译未完成："+String(e.message||e));
      notify("录音已核实，部分中文标题待补译");
    }
    return {work:workDoc,skipped};
  }
  const model={composerSlug,savedArtist,rememberArtist,resolveComposer,categoryKey,categoryGroups,compareCatalogue,fillCatalogue,key,sharedTitle,localTitle,trackTitle,movementOf,contextFor,categories,categoryLabel,recordingText,duration,filtered,translateLibraryTitles,translateTitles,preview};
  root.SpotifyClassicalPersonal=model;
  if(typeof module!=="undefined"&&module.exports)module.exports=model;
})(globalThis);
