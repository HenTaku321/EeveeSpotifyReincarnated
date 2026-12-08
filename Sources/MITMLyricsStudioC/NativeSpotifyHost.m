#import "Tweak.h"
#import <objc/runtime.h>
#import <objc/message.h>

static MITMNativeMenuHandler menuCallback;
static MITMNativePlayerHandler playerCallback;
static MITMNativeLibraryHandler libraryCallback;
static __weak id currentPlayer;
static __weak id currentStatefulPlayer;
static void (*originalStatefulObserver)(id, SEL, id);
static void (*originalStatefulChanged)(id, SEL, id, id);
static BOOL statefulInstalled;
static NSMutableDictionary<NSString *, NSString *> *spotifyHeaders;
static id (*originalTrackMenu)(id, SEL, id, id, id, BOOL, id, id, id, id, id, id, id, id, id, id);
static id (*originalHeaderMenu)(id, SEL, id, id, NSInteger, id, id, id, id, id, id);
static void (*originalAddObserver)(id, SEL, id);
static void (*originalHeaderLayout)(id, SEL);
static id (*originalRequestTask)(id, SEL, NSURLRequest *);
static id (*originalDataTask)(id, SEL, NSURLRequest *, id);
static BOOL menuInstalled, playerInstalled, libraryInstalled, networkInstalled;

