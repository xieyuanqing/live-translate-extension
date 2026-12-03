/**
 * Android GeckoView 内置扩展网络策略（仅打包进移动端，不影响桌面端 Chrome 扩展）：
 * 所有文字模型、背景整理、评论/聊天翻译与 VPS 请求一律优先走扩展后台转发，
 * 不从 m.youtube.com 网页上下文直连，避免携带网页 Origin / Referer 被网关拦截。
 */
(() => {
  if (globalThis.LT?.Net) {
    globalThis.LT.Net.preferRelay = true;
  }
})();
