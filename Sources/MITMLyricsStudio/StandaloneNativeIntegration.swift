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
            let navigation = ClassicalNativeUI.navigation(root: page, from: presenter); presenter.present(navigation, animated: true); return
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
        guard let parent = WindowHelper.shared.viewController(for: header), parent.navigationController != nil else { return }
        let entry = (objc_getAssociatedObject(parent, &libraryEntryKey) as? UIBarButtonItem) ?? ClassicalNativeUI.libraryEntry(from: parent)
        let items = parent.navigationItem.rightBarButtonItems ?? []
        if !items.contains(where: { $0 === entry }) { parent.navigationItem.rightBarButtonItems = items + [entry] }
        objc_setAssociatedObject(parent, &libraryEntryKey, entry, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        objc_setAssociatedObject(header, &libraryEntryKey, entry, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    })
}
