import Foundation
import JavaScriptCore
import UIKit
#if MITM_LYRICS_STANDALONE
import MITMLyricsStudioC
#endif

final class ClassicalJavaScriptRuntime {
    static let shared = ClassicalJavaScriptRuntime()
    static let progressNotification = Notification.Name("MITMClassicalJobProgress")
    private let queue = DispatchQueue(label: "mitm.classical.javascript")
    private var context: JSContext?
    private var callbacks: [String: (Result<Any, Error>) -> Void] = [:]
    private var timers: [String: DispatchWorkItem] = [:]
    private var sessions: [String: URLSession] = [:]
    private var configuration: LyricsShareEditorConfiguration?
    private var error: Error?
    var onProgress: (([String: Any]) -> Void)?
    private var backgroundObserver: NSObjectProtocol?
    private var generation = 0
    private init() {
        queue.async { self.initialize() }
        backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            var task = UIBackgroundTaskIdentifier.invalid
            task = UIApplication.shared.beginBackgroundTask(withName: "保存古典乐收录进度") { UIApplication.shared.endBackgroundTask(task); task = .invalid }
            self.call("pause") { _ in
                UserDefaults.standard.synchronize()
                if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
            }
        }
    }
    private func initialize() {
        do {
            let config = try LyricsShareEditorConfiguration.current(); configuration = config
            guard let context = JSContext(), let core = BundleHelper.shared.shareEditorDirectoryURL?.deletingLastPathComponent().appendingPathComponent("ClassicalCore") else { throw LyricsShareEditorError.configuration("古典乐组件未安装") }
            self.context = context
            context.exceptionHandler = { [weak self] _, exception in self?.error = LyricsShareEditorError.invalidResponse(exception?.toString() ?? "古典乐组件加载失败") }
            let storageGet: @convention(block) (String) -> String? = { UserDefaults.standard.string(forKey: "mitm.classical.js." + $0) }
            let storagePut: @convention(block) (String, String) -> Void = { key, value in
                if value.utf8.count <= 4 * 1024 * 1024 { UserDefaults.standard.set(value, forKey: "mitm.classical.js." + key) }
            }
            let timer: @convention(block) (JSValue, Double) -> String = { [weak self] callback, milliseconds in
                guard let self = self else { return "" }; let id = UUID().uuidString
                let item = DispatchWorkItem { [weak self] in self?.timers.removeValue(forKey: id); callback.call(withArguments: []) }
                self.timers[id] = item; self.queue.asyncAfter(deadline: .now() + max(0, milliseconds) / 1000, execute: item); return id
            }
            let cancel: @convention(block) (String) -> Void = { [weak self] id in self?.timers.removeValue(forKey: id)?.cancel() }
            let fetch: @convention(block) (String, String, String, JSValue) -> Void = { [weak self] id, url, initJSON, callback in self?.request(id: id, url, options: initJSON, callback: callback) }
            let cancelFetch: @convention(block) (String) -> Void = { [weak self] id in self?.sessions.removeValue(forKey: id)?.invalidateAndCancel() }
            let finish: @convention(block) (String, String, Bool) -> Void = { [weak self] id, json, ok in
                guard let callback = self?.callbacks.removeValue(forKey: id) else { return }
                let value = (try? JSONSerialization.jsonObject(with: Data(json.utf8), options: [.fragmentsAllowed])) ?? NSNull()
                DispatchQueue.main.async { callback(ok ? .success(value) : .failure(LyricsShareEditorError.invalidResponse(value as? String ?? "请求失败"))) }
            }
            let progress: @convention(block) (String) -> Void = { [weak self] json in
                let value = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
                DispatchQueue.main.async {
                    self?.onProgress?(value)
                    NotificationCenter.default.post(name: Self.progressNotification, object: nil, userInfo: value)
                }
            }
            context.setObject(storageGet, forKeyedSubscript: "__storageGet" as NSString)
            context.setObject(storagePut, forKeyedSubscript: "__storagePut" as NSString)
            context.setObject(timer, forKeyedSubscript: "__timer" as NSString)
            context.setObject(cancel, forKeyedSubscript: "__cancelTimer" as NSString)
            context.setObject(fetch, forKeyedSubscript: "__fetch" as NSString)
            context.setObject(cancelFetch, forKeyedSubscript: "__cancelFetch" as NSString)
            context.setObject(finish, forKeyedSubscript: "__finish" as NSString)
            context.setObject(progress, forKeyedSubscript: "__progress" as NSString)
            let base = config.endpointURL.deletingLastPathComponent().deletingLastPathComponent().absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            context.setObject(base, forKeyedSubscript: "__serverBase" as NSString)
            context.evaluateScript("""
            globalThis.window = globalThis;
            globalThis.console = {log(){},warn(){},error(){}};
            globalThis.localStorage = {getItem: __storageGet, setItem: __storagePut, removeItem: key => __storagePut(key, '')};
            globalThis.sessionStorage = {getItem: () => null, setItem(){}, removeItem(){}};
            globalThis.setTimeout = (fn, ms = 0, ...args) => __timer(() => fn(...args), ms);
            globalThis.clearTimeout = __cancelTimer;
            globalThis.AbortController = class { constructor(){ const listeners=[]; this.signal={aborted:false, addEventListener:(_,fn)=>listeners.push(fn),removeEventListener:(_,fn)=>{const i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);}}; this.abort=()=>{this.signal.aborted=true;listeners.forEach(fn=>fn());}; } };
            if (!Array.prototype.at) Array.prototype.at = function(i){return this[i<0?this.length+i:i];};
            let requestSequence = 0;
            globalThis.fetch = (url, init = {}) => new Promise((resolve,reject) => {
              const id = 'request-' + (++requestSequence), abort = () => { __cancelFetch(id); reject(Object.assign(Error('已取消'),{name:'AbortError'})); };
              if(init.signal?.aborted){abort();return;}
              init.signal?.addEventListener('abort',abort);
              __fetch(id, String(url), JSON.stringify({method:init.method||'GET',body:init.body}), json => {
                init.signal?.removeEventListener('abort',abort);
                const r=JSON.parse(json); if(r.error){reject(Error(r.error));return;}
                if(init.signal?.aborted){abort();return;}
                resolve({ok:r.status>=200&&r.status<300,status:r.status,headers:{get:key=>r.headers?.[key.toLowerCase()]||null},
                  json:async()=>JSON.parse(r.body),text:async()=>r.body,arrayBuffer:async()=>new Uint8Array(r.bytes||[]).buffer});
              });
            });
            globalThis.MITMRepositoryApi = {getConfigAsync:async()=>({base:__serverBase,token:'native-transport'})};
            """)
            for file in ["request-gate.js", "data.js", "classifier.js", "work-library.js", "import-names.js", "library-filing.js", "recording-cache.js", "recording-match.js", "translation-names.js", "library-import.js", "personal-library.js", "mobile-adapter.js", "application.js"] {
                let url = core.appendingPathComponent(file)
                context.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
                if let error = error { throw error }
            }
            context.evaluateScript("""
            globalThis.__classicalRecordingAdapter = SpotifyClassicalMobileAdapter.create();
            globalThis.__classical = SpotifyClassicalApplication.create({adapter:__classicalRecordingAdapter,notify:job=>__progress(JSON.stringify(job))});
            __classical.restore().then(job=>{if(job)__progress(JSON.stringify(job));});
            """)
        } catch { self.error = error }
    }
    func reloadConfiguration() {
        call("pause") { [weak self] _ in self?.queue.async {
            guard let self = self else { return }; self.generation += 1
            for session in self.sessions.values { session.invalidateAndCancel() }; self.sessions.removeAll()
            for timer in self.timers.values { timer.cancel() }; self.timers.removeAll()
            let pending = self.callbacks; self.callbacks.removeAll()
            DispatchQueue.main.async { for callback in pending.values { callback(.failure(LyricsShareEditorError.configuration("服务设置已改变，请重试"))) } }
            self.error = nil; self.context = nil; self.initialize()
        } }
    }
    func call(_ method: String, _ args: [Any] = [], completion: @escaping (Result<Any, Error>) -> Void = { _ in }) {
        queue.async {
            guard let context = self.context, self.error == nil else { let error = self.error ?? LyricsShareEditorError.configuration("古典乐组件未就绪"); DispatchQueue.main.async { completion(.failure(error)) }; return }
            guard let data = try? JSONSerialization.data(withJSONObject: args), let json = String(data: data, encoding: .utf8),
                  let keyData = try? JSONSerialization.data(withJSONObject: [method]), let keyJSON = String(data: keyData, encoding: .utf8) else { DispatchQueue.main.async { completion(.failure(LyricsShareEditorError.invalidResponse("无法编码古典乐操作"))) }; return }
            let id = UUID().uuidString; self.callbacks[id] = completion
            self.queue.asyncAfter(deadline: .now() + 210) { [weak self] in
                guard let callback = self?.callbacks.removeValue(forKey: id) else { return }
                DispatchQueue.main.async { callback(.failure(LyricsShareEditorError.invalidResponse("古典乐操作超时，可稍后重试"))) }
            }
            context.evaluateScript("Promise.resolve().then(()=>__classical[\(keyJSON)[0]](...\(json))).then(value=>__finish('\(id)',JSON.stringify(value??null),true),error=>__finish('\(id)',JSON.stringify(error.message||String(error)),false));")
        }
    }
    private func request(id: String, _ rawURL: String, options: String, callback: JSValue) {
        let current = generation
        let reply: (Any) -> Void = { [weak self] value in
            guard let self = self, let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8) else { return }
            self.queue.async { if self.generation == current { callback.call(withArguments: [json]) } }
        }
        guard let config = configuration, let url = URL(string: rawURL), url.user == nil, url.password == nil else { reply(["error": "无效的数据地址"]); return }
        let spotify = url.scheme == "https" && ["api.spotify.com", "spclient.wg.spotify.com"].contains(url.host ?? "")
        let server = url.scheme == config.endpointURL.scheme && url.host == config.endpointURL.host && url.port == config.endpointURL.port && url.path.hasPrefix("/v1/")
        guard spotify || server else { reply(["error": "不支持的数据地址"]); return }
        var request = URLRequest(url: url); request.timeoutInterval = 180
        let input = (try? JSONSerialization.jsonObject(with: Data(options.utf8))) as? [String: Any] ?? [:]
        request.httpMethod = input["method"] as? String ?? "GET"
        if let body = input["body"] as? String { request.httpBody = Data(body.utf8) }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if server { request.setValue(config.token, forHTTPHeaderField: "X-MITM-Lyrics-Token") }
        else {
            #if MITM_LYRICS_STANDALONE
            let headers = MITMSpotifyRequestHeaders()
            guard headers["Authorization"] != nil else { reply(["error": "尚未取得 Spotify 会话，请打开一个专辑后重试"]); return }
            for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
            #else
            reply(["error": "当前构建没有 Spotify 会话适配器"]); return
            #endif
        }
        let delegate = LyricsShareEditorSessionDelegate(maximumBytes: 16 * 1024 * 1024) { [weak self] data, response, error in
            defer { self?.queue.async { self?.sessions.removeValue(forKey: id)?.finishTasksAndInvalidate() } }
            if let error = error { reply(["error": error.localizedDescription]); return }
            guard let http = response as? HTTPURLResponse else { reply(["error": "响应无效"]); return }
            var headers = [String: String](); if let retry = http.value(forHTTPHeaderField: "Retry-After") { headers["retry-after"] = retry }
            let isText = http.mimeType?.contains("json") == true || http.mimeType?.contains("text") == true
            reply(["status": http.statusCode, "headers": headers, "body": String(data: data, encoding: .utf8) ?? "", "bytes": isText ? [] : [UInt8](data)])
        }
        let settings = URLSessionConfiguration.ephemeral; settings.httpShouldSetCookies = false; settings.httpCookieStorage = nil
        let session = URLSession(configuration: settings, delegate: delegate, delegateQueue: nil); sessions[id] = session
        session.dataTask(with: request).resume()
    }
}
