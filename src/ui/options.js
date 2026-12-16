/**
 * 设置页总控：分区导航、三分类模型/引擎管理（文字翻译模型 / 专用直播同传引擎 / 专用语音朗读引擎）、
 * 连接管理、各功能独立选模、视频转写源与配置引导。
 */
(() => {
  const LT = globalThis.LT;
  const $ = (id) => document.getElementById(id);

  let settings = LT.DEFAULTS;
  let saveTimer = null;
  let saveQueue = Promise.resolve();
  let pendingThemeRevision = null;
  let currentPage = 'models', currentEngineTab = 'text', appearanceTab = 'caption', setupRevision = 0;
  const testedProviders = new Map();

  const PAGES = ['models', 'general', 'live', 'video', 'text', 'speech', 'style', 'data', 'about'];
  const PAGE_TITLES = {
    models: 'API 与模型', general: '语言与背景', live: '直播实时翻译',
    video: '视频翻译', text: '聊天与评论', speech: '划词与朗读',
    style: '外观', data: '数据与备份', about: '高级与关于',
  };
  const PAGE_KEY = 'lt-options-page';
  const TEXT_FIELDS = ['manualContext', 'videoAsrBaseUrl', 'videoAsrToken'];
  const SELECT_OPTIONS = {
    uiTheme: [
      { code: 'system', label: '跟随系统（默认）' },
      { code: 'light', label: '浅色' },
      { code: 'dark', label: '深色' },
    ],
    debugLogLevel: LT.LOG_LEVELS,
    sourceLang: LT.SOURCE_LANGS,
    targetLang: LT.TARGET_LANGS,
    liveContextTimeoutSeconds: [
      { code: '30', label: '30 秒' },
      { code: '60', label: '60 秒（默认）' },
      { code: '120', label: '120 秒' },
    ],
  };

  const TEXT_PURPOSES = [
    { id: 'subs', title: '视频字幕', providerField: 'subsProviderId', modelField: 'subsModel', stateId: 'subsSetupState' },
    { id: 'context', title: '直播背景整理', providerField: 'liveContextProviderId', modelField: 'liveContextModel', stateId: 'contextSetupState' },
    { id: 'comment', title: '评论翻译', providerField: 'commentProviderId', modelField: 'commentModel', stateId: 'commentSetupState' },
    { id: 'selection', title: '划词翻译', providerField: 'selectionProviderId', modelField: 'selectionModel', stateId: 'selectionSetupState' },
    { id: 'chat', title: '直播弹幕', providerField: 'chatProviderId', modelField: 'chatModel', stateId: 'chatSetupState' },
  ];

  const featureModels = [];
  let liveQwenAccess = null;
  let ttsGemAccess = null;
  let videoAsrAccess = null;
  let videoAsrTestRev = 0;
  let videoAsrTestController = null;
  let videoAsrLive = { state: 'idle', text: '未检测' };
  let videoAsrDefaultModel = '';
  let videoAsrAuthorized = true;

  const CHECK_FIELDS = ['autoStartLive', 'pauseOnAd', 'useMetadata', 'echoTargetLanguage', 'generateLiveContext',
    'autoShowCached', 'videoAsrSendContext', 'enableChatTranslation', 'enableCommentTranslation', 'autoTranslateComments'];
  const RANGE_FIELDS = ['metadataLimit', 'rotateSeconds', 'stabIdleMs', 'stabMaxChars'];

  // ---------- 辅助查询 ----------

  function providerName(provider) {
    if (!provider) return '未选择服务商';
    return provider.name || LT.PROVIDER_PRESETS.find(item => item.code === provider.preset)?.label || '自定义接口';
  }

  function fixedProvider(presetCode, createIfMissing = false) {
    let found = settings.providers.find(p => p.preset === presetCode);
    if (!found && createIfMissing) {
      found = LT.Settings.newProvider({ preset: presetCode });
      settings.providers.push(found);
    }
    return found;
  }

  // ---------- 保存 ----------

  function flashSaved() {
    const el = $('saved');
    el.textContent = '已保存';
    el.classList.add('flash');
    clearTimeout(flashSaved.t);
    flashSaved.t = setTimeout(() => {
      el.textContent = '改动即时保存';
      el.classList.remove('flash');
    }, 1200);
  }

  async function notifyTabs() {
    try {
      const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'] });
      for (const tab of tabs) {
        if (tab.id != null) chrome.tabs.sendMessage(tab.id, { type: LT.MSG.SETTINGS_CHANGED }).catch(() => {});
      }
    } catch (_) { /* 无打开的 YouTube 标签页 */ }
  }

  function queueSave(patch) {
    Object.assign(settings, patch);
    if (Object.hasOwn(patch, 'uiTheme')) pendingThemeRevision = LT.UITheme.apply(settings.uiTheme);
    renderLiveEngine();
    renderSpeechEngine();
    renderLiveProvider();
    renderVideoAsr();
    renderVideoAsrModels();
    speech.render?.();
    renderPreview();
    renderFeatureModels();
    renderSetup();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const snapshot = { ...settings };
      const themeRevision = pendingThemeRevision;
      saveQueue = saveQueue.then(async () => {
        try {
          const saved = await LT.Settings.save(snapshot);
          if (themeRevision !== null && pendingThemeRevision === themeRevision) {
            pendingThemeRevision = null;
            LT.UITheme.settle(themeRevision, saved.uiTheme);
          }
          flashSaved();
          notifyTabs();
        } catch (_) {
          if (themeRevision !== null && pendingThemeRevision === themeRevision) {
            const saved = await LT.Settings.load().catch(() => LT.DEFAULTS);
            if (pendingThemeRevision === themeRevision) {
              pendingThemeRevision = null;
              settings.uiTheme = saved.uiTheme;
              $('uiTheme').value = saved.uiTheme;
              LT.UITheme.settle(themeRevision, saved.uiTheme);
            }
          }
          $('saved').textContent = '保存失败，请重试';
        }
      });
    }, 250);
  }

  function renderLiveProvider() {
    const snapshot = LT.Settings.normalize(settings);
    $('geminiPromptPreview').classList.toggle('hidden', snapshot.liveProvider === 'qwen');
    $('qwenModeHint').classList.toggle('hidden', snapshot.liveProvider !== 'qwen');
  }

  async function replaceSettings(next) {
    clearTimeout(saveTimer);
    await LT.Settings.save(next);
    notifyTabs();
    location.reload();
  }

  // ---------- 分区导航与三分类引擎 Tab ----------

  function selectEngineTab(tabName) {
    currentEngineTab = ['text', 'live', 'speech'].includes(tabName) ? tabName : 'text';
    for (const [kind, tabId, panelId] of [
      ['text', 'tabModelsText', 'panelModelsText'],
      ['live', 'tabModelsLive', 'panelModelsLive'],
      ['speech', 'tabModelsSpeech', 'panelModelsSpeech'],
    ]) {
      const active = kind === currentEngineTab;
      $(tabId).setAttribute('aria-selected', String(active));
      $(panelId).hidden = !active;
    }
    if (currentEngineTab === 'text') providers.render();
    if (currentEngineTab === 'live') {
      $(settings.liveProviderId === fixedProvider('qwen-live').id ? 'liveQwenConnection' : 'liveGeminiConnection').open = true;
      renderLiveEngine();
      liveQwenAccess?.refresh();
    }
    if (currentEngineTab === 'speech') {
      $('panelModelsSpeech').querySelector('details').open = true;
      renderSpeechEngine();
      ttsGemAccess?.refresh();
    }
  }

  function showPage(name) {
    let [page, subRoute, purposeId] = (name || '').split('/');
    // 旧版功能分配链接直接定位到实际功能页。
    const legacy = page === 'models' && subRoute === 'purpose';
    const target = legacy && ($(`purpose-${purposeId}`) || $(`${purposeId}Engine`));
    if (target) {
      page = target.closest('.page').dataset.page;
      history.replaceState(null, '', `#${page}`);
    }
    if (page === 'models' && subRoute === 'chat') {
      page = 'text';
      history.replaceState(null, '', '#text');
    }
    if (!PAGES.includes(page)) {
      try { page = localStorage.getItem(PAGE_KEY) || 'models'; }
      catch (_) { page = 'models'; }
      if (!PAGES.includes(page)) page = 'models';
    }
    const previousPage = currentPage;
    for (const el of document.querySelectorAll('.page')) el.classList.toggle('active', el.dataset.page === page);
    $('pageTitle').textContent = PAGE_TITLES[page];
    currentPage = page;
    $('mobilePageSelect').value = page;
    document.querySelector('.pages').dataset.pageActive = page;

    if (page !== 'video' && videoAsrTestController) invalidateVideoAsrTest();
    if (page === 'video' && previousPage !== 'video') probeVideoAsr(true);

    for (const a of document.querySelectorAll('.nav a')) {
      if (a.getAttribute('href') !== `#${page}`) { a.removeAttribute('aria-current'); continue; }
      a.setAttribute('aria-current', 'page');
      $('pageIcon').replaceChildren(a.querySelector('svg').cloneNode(true));
      document.querySelector('.pages').dataset.hue = a.dataset.hue;
    }
    try { localStorage.setItem(PAGE_KEY, page); } catch (_) { /* 无痕模式 */ }

    if (page === 'style') showAppearance(appearanceTab);
    if (page === 'data') renderCache();
    if (page === 'about') dataUI.refreshLogs();
    if (page === 'models') selectEngineTab(subRoute);
    if (target) requestAnimationFrame(() => (target.querySelector('select') || target).focus());
    renderSetup();
  }

  function showAppearance(name) {
    appearanceTab = ['caption', 'comment', 'chat'].includes(name) ? name : 'caption';
    for (const button of $('appearanceTabs').querySelectorAll('[data-appearance-tab]')) {
      button.setAttribute('aria-pressed', String(button.dataset.appearanceTab === appearanceTab));
    }
    for (const panel of document.querySelectorAll('[data-appearance-panel]')) {
      panel.hidden = panel.dataset.appearancePanel !== (appearanceTab === 'caption' ? 'caption' : 'text');
    }
    if (appearanceTab === 'caption') style.refresh();
    else textStyle.selectScope(appearanceTab);
  }

  // ---------- 子模块挂载 ----------

  const providers = LT.OptionsUI.mountProviders({
    box: $('providers'),
    list: $('providerList'),
    picker: $('providerPicker'),
    title: $('providerTitle'),
    settings: () => settings,
    save: () => queueSave({}),
    onTest: ({ providerId, signature, settingsSignature, ok }) => {
      try {
        const snapshot = LT.Settings.normalize(settings);
        if (settingsSignature !== LT.OptionsUI.providerSignature(snapshot, providerId)) return;
        const actual = JSON.parse(signature), current = LT.TextModel.resolve(snapshot, providerId, actual.model);
        const provider = snapshot.providers.find(p => p.id === providerId);
        if (!provider) return;
        const keys = provider.apiKey ? [provider.apiKey] : provider.apiType === 'gemini' ? LT.Settings.keyList(snapshot) : [''];
        if (!keys.length) keys.push('');
        const actualKey = actual.key;
        delete actual.key; delete current.key;
        if (!keys.includes(actualKey) || JSON.stringify(actual) !== JSON.stringify(current)) return;
        const testId = `${providerId}/${current.model}`;
        if (ok) testedProviders.set(testId, LT.OptionsUI.providerSignature(snapshot, providerId));
        else testedProviders.delete(testId);
        renderSetup();
      } catch (_) { /* 已作废的测试结果 */ }
    },
  });

  const style = LT.OptionsUI.mountStyle({ $, settings: () => settings, save: queueSave });
  const textStyle = LT.OptionsUI.mountTextStyle({ $, settings: () => settings, save: queueSave });
  const speech = LT.OptionsUI.mountSpeech({
    $,
    settings: () => settings,
    save: queueSave,
    flush: async () => {
      clearTimeout(saveTimer);
      await saveQueue;
      await LT.Settings.save({ ...settings });
    },
  });
  const dataUI = LT.OptionsUI.mountData({
    $,
    settings: () => settings,
    replace: replaceSettings,
    version: chrome.runtime.getManifest().version,
  });

  // ---------- 直播引擎 ----------

  function mountLiveEngine() {
    $('liveEngine').addEventListener('change', event => {
      const provider = fixedProvider(event.target.value);
      provider.enabled = true;
      queueSave({ liveProviderId: provider.id });
    });

    $('liveGeminiApiKey').addEventListener('input', () => {
      const p = fixedProvider('gemini-live');
      if (!p) return;
      p.apiKey = $('liveGeminiApiKey').value;
      queueSave({});
      providers.render();
    });

    $('liveGeminiBaseUrl').addEventListener('input', () => {
      const p = fixedProvider('gemini-live');
      if (!p) return;
      p.baseUrl = $('liveGeminiBaseUrl').value;
      queueSave({});
    });
    $('liveGeminiBaseUrl').addEventListener('blur', () => {
      const p = fixedProvider('gemini-live');
      if (!p) return;
      const normalized = LT.Settings.normalizeProvider(p).baseUrl;
      p.baseUrl = normalized;
      $('liveGeminiBaseUrl').value = normalized;
      queueSave({});
    });
    $('resetLiveGeminiBaseUrl').addEventListener('click', () => {
      const p = fixedProvider('gemini-live');
      if (!p) return;
      p.baseUrl = LT.DEFAULT_BASE_URL;
      $('liveGeminiBaseUrl').value = LT.DEFAULT_BASE_URL;
      queueSave({});
    });

    $('liveQwenApiKey').addEventListener('input', () => {
      const p = fixedProvider('qwen-live');
      if (!p) return;
      p.apiKey = $('liveQwenApiKey').value;
      queueSave({});
    });
    $('showLiveQwenKey').addEventListener('change', (e) => {
      $('liveQwenApiKey').type = e.target.checked ? 'text' : 'password';
    });
    $('copyBailianKeyToLive').addEventListener('click', () => {
      const bailianText = LT.Settings.providersFor(settings, 'text').find(p => p.preset === 'bailian' && p.apiKey);
      const qwen = fixedProvider('qwen-live');
      if (!bailianText || !qwen) return;
      qwen.apiKey = bailianText.apiKey;
      $('liveQwenApiKey').value = qwen.apiKey;
      queueSave({});
    });
    $('liveQwenWorkspace').addEventListener('input', () => {
      const p = fixedProvider('qwen-live');
      if (!p) return;
      p.workspaceHost = $('liveQwenWorkspace').value.trim().replace(/^wss?:\/\//i, '').replace(/\/$/, '');
      queueSave({});
      liveQwenAccess?.refresh();
    });

    liveQwenAccess = LT.OptionsUI.mountHostAccess({
      container: $('liveQwenHostAccess'),
      getTarget: () => ({
        origins: ['<all_urls>'],
        label: 'Chrome 所有网站权限（仅用于千问 WebSocket 握手注入认证头）',
        scopeLabel: '千问握手权限',
        button: '授权',
        missingText: '扩展仅在连接千问时建立临时单标签页规则，连接成功后立即移除。',
      }),
    });

    const gem = fixedProvider('gemini-live');
    if (gem && gem.baseUrl && gem.baseUrl !== LT.DEFAULT_BASE_URL) {
      $('liveGeminiProxyDetails').open = true;
    }
    renderLiveEngine();
  }

  function renderLiveEngine() {
    const gem = fixedProvider('gemini-live');
    const qwen = fixedProvider('qwen-live');
    $('liveEngine').value = LT.Settings.serviceProvider(settings, 'live').preset;

    if (gem) {
      if (document.activeElement !== $('liveGeminiApiKey')) $('liveGeminiApiKey').value = gem.apiKey || '';
      if (document.activeElement !== $('liveGeminiBaseUrl')) $('liveGeminiBaseUrl').value = gem.baseUrl || LT.DEFAULT_BASE_URL;
      const ownLiveKey = String(gem.apiKey || '').split(',').some(k => k.trim());
      const sharedTextGem = LT.Settings.providersFor(settings, 'text').find(p => p.enabled !== false && p.apiType === 'gemini' && p.apiKey);
      const hint = $('liveGeminiKeyReuseHint');
      if (!ownLiveKey && sharedTextGem) {
        hint.hidden = false;
        hint.textContent = `正在使用「${providerName(sharedTextGem)}」的密钥`;
      } else {
        hint.hidden = true;
      }
    }
    if (qwen) {
      if (document.activeElement !== $('liveQwenApiKey')) $('liveQwenApiKey').value = qwen.apiKey || '';
      if (document.activeElement !== $('liveQwenWorkspace')) $('liveQwenWorkspace').value = qwen.workspaceHost || '';
      const bailianText = LT.Settings.providersFor(settings, 'text').find(p => p.preset === 'bailian' && p.apiKey);
      $('copyBailianKeyToLive').hidden = Boolean(qwen.apiKey) || !bailianText;
    }
  }

  // ---------- 朗读引擎与音色 ----------

  function mountSpeechEngine() {
    for (const [id, choices] of [['ttsMsJaVoice', LT.Selection.VOICES.ja], ['ttsMsEnVoice', LT.Selection.VOICES.en]]) {
      const sel = $(id);
      sel.replaceChildren();
      for (const [val, label] of choices) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        sel.appendChild(opt);
      }
    }
    const voiceSel = $('ttsGemVoice');
    voiceSel.replaceChildren();
    for (const voice of LT.Selection.VOICES.gemini) {
      const opt = document.createElement('option');
      opt.value = voice;
      opt.textContent = voice;
      voiceSel.appendChild(opt);
    }

    $('speechEngine').addEventListener('change', event => {
      const provider = fixedProvider(event.target.value);
      provider.enabled = true;
      queueSave({ ttsProviderId: provider.id });
    });

    $('ttsMsJaVoice').addEventListener('change', (e) => {
      const ms = fixedProvider('microsoft-tts');
      if (ms) { ms.jaVoice = e.target.value; queueSave({}); }
    });
    $('ttsMsEnVoice').addEventListener('change', (e) => {
      const ms = fixedProvider('microsoft-tts');
      if (ms) { ms.enVoice = e.target.value; queueSave({}); }
    });

    $('ttsGemReuseKey').setAttribute('role', 'switch');
    $('ttsGemReuseKey').addEventListener('change', (e) => {
      const gem = fixedProvider('gemini-tts');
      if (gem) { gem.reuseKey = e.target.checked; queueSave({}); }
    });
    $('ttsGemApiKey').addEventListener('input', (e) => {
      const gem = fixedProvider('gemini-tts');
      if (gem) { gem.apiKey = e.target.value; queueSave({}); }
    });
    $('showTtsGemKey').addEventListener('change', (e) => {
      $('ttsGemApiKey').type = e.target.checked ? 'text' : 'password';
    });
    $('ttsGemModel').addEventListener('change', (e) => {
      const gem = fixedProvider('gemini-tts');
      if (gem) { gem.model = e.target.value; queueSave({}); }
    });
    $('ttsGemVoice').addEventListener('change', (e) => {
      const gem = fixedProvider('gemini-tts');
      if (gem) { gem.voice = e.target.value; queueSave({}); }
    });
    $('ttsGemBaseUrl').addEventListener('input', (e) => {
      const gem = fixedProvider('gemini-tts');
      if (gem) { gem.baseUrl = e.target.value.trim(); queueSave({}); ttsGemAccess?.refresh(); }
    });
    $('resetTtsGemBaseUrl').addEventListener('click', () => {
      const gem = fixedProvider('gemini-tts');
      if (!gem) return;
      gem.baseUrl = LT.DEFAULTS.ttsGeminiBaseUrl;
      $('ttsGemBaseUrl').value = gem.baseUrl;
      queueSave({});
      ttsGemAccess?.refresh();
    });

    ttsGemAccess = LT.OptionsUI.mountHostAccess({
      container: $('ttsGemHostAccess'),
      getUrl: () => fixedProvider('gemini-tts')?.baseUrl || LT.DEFAULTS.ttsGeminiBaseUrl,
    });

    const gem = fixedProvider('gemini-tts');
    if (gem && gem.baseUrl && gem.baseUrl !== LT.DEFAULTS.ttsGeminiBaseUrl) {
      $('ttsGemProxyDetails').open = true;
    }
    renderSpeechEngine();
  }

  function renderSpeechEngine() {
    const ms = fixedProvider('microsoft-tts');
    const gem = fixedProvider('gemini-tts');
    $('speechEngine').value = LT.Settings.serviceProvider(settings, 'speech').preset;
    const activeIsGemini = $('speechEngine').value === 'gemini-tts';
    $('speechMicrosoftForm').hidden = activeIsGemini;
    $('speechGeminiForm').hidden = !activeIsGemini;

    if (ms) {
      $('ttsMsJaVoice').value = ms.jaVoice || LT.DEFAULTS.ttsMicrosoftJaVoice;
      $('ttsMsEnVoice').value = ms.enVoice || LT.DEFAULTS.ttsMicrosoftEnVoice;
    }
    if (gem) {
      $('ttsGemReuseKey').checked = gem.reuseKey !== false;
      $('ttsGemOwnKeyField').hidden = gem.reuseKey !== false;
      if (document.activeElement !== $('ttsGemApiKey')) $('ttsGemApiKey').value = gem.apiKey || '';
      if (document.activeElement !== $('ttsGemBaseUrl')) $('ttsGemBaseUrl').value = gem.baseUrl || LT.DEFAULTS.ttsGeminiBaseUrl;
      $('ttsGemVoice').value = gem.voice || 'Kore';

      const modelSel = $('ttsGemModel');
      modelSel.replaceChildren();
      const presets = LT.GEMINI_TTS_MODELS || [];
      for (const item of presets) {
        const opt = document.createElement('option');
        opt.value = item.code;
        opt.textContent = item.label;
        modelSel.appendChild(opt);
      }
      const curModel = gem.model || LT.DEFAULTS.ttsGeminiModel;
      if (curModel && !presets.some(item => item.code === curModel)) {
        const customOpt = document.createElement('option');
        customOpt.value = curModel;
        customOpt.textContent = `${curModel}（保留自旧配置）`;
        modelSel.appendChild(customOpt);
      }
      modelSel.value = curModel;
    }
  }

  // ---------- 各功能页独立选模 ----------

  function mountFeatureModels() {
    for (const purpose of TEXT_PURPOSES) {
      const host = $(`purpose-${purpose.id}`);
      const field = (text, control, id) => {
        const row = document.createElement('div');
        row.className = 'form-row';
        const label = document.createElement('label');
        label.htmlFor = id;
        label.textContent = text;
        row.append(label, control);
        host.appendChild(row);
        return row;
      };
      const select = document.createElement('select');
      select.id = `featureProvider-${purpose.id}`;
      select.setAttribute('aria-label', `${purpose.title}使用的服务商`);
      field(purpose.id === 'chat' ? '翻译方式' : '服务商', select, select.id);
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `featureModel-${purpose.id}`;
      input.placeholder = '选择或手填模型 ID';
      input.setAttribute('aria-label', `${purpose.title}使用的模型`);
      const picker = LT.OptionsUI.modelPicker(input, `choices-${purpose.id}`, value => {
        settings.textPurposeModes[purpose.id] = 'custom';
        queueSave({ [purpose.modelField]: value.trim().replace(/^models\//, '') });
      });
      const modelRow = field(purpose.id === 'context' ? '整理模型' : '翻译模型', picker.root, input.id);
      select.addEventListener('change', () => {
        const local = select.value === 'local';
        const provider = local ? null : LT.Settings.provider(settings, select.value);
        settings.textPurposeModes[purpose.id] = local ? 'local' : 'custom';
        queueSave({ [purpose.providerField]: select.value, [purpose.modelField]: provider?.defaultModel || '' });
      });
      featureModels.push({ purpose, select, input, picker, modelRow });
    }
    renderFeatureModels();
  }

  function renderFeatureModels() {
    const connections = LT.Settings.providersFor(settings, 'text');
    const noLocal = navigator.userAgent.includes('Android') && !globalThis.Translator?.create;
    $('chatLocalState').hidden = settings.chatProviderId !== 'local';
    $('chatCloudState').hidden = settings.chatProviderId === 'local';
    for (const { purpose, select, input, picker, modelRow } of featureModels) {
      const id = settings[purpose.providerField];
      select.replaceChildren();
      if (purpose.id === 'chat') {
        const local = new Option(noLocal ? '本地翻译（不可用）' : 'Chrome 本地翻译', 'local');
        local.disabled = noLocal && id !== 'local';
        select.add(local);
      }
      for (const p of connections) {
        if (!p.enabled && id !== p.id) continue;
        const option = new Option(providerName(p) + (p.enabled ? '' : '（已停用）'), p.id);
        option.disabled = !p.enabled;
        select.add(option);
      }
      select.value = id;
      modelRow.hidden = id === 'local';
      if (modelRow.hidden) continue;
      const p = connections.find(item => item.id === id);
      const presets = LT.PROVIDER_PRESETS.find(item => item.code === p.preset)?.models || [];
      picker.setItems([...p.models, ...presets, settings[purpose.modelField]]);
      if (document.activeElement !== input) input.value = settings[purpose.modelField];
    }
  }

  // ---------- 视频翻译：步骤 1 原文获取与 VPS 云端转写 ----------

  function invalidateVideoAsrTest() {
    videoAsrTestRev++;
    videoAsrTestController?.abort();
    videoAsrTestController = null;
    $('videoAsrTest').disabled = false;
    videoAsrDefaultModel = '';
    setVideoAsrLive({ state: 'idle', text: '未检测' });
  }

  function setVideoAsrLive(next) {
    videoAsrLive = next;
    renderVideoAsrLive();
    renderVideoAsrModels();
  }

  function renderVideoAsrLive() {
    const bar = $('videoAsrTestState');
    bar.textContent = videoAsrLive.text;
    bar.setAttribute('data-state', videoAsrLive.state);
  }

  function videoAsrModelName(snapshot) {
    const models = Array.isArray(snapshot.videoAsrModels) ? snapshot.videoAsrModels : [];
    const id = snapshot.videoAsrModel;
    if (!id) {
      const def = models.find(m => m.id === videoAsrDefaultModel);
      return def ? `后端默认（${def.label}）` : videoAsrDefaultModel ? `后端默认（${videoAsrDefaultModel}）` : '后端默认';
    }
    return models.find(m => m.id === id)?.label || id;
  }

  function renderVideoAsrModels() {
    const select = $('videoAsrModel');
    const models = Array.isArray(settings.videoAsrModels) ? settings.videoAsrModels : [];
    const current = settings.videoAsrModel || '';
    const option = (value, text) => {
      const el = document.createElement('option');
      el.value = value;
      el.textContent = text;
      return el;
    };
    const def = models.find(m => m.id === videoAsrDefaultModel);
    const items = [option('', `使用后端默认（${def?.label || videoAsrDefaultModel || '自动'}）`)];
    for (const m of models) items.push(option(m.id, `${m.label}${m.provider ? ` · ${m.provider}` : ''}`));
    if (current && !models.some(m => m.id === current)) items.push(option(current, `${current}（自定义 / 未在后端列表）`));
    select.replaceChildren(...items);
    select.value = current;
    const chosen = current ? models.find(m => m.id === current) : def;
    $('videoAsrModelDesc').textContent = chosen?.description
      || (current && !chosen ? '该模型不在最近同步的后端列表中，仍会原样提交给 VPS。'
        : models.length ? '' : '点「连接并获取模型」从 VPS 同步可用模型。');
  }

  async function fetchVideoAsrInfo({ baseUrl, token, signal }) {
    if (LT.VpsAsr?.fetchServerInfo) return LT.VpsAsr.fetchServerInfo({ baseUrl, token, signal, timeoutMs: 12000 });
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const get = async (path) => {
      const res = await LT.Net.request({ method: 'GET', url: `${baseUrl}${path}`, headers, path: 'auto', timeoutMs: 12000, signal });
      if (res.status === 401 || res.status === 403) throw new Error(`VPS 访问令牌无效或未授权（HTTP ${res.status}）`);
      if (!res.ok) throw new Error(`VPS 请求失败（HTTP ${res.status}）`);
      try { return JSON.parse(res.text || '{}'); } catch (_) { return {}; }
    };
    const health = await get('/health');
    if (health.ok === false) throw new Error(health.error || 'VPS 健康检查返回异常');
    const data = await get('/api/models');
    const models = (Array.isArray(data.models) ? data.models : []).filter(m => m?.id)
      .map(m => ({ id: String(m.id), label: String(m.label || m.id), provider: String(m.provider || ''), description: String(m.description || '') }));
    return { ok: true, version: health.version || '', defaultModel: data.defaultModel || '', models };
  }

  async function probeVideoAsr(silent) {
    if (settings.videoTranscriptMode === 'youtube') return;
    const baseUrl = String(settings.videoAsrBaseUrl || '').trim().replace(/\/+$/, '');
    if (!baseUrl) {
      if (!silent) setVideoAsrLive({ state: 'error', text: '请先填写 VPS 服务地址。' });
      return;
    }
    let origins;
    try {
      const url = new URL(baseUrl);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
      origins = [LT.Settings.hostPattern(url.href)];
    } catch (_) {
      if (!silent) setVideoAsrLive({ state: 'error', text: '地址格式无效，请填写 https:// 或 http:// 开头的地址。' });
      return;
    }
    const rev = ++videoAsrTestRev;
    videoAsrTestController?.abort();
    const controller = new AbortController();
    videoAsrTestController = controller;
    const btn = $('videoAsrTest');
    btn.disabled = true;
    setVideoAsrLive({ state: 'checking', text: silent ? '正在检测 VPS 在线状态…' : '正在检查域名权限…' });
    const allowed = silent
      ? await chrome.permissions.contains({ origins }).catch(() => false)
      : videoAsrAccess ? await videoAsrAccess.authorize() : true;
    if (rev !== videoAsrTestRev) return;
    if (!allowed) {
      btn.disabled = false;
      videoAsrTestController = null;
      setVideoAsrLive(silent ? { state: 'idle', text: '未检测 · 域名尚未授权' } : { state: 'error', text: '未获得该域名权限，已取消连接。' });
      return;
    }
    setVideoAsrLive({ state: 'checking', text: '正在连接 VPS 并获取模型…' });
    const t0 = Date.now();
    try {
      const info = await fetchVideoAsrInfo({ baseUrl, token: String(settings.videoAsrToken || '').trim(), signal: controller.signal });
      if (rev !== videoAsrTestRev) return;
      const ms = Date.now() - t0;
      const models = info.models.map(({ id, label, provider, description }) => ({ id, label, provider, description }));
      videoAsrDefaultModel = info.defaultModel || '';
      setVideoAsrLive({ state: 'ok', ms, text: `已连接 · ${ms} ms · 后端支持 ${models.length} 个模型${info.via === 'relay' ? ' · 经后台转发' : ''}` });
      if (JSON.stringify(models) !== JSON.stringify(settings.videoAsrModels || [])) queueSave({ videoAsrModels: models });
    } catch (err) {
      if (rev !== videoAsrTestRev || err?.name === 'AbortError') return;
      setVideoAsrLive({ state: 'error', text: `连接失败：${err?.message || err}` });
    } finally {
      if (rev === videoAsrTestRev) {
        btn.disabled = false;
        videoAsrTestController = null;
      }
    }
  }

  function renderVideoAsr() {
    const mode = settings.videoTranscriptMode || 'youtube';
    const isYoutubeOnly = mode === 'youtube';
    for (const btn of document.querySelectorAll('#videoTranscriptModes [data-transcript-mode]')) {
      btn.setAttribute('aria-checked', String(btn.dataset.transcriptMode === mode));
    }
    if ($('videoAsrConfig')) $('videoAsrConfig').hidden = isYoutubeOnly;
  }

  function mountVideoAsr() {
    const modeGrid = $('videoTranscriptModes');
    if (modeGrid) {
      modeGrid.replaceChildren();
      for (const item of LT.VIDEO_TRANSCRIPT_MODES) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'transcript-mode-card';
        card.setAttribute('role', 'radio');
        card.dataset.transcriptMode = item.code;
        card.setAttribute('aria-checked', String(settings.videoTranscriptMode === item.code));
        const head = document.createElement('div');
        head.className = 'transcript-mode-head';
        const name = document.createElement('strong');
        name.textContent = item.label;
        head.appendChild(name);
        card.appendChild(head);
        card.title = item.description;
        card.addEventListener('click', () => {
          if (settings.videoTranscriptMode === item.code) return;
          invalidateVideoAsrTest();
          queueSave({ videoTranscriptMode: item.code });
        });
        modeGrid.appendChild(card);
      }
    }
    const accessBox = $('videoAsrHostAccess');
    if (accessBox) {
      videoAsrAccess = LT.OptionsUI.mountHostAccess({
        container: accessBox,
        getUrl: () => settings.videoAsrBaseUrl,
      });
    }
    $('videoAsrBaseUrl')?.addEventListener('input', () => {
      invalidateVideoAsrTest();
      videoAsrAccess?.refresh();
    });
    $('videoAsrToken')?.addEventListener('input', () => invalidateVideoAsrTest());
    $('showVideoAsrToken')?.addEventListener('change', (e) => {
      $('videoAsrToken').type = e.target.checked ? 'text' : 'password';
    });
    $('videoAsrTest').addEventListener('click', () => probeVideoAsr(false));
    $('videoAsrModel').addEventListener('change', (e) => queueSave({ videoAsrModel: e.target.value }));
    renderVideoAsr();
    renderVideoAsrModels();
    renderVideoAsrLive();
  }

  // ---------- 配置状态检查与引导 ----------

  async function renderSetup() {
    const revision = ++setupRevision;
    const snapshot = LT.Settings.normalize(settings);
    const describe = LT.OptionsUI.connectionState;
    const checks = new Map();
    async function permission(state) {
      if (!state.complete || !state.origins.length) return state;
      const key = JSON.stringify(state.origins);
      if (!checks.has(key)) checks.set(key, chrome.permissions.contains({ origins: state.origins }).catch(() => false));
      return { ...state, authorized: await checks.get(key) };
    }

    const purposes = [
      ['liveSetupState', '直播引擎', describe(snapshot, 'live', snapshot.liveProviderId), snapshot.liveProviderId, '', '#models/live'],
      ['contextSetupState', 'AI 整理', describe(snapshot, 'text', snapshot.liveContextProviderId, snapshot.liveContextModel), snapshot.liveContextProviderId, snapshot.liveContextModel, '#models/text'],
      ['subsSetupState', '视频翻译', describe(snapshot, 'text', snapshot.subsProviderId, snapshot.subsModel), snapshot.subsProviderId, snapshot.subsModel, '#models/text'],
      ['selectionSetupState', '划词翻译', describe(snapshot, 'text', snapshot.selectionProviderId, snapshot.selectionModel), snapshot.selectionProviderId, snapshot.selectionModel, '#models/text'],
      ['commentSetupState', '评论翻译', describe(snapshot, 'text', snapshot.commentProviderId, snapshot.commentModel), snapshot.commentProviderId, snapshot.commentModel, '#models/text'],
      ['speechSetupState', '语音朗读', describe(snapshot, 'speech', snapshot.ttsProviderId), snapshot.ttsProviderId, '', '#models/speech'],
      ['chatSetupState', '聊天弹幕', snapshot.chatProviderId === 'local' ? { complete: true, origins: [], missing: [] }
        : describe(snapshot, 'text', snapshot.chatProviderId, snapshot.chatModel), snapshot.chatProviderId, snapshot.chatModel, '#models/text'],
    ];

    const states = await Promise.all(purposes.map(async ([id, label, state, providerId, model, route]) => [id, label, await permission(state), providerId, model, route]));
    const asrState = await permission(LT.OptionsUI.videoAsrState(snapshot));
    if (revision !== setupRevision) return;

    const editingId = $('providerPicker').value;
    const editingProvider = snapshot.providers.find(p => p.id === editingId && p.kind === 'text');
    if (editingProvider) {
      const editState = await permission(describe(snapshot, 'text', editingProvider.id, editingProvider.defaultModel));
      if (revision !== setupRevision) return;
      const pNode = $('providerSetupState');
      pNode.textContent = !editState.complete ? `缺少 ${editState.missing.join('、')}`
        : editState.authorized === false ? '请授权访问接口域名' : '';
      pNode.dataset.state = (!editState.complete || editState.authorized === false) ? 'missing' : 'ready';
    }

    const ready = state => state.complete && state.authorized !== false;
    const isTested = (providerId, model) => Boolean(providerId && model &&
      testedProviders.get(`${providerId}/${model}`) === LT.OptionsUI.providerSignature(snapshot, providerId));

    const liveState = states[0][2], speechState = states[5][2];
    // 接口状态按连接分别检查，不能借用当前启用的引擎状态。
    const connections = [
      ['geminiLiveState', 'live', 'gemini-live'], ['qwenLiveState', 'live', 'qwen-live'],
      ['geminiSpeechState', 'speech', 'gemini-tts'],
    ];
    const statuses = await Promise.all(connections.map(([, kind, preset]) =>
      permission(describe(snapshot, kind, fixedProvider(preset).id))));
    if (revision !== setupRevision) return;
    connections.forEach(([id], i) => {
      const state = statuses[i];
      const node = $(id);
      node.textContent = !state.complete ? '待配置' : state.authorized === false ? '待授权' : '已配置';
      node.dataset.tone = ready(state) ? 'ok' : '';
    });

    // 各功能页状态条
    for (const [id, label, state, providerId, model, route] of states) {
      const node = $(id);
      if (!node) continue;
      node.replaceChildren();
      const tested = isTested(providerId, model);
      const message = !state.complete ? `尚缺${state.missing.join('、')}`
        : state.authorized === false ? '尚需浏览器域名授权'
        : tested ? '本次翻译生成测试通过'
        : '已就绪';
      node.textContent = `${label}：${message}`;
      node.dataset.state = !ready(state) ? 'missing' : tested ? 'tested' : 'ready';
      if (!ready(state)) {
        const link = document.createElement('a');
        link.href = route;
        link.textContent = '去配置';
        if (route === '#models/text' && providerId && providerId !== 'local') {
          link.addEventListener('click', () => providers.edit(providerId));
        }
        node.append(' · ', link);
      }
    }

    // 视频页两步徽章
    const modeInfo = LT.VIDEO_TRANSCRIPT_MODES.find(m => m.code === asrState.mode) || LT.VIDEO_TRANSCRIPT_MODES[0];
    let asrHost = '';
    try { if (snapshot.videoAsrBaseUrl) asrHost = new URL(snapshot.videoAsrBaseUrl).host; } catch (_) { asrHost = snapshot.videoAsrBaseUrl; }
    let asrBadgeText = '', asrTone = 'ready', asrStateMsg = '';
    if (asrState.mode === 'youtube') {
      asrBadgeText = 'YouTube 字幕轨';
      asrTone = 'ok';
    } else if (!asrState.complete) {
      asrBadgeText = '待配置 VPS';
      asrTone = 'missing';
      asrStateMsg = `VPS 云端转写：尚缺${asrState.missing.join('、')}`;
    } else if (asrState.authorized === false) {
      asrBadgeText = '待授权域名';
      asrTone = 'missing';
      asrStateMsg = 'VPS 云端转写：域名尚未授权，请在地址下方点「授权」';
    } else if (!asrState.configured) {
      asrBadgeText = '暂回退字幕轨';
      asrTone = 'warn';
      asrStateMsg = `未填写 VPS 地址，${modeInfo.label}将自动回退读取 YouTube 字幕轨`;
    } else {
      asrBadgeText = `VPS · ${asrHost}`;
      asrTone = 'ok';
    }
    videoAsrAuthorized = asrState.authorized !== false;
    if ($('videoAsrSetupState')) {
      $('videoAsrSetupState').textContent = asrStateMsg;
      $('videoAsrSetupState').dataset.state = asrTone === 'missing' || asrTone === 'warn' ? 'missing' : 'ready';
    }
    if ($('videoStepSourceBadge')) {
      $('videoStepSourceBadge').textContent = asrBadgeText;
      $('videoStepSourceBadge').dataset.tone = asrTone;
    }
    if ($('videoStepTranslateBadge')) {
      const subsState = states[2][2];
      const subsTested = $('subsSetupState').dataset.state === 'tested';
      $('videoStepTranslateBadge').textContent = !ready(subsState) ? '待填 Key' : subsTested ? '✓ 已测试' : '已配置';
      $('videoStepTranslateBadge').dataset.tone = !ready(subsState) ? 'missing' : 'ok';
    }
    renderVideoAsrLive();

    // 顶部按页精准引导横幅（不在用户正处于 API 与模型编辑区时制造重复黄条干扰）
    const textState = states[2][2], selectionState = states[3][2], commentState = states[4][2], chatState = states[6][2];
    let bannerMsg = '', bannerRoute = '#models/text';
    if (currentPage === 'live' && !ready(liveState)) {
      bannerMsg = '请先配置直播同传。';
      bannerRoute = '#models/live';
    } else if (currentPage === 'video' && !ready(textState)) {
      bannerMsg = '请先配置字幕翻译模型。';
      bannerRoute = '#models/text';
    } else if (currentPage === 'video' && asrState.required && !ready(asrState)) {
      bannerMsg = asrState.authorized === false ? 'VPS 转写域名尚未授权，请在下方点「授权」。' : '已选择强制 VPS 转写，请填写有效的 VPS 服务地址。';
      bannerRoute = '#video';
    } else if (currentPage === 'text' && snapshot.enableChatTranslation && !ready(chatState)) {
      bannerMsg = '请先配置弹幕翻译模型。';
      bannerRoute = '#models/text';
    } else if (currentPage === 'text' && snapshot.enableCommentTranslation && !ready(commentState)) {
      bannerMsg = '请先配置评论翻译模型。';
      bannerRoute = '#models/text';
    } else if (currentPage === 'speech' && (!ready(selectionState) || !ready(speechState))) {
      bannerMsg = !ready(selectionState) ? '请先配置划词翻译模型。' : '请先配置 Gemini 朗读。';
      bannerRoute = !ready(selectionState) ? '#models/text' : '#models/speech';
    } else if (currentPage === 'general' && !ready(liveState) && !ready(textState)) {
      bannerMsg = '尚未配置翻译服务。';
      bannerRoute = '#models/text';
    }
    $('setupBanner').hidden = !bannerMsg;
    $('setupMessage').textContent = bannerMsg;
    $('setupLink').href = bannerRoute;
  }

  // ---------- 提示词与字幕缓存 ----------

  function renderSubsPrompt() {
    const el = $('subsPrompt');
    if (!el) return;
    const active = LT.Settings.scene(settings);
    const extra = String(settings.subsExtraInstruction || '').trim();
    el.value = extra ? [active.instruction, extra].filter(Boolean).join('\n') : active.instruction;
  }

  function renderPreview() {
    const scene = LT.Settings.scene(settings);
    const sampleMeta = {
      title: '（当前视频标题）',
      author: '（频道名）',
      isLive: true,
      category: '（分类）',
      keywords: ['（标签1）', '（标签2）'],
      description: '（视频简介，最多 ' + settings.metadataLimit + ' 字）',
    };
    const metadataText = settings.useMetadata
      ? LT.Prompt.formatMetadata(sampleMeta, settings.metadataLimit)
      : '';
    $('preview').textContent = LT.Prompt.build({
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      metadataText,
      manualContext: settings.manualContext,
    });
    $('previewSubs').textContent = LT.Prompt.buildSubs({
      scene,
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      isAsr: true,
      metadataText: settings.useMetadata
        ? LT.Prompt.formatMetadata({ ...sampleMeta, isLive: false }, settings.metadataLimit)
        : '',
      manualContext: settings.manualContext,
      extraInstruction: settings.subsExtraInstruction,
    });
  }

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  async function renderCache() {
    const box = $('cacheList');
    box.replaceChildren();
    let index = {};
    let bytes = 0;
    try {
      index = await LT.SubsCache.listIndex();
      bytes = await LT.SubsCache.bytesInUse();
    } catch (_) {
      box.textContent = '读取缓存失败';
      return;
    }
    const entries = Object.entries(index).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    $('cacheTotal').textContent = entries.length
      ? `共 ${entries.length} 个视频 · 约 ${fmtBytes(bytes)}`
      : '还没有缓存';
    $('clearCache').disabled = entries.length === 0;
    for (const [videoId, item] of entries) {
      const row = document.createElement('div');
      row.className = 'cache-item';

      const info = document.createElement('div');
      info.className = 'cache-info';
      const title = document.createElement('div');
      title.className = 'cache-title';
      title.textContent = item.title || videoId;
      const meta = document.createElement('div');
      meta.className = 'muted small';
      meta.textContent = [
        item.trackLabel ? `${item.trackLabel} → ${LT.targetLabel(item.targetLang)}` : LT.targetLabel(item.targetLang),
        item.complete ? '完整' : '部分',
        item.unitCount ? `${item.unitCount} 条` : '',
        item.model || '',
        item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '',
      ].filter(Boolean).join(' · ');
      info.append(title, meta);

      const open = document.createElement('a');
      open.href = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = '打开';
      open.className = 'small';

      const del = document.createElement('button');
      del.className = 'danger small';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        if (!confirm(`删除「${item.title || videoId}」的字幕缓存？`)) return;
        await LT.SubsCache.removeVideo(videoId);
        renderCache();
      });

      row.append(info, open, del);
      box.appendChild(row);
    }
  }

  // ---------- 绑定 ----------

  function syncRangeLabel(id) {
    const label = $(`${id}Val`);
    if (label) label.textContent = String(settings[id]);
  }

  function bind() {
    for (const id of TEXT_FIELDS) {
      const el = $(id);
      el.value = settings[id];
      el.addEventListener('input', () => queueSave({ [id]: el.value }));
    }

    for (const [id, list] of Object.entries(SELECT_OPTIONS)) {
      const el = $(id);
      el.replaceChildren();
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.code;
        opt.textContent = item.label;
        el.appendChild(opt);
      }
      el.value = settings[id];
      el.addEventListener('change', () => queueSave({ [id]: el.value }));
    }

    for (const id of CHECK_FIELDS) {
      const el = $(id);
      el.setAttribute('role', 'switch');
      el.checked = !!settings[id];
      el.addEventListener('change', () => queueSave({ [id]: el.checked }));
    }

    for (const id of RANGE_FIELDS) {
      const el = $(id);
      el.value = settings[id];
      syncRangeLabel(id);
      el.addEventListener('input', () => {
        const v = parseInt(el.value, 10);
        settings[id] = v;
        syncRangeLabel(id);
        queueSave({ [id]: v });
      });
    }

    mountLiveEngine();
    mountSpeechEngine();
    mountFeatureModels();
    mountVideoAsr();
    renderLiveProvider();

    LT.OptionsUI.mountProviderPicker({
      button: $('addProvider'),
      dialog: $('providerDialog'),
      closeButton: $('closeProviderDialog'),
      catalog: $('providerCatalog'),
      onChoose: (preset, selectedModel) => {
        const textList = LT.Settings.providersFor(settings, 'text');
        const existingNames = new Set(textList.map(providerName));
        let name = preset.code === 'custom' ? '自定义接口' : '';
        if (existingNames.has(preset.label)) {
          let n = 2;
          while (existingNames.has(`${preset.label} ${n}`)) n++;
          name = `${preset.label} ${n}`;
        } else if (name && existingNames.has(name)) {
          let n = 2;
          while (existingNames.has(`${name} ${n}`)) n++;
          name = `${name} ${n}`;
        }
        const provider = LT.Settings.newProvider({ preset: preset.code, name, defaultModel: selectedModel, models: preset.models });
        settings.providers.push(provider);
        queueSave({});
        providers.render(provider.id);
        $(`provider-${encodeURIComponent(provider.id)}-key`)?.focus();
      },
    });

    $('subsPrompt')?.addEventListener('input', () => {
      const active = LT.Settings.scene(settings);
      active.instruction = $('subsPrompt').value;
      settings.subsExtraInstruction = '';
      queueSave({});
    });

    $('resetSubsPrompt')?.addEventListener('click', () => {
      if (!confirm('恢复默认通用翻译提示词？')) return;
      settings.scenes = JSON.parse(JSON.stringify(LT.DEFAULT_SCENES));
      settings.sceneId = settings.scenes[0].id;
      settings.subsExtraInstruction = '';
      renderSubsPrompt();
      queueSave({});
    });

    $('refreshCache').addEventListener('click', renderCache);
    $('clearCache').addEventListener('click', async () => {
      if (!confirm('清空全部字幕缓存？已翻译的视频下次要重新调用模型。')) return;
      await LT.SubsCache.clearAll();
      renderCache();
    });

    $('version').textContent = chrome.runtime.getManifest().version;
    $('openShortcuts').addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    });

    window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
    $('mobilePageSelect').addEventListener('change', event => { location.hash = event.target.value; });
    $('providerPicker').addEventListener('change', renderSetup);
    $('providerList').addEventListener('click', renderSetup);
    for (const button of $('appearanceTabs').querySelectorAll('[data-appearance-tab]')) {
      button.addEventListener('click', () => showAppearance(button.dataset.appearanceTab));
    }
    for (const event of [chrome.permissions.onAdded, chrome.permissions.onRemoved]) event?.addListener(renderSetup);
    window.addEventListener('focus', renderSetup);
  }

  (async () => {
    settings = await LT.Settings.load();
    for (const code of ['gemini-live', 'qwen-live', 'microsoft-tts', 'gemini-tts']) fixedProvider(code, true);
    bind();
    providers.render();
    style.bind();
    textStyle.bind();
    speech.bind();
    renderSubsPrompt();
    renderPreview();
    showPage(location.hash.slice(1));
  })();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    if (pendingThemeRevision !== null) return;
    settings.uiTheme = LT.Settings.normalize(changes.settings.newValue).uiTheme;
    $('uiTheme').value = settings.uiTheme;
  });
})();
