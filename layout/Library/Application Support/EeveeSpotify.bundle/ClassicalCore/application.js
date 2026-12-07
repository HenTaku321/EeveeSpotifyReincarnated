// Common application operations, including a durable, idempotent collection job.
(function (root) {
  "use strict";
  function create({ adapter = root.SpotifyClassicalImportModel.makeAdapter(root), store, notify = () => {} } = {}) {
    const D = root.SpotifyClassicalData, P = root.SpotifyClassicalPersonal;
    const service = root.SpotifyClassicalTranslationNames.createClient(root);
    store ||= { get: async key => JSON.parse(root.localStorage.getItem("classical.job." + key) || "null"), put: async (key, value) => root.localStorage.setItem("classical.job." + key, JSON.stringify(value)) };
    let paused = false, running = false, job = null;
    // UI transport remains usable after a background pause. Matching creates
    // its own adapter with the job cancellation predicate.
    const classifications = new Map();
    const check = () => { if (paused) throw Object.assign(Error("已暂停"), { paused: true }); };
    const publish = async () => { await store.put("current", job); notify(job); };
    const library = () => service.library();
    async function collect(work, count = 5, genre = "", selected = null) {
      if (!running) paused = false;
      if (work.version && work.appleWork) work = await D.loadAppleWork(work.appleWork);
      const data = await library(); check();
      const sourceID = value => String(value || "").split("/").pop();
      const previous = data.works.find(w => sourceID(w.appleWork) === sourceID(work.id))?.recordings || [];
      const missing = selected ? 1 : Math.max(0, count - previous.length);
      if (!missing) return { added: 0, skipped: [] };
      const result = await P.preview(work, missing, selected, genre, text => notify({ ...job, message: text }), () => !paused, previous);
      check();
      if (result.work.recordings.length) await service.library({ op: "collect", work: result.work });
      return { added: result.work.recordings.length, skipped: result.skipped };
    }
    async function run() {
      if (running) throw Error("收录任务正在运行");
      if (!job || !Array.isArray(job.works)) throw Error("没有可继续的收录任务");
      running = true; paused = false; job.status = "running"; await publish();
      try {
        for (let index = job.index || 0; index < job.works.length; index++) {
          check(); const row = job.works[index]; job.index = index; job.message = row.name || row.title; await publish();
          const detail = await D.loadAppleWork(row.id || row.appleWork, { isActive: () => !paused }); check();
          // Re-read the authoritative library after every resume. A previous write
          // may have completed while the process was being suspended.
          const result = await collect(detail, job.target, job.genre);
          job.added = (job.added || 0) + result.added; job.skipped = result.skipped; job.index = index + 1; await publish();
        }
        job.status = "complete"; job.message = "收录完成";
      } catch (error) { job.status = paused || error.paused ? "paused" : "error"; job.message = error.message; }
      finally { running = false; await publish(); }
      return job;
    }
    return {
      library, collect,
      track: id => adapter.spotify("tracks/" + id),
      classifyArtist(id) {
        if (!/^[A-Za-z0-9]{22}$/.test(id)) return Promise.reject(Error("无效艺人身份"));
        if (classifications.has(id)) return classifications.get(id);
        const request = (async () => {
          const model = root.SpotifyClassicalClassifierModel;
          const cacheKey = "classical.native.classify." + model.CLASSIFIER_VERSION + "." + id;
          try {
            const cached = JSON.parse(root.localStorage.getItem(cacheKey) || "null");
            if (cached && cached.expires > Date.now()) return cached;
          } catch {}
          const artist = await adapter.spotify("artists/" + id);
          const top = await adapter.spotify("artists/" + id + "/top-tracks?market=from_token");
          // A byte accumulator works in the iOS JavaScriptCore versions without BigInt.
          const hex = value => {
            const bytes = Array(16).fill(0), alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
            for (const c of value) {
              let carry = alphabet.indexOf(c);
              for (let i = 15; i >= 0; i--) { carry += bytes[i] * 62; bytes[i] = carry & 255; carry >>>= 8; }
            }
            return bytes.map(x => x.toString(16).padStart(2, "0")).join("");
          };
          const candidates = (top.tracks || []).filter(t => /^[A-Za-z0-9]{22}$/.test(t.id)).slice(0, 5);
          const samples = await Promise.allSettled(candidates.map(t => root.SpotifyClassicalRequests.run(async () => {
            const response = await root.fetch("https://spclient.wg.spotify.com/metadata/4/track/" + hex(t.id) + "?market=from_token");
            if (!response.ok) throw Object.assign(Error("无法读取艺人角色"), {status:response.status, retryAfter:response.headers.get("Retry-After")});
            return {title:t.name, roles:model.parseTrackArtistWithRoles(new Uint8Array(await response.arrayBuffer()))};
          }, {label:"艺人分类"})));
          const tracks = samples.filter(s => s.status === "fulfilled" && s.value.roles.length).map(s => s.value);
          // Do not persist a negative decision based on missing/failed samples.
          if (tracks.length < model.MIN_AUTO_SAMPLES) throw Error("艺人分类证据不足，保留普通页面");
          let result = model.classifyArtist({artistGid:hex(id), tracks, directory:{releaseTitles:[], labels:[]}});
          if (result.decision === "offer-classical") {
            try { const apple = await D.loadAppleArtist(id, {artistName:artist.name}); result = model.corroborateAppleArtist(result, artist.name, apple.header); } catch {}
          }
          result = {...result, name:artist.name, expires:Date.now() + 14 * 86400000};
          try { root.localStorage.setItem(cacheKey, JSON.stringify(result)); } catch {}
          return result;
        })().finally(() => classifications.delete(id));
        classifications.set(id, request);
        return request;
      },
      artist: async ({ id, name }) => {
        const spotify = id && adapter.spotify ? await adapter.spotify("artists/" + id) : null;
        const result = await D.loadAppleArtist(id || "", { artistName: name || spotify?.name || "" });
        return { ...result, spotify };
      },
      work: id => D.loadAppleWork(id), works: (id, options) => D.loadAppleArtistWorks(id, options),
      recordings: (id, options) => D.loadAppleWorkRecordings(id, options),
      match: async (work, recording) => root.SpotifyClassicalRecordingMatch.createResolver(adapter).resolve(work, recording),
      filter: (data, kind, category, query) => P.filtered(data.works, data.preferences?.titles || {}, kind, category, query),
      categories: (data, kind) => P.categoryGroups(data.works, kind),
      playback: (recordings, start, loop) => P.contextFor(recordings, start, loop),
      mutate: body => service.library(body), glossary: () => service.load(), saveName: (source, translation) => service.save(source, translation),
      async sync(info) {
        const data = await library();
        return P.compareCatalogue(info, data.works, (slug, options) => D.loadAppleArtistWorks(slug, options));
      },
      async start(works, target = 5, genre = "") {
        if (running || job && ["running", "paused"].includes(job.status)) throw Error("请先继续或结束当前任务");
        if (!Number.isInteger(target) || target < 1 || target > 10 || !Array.isArray(works) || !works.length) throw Error("收录参数无效");
        job = { version: 1, works: [...new Map(works.map(w => [w.id || w.appleWork, w])).values()], target, genre, index: 0, status: "paused", added: 0 };
        await publish(); void run(); return job;
      },
      async restore() { if (running) return job; job = await store.get("current"); if (job?.status === "running") { job.status = "paused"; await publish(); } return job; },
      async pause() { paused = true; adapter.cancelPending?.(); if (job && job.status !== "complete") { job.status = "paused"; job.message = "已保存进度，可继续"; await publish(); } },
      resume: async () => { if (!job) throw Error("没有可继续的收录任务"); if (running) throw Error("收录正在处理，请稍后继续"); void run(); return job; },
      async finishJob() { if (running) throw Error("请等待正在处理的录音暂停"); job = null; await store.put("current", null); notify(null); },
      libraryView(data, kind = "composer", category = "", query = "", grouped = false) {
        const titles = data.preferences?.titles || {};
        if (grouped) return P.categoryGroups(data.works, kind).filter(g => !query || P.key(g.value).includes(P.key(query))).map(g => ({...g, label:P.categoryLabel(kind,g.value)}));
        return P.filtered(data.works, titles, kind, category, query).map(w => ({...w, displayTitle:titles["work:"+w.id] || w.chinese || w.title,
          recordings:w.recordings.map(r => ({...r, text:P.recordingText(r), tracks:r.tracks.map(t => ({...t, displayTitle:P.trackTitle(titles,r,t) || P.movementOf(t)}))}))}));
      },
      playbackURIs(recordings, start = 0, loop = false) { const [context,,options] = P.contextFor(recordings,start,loop); return {uris:context.pages.flatMap(p=>p.items.map(t=>t.uri)),start:options.skipTo.index,loop:options.repeat===1}; },
      artistAlbums: (id, options) => D.loadAppleAlbums(id, options),
      async resolveComposer(work) {
        if (work.spotifyArtist) return work.spotifyArtist;
        const result = await adapter.spotify("search?type=artist&limit=10&q="+encodeURIComponent(work.composer));
        const matches = (result.artists?.items || []).filter(a=>P.key(a.name)===P.key(work.composer));
        if (matches.length !== 1) throw Error("未能唯一确认作曲家的 Spotify 身份"); return matches[0].uri;
      },
      async albumRecording(recording) {
        const apple = await adapter.apple(recording.albumId);
        const works = [...new Map((apple.tracks||[]).filter(t=>t.workId).map(t=>[t.workId,{id:t.workId,name:t.workTitle||recording.workName}])).values()];
        return works;
      },
      getJob: () => job,
    };
  }
  root.SpotifyClassicalApplication = { create };
  if (typeof module === "object" && module.exports) module.exports = { create };
})(globalThis);
