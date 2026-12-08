#import "Tweak.h"
#import <objc/message.h>
#import <objc/runtime.h>
#import <string.h>

// Verified against Spotify 9.2.6. These are Spotify's legacy native controls,
// not Encore TrackRow wrappers: the latter require a live Swift image loader.
@protocol MITMSpotifyClassicalCell <NSObject>
- (instancetype)initWithReuseIdentifier:(NSString *)identifier;
- (void)setTitle:(NSString *)title;
- (void)setSubtitle:(NSString *)subtitle;
- (void)setMaximumNumberOfLinesInTitle:(NSInteger)lines;
- (void)setDisabled:(BOOL)disabled;
@end

@protocol MITMSpotifyClassicalMenuAction <NSObject>
- (instancetype)initWithTitle:(NSString *)title icon:(id)icon iconColor:(id)color
                accessoryIcon:(id)accessory action:(id (^)(void))action
 dismissContextMenuBeforePerformingAction:(BOOL)dismiss logUBIBlock:(void (^)(void))log;
@end

@protocol MITMSpotifyClassicalMenuFactory <NSObject>
- (id)contextMenuPresenterForHeaderImageURL:(id)image headerImagePlaceholder:(id)placeholder
                               imageStyle:(NSInteger)style title:(NSString *)title
                                 subtitle:(id)subtitle metadataTitle:(id)metadata
                                  actions:(NSArray *)actions entityURL:(NSURL *)url options:(id)options;
@end

@protocol MITMSpotifyClassicalMenuPresenter <NSObject>
- (void)setDelegate:(id)delegate;
- (void)presentWithSenderView:(UIView *)sender animated:(BOOL)animated;
@end

static BOOL supportedHost(void) {
    return [NSBundle.mainBundle.infoDictionary[@"CFBundleShortVersionString"] isEqual:@"9.2.6"];
}

// Checking only respondsToSelector:/argument count cannot protect the ABI of
// private APIs. In particular a Swift enum/object and BOOL/NSInteger differ.
static BOOL signatureMatches(Class cls, SEL selector, const char *encoding) {
    Method method = cls ? class_getInstanceMethod(cls, selector) : NULL;
    if (!method) return NO;
    NSMethodSignature *actual = [NSMethodSignature signatureWithObjCTypes:method_getTypeEncoding(method)];
    NSMethodSignature *expected = [NSMethodSignature signatureWithObjCTypes:encoding];
    if (actual.numberOfArguments != expected.numberOfArguments ||
        strcmp(actual.methodReturnType, expected.methodReturnType) != 0) return NO;
    for (NSUInteger index = 0; index < actual.numberOfArguments; index++) {
        if (strcmp([actual getArgumentTypeAtIndex:index], [expected getArgumentTypeAtIndex:index]) != 0) return NO;
    }
    return YES;
}

static BOOL cellContract(Class cls) {
    return cls && [cls isSubclassOfClass:UITableViewCell.class] &&
        signatureMatches(cls, @selector(initWithReuseIdentifier:), "@@:@") &&
        signatureMatches(cls, @selector(setTitle:), "v@:@") &&
        signatureMatches(cls, @selector(setSubtitle:), "v@:@") &&
        signatureMatches(cls, @selector(setMaximumNumberOfLinesInTitle:), "v@:q") &&
        signatureMatches(cls, @selector(setDisabled:), "v@:B");
}

