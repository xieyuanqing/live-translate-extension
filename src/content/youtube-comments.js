/** YouTube 评论翻译：默认随滚动自动翻译可见内容，也支持单条/当前可见手动触发、并发队列与取消。 */
(() => {
  const LT = globalThis.LT;
  const T = LT.YouTubeText;
  const COMMENT_TIMEOUT_MS = 60000;
  const AUTO_DELAY_MS = 260;
  const commentBox = () => document.querySelector('#comments')
    || document.querySelector('ytm-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"] .engagement-panel-content')
    || document.querySelector('ytm-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]')
    || document.querySelector('ytm-comment-section-renderer')
    || document.querySelector('ytm-item-section-renderer[section-identifier="comment-item-section"]');
  const sources = () => {
    const desktop = [...document.querySelectorAll('#comments #content-text')];
    if (desktop.length) return desktop.filter(node => !node.closest('.lt-yt-text'));
    const mobileSelectors = [
      'ytm-comment-renderer p.YtmCommentRendererText',
      'ytm-comment-renderer .YtmCommentRendererText',
      'ytm-comment-view-model .comment-text',
      'ytm-comment-view-model .comment-content',
      'ytm-comment-view-model .ytm-comment-text',
      'ytm-comment-view-model ytm-expandable-text-renderer',
      'comment-view-model #content-text',
      'comment-view-model .comment-text',
      'ytm-comment-renderer .comment-text',
      'ytm-comment-renderer .comment-content',
      'ytm-comment-thread-renderer .comment-text',
    ];
    const seen = new Set();
    const raw = [];
    for (const sel of mobileSelectors) {
      for (const node of document.querySelectorAll(sel)) {
        if (seen.has(node) || node.closest('.lt-yt-text')) continue;
        seen.add(node);
        raw.push(node);
      }
    }
    // 兜底：新版手机评论组件若改类名，按评论卡片内非头部/非操作区的富文本正文节点定位
    if (!raw.length) {
      const box = commentBox();
      const cards = box ? [...box.querySelectorAll('ytm-comment-view-model, comment-view-model, ytm-comment-renderer, ytm-comment-thread-renderer')] : [];
      for (const card of cards) {
        const bodies = [...card.querySelectorAll('.yt-core-attributed-string, .ytAttributedStringHost')].filter((el) => {
          if (seen.has(el) || el.closest('.lt-yt-text, .YtmCommentRendererHeader, .YtmCommentRendererTitle, .YtmCommentRendererActions, [class*="header"], [class*="Header"], [class*="author"], [class*="metadata"], [class*="toolbar"], [class*="action"], [class*="Action"], [class*="replies"], ytm-comment-action-buttons-renderer, comment-engagement-bar')) {
            return false;
          }
          const txt = currentText(el);
          return txt.length > 0 && !/^@\S+$/.test(txt) && !/^\d[\d.,KMB]*$/.test(txt);
        });
        const best = bodies[0];
        if (best) {
          seen.add(best);
          raw.push(best);
        }
      }
    }
    // 同一评论的嵌套选择器去重，保留更贴近正文文字的那一层
    return raw.filter(node => !raw.some(other => other !== node && node.contains(other)));
  };
  let settings = LT.DEFAULTS;
  let settingsRevision = 0;
  let signature = '';
  let generation = 0;
  let videoId = '';
  let scanTimer = null;
  let autoTimer = null;
  let toolbar = null;
  let activeWorkers = 0;
  let consecutiveErrors = 0;
  let autoPaused = false;
  let error = '';
  let chat = null;
  let chatQueryAt = 0;
  const entries = new Map();
  const cache = new Map();
  const queue = [];
  const controllers = new Set();

  const make = (tag, text = '') => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  const active = () => settings.enableCommentTranslation && LT.YouTube.isWatchPage();
  const autoEnabled = () => active() && settings.autoTranslateComments !== false;
  const isCurrent = run => run === generation && videoId === LT.YouTube.videoIdFromUrl();
  const currentText = node => T.readText(node);
  const safeError = (err, snapshot = settings) => String(LT.LiveLog.safe(err?.message || '评论翻译失败', LT.LiveLog.secretsFrom(snapshot), 400));
  const pending = () => [...entries.values()].filter(entry => entry.pending).length;
  const isBusy = () => activeWorkers > 0 || pending() > 0;

  function status() {
    return {
      comments: {
        enabled: settings.enableCommentTranslation,
        auto: settings.autoTranslateComments !== false,
        busy: isBusy(),
        pending: pending(),
        translated: [...entries.values()].filter(entry => entry.translated).length,
        error,
      },
      chat,
    };
  }

  function refreshToolbar() {
    if (!toolbar) return;
    const busy = isBusy();
    toolbar.visible.disabled = !active();
    toolbar.visible.textContent = error && autoPaused ? '重试当前可见评论' : '翻译当前可见评论';
    toolbar.cancel.disabled = !busy;
    toolbar.cancel.hidden = !busy;
    const count = pending();
    toolbar.state.textContent = error
      || (count ? `正在翻译 ${count} 条…` : (autoEnabled() ? '滚动至评论即可自动翻译' : ''));
  }

  function reset({ remove = false, markStopped = false } = {}) {
    generation++;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    clearTimeout(autoTimer);
    autoTimer = null;
    queue.length = 0;
    activeWorkers = 0;
    consecutiveErrors = 0;
    if (!markStopped) autoPaused = false;
    error = '';
    for (const entry of entries.values()) {
      if (markStopped && entry.pending) entry.stopped = true;
      entry.pending = false;
      if (!markStopped) { entry.failed = false; entry.stopped = false; }
      entry.button.disabled = false;
      entry.button.textContent = entry.translated ? '重新翻译' : (entry.failed ? '重试' : '翻译');
      entry.state.textContent = '';
      if (remove) entry.host.remove();
    }
    if (remove) {
      entries.clear();
      toolbar?.host.remove();
      toolbar = null;
    }
    refreshToolbar();
  }

  function mountEntry(source) {
    const original = currentText(source);
    if (!original || !T.hasWords(T.readText(source, { includeImages: false }))) return null;
    let entry = entries.get(source);
    if (entry && entry.original === original && entry.host.isConnected) {
      T.applySourceColor(entry.host, source);
      return entry;
    }
    if (entry) {
      entry.pending = false;
      entry.host.remove();
    }
    const host = make('div');
    host.className = 'lt-yt-text lt-yt-comment';
    T.applySourceColor(host, source);
    const actions = make('div');
    actions.className = 'lt-yt-text-actions';
    const button = make('button', '翻译');
    button.type = 'button';
    const toggle = make('button', '收起译文');
    toggle.type = 'button';
    toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'true');
    const state = make('span');
    state.setAttribute('role', 'status');
    const translated = make('span');
    translated.className = 'lt-yt-text-result notranslate';
    translated.hidden = true;
    actions.append(button, toggle, state);
    host.append(translated, actions);
    // YouTube 会限制 #expander 或手机折叠容器的高度；新版手机评论 ytm-comment-renderer 为横向 flex 且正文在 button 内，译文插在卡片下方。
    const anchor = source.closest('ytd-text-inline-expander, ytd-expander, #expander, ytm-comment-renderer, ytm-expandable-video-description-body-renderer, .comment-expandable-metadata, .comment-text, .comment-content') || source;
    anchor.after(host);
    entry = {
      source, host, button, toggle, state, result: translated, original,
      pending: false, failed: false, stopped: false, translated: '',
    };
    entries.set(source, entry);
    button.addEventListener('click', () => enqueue([entry], { force: !!entry.translated, manual: true }));
    toggle.addEventListener('click', () => {
      translated.hidden = !translated.hidden;
      toggle.textContent = translated.hidden ? '显示译文' : '收起译文';
      toggle.setAttribute('aria-expanded', String(!translated.hidden));
    });
    return entry;
  }

  function scan() {
    scanTimer = null;
    if (!active()) return;
    const box = commentBox();
    if (!box) return;
    if (!toolbar?.host.isConnected) {
      const host = make('div');
      host.className = 'lt-yt-text lt-yt-comment-toolbar';
      const visible = make('button', '翻译当前可见评论');
      const cancel = make('button', '停止评论翻译');
      const state = make('span');
      visible.type = cancel.type = 'button';
      state.setAttribute('role', 'status');
      host.append(visible, cancel, state);
      box.prepend(host);
      toolbar = { host, visible, cancel, state };
      visible.addEventListener('click', () => translateVisible());
      cancel.addEventListener('click', () => reset({ markStopped: true }));
    }
    for (const [source, entry] of entries) {
      if (!source.isConnected) {
        entry.pending = false;
        entry.host.remove();
        entries.delete(source);
      }
    }
    for (const source of sources()) mountEntry(source);
    refreshToolbar();
    if (autoEnabled() && !autoPaused) scheduleAuto();
  }

  function scheduleScan() {
    if (active() && !scanTimer) scanTimer = setTimeout(scan, 150);
  }

  // 滚动时重置等待窗口，避免飞快拖动滚动条把途中掠过的几十条评论全部发去请求。
  function scheduleAuto() {
    if (!autoEnabled() || autoPaused) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(autoTranslateVisible, AUTO_DELAY_MS);
  }

  function autoTranslateVisible() {
    autoTimer = null;
    if (!autoEnabled() || autoPaused) return;
    const box = commentBox();
    if (!box) return;
    const selected = sources().filter(T.visible).map(mountEntry).filter(Boolean);
    if (selected.length) enqueue(selected, { manual: false });
  }

  function translateVisible() {
    if (!active()) return { ok: false, error: '请先开启评论翻译' };
    clearTimeout(autoTimer);
    autoTimer = null;
    autoPaused = false;
    consecutiveErrors = 0;
    scan();
    const selected = sources().filter(T.visible).map(mountEntry).filter(Boolean);
    enqueue(selected, { manual: true });
    return { ok: true, count: selected.length };
  }

  function enqueue(selected, { force = false, manual = false } = {}) {
    if (!active()) return;
    if (manual) {
      autoPaused = false;
      consecutiveErrors = 0;
      error = '';
    }
    const snapshot = LT.Settings.normalize(JSON.parse(JSON.stringify(settings)));
    let added = 0;
    for (const entry of selected) {
      if (entry.pending || (!force && entry.translated) || !entry.source.isConnected) continue;
      if (!manual && (entry.failed || entry.stopped)) continue;
      if (entry.original.length > 6000) {
        if (manual) entry.state.textContent = '单条评论超过 6000 字，暂不支持整条翻译';
        continue;
      }
      entry.pending = true;
      entry.failed = false;
      entry.stopped = false;
      entry.button.disabled = true;
      entry.state.textContent = '等待翻译…';
      queue.push({ entry, snapshot, force, generation });
      added++;
    }
    refreshToolbar();
    if (added || queue.length) pump();
  }

  function parentText(entry) {
    const thread = entry.source.closest('ytd-comment-thread-renderer, ytm-comment-thread-renderer');
    const first = thread?.querySelector('#content-text')
      || thread?.querySelector('ytm-comment-renderer p.YtmCommentRendererText')
      || thread?.querySelector('ytm-comment-view-model .comment-content .yt-core-attributed-string')
      || thread?.querySelector('.comment-text')
      || thread?.querySelector('.comment-content');
    return first && first !== entry.source ? currentText(first).slice(0, 3000) : '';
  }

  function waitAbortable(ms, signal) {
    return new Promise(resolve => {
      if (signal?.aborted) { resolve(); return; }
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  function maxWorkers() {
    try {
      const provider = LT.Settings.provider(settings, settings.commentProviderId);
      return Math.min(3, Math.max(1, Number(provider?.concurrency) || 2));
    } catch (_) {
      return 1;
    }
  }

  function pump() {
    if (!active() || !queue.length) return;
    const limit = maxWorkers();
    while (activeWorkers < limit && queue.length) {
      runWorker();
    }
  }

  async function runWorker() {
    activeWorkers++;
    const run = generation;
    try {
      while (queue.length && isCurrent(run) && active()) {
        const batch = [];
        let chars = 0;
        while (queue.length && batch.length < 8 && (chars < 6000 || !batch.length)) {
          if (batch.length && chars + queue[0].entry.original.length > 6000) break;
          const job = queue.shift();
          if (job.generation !== run || !job.entry.source.isConnected || entries.get(job.entry.source) !== job.entry) {
            job.entry.pending = false;
            job.entry.button.disabled = false;
            continue;
          }
          batch.push(job);
          chars += job.entry.original.length;
        }
        if (!batch.length) continue;
        const snapshot = batch[0].snapshot;
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const config = LT.TextModel.resolve(snapshot, snapshot.commentProviderId, snapshot.commentModel);
          if (!LT.TextModel.hasCredentials(config) || !config.model) {
            throw Object.assign(new Error('请在「API 与模型」为评论翻译选择接口，并填写凭据与模型名'), { fatal: true });
          }
          const meta = snapshot.useMetadata ? await LT.YouTube.requestMeta() : null;
          if (!isCurrent(run) || controller.signal.aborted) return;
          const review = LT.LiveContext.currentReview?.();
          const phrases = review && review.videoId === videoId && !review.stale && review.targetLang === snapshot.targetLang
            ? review.generated?.phrases || {} : {};
          const system = T.commentPrompt(snapshot, snapshot.useMetadata ? LT.Prompt.formatMetadata(meta, snapshot.metadataLimit) : '', phrases);
          const todo = [];
          for (const job of batch) {
            job.key = JSON.stringify([config.id, config.apiType, config.baseUrl, config.model, system, job.entry.original, parentText(job.entry)]);
            if (!job.force && cache.has(job.key)) apply(job, cache.get(job.key), run);
            else todo.push(job);
          }
          if (todo.length) {
            const input = todo.map((job, i) => ({ id: i + 1, text: job.entry.original, parent: parentText(job.entry) }));
            for (const job of todo) job.entry.state.textContent = '翻译中…';
            let translated;
            for (let attempt = 0; ; attempt++) {
              try {
                const out = await LT.TextModel.translate({
                  config, system, user: JSON.stringify(input),
                  signal: controller.signal, timeoutMs: COMMENT_TIMEOUT_MS,
                });
                if (!isCurrent(run) || controller.signal.aborted) return;
                translated = T.parseComments(out.text, input);
                break;
              } catch (err) {
                if (attempt >= 1 || !isCurrent(run) || controller.signal.aborted || err?.fatal) throw err;
                const retryable = err?.retryable || err?.name === 'TimeoutError' || err instanceof TypeError ||
                  err?.status === 429 || (err?.status >= 500 && err?.status < 600) || /JSON|遗漏|不完整/.test(err?.message || '');
                if (!retryable) throw err;
                const waitMs = Math.min(5000, Math.max(1000, Number(err?.retryAfterMs) || 1200));
                await waitAbortable(waitMs, controller.signal);
                if (!isCurrent(run) || controller.signal.aborted) return;
              }
            }
            for (let i = 0; i < todo.length; i++) {
              const text = translated.get(i + 1);
              T.remember(cache, todo[i].key, text);
              apply(todo[i], text, run);
            }
            consecutiveErrors = 0;
            error = '';
          }
        } catch (err) {
          if (!isCurrent(run) || controller.signal.aborted) return;
          error = safeError(err, snapshot);
          consecutiveErrors++;
          for (const job of batch) {
            job.entry.failed = true;
            if (!job.entry.source.isConnected) continue;
            job.entry.state.textContent = error;
            job.entry.button.textContent = '重试';
          }
          // 致命配置错误或连续报错时暂停自动扫描并清空积压，避免滚动时无休止重试消耗额度。
          if (err?.fatal || consecutiveErrors >= 2) {
            autoPaused = true;
            for (const job of queue.splice(0)) {
              job.entry.pending = false;
              job.entry.failed = true;
              job.entry.button.disabled = false;
              if (job.entry.source.isConnected) job.entry.state.textContent = '已暂停，请解决接口问题后重试';
            }
          }
        } finally {
          controllers.delete(controller);
          if (run === generation) {
            for (const job of batch) { job.entry.pending = false; job.entry.button.disabled = false; }
          }
          refreshToolbar();
        }
      }
    } finally {
      if (run === generation) { activeWorkers = Math.max(0, activeWorkers - 1); refreshToolbar(); }
    }
  }

  function apply(job, translated, run) {
    const entry = job.entry;
    if (!isCurrent(run) || entries.get(entry.source) !== entry || !entry.host.isConnected ||
        !entry.source.isConnected || currentText(entry.source) !== entry.original) return;
    entry.translated = translated;
    entry.failed = false;
    entry.stopped = false;
    T.showResult(entry.result, entry.source, translated, job.snapshot.targetLang);
    T.applyResultStyle(entry.result, settings, 'comment');
    entry.toggle.hidden = false;
    entry.toggle.textContent = '收起译文';
    entry.toggle.setAttribute('aria-expanded', 'true');
    entry.state.textContent = '';
    entry.button.textContent = '重新翻译';
  }

  async function loadSettings() {
    const revision = ++settingsRevision;
    const next = await LT.Settings.load();
    if (revision !== settingsRevision) return;
    const provider = LT.Settings.provider(next, next.commentProviderId);
    // 复用的多个直播 Key 在请求时随机选；比较完整列表，避免每次读取都误判设置变化。
    const reusedKeys = provider.apiType === 'gemini' && !provider.apiKey ? LT.Settings.keyList(next) : [];
    const nextSignature = JSON.stringify([next.enableCommentTranslation, next.sourceLang, next.targetLang,
      provider, next.commentModel, reusedKeys, next.manualContext, next.useMetadata, next.metadataLimit]);
    const turnedOnAuto = !settings.autoTranslateComments && next.autoTranslateComments;
    if (settings.enableChatTranslation !== next.enableChatTranslation) { chat = null; chatQueryAt = 0; }
    settings = next;
    if (!next.autoTranslateComments) { clearTimeout(autoTimer); autoTimer = null; }
    if (signature !== nextSignature) { signature = nextSignature; reset({ remove: true }); }
    else if (turnedOnAuto) { autoPaused = false; consecutiveErrors = 0; }
    for (const entry of entries.values()) T.applyResultStyle(entry.result, settings, 'comment');
    refreshToolbar();
    scheduleScan();
  }

  function navigate() {
    const nextId = LT.YouTube.videoIdFromUrl();
    if (nextId === videoId) return;
    videoId = nextId;
    chat = null;
    chatQueryAt = 0;
    reset({ remove: true });
    cache.clear();
    scheduleScan();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === LT.MSG.QUERY_TEXT_STATUS) {
      if (settings.enableChatTranslation && (!chat || chat.phase === 'off') && Date.now() - chatQueryAt > 5000) {
        chatQueryAt = Date.now();
        chrome.runtime.sendMessage({ type: LT.MSG.QUERY_CHAT_STATUS }).catch(() => {});
      }
      reply(status());
      return;
    }
    if (msg?.type === LT.MSG.TRANSLATE_VISIBLE_COMMENTS) {
      loadSettings().then(() => reply(translateVisible()), err => reply({ ok: false, error: safeError(err) }));
      return true;
    }
    if (msg?.type === LT.MSG.CANCEL_COMMENT_TRANSLATION) { reset({ markStopped: true }); reply({ ok: true }); return; }
    if (msg?.type === LT.MSG.CHAT_STATUS && (!msg.payload?.videoId || msg.payload.videoId === videoId)) chat = msg.payload;
  });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.settings) loadSettings().catch(() => {}); });
  const observer = new MutationObserver(records => { if (records.some(record => !T.ownMutation(record))) scheduleScan(); });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  // YouTube 深浅色切换只改 html 属性，不一定重绘评论正文；重采样字色，不重新翻译。
  const themeObserver = new MutationObserver(scheduleScan);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark', 'class', 'style'] });
  window.addEventListener('scroll', scheduleAuto, { passive: true });
  document.addEventListener?.('scroll', scheduleAuto, { passive: true, capture: true });
  window.addEventListener('resize', scheduleAuto, { passive: true });
  LT.YouTube.onNavigate(navigate);
  videoId = LT.YouTube.videoIdFromUrl();
  loadSettings().catch(() => {});
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    themeObserver.disconnect();
    document.removeEventListener?.('scroll', scheduleAuto, { capture: true });
    clearTimeout(scanTimer);
    clearTimeout(autoTimer);
    reset();
  });
})();
