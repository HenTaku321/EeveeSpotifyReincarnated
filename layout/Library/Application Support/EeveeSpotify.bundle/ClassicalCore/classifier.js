// Strict Spotify metadata role classifier for the Classical Custom App.

(function initSpotifyClassicalClassifier(root) {
	"use strict";
 if (root.SpotifyClassicalClassifierModel && typeof module === "undefined") return;

	// v3: a minor soundtrack release must not veto a solo performer whose sampled
	// roles, repertoire and classical label consistently support the Classical page.
	const CLASSIFIER_VERSION = 5;
	const MIN_AUTO_SAMPLES = 3;
	const ROLE_RATIO = 0.8;
	const ROLE = Object.freeze({
		MAIN_ARTIST: 1,
		COMPOSER: 5,
		CONDUCTOR: 6,
		ORCHESTRA: 7,
	});

	function bytesFrom(value) {
		if (value instanceof Uint8Array) return value;
		if (value instanceof ArrayBuffer) return new Uint8Array(value);
		if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		throw new TypeError("protobuf bytes required");
	}

	function readVarint(bytes, state, limit = bytes.length) {
		let value = 0;
		let scale = 1;
		for (let count = 0; count < 10; count += 1) {
			if (state.offset >= limit) throw new Error("truncated protobuf varint");
			const byte = bytes[state.offset++];
			value += (byte & 0x7f) * scale;
			if (byte < 0x80) {
				if (!Number.isSafeInteger(value)) throw new Error("protobuf varint exceeds safe integer");
				return value;
			}
			scale *= 128;
		}
		throw new Error("invalid protobuf varint");
	}

	function readLength(bytes, state, limit) {
		const length = readVarint(bytes, state, limit);
		const end = state.offset + length;
		if (length < 0 || end < state.offset || end > limit) throw new Error("truncated protobuf field");
		return end;
	}

	function skipField(bytes, state, wire, limit) {
		switch (wire) {
			case 0:
				readVarint(bytes, state, limit);
				return;
			case 1:
				state.offset += 8;
				break;
			case 2:
				state.offset = readLength(bytes, state, limit);
				return;
			case 5:
				state.offset += 4;
				break;
			default:
				throw new Error("unsupported protobuf wire type");
		}
		if (state.offset > limit) throw new Error("truncated protobuf field");
	}

	function hex(bytes, start, end) {
		let output = "";
		for (let index = start; index < end; index += 1) output += bytes[index].toString(16).padStart(2, "0");
		return output;
	}

	function decodeText(bytes, start, end) {
		if (typeof TextDecoder === "function") return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(start, end));
		let encoded = "";
		for (let index = start; index < end; index += 1) encoded += `%${bytes[index].toString(16).padStart(2, "0")}`;
		try { return decodeURIComponent(encoded); } catch (_) { return ""; }
	}

	function parseArtistWithRole(bytes, start, end) {
		const state = { offset: start };
		let artistGid = "";
		let artistName = "";
		let role = 0;
		while (state.offset < end) {
			const key = readVarint(bytes, state, end);
			const field = Math.floor(key / 8);
			const wire = key & 7;
			if (!field) throw new Error("invalid protobuf field number");
			if ((field === 1 || field === 2) && wire === 2) {
				const valueEnd = readLength(bytes, state, end);
				if (field === 1) artistGid = hex(bytes, state.offset, valueEnd);
				else artistName = decodeText(bytes, state.offset, valueEnd);
				state.offset = valueEnd;
			} else if (field === 3 && wire === 0) {
				role = readVarint(bytes, state, end);
			} else {
				skipField(bytes, state, wire, end);
			}
		}
		if (artistGid.length !== 32 || !Number.isInteger(role) || role < 0 || role > 7) return null;
		return { artistGid, artistName, role };
	}

	function parseTrackArtistWithRoles(value) {
		const bytes = bytesFrom(value);
		const state = { offset: 0 };
		const roles = [];
		while (state.offset < bytes.length) {
			const key = readVarint(bytes, state);
			const field = Math.floor(key / 8);
			const wire = key & 7;
			if (!field) throw new Error("invalid protobuf field number");
			if (field === 32) {
				if (wire !== 2) throw new Error("invalid protobuf ArtistWithRole wire type");
				const end = readLength(bytes, state, bytes.length);
				const parsed = parseArtistWithRole(bytes, state.offset, end);
				if (parsed) roles.push(parsed);
				state.offset = end;
			} else {
				skipField(bytes, state, wire, bytes.length);
			}
		}
		return roles;
	}

	function cleanTexts(values) {
		return (Array.isArray(values) ? values : [])
			.map((value) => String(value || "").normalize("NFKC").trim().toLowerCase())
			.filter(Boolean);
	}

	function countMatches(texts, patterns) {
		return texts.reduce((total, text) => total + (patterns.some((pattern) => pattern.test(text)) ? 1 : 0), 0);
	}

	function evaluateDirectoryEvidence(directory = null) {
		const trackTitles = cleanTexts(directory?.trackTitles);
		const releaseTitles = cleanTexts(directory?.releaseTitles);
		const labels = cleanTexts(directory?.labels);
		const titles = trackTitles.concat(releaseTitles);
		const workPatterns = [
			/\b(?:symphon(?:y|ies)|concerto|sonata|quartet|quintet|trio|suite|overture|requiem|mass|cantata|oratorio|prelude|fugue|etude|nocturne|variation)s?\b/i,
			/\b(?:op\.?|opus|bwv|k\.?|kv|hob\.?|d\.?|rv|woo)\s*\d/i,
			/\b(?:major|minor)\b/i,
			/\b(?:complete|collected)\s+(?:works|symphonies|concertos|sonatas|quartets|recordings)\b/i,
		];
		const labelPatterns = [
			/\b(?:naxos|deutsche grammophon|decca classics|warner classics|sony classical|harmonia mundi|hyperion|chandos|bis records|ondine|ecm new series)\b/i,
		];
		const conflictPatterns = [
			/\b(?:soundtrack|motion picture|original score|film music|movie album|video game|television soundtrack)\b/i,
			/\b(?:pop classics?|classical crossover|rock symphon(?:y|ies)|greatest hits|love songs?|christmas pop)\b/i,
		];
		const workMatches = countMatches(titles, workPatterns);
		const classicalLabelMatches = countMatches(labels, labelPatterns);
		const negativeMatches = countMatches(titles.concat(labels), conflictPatterns);
		const positiveSignals = Number(workMatches >= 2) + Number(classicalLabelMatches >= 1);
		return Object.freeze({
			strong: workMatches >= 1 && workMatches + classicalLabelMatches >= 2,
			conflict: negativeMatches > 0,
			positiveSignals,
			workMatches,
			classicalLabelMatches,
			negativeMatches,
		});
	}

	function normalizeGid(value) {
		const gid = String(value || "").trim().toLowerCase();
		return /^[a-f0-9]{32}$/.test(gid) ? gid : "";
	}

	function ratio(count, total) {
		return total > 0 ? count / total : 0;
	}

	function result(decision, role, confidence, evidence) {
		return Object.freeze({
			classical: decision !== "spotify-only",
			role,
			confidence: Math.max(0, Math.min(1, Number(confidence.toFixed(3)))),
			decision,
			evidence: Object.freeze(evidence.slice()),
			classifierVersion: CLASSIFIER_VERSION,
		});
	}

	function classifyArtist(input = null) {
		const artistGid = normalizeGid(input?.artistGid);
		const tracks = (Array.isArray(input?.tracks) ? input.tracks : []).filter((track) => Array.isArray(track?.roles));
		const evidence = [];
		if (!artistGid || tracks.length === 0) return result("spotify-only", "unknown", 0, ["no-valid-role-samples"]);

		const stats = tracks.map((track) => {
			const own = track.roles.filter((entry) => normalizeGid(entry?.artistGid) === artistGid).map((entry) => Number(entry.role));
			const otherRoles = track.roles.filter((entry) => normalizeGid(entry?.artistGid) !== artistGid).map((entry) => Number(entry.role));
			return {
				own,
				hasOtherComposer: otherRoles.includes(ROLE.COMPOSER),
				hasSupportingClassical: otherRoles.includes(ROLE.CONDUCTOR) || otherRoles.includes(ROLE.ORCHESTRA),
				title: String(track.title || ""),
			};
		}).filter((track) => track.own.length > 0);
		const total = stats.length;
		if (!total) return result("spotify-only", "unknown", 0, ["target-absent-from-samples"]);

		const countRole = (role) => stats.filter((track) => track.own.includes(role)).length;
		const counts = {
			composer: countRole(ROLE.COMPOSER),
			conductor: countRole(ROLE.CONDUCTOR),
			orchestra: countRole(ROLE.ORCHESTRA),
			main: countRole(ROLE.MAIN_ARTIST),
			otherComposer: stats.filter((track) => track.hasOtherComposer).length,
			supporting: stats.filter((track) => track.hasSupportingClassical).length,
		};

		let role = "unknown";
		let roleCount = 0;
		if (ratio(counts.composer, total) >= ROLE_RATIO) [role, roleCount] = ["composer", counts.composer];
		else if (ratio(counts.conductor, total) >= ROLE_RATIO) [role, roleCount] = ["conductor", counts.conductor];
		else if (ratio(counts.orchestra, total) >= ROLE_RATIO) [role, roleCount] = ["orchestra", counts.orchestra];
		else if (ratio(counts.main, total) >= ROLE_RATIO && ratio(counts.otherComposer, total) >= ROLE_RATIO) [role, roleCount] = ["performer", counts.main];

		if (role !== "unknown") evidence.push(`target-${role}:${roleCount}/${total}`);
		evidence.push(`valid-samples:${total}`);
		if (counts.otherComposer) evidence.push(`other-composer:${counts.otherComposer}/${total}`);
		if (counts.supporting) evidence.push(`supporting-classical:${counts.supporting}/${total}`);

		const directory = evaluateDirectoryEvidence({
			trackTitles: stats.map((track) => track.title),
			releaseTitles: input?.directory?.releaseTitles,
			labels: input?.directory?.labels,
		});
		if (directory.strong) evidence.push(`directory-strong:${directory.workMatches}+${directory.classicalLabelMatches}`);
		if (directory.conflict) evidence.push(`directory-conflict:${directory.negativeMatches}`);

		if (role === "unknown") {
			const partialClassicalRole = counts.composer + counts.conductor + counts.orchestra > 0;
			if (partialClassicalRole || (!directory.conflict && directory.strong)) {
				if (partialClassicalRole) evidence.push("partial-classical-role-graph");
				return result("offer-classical", "unknown", directory.strong ? 0.45 : 0.3, evidence);
			}
			return result("spotify-only", "unknown", 0.1, evidence);
		}
		const roleRatio = ratio(roleCount, total);
		const structureOk = role === "composer"
			|| (role === "performer"
				? counts.supporting > 0 || directory.workMatches >= 2
				: ratio(counts.otherComposer, total) >= ROLE_RATIO);
		const enoughSamples = total >= MIN_AUTO_SAMPLES;
		const sampleDirectory = evaluateDirectoryEvidence({ trackTitles: stats.map((track) => track.title) });
		const releaseTitles = cleanTexts(input?.directory?.releaseTitles);
		const releaseDirectory = evaluateDirectoryEvidence({ releaseTitles });
		// Keep the crossover veto unless the conflict is confined to a small minority
		// of releases and the target's actual sampled repertoire is predominantly classical.
		const incidentalReleaseConflict = role === "performer" && directory.conflict
			&& !sampleDirectory.conflict && ratio(sampleDirectory.workMatches, total) >= ROLE_RATIO
			&& directory.classicalLabelMatches > 0
			&& releaseDirectory.negativeMatches === directory.negativeMatches
			&& 1 - ratio(releaseDirectory.negativeMatches, releaseTitles.length) >= ROLE_RATIO;
		if (incidentalReleaseConflict) evidence.push("incidental-release-conflict");
		const canAuto = enoughSamples && structureOk && directory.strong && (!directory.conflict || incidentalReleaseConflict);
		const confidence = canAuto ? Math.min(0.99, 0.55 + roleRatio * 0.3 + Math.min(0.14, directory.positiveSignals * 0.07))
			: Math.min(0.79, 0.35 + roleRatio * 0.25 + (directory.strong ? 0.12 : 0));
		return result(canAuto ? "auto-classical" : "offer-classical", role, confidence, evidence);
	}

	function corroborateAppleArtist(classification, artistName, header) {
		if (classification?.decision !== "offer-classical") return classification;
		const clean = value => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/^(sir|dame)\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
		if (!clean(artistName) || clean(artistName) !== clean(header?.name)) return classification;
		const role = String(header?.role || header?.subtitle || "");
		// A verified conducting/orchestral career corroborates the role samples
		// even when a composer's popular musicals dominate Spotify's top tracks.
		const composerConfirmed = /^composer$/i.test(role.trim()) && classification.role === "composer"
			&& classification.evidence.some(x => x.startsWith("target-composer:"))
			&& !classification.evidence.some(x => x.startsWith("directory-conflict:"));
		const ensembleConfirmed = /\b(conductor|orchestra)\b/i.test(role)
			&& classification.evidence.some(x => x.startsWith("directory-strong:"))
			&& classification.evidence.some(x => /^target-(composer|conductor|orchestra):/.test(x));
		if (!composerConfirmed && !ensembleConfirmed) return classification;
		const count = Number(classification.evidence.find(x => x.startsWith("valid-samples:"))?.split(":")[1]);
		if (count < MIN_AUTO_SAMPLES) return classification;
		return result("auto-classical", classification.role, 0.95, [...classification.evidence, "apple-identity-role-confirmed"]);
	}

	const model = Object.freeze({
		CLASSIFIER_VERSION,
		corroborateAppleArtist,
		MIN_AUTO_SAMPLES,
		ROLE,
		classifyArtist,
		evaluateDirectoryEvidence,
		parseTrackArtistWithRoles,
	});
	root.SpotifyClassicalClassifierModel = model;
	root.SpotifyClassicalClassifier = Object.freeze({
		classifyArtist,
		getCachedClassification(artistId) {
			return root.SpotifyClassicalRuntime?.getCachedClassification?.(artistId) || null;
		},
		parseTrackArtistWithRoles,
	});
})(typeof globalThis !== "undefined" ? globalThis : window);
