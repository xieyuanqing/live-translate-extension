/**
 * GeckoView 原生通信桥（仅打包进 Android 内置扩展，不影响桌面版 Chrome 扩展）。
 * 通过 browser.runtime.connectNative("liuyi") 与宿主 MainActivity 双向同步状态、操作指令与文件导出。
 */
(() => {
  const api = globalThis.browser || globalThis.chrome;
  if (!api || !api.runtime || typeof api.runtime.connectNative !== 'function') return;
  const LT = globalThis.LT;
  const YT_PATTERNS = ['https://www.youtube.com/*', 'https://m.youtube.com/*'];
  const YT_RE = /^https:\/\/(?:www|m)\.youtube\.com\//;

  let port = null;
  let lastStatus = null;

  // 手机 Gecko 内核无 Chrome 本地 Translator API：初始化及导入电脑设置后，若仍为 'local' 自动切到可用文字接口
  async function migrateLocalChatProvider() {
    if (globalThis.Translator?.create || !LT?.Settings) return;
    try {
      const raw = await api.storage.local.get('settings');
      if (!raw?.settings || !raw.settings.chatProviderId || raw.settings.chatProviderId === 'local') {
        const norm = LT.Settings.normalize(raw?.settings || {});
        const targetProviderId = norm.commentProviderId || norm.subsProviderId;
        const targetModel = norm.chatModel || norm.commentModel || norm.subsModel || '';
        if (targetProviderId) {
          await LT.Settings.save({
            chatProviderId: targetProviderId,
            chatModel: targetModel,
          });
        }
      }
    } catch (_) {
      /* 忽略首次存储初始化异常 */
    }
  }
  migrateLocalChatProvider();
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.settings?.newValue?.chatProviderId === 'local') {
      migrateLocalChatProvider();
    }
  });

  // 移动端请求头净化：
  // 1) 扩展后台发起的 API / VPS 请求剥除 Origin 与 Referer，并禁用 SSE 响应压缩，避免反代 zstd 缓冲卡住流；
  // 2) 非 YouTube 域名的直播 WebSocket 握手剥除网页 Origin / Referer。
  if (api.webRequest?.onBeforeSendHeaders) {
    const YT_HOST_RE = /(^|\.)youtube\.com$|(^|\.)googlevideo\.com$|(^|\.)ytimg\.com$/i;
    try {
      api.webRequest.onBeforeSendHeaders.addListener(
        (details) => {
          let host = '';
          try { host = new URL(details.url).hostname; } catch (_) { return {}; }
          if (YT_HOST_RE.test(host)) return {};
          const isBgRequest = details.tabId === -1;
          const isWs = details.type === 'websocket';
          if (!isBgRequest && !isWs) return {};
          let changed = false;
          let sawAcceptEncoding = false;
          const requestHeaders = [];
          for (const h of details.requestHeaders || []) {
            const lower = h.name.toLowerCase();
            if (lower === 'referer' || lower === 'origin') {
              changed = true;
              continue;
            }
            if (isBgRequest && lower === 'accept-encoding') {
              sawAcceptEncoding = true;
              if ((h.value || '').toLowerCase() !== 'identity') {
                changed = true;
                requestHeaders.push({ name: h.name, value: 'identity' });
              } else {
                requestHeaders.push(h);
              }
              continue;
            }
            requestHeaders.push(h);
          }
          if (isBgRequest && !sawAcceptEncoding) {
            changed = true;
            requestHeaders.push({ name: 'Accept-Encoding', value: 'identity' });
          }
          return changed ? { requestHeaders } : {};
        },
        { urls: ['<all_urls>'] },
        ['blocking', 'requestHeaders']
      );
    } catch (_) {
      /* 忽略不支持该过滤器的环境 */
    }
  }

  // 允许手机版 m.youtube.com 直播观看页在视频下方内嵌官方 www.youtube.com/live_chat 实时聊天子帧
  if (api.webRequest?.onHeadersReceived) {
    try {
      api.webRequest.onHeadersReceived.addListener(
        (details) => {
          const initiator = details.originUrl || details.documentUrl || '';
          if (!/^https:\/\/(?:m|www)\.youtube\.com\//i.test(initiator)) return {};
          let changed = false;
          const responseHeaders = [];
          for (const h of details.responseHeaders || []) {
            const lower = h.name.toLowerCase();
            if (lower === 'x-frame-options') {
              changed = true;
              continue;
            }
            if (lower === 'content-security-policy' && /frame-ancestors/i.test(h.value || '')) {
              changed = true;
              const nextVal = String(h.value || '').replace(/frame-ancestors[^;]*;?/gi, '').trim();
              if (nextVal) responseHeaders.push({ name: h.name, value: nextVal });
              continue;
            }
            responseHeaders.push(h);
          }
          return changed ? { responseHeaders } : {};
        },
        {
          urls: [
            'https://www.youtube.com/live_chat*',
            'https://m.youtube.com/live_chat*',
          ],
          types: ['sub_frame'],
        },
        ['blocking', 'responseHeaders']
      );
    } catch (_) {
      /* 忽略不支持该过滤器的环境 */
    }
  }

  function postNative(payload) {
    if (!port) return false;
    try {
      port.postMessage(payload);
      return true;
    } catch (_) {
      port = null;
      return false;
    }
  }

  async function findYouTubeTab() {
    try {
      const active = await api.tabs.query({ active: true });
      const hit = active.find((t) => t && t.id && YT_RE.test(t.url || ''));
      if (hit) return hit;
      const all = await api.tabs.query({ url: YT_PATTERNS });
      return all.find((t) => t && t.id) || null;
    } catch (_) {
      return null;
    }
  }

  async function sendToYouTube(message) {
    const tab = await findYouTubeTab();
    if (!tab) return { ok: false, error: '当前没有打开 YouTube 页面' };
    try {
      const response = await api.tabs.sendMessage(tab.id, message, { frameId: 0 });
      if (response && typeof response === 'object' && response.ok === false) {
        return {
          ok: false,
          tabId: tab.id,
          tabUrl: tab.url || '',
          error: String(response.error || '操作失败'),
          response,
        };
      }
      return { ok: true, tabId: tab.id, tabUrl: tab.url || '', response };
    } catch (err) {
      return {
        ok: false,
        tabId: tab.id,
        tabUrl: tab.url || '',
        error: String((err && err.message) || err || '内容脚本尚未就绪，请等待加载或点刷新'),
      };
    }
  }

  async function broadcastYouTube(message) {
    try {
      const tabs = await api.tabs.query({ url: YT_PATTERNS });
      await Promise.all(tabs.filter((t) => t?.id != null).map((t) => api.tabs.sendMessage(t.id, message, { frameId: 0 }).catch(() => {})));
    } catch (_) {
      /* 无打开标签页 */
    }
  }

  function connect() {
    try {
      port = api.runtime.connectNative('liuyi');
    } catch (_) {
      port = null;
      return;
    }
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 1500);
    });
    port.onMessage.addListener(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.action) {
        case 'toggleLive': {
          const res = await sendToYouTube({ type: LT.MSG.TOGGLE });
          postNative({ type: 'actionResult', action: 'toggleLive', ...res });
          break;
        }
        case 'startVideoSubs': {
          const res = await sendToYouTube({ type: LT.MSG.VS_START, payload: { force: !!msg.force } });
          postNative({ type: 'actionResult', action: 'startVideoSubs', ...res });
          break;
        }
        case 'cancelVideoSubs': {
          const res = await sendToYouTube({ type: LT.MSG.VS_CANCEL });
          postNative({ type: 'actionResult', action: 'cancelVideoSubs', ...res });
          break;
        }
        case 'stopAll': {
          await sendToYouTube({ type: LT.MSG.STOP });
          await sendToYouTube({ type: LT.MSG.VS_CANCEL });
          const res = await sendToYouTube({ type: LT.MSG.QUERY_STATUS });
          if (res.ok && res.response) {
            lastStatus = res.response;
            postNative({ type: 'status', status: lastStatus, tabUrl: res.tabUrl });
          }
          break;
        }
        case 'translateText': {
          const res = await sendToYouTube({
            type: 'lt:mobile-translate-text',
            text: String(msg.text || ''),
          });
          postNative({ type: 'actionResult', action: 'translateText', ...res });
          break;
        }
        case 'setBgPlay': {
          const enabled = msg.enabled !== false;
          await api.storage.local.set({ ltMobileBgPlay: enabled }).catch(() => {});
          await broadcastYouTube({ type: 'lt:mobile-bg-play', enabled });
          break;
        }
        case 'queryStatus': {
          const res = await sendToYouTube({ type: LT.MSG.QUERY_STATUS });
          if (res.ok && res.response) {
            lastStatus = res.response;
            postNative({ type: 'status', status: lastStatus, tabUrl: res.tabUrl });
          } else {
            postNative({ type: 'actionResult', action: 'queryStatus', ...res });
          }
          break;
        }
        case 'diagnose': {
          const res = await sendToYouTube({
            type: LT.MSG.DIAGNOSE || 'lt:diagnose',
            payload: {
              probeCaptions: !!msg.probeCaptions,
              sampleCaption: !!msg.sampleCaption,
            },
          });
          if (msg.sampleCaption) {
            postNative({ type: 'sampleApplied', ...res });
          } else {
            postNative({ type: 'diagnoseResult', ...res });
          }
          break;
        }
        default:
          break;
      }
    });

    postNative({
      type: 'ready',
      version: api.runtime.getManifest().version,
      optionsUrl: api.runtime.getURL('src/ui/options.html'),
      popupUrl: api.runtime.getURL('src/ui/popup.html'),
      status: lastStatus,
    });
  }

  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === LT.MSG.STATUS && sender && sender.tab) {
      lastStatus = msg.payload || null;
      postNative({
        type: 'status',
        status: lastStatus,
        tabUrl: sender.tab.url || '',
      });
      return undefined;
    }
    if (msg && msg.type === 'lt:native-save-file') {
      const sent = postNative({
        type: 'saveFile',
        filename: String(msg.filename || 'liuyi-export.json'),
        mimeType: String(msg.mimeType || 'application/json'),
        content: String(msg.content || ''),
      });
      sendResponse({ ok: sent });
      return false;
    }
    return undefined;
  });

  connect();
})();
