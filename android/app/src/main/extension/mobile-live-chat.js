/**
 * 手机版 m.youtube.com 直播实时聊天室补全（仅打包进 Android 内置扩展，不影响桌面端）：
 * YouTube 移动网页版默认剥除了直播聊天室；检测到正在进行的直播时，在视频信息栏下方挂载官方
 * www.youtube.com/live_chat 子帧，自动匹配页面明暗主题并接入现有的 youtube-chat.js 弹幕翻译。
 */
(() => {
  if (typeof location === 'undefined' || location.hostname !== 'm.youtube.com') return;
  const LT = globalThis.LT;
  const api = globalThis.browser || globalThis.chrome;
  if (!LT?.YouTube || !api?.storage?.local) return;

  const STYLE_ID = 'lt-mobile-live-chat-style';
  const BOX_ID = 'lt-mobile-live-chat-box';

  let mountedVideoId = '';
  let lastMeta = null;
  let metaQueryPending = false;
  let collapsed = false;
  let chatTranslateOn = false;
  let lastThemeDark = true;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${BOX_ID} {
        margin: 8px 12px 14px;
        border-radius: 14px;
        overflow: hidden;
        border: 1px solid rgba(128, 138, 160, 0.22);
        background: #ffffff;
        color: #0f0f0f;
        font-family: Roboto, "Noto Sans SC", system-ui, sans-serif;
      }
      #${BOX_ID}[data-dark="true"] {
        background: #16181f;
        color: #f1f1f1;
        border-color: rgba(255, 255, 255, 0.11);
      }
      #${BOX_ID} .lt-mchat-head {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 40px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(128, 138, 160, 0.16);
      }
      #${BOX_ID}[data-collapsed="true"] .lt-mchat-head {
        border-bottom: 0;
      }
      #${BOX_ID} .lt-mchat-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #ef4444;
        flex: 0 0 7px;
      }
      #${BOX_ID} .lt-mchat-title {
        font-size: 13.5px;
        font-weight: 600;
        flex: 1;
        min-width: 0;
      }
      #${BOX_ID} .lt-mchat-btn {
        appearance: none;
        border: 1px solid rgba(128, 138, 160, 0.28);
        background: transparent;
        color: inherit;
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        padding: 6px 10px;
        border-radius: 999px;
        cursor: pointer;
      }
      #${BOX_ID} .lt-mchat-btn[data-active="true"] {
        background: rgba(59, 130, 246, 0.16);
        border-color: rgba(59, 130, 246, 0.55);
        color: #60a5fa;
      }
      #${BOX_ID}:not([data-dark="true"]) .lt-mchat-btn[data-active="true"] {
        color: #2563eb;
      }
      #${BOX_ID} .lt-mchat-frame {
        display: block;
        width: 100%;
        height: clamp(300px, calc(100svh - 365px), 440px);
        border: 0;
        background: transparent;
      }
      #${BOX_ID}[data-collapsed="true"] .lt-mchat-frame {
        display: none;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function isPageDark() {
    const html = document.documentElement;
    if (html.hasAttribute('dark') || html.getAttribute('darker-dark-theme') !== null) return true;
    const bg = globalThis.getComputedStyle?.(document.body || html)?.backgroundColor || '';
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (!m) return true;
    const lum = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
    return lum < 128;
  }

  function chatFrameUrl(videoId, dark) {
    return `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(videoId)}${dark ? '&dark_theme=1' : ''}`;
  }

  function findMountAnchor() {
    const metaSection =
      document.querySelector('ytm-slim-video-metadata-section-renderer') ||
      document.querySelector('ytm-item-section-renderer[section-identifier="slim-video-metadata-section"]');
    if (metaSection && metaSection.parentElement) {
      return { parent: metaSection.parentElement, before: metaSection.nextSibling };
    }
    const results =
      document.querySelector('ytm-single-column-watch-next-results-renderer') ||
      document.querySelector('.watch-below-the-player');
    if (results) {
      return { parent: results, before: results.firstChild };
    }
    return null;
  }

  function unmount() {
    mountedVideoId = '';
    document.getElementById(BOX_ID)?.remove();
  }

  function syncButtons(box) {
    if (!box) return;
    box.setAttribute('data-collapsed', String(collapsed));
    const transBtn = box.querySelector('.lt-mchat-trans');
    const foldBtn = box.querySelector('.lt-mchat-fold');
    if (transBtn) {
      transBtn.setAttribute('data-active', String(chatTranslateOn));
      transBtn.textContent = chatTranslateOn ? '✓ 译弹幕' : '译弹幕';
    }
    if (foldBtn) {
      foldBtn.textContent = collapsed ? '展开聊天' : '收起';
    }
  }

  function ensureFrame(box, videoId, dark) {
    let frame = box.querySelector('iframe.lt-mchat-frame');
    if (collapsed) {
      frame?.remove();
      return;
    }
    const wantSrc = chatFrameUrl(videoId, dark);
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'lt-mchat-frame';
      frame.setAttribute('allow', 'clipboard-write');
      frame.setAttribute('referrerpolicy', 'origin');
      frame.src = wantSrc;
      box.appendChild(frame);
    } else if (frame.dataset.videoId !== videoId || frame.dataset.dark !== String(dark)) {
      frame.src = wantSrc;
    }
    frame.dataset.videoId = videoId;
    frame.dataset.dark = String(dark);
  }

  function sync() {
    if (!LT.YouTube.isWatchPage()) {
      if (mountedVideoId) unmount();
      return;
    }
    // 若页面自身已存在原生 live_chat 子帧（例如切了桌面版），不重复挂载
    const nativeFrame = document.querySelector('iframe[src*="/live_chat"]:not(.lt-mchat-frame)');
    if (nativeFrame) {
      if (mountedVideoId) unmount();
      return;
    }

    const st = LT.debug?.status?.();
    const urlVid = LT.YouTube.videoIdFromUrl();
    const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);
    const metaMatchesUrl = !urlVid || (lastMeta && lastMeta.videoId === urlVid);
    const videoId = (validId(urlVid) && urlVid) || (metaMatchesUrl && validId(lastMeta?.videoId) ? lastMeta.videoId : '');
    if (!videoId && !metaQueryPending) {
      metaQueryPending = true;
      LT.YouTube.requestMeta?.(1500).then((m) => {
        metaQueryPending = false;
        if (m?.videoId) { lastMeta = m; sync(); }
      }).catch(() => { metaQueryPending = false; });
    }
    const isLive = !!((st && st.isLive) || (metaMatchesUrl && lastMeta?.isLive)) && !!videoId;
    if (!isLive) {
      if (mountedVideoId) unmount();
      return;
    }

    const anchor = findMountAnchor();
    if (!anchor) return;

    ensureStyle();
    const dark = isPageDark();
    let box = document.getElementById(BOX_ID);
    if (!box) {
      box = document.createElement('section');
      box.id = BOX_ID;
      box.setAttribute('aria-label', 'YouTube 实时聊天');

      const head = document.createElement('div');
      head.className = 'lt-mchat-head';
      const dot = document.createElement('span');
      dot.className = 'lt-mchat-dot';
      const title = document.createElement('span');
      title.className = 'lt-mchat-title';
      title.textContent = '实时聊天';

      const transBtn = document.createElement('button');
      transBtn.type = 'button';
      transBtn.className = 'lt-mchat-btn lt-mchat-trans';
      transBtn.addEventListener('click', async () => {
        const next = !chatTranslateOn;
        chatTranslateOn = next;
        syncButtons(box);
        try {
          await LT.Settings.save({ enableChatTranslation: next });
        } catch (_) {
          /* 存储异常时忽略 */
        }
      });

      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'lt-mchat-btn lt-mchat-fold';
      foldBtn.addEventListener('click', () => {
        collapsed = !collapsed;
        syncButtons(box);
        ensureFrame(box, mountedVideoId, lastThemeDark);
      });

      head.append(dot, title, transBtn, foldBtn);
      box.appendChild(head);
      anchor.parent.insertBefore(box, anchor.before);
    } else if (!box.isConnected) {
      // 只在节点脱离文档时重新插入，避免移动已挂载的 iframe 触发重载
      anchor.parent.insertBefore(box, anchor.before);
    }

    if (mountedVideoId !== videoId) {
      mountedVideoId = videoId;
    }
    lastThemeDark = dark;
    box.setAttribute('data-dark', String(dark));
    syncButtons(box);
    ensureFrame(box, videoId, dark);
  }

  LT.Settings.load().then((s) => {
    chatTranslateOn = !!s.enableChatTranslation;
    syncButtons(document.getElementById(BOX_ID));
  }).catch(() => {});

  api.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.settings?.newValue) {
      chatTranslateOn = !!changes.settings.newValue.enableChatTranslation;
      syncButtons(document.getElementById(BOX_ID));
    }
  });

  LT.YouTube.onMetaPush?.((meta) => {
    if (meta?.videoId) lastMeta = meta;
    setTimeout(sync, 80);
  });
  LT.YouTube.onNavigate?.(() => {
    lastMeta = null;
    unmount();
    setTimeout(sync, 300);
  });
  setInterval(sync, 1200);
})();
