const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs');
const read=p=>fs.readFileSync(p,'utf8');
test('native entry is capability checked, no old custom logo controls are activated',()=>{
 const s=read('Sources/MITMLyricsStudio/StandaloneBootstrap.x.swift'), c=read('Sources/MITMLyricsStudioC/NativeSpotifyHost.m');
 assert.match(s,/9\.2\./); assert.match(s,/activateNativeClassicalIntegration/); assert.doesNotMatch(s,/activateLyricsEditorEntries/);
 assert.match(c,/method_getNumberOfArguments/);assert.match(c,/SPTShowEntityContextMenuAction/);assert.match(c,/serializedDictionary/);assert.match(c,/track_index/);
});
test('bundles contain shared core and native command bridge',()=>{
 const base='layout/Library/Application Support/EeveeSpotify.bundle/';
 for(const name of ['ShareEditor','TimelineEditor'])assert.match(read(base+name+'/index.html'),/native-host\.js/);
 assert.match(read(base+'ClassicalCore/application.js'),/Re-read the authoritative library/);
 assert.equal(read(base+'ShareEditor/native-host.js'),read(base+'TimelineEditor/native-host.js'));
 assert.match(read('Makefile.standalone'),/JavaScriptCore/);
 assert.match(read('Tools/stage-native-assets.py'),/ClassicalCore/);
});
test('mobile no-lyrics import uses an absent-record CAS, and translated candidates are readable UIKit rows',()=>{
 assert.match(read('Sources/EeveeSpotify/ShareEditor/LyricsTimelineEditorViewController.swift'),/http\.statusCode == 404 && reason == "not-found"/);
 assert.match(read('Sources/EeveeSpotify/ShareEditor/LyricsTimelineEditorViewController.swift'),/String\(repeating: "0", count: 64\)/);
 const s=read('Sources/EeveeSpotify/ShareEditor/LyricsNativeControlsViewController.swift');
 assert.match(s,/LyricsNativeComparisonViewController/);assert.match(s,/smartCopy/);assert.match(s,/segmentsSave/);assert.doesNotMatch(s,/prettyPrinted/);
});
test('network transport keeps credentials in native headers, never reads cookies, honors cancellation',()=>{
 const s=read('Sources/EeveeSpotify/ShareEditor/ClassicalJavaScriptRuntime.swift');
 assert.match(s,/httpShouldSetCookies = false/);assert.match(s,/__cancelFetch/);assert.match(s,/"X-MITM-Lyrics-Token"/);
 assert.doesNotMatch(s,/setObject\(config.token/);
 const c=read('Sources/MITMLyricsStudioC/NativeSpotifyHost.m');assert.doesNotMatch(c,/@"Cookie"/);
});

test('native menus cannot short circuit the stateful clock hook or drop observed artist credits',()=>{
 const boot=read('Sources/MITMLyricsStudio/StandaloneBootstrap.x.swift');
 assert.match(boot,/let playerReady = activateStandalonePlayerHooks\(observingNatively: nativeReady\)/);
 const player=read('Sources/MITMLyricsStudio/StandalonePlayerHooks.x.swift');
 assert.match(player,/if !observingNatively && !standaloneObserverHookActivated/);
 assert.match(player,/return \(observingNatively \|\| standaloneObserverHookActivated\) && standaloneStatefulPlayerHookActivated/);
 assert.match(read('Sources/EeveeSpotify/ShareEditor/LyricsTimelinePlayerBridge.swift'),/artists: LyricsShareEditorTrackResolver.displayArtists/);
});

test('9.2.6 clock capture uses verified stateful observer methods, with live current-track checks',()=>{
 const c=read('Sources/MITMLyricsStudioC/NativeSpotifyHost.m');
 assert.match(c,/NowPlaying_PlatformImpl.StatefulPlayerImplementation/);
 assert.match(c,/@"addObserver:"/);assert.match(c,/@"player:stateDidChange:"/);
 const s=read('Sources/EeveeSpotify/ShareEditor/LyricsTimelinePlayerBridge.swift');
 assert.match(s,/MITMSpotifyStatefulPlayer\(\)/);assert.match(s,/musicTrackID\(safeRead\(player, key: "currentTrack"\)/);
 assert.match(read('Sources/MITMLyricsStudio/StandalonePlayerHooks.x.swift'),/MITMNativeStatefulHooksReady/);
});

test('Classical pages keep host typography and route all reusable controls through the native adapter',()=>{
 const page=read('Sources/EeveeSpotify/ShareEditor/ClassicalNativeViewController.swift');
 const entry=read('Sources/MITMLyricsStudio/StandaloneNativeIntegration.swift');
 assert.doesNotMatch(page,/LyricsNativeTheme|UIAlertController|UISegmentedControl|UITableViewCell\(style:|\.font\s*=|\.textColor\s*=/);
 assert.doesNotMatch(entry,/UIButton\(type:|cornerRadius|contentEdgeInsets|LyricsNativeTheme/);
 assert.match(page,/ClassicalNativeUI\.cell/);
 assert.match(page,/ClassicalNativeUI\.searchBar/);
 assert.match(page,/ClassicalNativeUI\.menu/);
 assert.match(page,/rows\.indices\.contains\(indexPath.row\)/);
 const adapter=read('Sources/EeveeSpotify/ShareEditor/ClassicalNativeUI.swift');
 assert.match(adapter,/private enum ClassicalUIKitFallback/);
 assert.doesNotMatch(adapter,/\.font\s*=|\.textColor\s*=|cornerRadius|selectedBackgroundView\s*=/);
});
