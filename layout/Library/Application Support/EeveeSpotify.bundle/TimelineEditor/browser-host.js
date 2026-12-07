(function initLyricsTimelineBrowserHost(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LyricsTimelineBrowserHost = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createLyricsTimelineBrowserHost() {
  "use strict";

  const LOAD_ENDPOINT = "/v1/share-editor/lyrics";
  const SAVE_ENDPOINT = "/v1/lyrics/edit";
  const VALIDATE_CANONICAL_ENDPOINT = "/v1/share-editor/validate";
  const TRANSLATE_ENDPOINT = "/v1/share-editor/translate";
  const MODELS_ENDPOINT = "/v1/translation/models";
  const SEGMENTS_ENDPOINT = "/v1/segments";
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const REQUEST_TIMEOUT_MS = 200000;

  function emptyImportDocument(track) {
    return {
      ok: true,
      source: "empty",
      // Reserved absent-record CAS value: a first save must conflict with
      // any lyrics created after this 404, rather than replace that record.
      hash: "0".repeat(64),
      track,
      lyrics: {
        noLyrics: true,
        reason: "not-found",
        lyrics: { syncType: "UNSYNCED", lines: [] },
      },
    };
  }

  async function readJSON(response) {
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > MAX_RESPONSE_BYTES) throw new RangeError("歌词响应过大");
    const status = Number(response.status || 0);
    const prefix = status ? `HTTP ${status}: ` : "";
    let payload;
    try { payload = JSON.parse(body); } catch (_) {
      const error = new Error(`${prefix}歌词服务返回了无效 JSON`);
      error.status = status;
      throw error;
    }
    if (!response.ok || !payload || payload.ok !== true) {
      const reason = String(payload && (payload.reason || payload.error) || `歌词请求失败 (${response.status})`);
      const missing = Array.isArray(payload?.missingFields) ? payload.missingFields.map(String).filter(Boolean) : [];
      const details = [];
      if (payload?.detail) details.push(String(payload.detail));
      if (missing.length) details.push(`missing fields: ${missing.join(", ")}`);
      if (Number(payload?.upstreamStatus) > 0) details.push(`upstream HTTP ${Number(payload.upstreamStatus)}`);
      const detail = details.join("; ");
      const error = new Error(`${prefix}${detail ? `${reason}: ${detail}` : reason}`);
      error.status = status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  function createHost(options) {
    if (typeof options?.fetchImpl !== "function") throw new TypeError("fetchImpl is required");
    if (typeof options?.applyDocument !== "function") throw new TypeError("applyDocument is required");
    let token = "";
    const request = async (url, init, signal) => {
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      if (token) headers["X-MITM-Lyrics-Token"] = token;
      const controller = new AbortController();
      let timeout;
      let cancel;
      const interrupted = new Promise((_resolve, reject) => {
        const abort = (message, name) => {
          const error = new Error(message);
          error.name = name;
          reject(error);
          controller.abort();
        };
        cancel = () => abort("歌词服务请求已取消", "AbortError");
        timeout = setTimeout(() => abort("歌词服务请求超时（200 秒）", "TimeoutError"), REQUEST_TIMEOUT_MS);
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
      });
      try {
        // The deadline includes response.text(), even if the host fetch ignores abort.
        return await Promise.race([
          interrupted,
          (async () => {
            if (controller.signal.aborted) return;
            return readJSON(await options.fetchImpl(url, {
              ...init, headers, credentials: "same-origin", cache: "no-store", signal: controller.signal,
            }));
          })(),
        ]);
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
      }
    };
    return Object.freeze({
      async bootstrap(payload) {
        const track = payload && payload.track;
        if (!track || !String(track.trackId || "").trim()) throw new TypeError("当前曲目缺少 track ID");
        token = String(payload.token || "").trim();
        const normalizedTrack = {
          trackId: String(track.trackId || "").trim(),
          title: String(track.title || "").trim(),
          artist: String(track.artist || "").trim(),
          album: String(track.album || "").trim(),
        };
        let document;
        try {
          document = await request(LOAD_ENDPOINT, {
            method: "POST",
            body: JSON.stringify({ track: normalizedTrack }),
          });
        } catch (error) {
          if (error?.status !== 404 || error?.payload?.reason !== "not-found") throw error;
          document = emptyImportDocument(normalizedTrack);
        }
        options.applyDocument(document);
        return document;
      },
      async command(message) {
        const command = String(message && message.command || "");
        if (["getPlayerState", "seek", "play", "pause"].includes(command)) {
          options.postPlayerCommand?.({
            command,
            ...(command === "seek" ? { positionMs: Math.max(0, Math.round(Number(message.positionMs) || 0)) } : {}),
          });
          return null;
        }
        if (command === "translate") {
          return request(TRANSLATE_ENDPOINT, { method: "POST", body: JSON.stringify(message.payload || {}) }, message.signal);
        }
        if (command === "models") {
          return request(MODELS_ENDPOINT, { method: "GET" });
        }
        if (command === "validateCanonical") {
          return request(VALIDATE_CANONICAL_ENDPOINT, { method: "POST", body: JSON.stringify(message.payload || {}) }, message.signal);
        }
        if (command === "segmentsGet") {
          const trackId = String(message.trackId || "").trim();
          if (!trackId) throw new TypeError("片段规则请求缺少 track ID");
          return request(`${SEGMENTS_ENDPOINT}?trackId=${encodeURIComponent(trackId)}`, { method: "GET" });
        }
        if (command === "segmentsPut") {
          return request(SEGMENTS_ENDPOINT, { method: "PUT", body: JSON.stringify(message.payload || {}) });
        }
        if (command !== "save") return null;
        try {
          const result = await request(SAVE_ENDPOINT, { method: "POST", body: JSON.stringify(message.payload || {}) });
          if (message.notify !== false) options.onSaveResult({ ok: true, hash: String(result.hash || "") });
          return result;
        } catch (error) {
          if (message.notify !== false) {
            options.onSaveResult({
              ok: false,
              reason: String(error.payload?.reason || error.message || "save-failed"),
              currentHash: String(error.payload?.hash || error.payload?.currentHash || ""),
            });
          }
          throw error;
        }
      },
    });
  }

  return Object.freeze({ LOAD_ENDPOINT, SAVE_ENDPOINT, VALIDATE_CANONICAL_ENDPOINT, TRANSLATE_ENDPOINT, MODELS_ENDPOINT, SEGMENTS_ENDPOINT, createHost });
});
