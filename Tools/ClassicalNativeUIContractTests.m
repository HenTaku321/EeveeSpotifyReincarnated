// Runtime/ABI regression tests with host doubles. This does not render Spotify.
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import "Tweak.h"

static NSUInteger checks;
#define CHECK(condition) do { checks++; if (!(condition)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #condition); fflush(stderr); exit(1); } } while (0)
static Class nativePresenterClass;

@interface TestCell : UITableViewCell
@property(nonatomic, copy) NSString *nativeTitle;
@property(nonatomic, copy) NSString *nativeSubtitle;
@property(nonatomic) NSInteger nativeLines;
@property(nonatomic) BOOL nativeDisabled;
- (instancetype)initWithReuseIdentifier:(NSString *)identifier;
- (void)setTitle:(NSString *)title;
- (void)setSubtitle:(NSString *)subtitle;
- (void)setMaximumNumberOfLinesInTitle:(NSInteger)lines;
- (void)setDisabled:(BOOL)disabled;
@end
@implementation TestCell
- (instancetype)initWithReuseIdentifier:(NSString *)identifier { return [super initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:identifier]; }
- (void)setTitle:(NSString *)title { self.nativeTitle = title; }
- (void)setSubtitle:(NSString *)subtitle { self.nativeSubtitle = subtitle; }
- (void)setMaximumNumberOfLinesInTitle:(NSInteger)lines { self.nativeLines = lines; }
- (void)setDisabled:(BOOL)disabled { self.nativeDisabled = disabled; }
@end
@interface TestSearchBar : UISearchBar
+ (instancetype)searchBar;
@end
@implementation TestSearchBar
+ (instancetype)searchBar { return [[self alloc] initWithFrame:CGRectZero]; }
@end
@interface TestOptions : NSObject
@property(nonatomic) BOOL scannable;
+ (instancetype)optionsWithScannableEnabled:(BOOL)enabled;
@end
@implementation TestOptions
+ (instancetype)optionsWithScannableEnabled:(BOOL)enabled { TestOptions *result = [self new]; result.scannable = enabled; return result; }
@end
@interface TestAction : NSObject
@property(nonatomic, copy) NSString *title;
@property(nonatomic, copy) id (^action)(void);
@property(nonatomic) BOOL dismissFirst;
- (instancetype)initWithTitle:(NSString *)title icon:(id)icon iconColor:(id)color accessoryIcon:(id)accessory action:(id (^)(void))action dismissContextMenuBeforePerformingAction:(BOOL)dismiss logUBIBlock:(void (^)(void))log;
@end
@implementation TestAction
- (instancetype)initWithTitle:(NSString *)title icon:(id)icon iconColor:(id)color accessoryIcon:(id)accessory action:(id (^)(void))action dismissContextMenuBeforePerformingAction:(BOOL)dismiss logUBIBlock:(void (^)(void))log {
    if ((self = [super init])) { self.title = title; self.action = action; self.dismissFirst = dismiss; log(); } return self;
}
@end
@protocol TestMenuDelegate <NSObject>
- (void)contextMenuPresenterDidDismiss:(id)presenter;
@end
@interface TestPresenter : NSObject
@property(nonatomic, weak) id<TestMenuDelegate> delegate;
@property(nonatomic, strong) NSArray<TestAction *> *actions;
@property(nonatomic, weak) UIView *sender;
@property(nonatomic) NSUInteger presentations;
- (void)presentWithSenderView:(UIView *)sender animated:(BOOL)animated;
@end
@implementation TestPresenter
- (void)presentWithSenderView:(UIView *)sender animated:(BOOL)animated { self.sender = sender; self.presentations++; }
@end
@interface TestFactory : NSObject
@property(nonatomic, strong) TestPresenter *lastMenu;
@property(nonatomic) NSInteger lastStyle;
@property(nonatomic, copy) NSString *lastTitle;
@property(nonatomic) NSUInteger creations;
- (id)contextMenuPresenterForHeaderImageURL:(id)image headerImagePlaceholder:(id)placeholder imageStyle:(NSInteger)style title:(NSString *)title subtitle:(id)subtitle metadataTitle:(id)metadata actions:(NSArray *)actions entityURL:(NSURL *)url options:(TestOptions *)options;
@end
@implementation TestFactory
- (id)contextMenuPresenterForHeaderImageURL:(id)image headerImagePlaceholder:(id)placeholder imageStyle:(NSInteger)style title:(NSString *)title subtitle:(id)subtitle metadataTitle:(id)metadata actions:(NSArray *)actions entityURL:(NSURL *)url options:(TestOptions *)options {
    CHECK(!options.scannable);
    CHECK([url.absoluteString isEqual:@"spotify:app:spotify-classical"]);
    self.lastStyle = style; self.lastTitle = title; self.creations++;
    self.lastMenu = [nativePresenterClass new]; self.lastMenu.actions = actions; return self.lastMenu;
}
@end

