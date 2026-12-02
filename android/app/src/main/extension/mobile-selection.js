/**
 * 手机触屏选词翻译与朗读入口（仅打包进 Android 内置扩展）。
 * 长按选中文字后在选区附近浮出轻量的「译 · 朗读」胶囊，点击拉起 LT.SelectionUI；
 * 同时响应原生菜单发来的剪贴板/选中词快速翻译指令。
 */
(() => {
  const LT = globalThis.LT;
  if (!LT?.SelectionUI || !LT?.Selection) return;

  let chipHost = null;
  let chipButton = null;
  let currentText = '';
  let timer = null;

  function ensureChip() {
    if (chipHost && chipHost.isConnected) return;
    chipHost = document.createElement('div');
    chipHost.id = 'liuyi-mobile-selection-chip';
    chipHost.style.cssText = 'position:fixed;z-index:2147483646;display:none;';
    const shadow = chipHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      button {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 999px;
        background: #1f2430;
        color: #f4f6fa;
        font: 600 13px/1 system-ui, sans-serif;
        padding: 8px 14px;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        touch-action: manipulation;
      }
      button:active { transform: scale(0.96); background: #2c3548; }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #64b5f6; }
    `;
    chipButton = document.createElement('button');
    chipButton.type = 'button';
    const dot = document.createElement('span');
    dot.className = 'dot';
    chipButton.append(dot, document.createTextNode('流译 · 朗读'));
    chipButton.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    chipButton.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = currentText;
      hideChip();
      if (text) LT.SelectionUI.open({ text }).catch(() => {});
    });
    shadow.append(style, chipButton);
    (document.fullscreenElement || document.documentElement).appendChild(chipHost);
  }

  function hideChip() {
    currentText = '';
    if (chipHost) chipHost.style.display = 'none';
  }

  function isEditable(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    if (el.closest?.('#liuyi-selection-panel, #liuyi-mobile-selection-chip')) return true;
    return !!el.closest?.('input, textarea, [contenteditable="true"]');
  }

  function updateFromSelection() {
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      hideChip();
      return;
    }
    if (isEditable(sel.anchorNode) || document.getElementById('liuyi-selection-panel')) {
      hideChip();
      return;
    }
    const raw = String(sel.toString() || '').trim();
    if (raw.length < 2 || raw.length > 2000) {
      hideChip();
      return;
    }
    let rect;
    try {
      rect = sel.getRangeAt(0).getBoundingClientRect();
    } catch (_) {
      hideChip();
      return;
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideChip();
      return;
    }
    currentText = raw;
    ensureChip();
    chipHost.style.display = 'block';
    const chipRect = chipButton.getBoundingClientRect();
    const w = chipRect.width || 108;
    const h = chipRect.height || 34;
    const left = Math.max(10, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - 10));
    let top = rect.bottom + 10;
    if (top + h > innerHeight - 12) top = Math.max(12, rect.top - h - 10);
    chipHost.style.left = `${Math.round(left)}px`;
    chipHost.style.top = `${Math.round(top)}px`;
  }

  function scheduleUpdate() {
    clearTimeout(timer);
    timer = setTimeout(updateFromSelection, 260);
  }

  document.addEventListener('selectionchange', scheduleUpdate, { passive: true });
  window.addEventListener('scroll', hideChip, { passive: true, capture: true });
  window.addEventListener('yt-navigate-start', hideChip);
  document.addEventListener('state-navigateend', hideChip);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'lt:mobile-translate-text') return undefined;
    const picked = String(msg.text || window.getSelection?.()?.toString?.() || '').trim()
      || String(document.querySelector('h1, .slim-video-information-title')?.textContent || document.title || '').replace(/\s*-\s*YouTube$/i, '').trim();
    hideChip();
    if (!picked) {
      sendResponse({ ok: false, error: '没有可翻译的选中文字或剪贴板内容' });
      return false;
    }
    LT.SelectionUI.open({ text: picked }).then(
      () => sendResponse({ ok: true, text: picked.slice(0, 60) }),
      (err) => sendResponse({ ok: false, error: String(err?.message || err) })
    );
    return true;
  });
})();
