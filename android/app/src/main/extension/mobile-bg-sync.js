/**
 * 同步后台播放开关状态至 MAIN world（ISOLATED world 内容脚本，仅打包进 Android 内置扩展）。
 */
(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (!api?.storage?.local) return;

  function post(enabled) {
    window.postMessage({ source: 'lt-mobile-bg-sync', enabled: enabled !== false }, '*');
  }

  api.storage.local.get('ltMobileBgPlay').then((res) => {
    if (typeof res?.ltMobileBgPlay === 'boolean') post(res.ltMobileBgPlay);
  }).catch(() => {});

  api.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'lt:mobile-bg-play') post(msg.enabled);
  });
})();
