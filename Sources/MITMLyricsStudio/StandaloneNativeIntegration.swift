import Foundation
import ObjectiveC.runtime
import UIKit
import MITMLyricsStudioC

private var libraryEntryKey: UInt8 = 0
@discardableResult
func activateNativeClassicalIntegration() -> Bool {
    MITMInstallArtistContentHook { controller, appearing in
        if appearing { ClassicalNativeArtistAttachment.attach(to: controller) }
        else { ClassicalNativeArtistAttachment.leave(controller) }
    }
    return MITMInstallNativeSpotifyHooks({ action, metadata, presenter in
        let values = metadata as? [String: Any] ?? [:]
        let uri = values["uri"] as? String ?? ""
        if action == "artist" || action == "library" {
            let page = action == "artist" ? ClassicalNativeViewController(page: .artist, info: ["id": uri.replacingOccurrences(of: "spotify:artist:", with: ""), "name": values["title"] ?? ""], title: values["title"] as? String ?? "古典乐") : ClassicalNativeViewController()
            let navigation = UINavigationController(rootViewController: page); navigation.overrideUserInterfaceStyle = .dark; presenter.present(navigation, animated: true); return
        }
        let id = uri.replacingOccurrences(of: "spotify:track:", with: "")
        var candidate: LyricsShareEditorTrackCandidate?
        if let current = try? LyricsShareEditorTrackResolver.currentCandidate(), current.trackId == id { candidate = current }
        if candidate == nil { candidate = LyricsShareEditorTrackCandidate(trackId: id, title: values["title"] as? String ?? "", artist: values["artist"] as? String ?? "", album: values["album"] as? String ?? "", artists: values["artists"] as? [String] ?? []) }
        let menuArtists = values["artists"] as? [String] ?? []
        if menuArtists.count > (candidate?.artists.count ?? 0) { candidate?.artists = menuArtists }
        func open(_ track: LyricsShareEditorTrackCandidate?) {
            let editor: UIViewController = action == "share" ? LyricsShareEditorViewController(track: track) : LyricsTimelineEditorViewController(track: track)
            let navigation = UINavigationController(rootViewController: editor); navigation.modalPresentationStyle = .fullScreen
            navigation.overrideUserInterfaceStyle = .dark; presenter.present(navigation, animated: true)
        }
        if candidate?.title.isEmpty != false || candidate?.artist.isEmpty != false || candidate?.album.isEmpty != false {
            ClassicalJavaScriptRuntime.shared.call("track", [id]) { result in
                if case .success(let value) = result, let metadata = value as? [String: Any], metadata["id"] as? String == id {
                    let artists = (metadata["artists"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String }
                    open(LyricsShareEditorTrackCandidate(trackId: id, title: metadata["name"] as? String ?? "", artist: artists.first ?? "", album: (metadata["album"] as? [String: Any])?["name"] as? String ?? "", artists: artists))
                } else { open(candidate) }
            }
        } else { open(candidate) }
    }, { player, state in
        DispatchQueue.main.async {
            let event = LyricsTimelinePlayerBridge.shared.capture(player: player as AnyObject, state: state as AnyObject)
            SongSegmentSkipper.shared.process(event: event, player: player as AnyObject)
        }
    }, { header in
        guard objc_getAssociatedObject(header, &libraryEntryKey) == nil else { return }
        var budget = 120
        func stacks(_ view: UIView) -> [UIStackView] { guard budget > 0 else { return [] }; budget -= 1; return (view as? UIStackView).map { [$0] } ?? view.subviews.flatMap(stacks) }
        guard let stack = stacks(header).first(where: { $0.axis == .horizontal && $0.arrangedSubviews.contains(where: { $0 is UIButton }) }) else {
            guard let parent = WindowHelper.shared.viewController(for: header), parent.navigationController != nil else { return }
            let entry = UIBarButtonItem(title: "古典乐", image: nil, primaryAction: UIAction { [weak parent] _ in parent?.navigationController?.pushViewController(ClassicalNativeViewController(), animated: true) }, menu: nil)
            parent.navigationItem.rightBarButtonItems = (parent.navigationItem.rightBarButtonItems ?? []) + [entry]
            objc_setAssociatedObject(header, &libraryEntryKey, entry, .OBJC_ASSOCIATION_RETAIN_NONATOMIC); return
        }
        let reference = stack.arrangedSubviews.compactMap { $0 as? UIButton }.first
        let button = UIButton(type: .system); button.setTitle("古典乐", for: .normal)
        button.titleLabel?.font = reference?.titleLabel?.font ?? LyricsNativeTheme.font(14, bold: true)
        button.tintColor = reference?.tintColor ?? .white; button.backgroundColor = reference?.backgroundColor ?? LyricsNativeTheme.surface
        button.layer.cornerRadius = reference?.layer.cornerRadius ?? 16
        button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 14, bottom: 8, right: 14)
        button.accessibilityIdentifier = "mitm.classical.library"
        button.addAction(UIAction { [weak header] _ in
            guard let header = header, let parent = WindowHelper.shared.viewController(for: header) else { return }
            let page = ClassicalNativeViewController()
            if let navigation = parent.navigationController { navigation.pushViewController(page, animated: true) }
            else { let navigation = UINavigationController(rootViewController: page); parent.present(navigation, animated: true) }
        }, for: .touchUpInside)
        stack.addArrangedSubview(button); objc_setAssociatedObject(header, &libraryEntryKey, button, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    })
}
