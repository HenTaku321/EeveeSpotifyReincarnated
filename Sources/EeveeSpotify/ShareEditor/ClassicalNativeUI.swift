import UIKit
#if MITM_LYRICS_STANDALONE
import MITMLyricsStudioC
#endif

// Presentation only. Catalogue/search/playback state remains in the shared core.
// Spotify controls are requested through the checked ObjC adapter; UIKit fallback
// is kept here and never styled to impersonate Encore.
enum ClassicalNativeUI {
    static func table() -> UITableView? {
        #if MITM_LYRICS_STANDALONE
        return MITMCreateClassicalTable()
        #else
        return nil
        #endif
    }

    static func searchBar() -> UISearchBar {
        #if MITM_LYRICS_STANDALONE
        if let bar = MITMCreateClassicalSearchBar() { return bar }
        #endif
        return UISearchBar()
    }

    static func cell(in table: UITableView, title: String, subtitle: String, disclosure: Bool, enabled: Bool = true) -> UITableViewCell {
        let detail = subtitle.components(separatedBy: .newlines).filter { !$0.isEmpty }.joined(separator: " · ")
        #if MITM_LYRICS_STANDALONE
        let identifier = "mitm.classical.spotify.row"
        if let cell = table.dequeueReusableCell(withIdentifier: identifier) ?? MITMCreateClassicalCell(identifier),
           MITMConfigureClassicalCell(cell, title, detail, enabled) {
            cell.accessoryType = enabled && disclosure ? .disclosureIndicator : .none
            return cell
        }
        #endif
        return ClassicalUIKitFallback.cell(in: table, title: title, subtitle: subtitle, disclosure: disclosure, enabled: enabled)
    }

    static func navigation(root: UIViewController, from owner: UIViewController) -> UINavigationController {
        let navigation = UINavigationController(rootViewController: root)
        navigation.overrideUserInterfaceStyle = owner.traitCollection.userInterfaceStyle
        return navigation
    }

    static func libraryEntry(from owner: UIViewController) -> UIBarButtonItem {
        UIBarButtonItem(title: "古典乐", image: nil, primaryAction: UIAction { [weak owner] _ in
            guard let owner = owner else { return }
            let page = ClassicalNativeViewController()
            if let navigation = owner.navigationController { navigation.pushViewController(page, animated: true) }
            else { owner.present(navigation(root: page, from: owner), animated: true) }
        }, menu: nil)
    }

    static func menu(from owner: UIViewController, title: String, actions: [(String, () -> Void)]) {
        guard owner.presentedViewController == nil, !actions.isEmpty else { return }
        owner.view.endEditing(true)
        #if MITM_LYRICS_STANDALONE
        if MITMPresentClassicalMenu(owner, owner.view, title, actions.map { $0.0 }, { index in
            guard actions.indices.contains(Int(index)) else { return }
            actions[Int(index)].1()
        }) { return }
        #endif
        // If no host factory has been observed yet, choices still use Spotify's
        // native table/rows. Only navigation and dismissal are UIKit containers.
        let page = ClassicalNativeChoiceController(title: title, actions: actions)
        owner.present(navigation(root: page, from: owner), animated: true)
    }

    static func input(from owner: UIViewController, title: String, value: String, apply: @escaping (String) -> Void) {
        ClassicalUIKitFallback.input(from: owner, title: title, value: value, apply: apply)
    }

    static func confirm(from owner: UIViewController, title: String, message: String, actionTitle: String, apply: @escaping () -> Void) {
        ClassicalUIKitFallback.confirm(from: owner, title: title, message: message, actionTitle: actionTitle, apply: apply)
    }
}

private final class ClassicalNativeChoiceController: UITableViewController {
    private let actions: [(String, () -> Void)]
    init(title: String, actions: [(String, () -> Void)]) {
        self.actions = actions
        super.init(style: .plain)
        self.title = title
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func loadView() {
        if let table = ClassicalNativeUI.table() { tableView = table; table.delegate = self; table.dataSource = self }
        else { super.loadView() }
    }
    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
    }
    @objc private func cancel() { dismiss(animated: true) }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { actions.count }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        ClassicalNativeUI.cell(in: tableView, title: actions[indexPath.row].0, subtitle: "", disclosure: false)
    }
    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        guard actions.indices.contains(indexPath.row) else { return }
        tableView.deselectRow(at: indexPath, animated: true)
        let action = actions[indexPath.row].1
        dismiss(animated: true, completion: action)
    }
}

// Deliberate system-native fallback. No Spotify colors, fonts, corner radii or
// selection backgrounds are copied here. These are not Spotify/Encore widgets.
private enum ClassicalUIKitFallback {
    static func cell(in table: UITableView, title: String, subtitle: String, disclosure: Bool, enabled: Bool) -> UITableViewCell {
        let identifier = "mitm.classical.uikit.row"
        let cell = table.dequeueReusableCell(withIdentifier: identifier) ?? UITableViewCell(style: .subtitle, reuseIdentifier: identifier)
        cell.textLabel?.text = title
        cell.textLabel?.numberOfLines = 0
        cell.detailTextLabel?.text = subtitle
        cell.detailTextLabel?.numberOfLines = 0
        cell.accessoryType = enabled && disclosure ? .disclosureIndicator : .none
        cell.selectionStyle = enabled ? .default : .none
        cell.accessibilityTraits = enabled ? .button : .staticText
        return cell
    }

    static func input(from owner: UIViewController, title: String, value: String, apply: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = value
            if title.contains("1–10") { field.keyboardType = .numberPad }
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { [weak alert] _ in
            guard let text = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
            apply(text)
        })
        owner.present(alert, animated: true)
    }

    static func confirm(from owner: UIViewController, title: String, message: String, actionTitle: String, apply: @escaping () -> Void) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: actionTitle, style: .default) { _ in apply() })
        owner.present(alert, animated: true)
    }
}
