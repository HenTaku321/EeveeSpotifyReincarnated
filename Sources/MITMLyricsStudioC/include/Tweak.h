#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

void EeveeSBInvokeSeekDouble(id target, SEL selector, double argument);
void EeveeInvokeBool(id target, SEL selector, BOOL argument);

NS_ASSUME_NONNULL_END

#import <UIKit/UIKit.h>
NS_ASSUME_NONNULL_BEGIN
typedef void (^MITMNativeMenuHandler)(NSString *action, NSDictionary *track, UIViewController *presenter);
typedef void (^MITMNativePlayerHandler)(id player, id state);
typedef void (^MITMNativeLibraryHandler)(UIView *header);
typedef void (^MITMNativeArtistHandler)(UIViewController *controller, BOOL appearing);
BOOL MITMInstallArtistContentHook(MITMNativeArtistHandler handler);
BOOL MITMInstallNativeSpotifyHooks(MITMNativeMenuHandler menuHandler, MITMNativePlayerHandler playerHandler, MITMNativeLibraryHandler libraryHandler);
NSDictionary<NSString *, NSString *> *MITMSpotifyRequestHeaders(void);
id _Nullable MITMSpotifyStatefulPlayer(void);
BOOL MITMNativeStatefulHooksReady(void);
BOOL MITMPlayClassicalTracks(NSArray<NSString *> *uris, NSUInteger start, BOOL repeat);
NS_ASSUME_NONNULL_END