static Class registerClass(Class superclass, const char *name) {
    Class cls = objc_allocateClassPair(superclass, name, 0); CHECK(cls != Nil); objc_registerClassPair(cls); return cls;
}
static NSInteger wrongSubtitle(id self, SEL cmd, id value) { abort(); }
static void finish(void) { printf("CLASSICAL_NATIVE_CONTRACTS_OK checks=%lu\n", (unsigned long)checks); fflush(stdout); exit(0); }

@interface TestAppDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end
@implementation TestAppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    self.window.rootViewController = [UIViewController new]; [self.window makeKeyAndVisible];
    dispatch_async(dispatch_get_main_queue(), ^{ [self run]; }); return YES;
}
- (void)run {
    NSArray *args = NSProcessInfo.processInfo.arguments;
    if ([args containsObject:@"--missing"]) {
        CHECK(MITMCreateClassicalTable() == nil); CHECK(MITMCreateClassicalCell(@"row") == nil); CHECK(MITMCreateClassicalSearchBar() == nil);
        finish(); return;
    }
    registerClass(TestCell.class, "SPTTableViewCell");
    registerClass(UITableView.class, "SPTTableView");
    registerClass(TestSearchBar.class, "SPTSearchBar");
    registerClass(TestAction.class, "SPTShowEntityContextMenuAction");
    registerClass(TestOptions.class, "SPTContextMenuOptions");
    nativePresenterClass = registerClass(TestPresenter.class, "ContextMenu_PlatformLegacyAdapterImpl.Presenter");
    if ([args containsObject:@"--unsupported"]) {
        CHECK(MITMCreateClassicalTable() == nil); CHECK(MITMCreateClassicalCell(@"row") == nil); CHECK(MITMCreateClassicalSearchBar() == nil);
        finish(); return;
    }
    UITableView *table = MITMCreateClassicalTable(); TestCell *cell = (id)MITMCreateClassicalCell(@"row");
    CHECK([NSStringFromClass(table.class) isEqual:@"SPTTableView"]);
    CHECK([NSStringFromClass(cell.class) isEqual:@"SPTTableViewCell"]);
    CHECK([NSStringFromClass(MITMCreateClassicalSearchBar().class) isEqual:@"SPTSearchBar"]);
    UIFont *font = cell.textLabel.font; UIColor *color = cell.textLabel.textColor; UIView *selectionView = cell.selectedBackgroundView;
    CHECK(MITMConfigureClassicalCell(cell, @"标题", @"subtitle", YES));
    CHECK([cell.nativeTitle isEqual:@"标题"] && [cell.nativeSubtitle isEqual:@"subtitle"]);
    CHECK(cell.nativeLines == 2 && !cell.nativeDisabled);
    CHECK(cell.textLabel.font == font && cell.textLabel.textColor == color && cell.selectedBackgroundView == selectionView);
    CHECK([cell.accessibilityLabel isEqual:@"标题，subtitle"]);
    CHECK(MITMConfigureClassicalCell(cell, @"状态", @"", NO) && cell.nativeDisabled);
    CHECK(MITMConfigureClassicalCell(cell, @"下一项", @"", YES) && !cell.nativeDisabled);
    CHECK(!MITMConfigureClassicalCell([UITableViewCell new], @"title", @"subtitle", YES));
    Class broken = objc_allocateClassPair(cell.class, "ChangedCellContract", 0);
    CHECK(class_addMethod(broken, @selector(setSubtitle:), (IMP)wrongSubtitle, "q@:@")); objc_registerClassPair(broken);
    TestCell *bad = [[broken alloc] initWithReuseIdentifier:@"bad"];
    CHECK(!MITMConfigureClassicalCell(bad, @"never", @"call", YES)); CHECK(bad.nativeTitle == nil);
    // dispatch_sync may execute inline on the caller's main thread. Force a
    // real worker so this exercises the adapter's UIKit thread guard.
    dispatch_semaphore_t completed = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
        CHECK(!NSThread.isMainThread);
        CHECK(MITMCreateClassicalTable() == nil); CHECK(MITMCreateClassicalCell(@"background") == nil); CHECK(MITMCreateClassicalSearchBar() == nil);
        dispatch_semaphore_signal(completed);
    });
    CHECK(dispatch_semaphore_wait(completed, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) == 0);
    UIViewController *owner = self.window.rootViewController; UIView *sender = owner.view;
    __block NSUInteger selected = 0;
    void (^choose)(NSUInteger) = ^(NSUInteger index) { CHECK(index == 1); selected++; };
    CHECK(!MITMPresentClassicalMenu(owner, sender, @"选择", @[@"甲", @"乙"], choose));
    TestFactory *factory = [TestFactory new]; MITMObserveClassicalMenuFactory(factory, 7);
    CHECK(!MITMPresentClassicalMenu(owner, [UIView new], @"离屏", @[@"甲"], choose));
    CHECK(MITMPresentClassicalMenu(owner, sender, @"选择", @[@"甲", @"乙"], choose));
    CHECK(factory.lastStyle == 7 && [factory.lastTitle isEqual:@"选择"]);
    CHECK(factory.lastMenu.presentations == 1 && factory.lastMenu.sender == sender);
    CHECK(factory.lastMenu.delegate != nil && factory.lastMenu.actions.count == 2);
    CHECK([factory.lastMenu.actions[1].title isEqual:@"乙"] && factory.lastMenu.actions[1].dismissFirst);
    CHECK(MITMPresentClassicalMenu(owner, sender, @"二次点击", @[@"甲"], choose)); CHECK(factory.creations == 1);
    CHECK(factory.lastMenu.actions[1].action() == nil); CHECK(factory.lastMenu.actions[1].action() == nil);
    dispatch_async(dispatch_get_main_queue(), ^{
        CHECK(selected == 1);
        CHECK(MITMPresentClassicalMenu(owner, sender, @"重新打开", @[@"甲", @"乙"], choose));
        TestPresenter *menu = factory.lastMenu;
        [menu.delegate contextMenuPresenterDidDismiss:menu];
        dispatch_async(dispatch_get_main_queue(), ^{
            // The host may run its action after dismiss released the delegate.
            CHECK(menu.delegate == nil); CHECK(menu.actions[1].action() == nil);
            dispatch_async(dispatch_get_main_queue(), ^{
                CHECK(selected == 2);
                CHECK(MITMPresentClassicalMenu(owner, sender, @"取消", @[@"甲", @"乙"], choose));
                TestPresenter *cancelled = factory.lastMenu;
                [cancelled.delegate contextMenuPresenterDidDismiss:cancelled];
                dispatch_async(dispatch_get_main_queue(), ^{
                    CHECK(cancelled.delegate == nil && selected == 2);
                    finish();
                });
            });
        });
    });
}
@end
int main(int argc, char *argv[]) { @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass(TestAppDelegate.class)); } }
