/** 配置引导只检查填写和浏览器权限，不把已保存的 Key 当成账号验证成功。 */
globalThis.LT = globalThis.LT || {};
(() => {
  const LT = globalThis.LT;
  LT.OptionsUI = LT.OptionsUI || {};
  function httpOrigins(value) {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol)) return null;
      return [LT.Settings.hostPattern(url.href)];
    } catch (_) { return null; }
  }
  function connectionState(settings, kind, id, selectedModel) {
    const missing = [];
    let origins = [], label = '文字接口';
    const route = '#models/providers';
    if (kind === 'live') label = '实时翻译接口';
    if (kind === 'speech') label = '朗读接口';
    let provider;
    try {
      provider = kind === 'text' ? LT.Settings.provider(settings, id) : LT.Settings.serviceProvider(settings, kind, id);
    } catch (_) {
      return { complete: false, origins, missing: ['选择对应类型的提供商'], route, label };
    }
    if (provider.enabled === false) missing.push('启用提供商');
    if (kind === 'live') {
      if (provider.preset === 'qwen-live') {
        if (!provider.apiKey) missing.push('Key');
        if (!/^[a-z0-9-]+\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/i.test(provider.workspaceHost)) missing.push('业务空间域名');
        origins = ['<all_urls>'];
      } else {
        const ownKey = String(provider.apiKey || '').split(',').some(key => key.trim());
        const sharedGeminiKey =
          LT.Settings.providersFor(settings, 'text').some(p => p.enabled !== false && p.apiType === 'gemini' && p.apiKey);
        if (!ownKey && !sharedGeminiKey) missing.push('Key');
        try { if (!['wss:', 'ws:'].includes(new URL(provider.baseUrl).protocol)) missing.push('连接地址'); }
        catch (_) { missing.push('连接地址'); }
      }
    } else if (kind === 'speech') {
      if (provider.preset !== 'microsoft-tts') {
        const reused = provider.reuseKey && (LT.Settings.keyList(settings).length ||
          LT.Settings.providersFor(settings, 'text').some(p => p.enabled !== false && p.apiType === 'gemini' && p.apiKey));
        if (provider.reuseKey ? !reused : !provider.apiKey) missing.push('Key');
        if (!provider.model) missing.push('模型');
        origins = httpOrigins(provider.baseUrl);
        if (!origins) { missing.push('接口地址'); origins = []; }
      }
    } else {
      const liveGeminiKey = LT.Settings.providersFor(settings, 'live')
        .some(p => p.enabled !== false && p.preset === 'gemini-live' && String(p.apiKey || '').split(',').some(k => k.trim()));
      const otherTextGeminiKey = LT.Settings.providersFor(settings, 'text')
        .some(p => p.id !== provider.id && p.enabled !== false && p.apiType === 'gemini' && p.apiKey);
      if (!provider.apiKey && !Object.keys(provider.headers).length && !(provider.apiType === 'gemini' && (liveGeminiKey || otherTextGeminiKey || LT.Settings.keyList(settings).length))) missing.push('Key');
      if (LT.Settings.headerError(provider.headers)) missing.push('有效请求头');
      const effectiveModel = selectedModel !== undefined ? selectedModel : provider.defaultModel;
      if (selectedModel !== null && !String(effectiveModel || '').replace(/^models\//, '')) missing.push('模型');
      origins = httpOrigins(provider.baseUrl || LT.TEXT_DEFAULT_BASE[provider.apiType]);
      if (!origins) { missing.push('接口地址'); origins = []; }
    }
    return { complete: missing.length === 0, origins, missing, route: kind === 'live' ? '#models/live' : kind === 'speech' ? '#models/speech' : '#models/text', label };
  }
  // 签名只保留在设置页内存中；不导出、不记录日志，也不显示凭据。
  function providerSignature(settings, id) {
    const provider = settings.providers.find(p => p.id === id) || LT.Settings.provider(settings, id);
    const reuse = provider.kind === 'speech' ? provider.reuseKey : provider.apiType === 'gemini' && !provider.apiKey;
    return JSON.stringify([provider, reuse ? LT.Settings.keyList(settings) : [],
      provider.kind === 'speech' && reuse ? LT.Settings.providersFor(settings, 'text').filter(p => p.enabled !== false && p.apiType === 'gemini').map(p => p.apiKey) : []]);
  }
  /** 检查视频翻译的 VPS 云端转写配置状态（方案一：VPS 只转写原文，不替代文字翻译模型）。 */
  function videoAsrState(settings) {
    const mode = settings.videoTranscriptMode || 'auto';
    const baseUrl = String(settings.videoAsrBaseUrl || '').trim();
    const label = 'VPS 云端转写';
    const route = '#video';
    if (mode === 'youtube') {
      return { mode, enabled: false, required: false, configured: false, complete: true, origins: [], missing: [], route, label };
    }
    if (!baseUrl) {
      return {
        mode,
        enabled: true,
        required: mode === 'vps',
        configured: false,
        complete: mode !== 'vps',
        origins: [],
        missing: ['VPS 服务地址'],
        route,
        label,
      };
    }
    const origins = httpOrigins(baseUrl);
    if (!origins) {
      return {
        mode,
        enabled: true,
        required: mode === 'vps',
        configured: false,
        complete: false,
        origins: [],
        missing: ['有效的 VPS 地址'],
        route,
        label,
      };
    }
    return { mode, enabled: true, required: mode === 'vps', configured: true, complete: true, origins, missing: [], route, label };
  }
  LT.OptionsUI.connectionState = connectionState;
  LT.OptionsUI.providerSignature = providerSignature;
  LT.OptionsUI.videoAsrState = videoAsrState;
})();
