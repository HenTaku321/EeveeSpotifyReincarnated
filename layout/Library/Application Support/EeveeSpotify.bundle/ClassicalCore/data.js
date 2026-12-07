// Route-scoped Apple Classical + Spotify data adapter for the Classical Custom App.

(function initSpotifyClassicalData(root) {
	"use strict";
 if (root.SpotifyClassicalData && typeof module === "undefined") return;

	const DEFAULT_HELPER_URL = "http://127.0.0.1:7475";
	const HELPER_URL_KEY = "spotifyDebugBridge.helperUrl";
	const HELPER_TOKEN_KEY = "spotifyDebugBridge.token";
	// Apple Classical payloads are editorial and change slowly; refresh weekly.
	const APPLE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
	const APPLE_ARTIST_CACHE_PREFIX = "spotifyClassical.appleArtist.v2";
	// v3 adds recording albumId/composer; older payloads would keep opening fuzzy albums
	// until expiry, so every older prefix remains registered for cleanup.
	const APPLE_WORK_CACHE_PREFIX = "spotifyClassical.appleWork.v3";
	const APPLE_WORK_CACHE_LEGACY_PREFIXES = ["spotifyClassical.appleWork.v2", "spotifyClassical.appleWork.v1"];
	const APPLE_WORK_CACHE_PREFIXES = [APPLE_WORK_CACHE_PREFIX, ...APPLE_WORK_CACHE_LEGACY_PREFIXES];
	const APPLE_WORKS_CACHE_PREFIX = "spotifyClassical.appleWorksList.v1";
	const APPLE_WORKS_MAX_PAGES = 8;
	// The work page shelf renders at most 15 recordings; the see-all takeover keeps its own
	// cache so expanding it never invalidates the compact work payload.
	const APPLE_RECORDINGS_CACHE_PREFIX = "spotifyClassical.appleWorkRecordings.v2";
	const APPLE_RECORDINGS_CACHE_LEGACY_PREFIXES = ["spotifyClassical.appleWorkRecordings.v1"];
	const APPLE_RECORDINGS_CACHE_PREFIXES = [APPLE_RECORDINGS_CACHE_PREFIX, ...APPLE_RECORDINGS_CACHE_LEGACY_PREFIXES];
	const APPLE_RECORDINGS_MAX_PAGES = 8;
	const APPLE_ALBUM_CACHE_PREFIX = "spotifyClassical.appleAlbum.v1";
	const APPLE_ALBUM_MAX_BATCH = 60;
	// The Spotify artist overview query is the slow part of a page load (1.2-1.9s, worst for
	// huge discographies such as Bach). Cache the normalized payload and refresh lazily.
	const ARTIST_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
	const ARTIST_REFRESH_MS = 6 * 60 * 60 * 1000;
	const ARTIST_CACHE_PREFIX = "spotifyClassical.artistPayload.v2";
	const APPLE_RECORDING_ART = { width: 400, height: 400, crop: "cc", format: "jpg" };
	const APPLE_HEADER_ART = { width: 900, height: 900, crop: "cc", format: "jpg" };
	const APPLE_BACKDROP_ART = { width: 2400, height: 1200, crop: "cc", format: "jpg" };

	function list(value) {
		return Array.isArray(value) ? value : [];
	}

	function trim(value) {
		return value == null ? "" : String(value).trim();
	}

	function firstImage(value) {
		const sources = list(value?.sources || value?.data?.sources);
		return sources.find((source) => typeof source?.url === "string" && source.url)?.url || "";
	}

	function stripMarkup(value) {
		return String(value || "")
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/p>/gi, "\n\n")
			.replace(/<[^>]*>/g, "")
			.replace(/&amp;/g, "&")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&nbsp;/g, " ")
			.replace(/\n{3,}/g, "\n\n")
			.trim();
	}

	function artistNames(track) {
		const items = list(track?.artists?.items || track?.artists);
		return items
			.map((item) => item?.profile?.name || item?.name || "")
			.filter(Boolean)
			.join(", ");
	}

	// Apple artwork templates look like ".../{w}x{h}{c}.{f}".
	function formatAppleImage(template, options = {}) {
		const raw = trim(template);
		if (!raw) return "";
		if (!raw.includes("{")) return raw;
		const width = Math.max(1, Math.round(Number(options.width) || 400));
		const height = Math.max(1, Math.round(Number(options.height) || width));
		return raw
			.replace(/\{w\}/g, String(width))
			.replace(/\{h\}/g, String(height))
			.replace(/\{c\}/g, trim(options.crop) || "cc")
			.replace(/\{f\}/g, trim(options.format) || "jpg");
	}

	function normalizeAppleHeader(value) {
		if (!value || typeof value !== "object") return null;
		const header = {
			id: trim(value.id),
			name: trim(value.name),
			role: trim(value.subtitle),
			startYear: trim(value.startYear),
			endYear: trim(value.endYear),
			portrait: formatAppleImage(value.artwork, APPLE_HEADER_ART),
			backdrop: formatAppleImage(value.backdrop, APPLE_BACKDROP_ART),
			biography: stripMarkup(value.biography),
			url: trim(value.url),
			slug: trim(value.slug),
			sections: list(value.sections).map((section) => ({
				id: trim(section.id), title: trim(section.title),
				recordings: list(section.items).map(normalizeAppleRecording).filter(Boolean)
					.map((recording) => ({ ...recording, albumTitle: recording.workName })),
			})).filter((section) => section.recordings.length),
		};
		const years = [header.startYear, header.endYear].filter(Boolean);
		header.lifespan = years.length === 2 ? `${years[0]}–${years[1]}` : (years[0] || "");
		return header.name || header.portrait ? header : null;
	}

	function normalizeAppleWork(value) {
		if (!value || typeof value !== "object") return null;
		const id = trim(value.id || value.url).replace(/^\/+/, "");
		const name = trim(value.name || value.title);
		if (!id || !name) return null;
		return {
			id,
			name,
			catalogue: trim(value.subtitle),
			recordingCount: Number(value.recordingCount || 0),
			url: /(?:^|\/)work\//.test(id) ? id.replace(/^[a-z]{2}\//, "") : `work/${id}`,
		};
	}

	function normalizeAppleRecording(value) {
		if (!value || typeof value !== "object") return null;
		const performer = trim(value.title);
		const workName = trim(value.workName);
		if (!performer && !workName) return null;
		return {
			id: trim(value.id || value.url),
			performer,
			workName,
			meta: trim(value.subtitle),
			year: trim(value.year),
			albumId: trim(value.albumId),
			composer: trim(value.composer),
			artwork: formatAppleImage(value.artwork, APPLE_RECORDING_ART),
			url: trim(value.url),
			trackUri: "",
		};
	}

	function normalizeAppleAlbumId(value) {
		const id = trim(value);
		return /^[0-9]+$/.test(id) ? id : "";
	}

	function normalizeAppleAlbum(value, fallbackId = "") {
		if (!value || typeof value !== "object") return null;
		const id = normalizeAppleAlbumId(value.id || fallbackId);
		const title = trim(value.title);
		if (!id || !title) return null;
		return {
			id,
			title,
			artists: trim(value.artists),
			year: trim(value.year),
		};
	}

	function normalizeRecording(item) {
		const track = item?.track || item;
		if (!track || track.__typename === "GenericError" || typeof track.uri !== "string") return null;
		return {
			uri: track.uri,
			name: String(track.name || "未命名录音"),
			subtitle: artistNames(track),
			image: firstImage(track.albumOfTrack?.coverArt || track.album?.coverArt),
			durationMs: Number(track.duration?.totalMilliseconds || track.durationMs || 0),
			albumUri: String(track.albumOfTrack?.uri || track.album?.uri || ""),
		};
	}

	function workItems(value) {
		if (Array.isArray(value)) return value;
		if (Array.isArray(value?.items)) return value.items;
		if (Array.isArray(value?.works)) return value.works;
		return [];
	}

	function workRecordings(item) {
		return [
			...workItems(item?.recordings),
			...workItems(item?.tracks),
			...workItems(item?.recording),
		].map(normalizeRecording).filter(Boolean);
	}

	function normalizeWork(item) {
		if (!item || item.__typename === "GenericError") return null;
		const data = item.work || item;
		const name = String(data.name || data.title || data.workName || "").trim();
		if (!name) return null;
		const id = String(data.id || data.uri || data.workId || data.catalogNumber || "").trim();
		const recordings = workRecordings(data);
		return {
			id: id || `name:${name.toLocaleLowerCase()}`,
			name,
			subtitle: String(data.subtitle || data.composer || data.period || "").trim(),
			image: firstImage(data.coverArt || data.artwork || data.image),
			recordings,
			recordingCount: Number(data.recordingCount || data.actionText || data.count || 0),
		};
	}

	function aggregateWorks(items) {
		const works = new Map();
		for (const item of workItems(items)) {
			const work = normalizeWork(item);
			if (!work) continue;
			const existing = works.get(work.id);
			if (!existing) {
				works.set(work.id, work);
				continue;
			}
			const recordings = new Map(existing.recordings.map((recording) => [recording.uri, recording]));
			for (const recording of work.recordings) recordings.set(recording.uri, recording);
			existing.recordings = [...recordings.values()];
			if (!existing.image && work.image) existing.image = work.image;
			if (!existing.subtitle && work.subtitle) existing.subtitle = work.subtitle;
		}
		return [...works.values()];
	}

	function workTokens(value) {
		return new Set(String(value || "")
			.normalize("NFKC")
			.toLocaleLowerCase()
			.replace(/[^\p{L}\p{N}]+/gu, " ")
			.split(/\s+/)
			.filter((token) => token.length >= 3 && !/^(?:the|and|with|from|no|in|major|minor|bwv|op|opus)$/i.test(token)));
	}

	function attachRecordingsToWorks(works, recordings) {
		const source = list(recordings);
		return list(works).map((work) => {
			if (work.recordings.length || !work.name) return work;
			const tokens = workTokens(work.name);
			if (!tokens.size) return work;
			const matched = source.filter((recording) => {
				const titleTokens = workTokens(recording.name);
				let overlap = 0;
				for (const token of tokens) if (titleTokens.has(token)) overlap += 1;
				return overlap >= Math.max(1, Math.min(2, tokens.size));
			});
			return matched.length ? { ...work, recordings: matched.slice(0, 8) } : work;
		});
	}

	function extractStructuredWorks(value) {
		if (!value) return [];
		const candidates = [
			value.works,
			value.wellKnownWorks,
			value.classicalWorks,
			value.appleClassical?.works,
			value.data?.works,
			value.data?.wellKnownWorks,
			value.data?.classicalWorks,
		];
		for (const candidate of candidates) {
			const normalized = aggregateWorks(candidate);
			if (normalized.length) return normalized;
		}
		return [];
	}

	function releaseCandidates(section) {
		return list(section?.items).flatMap((group) => {
			if (group?.data?.__typename === "GenericError") return [];
			return list(group?.releases?.items || group?.items || (group?.uri ? [group] : []));
		});
	}

	function normalizeRelease(release) {
		if (!release || release.__typename === "GenericError" || typeof release.uri !== "string") return null;
		const year = release.date?.year || release.releaseDate?.isoString?.slice?.(0, 4) || "";
		return {
			uri: release.uri,
			name: String(release.name || "未命名发行"),
			year: year ? String(year) : "",
			image: firstImage(release.coverArt),
			type: String(release.type || ""),
		};
	}

	function normalizeRelated(item) {
		if (!item || item.__typename === "GenericError" || typeof item.uri !== "string") return null;
		return {
			uri: item.uri,
			name: String(item.profile?.name || item.name || "未命名艺术家"),
			image: firstImage(item.visuals?.avatarImage || item.avatarImage),
		};
	}

	function normalizeArtistOverview(response) {
		const artist = response?.data?.artistUnion || response?.artistUnion || {};
		const discography = artist.discography || {};
		return {
			uri: String(artist.uri || ""),
			name: String(artist.profile?.name || artist.name || "未知艺术家"),
			biography: stripMarkup(artist.profile?.biography?.text || artist.biography?.text),
			monthlyListeners: Number(artist.stats?.monthlyListeners || 0),
			image: firstImage(artist.visuals?.avatarImage || artist.avatarImage || artist.headerImage),
			recordings: list(discography.topTracks?.items).map(normalizeRecording).filter(Boolean),
			works: extractStructuredWorks(response).length ? extractStructuredWorks(response) : extractStructuredWorks(artist),
			albums: releaseCandidates(discography.albums).map(normalizeRelease).filter(Boolean),
			singles: releaseCandidates(discography.singles).map(normalizeRelease).filter(Boolean),
			compilations: releaseCandidates(discography.compilations).map(normalizeRelease).filter(Boolean),
			related: list(artist.relatedContent?.relatedArtists?.items).map(normalizeRelated).filter(Boolean),
		};
	}

	function readCacheRecord(owner, key) {
		try {
			const raw = owner.localStorage?.getItem(key);
			if (!raw) return null;
			const entry = JSON.parse(raw);
			if (!entry || !entry.value || Number(entry.expiresAt) <= Date.now()) return null;
			return entry;
		} catch (_) {
			return null;
		}
	}

	function readCacheEntry(owner, key) {
		const record = readCacheRecord(owner, key);
		return record ? record.value : null;
	}

	function writeCacheEntry(owner, key, value, ttl = APPLE_CACHE_TTL_MS) {
		const storage = owner.localStorage;
		if (!storage || typeof storage.setItem !== "function") return false;
		try {
			const cachedAt = Date.now();
			storage.setItem(key, JSON.stringify({ cachedAt, expiresAt: cachedAt + ttl, value }));
			return true;
		} catch (_) {
			// Quota or private-mode failures must never break the page.
			return false;
		}
	}

	function pruneAppleCache(owner, prefixes, ttl = APPLE_CACHE_TTL_MS) {
		const storage = owner.localStorage;
		if (!storage) return 0;
		const now = Date.now();
		// ttl <= 0 drops every matching entry (clearAppleCache); otherwise only expired ones.
		const dropAll = Number(ttl) <= 0;
		const stale = [];
		try {
			for (let index = 0; index < storage.length; index += 1) {
				const key = storage.key(index);
				if (!key || !prefixes.some((prefix) => key.startsWith(prefix))) continue;
				if (dropAll) {
					stale.push(key);
					continue;
				}
				try {
					const entry = JSON.parse(storage.getItem(key));
					if (!entry || Number(entry.expiresAt) <= now) stale.push(key);
				} catch (_) {
					stale.push(key);
				}
			}
			for (const key of stale) storage.removeItem(key);
		} catch (_) {}
		return stale.length;
	}

	// Apple matches work titles and catalogue numbers, so the term is passed through
	// verbatim (only whitespace is collapsed and the length capped).
	function normalizeAppleWorksQuery(value) {
		return trim(value).replace(/\s+/g, " ").slice(0, 120);
	}

	// Work endpoints accept Apple's canonical "us/work/<id>" and "work/<id>" forms only.
	// A bare slug ("bach-1685-pp32") is a client/input mistake, never an upstream 404.
	function normalizeAppleWorkId(value) {
		let raw = trim(value);
		if (!raw) return "";
		raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "");
		raw = raw.split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, "");
		const match = /^(?:([a-z]{2})\/)?work\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(raw);
		if (!match || match[2] === "." || match[2] === "..") return "";
		return `${match[1] ? `${match[1].toLowerCase()}/` : ""}work/${match[2]}`;
	}

	function helperURL(owner = root) {
		try {
			return String(owner.localStorage?.getItem(HELPER_URL_KEY) || DEFAULT_HELPER_URL).trim().replace(/\/+$/, "") || DEFAULT_HELPER_URL;
		} catch (_) {
			return DEFAULT_HELPER_URL;
		}
	}

	function helperToken(owner = root) {
		try {
			return String(owner.localStorage?.getItem(HELPER_TOKEN_KEY) || "").trim();
		} catch (_) {
			return "";
		}
	}

	function createAppleError(reason, details = {}) {
		const code = trim(reason) || "apple-classical-helper-error";
		const error = new Error(code);
		error.reason = code;
		error.status = Number(details.status) || 0;
		error.upstreamStatus = Number(details.upstreamStatus) || 0;
		error.retryable = Boolean(details.retryable);
        error.retryAfter = details.retryAfter;
		if (details.data && typeof details.data === "object") error.data = details.data;
		if (details.cause) error.cause = details.cause;
		return error;
	}

	function appleErrorDetails(error) {
		const reason = trim(error?.reason || error?.message || "apple-classical-helper-error");
		const details = {
			reason,
			status: Number(error?.status) || 0,
			upstreamStatus: Number(error?.upstreamStatus) || 0,
			retryable: Boolean(error?.retryable),
		};
		return details;
	}

	function helperRetryableStatus(status) {
		return status === 408 || status === 425 || status === 429 || status >= 500;
	}

	async function readHelperPayload(response) {
		if (typeof response?.json === "function") return response.json();
		if (typeof response?.text === "function") {
			const text = String(await response.text() || "").trim();
			return text ? JSON.parse(text) : {};
		}
		throw new Error("apple-classical-helper-data");
	}

	async function helperPostRequest(path, body, options = {}) {
		const owner = options.root || root;
		const fetchImpl = options.fetch || owner.fetch?.bind(owner);
		if (typeof fetchImpl !== "function") throw createAppleError("helper-fetch-unavailable");
		const config = owner.MITMRepositoryApi?.getConfigAsync ? await owner.MITMRepositoryApi.getConfigAsync() : null;
		const token = config?.token || helperToken(owner);
		const operations = { "/proxy/apple-classical": "artist", "/proxy/apple-classical-work": "work", "/proxy/apple-classical-works": "works", "/proxy/apple-classical-recordings": "recordings", "/proxy/apple-classical-albums": "albums", "/proxy/apple-classical-import-album": "import-album" };
		const remote = config?.base && operations[path];
		const endpoint = remote ? config.base.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1/classical/source/" + operations[path] : helperURL(owner) + path;
		let response;
		try {
			response = await fetchImpl(endpoint, {
				method: "POST",
				cache: "no-store",
				headers: { "Content-Type": "application/json", ...(token ? { [remote ? "X-MITM-Lyrics-Token" : "X-Spotify-Debug-Bridge-Token"]: token } : {}) },
				body: JSON.stringify(body),
                signal: options.signal,
			});
		} catch (error) {
			throw createAppleError("apple-classical-helper-network", { retryable: true, cause: error });
		}
		const responseStatus = Number(response?.status) || 0;
		let payload;
		try {
			payload = await readHelperPayload(response);
		} catch (error) {
			throw createAppleError("apple-classical-helper-data", {
				status: responseStatus,
				retryable: helperRetryableStatus(responseStatus),
				cause: error,
			});
		}
		if (!response?.ok || payload?.ok !== true) {
			const payloadStatus = Number(payload?.status) || 0;
			const status = responseStatus || payloadStatus;
			const upstreamStatus = Number(payload?.upstreamStatus) || (payloadStatus && payloadStatus !== status ? payloadStatus : 0);
			const retryable = payload?.retryable == null ? helperRetryableStatus(status) : Boolean(payload.retryable);
			throw createAppleError(trim(payload?.reason) || "apple-classical-helper-status", {
				status,
				upstreamStatus,
                retryAfter: response?.headers?.get?.("Retry-After"),
				retryable,
				data: payload,
			});
		}
		return payload;
	}

 const helperPending=new Map();
 async function helperPost(path,body,options={}) {
  const gate=(options.root||root).SpotifyClassicalRequests;
  if(!gate)return helperPostRequest(path,body,options);
  const key=JSON.stringify([helperURL(options.root||root),path,body]),active=()=>!options.signal?.aborted&&options.isActive?.()!==false;
  let entry=helperPending.get(key);
  if(!entry){entry={consumers:new Set([active])};helperPending.set(key,entry);entry.promise=gate.run(()=>helperPostRequest(path,body,{...options,signal:undefined}),{label:options.label||'Apple Classical',isActive:()=>[...entry.consumers].some(fn=>fn())}).finally(()=>helperPending.delete(key));}
  else entry.consumers.add(active);
  try{return await entry.promise;}finally{entry.consumers.delete(active);}
 }
 async function spotifyRequest(spicetify,definition,variables) {
  const call=async()=>{const r=await spicetify.GraphQL.Request(definition,variables);if(r.errors?.length)throw Object.assign(Error(r.errors[0].message),r.errors[0]);return r;};
  return root.SpotifyClassicalRequests?root.SpotifyClassicalRequests.run(call,{label:'Spotify 艺人'}):call();
 }

	// The Apple Classical workspace helper resolves the Apple artist id from the name when needed.
	async function loadAppleArtist(artistId, options = {}) {
		const owner = options.root || root;
		const id = trim(artistId);
		const name = trim(options.artistName);
		const key = `${APPLE_ARTIST_CACHE_PREFIX}.${id || name.toLocaleLowerCase()}`;
		if (!options.force) {
			const cached = readCacheEntry(owner, key);
			if (cached) return { ...cached, source: "cache" };
		}
		const payload = await helperPost("/proxy/apple-classical", {
			artistId: id,
			artistName: name,
			storefront: trim(options.storefront) || "us",
		}, options);
		const fresh = {
			header: normalizeAppleHeader(payload.header),
			works: list(payload.works).map(normalizeAppleWork).filter(Boolean),
		};
		writeCacheEntry(owner, key, fresh, options.ttl || APPLE_CACHE_TTL_MS);
		return { ...fresh, source: trim(payload.source) };
	}

	async function loadAppleWork(workId, options = {}) {
		const owner = options.root || root;
		const rawId = trim(workId);
		const id = normalizeAppleWorkId(rawId);
		if (!id) throw createAppleError(rawId ? "apple-work-id-invalid" : "apple-work-id-required");
		const key = `${APPLE_WORK_CACHE_PREFIX}.${id}`;
		if (!options.force && id) {
			const cached = readCacheEntry(owner, key);
			if (cached) return { ...cached, source: "cache" };
		}
		const payload = await helperPost("/proxy/apple-classical-work", {
			workId: id,
			storefront: trim(options.storefront) || "us",
		}, options);
		const detail = payload.work;
		if (!detail || typeof detail !== "object") throw createAppleError("apple-classical-helper-data", { status: 200, data: payload });
		const fresh = {
			id: trim(detail.id).replace(/^\/+/, "") || id,
			title: trim(detail.title),
			catalogue: trim(detail.subtitle),
			composer: trim(detail.composerName),
			editorialNote: stripMarkup(detail.editorialNote),
			recordings: list(detail.recordings).map(normalizeAppleRecording).filter(Boolean),
			relatedWorks: list(detail.relatedWorks).map(normalizeAppleWork).filter(Boolean),
			// Apple only ships an editor pick for works it has curated; most obscure works
			// have none, so this stays null rather than an empty placeholder.
			editorChoice: normalizeAppleRecording(detail.editorChoice),
			url: trim(detail.url),
		};
		writeCacheEntry(owner, key, fresh, options.ttl || APPLE_CACHE_TTL_MS);
		return { ...fresh, source: trim(payload.source) };
	}

	// The artist page only renders a 15-item shelf; Apple's see-all endpoint returns the
	// complete works catalogue 30 at a time (Bach: 1212 works) and needs no credentials.
	async function loadAppleArtistWorks(artistSlug, options = {}) {
		const owner = options.root || root;
		const candidate = trim(artistSlug).replace(/^.*\/artist\//, "").replace(/[/?#].*$/, "").replace(/\/+$/, "");
		if (!candidate) throw new Error("apple-artist-slug-required");
		// A numeric Apple artist id is not a see-all slug; send it as artistId so the
		// helper can resolve the real slug from the SSR page.
		const numeric = /^[0-9]+$/.test(candidate);
		const slug = numeric ? "" : candidate;
		const page = Math.max(0, Math.floor(Number(options.page) || 0));
		const pages = Math.min(APPLE_WORKS_MAX_PAGES, Math.max(1, Math.floor(Number(options.pages) || 1)));
		const storefront = trim(options.storefront) || "us";
		const query = normalizeAppleWorksQuery(options.query);
		const queryKey = query ? `.q.${query.toLocaleLowerCase()}` : "";
		const key = `${APPLE_WORKS_CACHE_PREFIX}.${storefront}.${candidate}${queryKey}.${page}.${pages}`;
		if (!options.force) {
			const cached = readCacheEntry(owner, key);
			if (cached) return { ...cached, source: "cache" };
		}
		const payload = await helperPost("/proxy/apple-classical-works", {
			artistId: trim(options.artistId) || (numeric ? candidate : ""),
			artistSlug: slug,
			storefront,
			page,
			pages,
			query,
		}, options);
		const fresh = {
			slug: trim(payload.slug) || candidate,
			query: trim(payload.query) || query,
			page: Number(payload.page ?? page),
			total: Number(payload.total || 0),
			nextPage: payload.nextPage == null ? -1 : Number(payload.nextPage),
			hasMore: Boolean(payload.hasMore),
			works: list(payload.works).map(normalizeAppleWork).filter(Boolean),
		};
		writeCacheEntry(owner, key, fresh, options.ttl || APPLE_CACHE_TTL_MS);
		return { ...fresh, source: trim(payload.source) };
	}

	// The work page shelf is a 15-row preview, so the full "Popular Recordings" list comes
	// from the see-all endpoint 30 rows at a time.
	async function loadAppleWorkRecordings(workId, options = {}) {
		const owner = options.root || root;
		const rawId = trim(workId);
		const id = normalizeAppleWorkId(rawId);
		if (!id) throw createAppleError(rawId ? "apple-work-id-invalid" : "apple-work-id-required");
		const storefront = trim(options.storefront) || "us";
		const page = Math.max(0, Math.floor(Number(options.page) || 0));
		const pages = Math.min(APPLE_RECORDINGS_MAX_PAGES, Math.max(1, Math.floor(Number(options.pages) || 1)));
		const query = normalizeAppleWorksQuery(options.query);
		const queryKey = query ? `.q.${query.toLocaleLowerCase()}` : "";
		const key = `${APPLE_RECORDINGS_CACHE_PREFIX}.${storefront}.${id}${queryKey}.${page}.${pages}`;
		if (!options.force) {
			const cached = readCacheEntry(owner, key);
			if (cached) return { ...cached, source: "cache" };
		}
		const payload = await helperPost("/proxy/apple-classical-recordings", {
			workId: id,
			storefront,
			page,
			pages,
			query,
		}, options);
		const fresh = {
			workId: trim(payload.workId) || id,
			query: trim(payload.query) || query,
			page: Number(payload.page ?? page),
			total: Number(payload.total || 0),
			nextPage: payload.nextPage == null ? -1 : Number(payload.nextPage),
			hasMore: Boolean(payload.hasMore),
			recordings: list(payload.recordings).map(normalizeAppleRecording).filter(Boolean),
		};
		writeCacheEntry(owner, key, fresh, options.ttl || APPLE_CACHE_TTL_MS);
		return { ...fresh, source: trim(payload.source) };
	}

	// Resolve recording album ids to their exact Apple album titles. Cache one entry per
	// album so a page only batches the ids it has never seen, and keep helper outages
	// non-fatal: already cached albums still render while the rest fall back to search.
	async function loadAppleAlbums(albumIds, options = {}) {
		const owner = options.root || root;
		const storefront = (trim(options.storefront) || "us").toLocaleLowerCase();
		const ids = [];
		const seen = new Set();
		for (const raw of list(albumIds)) {
			const id = normalizeAppleAlbumId(raw);
			if (!id || seen.has(id)) continue;
			seen.add(id);
			ids.push(id);
			if (ids.length >= APPLE_ALBUM_MAX_BATCH) break;
		}
		const albums = {};
		if (!ids.length) return albums;
		const cachedAlbums = {};
		const missing = [];
		for (const id of ids) {
			const key = `${APPLE_ALBUM_CACHE_PREFIX}.${storefront}.${id}`;
			const cached = normalizeAppleAlbum(readCacheEntry(owner, key), id);
			if (cached) {
				cachedAlbums[id] = cached;
				if (!options.force) {
					albums[id] = cached;
					continue;
				}
			}
			missing.push(id);
		}
		if (!missing.length) return albums;
		let payload;
		try {
			payload = await helperPost("/proxy/apple-classical-albums", { albumIds: missing, storefront }, options);
		} catch (_) {
			return { ...cachedAlbums, ...albums };
		}
		const requested = new Set(missing);
		for (const value of list(payload?.albums)) {
			const id = normalizeAppleAlbumId(value?.id);
			if (!id || !requested.has(id)) continue;
			const album = normalizeAppleAlbum(value, id);
			if (!album) continue;
			albums[id] = album;
			writeCacheEntry(owner, `${APPLE_ALBUM_CACHE_PREFIX}.${storefront}.${id}`, album, options.ttl || APPLE_CACHE_TTL_MS);
		}
		// A forced refresh must not turn a partial helper response into a miss for
		// albums that were already cached successfully.
		return { ...cachedAlbums, ...albums };
	}

	function clearAppleCache(owner = root) {
		return pruneAppleCache(owner, [APPLE_ARTIST_CACHE_PREFIX, ...APPLE_WORK_CACHE_PREFIXES, APPLE_WORKS_CACHE_PREFIX, ...APPLE_RECORDINGS_CACHE_PREFIXES, APPLE_ALBUM_CACHE_PREFIX], 0);
	}

	async function fetchArtistPayload(id, options = {}) {
		const spicetify = options.spicetify || root.Spicetify;
		const definition = spicetify?.GraphQL?.Definitions?.queryArtistOverview;
		if (!definition || typeof spicetify?.GraphQL?.Request !== "function") {
			throw new Error("artist-query-unavailable");
		}
		const response = await spotifyRequest(spicetify, definition, {
			uri: `spotify:artist:${id}`,
			locale: "zh-CN",
			includePrerelease: true,
		});
		const normalized = normalizeArtistOverview(response);
		normalized.appleError = null;
		try {
			const apple = await loadAppleArtist(id, { ...options, artistName: normalized.name });
			normalized.appleError = null;
			normalized.appleSource = apple.source;
			normalized.appleHeader = apple.header;
			normalized.appleWorks = apple.works;
			if (apple.works.length) {
				const localWorks = new Map(normalized.works.map((work) => [work.name.toLocaleLowerCase(), work]));
				normalized.works = apple.works.map((work) => {
					const local = localWorks.get(work.name.toLocaleLowerCase());
					return {
						id: work.id,
						name: work.name,
						subtitle: work.catalogue,
						catalogue: work.catalogue,
						appleWorksId: work.id,
						recordingCount: work.recordingCount,
						image: local?.image || "",
						recordings: local?.recordings || [],
					};
				});
				const unmatched = normalized.works.filter((work) => !work.recordings.length);
				if (unmatched.length) {
					const filled = attachRecordingsToWorks(unmatched, normalized.recordings);
					const filledById = new Map(filled.map((work) => [work.id, work]));
					normalized.works = normalized.works.map((work) => filledById.get(work.id) || work);
				}
			}
		} catch (error) {
			// Apple is an additive layer: keep every Spotify-backed section visible, but
			// retain the structured failure so the page can show a warning and retry.
			normalized.appleSource = "error";
			normalized.appleError = appleErrorDetails(error);
		}
		normalized.hasWorks = normalized.works.length > 0;
		normalized.worksFallback = !normalized.hasWorks && normalized.recordings.length > 0;
		if (!normalized.uri) normalized.uri = `spotify:artist:${id}`;
		return normalized;
	}

	// A failed Apple refresh must not erase Apple fields that were already good in the
	// cached artist payload. The warning still reflects the failed refresh.
	function preserveArtistApple(fresh, previous) {
		if (!fresh?.appleError || !previous?.appleHeader) return fresh;
		return {
			...fresh,
			appleSource: previous.appleSource || "cache",
			appleHeader: previous.appleHeader,
			appleWorks: previous.appleWorks || fresh.appleWorks || [],
			works: previous.works || fresh.works,
			hasWorks: previous.hasWorks ?? fresh.hasWorks,
			worksFallback: previous.worksFallback ?? fresh.worksFallback,
			appleError: fresh.appleError,
		};
	}

	// Serves the cached artist payload instantly so repeat visits skip the 1-2s Spotify query.
	// Stale entries are refreshed in the background and handed to options.onRefresh.
	async function loadArtist(artistId, options = {}) {
		const owner = options.root || root;
		const id = trim(artistId);
		if (!/^[A-Za-z0-9]{22}$/.test(id)) throw new Error("invalid-artist-id");
		const key = `${ARTIST_CACHE_PREFIX}.${id}`;
		if (!options.force) {
			const record = readCacheRecord(owner, key);
			if (record) {
				const ageMs = Math.max(0, Date.now() - Number(record.cachedAt || 0));
				if (ageMs > Number(options.refreshAfterMs || ARTIST_REFRESH_MS)) {
					fetchArtistPayload(id, options)
						.then((fresh) => {
							const merged = preserveArtistApple(fresh, record.value);
							// Do not persist a degraded artist payload over a good cache. The
							// live warning still reaches onRefresh, but a reload can keep using
							// the last complete artist document.
							if (!merged.appleError) writeCacheEntry(owner, key, merged, options.ttl || ARTIST_CACHE_TTL_MS);
							if (typeof options.onRefresh === "function") options.onRefresh(merged);
						})
						.catch(() => {});
				}
				return { ...record.value, artistSource: "cache", artistCacheAgeMs: ageMs };
			}
		}
		const fresh = await fetchArtistPayload(id, options);
		const previous = readCacheRecord(owner, key)?.value;
		const merged = preserveArtistApple(fresh, previous);
		if (!merged.appleError) writeCacheEntry(owner, key, merged, options.ttl || ARTIST_CACHE_TTL_MS);
		return { ...merged, artistSource: "network" };
	}

	// Read the live native collection independently from the long-lived artist cache.
	async function loadArtistLikedSongs(artistId, options = {}) {
		const id = trim(artistId);
		if (!/^[A-Za-z0-9]{22}$/.test(id)) throw new Error("invalid-artist-id");
		const api = (options.spicetify || root.Spicetify)?.Platform?.LibraryAPI;
		if (typeof api?.getArtistView !== "function") throw new Error("artist-collection-unavailable");
		const request=()=>api.getArtistView(`spotify:artist:${id}`);
        const view = await (root.SpotifyClassicalRequests?.run(request,{label:'读取已点赞',isActive:options.isActive})||request());
		const count = Math.max(0, Math.floor(Number(view?.numberOfExplicitlyLikedTracks) || 0));
		return { count, path: `/artist/${id}/saved` };
	}

	function clearArtistCache(owner = root) {
		return pruneAppleCache(owner, [ARTIST_CACHE_PREFIX], 0);
	}

	pruneAppleCache(root, [APPLE_ARTIST_CACHE_PREFIX, ...APPLE_WORK_CACHE_PREFIXES, APPLE_WORKS_CACHE_PREFIX, ...APPLE_RECORDINGS_CACHE_PREFIXES, APPLE_ALBUM_CACHE_PREFIX, ARTIST_CACHE_PREFIX]);

	root.SpotifyClassicalDataModel = Object.freeze({
		APPLE_ARTIST_CACHE_PREFIX,
		APPLE_CACHE_TTL_MS,
		APPLE_WORK_CACHE_PREFIX,
		APPLE_WORK_CACHE_LEGACY_PREFIXES,
		APPLE_WORK_CACHE_PREFIXES,
		APPLE_WORKS_CACHE_PREFIX,
		APPLE_RECORDINGS_CACHE_PREFIX,
		APPLE_RECORDINGS_CACHE_LEGACY_PREFIXES,
		APPLE_RECORDINGS_CACHE_PREFIXES,
		APPLE_ALBUM_CACHE_PREFIX,
		APPLE_ALBUM_MAX_BATCH,
		ARTIST_CACHE_PREFIX,
		ARTIST_CACHE_TTL_MS,
		ARTIST_REFRESH_MS,
		aggregateWorks,
		clearAppleCache,
		clearArtistCache,
		pruneAppleCache,
		readCacheEntry,
		readCacheRecord,
		writeCacheEntry,
		attachRecordingsToWorks,
		extractStructuredWorks,
		firstImage,
		formatAppleImage,
		loadArtistLikedSongs,
		normalizeAppleHeader,
		normalizeAppleAlbum,
		normalizeAppleAlbumId,
		normalizeAppleRecording,
		normalizeAppleWork,
		normalizeAppleWorkId,
		normalizeAppleWorksQuery,
		normalizeArtistOverview,
		normalizeRecording,
		normalizeRelease,
		normalizeWork,
		stripMarkup,
		workTokens,
	});
	root.SpotifyClassicalData = Object.freeze({
  loadSpotifyArtistIdentity: async (uri, options = {}) => (await helperPost("/proxy/spotify-artist-identity", {uri}, {...options,label:'Spotify 艺人原名'})).artist,
  loadImportAlbum: async (albumId, options = {}) => (await helperPost("/proxy/apple-classical-import-album", { albumId, storefront: options.storefront || "us" }, options)).album, clearAppleCache, clearArtistCache, loadAppleAlbums, loadAppleArtist, loadAppleArtistWorks, loadAppleWork, loadAppleWorkRecordings, loadArtist, loadArtistLikedSongs });
})(typeof globalThis !== "undefined" ? globalThis : window);