UITableView *MITMCreateClassicalTable(void) {
    Class cls = NSClassFromString(@"SPTTableView");
    if (!supportedHost() || ![NSThread isMainThread] || !cls ||
        ![cls isSubclassOfClass:UITableView.class] ||
        !cellContract(NSClassFromString(@"SPTTableViewCell")) ||
        !signatureMatches(cls, @selector(initWithFrame:style:), "@@:{CGRect={CGPoint=dd}{CGSize=dd}}q")) return nil;
    // The initializer applies Spotify's theme and owns the row height.
    return [(UITableView *)[cls alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
}

UITableViewCell *MITMCreateClassicalCell(NSString *identifier) {
    Class cls = NSClassFromString(@"SPTTableViewCell");
    if (!supportedHost() || ![NSThread isMainThread] || !cellContract(cls)) return nil;
    id<MITMSpotifyClassicalCell> cell = [(id<MITMSpotifyClassicalCell>)[cls alloc] initWithReuseIdentifier:identifier];
    return [cell isKindOfClass:UITableViewCell.class] ? (UITableViewCell *)cell : nil;
}

BOOL MITMConfigureClassicalCell(UITableViewCell *cell, NSString *title, NSString *subtitle, BOOL enabled) {
    Class cls = NSClassFromString(@"SPTTableViewCell");
    if (!supportedHost() || ![NSThread isMainThread] || ![cell isKindOfClass:cls] ||
        !cellContract(object_getClass(cell))) return NO;
    id<MITMSpotifyClassicalCell> native = (id)cell;
    [native setTitle:title];
    [native setSubtitle:subtitle];
    [native setMaximumNumberOfLinesInTitle:2];
    [native setDisabled:!enabled];
    // Do not touch fonts, text colors, backgrounds or selection views. The full
    // title/subtitle remains available even when Spotify truncates a visual row.
    cell.accessibilityLabel = subtitle.length ? [NSString stringWithFormat:@"%@，%@", title, subtitle] : title;
    cell.accessibilityTraits = enabled ? UIAccessibilityTraitButton : UIAccessibilityTraitStaticText;
    return YES;
}

UISearchBar *MITMCreateClassicalSearchBar(void) {
    Class cls = NSClassFromString(@"SPTSearchBar");
    SEL factory = NSSelectorFromString(@"searchBar");
    if (!supportedHost() || ![NSThread isMainThread] || !cls || ![cls isSubclassOfClass:UISearchBar.class] ||
        !signatureMatches(object_getClass(cls), factory, "@@:")) return nil;
    id bar = ((id (*)(id, SEL))objc_msgSend)(cls, factory);
    return [bar isKindOfClass:UISearchBar.class] ? bar : nil;
}

static __weak id observedMenuFactory;
static NSInteger observedImageStyle;
static BOOL hasObservedImageStyle;
static const void *menuLeaseKey = &menuLeaseKey;

// Called only from an actual Spotify header-menu request. Never guess a private
// imageStyle enum, allocate a service factory, or borrow another menu's actions.
void MITMObserveClassicalMenuFactory(id factory, NSInteger imageStyle) {
    if (!supportedHost() || ![NSThread isMainThread]) return;
    observedMenuFactory = factory;
    observedImageStyle = imageStyle;
    hasObservedImageStyle = YES;
}

@interface MITMClassicalMenuLease : NSObject
@property(nonatomic, weak) UIViewController *owner;
@property(nonatomic, strong) id<MITMSpotifyClassicalMenuPresenter> menu;
- (void)releaseFromOwner;
@end

@implementation MITMClassicalMenuLease
- (void)releaseFromOwner {
    if (objc_getAssociatedObject(self.owner, menuLeaseKey) == self)
        objc_setAssociatedObject(self.owner, menuLeaseKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (void)contextMenuPresenterDidDismiss:(id)presenter {
    // Spotify may call the action immediately after its dismiss delegate. Keep
    // this lease alive through that turn so the action still has its once guard.
    dispatch_async(dispatch_get_main_queue(), ^{ [self releaseFromOwner]; });
}
@end

BOOL MITMPresentClassicalMenu(UIViewController *owner, UIView *sender, NSString *title,
                             NSArray<NSString *> *titles, void (^selection)(NSUInteger)) {
    if (!supportedHost() || ![NSThread isMainThread] || !sender.window || !titles.count || !selection) return NO;
    // A second tap is already handled by the current host menu, not a request
    // to stack a fallback controller above it.
    if (objc_getAssociatedObject(owner, menuLeaseKey)) return YES;
    if (owner.presentedViewController) return NO;
    id factory = observedMenuFactory;
    SEL make = @selector(contextMenuPresenterForHeaderImageURL:headerImagePlaceholder:imageStyle:title:subtitle:metadataTitle:actions:entityURL:options:);
    Class actionClass = NSClassFromString(@"SPTShowEntityContextMenuAction");
    Class optionsClass = NSClassFromString(@"SPTContextMenuOptions");
    Class presenterClass = NSClassFromString(@"ContextMenu_PlatformLegacyAdapterImpl.Presenter");
    SEL initAction = @selector(initWithTitle:icon:iconColor:accessoryIcon:action:dismissContextMenuBeforePerformingAction:logUBIBlock:);
    SEL makeOptions = NSSelectorFromString(@"optionsWithScannableEnabled:");
    if (!factory || !hasObservedImageStyle ||
        !signatureMatches(object_getClass(factory), make, "@@:@@q@@@@@@") ||
        !signatureMatches(actionClass, initAction, "@@:@@@@@?B@?") ||
        !signatureMatches(object_getClass(optionsClass), makeOptions, "@@:B") ||
        !signatureMatches(presenterClass, @selector(setDelegate:), "v@:@") ||
        !signatureMatches(presenterClass, @selector(presentWithSenderView:animated:), "v@:@B")) return NO;
    for (id text in titles) if (![text isKindOfClass:NSString.class] || ![text length]) return NO;

    MITMClassicalMenuLease *lease = [MITMClassicalMenuLease new]; lease.owner = owner;
    __weak MITMClassicalMenuLease *weakLease = lease;
    __weak UIViewController *weakOwner = owner;
    // Shared by all actions, independent of the presenter's dismiss timing.
    // A host may release its delegate before executing the selected action.
    __block BOOL selected = NO;
    NSMutableArray *actions = [NSMutableArray arrayWithCapacity:titles.count];
    for (NSUInteger index = 0; index < titles.count; index++) {
        // 9.2.6 performAction retains the result. A void block here crashes.
        id (^action)(void) = ^id{
            if (selected) return nil;
            selected = YES;
            dispatch_async(dispatch_get_main_queue(), ^{
                [weakLease releaseFromOwner];
                if (weakOwner.viewIfLoaded.window) selection(index);
            });
            return nil;
        };
        id value = [(id<MITMSpotifyClassicalMenuAction>)[actionClass alloc]
            initWithTitle:titles[index] icon:nil iconColor:nil accessoryIcon:nil action:action
            dismissContextMenuBeforePerformingAction:YES logUBIBlock:^{}];
        if (!value) return NO;
        [actions addObject:value];
    }
    id options = ((id (*)(id, SEL, BOOL))objc_msgSend)(optionsClass, makeOptions, NO);
    if (!options) return NO;
    id menu = [(id<MITMSpotifyClassicalMenuFactory>)factory
        contextMenuPresenterForHeaderImageURL:nil headerImagePlaceholder:nil imageStyle:observedImageStyle
        title:title subtitle:nil metadataTitle:nil actions:actions
        entityURL:[NSURL URLWithString:@"spotify:app:spotify-classical"] options:options];
    if (![menu isKindOfClass:presenterClass] ||
        !signatureMatches(object_getClass(menu), @selector(setDelegate:), "v@:@") ||
        !signatureMatches(object_getClass(menu), @selector(presentWithSenderView:animated:), "v@:@B")) return NO;
    lease.menu = menu;
    [(id<MITMSpotifyClassicalMenuPresenter>)menu setDelegate:lease];
    objc_setAssociatedObject(owner, menuLeaseKey, lease, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [(id<MITMSpotifyClassicalMenuPresenter>)menu presentWithSenderView:sender animated:YES];
    return YES;
}
