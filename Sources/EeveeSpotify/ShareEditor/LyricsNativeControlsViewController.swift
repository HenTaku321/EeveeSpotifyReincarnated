import Foundation
import UIKit

enum LyricsNativeTheme {
    static let background = UIColor(white: 0.071, alpha: 1)
    static let surface = UIColor(white: 0.14, alpha: 1)
    static func font(_ size: CGFloat, bold: Bool = false) -> UIFont {
        UIFont(name: bold ? "SpotifyMixUI-Bold" : "SpotifyMixUI-Regular", size: size)
            ?? .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
    }
}

// UIKit owns interaction. The shared JavaScript state handles validation, history
// and export; the WKWebView is only a canvas (or an invisible timeline engine).
final class LyricsNativeControlsViewController: UIViewController, UITableViewDataSource, UITableViewDelegate,
    UIColorPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    enum Mode { case share, timeline }
    let mode: Mode
    var send: (([String: Any]) -> Void)?
    private let table = UITableView(frame: .zero, style: .plain)
    private let tabs: UISegmentedControl
    private var state: [String: Any] = [:]
    private var rows: [(String, String, String, () -> Void)] = []
    private var callbacks: [String: ([String: Any]) -> Void] = [:]
    private var colorKey = ""
    private var imageKind = ""
    private var pixels = 1782
    private var notice = ""
    private var transportIndex: Int?

    init(mode: Mode) {
        self.mode = mode
        tabs = UISegmentedControl(items: mode == .share ? ["歌词", "样式", "图片", "导出"] : ["歌词", "编辑", "导入", "翻译"])
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = LyricsNativeTheme.background
        tabs.selectedSegmentIndex = 0
        tabs.addTarget(self, action: #selector(rebuild), for: .valueChanged)
        tabs.translatesAutoresizingMaskIntoConstraints = false
        table.translatesAutoresizingMaskIntoConstraints = false
        table.backgroundColor = LyricsNativeTheme.background
        table.separatorStyle = .none
        table.dataSource = self; table.delegate = self
        table.estimatedRowHeight = 64; table.rowHeight = UITableView.automaticDimension
        table.contentInset.bottom = 16
        view.addSubview(tabs); view.addSubview(table)
        NSLayoutConstraint.activate([
            tabs.topAnchor.constraint(equalTo: view.topAnchor, constant: 8),
            tabs.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            tabs.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            table.topAnchor.constraint(equalTo: tabs.bottomAnchor, constant: 12),
            table.leadingAnchor.constraint(equalTo: view.leadingAnchor), table.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            table.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        rebuild()
    }
    func update(_ snapshot: [String: Any]) {
        let oldTrack = (state["track"] as? [String: Any])?["trackId"] as? String
        let newTrack = (snapshot["track"] as? [String: Any])?["trackId"] as? String
        if oldTrack != newTrack { notice = "" }
        var previous = state, next = snapshot
        previous.removeValue(forKey: "player"); next.removeValue(forKey: "player")
        state = snapshot
        guard isViewLoaded else { return }
        if NSDictionary(dictionary: previous).isEqual(to: next) {
            // Position notifications do not rebuild a scrolling/editing table.
            if let index = transportIndex, rows.indices.contains(index) {
                rows[index] = playbackRow()
                if let cell = table.cellForRow(at: IndexPath(row: index, section: 0)) {
                    cell.textLabel?.text = rows[index].0; cell.detailTextLabel?.text = rows[index].1
                }
            }
        } else { rebuild() }
    }
    func receive(_ message: [String: Any]) {
        if let snapshot = message["result"] as? [String: Any], snapshot["mode"] != nil { update(snapshot) }
        if let id = message["requestId"] as? String, let callback = callbacks.removeValue(forKey: id) { callback(message) }
        if message["ok"] as? Bool == false { notice = message["error"] as? String ?? "操作失败"; rebuild() }
    }
    private func command(_ name: String, _ values: [String: Any] = [:], completion: (([String: Any]) -> Void)? = nil) {
        var payload = values; payload["command"] = name
        if let completion = completion { let id = UUID().uuidString; callbacks[id] = completion; payload["requestId"] = id }
        send?(payload)
    }
    private func dispatch(_ action: [String: Any]) { command("dispatch", ["action": action]) }
    private func row(_ title: String, _ subtitle: String = "", _ symbol: String = "chevron.right", _ action: @escaping () -> Void) { rows.append((title, subtitle, symbol, action)) }
    @objc private func rebuild() {
        rows = []; transportIndex = nil
        let lines = state["lines"] as? [[String: Any]] ?? []
        let tab = tabs.selectedSegmentIndex
        if tab == 0 {
            let selected = mode == .share ? state["selectedLineIndices"] as? [Int] ?? [] : [state["selectedIndex"] as? Int ?? 0]
            for (index, line) in lines.enumerated() {
                row(line["base"] as? String ?? "（空行）", line["translation"] as? String ?? "", selected.contains(index) ? "checkmark.circle.fill" : "circle") { [weak self] in
                    guard let self = self else { return }
                    if self.mode == .share { self.dispatch(["type": "toggleLine", "index": index]) }
                    else { self.command("select", ["index": index]); self.tabs.selectedSegmentIndex = 1; self.rebuild() }
                }
            }
            if lines.isEmpty { row("尚无歌词", mode == .share ? "请在「歌词与时间轴」中导入歌词后再分享" : "可通过「导入」补充歌词", "text.badge.plus") { [weak self] in
                guard let self = self, self.mode == .timeline else { return }; self.tabs.selectedSegmentIndex = 2; self.rebuild()
            } }
        } else if mode == .share {
            shareRows(tab: tab, lines: lines)
        } else {
            timelineRows(tab: tab, lines: lines)
        }
        if tab != 0 {
            row("撤销", "", "arrow.uturn.backward") { [weak self] in self?.command("undo") }
            row("重做", "", "arrow.uturn.forward") { [weak self] in self?.command("redo") }
        }
        let text = notice.isEmpty ? state["status"] as? String ?? "" : notice
        if !text.isEmpty { row(text, "", "info.circle") {} }
        table.reloadData()
    }
    private func shareRows(tab: Int, lines: [[String: Any]]) {
        let style = state["style"] as? [String: Any] ?? [:]
        if tab == 1 {
            row("卡片样式", "", "rectangle") { [weak self] in self?.choose("卡片样式", [("经典", "skeleton"), ("歌词", "lyrics"), ("海报", "poster"), ("高对比", "contrast")]) { self?.dispatch(["type": "setTemplate", "template": $0]) } }
            row("字体", "", "textformat") { [weak self] in self?.choose("字体", [("经典", "classic"), ("宽体", "wide"), ("窄体", "narrow"), ("衬线", "slanted"), ("圆体", "rounded")]) { self?.dispatch(["type": "setStyle", "key": "fontType", "value": $0]) } }
            row("对齐", "", "text.alignleft") { [weak self] in self?.choose("对齐", [("起始对齐", "leading"), ("居中", "center"), ("末尾对齐", "trailing")]) { self?.dispatch(["type": "setStyle", "key": "textAlignment", "value": $0]) } }
            for (title, key) in [("背景颜色", "backgroundColor"), ("文字颜色", "textColor"), ("背景遮罩", "backgroundTintedColor")] {
                row(title, "", "circle.lefthalf.fill") { [weak self] in
                    guard let self = self else { return }; self.colorKey = key
                    let picker = UIColorPickerViewController(); picker.delegate = self; picker.supportsAlpha = false
                    picker.selectedColor = Self.color(style[key] as? String ?? "#ffffff")
                    self.present(picker, animated: true)
                }
            }
            row("显示译文", state["showTranslations"] as? Bool == true ? "已开启" : "已关闭", "character.bubble") { [weak self] in self?.dispatch(["type": "toggleTranslations"]) }
            row("全部大写", style["capsMode"] as? String == "allCaps" ? "已开启" : "已关闭", "textformat.abc") { [weak self] in self?.dispatch(["type": "setStyle", "key": "capsMode", "value": style["capsMode"] as? String == "allCaps" ? "normal" : "allCaps"]) }
            for index in state["selectedLineIndices"] as? [Int] ?? [] where lines.indices.contains(index) {
                let value = lines[index]["raw"] as? String ?? ""
                row("修改第 \(index + 1) 行", value, "pencil") { [weak self] in self?.edit("修改歌词", text: value) { self?.dispatch(["type": "setLineText", "index": index, "text": $0]) } }
            }
        } else if tab == 2 {
            row("使用专辑背景", "", "photo") { [weak self] in self?.dispatch(["type": "useTrackArtwork", "kind": "background"]) }
            for (title, kind) in [("替换封面", "cover"), ("背景图片", "background"), ("图片贴纸", "sticker")] { row(title, "", "photo.on.rectangle") { [weak self] in self?.pickImage(kind) } }
            row("移除背景", "", "minus.circle") { [weak self] in self?.dispatch(["type": "setMedia", "kind": "background", "value": NSNull()]) }
            row("恢复专辑封面", "", "arrow.counterclockwise") { [weak self] in self?.dispatch(["type": "setMedia", "kind": "cover", "value": NSNull()]) }
            row("专辑贴纸", "", "square.on.square") { [weak self] in self?.command("artworkSticker") }
            row("文字贴纸", "♪  ♡  ★", "heart") { [weak self] in self?.choose("贴纸", [("♪", "♪"), ("♡", "♡"), ("★", "★")]) { self?.command("glyph", ["glyph": $0]) } }
            row("移除选中贴纸", "", "minus.circle") { [weak self] in if let id = self?.state["activeStickerId"] as? String { self?.dispatch(["type": "removeSticker", "id": id]) } }
        } else {
            row("导出尺寸", "\(pixels) × \(pixels)", "arrow.up.left.and.arrow.down.right") { [weak self] in self?.choose("导出尺寸", [("891 × 891", "891"), ("1782 × 1782", "1782"), ("2673 × 2673", "2673")]) { self?.pixels = Int($0) ?? 1782; self?.rebuild() } }
            row("分享卡片", "", "square.and.arrow.up") { [weak self] in guard let self = self else { return }; self.command("export", ["action": "share", "pixels": self.pixels]) }
            row("保存图片", "", "square.and.arrow.down") { [weak self] in guard let self = self else { return }; self.command("export", ["action": "save", "pixels": self.pixels]) }
        }
    }
    private func playbackRow() -> (String, String, String, () -> Void) {
        let player = state["player"] as? [String: Any] ?? [:]
        let playing = player["isPlaying"] as? Bool == true
        let seconds = (player["positionMs"] as? NSNumber)?.intValue ?? 0
        return (playing ? "暂停" : "播放", String(format: "%d:%02d", seconds / 60000, seconds / 1000 % 60), playing ? "pause.fill" : "play.fill", { [weak self] in
            guard let self = self else { return }
            let current = self.state["player"] as? [String: Any] ?? [:]
            guard current["trackId"] as? String == (self.state["track"] as? [String: Any])?["trackId"] as? String else {
                self.notice = "请先播放正在编辑的歌曲"; self.rebuild(); return
            }
            self.command(current["isPlaying"] as? Bool == true ? "pause" : "play")
        })
    }
    private func timelineRows(tab: Int, lines: [[String: Any]]) {
        if tab == 1 {
            transportIndex = rows.count; rows.append(playbackRow())
            let index = state["selectedIndex"] as? Int ?? 0
            if lines.indices.contains(index) {
                for (title, key) in [("原文", "base"), ("译文", "translation"), ("开始时间（毫秒）", "startTimeMs"), ("结束时间（毫秒）", "endTimeMs")] {
                    let value = lines[index][key] as? String ?? ""
                    row(title, value, "pencil") { [weak self] in self?.edit(title, text: value) { self?.command("update", ["index": index, "patch": [key: $0]]) } }
                }
                for (title, command) in [("标记开始", "cueStart"), ("标记结束", "cueEnd"), ("标记下个词", "cueWord"), ("试听本行", "preview"), ("插入一行", "add"), ("删除本行", "remove")] {
                    row(title, "", "waveform") { [weak self] in self?.command(command) }
                }
            }
            if lines.indices.contains(index) {
                let syllables = (lines[index]["syllables"] as? [[String: Any]] ?? []).map { "\($0["timeMs"] ?? "0"):\($0["text"] ?? "")" }.joined(separator: "\n")
                row("逐词时间轴", "每行一个 毫秒:词", "waveform") { [weak self] in self?.edit("逐词时间轴", text: syllables) { value in self?.command("update", ["index": index, "patch": ["syllables": value.components(separatedBy: .newlines).filter { !$0.isEmpty }]]) } }
            }
            row("智能复制时间轴", "保留源段节奏，在目标段首行重新打点", "doc.on.doc") { [weak self] in self?.smartCopy() }
            row("时间轴类型", "", "waveform.path") { [weak self] in self?.choose("时间轴类型", [("纯文本", "UNSYNCED"), ("逐行", "LINE_SYNCED"), ("逐词", "SYLLABLE_SYNCED")]) { self?.command("syncType", ["value": $0]) } }
            row("保存歌词", "", "checkmark") { [weak self] in self?.command("save") }
        } else if tab == 2 {
            row("片段跳过规则", "保存在服务器，可按曲目设置", "forward.end") { [weak self] in
                self?.command("segmentsGet", completion: { [weak self] response in
                    guard response["ok"] as? Bool == true else { return }; self?.showSegments()
                })
            }
            row("导入 LRC", "支持无歌词歌曲；导入后可继续调整时间轴", "text.badge.plus") { [weak self] in self?.edit("导入 LRC", text: "") { self?.command("importLRC", ["text": $0]) } }
        } else {
            row("重新翻译", "生成候选后再应用", "character.bubble") { [weak self] in
                self?.command("models", completion: { [weak self] result in
                    let payload = result["result"] as? [String: Any] ?? [:]
                    let models = payload["models"] as? [[String: Any]] ?? []
                    self?.choose("翻译模型", models.compactMap { model in
                        guard let id = model["id"] as? String ?? model["model"] as? String else { return nil }
                        return (model["label"] as? String ?? model["name"] as? String ?? id, id)
                    }) { model in self?.translate(model) }
                })
            }
        }
    }
    private func translate(_ model: String) {
        notice = "正在生成候选译文…"; rebuild()
        command("translate", ["model": model]) { [weak self] response in
            guard response["ok"] as? Bool == true else { return }
            self?.notice = "候选译文已生成"; self?.rebuild()
            let candidate = response["result"] as? [String: Any] ?? [:]
            let comparison = LyricsNativeComparisonViewController(rows: candidate["comparison"] as? [[String: Any]] ?? []) { [weak self] in self?.command("applyTranslation", ["makeStatic": true]) }
            self?.present(UINavigationController(rootViewController: comparison), animated: true)
        }
    }
    private func smartCopy() {
        let alert = UIAlertController(title: "智能复制", message: "填写源段首行、末行和目标行（均从 1 开始）。准备后在目标段首行标记新的开始时间。", preferredStyle: .alert)
        for placeholder in ["源段首行", "源段末行", "插在第几行后 / 目标首行"] { alert.addTextField { field in field.placeholder = placeholder; field.keyboardType = .numberPad } }
        for (label, mode) in [("插入副本", "copy"), ("应用到现有行", "template")] { alert.addAction(UIAlertAction(title: label, style: .default) { [weak self, weak alert] _ in
            let values = alert?.textFields?.map { Int($0.text ?? "") ?? 0 } ?? []
            guard values.count == 3 else { return }
            var options: [String: Any] = ["mode": mode, "sourceStart": values[0] - 1, "sourceEnd": values[1] - 1]
            if mode == "copy" { options["insertAfter"] = values[2] - 1 }
            else { options["targetStart"] = values[2] - 1; options["targetEnd"] = values[2] + values[1] - values[0] - 1 }
            self?.command("smartCopy", ["options": options])
        }) }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel)); present(alert, animated: true)
    }
    private func showSegments() {
        let session = state["segments"] as? [String: Any] ?? [:]
        let rules = session["rules"] as? [[String: Any]] ?? []
        let choices = rules.map { ((($0["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "片段") + "  \($0["startMs"] ?? 0)–\($0["endMs"] ?? 0) ms", $0["id"] as? String ?? "") } + [("添加片段", "+"), ("保存规则", "save")] + (session["conflict"] is [String: Any] ? [("载入服务端冲突版本", "conflict")] : [])
        choose("跳过片段", choices) { [weak self] id in
            guard let self = self else { return }
            if id == "+" { self.command("segmentAdd", completion: { [weak self] _ in self?.showSegments() }); return }
            if id == "save" { self.command("segmentsSave"); return }
            if id == "conflict" { self.command("segmentConflict", completion: { [weak self] _ in self?.showSegments() }); return }
            guard let rule = rules.first(where: { $0["id"] as? String == id }) else { return }
            let alert = UIAlertController(title: "编辑片段", message: "时间单位为毫秒", preferredStyle: .alert)
            for key in ["label", "startMs", "endMs"] { alert.addTextField { field in field.text = "\(rule[key] ?? "")"; field.placeholder = key == "label" ? "名称" : key == "startMs" ? "开始" : "结束"; if key != "label" { field.keyboardType = .numberPad } } }
            alert.addAction(UIAlertAction(title: "取消", style: .cancel))
            alert.addAction(UIAlertAction(title: "移除", style: .destructive) { [weak self] _ in self?.command("segmentRemove", ["id": id], completion: { [weak self] _ in self?.showSegments() }) })
            alert.addAction(UIAlertAction(title: rule["enabled"] as? Bool == true ? "停用" : "启用", style: .default) { [weak self] _ in self?.command("segmentUpdate", ["id": id, "patch": ["enabled": !(rule["enabled"] as? Bool ?? false)]], completion: { [weak self] _ in self?.showSegments() }) })
            alert.addAction(UIAlertAction(title: "应用", style: .default) { [weak self, weak alert] _ in
                let fields = alert?.textFields ?? []; guard fields.count == 3 else { return }
                self?.command("segmentUpdate", ["id": id, "patch": ["label": fields[0].text ?? "", "startMs": fields[1].text ?? "", "endMs": fields[2].text ?? ""]], completion: { [weak self] _ in self?.showSegments() })
            }); self.present(alert, animated: true)
        }
    }
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil), row = rows[indexPath.row]
        cell.backgroundColor = .clear
        cell.textLabel?.text = row.0; cell.textLabel?.textColor = .white; cell.textLabel?.font = LyricsNativeTheme.font(16)
        cell.textLabel?.numberOfLines = 0; cell.detailTextLabel?.text = row.1
        cell.detailTextLabel?.numberOfLines = 0; cell.detailTextLabel?.font = LyricsNativeTheme.font(13)
        cell.detailTextLabel?.textColor = UIColor(white: 0.7, alpha: 1)
        cell.imageView?.image = UIImage(systemName: row.2); cell.imageView?.tintColor = .white
        let selected = UIView(); selected.backgroundColor = LyricsNativeTheme.surface; cell.selectedBackgroundView = selected
        return cell
    }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) { tableView.deselectRow(at: indexPath, animated: true); rows[indexPath.row].3() }
    private func choose(_ title: String, _ values: [(String, String)], action: @escaping (String) -> Void) {
        let menu = UIAlertController(title: title, message: nil, preferredStyle: .actionSheet)
        for (label, value) in values { menu.addAction(UIAlertAction(title: label, style: .default) { _ in action(value) }) }
        menu.addAction(UIAlertAction(title: "取消", style: .cancel))
        menu.popoverPresentationController?.sourceView = tabs; menu.popoverPresentationController?.sourceRect = tabs.bounds
        present(menu, animated: true)
    }
    private func edit(_ title: String, text: String, editable: Bool = true, apply: @escaping (String) -> Void) {
        let editor = LyricsNativeTextViewController(title: title, text: text, editable: editable, apply: apply)
        present(UINavigationController(rootViewController: editor), animated: true)
    }
    private func pickImage(_ kind: String) {
        guard UIImagePickerController.isSourceTypeAvailable(.photoLibrary) else { return }
        imageKind = kind; let picker = UIImagePickerController(); picker.delegate = self; picker.sourceType = .photoLibrary
        present(picker, animated: true)
    }
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        guard let image = info[.originalImage] as? UIImage else { return }
        let limit: CGFloat = 2048, factor = min(1, limit / max(image.size.width, image.size.height))
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let size = CGSize(width: image.size.width * factor, height: image.size.height * factor)
        let scaled = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let data = scaled.jpegData(compressionQuality: 0.9), data.count <= 8 * 1024 * 1024 else { return }
        let url = "data:image/jpeg;base64," + data.base64EncodedString()
        if imageKind == "sticker" { dispatch(["type": "addSticker", "sticker": ["id": UUID().uuidString, "imageData": url, "normalizedCenter": ["x": 0.5, "y": 0.5], "normalizedSize": ["width": 0.25, "height": 0.25], "rotation": 0]]) }
        else { dispatch(["type": "setMedia", "kind": imageKind, "value": ["src": url, "name": "照片", "type": "image/jpeg"]]) }
    }
    func colorPickerViewControllerDidSelectColor(_ viewController: UIColorPickerViewController) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        viewController.selectedColor.getRed(&r, green: &g, blue: &b, alpha: &a)
        dispatch(["type": "setStyle", "key": colorKey, "value": String(format: "#%02x%02x%02x", Int(r * 255), Int(g * 255), Int(b * 255))])
    }
    private static func color(_ hex: String) -> UIColor {
        let value = UInt32(hex.replacingOccurrences(of: "#", with: ""), radix: 16) ?? 0xffffff
        return UIColor(red: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
    }
}

final class LyricsNativeTextViewController: UIViewController {
    private let textView = UITextView()
    private let apply: (String) -> Void
    init(title: String, text: String, editable: Bool, apply: @escaping (String) -> Void) {
        self.apply = apply; super.init(nibName: nil, bundle: nil); self.title = title
        textView.text = text; textView.isEditable = editable
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func viewDidLoad() {
        super.viewDidLoad(); overrideUserInterfaceStyle = .dark; view.backgroundColor = LyricsNativeTheme.background
        textView.backgroundColor = .clear; textView.textColor = .white; textView.font = LyricsNativeTheme.font(17)
        textView.translatesAutoresizingMaskIntoConstraints = false; textView.textContainerInset = UIEdgeInsets(top: 20, left: 16, bottom: 20, right: 16)
        view.addSubview(textView)
        NSLayoutConstraint.activate([textView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), textView.leadingAnchor.constraint(equalTo: view.leadingAnchor), textView.trailingAnchor.constraint(equalTo: view.trailingAnchor), textView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)])
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "应用", style: .done, target: self, action: #selector(done))
    }
    @objc private func cancel() { dismiss(animated: true) }
    @objc private func done() { let text = textView.text ?? ""; dismiss(animated: true) { self.apply(text) } }
}

