/** 设置页三分类架构（文字服务商 / 专用直播引擎 / 专用语音朗读）、授权与备份回归。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.join(__dirname, '..');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };

class FakeNode {
  constructor(tag) {
    this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.dataset = {};
    this.className = ''; this.value = ''; this.textContent = ''; this.disabled = false; this.placeholder = ''; this.style = {};
  }
  appendChild(c) {
    if (typeof c === 'string') { const t = new FakeNode('#text'); t.textContent = c; this.children.push(t); return t; }
    this.children.push(c); return c;
  }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  replaceChildren(...cs) { this.children = []; cs.forEach(c => this.appendChild(c)); }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  focus() { this.focused = true; }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 100, bottom: 140 }; }
  contains(node) { return node === this || this.children.some(child => child.contains?.(node)); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, extra = {}) { for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault() {}, ...extra }); }
  all(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.all?.(pred, out); } return out; }
  byText(text) { return this.all(n => n.textContent === text)[0]; }
  byClass(cls) { return this.all(n => (n.className || '').split(' ').includes(cls)); }
}

function harness({ probe, generateTest, listModels, contains, request, initialSettings } = {}) {
  const alerts = [];
  const ctx = vm.createContext({
    console, URL, Date, Math, JSON, AbortController, setTimeout, clearTimeout,
    confirm: () => true,
    alert: message => alerts.push(message),
    document: { createElement: tag => new FakeNode(tag), querySelectorAll: () => [] },
    window: { innerHeight: 1000 },
    chrome: { permissions: { contains: contains || (async () => false), request: request || (async () => true) } },
  });
  for (const f of ['src/common/constants.js', 'src/common/settings.js', 'src/common/selection.js', 'src/subs/text-model.js',
    'src/ui/options-setup.js', 'src/ui/options-access.js', 'src/ui/options-providers.js', 'src/ui/options-provider-picker.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx);
  }
  const LT = ctx.LT;
  const probes = [], generated = [];
  LT.TextModel.probe = async cfg => { probes.push(cfg); return probe ? probe(cfg) : { ok: true, ms: 12, message: '连接及模型查询通过' }; };
  LT.TextModel.generateTest = async cfg => { generated.push(cfg); return generateTest ? generateTest(cfg) : { ok: true, ms: 30, via: 'direct', sample: '1\t你好' }; };
  LT.TextModel.listModels = async cfg => (listModels ? listModels(cfg) : ['m-a', 'm-b']);
  const settings = LT.Settings.normalize(initialSettings || {
    apiKeys: 'live-key',
    providers: [
      { id: 'ds', preset: 'deepseek', apiKey: 'sk-ds', defaultModel: 'deepseek-chat' },
      { id: 'or', preset: 'openrouter', apiKey: 'sk-or', defaultModel: 'deepseek/deepseek-chat-v3-0324' },
      { id: 'g', preset: 'gemini', apiKey: '', defaultModel: 'gemini-2.5-flash' },
    ],
    defaultTextProviderId: 'ds',
    defaultTextModel: 'deepseek-chat',
  });
  const box = new FakeNode('div');
  const list = new FakeNode('div');
  const picker = new FakeNode('select');
  let saves = 0, catalogChanges = 0;
  const testResults = [];
  const ui = LT.OptionsUI.mountProviders({
    box,
    list,
    picker,
    settings: () => settings,
    save: () => { saves++; },
    onCatalogChange: () => { catalogChanges++; },
    onTest: result => testResults.push(result),
  });
  ui.render();
  return {
    LT, settings, box, list, picker, ui, probes, generated, testResults, alerts,
    saves: () => saves, catalogChanges: () => catalogChanges,
    card: () => box.children[0],
    edit: id => list.children.find(n => n.attrs['data-provider-id'] === id).fire('click'),
  };
}

test('设置页按开始配置 → 核心翻译 → 其它功能 → 外观与数据组织；直播与朗读独立锁死模型', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/ui/options.html'), 'utf8');
  const nav = html.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] || '';
  const idxStart = nav.indexOf('开始配置');
  const idxModels = nav.indexOf('API 与模型');
  const idxCore = nav.indexOf('核心翻译');
  const idxLive = nav.indexOf('直播实时翻译');
  const idxVideo = nav.indexOf('视频翻译');
  const idxOther = nav.indexOf('其它功能');
  const idxAppearance = nav.indexOf('外观与数据');
  assert.ok(idxStart > 0 && idxStart < idxModels && idxModels < idxCore && idxCore < idxLive && idxLive < idxVideo && idxVideo < idxOther && idxOther < idxAppearance);

  assert.match(html, /id="panelModelsText"/);
  assert.match(html, /id="panelModelsLive"/);
  assert.match(html, /id="panelModelsSpeech"/);
  const page = id => html.split(`class="page" data-page="${id}"`)[1].split('class="page" data-page=')[0];
  assert.doesNotMatch(page('models'), /功能分配|purpose-|id="(?:speechEngine|liveEngine|ttsRate|ttsGemModel|ttsGemVoice|ttsMsJaVoice|ttsPreview)/);
  for (const [key, ids] of Object.entries({ video: ['purpose-subs'], live: ['liveEngine', 'purpose-context'],
    text: ['purpose-chat', 'purpose-comment'], speech: ['purpose-selection', 'speechEngine', 'ttsMsJaVoice', 'ttsGemModel', 'ttsRate', 'ttsPreviewJa'] })) {
    for (const id of ids) assert.ok(page(key).includes(`id="${id}"`), `${key} 缺少 ${id}`);
  }
  assert.match(html, /id="liveGeminiLockedModel"[^>]*value="models\/gemini-4-live-translate"[^>]*readonly/);
  assert.match(html, /id="liveQwenLockedModel"[^>]*value="qwen3\.8-livetranslate-flash-realtime"[^>]*readonly/);
  assert.match(html, /<select id="ttsGemModel"><\/select>/);
  assert.match(html, /standalone-fallback\.js/);

  for (const id of ['videoStep1Card', 'videoStep2Card', 'videoTranscriptModes', 'videoAsrBaseUrl', 'videoAsrHostAccess', 'videoAsrToken', 'videoAsrModel', 'videoAsrSendContext', 'videoAsrTest', 'subsPrompt', 'resetSubsPrompt']) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 ${id}`);
  }
  const scriptIndex = name => html.indexOf(`<script src="${name}"></script>`);
  assert.ok(scriptIndex('../subs/text-model.js') > 0 && scriptIndex('../subs/vps-asr.js') > scriptIndex('../subs/text-model.js')
    && scriptIndex('options.js') > scriptIndex('../subs/vps-asr.js'));

  const popupHtml = fs.readFileSync(path.join(ROOT, 'src/ui/popup.html'), 'utf8');
  for (const id of ['homeOverview', 'homeOpenLive', 'homeOpenVideo', 'liveCard', 'vsBox', 'vsSourceRow', 'vsSourcePill', 'vsAsrModel', 'otherSectionLabel']) {
    assert.match(popupHtml, new RegExp(`id="${id}"`), `弹窗缺少 ${id}`);
  }
});

test('新装跟随系统主题、预置 DeepSeek 和 YouTube 字幕轨，添加弹窗只展示文字服务商', () => {
  const h = harness({ initialSettings: {} });
  assert.equal(h.settings.uiTheme, 'system');
  for (const uiTheme of ['light', 'dark']) assert.equal(h.LT.Settings.normalize({ uiTheme }).uiTheme, uiTheme);
  assert.equal(h.settings.videoTranscriptMode, 'youtube');
  assert.equal(h.settings.defaultTextModel, 'deepseek-chat');
  assert.equal(h.settings.subsModel, 'deepseek-chat');
  assert.equal(h.settings.commentModel, 'deepseek-chat');
  assert.equal(h.settings.selectionModel, 'deepseek-chat');
  assert.equal(h.settings.liveContextModel, 'deepseek-chat');
  assert.equal(h.settings.chatProviderId, 'local');

  // 旧配置已填 VPS 地址但未显式存模式时自动保留 auto
  const withVps = h.LT.Settings.normalize({ videoAsrBaseUrl: 'https://asr.example.com' });
  assert.equal(withVps.videoTranscriptMode, 'auto');

  const button = new FakeNode('button');
  const closeButton = new FakeNode('button');
  const dialog = new FakeNode('dialog');
  dialog.showModal = () => {}; dialog.close = () => {};
  const catalog = new FakeNode('div');
  const chosen = [];
  h.LT.OptionsUI.mountProviderPicker({ button, dialog, closeButton, catalog, onChoose: p => chosen.push(p.code) });
  const codes = catalog.byClass('provider-catalog-card').map(c => c.dataset.preset);
  const expected = Array.from(h.LT.PROVIDER_PRESETS.filter(p => p.kind === 'text' && !p.pending && !p.fixed), p => p.code);
  assert.deepEqual(codes, [...expected.filter(code => code !== 'custom'), 'custom']);
  for (const code of ['deepseek', 'openrouter', 'gemini', 'openai', 'anthropic', 'bailian', 'custom']) assert.ok(codes.includes(code));
  catalog.byClass('provider-catalog-card').find(item => item.dataset.preset === 'openrouter').fire('click');
  assert.deepEqual(chosen, ['openrouter']);
});

test('新增文字预设可按模型搜索、添加、切换地域和模型，不改变已有默认设置', () => {
  const h = harness();
  const regions = ['east', 'west'].map(label => ({ label, baseUrl: `https://${label}.example.com/v1` }));
  const preset = { code: 'extra', label: 'Extra', kind: 'text', apiType: 'openai', baseUrl: regions[0].baseUrl,
    models: ['extra-a', 'extra-b'], defaultModel: 'extra-a', regions };
  h.LT.PROVIDER_PRESETS.push(preset, { ...preset, code: 'pending', pending: true });
  const catalog = new FakeNode('div'), dialog = new FakeNode('dialog');
  dialog.close = () => {};
  h.LT.OptionsUI.mountProviderPicker({ button: new FakeNode('button'), dialog, closeButton: new FakeNode('button'), catalog,
    onChoose: (item, selectedModel) => {
      assert.equal(selectedModel, 'extra-b');
      const added = h.LT.Settings.newProvider({ preset: item.code });
      h.settings.providers.push(added);
      h.ui.edit(added.id);
    },
  });
  const search = catalog.byClass('provider-search')[0];
  search.value = 'EXTRA-B';
  search.fire('input');
  const matches = catalog.byClass('provider-catalog-card').filter(item => !item.hidden && item.dataset.preset !== 'custom');
  assert.deepEqual(matches.map(item => item.dataset.preset), ['extra']);
  matches[0].fire('click');
  const added = h.settings.providers.at(-1);
  assert.deepEqual(Array.from(added.models), preset.models);
  assert.equal(added.defaultModel, 'extra-a');
  const region = h.card().all(n => n.id?.endsWith('-region'))[0];
  region.value = regions[1].baseUrl;
  region.fire('change');
  assert.equal(added.baseUrl, regions[1].baseUrl);
  h.card().byClass('model-toggle')[0].fire('click');
  h.card().byText('extra-b').fire('click');
  assert.equal(h.card().all(n => n.id?.endsWith('-test-model'))[0].value, 'extra-b');
  assert.equal(added.defaultModel, 'extra-a');
  assert.ok(h.list.byText('2 个模型'));
  assert.equal(h.settings.defaultTextProviderId, 'ds');
  assert.equal(h.settings.defaultTextModel, 'deepseek-chat');
});

test('接口目录只含文字连接；导入和测试模型不修改各项功能', async () => {
  const h = harness({ contains: async () => true });
  // 单独给评论指定 OpenRouter 的 gpt-4.1-mini
  h.settings.textPurposeModes.comment = 'custom';
  h.settings.commentProviderId = 'or';
  h.settings.commentModel = 'openai/gpt-4.1-mini';

  const pillIds = h.list.children.map(n => n.attrs['data-provider-id']);
  assert.deepEqual(pillIds, ['ds', 'or', 'g']);

  const bindings = s => [s.subsProviderId, s.subsModel, s.liveContextProviderId, s.liveContextModel,
    s.commentProviderId, s.commentModel, s.selectionProviderId, s.selectionModel, s.chatProviderId, s.chatModel,
    s.defaultTextProviderId, s.defaultTextModel];
  const before = bindings(h.settings);
  for (const id of ['ds', 'or']) {
    h.edit(id);
    assert.equal(h.card().byText('设为默认文字模型'), undefined);
    const provider = h.settings.providers.find(p => p.id === id);
    const input = h.card().all(n => n.id?.endsWith('-test-model'))[0];
    input.value = 'models/new';
    input.fire('input');
    assert.ok(!provider.models.includes('new'));
    input.value = 'models/new-model';
    input.fire('input');
    h.card().byText('添加模型').fire('click');
    assert.ok(provider.models.includes('new-model'));
    h.card().byText('测试连接').fire('click');
    await flush();
    assert.equal(h.generated.at(-1).model, 'new-model');
    assert.deepEqual(bindings(h.LT.Settings.normalize(h.settings)), before);
  }
});

test('Gemini Key 在文字模型与直播引擎之间双向自动共用，反代 https 地址自动规范为 wss', () => {
  const h = harness();
  // 1) 文字模型填了 Gemini Key，直播 Gemini 留空 -> 直播与朗读自动复用
  const textOnlyGem = h.LT.Settings.normalize({
    providers: [
      { id: 'g-text', kind: 'text', preset: 'gemini', apiKey: 'AIza-from-text', defaultModel: 'gemini-2.5-flash' },
      { id: 'g-live', kind: 'live', preset: 'gemini-live', apiKey: '', baseUrl: 'https://my-gemini-proxy.example.com/' },
      { id: 'g-tts', kind: 'speech', preset: 'gemini-tts', reuseKey: true, apiKey: '' },
    ],
    liveProviderId: 'g-live',
    ttsProviderId: 'g-tts',
  });
  assert.equal(textOnlyGem.apiKeys, 'AIza-from-text');
  assert.equal(textOnlyGem.baseUrl, 'wss://my-gemini-proxy.example.com');
  assert.equal(h.LT.OptionsUI.connectionState(textOnlyGem, 'live', 'g-live').complete, true);
  assert.equal(h.LT.Selection.resolve(textOnlyGem).key, 'AIza-from-text');

  // 2) 直播填了 Gemini Key，文字模型留空 -> 文字模型自动复用
  h.edit('g');
  h.card().byText('测试连接').fire('click');
  return flush().then(() => {
    assert.equal(h.generated.length, 1);
    assert.equal(h.generated[0].key, 'live-key');
    assert.match(h.card().byClass('test-state')[0].textContent, /✓ gemini-2.5-flash 测试通过/);
  });
});

test('测试连接、获取列表与域名授权联动；修改凭据立即作废在途请求', async () => {
  let finishTest;
  const requests = [];
  const denied = harness({
    request: async val => { requests.push(val); return false; },
  });
  denied.card().byText('测试连接').fire('click');
  await flush();
  assert.equal(denied.generated.length, 0);
  assert.deepEqual(Array.from(requests[0].origins), ['https://api.deepseek.com/*']);
  assert.match(denied.card().byClass('test-state')[0].textContent, /未获得该域名访问权限/);

  const h = harness({
    contains: async () => true,
    generateTest: () => new Promise(resolve => { finishTest = resolve; }),
    listModels: async () => ['deepseek-chat', 'deepseek-v3.2'],
  });
  h.card().byText('测试连接').fire('click');
  await flush();
  const keyInput = h.card().all(n => n.tag === 'input' && n.id?.endsWith('-key'))[0];
  keyInput.value = 'sk-changed';
  keyInput.fire('input');
  finishTest({ ok: true, ms: 10, via: 'direct', sample: '1\t旧结果' });
  await flush();
  assert.equal(h.testResults.length, 0);

  h.card().byText('获取模型列表').fire('click');
  await flush();
  assert.ok(h.settings.providers.find(p => p.id === 'ds').models.includes('deepseek-v3.2'));
  assert.match(h.card().byClass('model-list-state')[0].textContent, /已获取 2 个模型/);
});

test('阿里百炼地域下拉切换更新 Base URL；删除默认服务商自动回落且最后一套不可删除', () => {
  const h = harness({
    initialSettings: {
      providers: [
        { id: 'b', preset: 'bailian', apiKey: 'sk-b' },
        { id: 'd', preset: 'deepseek', apiKey: 'sk-d' },
      ],
      defaultTextProviderId: 'b',
    },
  });
  const regionSel = h.card().all(n => n.tag === 'select' && n.id?.endsWith('-region'))[0];
  assert.ok(regionSel);
  regionSel.value = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
  regionSel.fire('change');
  assert.equal(h.settings.providers.find(p => p.id === 'b').baseUrl, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');

  h.card().byText('删除').fire('click');
  assert.equal(h.settings.defaultTextProviderId, 'd');
  assert.equal(h.settings.subsProviderId, 'd');
  assert.equal(h.card().byText('删除').disabled, true);
});

test('模型组合选择器支持筛选、键盘选择、手填与触屏点选防抢关', () => {
  const h = harness();
  const input = new FakeNode('input');
  let selected = '';
  const picker = h.LT.OptionsUI.modelPicker(input, 'test-models', value => { selected = value; });
  picker.setItems(['gem', 'second-model', 'third-model']);
  picker.root.byClass('model-toggle')[0].fire('click');
  const list = picker.root.byClass('model-options')[0];
  assert.equal(list.children.length, 3);
  input.value = 'second'; input.fire('input');
  assert.equal(list.children.length, 1);
  input.fire('keydown', { key: 'ArrowDown' }); input.fire('keydown', { key: 'Enter' });
  assert.equal(selected, 'second-model');
  assert.equal(list.hidden, true);

  picker.root.byClass('model-toggle')[0].fire('click');
  const firstOpt = list.children[0];
  picker.root.fire('pointerdown', { pointerType: 'touch' });
  firstOpt.fire('pointerdown', { pointerType: 'touch' });
  picker.root.fire('focusout', { relatedTarget: null });
  assert.equal(list.hidden, false);
  firstOpt.fire('click');
  assert.equal(selected, 'gem');
  assert.equal(list.hidden, true);
});

function speechHarness({ permissionsGranted = true, flushSettings = async () => {} } = {}) {
  const nodes = new Map(['ttsRate', 'ttsPreviewJa', 'ttsPreviewEn', 'ttsStopPreview', 'ttsPreviewState'].map(id => [id, new FakeNode('div')]));
  const messages = [], permissionRequests = [], saves = [];
  let connections = 0;
  const $ = id => nodes.get(id);
  $('ttsStopPreview').disabled = true;
  const context = vm.createContext({
    console, URL, Date, Math, JSON,
    setInterval: () => 1, clearInterval() {}, window: { addEventListener() {} },
    document: { createElement: tag => new FakeNode(tag), getElementById: id => nodes.get(id) || null },
    chrome: {
      permissions: { contains: async () => permissionsGranted, request: async value => { permissionRequests.push(value); return permissionsGranted; } },
      runtime: { connect() { connections++; return { postMessage: m => messages.push(m), disconnect() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }; } },
    },
  });
  for (const file of ['src/common/constants.js', 'src/common/settings.js', 'src/common/selection.js', 'src/ui/options-tts.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context);
  }
  const LT = context.LT;
  const settings = LT.Settings.normalize({});
  const ui = LT.OptionsUI.mountSpeech({ $, settings: () => settings, save: patch => { saves.push(patch); Object.assign(settings, patch); }, flush: flushSettings });
  ui.bind();
  return { LT, settings, $, ui, messages, permissionRequests, saves, connections: () => connections };
}

test('朗读试听按当前引擎授权，保存期间切换配置自动取消旧试听', async () => {
  const h = speechHarness();
  const gemSpeech = h.settings.providers.find(p => p.preset === 'gemini-tts');
  gemSpeech.apiKey = 'speech-key';
  gemSpeech.reuseKey = false;
  gemSpeech.baseUrl = 'https://speech-proxy.example';
  h.settings.ttsProviderId = gemSpeech.id;
  h.ui.render();
  h.$('ttsRate').value = '1.15'; h.$('ttsRate').fire('change');
  h.$('ttsPreviewEn').fire('click'); await flush();
  assert.deepEqual(Array.from(h.permissionRequests[0].origins), ['https://speech-proxy.example/*']);
  assert.equal(h.connections(), 1);
  assert.equal(h.messages.find(m => m.type === 'speak').rate, 1.15);

  let finishSave;
  const waiting = speechHarness({ flushSettings: () => new Promise(resolve => { finishSave = resolve; }) });
  waiting.$('ttsPreviewEn').fire('click'); await flush();
  waiting.settings.ttsProviderId = waiting.settings.providers.find(p => p.preset === 'gemini-tts').id;
  waiting.ui.render();
  finishSave(); await flush();
  assert.equal(waiting.connections(), 0);
});

function mountedDataHarness(patch) {
  const nodes = new Map();
  const ctx = vm.createContext({
    console, URL, Date, Math, JSON, setTimeout, clearTimeout, confirm: () => true,
    document: { createElement: tag => new FakeNode(tag) },
  });
  for (const f of ['src/common/constants.js', 'src/common/settings.js', 'src/ui/options-data.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx);
  }
  const LT = ctx.LT;
  const settings = LT.Settings.normalize(patch);
  const replacements = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, new FakeNode('div')); return nodes.get(id); };
  LT.OptionsUI.mountData({ $, settings: () => settings, replace: async next => replacements.push(next), version: 'test' });
  return {
    LT, $, settings, replacements,
    fire: async (id, event) => Promise.all(($(id).listeners[event] || []).map(fn => fn({ target: $(id) }))),
  };
}

test('导出/导入与恢复默认完整保护文字 Key、直播 Key、朗读 Key、请求头与 VPS 令牌', async () => {
  const h = mountedDataHarness({
    apiKeys: 'test-live-key',
    qwenApiKey: 'test-qwen-key',
    ttsGeminiApiKey: 'test-speech-key',
    liveProvider: 'qwen',
    qwenWorkspaceHost: 'workspace.cn-beijing.maas.aliyuncs.com',
    ttsProvider: 'gemini',
    ttsGeminiReuseKey: false,
    videoTranscriptMode: 'vps',
    videoAsrBaseUrl: 'https://asr.example.com',
    videoAsrToken: 'secret-vps-token',
    providers: [
      { id: 'ds', preset: 'deepseek', apiKey: 'sk-ds', defaultModel: 'deepseek-chat', headers: { 'X-Custom': 'secret-header' } },
      { id: 'or', preset: 'openrouter', apiKey: 'sk-or', defaultModel: 'anthropic/claude-sonnet-4.6' },
    ],
    defaultTextProviderId: 'ds',
    defaultTextModel: 'deepseek-chat',
    textPurposeModes: { subs: 'custom', context: 'default', comment: 'default', selection: 'default', chat: 'default' },
    subsProviderId: 'or',
    subsModel: 'anthropic/claude-sonnet-4.6',
    manualContext: '临时测试背景',
  });

  const stripped = h.LT.OptionsUI.exportObject(h.settings, false, '0.4.9');
  const rawJson = JSON.stringify(stripped);
  for (const secret of ['test-live-key', 'test-qwen-key', 'test-speech-key', 'secret-vps-token', 'sk-ds', 'sk-or', 'secret-header']) {
    assert.equal(rawJson.includes(secret), false, `默认导出不应包含 ${secret}`);
  }
  const reimported = h.LT.OptionsUI.importObject(stripped, h.settings);
  assert.equal(reimported.videoAsrToken, 'secret-vps-token');
  assert.equal(reimported.providers.find(p => p.id === 'ds').apiKey, 'sk-ds');
  assert.equal(reimported.subsProviderId, 'or');
  assert.equal(reimported.subsModel, 'anthropic/claude-sonnet-4.6');

  h.$('keepKeys').checked = true;
  await h.fire('resetSettings', 'click');
  const kept = h.replacements[0];
  assert.equal(kept.defaultTextProviderId, 'ds');
  assert.equal(kept.subsProviderId, 'or');
  assert.equal(kept.subsModel, 'anthropic/claude-sonnet-4.6');
  assert.equal(kept.qwenApiKey, 'test-qwen-key');
  assert.equal(kept.videoAsrToken, 'secret-vps-token');
  assert.equal(kept.manualContext, '');

  h.$('keepKeys').checked = false;
  await h.fire('resetSettings', 'click');
  const cleared = h.replacements[1];
  assert.equal(cleared.qwenApiKey, '');
  assert.equal(cleared.videoAsrToken, '');
  assert.equal(cleared.defaultTextModel, 'deepseek-chat');
});
