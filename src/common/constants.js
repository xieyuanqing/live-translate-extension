/**
 * 全局常量与默认设置。
 *
 * 本扩展不使用打包工具：所有脚本都是普通脚本，统一往 globalThis.LT 上挂东西。
 * - 内容脚本：manifest 按顺序注入，共享同一个隔离世界的全局作用域
 * - Service Worker：importScripts 依次加载
 * - popup / options：<script> 标签依次加载
 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;

  // ---------- Gemini Live Translate 协议常量 ----------
  // 字段层级依赖 Live 协议，改动前先看 docs/development.md。
  LT.MODEL = 'models/gemini-4-live-translate';
  LT.WS_PATH =
    '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
  LT.DEFAULT_BASE_URL = 'wss://generativelanguage.googleapis.com';
  LT.QWEN_MODEL = 'qwen3.8-livetranslate-flash-realtime';
  LT.QWEN_AUTH_PORT = 'lt-qwen-auth';
  LT.LIVE_PROVIDERS = [
    { code: 'gemini', label: 'Gemini 4 Live Translate' },
    { code: 'qwen', label: '千问 3.8 LiveTranslate' },
  ];
  LT.LOG_LEVELS = [
    { code: 'off', label: '关闭' },
    { code: 'basic', label: '基础日志（状态与耗时）' },
    { code: 'detailed', label: '详细调试（含原文、译文和提示词）' },
  ];

  // 评论与聊天共用预设，选择和装饰色分别保存。
  LT.TEXT_STYLES = [
    { code: 'plain', label: '原样' },
    { code: 'textColor', label: '文字颜色' },
    { code: 'underline', label: '下划线' },
    { code: 'dotted', label: '点状线' },
    { code: 'dashed', label: '虚线' },
    { code: 'wavy', label: '波浪线' },
    { code: 'highlight', label: '背景高亮' },
    { code: 'marker', label: '荧光笔' },
    { code: 'quote', label: '引用' },
    { code: 'box', label: '边框' },
    { code: 'bold', label: '加粗' },
    { code: 'muted', label: '淡化' },
  ];

  // ---------- 语言 ----------
  LT.SOURCE_LANGS = [
    { code: 'ja', label: '日语' },
    { code: 'auto', label: '自动检测' },
    { code: 'en', label: '英语' },
    { code: 'zh', label: '中文' },
    { code: 'ko', label: '韩语' },
    { code: 'es', label: '西班牙语' },
    { code: 'fr', label: '法语' },
    { code: 'de', label: '德语' },
    { code: 'ru', label: '俄语' },
  ];

  LT.TARGET_LANGS = [
    { code: 'zh', label: '中文' },
    { code: 'zh-Hans', label: '简体中文' },
    { code: 'zh-Hant', label: '繁体中文' },
    { code: 'en', label: '英语' },
    { code: 'ja', label: '日语' },
    { code: 'ko', label: '韩语' },
    { code: 'es', label: '西班牙语' },
    { code: 'fr', label: '法语' },
    { code: 'de', label: '德语' },
    { code: 'ru', label: '俄语' },
  ];

  LT.sourceLabel = (code) =>
    (LT.SOURCE_LANGS.find((l) => l.code === code) || { label: code }).label;
  LT.targetLabel = (code) =>
    (LT.TARGET_LANGS.find((l) => l.code === code) || { label: code }).label;

  // ---------- 场景库初始模板 ----------
  // ---------- 整片字幕通用提示词默认模板 ----------
  // 运行时真源是 chrome.storage 里的 scenes[0]，供用户在「整片字幕」页直接编辑或恢复默认。
  LT.DEFAULT_SCENES = [
    {
      id: 'general',
      label: '通用',
      instruction:
        '结合视频标题、简介和前后文字幕自动判断内容题材（如直播杂谈、VTuber、游戏实况、歌回音乐、新闻发布会或教程评测），' +
        '自适应口语节奏或专业语气；优先使用圈内或行业通行译名，不确定的专名保留原文。',
    },
  ];

  // ---------- 默认设置 ----------
  // 轮换 / 断句参数沿用已验证的默认值，变更时补真实运行验证。
  // 同协议的文字服务商只需在此登记。首个模型用于新建配置，不覆盖用户已有选择。
  const textPresets = [
    {
      code: 'deepseek', label: 'DeepSeek', apiType: 'openai',
      baseUrl: 'https://api.deepseek.com',
      models: ['deepseek-chat', 'deepseek-reasoner'],
    },
    {
      code: 'openrouter', label: 'OpenRouter', apiType: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      models: ['deepseek/deepseek-chat-v3-0324', 'google/gemini-2.5-flash', 'anthropic/claude-sonnet-4.6', 'openai/gpt-4.1-mini'],
    },
    {
      code: 'gemini', label: 'Gemini', apiType: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    },
    {
      code: 'openai', label: 'OpenAI', apiType: 'openai',
      baseUrl: 'https://api.openai.com/v1', models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4.1-nano'],
    },
    {
      code: 'anthropic', label: 'Claude', apiType: 'anthropic',
      baseUrl: 'https://api.anthropic.com', models: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
    },
    {
      code: 'bailian', label: '阿里百炼（千问）', apiType: 'openai',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
      regions: [
        { label: '中国内地（北京）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
        { label: '国际节点（新加坡）', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
      ],
      regionHint: '北京与新加坡的密钥不互通，请选择申请密钥时的地域。',
    },
    { code: 'custom', label: '自定义 OpenAI 兼容', group: 'compatible', apiType: 'openai', baseUrl: '', models: [] },
  ].map(p => ({ kind: 'text', group: 'llm', ...p, defaultModel: p.models[0] || '' }));
  const defaultText = textPresets.find(p => p.code === 'deepseek');

  LT.DEFAULTS = {
    uiTheme: 'system', // 设置页和弹窗共用，跟随系统或手动选择深浅色
    apiKeys: '', // 英文逗号分隔多个，会话开始时随机选一个
    baseUrl: LT.DEFAULT_BASE_URL,
    liveProvider: 'gemini',
    liveProviderId: '', // 直播功能绑定统一提供商配置
    qwenWorkspaceHost: '', // 只存工作空间域名，不存用户专属地址到源码
    qwenApiKey: '',
    generateLiveContext: true, // 开播前用选中的文字模型整理短背景和术语
    liveContextProviderId: '', // AI 整理独立选用；首次读取旧设置时保留原来的接口选择
    liveContextTimeoutSeconds: 60, // 包含连接、模型等待和收完整个回答
    debugLogLevel: 'off', // 显式开启后才把直播诊断记录写入本机扩展存储
    enableChatTranslation: false, // YouTube 聊天：默认 Chrome 本机翻译，也可显式选择文字接口
    chatProviderId: 'local',
    chatModel: '',
    enableCommentTranslation: false, // YouTube 评论：独立选用文字接口
    autoTranslateComments: true, // 开启评论翻译后，默认随滚动自动翻译当前可见评论
    commentTranslationStyle: 'plain',
    chatTranslationStyle: 'plain',
    commentTranslationColor: '#3478b8',
    chatTranslationColor: '#3478b8',
    ttsProvider: 'microsoft',
    ttsProviderId: '', // 朗读功能绑定统一提供商配置
    ttsMicrosoftJaVoice: 'ja-JP-NanamiNeural',
    ttsMicrosoftEnVoice: 'en-US-JennyNeural',
    ttsGeminiApiKey: '',
    ttsGeminiReuseKey: true,
    ttsGeminiBaseUrl: 'https://generativelanguage.googleapis.com',
    ttsGeminiModel: 'gemini-3.1-flash-tts-preview',
    ttsGeminiVoice: 'Kore',
    ttsRate: 1,
    selectionProviderId: '', // 划词翻译独立选用文字模型；旧设置首次沿用整片字幕模型
    commentProviderId: '', // 评论独立选用文字接口；旧设置首次沿用整片字幕接口
    selectionModel: '',
    commentModel: '',
    liveContextModel: '',

    sourceLang: 'ja',
    targetLang: 'zh',
    sceneId: 'general',
    scenes: LT.DEFAULT_SCENES,

    autoStartLive: true, // 打开直播页自动开始
    useMetadata: true, // 实时提示词或开播术语整理、整片字幕的标题/简介资料
    metadataLimit: 1200, // 简介截断长度
    manualContext: '', // 用户手填的长期背景（人名表等）

    echoTargetLanguage: true,
    rotateSeconds: 505,
    stabIdleMs: 2500,
    stabMaxChars: 42,

    captionLines: 2, // 保留几行已确认字幕（只影响实时翻译）
    captionScale: 1.0,
    captionBottom: 11, // 距播放器底部百分比
    captionOpacity: 60, // 背景不透明度 %
    // 显示模式只决定显示哪些行，不会停止正在进行的翻译；仅原文也要先有任务或缓存
    captionDisplayMode: 'translationOnly', // bilingual | translationOnly | originalOnly
    captionTranslationPosition: 'above', // 双语时译文在原文的上方还是下方：above | below
    captionFont: 'player', // 见 LT.CAPTION_FONTS
    captionWeight: 400, // 300 - 700
    captionColor: '#ffffff', // 译文颜色
    captionSourceColor: '#cfd8dc', // 原文颜色
    captionSourceScale: 0.78, // 原文字号相对译文的比例
    pauseOnAd: true,

    // ---- 文字接口保存连接与当前默认模型；默认一套主力通吃全局，进阶可按功能单独覆盖 ----
    providers: [
      {
        id: 'p-deepseek',
        name: '',
        kind: 'text',
        preset: 'deepseek',
        apiType: defaultText.apiType,
        baseUrl: defaultText.baseUrl,
        apiKey: '',
        defaultModel: defaultText.defaultModel,
        models: [...defaultText.models],
        concurrency: 3,
        requestPath: 'auto',
      },
    ],
    defaultTextProviderId: 'p-deepseek',
    defaultTextModel: defaultText.defaultModel,
    // 各文字功能取值：default（跟随主力文字模型）| custom（单独指定）| local（仅弹幕：Chrome 本地免费翻译）
    textPurposeModes: {
      subs: 'default',
      context: 'default',
      comment: 'default',
      selection: 'default',
      chat: 'local',
    },
    subsProviderId: 'p-deepseek',
    subsModel: defaultText.defaultModel,
    autoShowCached: true, // 打开已翻译过的视频时自动显示缓存字幕
    subsExtraInstruction: '', // 只对整片字幕有意义的附加指令（错听规律、术语表），进系统提示词和缓存指纹

    // ---- 视频翻译：步骤 1 原文获取与自建 VPS 云端音频转写（默认免服务端直读 YouTube 字幕轨） ----
    videoTranscriptMode: 'youtube', // youtube（仅 YouTube 字幕轨，免服务端默认）| auto（人工字幕优先，无则 VPS）| vps（始终 VPS）
    videoAsrBaseUrl: '', // 自建 VPS 转写服务地址，如 https://asr.example.com
    videoAsrToken: '', // Bearer 访问令牌；明文存在本机，默认备份自动剔除
    videoAsrModel: '', // 选用的后端转写模型 ID（留空则使用 VPS 默认模型）
    videoAsrModels: [], // 最近一次从 VPS /api/models 同步到的模型清单 [{ id, label, provider, description }]
    videoAsrSendContext: true, // 提交转写时附带视频标题、简介与长期背景，辅助专名识别
  };

  // ---------- 视频翻译原文获取策略 ----------
  LT.VIDEO_TRANSCRIPT_MODES = [
    {
      code: 'youtube',
      label: 'YouTube 自带字幕',
      badge: '免服务端·默认',
      description: '直接读取 YouTube 人工或自动字幕轨并重新语义断句，无需自建服务器，即开即用。',
    },
    {
      code: 'auto',
      label: '智能优先（VPS 补位）',
      badge: '进阶',
      description: '优先读取人工字幕；仅自动字幕或无字幕时，交由你的自建 VPS 云端转写音频。',
    },
    {
      code: 'vps',
      label: '强制 VPS 云端转写',
      badge: '高精',
      description: '跳过 YouTube 自带字幕，始终把视频链接发给自建 VPS 下载音频并高精度转写。',
    },
  ];

  // ---------- 字幕外观 ----------
  LT.CAPTION_DISPLAY_MODES = [
    { code: 'bilingual', label: '双语' },
    { code: 'translationOnly', label: '仅译文' },
    { code: 'originalOnly', label: '仅原文' },
  ];
  // 只写 font-family 栈，不下载字体；机器上没有的字体自动落到后面的候选
  LT.CAPTION_FONTS = [
    { code: 'player', label: '跟随播放器', family: "Roboto, 'YouTube Noto', 'Microsoft YaHei', system-ui, sans-serif" },
    {
      code: 'sans',
      label: '黑体（思源 / Noto Sans）',
      family: "'Noto Sans CJK SC', 'Noto Sans SC', 'Source Han Sans SC', 'Noto Sans JP', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    },
    {
      code: 'serif',
      label: '宋体（思源 / Noto Serif）',
      family: "'Noto Serif CJK SC', 'Noto Serif SC', 'Source Han Serif SC', 'Noto Serif JP', 'Songti SC', SimSun, serif",
    },
    { code: 'system', label: '系统默认', family: "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif" },
  ];

  // ---------- 文字服务商预设与专用固定引擎 ----------
  LT.TEXT_API_TYPES = [
    { code: 'openai', label: 'OpenAI 兼容（/chat/completions）' },
    { code: 'gemini', label: 'Gemini 原生（generateContent）' },
    { code: 'anthropic', label: 'Claude 原生（/v1/messages）' },
  ];
  LT.PROVIDER_PRESETS = [
    ...textPresets,
    { code: 'gemini-live', label: 'Gemini 4 实时同传', kind: 'live', fixed: true, baseUrl: LT.DEFAULT_BASE_URL, model: LT.MODEL, group: 'live' },
    { code: 'qwen-live', label: '千问 3.8 实时同传', kind: 'live', fixed: true, model: LT.QWEN_MODEL, group: 'live' },
    { code: 'microsoft-tts', label: '微软 Neural 语音', kind: 'speech', fixed: true, group: 'speech' },
    { code: 'gemini-tts', label: 'Gemini 语音合成', kind: 'speech', fixed: true, baseUrl: 'https://generativelanguage.googleapis.com', model: LT.DEFAULTS.ttsGeminiModel, group: 'speech' },
  ];
  LT.GEMINI_TTS_MODELS = [
    { code: 'gemini-3.1-flash-tts-preview', label: 'gemini-3.1-flash-tts-preview（默认推荐 · 快速自然）' },
    { code: 'gemini-2.5-flash-preview-tts', label: 'gemini-2.5-flash-preview-tts（稳定版 Flash TTS）' },
    { code: 'gemini-2.5-pro-preview-tts', label: 'gemini-2.5-pro-preview-tts（高表现力 Pro TTS）' },
  ];
  LT.TEXT_DEFAULT_BASE = {
    gemini: 'https://generativelanguage.googleapis.com',
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com',
  };
  LT.TEXT_REQUEST_PATHS = [
    { code: 'auto', label: '自动（先直连，失败改后台转发）' },
    { code: 'direct', label: '只页面直连' },
    { code: 'relay', label: '只经扩展后台转发' },
  ];
  LT.SUBS = {
    SEG_VERSION: 1, // 分句规则版本，进缓存指纹；改 segmenter 规则要升号
    CHUNK_SCHEDULE_SEC: [60, 180, 300, 1200], // 渐进分块时长（秒）：1分 → 3分 → 5分 → 后续每块 20 分钟，与 VPS 切段同频
    CHUNK_UNITS: 1000, // 单块条数安全上限（20 分钟常规 500~700 条，仅防极端超密文本）
    CHUNK_CHARS: 30000, // 单块原文字符安全上限
    CONTEXT_UNITS: 15, // 每块附带的前后参考条数
    HEAD_UNITS: 40, // 直接跳到大块中间时先翻眼前条数，让当前位置先出字幕；首段短块不拆
    MIN_SPLIT_UNITS: 8, // 输出截断时拆块的最小粒度
    MAX_RETRIES: 3, // 单次请求报错后的最多重试次数（429 限流额外宽限）
    MAX_ATTEMPTS: 4, // 单个区间的最多尝试次数（首次 + 最多 3 次重试）
    BACKOFF_MS: 3000, // 重试退避基数
    REQUEST_TIMEOUT_MS: 300000, // 整个文字模型请求的等待上限（5 分钟，容纳 20 分钟大块完整流式输出）
  };
  LT.RELAY_PORT = 'lt-relay'; // 内容脚本 ↔ Service Worker 的请求转发端口

  // ---------- 消息类型 ----------
  LT.MSG = {
    QUERY_STATUS: 'lt:query-status',
    STATUS: 'lt:status',
    START: 'lt:start',
    STOP: 'lt:stop',
    TOGGLE: 'lt:toggle',
    SETTINGS_CHANGED: 'lt:settings-changed',
    SET_TEMP_CONTEXT: 'lt:set-temp-context',
    QUERY_LIVE_CONTEXT: 'lt:query-live-context',
    PREVIEW_LIVE_CONTEXT: 'lt:preview-live-context',
    QUERY_TEXT_STATUS: 'lt:query-text-status',
    TRANSLATE_VISIBLE_COMMENTS: 'lt:translate-visible-comments',
    CANCEL_COMMENT_TRANSLATION: 'lt:cancel-comment-translation',
    CHAT_STATUS: 'lt:chat-status',
    QUERY_CHAT_STATUS: 'lt:query-chat-status',
    PREPARE_CHAT: 'lt:prepare-chat',
    // 整片字幕
    VS_START: 'lt:vs-start', // payload: { force?: boolean }
    VS_CANCEL: 'lt:vs-cancel',
    VS_SET_VISIBLE: 'lt:vs-set-visible', // payload: boolean
    LIVE_SET_VISIBLE: 'lt:live-set-visible', // payload: boolean
    VS_CLEAR: 'lt:vs-clear', // 删除当前视频的缓存
    DIAGNOSE: 'lt:diagnose', // 真机原型诊断：检查播放器容器、全屏节点、音频旁路与字幕轨读取
  };

  // 页面桥（MAIN world）与内容脚本之间的 window.postMessage 协议
  LT.BRIDGE = {
    REQ: 'lt-bridge:request',
    META: 'lt-bridge:meta',
    // 请求种类（page-bridge.js 里不能引用 LT，字符串要手动对上）
    KIND_META: 'meta',
    KIND_TRACKS: 'tracks',
    KIND_CAPTIONS: 'captions',
    KIND_CANCEL: 'cancel', // 放弃进行中的字幕读取并恢复 CC
  };
})();
