/**
 * 字幕层：注入 #movie_player 内部。
 * 因为是播放器的子元素，全屏 / 剧场 / 迷你播放器都会自动跟随，不需要单独适配。
 * （画中画例外：PiP 里显示不了 DOM，这是浏览器限制。）
 *
 * 外观全部通过 CSS 变量下发（字号、颜色、字体、字重、原文比例），设置页的预览用同一个类
 * 挂到一个假播放器容器上，所以预览和真实播放器走的是同一条渲染路径。
 * 显示模式（双语 / 仅译文 / 仅原文）只在 render 里过滤，不影响上游是否翻译。
 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  const MIN_HOLD_MS = 1600; // 已确认字幕至少停留时长，避免连发短句 0.x 秒一闪而过
  const MERGE_WINDOW_MS = 1400; // 短时间内紧接到达的碎句合并到同一行
  const MERGE_SHORT_CHARS = 8; // 任一侧不超过此字数时允许同行续接
  const MERGE_MAX_CHARS = 28; // 同行合并后的总字数上限

  class CaptionLayer {
    constructor() {
      this.player = null;
      this.root = null;
      this.status = null;
      this.statusText = null;
      this.lines = [];
      this.lineTimes = [];
      this.current = '';
      this.source = '';
      this.settings = LT.DEFAULTS;
      this.resizeObserver = null;
      this.classObserver = null;
      this.overlayObserver = null;
      this.statusTimer = null;
      this.holdTimer = null;
    }

    get mounted() {
      return !!(this.root && this.root.isConnected);
    }

    mount(player) {
      if (this.mounted && this.player === player) return;
      this.unmount();
      this.player = player;
      if (globalThis.getComputedStyle?.(player)?.position === 'static' && player.style) {
        player.style.position = 'relative';
      }

      const isMobile = typeof location !== 'undefined' && location.hostname === 'm.youtube.com';
      this.root = document.createElement('div');
      this.root.className = isMobile ? 'lt-caption-layer lt-mobile' : 'lt-caption-layer';

      this.status = document.createElement('div');
      this.status.className = isMobile ? 'lt-status lt-mobile lt-hidden' : 'lt-status lt-hidden';
      const dot = document.createElement('span');
      dot.className = 'lt-dot';
      this.statusText = document.createElement('span');
      this.status.append(dot, this.statusText);

      player.appendChild(this.root);
      player.appendChild(this.status);

      this.applySettings(this.settings);
      this.#watchPlayer();
      this.render();
    }

    unmount() {
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this.classObserver) this.classObserver.disconnect();
      if (this.overlayObserver) this.overlayObserver.disconnect();
      this.resizeObserver = null;
      this.classObserver = null;
      this.overlayObserver = null;
      clearTimeout(this.statusTimer);
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
      if (this.root) this.root.remove();
      if (this.status) this.status.remove();
      this.root = null;
      this.status = null;
      this.statusText = null;
      this.player = null;
    }

    applySettings(settings) {
      this.settings = settings;
      if (!this.root) return;
      const style = this.root.style;
      style.setProperty('--lt-bottom', `${settings.captionBottom}%`);
      style.setProperty('--lt-bg-opacity', String(settings.captionOpacity / 100));
      const font = (LT.CAPTION_FONTS || []).find((f) => f.code === settings.captionFont) || (LT.CAPTION_FONTS || [])[0];
      if (font) style.setProperty('--lt-font-family', font.family);
      if (settings.captionWeight) style.setProperty('--lt-weight', String(settings.captionWeight));
      if (settings.captionColor) style.setProperty('--lt-color', settings.captionColor);
      if (settings.captionSourceColor) style.setProperty('--lt-source-color', settings.captionSourceColor);
      if (settings.captionSourceScale) style.setProperty('--lt-source-scale', `${settings.captionSourceScale}em`);
      this.#scaleFont();
      this.#trimLines(true);
      this.render();
    }

    clear() {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
      this.lines = [];
      this.lineTimes = [];
      this.current = '';
      this.source = '';
      this.render();
    }

    pushCommitted(sentences) {
      if (!sentences || sentences.length === 0) return;
      const now = Date.now();
      for (const raw of sentences) {
        const text = String(raw || '').trim();
        if (!text) continue;
        const lastIdx = this.lines.length - 1;
        if (lastIdx >= 0) {
          const prev = this.lines[lastIdx];
          const age = now - (this.lineTimes[lastIdx] || 0);
          const canMerge = age <= MERGE_WINDOW_MS &&
            (prev.length <= MERGE_SHORT_CHARS || text.length <= MERGE_SHORT_CHARS) &&
            prev.length + text.length <= MERGE_MAX_CHARS;
          if (canMerge) {
            const sep = /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(text) ? ' ' : '';
            this.lines[lastIdx] = prev + sep + text;
            this.lineTimes[lastIdx] = now;
            continue;
          }
        }
        this.lines.push(text);
        this.lineTimes.push(now);
      }
      this.#trimLines(false);
    }

    patchLastCommitted(suffix) {
      if (!suffix || this.lines.length === 0) return;
      this.lines[this.lines.length - 1] += suffix;
    }

    setCurrent(text) {
      this.current = text || '';
    }

    setSource(text) {
      this.source = text || '';
    }

    setVisible(visible) {
      if (this.root) this.root.classList.toggle('lt-hidden', !visible);
    }

    /** 整片字幕模式：只显示当前时间对应的一条（可带原文），不走「确认行 + 当前行」的滚动模型。 */
    showTimed(text, source) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
      this.lines = text ? [text] : [];
      this.lineTimes = text ? [Date.now()] : [];
      this.current = '';
      this.source = source || '';
      this.render();
    }

    /**
     * @param {string} text 提示文字，空串表示隐藏
     * @param {'ok'|'warn'|'err'} kind
     * @param {boolean} autoHide ok 状态几秒后自动淡出
     */
    setStatus(text, kind, autoHide) {
      if (!this.status) return;
      clearTimeout(this.statusTimer);
      if (!text) {
        this.status.classList.add('lt-hidden');
        return;
      }
      this.statusText.textContent = text;
      this.status.classList.remove('lt-hidden', 'lt-ok', 'lt-warn', 'lt-err');
      this.status.classList.add(`lt-${kind || 'warn'}`);
      if (autoHide) {
        this.statusTimer = setTimeout(() => {
          if (this.status) this.status.classList.add('lt-hidden');
        }, 2500);
      }
    }

    render() {
      if (!this.root) return;
      const mode = this.settings.captionDisplayMode || 'translationOnly';
      const translation = [];
      if (mode !== 'originalOnly') {
        const total = this.lines.length;
        this.lines.forEach((text, i) => {
          const el = document.createElement('div');
          // 最后一行最亮，往上逐渐变淡，视线自然落在最新一句
          el.className = i === total - 1 ? 'lt-line' : 'lt-line lt-line--dim';
          el.textContent = text;
          translation.push(el);
        });
        if (this.current) {
          const el = document.createElement('div');
          el.className = 'lt-line lt-line--current';
          el.textContent = this.current;
          translation.push(el);
        }
      }
      let source = null;
      if (mode !== 'translationOnly' && this.source) {
        source = document.createElement('div');
        source.className = 'lt-line lt-line--source';
        source.textContent = this.source;
      }
      // 译文在上：先译文再原文；译文在下：先原文再译文
      const frag = document.createDocumentFragment();
      const above = this.settings.captionTranslationPosition !== 'below';
      if (source && !above) frag.appendChild(source);
      for (const el of translation) frag.appendChild(el);
      if (source && above) frag.appendChild(source);
      this.root.replaceChildren(frag);
    }

    #trimLines(immediate = false) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
      const max = Math.max(1, Number(this.settings.captionLines) || 2);
      if (this.lines.length <= max) return;
      if (immediate) {
        const drop = this.lines.length - max;
        this.lines.splice(0, drop);
        this.lineTimes.splice(0, drop);
        return;
      }
      // 最多额外暂留 1 行尚未看清的新近字幕，超出硬上限的部分立即淘汰
      const hardMax = max + 1;
      if (this.lines.length > hardMax) {
        const drop = this.lines.length - hardMax;
        this.lines.splice(0, drop);
        this.lineTimes.splice(0, drop);
      }
      const now = Date.now();
      while (this.lines.length > max && now - (this.lineTimes[0] || 0) >= MIN_HOLD_MS) {
        this.lines.shift();
        this.lineTimes.shift();
      }
      if (this.lines.length > max) {
        const remain = Math.max(50, MIN_HOLD_MS - (now - (this.lineTimes[0] || now)));
        this.holdTimer = setTimeout(() => {
          this.holdTimer = null;
          this.#trimLines(false);
          this.render();
        }, remain);
      }
    }

    /** 字号跟播放器宽度走，全屏时自动变大；手机版竖屏/横屏使用更适合小屏阅读的比例。 */
    #scaleFont() {
      if (!this.root || !this.player) return;
      const w = this.player.clientWidth || 640;
      const isMobile = typeof location !== 'undefined' && location.hostname === 'm.youtube.com';
      let basePx;
      if (isMobile) {
        const portrait = w < 600;
        this.root.classList.toggle('lt-mobile-portrait', portrait);
        basePx = portrait ? Math.min(20, Math.max(14.5, w * 0.036)) : Math.min(44, Math.max(18, w * 0.026));
      } else {
        basePx = Math.min(46, Math.max(13, w * 0.0225));
      }
      const px = basePx * this.settings.captionScale;
      this.root.style.setProperty('--lt-font', `${px.toFixed(1)}px`);
    }

    #watchPlayer() {
      this.resizeObserver = new ResizeObserver(() => this.#scaleFont());
      this.resizeObserver.observe(this.player);

      const isMobile = typeof location !== 'undefined' && location.hostname === 'm.youtube.com';
      // 播放器隐藏控制条时会带上 ytp-autohide；手机版 m.youtube.com 改为跟随 #player-control-overlay.fadein 避让进度条
      const sync = () => {
        if (isMobile) {
          const overlay = document.getElementById('player-control-overlay');
          const mobileBarShown = !!(overlay && overlay.classList.contains('fadein'));
          const hasDesktopBar = !!this.player.querySelector?.('.ytp-chrome-bottom');
          const visible = mobileBarShown || (hasDesktopBar && !this.player.classList.contains('ytp-autohide'));
          this.root.classList.toggle('lt-controls-visible', visible);
          return;
        }
        const hidden = this.player.classList.contains('ytp-autohide');
        this.root.classList.toggle('lt-controls-visible', !hidden);
      };
      this.classObserver = new MutationObserver(sync);
      this.classObserver.observe(this.player, {
        attributes: true,
        attributeFilter: ['class'],
      });
      if (isMobile) {
        const overlay = document.getElementById('player-control-overlay');
        if (overlay) {
          this.overlayObserver = new MutationObserver(sync);
          this.overlayObserver.observe(overlay, { attributes: true, attributeFilter: ['class'] });
        }
      }
      sync();
    }
  }

  LT.CaptionLayer = CaptionLayer;
})();
