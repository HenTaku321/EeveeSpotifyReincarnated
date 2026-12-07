import Foundation
import ObjectiveC.runtime
import UIKit

// The 9.2.6 Template owns separate header and tab-content controllers. Only use
// that confirmed slot; incompatible layouts keep Spotify's normal content.
final class ClassicalNativeArtistAttachment: NSObject {
    private static var key: UInt8 = 0
    private weak var host: UIViewController?
    private weak var container: UIView?
    private var page: ClassicalNativeViewController?
    private var placeholder: UIView?
    private var hidden: [(UIView, Bool)] = []
    private var settled = false

    private static func unwrap(_ value: Any?) -> Any? {
        guard let value = value else { return nil }
        let mirror = Mirror(reflecting: value)
        return mirror.displayStyle == .optional ? mirror.children.first?.value : value
    }
    private static func field(_ value: Any?, _ name: String) -> Any? {
        guard let object = unwrap(value) else { return nil }
        var mirror: Mirror? = Mirror(reflecting: object)
        for _ in 0..<4 {
            guard let current = mirror else { break }
            if let child = current.children.first(where: { $0.label == name }) { return unwrap(child.value) }
            mirror = current.superclassMirror
        }
        return nil
    }
    static func attach(to host: UIViewController) {
        if let existing = objc_getAssociatedObject(host, &key) as? ClassicalNativeArtistAttachment {
            // Keep an attached child and its search/scroll when returning from a
            // work. A timed-out decision can use the now-cached result on re-entry.
            if existing.page != nil { return }
            existing.settled = true; existing.restore()
            objc_setAssociatedObject(host, &key, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        }
        guard let template = field(host, "template"), let uri = field(template, "uri"),
              let templateView = field(host, "templateView"),
              let content = field(templateView, "$__lazy_storage_$_tabsLayoutViewController") as? UIViewController,
              let slot = content.viewIfLoaded,
              let header = field(templateView, "$__lazy_storage_$_header") else { return }
        let raw = (uri as? URL)?.absoluteString ?? String(describing: uri)
        guard let range = raw.range(of: "spotify:artist:[A-Za-z0-9]{22}", options: .regularExpression) else { return }
        let artistURI = String(raw[range]), id = String(artistURI.suffix(22))
        let headerView = (header as? UIView) ?? (header as? UIViewController)?.viewIfLoaded
        // Never cover or hide the original header, follow and play controls.
        guard let headerView = headerView, slot !== headerView, !headerView.isDescendant(of: slot), slot.bounds.height > 100 else { return }
        let attachment = ClassicalNativeArtistAttachment(); attachment.host = host; attachment.container = slot
        objc_setAssociatedObject(host, &key, attachment, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        attachment.begin(id: id)
    }
    static func leave(_ host: UIViewController) {
        guard let attachment = objc_getAssociatedObject(host, &key) as? ClassicalNativeArtistAttachment else { return }
        if attachment.page == nil {
            attachment.settled = true; attachment.restore()
            objc_setAssociatedObject(host, &key, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        }
    }
    private func begin(id: String) {
        guard let slot = container else { return }
        hidden = slot.subviews.map { ($0, $0.isHidden) }; hidden.forEach { $0.0.isHidden = true }
        let loading = UIView(); loading.backgroundColor = LyricsNativeTheme.background
        let spinner = UIActivityIndicatorView(style: .medium); spinner.startAnimating(); spinner.translatesAutoresizingMaskIntoConstraints = false
        loading.addSubview(spinner); NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: loading.centerXAnchor),spinner.centerYAnchor.constraint(equalTo: loading.centerYAnchor)])
        add(loading, to: slot); placeholder = loading
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self = self, !self.settled else { return }; self.settled = true; self.restore()
        }
        ClassicalJavaScriptRuntime.shared.call("classifyArtist", [id]) { [weak self] result in
            guard let self = self, !self.settled else { return }; self.settled = true
            guard case .success(let value) = result, let classification = value as? [String: Any], classification["decision"] as? String == "auto-classical",
                  let host = self.host, let slot = self.container else { self.restore(); return }
            let page = ClassicalNativeViewController(page: .artist, info: ["id":id,"name":classification["name"] ?? ""], title: "古典乐", embedded: true)
            self.placeholder?.removeFromSuperview(); self.placeholder = nil
            host.addChild(page); self.add(page.view, to: slot); page.didMove(toParent: host); self.page = page
        }
    }
    private func add(_ view: UIView, to slot: UIView) {
        view.translatesAutoresizingMaskIntoConstraints = false; slot.addSubview(view)
        NSLayoutConstraint.activate([view.topAnchor.constraint(equalTo: slot.topAnchor),view.bottomAnchor.constraint(equalTo: slot.bottomAnchor),view.leadingAnchor.constraint(equalTo: slot.leadingAnchor),view.trailingAnchor.constraint(equalTo: slot.trailingAnchor)])
    }
    private func restore() { placeholder?.removeFromSuperview(); placeholder = nil; hidden.forEach { $0.0.isHidden = $0.1 }; hidden = [] }
}
