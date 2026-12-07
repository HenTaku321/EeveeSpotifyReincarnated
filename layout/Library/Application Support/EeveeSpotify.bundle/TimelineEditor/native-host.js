// Transport only: platform controls call the same state/history and rendering APIs.
(function (root) {
  "use strict";
  const enabled = root.__LYRICS_NATIVE_HOST__ === true || new URLSearchParams(root.location.search).get("host") === "spotify";
  if (!enabled) return;
  document.documentElement.classList.add("native-editor-host");
  let parentOrigin = "";
  let publishPending = false;
  const api = () => root.LyricsTimelineEditor || root.ShareEditor;
  const channel = () => root.webkit?.messageHandlers?.timelineEditor || root.webkit?.messageHandlers?.shareEditor;
  const send = (message) => {
    if (channel()) channel().postMessage(message);
    else if (parentOrigin) root.parent.postMessage({ type: "mitm-lyrics-native", ...message }, parentOrigin);
  };
  const publish = () => {
    if (publishPending) return;
    publishPending = true;
    requestAnimationFrame(() => {
      publishPending = false;
      const snapshot = api()?.snapshot?.();
      if (snapshot) send({ command: "nativeState", snapshot });
    });
  };
  root.LyricsNativeHost = {
    async command(message) {
      try {
        const result = await api().command(message);
        publish();
        if (message.requestId) send({ command: "nativeResult", requestId: message.requestId, ok: true, result });
        return result;
      } catch (error) {
        publish();
        send({ command: "nativeResult", requestId: message.requestId, ok: false, error: error.message });
        return null;
      }
    },
    publish,
  };
  root.addEventListener("lyrics-native-change", publish);
  root.addEventListener("message", (event) => {
    if (event.source !== root.parent || !["https://xpui.app.spotify.com", "https://open.spotify.com", root.location.origin].includes(event.origin)) return;
    if (event.data?.type === "mitm-lyrics-editor-bootstrap") { parentOrigin = event.origin; publish(); }
    if (event.data?.type === "mitm-lyrics-native-command" && event.origin === parentOrigin) root.LyricsNativeHost.command(event.data);
  });
  root.addEventListener("DOMContentLoaded", publish, { once: true });
})(window);
