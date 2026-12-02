# Android GeckoView 内置扩展客户端（阶段存档 · 待真机问题排查）

## 背景与目标

- 面向个人手机日常观看 YouTube 直播与点播，采用 **Mozilla GeckoView (`138.0.20250517143237`) + 内置流译 WebExtension** 方案打包独立 Android 客户端（`android/`），兼顾 Google 账号正常登录、复用现有扩展逻辑与全屏字幕跟随。
- 用户晚间真机初步试用后反馈「不是很行」，因时间已晚先归档提交到 GitHub，次日继续排查具体真机体验与功能问题。

## 当前已完成内容

- **Android 宿主工程（`android/`）**：
  - `app/build.gradle.kts`：`syncExtensionAssets` 构建任务将仓库根目录 `manifest.json`、`src/`、`icons/` 与 `src/main/extension/` 同步生成内置扩展资产；转换 Gecko MV3 `background.scripts`、`browser_specific_settings.gecko.id`、`options_ui`、`m.youtube.com` 匹配规则及移动端 `popup.html` 视口样式；支持 `-Pabi=x86_64` / `arm64-v8a` 切换。
  - `MainActivity.kt` + `activity_main.xml`：Android 15 Edge-to-Edge 系统栏/刘海/软键盘避让；单行顶栏（后退、地址/状态胶囊输入与复制、直播/视频智能主按钮、「面板」半屏抽屉打开 `popup.html`、「⋮」菜单含完整设置/划词/后台保活开关/桌面与手机 UA 切换/诊断）；支持系统分享 `ACTION_SEND` 与 `ACTION_VIEW` 打开 YouTube 链接；支持设置导入（`OpenDocument`）与导出（`CreateDocument`）；全屏自动横屏并隐藏系统栏与顶栏；拦截 `intent:` / `vnd.youtube:` 跳外部客户端。
  - `KeepAliveService.kt`：`mediaPlayback` 前台保活服务（`PARTIAL_WAKE_LOCK` + 低延迟 `WifiLock` + 静音常驻通知含停止动作）；切后台时解绑 `mainGeckoView.releaseSession()` 并在回前台时重挂，配合 `mobile-bg-play.js`（`MAIN` world `document_start` 拦截 `visibilitychange` 与刷新 `_lact`）防自动暂停。
- **扩展跨内核与移动端兼容改动（不影响桌面 Chrome 行为）**：
  - `src/background/selection.js`：移除顶层 `!chrome.contextMenus` 提前退出，无 `chrome.offscreen` 时回退后台 `Audio(blobUrl)` 播放朗读音频。
  - `src/content/selection.js` + `mobile-selection.js`：Firefox 内容脚本 Xray 沙箱下 `adoptedStyleSheets` 失败时回退 `<style>` 节点；支持手机触屏选词胶囊与菜单调起划词浮窗。
  - `src/background/service-worker.js`：为 `chrome.commands` / `chrome.action` 增加可选链防护（避免无 `commands` 权限时中断 `LT.RELAY_PORT` 注册）；Gecko 下千问 WebSocket 鉴权优先走 `webRequest.onBeforeSendHeaders`。
  - `src/content/youtube.js`、`page-bridge.js`、`caption-layer.js`、`main.js`、`youtube-comments.js`、`popup.js`、`options.js`、`options-data.js`：兼容 `m.youtube.com` 播放器/导航事件/评论选择器、聊天在无本地 `Translator` 时迁往云端接口、Android 原生 JSON 文件导出。

## 已验证与待办

- **已验证**：
  - 桌面端 `npm run check`（70 个文件语法 + 212/212 测试）、`npm run package`、`git diff --check` 全部通过。
  - Android 15 模拟器（`test35` `x86_64`）编译运行通过：顶栏避让、半屏抽屉、全屏横屏测试字幕、`m.youtube.com` `timedtext` 抓轨（`hasPot: true`）、微软语音试听播放、JSON 备份导出、切后台 `KeepAliveService` 保活与视频不暂停均已跑通；`arm64-v8a` APK 编译通过。
- **明日接手第一步**：
  1. 先向用户确认真机上具体哪里「不是很行」（例如：界面交互别扭、Google 登录某一步卡住、导入配置/填 Key 不顺手、直播音频采集/WebSocket 报错、字幕显示位置/大小不对、切后台断流，或是整体交互形态不符合预期）。
  2. 针对真机具体症状做最小、直接的定位与重设计，避免盲目堆砌功能。
