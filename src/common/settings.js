/** chrome.storage.local 读写封装，所有上下文（SW / 内容脚本 / 设置页）共用。 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  const KEY = 'settings';
  const REQUEST_PATHS = ['auto', 'direct', 'relay'];
  const CONNECTION_FIELDS = ['apiKeys', 'baseUrl', 'liveProvider', 'qwenWorkspaceHost', 'qwenApiKey',
    'ttsProvider', 'ttsMicrosoftJaVoice', 'ttsMicrosoftEnVoice', 'ttsGeminiApiKey', 'ttsGeminiReuseKey',
    'ttsGeminiBaseUrl', 'ttsGeminiModel', 'ttsGeminiVoice'];
  const BINDINGS = { text: ['subsProviderId', 'selectionProviderId', 'commentProviderId', 'liveContextProviderId', 'chatProviderId'],
    live: ['liveProviderId'], speech: ['ttsProviderId'] };
  const TEXT_PURPOSES = [
    ['subs', 'subsProviderId', 'subsModel'],
    ['selection', 'selectionProviderId', 'selectionModel'],
    ['comment', 'commentProviderId', 'commentModel'],
    ['context', 'liveContextProviderId', 'liveContextModel'],
  ];
  const LEGACY_TEXT_PRESETS = {
    'bailian-intl': { preset: 'bailian', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
    groq: { preset: 'custom', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
    moonshot: { preset: 'custom', name: '月之暗面', baseUrl: 'https://api.moonshot.cn/v1' },
  };
  const UNSUPPORTED_PRESETS = new Set(['deepl', 'deeplx']);
  const RETIRED = ['textApiType', 'textBaseUrl', 'textApiKey', 'textModel', 'textConcurrency', 'textRequestPath', 'showSource'];

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const numOr = (v, dflt) => (v === '' || v == null || !Number.isFinite(Number(v)) ? dflt : Number(v));
  const color = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : fallback);
  const newProviderId = () => `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const textApiType = (v) => (LT.TEXT_API_TYPES.some(t => t.code === v) ? v : 'gemini');
  const cleanModel = (v) => String(v || '').trim().replace(/^models\//, '');

  /** 请求头名称不区分大小写；兼容旧设置中没有 headers 的情况。 */
  function normalizeHeaders(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw)
      .filter(([name, value]) => name.trim() && typeof value === 'string' && value.trim())
      .map(([name, value]) => [name.trim().toLowerCase(), value.trim()]));
  }

  function headerError(headers) {
    for (const [name, value] of Object.entries(headers)) {
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name)) return '请求头名称只能使用英文字母、数字和 HTTP 允许的符号';
      if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) return '请求头值不能包含换行或非 Latin-1 字符';
    }
    return '';
  }

  function normalizeLiveWsUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return LT.DEFAULT_BASE_URL;
    if (/^https:\/\//i.test(trimmed)) return trimmed.replace(/^https:\/\//i, 'wss://');
    if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'ws://');
    return trimmed;
  }

  /** 统一提供商配置：文字模型支持多服务商，直播与朗读固定为专用引擎配置。 */
  function normalizeProvider(raw) {
    const p = raw && typeof raw === 'object' ? raw : {};
    const legacy = !LT.PROVIDER_PRESETS.some(item => item.code === p.preset && !item.pending) && LEGACY_TEXT_PRESETS[p.preset];
    const requestedPreset = legacy ? legacy.preset : p.preset;
    const apiType = textApiType(p.apiType);
    const rawBase = String(p.baseUrl || legacy?.baseUrl || '').trim().replace(/\/+$/, '');
    const available = LT.PROVIDER_PRESETS.filter(item => !item.pending);
    const matchedByUrl = !requestedPreset && available.find(item => item.kind === 'text' && (
      (item.baseUrl && item.apiType === apiType && item.baseUrl === (rawBase || LT.TEXT_DEFAULT_BASE[apiType])) ||
      (item.apiType === apiType && item.regions?.some(region => region.baseUrl === rawBase))
    ));
    const preset = available.find(item => item.code === requestedPreset) || matchedByUrl || available.find(item => item.code === 'custom');
    const baseUrl = preset.code === 'gemini-live'
      ? normalizeLiveWsUrl(rawBase || preset.baseUrl)
      : (rawBase || preset.baseUrl || '');
    const common = {
      id: String(p.id || '').trim() || newProviderId(),
      name: String(p.name || legacy?.name || '').trim(),
      kind: preset.kind,
      preset: preset.code,
      enabled: p.enabled !== false,
      description: String(p.description || '').trim(),
      baseUrl,
      apiKey: String(p.apiKey || '').trim(),
      model: preset.kind === 'live' ? preset.model : String(p.model || preset.model || '').trim(),
    };
    if (preset.kind === 'live') return { ...common,
      workspaceHost: String(p.workspaceHost || '').trim().replace(/^wss?:\/\//i, '').replace(/\/$/, '') };
    if (preset.kind === 'speech') return { ...common,
      reuseKey: p.reuseKey !== false,
      voice: /^[A-Za-z]{2,30}$/.test(p.voice || '') ? p.voice : 'Kore',
      jaVoice: /^ja-JP-[A-Za-z]+Neural$/.test(p.jaVoice || '') ? p.jaVoice : LT.DEFAULTS.ttsMicrosoftJaVoice,
      enVoice: /^en-US-[A-Za-z]+Neural$/.test(p.enVoice || '') ? p.enVoice : LT.DEFAULTS.ttsMicrosoftEnVoice,
      model: cleanModel(common.model) || LT.DEFAULTS.ttsGeminiModel,
    };
    const explicitDefault = p.defaultModel !== undefined ? cleanModel(p.defaultModel)
      : p.model !== undefined ? cleanModel(p.model)
      : Array.isArray(p.models) && p.models.length ? cleanModel(p.models[0]) : '';
    const models = [...new Set([...(Array.isArray(p.models) ? p.models : []), explicitDefault, cleanModel(p.model)]
      .filter(model => typeof model === 'string' && model.trim()).map(cleanModel))];
    return { ...common,
      apiType: preset.code === 'custom' ? apiType : preset.apiType,
      defaultModel: explicitDefault || models[0] || '',
      models,
      headers: normalizeHeaders(p.headers),
      concurrency: clamp(Number(p.concurrency) || 3, 1, 6),
      requestPath: REQUEST_PATHS.includes(p.requestPath) ? p.requestPath : 'auto',
    };
  }

  function providersFor(settings, kind) {
    return (settings.providers || []).filter(p => (p.kind || 'text') === kind);
  }

  function serviceProvider(settings, kind, id) {
    const selected = id || settings[BINDINGS[kind][0]];
    const provider = providersFor(settings, kind).find(p => p.id === selected);
    if (!provider) throw new Error('所选提供商已删除或类型不匹配，请重新选择');
    return provider;
  }

  /** 生成运行快照；Gemini Key 在文字模型、直播引擎与语音朗读之间自动互通复用。 */
  function projectConnections(s) {
    const live = serviceProvider(s, 'live');
    const geminiLive = live.preset === 'gemini-live' ? live : providersFor(s, 'live').find(p => p.preset === 'gemini-live' && p.enabled);
    const qwenLive = live.preset === 'qwen-live' ? live : providersFor(s, 'live').find(p => p.preset === 'qwen-live');
    const sharedTextGeminiKey = providersFor(s, 'text').find(p => p.enabled !== false && p.apiType === 'gemini' && p.apiKey)?.apiKey || '';
    s.liveProvider = live.preset === 'qwen-live' ? 'qwen' : 'gemini';
    s.apiKeys = geminiLive?.apiKey || sharedTextGeminiKey || '';
    s.baseUrl = geminiLive?.baseUrl || LT.DEFAULT_BASE_URL;
    s.qwenApiKey = qwenLive?.apiKey || '';
    s.qwenWorkspaceHost = qwenLive?.workspaceHost || '';
    const speech = serviceProvider(s, 'speech');
    const geminiSpeech = speech.preset === 'gemini-tts' ? speech : providersFor(s, 'speech').find(p => p.preset === 'gemini-tts');
    const microsoftSpeech = speech.preset === 'microsoft-tts' ? speech : providersFor(s, 'speech').find(p => p.preset === 'microsoft-tts');
    s.ttsProvider = speech.preset === 'gemini-tts' ? 'gemini' : 'microsoft';
    s.ttsGeminiApiKey = geminiSpeech?.apiKey || '';
    s.ttsGeminiReuseKey = geminiSpeech?.reuseKey ?? true;
    s.ttsGeminiBaseUrl = geminiSpeech?.baseUrl || LT.DEFAULTS.ttsGeminiBaseUrl;
    s.ttsGeminiModel = geminiSpeech?.model || LT.DEFAULTS.ttsGeminiModel;
    s.ttsGeminiVoice = geminiSpeech?.voice || LT.DEFAULTS.ttsGeminiVoice;
    s.ttsMicrosoftJaVoice = microsoftSpeech?.jaVoice || LT.DEFAULTS.ttsMicrosoftJaVoice;
    s.ttsMicrosoftEnVoice = microsoftSpeech?.enVoice || LT.DEFAULTS.ttsMicrosoftEnVoice;
  }

  /** 收敛范围并补齐新增字段，同步主力文字模型与按功能覆盖关系。 */
  function normalize(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const s = Object.assign({}, LT.DEFAULTS, input);
    if (!['system', 'light', 'dark'].includes(s.uiTheme)) s.uiTheme = LT.DEFAULTS.uiTheme;
    for (const k of RETIRED) delete s[k];
    if (!Array.isArray(s.scenes) || s.scenes.length === 0 || s.scenes.some((x) => x && x.id === 'vtuber')) {
      s.scenes = JSON.parse(JSON.stringify(LT.DEFAULT_SCENES));
      s.sceneId = s.scenes[0].id;
    } else if (!s.scenes.some((x) => x.id === s.sceneId)) {
      s.sceneId = s.scenes[0].id;
    }
    if (!s.baseUrl) s.baseUrl = LT.DEFAULT_BASE_URL;
    if (!LT.LIVE_PROVIDERS.some((p) => p.code === s.liveProvider)) s.liveProvider = 'gemini';
    s.qwenWorkspaceHost = String(s.qwenWorkspaceHost || '').trim().replace(/^wss?:\/\//i, '').replace(/\/$/, '');
    s.qwenApiKey = String(s.qwenApiKey || '').trim();
    s.generateLiveContext = s.generateLiveContext !== false;
    s.enableChatTranslation = s.enableChatTranslation === true;
    s.enableCommentTranslation = s.enableCommentTranslation === true;
    s.autoTranslateComments = s.autoTranslateComments !== false;
    s.ttsProvider = s.ttsProvider === 'gemini' ? 'gemini' : 'microsoft';
    s.ttsGeminiReuseKey = s.ttsGeminiReuseKey !== false;
    s.ttsGeminiApiKey = String(s.ttsGeminiApiKey || '').trim();
    s.ttsGeminiBaseUrl = String(s.ttsGeminiBaseUrl || LT.DEFAULTS.ttsGeminiBaseUrl).trim().replace(/\/+$/, '');
    s.ttsGeminiModel = cleanModel(s.ttsGeminiModel || LT.DEFAULTS.ttsGeminiModel);
    s.ttsGeminiVoice = /^[A-Za-z]{2,30}$/.test(s.ttsGeminiVoice || '') ? s.ttsGeminiVoice : 'Kore';
    for (const [field, prefix] of [['ttsMicrosoftJaVoice', 'ja-JP'], ['ttsMicrosoftEnVoice', 'en-US']]) {
      if (!new RegExp(`^${prefix}-[A-Za-z]+Neural$`).test(s[field] || '')) s[field] = LT.DEFAULTS[field];
    }
    s.ttsRate = clamp(Number(s.ttsRate) || 1, 0.75, 1.25);
    for (const scope of ['comment', 'chat']) {
      const styleKey = `${scope}TranslationStyle`, colorKey = `${scope}TranslationColor`;
      if (!LT.TEXT_STYLES.some(style => style.code === s[styleKey])) s[styleKey] = LT.DEFAULTS[styleKey];
      s[colorKey] = color(s[colorKey], LT.DEFAULTS[colorKey]);
    }
    s.liveContextTimeoutSeconds = [30, 60, 120].includes(Number(s.liveContextTimeoutSeconds))
      ? Number(s.liveContextTimeoutSeconds) : 60;
    if (!LT.LOG_LEVELS.some((level) => level.code === s.debugLogLevel)) s.debugLogLevel = 'off';
    s.rotateSeconds = clamp(Number(s.rotateSeconds) || 505, 120, 580);
    s.stabIdleMs = clamp(Number(s.stabIdleMs) || 2500, 1000, 6000);
    s.stabMaxChars = clamp(Number(s.stabMaxChars) || 42, 20, 80);
    s.metadataLimit = clamp(numOr(s.metadataLimit, 1200), 0, 6000);
    s.captionLines = clamp(Number(s.captionLines) || 2, 1, 5);
    s.captionScale = clamp(Number(s.captionScale) || 1, 0.6, 2.5);
    s.captionBottom = clamp(Number(s.captionBottom) || 11, 2, 60);
    s.captionOpacity = clamp(Number(s.captionOpacity), 0, 100);
    if (!LT.CAPTION_DISPLAY_MODES.some((m) => m.code === s.captionDisplayMode)) s.captionDisplayMode = 'translationOnly';
    if (s.captionTranslationPosition !== 'below') s.captionTranslationPosition = 'above';
    if (!LT.CAPTION_FONTS.some((f) => f.code === s.captionFont)) s.captionFont = 'player';
    s.captionWeight = clamp(Math.round((Number(s.captionWeight) || 400) / 100) * 100, 300, 700);
    s.captionColor = color(s.captionColor, LT.DEFAULTS.captionColor);
    s.captionSourceColor = color(s.captionSourceColor, LT.DEFAULTS.captionSourceColor);
    s.captionSourceScale = clamp(Number(s.captionSourceScale) || 0.78, 0.6, 1);
    s.subsExtraInstruction = String(s.subsExtraInstruction || '');
    s.videoAsrBaseUrl = String(s.videoAsrBaseUrl || '').trim().replace(/\/+$/, '');
    // 已填过 VPS 地址但未显式保存模式的旧配置保留 auto，新安装默认使用免服务端的 youtube 字幕轨
    if (!input.videoTranscriptMode && s.videoAsrBaseUrl) s.videoTranscriptMode = 'auto';
    if (!LT.VIDEO_TRANSCRIPT_MODES.some((m) => m.code === s.videoTranscriptMode)) s.videoTranscriptMode = 'youtube';
    s.videoAsrToken = String(s.videoAsrToken || '').trim();
    s.videoAsrModel = String(s.videoAsrModel || '').trim();
    s.videoAsrModels = Array.isArray(s.videoAsrModels)
      ? s.videoAsrModels
          .filter((item) => item && typeof item.id === 'string' && item.id.trim())
          .map((item) => ({
            id: item.id.trim(),
            label: String(item.label || item.id).trim(),
            provider: String(item.provider || '').trim(),
            description: String(item.description || '').trim(),
          }))
      : [];
    s.videoAsrSendContext = s.videoAsrSendContext !== false;

    const rawProviders = Array.isArray(input.providers) ? input.providers : LT.DEFAULTS.providers;
    const oldModelByProvider = new Map();
    for (const p of rawProviders) {
      if (p && typeof p === 'object' && p.id && (!p.kind || p.kind === 'text') && typeof p.model === 'string') {
        oldModelByProvider.set(String(p.id).trim(), cleanModel(p.model));
      }
    }

    const ids = new Set();
    s.providers = (Array.isArray(s.providers) ? s.providers : [])
      .filter((p) => p && typeof p === 'object')
      .map((p) => normalizeProvider(p))
      .filter((p) => !ids.has(p.id) && ids.add(p.id));
    if (s.providers.length === 0) s.providers = LT.DEFAULTS.providers.map((p) => normalizeProvider(p));

    const unified = Number(input.providerSchema) >= 2 || input.providers?.some(p => p?.kind === 'live' || p?.kind === 'speech');
    const fixedDefaults = [
      { id: 'p-live-gemini', preset: 'gemini-live', name: 'Gemini 4 实时同传', apiKey: s.apiKeys, baseUrl: s.baseUrl },
      { id: 'p-live-qwen', preset: 'qwen-live', name: '千问 3.8 实时同传', apiKey: s.qwenApiKey, workspaceHost: s.qwenWorkspaceHost },
      { id: 'p-speech-microsoft', preset: 'microsoft-tts', name: '微软 Neural 语音', jaVoice: s.ttsMicrosoftJaVoice, enVoice: s.ttsMicrosoftEnVoice },
      { id: 'p-speech-gemini', preset: 'gemini-tts', name: 'Gemini 语音合成', apiKey: s.ttsGeminiApiKey, reuseKey: s.ttsGeminiReuseKey,
        baseUrl: s.ttsGeminiBaseUrl, model: s.ttsGeminiModel, voice: s.ttsGeminiVoice },
    ];
    const append = value => {
      const provider = normalizeProvider(value);
      if (s.providers.some(p => p.id === provider.id)) provider.id = newProviderId();
      s.providers.push(provider);
      return provider.id;
    };
    if (!unified) {
      const migrated = fixedDefaults.map(append);
      s.liveProviderId = migrated[s.liveProvider === 'qwen' ? 1 : 0];
      s.ttsProviderId = migrated[s.ttsProvider === 'gemini' ? 3 : 2];
    } else {
      if (input.liveProvider && !input.liveProviderId) {
        const targetLive = providersFor(s, 'live').find(p => p.preset === (s.liveProvider === 'qwen' ? 'qwen-live' : 'gemini-live'));
        if (targetLive) s.liveProviderId = targetLive.id;
      }
      if (input.ttsProvider && !input.ttsProviderId) {
        const targetTts = providersFor(s, 'speech').find(p => p.preset === (s.ttsProvider === 'gemini' ? 'gemini-tts' : 'microsoft-tts'));
        if (targetTts) s.ttsProviderId = targetTts.id;
      }
    }

    for (const kind of ['text', 'live', 'speech']) {
      if (!providersFor(s, kind).length) append(kind === 'text' ? LT.DEFAULTS.providers[0] : fixedDefaults[kind === 'live' ? 0 : 2]);
      const list = providersFor(s, kind);
      const first = (list.find(p => p.enabled) || list[0]).id;
      for (const key of BINDINGS[kind]) {
        if (key === 'chatProviderId' && s.chatProviderId === 'local') continue;
        if (!input[key] && kind === 'text') s[key] = input.subsProviderId || input.defaultTextProviderId || first;
        if (!list.some(p => p.id === s[key])) s[key] = first;
      }
    }

    const textList = providersFor(s, 'text');
    const firstEnabledText = textList.find(p => p.enabled !== false) || textList[0];
    const hasExplicitSchema3 = Number(input.providerSchema) >= 3;

    for (const [, providerField, modelField] of TEXT_PURPOSES) {
      const p = textList.find(item => item.id === s[providerField]);
      const legacyModel = oldModelByProvider.get(s[providerField]) ?? p?.defaultModel ?? '';
      s[modelField] = cleanModel(hasExplicitSchema3 ? (input[modelField] ?? '') : (input[modelField] ?? legacyModel));
    }
    if (s.chatProviderId !== 'local') {
      const chat = textList.find(p => p.id === s.chatProviderId);
      if (!chat) s.chatProviderId = 'local';
    }
    s.chatModel = s.chatProviderId === 'local' ? '' : cleanModel(s.chatModel || '');

    // 主力文字模型与各功能跟随/覆盖模式归一化
    const hasExplicitDefault = Boolean(input.defaultTextProviderId && textList.some(p => p.id === input.defaultTextProviderId));
    s.defaultTextProviderId = hasExplicitDefault ? input.defaultTextProviderId
      : (textList.some(p => p.id === s.subsProviderId) ? s.subsProviderId : firstEnabledText.id);
    const defaultProvider = textList.find(p => p.id === s.defaultTextProviderId) || firstEnabledText;
    if (input.defaultTextModel !== undefined) {
      s.defaultTextModel = cleanModel(input.defaultTextModel);
    } else if (s.defaultTextProviderId === s.subsProviderId && (input.subsModel !== undefined || !hasExplicitSchema3)) {
      s.defaultTextModel = s.subsModel;
    } else {
      s.defaultTextModel = defaultProvider.defaultModel || defaultProvider.models[0] || '';
    }
    if (s.defaultTextModel) {
      defaultProvider.defaultModel = s.defaultTextModel;
      if (!defaultProvider.models.includes(s.defaultTextModel)) defaultProvider.models.unshift(s.defaultTextModel);
    }

    const rawModes = input.textPurposeModes && typeof input.textPurposeModes === 'object' ? input.textPurposeModes : null;
    const modes = {};
    for (const [purposeKey, providerField, modelField] of TEXT_PURPOSES) {
      let mode = rawModes && ['default', 'custom'].includes(rawModes[purposeKey]) ? rawModes[purposeKey] : '';
      const differsFromDefault = s[providerField] !== s.defaultTextProviderId || s[modelField] !== s.defaultTextModel;
      if (!rawModes) {
        mode = differsFromDefault ? 'custom' : 'default';
      } else if (mode === 'default' && differsFromDefault) {
        // 兼容外部（如划词浮窗或测试）直接修改单项 providerId / model
        mode = 'custom';
      }
      if (mode === 'default') {
        s[providerField] = s.defaultTextProviderId;
        s[modelField] = s.defaultTextModel;
      }
      modes[purposeKey] = mode;
    }

    let chatMode = rawModes && ['local', 'default', 'custom'].includes(rawModes.chat) ? rawModes.chat : '';
    const explicitChatChange = input.chatProviderId !== undefined || input.chatModel !== undefined;
    if (!rawModes || (explicitChatChange && !input.textPurposeModes)) {
      if (s.chatProviderId === 'local') chatMode = 'local';
      else if (s.chatProviderId === s.defaultTextProviderId && (!s.chatModel || s.chatModel === s.defaultTextModel)) chatMode = 'default';
      else chatMode = 'custom';
    }
    if (chatMode === 'local') {
      s.chatProviderId = 'local';
      s.chatModel = '';
    } else if (chatMode === 'default') {
      s.chatProviderId = s.defaultTextProviderId;
      s.chatModel = s.defaultTextModel;
    }
    modes.chat = chatMode;
    s.textPurposeModes = modes;

    for (const provider of textList) delete provider.model;
    s.providerSchema = 4;
    projectConnections(s);
    return s;
  }

  function persistable(settings) {
    const copy = normalize(settings);
    for (const field of CONNECTION_FIELDS) delete copy[field];
    for (const provider of copy.providers) if (provider.kind === 'text') delete provider.model;
    return copy;
  }

  LT.Settings = {
    normalize,
    normalizeProvider,
    normalizeHeaders,
    headerError,
    textApiType,
    providersFor,
    serviceProvider,
    persistable,

    /** HTTP 接口的 Chrome 主机权限不包含端口；设置授权、后台检查必须使用同一模式。 */
    hostPattern(value) {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('接口地址需使用 https://；本地网关也可使用 http://');
      return `${url.protocol}//${url.hostname}/*`;
    },

    async load() {
      const box = await chrome.storage.local.get(KEY);
      return normalize(box[KEY]);
    },

    /** 局部更新，返回合并后的完整设置。 */
    async save(patch) {
      const current = await this.load();
      const merged = Object.assign({}, current, patch);
      if (patch && !patch.textPurposeModes && current.textPurposeModes) {
        const nextModes = { ...current.textPurposeModes };
        for (const [purposeKey, providerField, modelField] of TEXT_PURPOSES) {
          if (Object.hasOwn(patch, providerField) || Object.hasOwn(patch, modelField)) {
            const pId = merged[providerField], mId = cleanModel(merged[modelField]);
            nextModes[purposeKey] = (pId === merged.defaultTextProviderId && mId === cleanModel(merged.defaultTextModel)) ? 'default' : 'custom';
          }
        }
        if (Object.hasOwn(patch, 'chatProviderId') || Object.hasOwn(patch, 'chatModel')) {
          if (merged.chatProviderId === 'local') nextModes.chat = 'local';
          else if (merged.chatProviderId === merged.defaultTextProviderId && cleanModel(merged.chatModel) === cleanModel(merged.defaultTextModel)) nextModes.chat = 'default';
          else nextModes.chat = 'custom';
        }
        merged.textPurposeModes = nextModes;
      }
      const next = normalize(merged);
      await chrome.storage.local.set({ [KEY]: persistable(next) });
      return next;
    },

    /** 逗号分隔的多 key，每次新建连接时随机取一个。 */
    keyList(settings) {
      return String(settings.apiKeys || '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
    },

    pickKey(settings) {
      const list = this.keyList(settings);
      if (list.length === 0) return '';
      return list[Math.floor(Math.random() * list.length)];
    },

    scene(settings) {
      return (
        settings.scenes.find((s) => s.id === settings.sceneId) || settings.scenes[0]
      );
    },

    /** 新建一套文字接口配置（带新 id 与预设推荐模型），patch 里的字段覆盖默认值。 */
    newProvider(patch) {
      if (UNSUPPORTED_PRESETS.has(patch?.preset) || LT.PROVIDER_PRESETS.some(item => item.code === patch?.preset && item.pending)) {
        throw new Error('该提供商尚未接入');
      }
      const preset = LT.PROVIDER_PRESETS.find(item => item.code === patch?.preset);
      const seed = {};
      if (preset?.kind === 'text' && patch?.model === undefined && patch?.defaultModel === undefined && !Array.isArray(patch?.models)) {
        if (preset.defaultModel) seed.defaultModel = preset.defaultModel;
        if (preset.models?.length) seed.models = preset.models;
      }
      const provider = normalizeProvider(Object.assign({ apiType: 'openai' }, seed, patch || {}, { id: newProviderId() }));
      if (provider.kind === 'text') delete provider.model;
      return provider;
    },

    /** 选用的文字接口配置；传 id 可取指定的一套，找不到就退到第一套。 */
    provider(settings, id) {
      const list = providersFor(settings, 'text');
      const want = id || settings.subsProviderId;
      if (id && !list.some(p => p.id === id)) throw new Error('所选文字提供商已删除或类型不匹配，请重新选择');
      return list.find((p) => p.id === want) || list[0];
    },
  };
})();
