import Foundation
import UIKit
#if MITM_LYRICS_STANDALONE
import MITMLyricsStudioC
#endif

final class ClassicalNativeViewController: UITableViewController, UISearchResultsUpdating {
    enum Page { case library, works, artist, recordings, tracks, glossary, sets, set }
    private let engine = ClassicalJavaScriptRuntime.shared
    private let search = UISearchController(searchResultsController: nil)
    private let filters = UISegmentedControl(items: ["作品", "作曲家", "指挥家", "乐团", "体裁"])
    private let page: Page
    private let embedded: Bool
    private var info: [String: Any]
    private var data: [String: Any] = [:]
    private var entries: [[String: Any]] = []
    private var rows: [(String, String, String, () -> Void)] = []
    private var generation = 0
    private var queryTask: DispatchWorkItem?
    private var isLoading = false
    private var notice = ""
    private var nextPage: Int?
    private var selectedKind = "composer"
    private var category = ""
    private var lastQuery = ""
    private var job: [String: Any]?
    private var viewRows: [[String: Any]] = []
    private var libraryViewGeneration = 0
    private var progressObserver: NSObjectProtocol?

    init(page: Page = .library, info: [String: Any] = [:], title: String = "古典乐", embedded: Bool = false) {
        self.embedded = embedded
        self.page = page; self.info = info
        super.init(style: .plain); self.title = title
    }
    deinit { if let observer = progressObserver { NotificationCenter.default.removeObserver(observer) } }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func viewDidLoad() {
        super.viewDidLoad(); overrideUserInterfaceStyle = .dark
        tableView.backgroundColor = LyricsNativeTheme.background; tableView.separatorStyle = .none
        tableView.rowHeight = UITableView.automaticDimension; tableView.estimatedRowHeight = 76
        search.searchResultsUpdater = self; search.obscuresBackgroundDuringPresentation = false
        search.searchBar.placeholder = page == .artist ? "搜索作品或编号" : page == .recordings ? "搜索录音与艺术家" : "搜索古典乐"
        if embedded { tableView.tableHeaderView = search.searchBar; search.searchBar.sizeToFit() }
        else { navigationItem.searchController = search; navigationItem.hidesSearchBarWhenScrolling = false }
        definesPresentationContext = true
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), style: .plain, target: self, action: #selector(showMenu))
        if page == .library {
            filters.selectedSegmentIndex = 0; filters.addTarget(self, action: #selector(filterChanged), for: .valueChanged)
            let header = UIView(frame: CGRect(x: 0, y: 0, width: 320, height: 56)); filters.frame = CGRect(x: 16, y: 8, width: 288, height: 32); filters.autoresizingMask = [.flexibleWidth]; header.addSubview(filters); tableView.tableHeaderView = header
        }
        progressObserver = NotificationCenter.default.addObserver(forName: ClassicalJavaScriptRuntime.progressNotification, object: nil, queue: .main) { [weak self] note in
            guard let self = self else { return }
            let value = note.userInfo as? [String: Any] ?? [:]
            self.job = value.isEmpty ? nil : value; self.notice = value["message"] as? String ?? ""; self.render()
        }
        engine.call("getJob") { [weak self] result in if case let .success(value) = result { self?.job = value as? [String: Any]; self?.render() } }
        if navigationController?.viewControllers.first === self && presentingViewController != nil {
            navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: self, action: #selector(closePage))
        }
        refreshControl = UIRefreshControl(); refreshControl?.addTarget(self, action: #selector(load), for: .valueChanged)
        load()
    }
    @objc private func closePage() { dismiss(animated: true) }
    override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); queryTask?.cancel() }
    private func request(_ method: String, _ args: [Any] = [], apply: @escaping (Any) -> Void) {
        generation += 1; let current = generation; isLoading = true; notice = "正在载入…"; render()
        engine.call(method, args) { [weak self] result in
            guard let self = self, current == self.generation else { return }
            self.isLoading = false; self.refreshControl?.endRefreshing()
            switch result { case .success(let value): self.notice = ""; apply(value)
            case .failure(let error): self.notice = error.localizedDescription }
            self.render()
        }
    }
    @objc private func load() {
        switch page {
        case .library, .works, .sets, .set:
            request("library") { [weak self] value in self?.data = value as? [String: Any] ?? [:]; self?.refreshLibraryView() }
        case .artist:
            if info["header"] != nil { loadArtistWorks(reset: true) }
            else { request("artist", [["id": info["id"] ?? "", "name": info["name"] ?? ""]]) { [weak self] value in
                guard let self = self else { return }; self.info = value as? [String: Any] ?? [:]
                self.entries = self.info["works"] as? [[String: Any]] ?? []; self.nextPage = 0
                if let header = self.info["header"] as? [String: Any] { self.title = header["name"] as? String ?? self.title }
            } }
        case .recordings:
            if info["version"] != nil { loadSavedContent() }
            else { request("work", [info["id"] ?? info["appleWork"] ?? ""]) { [weak self] value in
                guard let self = self else { return }; self.info = value as? [String: Any] ?? [:]
                var items = [[String: Any]](); if var editorial = self.info["editorChoice"] as? [String: Any] { editorial["editorial"] = true; items.append(editorial) }
                for item in self.info["recordings"] as? [[String: Any]] ?? [] where !items.contains(where: { ($0["albumId"] as? String) == (item["albumId"] as? String) }) { items.append(item) }
                self.entries = items; self.nextPage = 0; self.title = self.info["title"] as? String ?? self.title
            } }
        case .tracks:
            if info["id"] != nil { loadSavedContent() }
            else { entries = info["tracks"] as? [[String: Any]] ?? []; render() }
        case .glossary: request("glossary") { [weak self] value in self?.entries = value as? [[String: Any]] ?? [] }
        }
    }
    private func loadSavedContent() {
        request("library") { [weak self] value in
            guard let self = self else { return }; self.data = value as? [String: Any] ?? [:]
            let current = self.generation
            self.engine.call("libraryView", [self.data]) { [weak self] result in
                guard let self = self, current == self.generation else { return }
                if case .success(let projected) = result, let works = projected as? [[String: Any]] {
                    let identity = self.info["id"] as? String
                    if self.page == .recordings, let work = works.first(where: { $0["id"] as? String == identity }) {
                        self.info = work; self.entries = work["recordings"] as? [[String: Any]] ?? []
                        self.title = work["displayTitle"] as? String ?? self.title
                    } else if self.page == .tracks {
                        for work in works {
                            if var recording = (work["recordings"] as? [[String: Any]] ?? []).first(where: { $0["id"] as? String == identity }) {
                                recording["work"] = work; self.info = recording
                                self.entries = recording["tracks"] as? [[String: Any]] ?? []; break
                            }
                        }
                    }
                } else if case .failure(let error) = result { self.notice = error.localizedDescription }
                self.render()
            }
        }
    }
    func updateSearchResults(for searchController: UISearchController) {
        queryTask?.cancel(); let query = searchController.searchBar.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if page == .artist { let task = DispatchWorkItem { [weak self] in if self?.lastQuery != query { self?.lastQuery = query; self?.loadArtistWorks(reset: true) } }; queryTask = task; DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: task) }
        else if page == .recordings && info["version"] == nil { let task = DispatchWorkItem { [weak self] in if self?.lastQuery != query { self?.lastQuery = query; self?.loadRecordings(reset: true) } }; queryTask = task; DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: task) }
        else if page == .library || page == .works { refreshLibraryView() } else { render() }
    }
    @objc private func filterChanged() { refreshLibraryView() }
    private func refreshLibraryView() {
        guard page == .library || page == .works else { return }
        libraryViewGeneration += 1; let current = libraryViewGeneration
        let grouped = page == .library && filters.selectedSegmentIndex > 0
        let kind = grouped ? ["", "composer", "conductors", "ensembles", "genres"][filters.selectedSegmentIndex] : info["kind"] as? String ?? "composer"
        engine.call("libraryView", [data, kind, info["category"] ?? "", search.searchBar.text ?? "", grouped]) { [weak self] result in
            guard let self = self, current == self.libraryViewGeneration else { return }
            switch result { case .success(let value): self.viewRows = value as? [[String: Any]] ?? []; case .failure(let error): self.notice = error.localizedDescription }
            self.render()
        }
    }
    private func loadArtistWorks(reset: Bool) {
        guard let header = info["header"] as? [String: Any], let slug = header["slug"] as? String else { return }
        request("works", [slug, ["artistId": header["id"] ?? "", "artistName": header["name"] ?? "", "page": reset ? 0 : nextPage ?? 0, "pages": 1, "query": search.searchBar.text ?? ""]]) { [weak self] value in
            let response = value as? [String: Any] ?? [:]; self?.merge(response["works"] as? [[String: Any]] ?? [], reset: reset, key: "id")
            self?.nextPage = response["hasMore"] as? Bool == true ? response["nextPage"] as? Int : nil
        }
    }
    private func loadRecordings(reset: Bool) {
        request("recordings", [info["id"] ?? "", ["page": reset ? 0 : nextPage ?? 0, "pages": 1, "query": search.searchBar.text ?? ""]]) { [weak self] value in
            let response = value as? [String: Any] ?? [:]; self?.merge(response["recordings"] as? [[String: Any]] ?? [], reset: reset, key: "id")
            self?.nextPage = response["hasMore"] as? Bool == true ? response["nextPage"] as? Int : nil
        }
    }
    private func merge(_ items: [[String: Any]], reset: Bool, key: String) { if reset { entries = [] }; for item in items where !entries.contains(where: { ($0[key] as? String) == (item[key] as? String) }) { entries.append(item) } }
    private func row(_ title: String, _ subtitle: String = "", _ icon: String = "chevron.right", _ action: @escaping () -> Void) { rows.append((title, subtitle, icon, action)) }
    private func push(_ page: Page, _ info: [String: Any], _ title: String) { navigationController?.pushViewController(ClassicalNativeViewController(page: page, info: info, title: title), animated: true) }
    private func render() {
        guard isViewLoaded else { return }; rows = []
        let query = search.searchBar.text?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let match: ([String]) -> Bool = { fields in query.isEmpty || fields.joined(separator: " ").lowercased().contains(query) }
        switch page {
        case .library, .works:
            let grouped = page == .library && filters.selectedSegmentIndex > 0
            if grouped {
                let kind = ["", "composer", "conductors", "ensembles", "genres"][filters.selectedSegmentIndex]
                for group in viewRows { let label = group["label"] as? String ?? "", value = group["value"] as? String ?? label
                    row(label, "\(group["count"] as? Int ?? 0) 部作品 · \(value)", "person") { [weak self] in self?.push(.works, ["kind": kind, "category": value, "work": group["work"] ?? [:]], label) }
                }
            } else {
                for work in viewRows {
                    let title = work["displayTitle"] as? String ?? work["title"] as? String ?? "", original = work["title"] as? String ?? ""
                    row(title, [original == title ? "" : original, work["composer"] as? String ?? "", work["catalogue"] as? String ?? ""].filter { !$0.isEmpty }.joined(separator: "\n"), "music.note.list") { [weak self] in self?.push(.recordings, work, title) }
                }
            }
        case .artist:
            if embedded { row("作品与录音", "收录、同步目录与译名设置", "ellipsis") { [weak self] in self?.showMenu() } }
            for work in entries { let title = work["name"] as? String ?? work["title"] as? String ?? ""; row(title, work["catalogue"] as? String ?? "", "music.note.list") { [weak self] in self?.push(.recordings, work, title) } }
            if nextPage != nil { row("加载更多作品", "", "plus") { [weak self] in self?.loadArtistWorks(reset: false) } }
            if let header = info["header"] as? [String: Any], let sections = header["sections"] as? [[String: Any]] {
                for section in sections { for item in section["recordings"] as? [[String: Any]] ?? [] {
                    let name = item["performer"] as? String ?? item["workName"] as? String ?? ""; if !match([name, item["meta"] as? String ?? ""]) { continue }
                    row(name, item["workName"] as? String ?? "", "opticaldisc") { [weak self] in
                        self?.request("albumRecording", [item]) { [weak self] value in
                            let works = value as? [[String: Any]] ?? []
                            if works.count == 1, let work = works.first { self?.push(.recordings, work, work["name"] as? String ?? name) }
                            else { self?.choose("选择作品", works.map { ($0["name"] as? String ?? "作品", $0["id"] as? String ?? "") }) { id in self?.push(.recordings, ["id": id], name) } }
                        }
                    }
                } }
            }
        case .recordings:
            for recording in entries {
                let title = recording["name"] as? String ?? recording["performer"] as? String ?? recording["albumTitle"] as? String ?? "录音"
                let detail = [recording["note"] as? String ?? "", recording["year"] as? String ?? "", recording["editorial"] as? Bool == true ? "苹果音乐编辑之选" : ""].filter { !$0.isEmpty }.joined(separator: "\n")
                if info["version"] != nil && !match([title, detail]) { continue }
                row(title, detail, "opticaldisc") { [weak self] in
                    guard let self = self else { return }
                    if recording["tracks"] != nil { var next = recording; next["work"] = self.info; self.push(.tracks, next, title) }
                    else { self.resolve(recording, title: title) }
                }
            }
            if nextPage != nil { row("加载更多录音", "", "plus") { [weak self] in self?.loadRecordings(reset: false) } }
            if entries.isEmpty && info["version"] != nil { row("查看并收录录音", "", "plus") { [weak self] in guard let self = self else { return }; self.push(.recordings, ["id": self.info["appleWork"] ?? ""], self.title ?? "作品") } }
        case .tracks:
            row("循环本作品", "只播放以下乐章", "repeat") { [weak self] in self?.play(start: 0, loop: true) }
            for (index, track) in entries.enumerated() {
                let title = track["displayTitle"] as? String ?? track["chinese"] as? String ?? "", original = track["movement"] as? String ?? track["original"] as? String ?? track["name"] as? String ?? ""
                if match([title, original]) { row(title.isEmpty ? original : title, title.isEmpty ? "" : original, "play.fill") { [weak self] in self?.play(start: index, loop: false) } }
            }
        case .glossary:
            for entry in entries { let source = entry["source"] as? String ?? "", translation = entry["translation"] as? String ?? ""; if match([source, translation]) { row(translation, source, "pencil") { [weak self] in self?.editName(source, translation) } } }
        case .sets:
            for set in (data["preferences"] as? [String: Any])?["sets"] as? [[String: Any]] ?? [] { let name = set["name"] as? String ?? "自选集"; row(name, "\((set["recordings"] as? [String] ?? []).count) 个录音", "music.note.list") { [weak self] in self?.push(.set, set, name) } }
        case .set:
            let fresh = ((data["preferences"] as? [String: Any])?["sets"] as? [[String: Any]] ?? []).first { $0["id"] as? String == info["id"] as? String }; if let fresh = fresh { info = fresh }
            let ids = info["recordings"] as? [String] ?? [], all = (data["works"] as? [[String: Any]] ?? []).flatMap { $0["recordings"] as? [[String: Any]] ?? [] }
            for id in ids { if let recording = all.first(where: { $0["id"] as? String == id }) { row(recording["name"] as? String ?? "录音", recording["note"] as? String ?? "", "opticaldisc") { [weak self] in self?.push(.tracks, recording, recording["name"] as? String ?? "录音") } } }
        }
        if let job = job, ["paused", "error"].contains(job["status"] as? String ?? "") { row("继续收录", job["message"] as? String ?? "", "play") { [weak self] in self?.request("resume") { [weak self] value in self?.job = value as? [String: Any] } } }
        if !notice.isEmpty { row(notice, "", isLoading ? "hourglass" : "info.circle") { [weak self] in if self?.isLoading == false { self?.load() } } }
        tableView.reloadData()
    }
    private func resolve(_ recording: [String: Any], title: String) {
        request("match", [info, recording]) { [weak self] value in
            guard let self = self else { return }; let match = value as? [String: Any] ?? [:]
            guard match["ok"] as? Bool == true else { self.notice = match["reason"] as? String ?? "未能核验同一录音"; return }
            self.push(.tracks, ["name": title, "tracks": match["tracks"] ?? [], "remoteWork": self.info, "remoteRecording": recording], title)
        }
    }
    private func play(start: Int, loop: Bool) {
        #if MITM_LYRICS_STANDALONE
        let recordings: [[String: Any]]
        if page == .set {
            let all = (data["works"] as? [[String: Any]] ?? []).flatMap { $0["recordings"] as? [[String: Any]] ?? [] }
            recordings = (info["recordings"] as? [String] ?? []).compactMap { id in all.first { $0["id"] as? String == id } }
        } else { recordings = [["tracks": entries]] }
        engine.call("playbackURIs", [recordings, start, loop]) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let value): let context = value as? [String: Any] ?? [:]
                if !MITMPlayClassicalTracks(context["uris"] as? [String] ?? [], UInt(context["start"] as? Int ?? 0), context["loop"] as? Bool ?? false) { self.notice = "播放器尚未就绪，请先播放一首歌后重试"; self.render() }
            case .failure(let error): self.notice = error.localizedDescription; self.render()
            }
        }
        #endif
    }
    private func openSpotifySearch(_ text: String) {
        guard let encoded = text.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed), let url = URL(string: "spotify:search:" + encoded) else { return }; UIApplication.shared.open(url)
    }
    @objc private func showMenu() {
        let menu = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
        func add(_ title: String, _ action: @escaping () -> Void) { menu.addAction(UIAlertAction(title: title, style: .default) { _ in action() }) }
        add("在线查找艺术家") { [weak self] in self?.input("艺术家姓名", value: "") { self?.push(.artist, ["name": $0], $0) } }
        add("译名管理") { [weak self] in self?.push(.glossary, [:], "译名管理") }
        add("自选集") { [weak self] in self?.push(.sets, [:], "自选集") }
        if page == .recordings || page == .tracks {
            add("收录到我的古典乐") { [weak self] in self?.collect() }
        }
        if page == .artist { add("同步全部作品目录") { [weak self] in self?.syncCatalogue() } }
        if page == .tracks, info["id"] != nil { add("加入自选集") { [weak self] in self?.addToSet() } }
        if page == .works, info["kind"] as? String == "composer", let work = info["work"] as? [String: Any] {
            add("打开 Spotify 艺人页") { [weak self] in self?.request("resolveComposer", [work]) { value in if let uri = value as? String, let url = URL(string: uri) { UIApplication.shared.open(url) } } }
        }
        if page == .recordings, let id = info["id"] as? String, info["version"] != nil {
            add("修改作品译名") { [weak self] in self?.input("作品译名", value: self?.info["displayTitle"] as? String ?? self?.info["chinese"] as? String ?? "") { self?.mutationFresh(["op": "title", "target": "work:"+id, "text": $0]) } }
        }
        if page == .tracks, let id = info["id"] as? String {
            add("修改乐章译名") { [weak self] in
                guard let self = self else { return }
                self.choose("选择乐章", self.entries.enumerated().map { ($0.element["movement"] as? String ?? $0.element["original"] as? String ?? "乐章", String($0.offset)) }) { value in
                    guard let index = Int(value), self.entries.indices.contains(index), let uri = self.entries[index]["uri"] as? String else { return }
                    self.input("乐章译名", value: self.entries[index]["displayTitle"] as? String ?? self.entries[index]["chinese"] as? String ?? "") { self.mutationFresh(["op": "title", "target": "track:"+id+":"+uri, "text": $0]) }
                }
            }
        }
        if page == .sets { add("新建自选集") { [weak self] in self?.input("自选集名称", value: "") { self?.saveSet(["id": UUID().uuidString, "name": $0, "recordings": []]) } } }
        if page == .set {
            add("播放自选集") { [weak self] in self?.play(start: 0, loop: false) }
            add("循环自选集") { [weak self] in self?.play(start: 0, loop: true) }
            add("调整录音顺序") { [weak self] in self?.reorderSet() }
            add("重命名") { [weak self] in self?.input("自选集名称", value: self?.title ?? "") { name in guard let self = self else { return }; self.info["name"] = name; self.title = name; self.saveSet(self.info) } }
            add("移除自选集") { [weak self] in guard let self = self else { return }; self.mutation(["op": "delete-set", "target": self.info["id"] ?? ""]) }
        }
        if job?["status"] as? String == "running" { add("暂停收录") { [weak self] in self?.engine.call("pause") } }
        if ["paused", "error"].contains(job?["status"] as? String ?? "") { add("结束本次收录任务") { [weak self] in self?.engine.call("finishJob") } }
        add("服务设置") { [weak self] in guard let self = self else { return }; LyricsEditorServiceConfigurationPresenter.present(from: self) { self.engine.reloadConfiguration(); self.load() } }
        menu.addAction(UIAlertAction(title: "取消", style: .cancel)); presentChoice(menu)
    }
    private func presentChoice(_ menu: UIAlertController) {
        if embedded {
            menu.popoverPresentationController?.sourceView = view
            menu.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: 24, width: 1, height: 1)
        } else { menu.popoverPresentationController?.barButtonItem = navigationItem.rightBarButtonItem }
        present(menu, animated: true)
    }
    private func input(_ title: String, value: String, apply: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert); alert.addTextField { $0.text = value }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel)); alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak alert] _ in guard let text = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }; apply(text) }); present(alert, animated: true)
    }
    private func collect() {
        let work = info["remoteWork"] as? [String: Any] ?? info["work"] as? [String: Any] ?? info
        input("每部收录几个录音（1–10）", value: "5") { [weak self] text in
            guard let self = self, let count = Int(text), (1...10).contains(count) else { return }
            self.genre { genre in self.request("collect", [work, count, genre, self.info["remoteRecording"] ?? NSNull()]) { value in let result = value as? [String: Any] ?? [:]; self.notice = "已收录 \(result["added"] as? Int ?? 0) 个录音" } }
        }
    }
    private func syncCatalogue() {
        guard let header = info["header"] as? [String: Any], let slug = header["slug"] as? String else { return }
        request("sync", [["slug": slug, "composer": header["name"] ?? title ?? "", "appleArtist": header["id"] ?? ""]]) { [weak self] value in
            guard let self = self, let plan = value as? [String: Any], let catalogue = plan["catalogue"] as? [String: Any] else { return }
            let alert = UIAlertController(title: "同步作品目录", message: "新增 \(plan["added"] as? Int ?? 0) 部，更新 \(plan["changed"] as? Int ?? 0) 部。已有录音保持不变。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel))
            alert.addAction(UIAlertAction(title: "保存目录", style: .default) { _ in self.engine.call("mutate", [["op": "catalogue", "catalogue": catalogue]]) { result in
                if case .success = result { self.input("每部录音数（1–10）", value: "5") { text in guard let count = Int(text), (1...10).contains(count) else { return }; self.genre { genre in self.request("start", [catalogue["works"] ?? [], count, genre]) { value in self.job = value as? [String: Any]; self.notice = "正在收录，进入后台会保存并暂停" } } } }
            } })
            self.present(alert, animated: true)
        }
    }
    private func choose(_ title: String, _ options: [(String, String)], apply: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: nil, preferredStyle: .actionSheet)
        for (name, value) in options { alert.addAction(UIAlertAction(title: name, style: .default) { _ in apply(value) }) }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel)); presentChoice(alert)
    }
    private func genre(_ apply: @escaping (String) -> Void) {
        engine.call("library") { [weak self] result in
            guard let self = self else { return }
            let data: [String: Any]; if case .success(let value) = result { data = value as? [String: Any] ?? [:] } else { data = [:] }
            let names = Set((data["works"] as? [[String: Any]] ?? []).flatMap { ($0["recordings"] as? [[String: Any]] ?? []).flatMap { $0["genres"] as? [String] ?? [] } }).sorted()
            self.choose("体裁", [("暂不分类", ""), ("新建体裁", "+")] + names.map { ($0, $0) }) { name in if name == "+" { self.input("体裁名称", value: "", apply: apply) } else { apply(name) } }
        }
    }
    private func mutationFresh(_ body: [String: Any]) {
        engine.call("library") { [weak self] result in
            guard let self = self else { return }; if case .success(let value) = result { self.data = value as? [String: Any] ?? [:]; self.mutation(body) }
        }
    }
    private func reorderSet() {
        let ids = info["recordings"] as? [String] ?? [], all = (data["works"] as? [[String: Any]] ?? []).flatMap { $0["recordings"] as? [[String: Any]] ?? [] }
        choose("选择录音", ids.enumerated().map { index, id in ("\(index + 1). " + (all.first { $0["id"] as? String == id }?["name"] as? String ?? "录音"), id) }) { [weak self] id in
            self?.choose("调整位置", [("移到最前", "first"), ("上移", "up"), ("下移", "down"), ("移出自选集", "remove")]) { [weak self] action in
                guard let self = self, let index = ids.firstIndex(of: id) else { return }; var next = ids; next.remove(at: index)
                if action != "remove" { let destination = action == "first" ? 0 : action == "up" ? max(0,index-1) : min(next.count,index+1); next.insert(id, at: destination) }
                self.info["recordings"] = next; self.saveSet(self.info)
            }
        }
    }
    private func editName(_ source: String, _ translation: String) { input("\(source) 的译名", value: translation) { [weak self] value in self?.request("saveName", [source, value]) { _ in self?.load() } } }
    private func mutation(_ body: [String: Any]) {
        var payload = body; payload["revision"] = (data["preferences"] as? [String: Any])?["revision"] ?? 0
        request("mutate", [payload]) { [weak self] _ in self?.load() }
    }
    private func saveSet(_ set: [String: Any]) { mutation(["op": "set", "set": set]) }
    private func addToSet() {
        engine.call("library") { [weak self] result in
            guard let self = self, case let .success(value) = result, let data = value as? [String: Any] else { return }; self.data = data
            let menu = UIAlertController(title: "加入自选集", message: nil, preferredStyle: .actionSheet)
            for set in (data["preferences"] as? [String: Any])?["sets"] as? [[String: Any]] ?? [] { menu.addAction(UIAlertAction(title: set["name"] as? String, style: .default) { _ in var next = set; var ids = set["recordings"] as? [String] ?? []; if let id = self.info["id"] as? String, !ids.contains(id) { ids.append(id) }; next["recordings"] = ids; self.saveSet(next) }) }
            menu.addAction(UIAlertAction(title: "取消", style: .cancel)); self.presentChoice(menu)
        }
    }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil), row = rows[indexPath.row]
        cell.backgroundColor = .clear; cell.textLabel?.text = row.0; cell.textLabel?.numberOfLines = 0; cell.textLabel?.font = LyricsNativeTheme.font(16)
        cell.detailTextLabel?.text = row.1; cell.detailTextLabel?.numberOfLines = 0; cell.detailTextLabel?.font = LyricsNativeTheme.font(13); cell.detailTextLabel?.textColor = .lightGray
        cell.imageView?.image = UIImage(systemName: row.2); cell.imageView?.tintColor = .white
        let selected = UIView(); selected.backgroundColor = LyricsNativeTheme.surface; cell.selectedBackgroundView = selected
        return cell
    }
    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) { tableView.deselectRow(at: indexPath, animated: true); rows[indexPath.row].3() }
}