final class LyricsNativeComparisonViewController: UITableViewController {
    private let items: [[String: Any]]
    private let apply: () -> Void
    init(rows: [[String: Any]], apply: @escaping () -> Void) { items = rows; self.apply = apply; super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func viewDidLoad() {
        super.viewDidLoad(); title = "检查候选译文"; overrideUserInterfaceStyle = .dark
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(close))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "应用译文", style: .done, target: self, action: #selector(done))
        tableView.rowHeight = UITableView.automaticDimension; tableView.estimatedRowHeight = 72
    }
    override func numberOfSections(in tableView: UITableView) -> Int { items.count }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { 3 }
    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? { "第 \(section + 1) 行 · \(items[section]["changed"] as? Bool == true ? "已修改" : "未变化")" }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let item = items[indexPath.section], current = item["current"] as? [String: String] ?? [:], candidate = item["candidate"] as? [String: String] ?? [:]
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        cell.textLabel?.text = ["原文", "当前译文", "候选译文"][indexPath.row]
        cell.detailTextLabel?.text = [candidate["base"] ?? "", current["translation"] ?? "（无译文）", candidate["translation"] ?? "（无译文）"][indexPath.row]
        cell.detailTextLabel?.font = LyricsNativeTheme.font(16); cell.detailTextLabel?.numberOfLines = 0
        cell.textLabel?.font = LyricsNativeTheme.font(12); cell.textLabel?.textColor = .secondaryLabel
        cell.selectionStyle = .none; return cell
    }
    @objc private func close() { dismiss(animated: true) }
    @objc private func done() { dismiss(animated: true, completion: apply) }
}
