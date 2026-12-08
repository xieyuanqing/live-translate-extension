# 移动端慢模型背景整理卡死（2026-12-05 跟进修复 · 13s 实测通过）

## 结论先说

手机端（Android GeckoView 客户端）用**思考型慢模型**（`gemini-4-hydrogen` 等）生成开播背景时，面板永远停在「正在整理背景和术语…」，60 秒超时后报错。同期网关日志显示该请求 **HTTP 200、16 秒时已发送完毕**。快模型 `gemini-3-8-flash`（首包 3.7 秒）正常。**（该问题已于 2026-12-05 修正 YAML 配置与非流式整理后在 13 秒实测通过，详见文末。）**

## 已排除

1. **模型/网关/返回内容**：用真实配置与真实提示词直连网关实测（Node fetch），`gemini-3-8-flash`、`gemini-4-argon`、`gemini-4-hydrogen`、`gemini-4-carbon` 全部 200，流式事件结构一致（`content_block_delta:text_delta`），JSON 抽取得出正确结果。耗时分别 5.1s / 3.8s / 9.3s / 12.5s。
2. **提示词与解析**：失败那条请求体与扩展实际发送的一致；返回是标准 JSON。`live-context.js` 的围栏/`phrases`/尾逗号容错已就位。
3. **HTTP/3**：`curl -I https://<custom-relay>/` 没有 `Alt-Svc`，Gecko 不会升级到 h3，caddy#5096 那条（Firefox + h3 + 长间隔流式 → fetch 永不 resolve）不适用。
4. **扩展未走后台转发**：移动端构建产物里 `src/content/mobile-net.js` 已注入（`preferRelay = true`），确实走后台上报。
5. **内部既有超时**：`REQUEST_TIMEOUT_MS = 300000`，开播整理 `liveContextTimeoutSeconds` 默认 60。60 秒到点会报「AI 整理超过 60 秒仍未完成」，与用户看到的一致，说明超时链路本身正常。

## 关键未解之谜

**为什么慢模型 16 秒才吐首字节就收不到内容，而 3.7 秒的能收到。** 两者走同一条路（移动端全部经后台 relay → `port` 分块回传），差别只在时长/首包静默。

已知上游线索（未证实）：Gecko 在 Caddy 后面处理「长时间不吐字节」的流式响应时，`fetch` 可能永不 resolve；网关侧服务器仍显示正常发送完毕。第二条可疑线索：网关对浏览器请求回 `content-encoding: zstd`，怀疑 Gecko 对增量到达的 zstd 分块解码卡住。

## 本次已加入的诊断（关键，明天第一步就用它）

- `src/subs/net.js`：新增 `LT.Net.trace()`，记录最近一次请求的阶段与时间戳（`relay-open` / `relay-sent` / `head`(含 HTTP 状态与 `content-encoding`) / `chunk` / `end` / `error` / `disconnect` / `direct-*`）。
- `src/background/service-worker.js`：转发时把 `content-encoding` 一起回传。
- `src/content/main.js`：`statusSnapshot()` 在 `previewBusy` 时带出 `netTrace`。
- `src/ui/popup.js`：面板把阶段显示在「正在整理背景与术语…」后面，例如
  `（请求已发出，等网关响应 · 14 秒）`、`（已收到响应头 HTTP 200 · zstd 压缩，等首块内容 · 14 秒）`。

**明天第一件事：让用户复现一次，读出括号里的文字。** 三种读法对应三个方向：

| 面板显示 | 含义 | 下一步 |
| --- | --- | --- |
| `请求已发出，等网关响应` | 扩展后台的 fetch 卡在等响应头 | 后台 fetch 在 Gecko 里不返回：试内容脚本直连（`preferRelay=false`），或升级 GeckoView |
| `已收到响应头 HTTP 200 · zstd 压缩，等首块内容` | 头到了、正文不来 | 坐实 zstd 解码问题：网关对该路由关 zstd，或换偏好名 |
| `正在接收内容` 但仍在转 | 收得慢或解析卡 | 看是否解析/`collect` 死循环 |

## 本次已改但**未验证生效**的绕过

- `MainActivity.kt`：通过 `GeckoRuntimeSettings.Builder().configFilePath(...)` 写入 `gecko-config.txt`，把 `network.http.accept-encoding.secure` 设为 `gzip, deflate, br`（去掉 zstd），期望网关改回 gzip。
- 用户实测：**仍然卡住**。但因没读到面板括号内容，无法判断偏好是否被采纳（如果生效，面板的编码会显示 gzip/br）。

## 2026-12-05 跟进修复（待真机确认）

- 核查发现此前 `MainActivity.kt` 写入的 `gecko-config.txt` 使用了 `key="value"` 格式而非 GeckoView 要求的 YAML（`prefs:` 映射），因此禁 `zstd` 偏好此前并未生效；已修正为 `gecko-config.yaml`。
- 开播背景整理（`live-context.js` → `TextModel.translate`）改为非流式请求（`stream: false` / `:generateContent`，Anthropic 非流式 `max_tokens` 设为 `16384` 以满足 `<= 21333` 限制），彻底避开 SSE 与增量流式压缩分块；超时报错保留最后 `LT.Net.trace()` 阶段与编码，`starting` 阶段同样透出 `netTrace`。
- 同步加入直播连接状态消抖（`main.js`）：首次握手 1.2s 内、运行中轮换与 2.2s 内瞬时自愈重连不再闪黄色过渡标或重复弹出「翻译中」。
- 用户真机实测：约 13 秒思考耗时的慢模型开播整理已正常跑通（当时上游负载较低未超 15 秒，暂按已解决收尾）。若后续高峰期出现更长等待超时，报错文案会直接带出具体卡住阶段，届时如有需要可切 Android 原生 `HttpURLConnection` 转发。

## 其他状态

- 工作区还包含上一阶段的跨内核兼容改动（请求头净化、`mobile-net.js`、音频 Xray 拷贝、字幕/评论/播放器控件适配等），已一并提交。
- `npm run check` 216/216、`npm run package`、`git diff --check` 通过；`android/` 下 `assembleDebug -Pabi=arm64-v8a` 构建通过（APK 约 184 MB）。
- GeckoView 版本仍是 `138.0.20250517143237`；`~/.gradle` 里还缓存着 `161.0.20261130185826`，如怀疑是引擎 bug，可作为升级候选（需评估 API 兼容）。
- 用户明确不接受「往模拟器里输入内网地址做本地 mock 复现」这条路。
