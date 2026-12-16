/**
 * 本地网页直开预览兜底：仅在非浏览器扩展环境（如直接双击打开 src/ui/options.html）时生效。
 * 在已安装的 Chrome / Gecko 扩展中 chrome.storage.local 已存在，本脚本立即退出，零运行时开销。
 */
(() => {
  if (globalThis.chrome?.storage?.local) return;

  const store = { settings: { uiTheme: 'system' } };
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const listeners = [];
  const granted = new Set([
    'https://api.deepseek.com/*',
    'https://openrouter.ai/*',
    'https://generativelanguage.googleapis.com/*',
    'https://api.openai.com/*',
    'https://api.anthropic.com/*',
  ]);

  globalThis.chrome = {
    storage: {
      onChanged: { addListener: (fn) => listeners.push(fn) },
      local: {
        get: async (keys) => {
          const out = {};
          const list = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : [keys];
          for (const k of list) if (k in store) out[k] = clone(store[k]);
          return out;
        },
        set: async (obj) => {
          const changes = {};
          for (const [k, v] of Object.entries(obj || {})) {
            changes[k] = { oldValue: clone(store[k]), newValue: clone(v) };
            store[k] = clone(v);
          }
          for (const fn of listeners) fn(changes, 'local');
        },
        remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; },
        getBytesInUse: async () => 0,
      },
    },
    permissions: {
      onAdded: { addListener() {} },
      onRemoved: { addListener() {} },
      contains: async ({ origins = [] } = {}) => granted.has('<all_urls>') || origins.every((o) => granted.has(o)),
      request: async ({ origins = [] } = {}) => { origins.forEach((o) => granted.add(o)); return true; },
    },
    tabs: { query: async () => [], sendMessage: async () => {}, create: () => {} },
    runtime: {
      id: 'standalone-html-preview',
      getManifest: () => ({ version: '0.4.9-preview' }),
      getURL: (file) => file,
      connect: () => { throw new Error('当前为本地 HTML 网页预览模式，试听与真实接口转发需在浏览器扩展中运行'); },
      sendMessage: async () => ({}),
      openOptionsPage() {},
    },
  };

  globalThis.addEventListener?.('DOMContentLoaded', () => {
    if (document.querySelector('.standalone-preview-bar')) return;
    const bar = document.createElement('div');
    bar.className = 'standalone-preview-bar';
    bar.textContent = '本地预览，刷新后重置';
    document.querySelector('.page-heading').appendChild(bar);
  });
})();
