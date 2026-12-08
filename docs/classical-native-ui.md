# Classical 原生 UI 接入

验证目标：Spotify iOS 9.2.6。共享目录、译名、收录与播放器逻辑保持在原有 runtime 中，页面展示统一通过 `ClassicalNativeUI`。

| 部分 | 实际实现 |
| --- | --- |
| 收藏、作品、艺人、录音、乐章、译名、自选集及详情的列表 | 宿主 `SPTTableView` / `SPTTableViewCell`，宿主负责字体、颜色、行高、选中态 |
| 页面搜索 | 宿主 `SPTSearchBar` |
| 操作菜单、筛选、分类与选择 | 已观察到宿主 header-menu 工厂时，使用其原有 factory + `SPTShowEntityContextMenuAction` + `ContextMenu_PlatformLegacyAdapterImpl.Presenter` |
| 工厂尚未出现时的选择界面 | 上述宿主表格与列表行，置于 UIKit 导航容器中 |
| 文字输入、确认框、导航按钮与下拉刷新 | UIKit 系统控件，隔离在适配文件中；不是 Spotify Encore |
| 宿主版本或接口不兼容时 | UIKit 默认控件，不复制 Spotify 的颜色、字体或圆角 |

`SPTTableViewCell` 是 Spotify 自己的旧版原生组件，不应称作新版 Encore TrackRow。TrackRow 包装器需要真实 Swift image loader 和已确认的枚举值，不能通过调用默认 `init` 或传入空依赖代替。

## 调用约束

- 私有 API 仅在 `CFBundleShortVersionString == 9.2.6` 时启用；调用前校验继承关系、全部参数类型与返回类型。只检查方法存在或参数数量不够。
- 菜单工厂和 `imageStyle` 来自宿主实际 header-menu 调用，不自行创建服务或猜枚举值。
- `SPTShowEntityContextMenuAction` 的 action block 返回 `id`（此处返回 `nil`），`logUBIBlock` 返回 `void`。二者不可混用。
- presenter 在展示期间由页面关联对象保活；关闭时释放。所有 action 共用一次性选择标记，避免重复点击执行两次。关闭 delegate 与 action 的先后顺序不影响回调。
- 选择界面的回调在关闭后执行；后续输入框不会与尚未关闭的 UIKit 选择页竞争展示。
- 原生艺人页保留宿主页头、关注和播放区域；内容槽的加载背景继承原容器。

## 验证

`Tools/verify-standalone-editor.sh` 检查页面与打包约束。`Tools/test-native-classical-ui.sh` 在 Xcode iOS 模拟器中构造宿主替身，运行真实 Objective-C runtime，验证类型不匹配时拒绝调用、非主线程拒绝创建、缺失宿主/不支持版本的回退、菜单关闭与回调顺序，以及重复点击只执行一次。

这些测试不能验证真实 Spotify 的排版、菜单动画、VoiceOver 或真机搜索键盘。最终验收必须在 Spotify 9.2.6 上打开八类页面，检查长中英文标题、空结果、筛选、选择后继续输入、返回与再次打开。不能把源码测试或模拟器替身测试称为 Spotify 真机验收。
