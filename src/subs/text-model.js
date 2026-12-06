/**
 * 文字翻译模型客户端：Gemini generateContent、OpenAI 兼容 chat/completions 与 Claude（Anthropic Messages）。
 * 只负责一次请求：拼请求、发出去、把流式响应合成完整文本和结束原因。重试与分块在 video-subs.js。
 * 另外提供设置页用的三件事：查模型信息（不花额度）、列出可用模型、按翻译的完整路径做一次生成测试。
 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  const PROBE_TIMEOUT_MS = 15000;

  class RequestError extends Error {
    constructor(message, { status = 0, retryAfterMs = 0, fatal = false, retryable = false } = {}) {
      super(message);
      this.name = 'RequestError';
      this.status = status;
      this.retryAfterMs = retryAfterMs;
      this.fatal = fatal;
      this.retryable = retryable;
    }
  }

  /**
   * 从设置里整理出本次任务用的模型配置；传 providerId 可取指定的一套。
   * Gemini 没单独填 Key 时复用 Live 的 Key；模型名允许带 models/ 前缀，这里去掉。
   */
  function resolve(settings, providerId, selectedModel) {
    const p = LT.Settings.provider(settings, providerId);
    if (p.enabled === false) throw new Error(`提供商「${p.name || p.id}」已停用，请在设置中启用或选择其他提供商`);
    const apiType = LT.Settings.textApiType(p.apiType);
    const baseUrl = String(p.baseUrl || LT.TEXT_DEFAULT_BASE[apiType]).replace(/\/+$/, '');
    let key = String(p.apiKey || '').trim();
    let keySource = 'provider';
    if (!key && apiType === 'gemini') {
      key = LT.Settings.pickKey(settings);
      keySource = 'live';
    }
    let model = String(selectedModel === undefined ? p.model || '' : selectedModel).trim();
    if (apiType === 'gemini') model = model.replace(/^models\//, '');
    return {
      id: p.id,
      name: p.name || (LT.TEXT_API_TYPES.find((t) => t.code === apiType) || {}).label || apiType,
      apiType,
      baseUrl,
      key,
      keySource,
      headers: LT.Settings.normalizeHeaders(p.headers),
      model,
      concurrency: p.concurrency,
      path: p.requestPath || 'auto',
    };
  }

  const hasCredentials = (config) => !!config.key || Object.keys(config.headers || {}).length > 0;

  /** 自定义请求头覆盖同名默认头，所有查询和生成共用这一份鉴权。 */
  function requestHeaders(config, json = false) {
    const headers = json ? { 'content-type': 'application/json' } : {};
    if (config.apiType === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
      // 内容脚本从 YouTube 页面直连时，Anthropic 要求显式声明才放行跨域。
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
    }
    if (config.key) {
      if (config.apiType === 'openai') headers.authorization = `Bearer ${config.key}`;
      else if (config.apiType === 'anthropic') headers['x-api-key'] = config.key;
      else headers['x-goog-api-key'] = config.key;
    }
    return { ...headers, ...config.headers };
  }

  function buildRequest(config, system, user, stream = true) {
    if (config.apiType === 'openai') {
      return {
        url: `${config.baseUrl}/chat/completions`,
        headers: requestHeaders(config, true),
        body: JSON.stringify({
          model: config.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          stream: !!stream,
          temperature: 0.4,
        }),
      };
    }
    if (config.apiType === 'anthropic') {
      // 较新的 Claude 模型拒绝非默认采样参数；非流式下 Anthropic SDK 限制 max_tokens <= 21333。
      return {
        url: `${config.baseUrl}/v1/messages`,
        headers: requestHeaders(config, true),
        body: JSON.stringify({
          model: config.model,
          max_tokens: stream ? 32768 : 16384,
          system,
          messages: [{ role: 'user', content: user }],
          stream: !!stream,
        }),
      };
    }
    const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    return {
      url: `${config.baseUrl}/v1beta/models/${encodeURIComponent(config.model)}:${action}`,
      headers: requestHeaders(config, true),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.4 },
      }),
    };
  }

  /** 把流式事件合成文本；三种协议的事件结构不同，其他兼容接口按 OpenAI 处理。 */
  function collect(apiType, events) {
    let text = '';
    let finishReason = '';
    let error = '';
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (apiType === 'openai') {
        const choice = Array.isArray(ev.choices) ? ev.choices[0] : null;
        if (!choice) continue;
        const delta = choice.delta || choice.message || {};
        if (typeof delta.content === 'string') text += delta.content;
        if (choice.finish_reason) finishReason = choice.finish_reason;
      } else if (apiType === 'anthropic') {
        // 流式只取 text_delta，跳过思考块；非流式响应是一整个 message 对象。
        if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') text += ev.delta.text || '';
        else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) finishReason = ev.delta.stop_reason;
        else if ((ev.type === 'message' || !ev.type) && Array.isArray(ev.content)) {
          for (const block of ev.content) if (block && block.type === 'text') text += block.text || '';
          if (ev.stop_reason) finishReason = ev.stop_reason;
        } else if (ev.type === 'error') error = (ev.error && (ev.error.message || ev.error.type)) || '流式响应中断';
      } else {
        const cand = Array.isArray(ev.candidates) ? ev.candidates[0] : null;
        if (!cand) continue;
        const parts = (cand.content && cand.content.parts) || [];
        for (const p of parts) if (typeof p.text === 'string' && !p.thought) text += p.text;
        if (cand.finishReason) finishReason = cand.finishReason;
      }
    }
    return { text, finishReason, error };
  }

  function parseRetryAfter(header, body) {
    const sec = Number(header);
    if (header && Number.isFinite(sec)) return Math.max(1000, sec * 1000);
    const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body || '');
    if (m) return Math.max(1000, Number(m[1]) * 1000);
    return 0;
  }

  function errorMessage(status, body) {
    let detail = '';
    try {
      const o = JSON.parse(body);
      const e = Array.isArray(o) ? o[0] && o[0].error : o && o.error;
      detail = (e && (e.message || e.status)) || '';
    } catch (_) {
      detail = String(body || '').slice(0, 160);
    }
    let hint = `HTTP ${status}`;
    if (status === 401 || status === 403) hint = 'API Key 无效或没有该模型的权限';
    else if (status === 404) hint = '模型名不存在或接口地址不对';
    else if (status === 429) hint = '触发限流';
    else if (status === 400) hint = '请求被拒绝';
    else if (status === 529) hint = '服务过载';
    return detail ? `${hint}：${detail}` : hint;
  }

  function checkConfig(config) {
    if (!hasCredentials(config)) throw new RequestError('未配置 API Key 或鉴权请求头，请在扩展设置里填写', { fatal: true });
    const invalidHeader = LT.Settings.headerError(config.headers || {});
    if (invalidHeader) throw new RequestError(invalidHeader, { fatal: true });
    try {
      new URL(config.baseUrl); // eslint-disable-line no-new
    } catch (_) {
      throw new RequestError(`接口地址无效：${config.baseUrl}`, { fatal: true });
    }
  }

  /**
   * @param {{config:object, system:string, user:string, signal?:AbortSignal, timeoutMs?:number, onText?:(partial:string)=>void, stream?:boolean}} args
   * @returns {Promise<{text:string, finishReason:string, via:string}>}
   */
  async function translate({ config, system, user, signal, timeoutMs, onText, stream = true }) {
    checkConfig(config);
    if (!config.model) throw new RequestError('未填写文字模型名，请在扩展设置里填写', { fatal: true });
    const useStream = typeof onText === 'function' ? true : !!stream;
    const req = buildRequest(config, system, user, useStream);
    let lastLength = 0;
    const onChunk = typeof onText === 'function' ? (raw) => {
      const partial = collect(config.apiType, LT.Net.parseSse(raw));
      if (!partial.error && partial.text.length > lastLength) {
        lastLength = partial.text.length;
        onText(partial.text);
      }
    } : undefined;
    const res = await LT.Net.post({ ...req, signal, timeoutMs, path: config.path, ...(onChunk ? { onChunk } : {}) });
    if (!res.ok) {
      const retryAfterMs = res.status === 429 ? parseRetryAfter(res.retryAfter, res.text) : 0;
      const fatal = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404;
      throw new RequestError(errorMessage(res.status, res.text), { status: res.status, retryAfterMs, fatal });
    }
    const out = collect(config.apiType, LT.Net.parseSse(res.text));
    // Claude 可能在 HTTP 200 后的流里报错（如过载），或网关返回空响应，均按可重试处理。
    if (out.error) throw new RequestError(`流式响应中断：${out.error}`, { status: res.status, retryable: true });
    if (!out.text.trim()) throw new RequestError('模型没有返回内容', { status: res.status, retryable: true });
    return { text: out.text, finishReason: out.finishReason, via: res.via };
  }

  // ---------- 设置页用：查模型、列模型、生成测试 ----------

  /** 从模型列表响应里取模型名；Gemini 只留支持 generateContent 的，并去掉 models/ 前缀。 */
  function modelIds(apiType, text) {
    let o;
    try {
      o = JSON.parse(text);
    } catch (_) {
      return [];
    }
    if (apiType === 'openai' || apiType === 'anthropic') {
      return (Array.isArray(o && o.data) ? o.data : [])
        .map((m) => m && m.id)
        .filter((id) => typeof id === 'string' && id);
    }
    return (Array.isArray(o && o.models) ? o.models : [])
      .filter((m) => m && (!Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }

  function listRequest(config) {
    if (config.apiType === 'openai') return { url: `${config.baseUrl}/models`, headers: requestHeaders(config) };
    if (config.apiType === 'anthropic') return { url: `${config.baseUrl}/v1/models?limit=1000`, headers: requestHeaders(config) };
    return { url: `${config.baseUrl}/v1beta/models?pageSize=200`, headers: requestHeaders(config) };
  }

  /** 列出账号实际可用的模型名。 */
  async function listModels(config, signal) {
    checkConfig(config);
    const res = await LT.Net.request({ method: 'GET', ...listRequest(config), signal, path: config.path, timeoutMs: PROBE_TIMEOUT_MS });
    if (!res.ok) throw new RequestError(errorMessage(res.status, res.text), { status: res.status });
    return modelIds(config.apiType, res.text);
  }

  /**
   * 第一级测试：只查模型信息或模型列表，不消耗生成额度。
   * 通过只说明 Key 能访问查询接口、模型名存在；不证明生成请求、额度和流式响应可用。
   * @returns {Promise<{ok:boolean, message:string, ms:number, via?:string, models?:string[], listed?:boolean}>}
   */
  async function probe(config, signal) {
    const t0 = Date.now();
    checkConfig(config);
    const ms = () => Date.now() - t0;
    if (config.apiType === 'gemini' && config.model) {
      const res = await LT.Net.request({
        method: 'GET',
        url: `${config.baseUrl}/v1beta/models/${encodeURIComponent(config.model)}`,
        headers: requestHeaders(config),
        signal,
        path: config.path,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      if (!res.ok) return { ok: false, ms: ms(), via: res.via, message: errorMessage(res.status, res.text) };
      let name = '';
      try {
        const o = JSON.parse(res.text);
        name = o.displayName || '';
      } catch (_) {
        /* 不是 JSON 也算通过，状态码已经是 200 */
      }
      return { ok: true, ms: ms(), via: res.via, message: `连接及模型查询通过${name ? `：${name}` : ''}` };
    }
    const res = await LT.Net.request({ method: 'GET', ...listRequest(config), signal, path: config.path, timeoutMs: PROBE_TIMEOUT_MS });
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return { ok: false, ms: ms(), via: res.via, message: '接口不提供模型列表，请用「生成测试」验证' };
    }
    if (!res.ok) return { ok: false, ms: ms(), via: res.via, message: errorMessage(res.status, res.text) };
    const models = modelIds(config.apiType, res.text);
    if (!config.model) {
      return { ok: true, ms: ms(), via: res.via, models, message: `连接通过，共 ${models.length} 个可用模型；还没填模型名` };
    }
    const listed = models.includes(config.model);
    return {
      ok: true,
      ms: ms(),
      via: res.via,
      models,
      listed,
      message: listed
        ? `连接及模型查询通过（列表共 ${models.length} 个）`
        : `连接通过，但列表里没有该模型（共 ${models.length} 个），仍可能可用`,
    };
  }

  /** 第二级测试：走和翻译完全相同的请求路径发一条极短请求，会消耗少量额度。 */
  async function generateTest(config, signal) {
    const t0 = Date.now();
    const out = await translate({
      config,
      system: '你是字幕翻译助手。收到「编号<TAB>原文」后，只输出「编号<TAB>中文译文」一行，不要输出其他内容。',
      user: '1\tこんにちは',
      signal,
    });
    return { ok: true, ms: Date.now() - t0, via: out.via, sample: out.text.trim().replace(/\s+/g, ' ').slice(0, 40) };
  }

  LT.TextModel = { RequestError, resolve, hasCredentials, buildRequest, collect, translate, modelIds, listModels, probe, generateTest };
})();
