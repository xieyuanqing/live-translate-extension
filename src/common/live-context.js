/** 开播前按直播引擎（Gemini 自然语言背景 / 千问口语词表）整理本场线索；失败就回落基础配置。 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  const providerOf = (settings) => (settings?.liveProvider === 'qwen' ? 'qwen' : 'gemini');

  function clean(value, max) {
    return String(value || '')
      .replace(/[<>\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);
  }

  function cleanParagraph(value, max) {
    return String(value || '')
      .replace(/^```[a-zA-Z0-9_-]*\s*/, '')
      .replace(/\s*```$/, '')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\r?\n\s*\r?\n+/g, '\n')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, max);
  }

  function extractJson(raw) {
    const candidates = [];
    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
    let m;
    while ((m = fenceRe.exec(raw))) {
      const inner = m[1];
      const a = inner.indexOf('{');
      const b = inner.lastIndexOf('}');
      if (a >= 0 && b > a) candidates.push(inner.slice(a, b + 1));
    }
    const first = raw.indexOf('{');
    const last = raw.lastIndexOf('}');
    if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
    if (!candidates.length) throw new Error('文字模型没有返回 JSON 词表');
    let lastErr;
    for (const slice of candidates) {
      try {
        return JSON.parse(slice);
      } catch (err) {
        try {
          return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1'));
        } catch (_) {
          lastErr = err;
        }
      }
    }
    throw lastErr;
  }

  function parseJsonContext(raw) {
    const value = extractJson(raw);
    const background = clean(value && value.background, 420);
    const phrases = {};
    const rawTerms = value && (value.terms ?? value.phrases);
    const entries = Array.isArray(rawTerms)
      ? rawTerms
      : rawTerms && typeof rawTerms === 'object'
        ? Object.entries(rawTerms).map(([source, target]) => ({ source, target }))
        : [];
    for (const item of entries.slice(0, 20)) {
      const source = clean(item && item.source, 32);
      const target = clean(item && item.target, 32);
      if (!source || !target || source.length < 2 || /[。！？.!?]/.test(source)) continue;
      if (Object.keys(phrases).length >= 12) break;
      phrases[source] = target;
    }
    if (!background && !Object.keys(phrases).length) throw new Error('文字模型没有整理出可用线索');
    return { background, phrases };
  }

  function parse(text, provider = 'gemini') {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('文字模型没有整理出可用线索');
    if (provider === 'qwen') return parseJsonContext(raw);
    if (/^\s*(?:```(?:json)?\s*)?\{/.test(raw)) {
      try {
        return parseJsonContext(raw);
      } catch (_) {
        /* 非 JSON 自然语言直接按纯文本处理 */
      }
    }
    const background = cleanParagraph(raw, 480);
    if (!background) throw new Error('文字模型没有整理出可用线索');
    return { background, phrases: {} };
  }

  function formatGroupedPhrases(phrases) {
    const groups = new Map();
    for (const [source, target] of Object.entries(phrases || {})) {
      if (!source || !target) continue;
      const list = groups.get(target) || [];
      list.push(source);
      groups.set(target, list);
    }
    const items = [];
    for (const [target, sources] of groups.entries()) {
      items.push(sources.length === 1 && sources[0] === target ? `${target}（保留原文）` : `${sources.join(' / ')} → ${target}`);
    }
    return items.join('；');
  }

  function asPromptContext(value) {
    if (!value) return '';
    const out = [];
    if (value.background) out.push(value.background);
    const termsText = formatGroupedPhrases(value.phrases);
    if (termsText) out.push(`专名参考：${termsText}`);
    return out.join('\n');
  }

  function buildRequest(settings, metadataText, notes = '') {
    const provider = providerOf(settings);
    const system = provider === 'qwen'
      ? [
          '你要为千问实时语音翻译（只支持术语映射表）提取本场直播的口语专名词表。',
          '站在「主播在直播中会亲口说出口」的角度筛选，宁缺毋滥，通常 2～6 对即可，最多 12 对，不要照着简介硬凑：',
          '- 只保留本场口语大概率会说到、且容易听错或需要统一译法的词：用户指定的译法、主播名及可核对的假名读法、常用爱称、本场嘉宾名、社团或核心游戏/作品专词；',
          '- 忽略简介页脚的固定模板（SNS/绘画/直播 Hashtag、商品/粉丝信链接、免责声明等），除非本场标题明确围绕该标签展开；',
          '- 已有日文原名或假名读法时不要重复添罗马字拼写；不做无意义的同词原样映射（如 鈴原→鈴原），不确定的不要臆造；',
          '- 只输出 JSON：{"terms":[{"source":"原词","target":"通行译法"}]}，不要输出其他说明。',
        ].join('\n')
      : [
          '你要为 Gemini 实时语音直播翻译写一段简短的背景说明，帮助模型听准口语专名并把握现场语气。',
          '直接输出给翻译模型看的中文纯文本（不要 JSON、不要标题、不要分条罗列或解释），控制在 2～3 句话以内：',
          '1. 一句话交代谁在直播、正在玩什么游戏或做什么内容、整体氛围（如深夜轻松整理游戏、多人联动、杂谈、歌回等）；',
          '2. 仅补充本场口语里大概率会亲口说到、且容易听错或译法不统一的极少数专名（如主播名与假名读音对应的中文译名、爱称、嘉宾名、社团或核心游戏术语），自然地融进一两句话里；',
          '3. 站在「直播口语」而非「简介抄录」的角度筛选，宁缺毋滥：忽略简介页脚的固定 SNS/绘画/直播标签、商店与粉丝信链接、免责声明；已有日文名不要再列罗马字拼写；普通游戏名或通用词无需单独重复说明；不知道的信息不要编造。',
        ].join('\n');
    const user = `翻译方向：${LT.sourceLabel(settings.sourceLang)} → ${LT.targetLabel(settings.targetLang)}\n\n` +
      `直播信息：\n${metadataText}` +
      (notes ? `\n\n用户补充：\n${String(notes).slice(0, 1000)}` : '');
    return { system, user };
  }

  // 频道中能直接核对的名称占一个名额，避免模型只返回通用词；不猜假名读法。
  function preserveIdentity(value, meta) {
    if (!value) return value;
    const name = clean(String(meta && meta.author || '').split(/[【\[|｜]/)[0]
      .replace(/\s*[-–—]\s*official\s+channel\b.*$/i, ''), 32);
    if (name.length < 2 || /[。！？.!?]/.test(name)) return value;
    const phrases = { [name]: value.phrases && value.phrases[name] || name, ...value.phrases };
    return { ...value, phrases: Object.fromEntries(Object.entries(phrases).slice(0, 12)) };
  }

  function translationConfig(targetLang, phrases = {}) {
    return {
      language: targetLang === 'zh-Hans' ? 'zh' : targetLang,
      ...(Object.keys(phrases).length ? { corpus: { phrases } } : {}),
    };
  }

  function timeoutMs(settings) {
    const seconds = Number(settings.liveContextTimeoutSeconds);
    return ([30, 60, 120].includes(seconds) ? seconds : 60) * 1000;
  }

  function formatTimeoutTrace(t) {
    if (!t || !t.phase) return '';
    const enc = t.encoding ? (t.encoding === 'identity' ? '，未压缩' : `，${t.encoding} 压缩`) : '';
    if (t.phase === 'relay-open' || t.phase === 'relay-sent' || t.phase === 'direct-sent') {
      return '（卡在等待网关响应头）';
    }
    if (t.phase === 'head') {
      return `（已收到 HTTP ${t.status || 200}${enc}，卡在等待响应正文）`;
    }
    if (t.phase === 'chunk') {
      return `（正在接收内容${enc}时超时）`;
    }
    return `（阶段：${t.phase}）`;
  }

  async function generate(settings, metadataText, notes = '') {
    if (!settings.generateLiveContext || !metadataText || !LT.TextModel || !LT.Net) return null;
    const config = LT.TextModel.resolve(settings, settings.liveContextProviderId, settings.liveContextModel);
    if (!LT.TextModel.hasCredentials(config) || !config.model) return null;
    const deadline = timeoutMs(settings);
    const provider = providerOf(settings);
    try {
      const { system, user } = buildRequest(settings, metadataText, notes);
      // 开播整理只需一次性短结果，走非流式避免移动端 SSE / 流式压缩分块卡死
      const result = await LT.TextModel.translate({ config, system, user, timeoutMs: deadline, stream: false });
      return parse(result.text, provider);
    } catch (err) {
      if (err && err.name === 'TimeoutError') {
        const stage = formatTimeoutTrace(LT.Net.trace?.());
        throw new Error(`AI 整理超过 ${deadline / 1000} 秒仍未完成${stage}，请延长整理等待时间或更换整理模型`);
      }
      throw err;
    }
  }

  const CACHE_STORAGE_KEY = 'ltLiveContextCache';
  const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const CACHE_MAX_ENTRIES = 30;

  function hashString(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ code, 0x85ebca6b);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  /** 只用非密钥语义输入构造缓存键：按直播引擎分别缓存，同一视频刷新或重开直接复用。 */
  function cacheKey({ videoId, settings, metadataText = '', notes = '', model = '' }) {
    const id = String(videoId || '').trim();
    if (!id) return '';
    const payload = JSON.stringify([
      'v2',
      providerOf(settings),
      id,
      settings?.sourceLang || '',
      settings?.targetLang || '',
      String(model || ''),
      String(metadataText || ''),
      String(notes || ''),
    ]);
    return `${id}:${hashString(payload)}`;
  }

  function storageArea() {
    return typeof chrome !== 'undefined' && chrome?.storage?.local ? chrome.storage.local : null;
  }

  async function getCached(key) {
    const area = storageArea();
    if (!key || !area) return null;
    try {
      const raw = await area.get(CACHE_STORAGE_KEY);
      const map = raw && typeof raw[CACHE_STORAGE_KEY] === 'object' ? raw[CACHE_STORAGE_KEY] : null;
      const entry = map && map[key];
      if (!entry || !entry.generated) return null;
      if (!Number.isFinite(entry.savedAt) || Date.now() - entry.savedAt > CACHE_TTL_MS) return null;
      const bg = cleanParagraph(entry.generated.background, 480);
      const phrases = entry.generated.phrases && typeof entry.generated.phrases === 'object' ? entry.generated.phrases : {};
      if (!bg && !Object.keys(phrases).length) return null;
      return {
        generated: { background: bg, phrases: { ...phrases } },
        generatorModel: String(entry.generatorModel || ''),
        generatorProvider: String(entry.generatorProvider || ''),
        savedAt: entry.savedAt,
      };
    } catch (_) {
      return null;
    }
  }

  async function setCached(key, entry) {
    const area = storageArea();
    if (!key || !entry?.generated || !area) return;
    try {
      const now = Date.now();
      const raw = await area.get(CACHE_STORAGE_KEY);
      const map = raw && typeof raw[CACHE_STORAGE_KEY] === 'object' ? { ...raw[CACHE_STORAGE_KEY] } : {};
      for (const [k, v] of Object.entries(map)) {
        if (!v || !Number.isFinite(v.savedAt) || now - v.savedAt > CACHE_TTL_MS) delete map[k];
      }
      map[key] = {
        generated: {
          background: cleanParagraph(entry.generated.background, 480),
          phrases: { ...(entry.generated.phrases || {}) },
        },
        generatorModel: String(entry.generatorModel || ''),
        generatorProvider: String(entry.generatorProvider || ''),
        savedAt: now,
      };
      const entries = Object.entries(map).sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(0, CACHE_MAX_ENTRIES));
      await area.set({ [CACHE_STORAGE_KEY]: trimmed });
    } catch (_) {
      /* 缓存写入失败不影响正常开播翻译 */
    }
  }

  LT.LiveContext = {
    generate,
    timeoutMs,
    parse,
    asPromptContext,
    buildRequest,
    preserveIdentity,
    translationConfig,
    cacheKey,
    getCached,
    setCached,
  };
})();
