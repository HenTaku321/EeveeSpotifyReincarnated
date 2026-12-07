// iOS transport adapter. Identity and matching rules live in the shared modules.
(function (root) {
  "use strict";
  function create() {
    const D = root.SpotifyClassicalData, cache = root.SpotifyClassicalRecordingCache.create(root);
    const service = root.SpotifyClassicalTranslationNames.createClient(root);
    let active = () => true;
    const scheduled = (fn, label) => root.SpotifyClassicalRequests.run(fn, { label, isActive: () => active() });
    const spotify = (path, method = "GET", body) => scheduled(async () => {
      const response = await root.fetch("https://api.spotify.com/v1/" + path, { method, body: body ? JSON.stringify(body) : undefined });
      if (!response.ok) throw Object.assign(Error("Spotify 请求失败（" + response.status + "）"), { status: response.status, retryAfter: response.headers.get("Retry-After") });
      return response.status === 204 ? {} : response.json();
    }, "Spotify");
    const cached = async (key, fn) => { const entry = await cache.read(key); if (entry && Date.now() - entry.at < 7 * 86400000) return entry.value; const value = await fn(); await cache.put(key, value); return value; };
    const album = uri => cached("album." + uri, async () => {
      const id = String(uri).split(":").pop(), a = await spotify("albums/" + id + "?market=from_token");
      let page = a.tracks, tracks = [];
      for (;;) {
        tracks.push(...page.items.map(t => ({ uri: t.uri, name: t.name, ms: t.duration_ms,
          artists: (t.artists || []).map(a => a.name), artistCredits: (t.artists || []).map(a => ({ name: a.name, uri: a.uri })), playable: t.is_playable !== false && !t.restrictions })));
        if (!page.next) break;
        page = await spotify("albums/" + id + "/tracks?market=from_token&offset=" + tracks.length + "&limit=50");
        if (!page.items?.length) throw Error("Spotify 专辑分页未完成");
      }
      return { uri: a.uri, name: a.name, total: a.total_tracks, artwork: a.images?.[0]?.url || "", tracks };
    });
    return {
      fork: create, spotify, album, artwork: async uri => { const a = await album(uri); return { uri, name: a.name, image: a.artwork }; },
      setActive: fn => { active = fn; }, cancelPending: () => root.SpotifyClassicalRequests.cancelInactive(),
      work: id => D.loadAppleWork(id, { isActive: active }), works: (id, page) => D.loadAppleArtistWorks(id, { page, pages: 1, isActive: active }),
      recordings: (id, page) => D.loadAppleWorkRecordings(id, { page, pages: 1, isActive: active }),
      apple: id => D.loadImportAlbum(id, { isActive: active }),
      search: term => cached("search." + term, async () => (await spotify("search?type=album&limit=20&q=" + encodeURIComponent(term))).albums.items.map(a => ({ uri: a.uri, name: a.name, artists: a.artists.map(p => p.name) }))),
      artistIdentity: uri => spotify("artists/" + uri.split(":").pop()),
      artistRole: name => D.loadAppleArtist("", { artistName: name, isActive: active }),
      readAlbumMapping: id => service.album(id, { isActive: active }), writeAlbumMapping: value => service.saveAlbum(value, { isActive: active }),
      loadNames: () => service.load({ isActive: active }), translateArtists: values => service.artists(values, { isActive: active }),
      translateText: text => service.translate(text, { isActive: active }), saveName: (source, translation) => service.save(source, translation),
      loadWorkName: async () => "", saveWorkName: async () => {},
    };
  }
  root.SpotifyClassicalMobileAdapter = { create };
})(globalThis);