static id readObject(id object, NSString *name) {
    SEL selector = NSSelectorFromString(name);
    Method method = object ? class_getInstanceMethod([object class], selector) : NULL;
    if (!method || method_getNumberOfArguments(method) != 2) return nil;
    char *type = method_copyReturnType(method); BOOL valid = type && type[0] == '@'; free(type);
    return valid ? ((id (*)(id,SEL))objc_msgSend)(object, selector) : nil;
}
static NSString *uriString(id object) {
    if ([object isKindOfClass:NSString.class]) return object;
    id value = readObject(object, @"absoluteString");
    return [value isKindOfClass:NSString.class] ? value : [object description] ?: @"";
}
static UIViewController *presenter(void) {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
        for (UIWindow *window in ((UIWindowScene *)scene).windows) if (window.isKeyWindow) {
            UIViewController *controller = window.rootViewController;
            while (controller.presentedViewController) controller = controller.presentedViewController;
            return controller;
        }
    }
    return nil;
}
static NSArray *appendActions(id actions, NSDictionary *track) {
    BOOL isTrack = [track[@"uri"] hasPrefix:@"spotify:track:"], isArtist = [track[@"uri"] hasPrefix:@"spotify:artist:"];
    if (![actions isKindOfClass:NSArray.class] || (!isTrack && !isArtist)) return actions;
    for (id item in actions) if ([readObject(item, @"title") isEqual:(isArtist ? @"古典乐作品" : @"歌词与时间轴")]) return actions;
    Class cls = NSClassFromString(@"SPTShowEntityContextMenuAction");
    SEL init = NSSelectorFromString(@"initWithTitle:icon:iconColor:accessoryIcon:action:dismissContextMenuBeforePerformingAction:logUBIBlock:");
    if (!class_getInstanceMethod(cls, init)) return actions;
    NSMutableArray *result = [actions mutableCopy];
    NSArray *entries = isArtist ? @[@[@"artist", @"古典乐作品"]] : @[@[@"share", @"歌词分享"], @[@"timeline", @"歌词与时间轴"], @[@"library", @"我的古典乐"]];
    for (NSArray *entry in entries) {
        // 9.2.6 performAction retains the block result. A void block is unsafe.
        id (^action)(void) = ^id{
            // Spotify dismisses its context menu before executing the action.
            dispatch_async(dispatch_get_main_queue(), ^{
                UIViewController *source = presenter();
                if (source && menuCallback) menuCallback(entry[0], track, source);
            });
            return nil;
        };
        id value = ((id (*)(id,SEL,id,id,id,id,id,BOOL,id))objc_msgSend)([cls alloc], init, entry[1], nil, nil, nil, action, YES, ^{});
        if (value) [result addObject:value];
    }
    return result;
}
static NSDictionary *trackInfo(id uri, id name, id metadata, id artists, id album) {
    NSMutableDictionary *info = [NSMutableDictionary dictionary]; info[@"uri"] = uriString(uri);
    if ([name isKindOfClass:NSString.class]) info[@"title"] = name;
    if ([album isKindOfClass:NSString.class]) info[@"album"] = album;
    NSMutableArray *names = [NSMutableArray array];
    if ([artists isKindOfClass:NSArray.class]) for (id artist in artists) {
        id value = [artist isKindOfClass:NSString.class] ? artist : readObject(artist, @"name");
        if ([value isKindOfClass:NSString.class] && [value length] && ![names containsObject:value]) [names addObject:value];
    }
    if ([metadata isKindOfClass:NSDictionary.class]) {
        NSString *primary = metadata[@"artist_name"] ?: metadata[@"artist"];
        if ([primary isKindOfClass:NSString.class]) info[@"artist"] = primary;
        if (!names.count && primary.length) [names addObject:primary];
    }
    info[@"artists"] = names;
    if (!info[@"artist"]) info[@"artist"] = names.firstObject ?: @"";
    return info;
}
static id trackMenu(id self, SEL cmd, id uri, id name, id metadata, BOOL playable, id image, id artists, id album, id albumURI, id viewURI, id sourceURI, id metadataTitle, id log, id options, id actions) {
    return originalTrackMenu(self,cmd,uri,name,metadata,playable,image,artists,album,albumURI,viewURI,sourceURI,metadataTitle,log,options,appendActions(actions,trackInfo(uri,name,metadata,artists,album)));
}
static id headerMenu(id self, SEL cmd, id image, id placeholder, NSInteger style, id title, id subtitle, id metadataTitle, id actions, id uri, id options) {
    MITMObserveClassicalMenuFactory(self, style);
    return originalHeaderMenu(self,cmd,image,placeholder,style,title,subtitle,metadataTitle,appendActions(actions,trackInfo(uri,title,nil,nil,nil)),uri,options);
}
@interface MITMNativePlayerObserver : NSObject
@end
@implementation MITMNativePlayerObserver
- (void)player:(id)player stateDidChange:(id)state { currentPlayer = player; if (playerCallback) playerCallback(player,state); }
- (void)player:(id)player stateDidChange:(id)state fromState:(id)old { [self player:player stateDidChange:state]; }
- (void)player:(id)player didEncounterError:(id)error {}
- (void)player:(id)player queueDidChange:(id)queue {}
- (void)player:(id)player didMoveToRelativeTrack:(NSInteger)index {}
@end
static MITMNativePlayerObserver *playerObserver;
static void addObserver(id self, SEL cmd, id observer) {
    originalAddObserver(self,cmd,observer); currentPlayer = self;
    static char observedKey;
    if (!objc_getAssociatedObject(self,&observedKey)) {
        objc_setAssociatedObject(self,&observedKey,@YES,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        if (!playerObserver) playerObserver = [MITMNativePlayerObserver new];
        originalAddObserver(self,cmd,playerObserver);
    }
}
// 9.2.6 no longer exposes provideStatefulPlayerWithFeatureIdentifier:.
// Capture the verified stateful controller through its ObjC observer methods.
static void statefulObserver(id self, SEL cmd, id observer) {
    currentStatefulPlayer = self;
    originalStatefulObserver(self,cmd,observer);
}
static void statefulChanged(id self, SEL cmd, id player, id state) {
    originalStatefulChanged(self,cmd,player,state);
    currentStatefulPlayer = self;
    if (playerCallback) playerCallback(player,state);
}
id MITMSpotifyStatefulPlayer(void) { return currentStatefulPlayer; }
BOOL MITMNativeStatefulHooksReady(void) { return statefulInstalled; }
static void headerLayout(id self, SEL cmd) { originalHeaderLayout(self,cmd); if (libraryCallback) libraryCallback(self); }
static void captureRequest(NSURLRequest *request) {
    NSString *host = request.URL.host.lowercaseString;
    if ([host isEqualToString:@"api.spotify.com"] || [host isEqualToString:@"spclient.wg.spotify.com"] || [host hasSuffix:@".spclient.spotify.com"]) {
        @synchronized(NSUserDefaults.class) {
            if (!spotifyHeaders) spotifyHeaders = [NSMutableDictionary dictionary];
            for (NSString *name in @[@"Authorization", @"client-token", @"Spotify-App-Version", @"App-Platform"]) {
                NSString *value = [request valueForHTTPHeaderField:name];
                if (value.length) spotifyHeaders[name] = value;
            }
        }
    }
}
static id dataTask(id self, SEL cmd, NSURLRequest *request, id completion) { captureRequest(request); return originalDataTask(self,cmd,request,completion); }
static id requestTask(id self, SEL cmd, NSURLRequest *request) { captureRequest(request); return originalRequestTask(self,cmd,request); }
NSDictionary *MITMSpotifyRequestHeaders(void) { @synchronized(NSUserDefaults.class) { return [spotifyHeaders copy] ?: @{}; } }
static IMP replace(Class cls, NSString *name, IMP replacement, unsigned int count) {
    if (!cls) return NULL;
    SEL selector = NSSelectorFromString(name); Method method = class_getInstanceMethod(cls,selector);
    if (!method || method_getNumberOfArguments(method) != count) return NULL;
    // Install on this concrete class even when UIKit supplies the inherited
    // method. Mutating the inherited Method would hook every controller.
    IMP original = method_getImplementation(method);
    if (class_addMethod(cls,selector,replacement,method_getTypeEncoding(method))) return original;
    return method_setImplementation(method,replacement);
}
BOOL MITMInstallNativeSpotifyHooks(MITMNativeMenuHandler menuHandler, MITMNativePlayerHandler playerHandler, MITMNativeLibraryHandler libraryHandler) {
    menuCallback = [menuHandler copy]; playerCallback = [playerHandler copy]; libraryCallback = [libraryHandler copy];
    if (!menuInstalled) {
        Class cls = NSClassFromString(@"SPTContextMenuPresenterFactoryImplementation");
        originalTrackMenu = (void *)replace(cls,@"contextMenuPresenterForTrackWithTrackURI:trackName:trackMetadata:playable:imageURL:artists:albumName:albumURI:viewURI:contextSourceURI:metadataTitle:logContext:options:actions:",(IMP)trackMenu,16);
        originalHeaderMenu = (void *)replace(cls,@"contextMenuPresenterForHeaderImageURL:headerImagePlaceholder:imageStyle:title:subtitle:metadataTitle:actions:entityURL:options:",(IMP)headerMenu,11);
        menuInstalled = originalTrackMenu || originalHeaderMenu;
    }
    if (!playerInstalled) {
        originalAddObserver = (void *)replace(NSClassFromString(@"SPTEsperantoPlayer"),@"addPlayerObserver:",(IMP)addObserver,3);
        playerInstalled = originalAddObserver != NULL;
    }
    if (!statefulInstalled) {
        Class cls = NSClassFromString(@"NowPlaying_PlatformImpl.StatefulPlayerImplementation");
        if (class_getInstanceMethod(cls,NSSelectorFromString(@"currentTrack")) && class_getInstanceMethod(cls,NSSelectorFromString(@"position"))) {
            if (!originalStatefulObserver) originalStatefulObserver = (void *)replace(cls,@"addObserver:",(IMP)statefulObserver,3);
            if (!originalStatefulChanged) originalStatefulChanged = (void *)replace(cls,@"player:stateDidChange:",(IMP)statefulChanged,4);
            statefulInstalled = originalStatefulObserver != NULL && originalStatefulChanged != NULL;
        }
    }
    if (!libraryInstalled) {
        originalHeaderLayout = (void *)replace(NSClassFromString(@"YourLibrary_YourLibraryXImpl.YourLibraryHeaderView"),@"layoutSubviews",(IMP)headerLayout,2);
        libraryInstalled = originalHeaderLayout != NULL;
    }
    if (!networkInstalled) {
        originalRequestTask = (void *)replace(NSURLSession.class,@"dataTaskWithRequest:",(IMP)requestTask,3);
        originalDataTask = (void *)replace(NSURLSession.class,@"dataTaskWithRequest:completionHandler:",(IMP)dataTask,4);
        networkInstalled = originalDataTask != NULL;
    }
    return menuInstalled && playerInstalled && libraryInstalled && statefulInstalled;
}
BOOL MITMPlayClassicalTracks(NSArray<NSString *> *uris, NSUInteger start, BOOL repeat) {
    id player = currentPlayer; SEL play = NSSelectorFromString(@"playContext:options:");
    if (!player || ![player respondsToSelector:play] || !uris.count || start >= uris.count) return NO;
    NSMutableArray *tracks = [NSMutableArray array];
    NSRegularExpression *pattern = [NSRegularExpression regularExpressionWithPattern:@"^spotify:track:[A-Za-z0-9]{22}$" options:0 error:nil];
    for (NSString *uri in uris) { if (![uri isKindOfClass:NSString.class] || ![pattern firstMatchInString:uri options:0 range:NSMakeRange(0,uri.length)]) return NO; [tracks addObject:@{@"uri":uri}]; }
    Class contextClass = NSClassFromString(@"SPTPlayerContext"), optionsClass = NSClassFromString(@"SPTPlayOptions");
    SEL init = NSSelectorFromString(@"initWithDictionary:");
    if (!class_getInstanceMethod(contextClass,init) || !class_getInstanceMethod(optionsClass,init)) return NO;
    NSDictionary *contextJSON = @{@"uri":@"spotify:app:spotify-classical",@"pages":@[@{@"tracks":tracks} ]};
    NSDictionary *optionsJSON = @{@"skip_to":@{@"track_index":@(start), @"page_index":@0},@"always_play_something":@NO,@"player_options_override":@{@"shuffling_context":@NO,@"repeating_context":@(repeat),@"repeating_track":@NO}};
    id context = ((id(*)(id,SEL,id))objc_msgSend)([contextClass alloc],init,contextJSON);
    id options = ((id(*)(id,SEL,id))objc_msgSend)([optionsClass alloc],init,optionsJSON);
    if (!context || !options) return NO;
    NSDictionary *serializedContext = readObject(context, @"serializedDictionary");
    NSDictionary *serializedOptions = readObject(options, @"serializedDictionary");
    NSArray *verifiedTracks = [serializedContext[@"pages"] firstObject][@"tracks"];
    if (![verifiedTracks isKindOfClass:NSArray.class] || verifiedTracks.count != tracks.count ||
        ![serializedOptions[@"skip_to"][@"track_index"] isEqual:@(start)]) return NO;
    ((id(*)(id,SEL,id,id))objc_msgSend)(player,play,context,options);
    return YES;
}

static MITMNativeArtistHandler artistCallback;
static void (*originalTemplateAppearing)(id, SEL, BOOL);
static void (*originalTemplateDisappeared)(id, SEL, BOOL);
static void templateAppearing(id self, SEL cmd, BOOL animated) {
    originalTemplateAppearing(self,cmd,animated);
    if (artistCallback) artistCallback(self,YES);
}
static void templateDisappeared(id self, SEL cmd, BOOL animated) {
    originalTemplateDisappeared(self,cmd,animated);
    if (artistCallback) artistCallback(self,NO);
}
BOOL MITMInstallArtistContentHook(MITMNativeArtistHandler handler) {
    artistCallback = [handler copy];
    if (!originalTemplateAppearing) originalTemplateAppearing = (void *)replace(NSClassFromString(@"CreativeWorkPlatform_TemplateKit.TemplateViewController"), @"viewIsAppearing:", (IMP)templateAppearing, 3);
    if (!originalTemplateDisappeared) originalTemplateDisappeared = (void *)replace(NSClassFromString(@"CreativeWorkPlatform_TemplateKit.TemplateViewController"), @"viewDidDisappear:", (IMP)templateDisappeared, 3);
    return originalTemplateAppearing != NULL && originalTemplateDisappeared != NULL;
}
