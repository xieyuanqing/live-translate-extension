/**
 * 手机后台与锁屏防自动暂停脚本（MAIN world, document_start，仅打包进 Android 内置扩展）。
 * 拦截 YouTube 针对移动端非会员切后台触发的 visibilitychange 自动暂停与 _lact 挂机超时暂停。
 */
(() => {
  if (window.__ltMobileBgPlayInstalled) return;
  window.__ltMobileBgPlayInstalled = true;

  let enabled = true;

  const docProto = Document.prototype;
  const origHidden = Object.getOwnPropertyDescriptor(docProto, 'hidden');
  const origVis = Object.getOwnPropertyDescriptor(docProto, 'visibilityState');

  try {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get() {
        return enabled ? false : (origHidden?.get ? origHidden.get.call(this) : false);
      },
    });
    Object.defineProperty(document, 'webkitHidden', {
      configurable: true,
      get() {
        return enabled ? false : (origHidden?.get ? origHidden.get.call(this) : false);
      },
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get() {
        return enabled ? 'visible' : (origVis?.get ? origVis.get.call(this) : 'visible');
      },
    });
    Object.defineProperty(document, 'webkitVisibilityState', {
      configurable: true,
      get() {
        return enabled ? 'visible' : (origVis?.get ? origVis.get.call(this) : 'visible');
      },
    });
  } catch (_) {
    /* 忽略极少数只读原型限制 */
  }

  const blockVisibility = (event) => {
    if (enabled) event.stopImmediatePropagation();
  };
  for (const name of ['visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange']) {
    document.addEventListener(name, blockVisibility, true);
    window.addEventListener(name, blockVisibility, true);
  }

  // 刷新 YouTube 活跃时间戳，防止长时间后台收听直播时被“是否仍在观看”弹窗中断
  setInterval(() => {
    if (!enabled) return;
    const video = document.querySelector('video');
    if (video && !video.paused) {
      try {
        window._lact = Date.now();
      } catch (_) {}
    }
  }, 25000);

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'lt-mobile-bg-sync') return;
    enabled = event.data.enabled !== false;
  });
})();
