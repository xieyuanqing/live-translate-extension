/** 管理文字连接与可用模型目录。测试模型不改变任何功能的选择。 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  LT.OptionsUI = LT.OptionsUI || {};

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const option = (select, code, label) => {
    const o = el('option', null, label);
    o.value = code;
    select.appendChild(o);
  };
  const typeLabel = (apiType) => ({ gemini: 'Gemini', openai: 'OpenAI 兼容', anthropic: 'Claude' })[apiType] || apiType;
  const textFunctions = [
    ['subs', 'subsProviderId', 'subsModel', '视频字幕'],
    ['context', 'liveContextProviderId', 'liveContextModel', '直播背景整理'],
    ['comment', 'commentProviderId', 'commentModel', '评论翻译'],
    ['selection', 'selectionProviderId', 'selectionModel', '划词翻译'],
    ['chat', 'chatProviderId', 'chatModel', '直播弹幕'],
  ];
  const presetFor = (provider) => LT.PROVIDER_PRESETS.find(preset => preset.code === provider.preset);
  const identityLabel = (provider) => presetFor(provider)?.label || typeLabel(provider.apiType);
  const displayName = (p) => p.name || identityLabel(p);

  function usesOf(settings, providerId) {
    return textFunctions.filter(([, field]) => settings[field] === providerId).map(([, , , label]) => label);
  }

  function describeError(err) {
    if (!err) return '未知错误';
    if (err.canRelay) return '该接口不允许浏览器直连；请先授权域名，或在下方「高级设置」将请求路径改为「只经扩展后台转发」';
    return err.message || String(err);
  }

  /** 可手填的模型选择器：展开显示全部，输入筛选，兼容桌面键鼠与移动端触屏滚动点选。 */
  function modelPicker(input, id, onChange) {
    const root = el('div', 'model-picker');
    const row = el('div', 'model-input-row');
    const toggle = el('button', 'model-toggle', '▾');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', '展开模型列表');
    toggle.setAttribute('aria-controls', id);
    const list = el('div', 'model-options');
    list.id = id;
    list.hidden = true;
    list.tabIndex = -1;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '模型列表');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', id);
    input.setAttribute('aria-expanded', 'false');
    input.autocomplete = 'off';
    input.spellcheck = false;
    row.append(input, toggle);
    root.append(row, list);
    let ids = [], shown = [], active = -1, pointerInside = false, lastPointerTouch = false;
    const clearPointerInside = () => { setTimeout(() => { pointerInside = false; }, 0); };
    const onOutsidePointer = (event) => {
      if (!list.hidden && !root.contains(event.target)) close();
    };
    const close = () => {
      if (list.hidden) return;
      list.hidden = true;
      pointerInside = false;
      document.removeEventListener?.('pointerdown', onOutsidePointer, true);
      document.removeEventListener?.('pointerup', clearPointerInside, true);
      document.removeEventListener?.('pointercancel', clearPointerInside, true);
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      toggle.setAttribute('aria-label', '展开模型列表');
    };
    const select = (value, keepFocus = !lastPointerTouch) => {
      input.value = value;
      onChange(value);
      close();
      if (keepFocus) input.focus();
      else input.blur?.();
    };
    function highlight() {
      Array.from(list.children).forEach((node, i) => {
        node.setAttribute('data-active', String(i === active));
      });
      if (active >= 0) {
        input.setAttribute('aria-activedescendant', `${id}-${active}`);
        list.children[active].scrollIntoView({ block: 'nearest' });
      }
    }
    function show(filter = '') {
      shown = ids.filter(value => value.toLowerCase().includes(filter.toLowerCase()));
      active = -1;
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      for (const [i, value] of shown.entries()) {
        const item = el('div', 'model-option', value);
        item.id = `${id}-${i}`;
        item.tabIndex = -1;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(value === input.value));
        item.addEventListener('mousedown', event => event.preventDefault());
        item.addEventListener('pointerdown', event => { lastPointerTouch = event.pointerType === 'touch'; });
        item.addEventListener('click', () => select(value));
        list.appendChild(item);
      }
      if (!shown.length) list.appendChild(el('p', 'model-empty', ids.length
        ? '没有匹配项，可直接输入模型 ID。' : '输入模型 ID，或在「API 与模型」中获取列表。'));
      const wasHidden = list.hidden;
      list.hidden = false;
      if (wasHidden) {
        document.addEventListener?.('pointerdown', onOutsidePointer, true);
        document.addEventListener?.('pointerup', clearPointerInside, true);
        document.addEventListener?.('pointercancel', clearPointerInside, true);
      }
      const rect = root.getBoundingClientRect();
      const vh = window.visualViewport?.height || window.innerHeight;
      const below = vh - rect.bottom;
      const above = below < 220 && rect.top > below;
      list.setAttribute('data-side', above ? 'above' : 'below');
      list.style.maxHeight = `${Math.max(120, Math.min(260, (above ? rect.top : below) - 12))}px`;
      input.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', '收起模型列表');
    }
    root.addEventListener('pointerdown', (event) => {
      pointerInside = true;
      lastPointerTouch = event.pointerType === 'touch';
    });
    root.addEventListener('pointerup', clearPointerInside);
    root.addEventListener('pointercancel', clearPointerInside);
    toggle.addEventListener('click', () => {
      if (list.hidden) { show(); if (!lastPointerTouch) input.focus(); } else close();
    });
    input.addEventListener('click', () => {
      if (list.hidden && ids.length) show();
    });
    input.addEventListener('input', () => { onChange(input.value); show(input.value); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') { close(); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) show();
        if (shown.length) {
          active = event.key === 'ArrowDown' ? (active + 1) % shown.length : (active < 0 ? shown.length - 1 : (active + shown.length - 1) % shown.length);
          highlight();
        }
      } else if (event.key === 'Enter' && !list.hidden && active >= 0) {
        event.preventDefault();
        select(shown[active], true);
      }
    });
    root.addEventListener('focusout', event => {
      if (pointerInside) return;
      if (event.relatedTarget && root.contains(event.relatedTarget)) return;
      setTimeout(() => {
        if (!pointerInside && !root.contains(document.activeElement)) close();
      }, 120);
    });
    return { root, close, show, setItems(values) { ids = [...new Set(values)].filter(Boolean); close(); } };
  }
  LT.OptionsUI.modelPicker = modelPicker;

  function mountProviders(ctx) {
    const box = ctx.box;
    let editingId = '', accessWidgets = [];
    const textProviders = (settings) => LT.Settings.providersFor(settings, 'text');

    const tip = (text, extraClass = '') => {
      const node = el('span', `info-tip${extraClass ? ' ' + extraClass : ''}`);
      node.setAttribute('tabindex', '0');
      node.setAttribute('data-tip', text);
      return node;
    };

    function renderList() {
      const settings = ctx.settings();
      const restoreFocus = ctx.list.contains(document.activeElement);
      ctx.list.replaceChildren();
      ctx.picker.replaceChildren();
      let selected;
      for (const provider of textProviders(settings)) {
        const name = displayName(provider);
        const active = provider.id === editingId;
        const status = provider.enabled === false ? '已停用' : '';
        const entry = el('button', 'provider-entry');
        entry.type = 'button';
        entry.setAttribute('data-provider-id', provider.id);
        entry.setAttribute('aria-pressed', String(active));
        entry.setAttribute('aria-controls', 'providers');
        entry.appendChild(el('span', 'provider-entry-name', name));
        if (status) entry.appendChild(el('span', 'provider-entry-state', status));
        const model = el('span', 'provider-entry-model', `${provider.models.length} 个模型`);
        model.title = model.textContent;
        entry.appendChild(model);
        entry.addEventListener('click', () => render(provider.id));
        ctx.list.appendChild(entry);
        option(ctx.picker, provider.id, status ? `${name}（${status}）` : name);
        if (active) {
          selected = entry;
          if (ctx.title) ctx.title.textContent = name;
        }
      }
      ctx.picker.value = editingId;
      if (restoreFocus) selected?.focus();
      selected?.scrollIntoView({ block: 'nearest', container: 'nearest' });
    }
    ctx.picker?.addEventListener('change', () => render(ctx.picker.value));

    function card(provider) {
      const settings = ctx.settings();
      const preset = presetFor(provider);
      const root = el('div', 'provider provider-clean');
      root.setAttribute('data-kind', 'text');

      const fieldLabel = (input, part, text) => {
        input.id = `provider-${encodeURIComponent(provider.id)}-${part}`;
        const label = el('label', 'label', text);
        label.setAttribute('for', input.id);
        return label;
      };

      const actions = el('div', 'row mt-14');
      const copy = el('button', 'ghost small', '复制');
      copy.type = 'button';
      copy.addEventListener('click', () => {
        const s = ctx.settings();
        const baseName = `${displayName(provider)} 副本`;
        const names = new Set(s.providers.map(displayName));
        let nextName = baseName, number = 2;
        while (names.has(nextName)) nextName = `${baseName} ${number++}`;
        const dup = LT.Settings.newProvider({ ...provider, name: nextName });
        s.providers.splice(s.providers.indexOf(provider) + 1, 0, dup);
        editingId = dup.id;
        ctx.save();
        ctx.onCatalogChange?.();
        render();
      });
      const peers = textProviders(settings);
      const del = el('button', 'ghost danger-text small', '删除');
      del.type = 'button';
      del.disabled = peers.length <= 1;
      del.addEventListener('click', () => {
        const s = ctx.settings();
        const allText = textProviders(s);
        if (allText.length <= 1) return;
        const replacement = allText.find(p => p !== provider && p.enabled !== false);
        if ((s.defaultTextProviderId === provider.id || usesOf(s, provider.id).length) && !replacement) {
          alert('请先启用另一个文字服务商，再删除正在使用的服务商。');
          return;
        }
        if (!confirm(`删除文字服务商「${displayName(provider)}」？`)) return;
        s.providers = s.providers.filter(p => p !== provider);
        if (s.defaultTextProviderId === provider.id && replacement) {
          s.defaultTextProviderId = replacement.id;
          s.defaultTextModel = replacement.defaultModel || replacement.models[0] || '';
        }
        for (const [key, field, modelField] of textFunctions) {
          if (s[field] === provider.id) {
            if (key === 'chat' && s.textPurposeModes?.chat !== 'default') {
              s.chatProviderId = 'local';
              s.chatModel = '';
              if (s.textPurposeModes) s.textPurposeModes.chat = 'local';
            } else if (replacement) {
              s[field] = s.defaultTextProviderId;
              s[modelField] = s.defaultTextModel;
              if (s.textPurposeModes) s.textPurposeModes[key] = 'default';
            }
          }
        }
        ctx.save();
        ctx.onCatalogChange?.();
        render();
      });
      actions.append(copy, del);

      // ---- 1. API Key ----
      const keyField = el('div', 'field');
      const key = el('input');
      key.type = 'password';
      key.autocomplete = 'off';
      key.spellcheck = false;
      const liveGemProvider = LT.Settings.providersFor(settings, 'live').find(p => p.preset === 'gemini-live');
      const hasLiveGemKey = Boolean(String(liveGemProvider?.apiKey || '').split(',').some(k => k.trim()));
      const keyTitle = provider.apiType === 'gemini' && hasLiveGemKey ? 'API Key（留空共用直播密钥）' : 'API Key';
      const keyLabel = fieldLabel(key, 'key', keyTitle);
      keyLabel.appendChild(tip('Key 明文保存在本机扩展存储，默认导出备份时自动剔除。', 'key-storage-note'));
      key.placeholder = `输入 ${identityLabel(provider)} API Key`;
      key.value = provider.apiKey;

      const showKey = el('input');
      showKey.type = 'checkbox';
      const showKeyLabel = fieldLabel(showKey, 'reveal', '显示密钥');
      showKeyLabel.className = 'check inline';
      showKeyLabel.replaceChildren(showKey, el('span', null, '显示密钥'));
      showKey.addEventListener('change', () => { key.type = showKey.checked ? 'text' : 'password'; });
      const keyHeading = el('div', 'block-head-row label');
      keyHeading.append(keyLabel, showKeyLabel);
      keyField.append(keyHeading, key);
      root.appendChild(keyField);

      // ---- 2. 连接地址（按厂商智能收敛：官方地址默认精简展示，百炼支持地域选择，中转站直接展示） ----
      const baseWrap = el('div', 'field');
      const base = el('input');
      base.type = 'text';
      base.autocomplete = 'off';
      base.spellcheck = false;
      base.value = provider.baseUrl;
      const accessBox = el('div');
      const access = LT.OptionsUI.mountHostAccess({
        container: accessBox,
        getUrl: () => provider.baseUrl || preset?.baseUrl || LT.TEXT_DEFAULT_BASE[provider.apiType],
      });
      accessWidgets.push(access);

      let apiTypeSelect = null;
      // 仅历史遗留的非 OpenAI 自定义配置展示协议框；新建自定义一律为标准 OpenAI 兼容
      if (provider.preset === 'custom' && provider.apiType !== 'openai') {
        const typeField = el('div', 'field');
        apiTypeSelect = el('select');
        for (const t of LT.TEXT_API_TYPES) option(apiTypeSelect, t.code, t.label);
        apiTypeSelect.value = provider.apiType;
        typeField.append(fieldLabel(apiTypeSelect, 'type', '兼容协议（旧版迁移配置）'), apiTypeSelect);
        root.appendChild(typeField);
      }

      if (preset?.regions?.length) {
        const regionSelect = el('select');
        for (const r of preset.regions) option(regionSelect, r.baseUrl, r.label);
        option(regionSelect, '__custom__', '自定义兼容地址…');
        const matchedRegion = preset.regions.some(r => r.baseUrl === provider.baseUrl);
        regionSelect.value = matchedRegion ? provider.baseUrl : '__custom__';
        const regionLabel = fieldLabel(regionSelect, 'region', '服务地域');
        if (preset.regionHint) regionLabel.appendChild(tip(preset.regionHint));
        const customUrlBox = el('div', 'mt-8');
        customUrlBox.hidden = matchedRegion;
        base.placeholder = preset.baseUrl;
        base.setAttribute('aria-label', '自定义接口地址');
        customUrlBox.appendChild(base);
        regionSelect.addEventListener('change', () => {
          if (regionSelect.value === '__custom__') {
            customUrlBox.hidden = false;
            base.focus();
          } else {
            customUrlBox.hidden = true;
            provider.baseUrl = regionSelect.value;
            base.value = provider.baseUrl;
            invalidate(true);
            ctx.save();
            access.refresh();
          }
        });
        baseWrap.append(regionLabel, regionSelect, customUrlBox, accessBox);
      } else if (provider.preset === 'custom') {
        const baseLabel = fieldLabel(base, 'base', '接口地址（Base URL）');
        baseLabel.appendChild(tip('填写 OpenAI 兼容接口的基础地址（通常以 /v1 结尾），程序会自动追加 /chat/completions。'));
        base.placeholder = 'https://api.example.com/v1';
        baseWrap.append(baseLabel, base, accessBox);
      } else {
        const defaultUrl = preset?.baseUrl || LT.TEXT_DEFAULT_BASE[provider.apiType];
        const hasCustomProxy = Boolean(provider.baseUrl && provider.baseUrl !== defaultUrl);
        const proxyDetails = el('details', 'proxy-details compact');
        proxyDetails.open = hasCustomProxy;
        const summary = el('summary');
        const syncProxySummary = () => {
          const customized = Boolean(provider.baseUrl && provider.baseUrl !== defaultUrl);
          summary.textContent = customized ? '接口地址（自定义）' : '接口地址';
        };
        syncProxySummary();
        const proxyBody = el('div', 'proxy-details-body');
        const protocolRule = {
          gemini: '仅支持 Gemini 原生接口。OpenAI 格式请选「OpenAI 兼容」。',
          anthropic: '仅支持 Claude 原生接口。填写域名即可，不含 /v1。',
          openai: '地址末尾不需要加 /chat/completions。',
        }[provider.apiType];
        const note = el('p', 'muted small proxy-rule-note', protocolRule);
        const row = el('div', 'row mt-8');
        base.placeholder = defaultUrl;
        base.setAttribute('aria-label', '接口地址');
        const resetUrl = el('button', 'ghost small nowrap', '恢复官方地址');
        resetUrl.type = 'button';
        resetUrl.addEventListener('click', () => {
          provider.baseUrl = defaultUrl;
          base.value = defaultUrl;
          syncProxySummary();
          invalidate(true);
          ctx.save();
          access.refresh();
        });
        row.append(base, resetUrl);
        base.addEventListener('input', syncProxySummary);
        proxyBody.append(note, row);
        proxyDetails.append(summary, proxyBody);
        baseWrap.append(proxyDetails, accessBox);
      }
      root.appendChild(baseWrap);

      // ---- 3. 模型与连接测试 ----
      const modelSection = el('div', 'field provider-model-section');
      const modelInput = el('input');
      modelInput.type = 'text';
      modelInput.placeholder = preset?.defaultModel ? `如 ${preset.defaultModel}` : '输入或选择模型 ID';
      modelInput.value = provider.defaultModel || provider.models[0] || '';
      const modelLabel = fieldLabel(modelInput, 'test-model', '模型 ID');
      const modelHeading = el('div', 'block-head-row label');
      const listBtn = el('button', 'ghost small nowrap', '获取模型列表');
      listBtn.type = 'button';
      modelHeading.append(modelLabel, listBtn);
      const addModel = el('button', 'nowrap', '添加模型');
      addModel.type = 'button';
      const modelId = () => modelInput.value.trim().replace(/^models\//, '');
      const updateAddButton = () => {
        addModel.hidden = !modelId() || provider.models.includes(modelId());
      };
      const picker = modelPicker(modelInput, `provider-model-choices-${encodeURIComponent(provider.id)}`, () => {
        invalidate(true);
        updateAddButton();
      });
      function refreshModels() {
        picker.setItems([...provider.models, ...(preset?.models || [])]);
        updateAddButton();
      }
      function importModels(ids) {
        provider.models = [...new Set([...provider.models, ...ids])];
        if (!provider.defaultModel) provider.defaultModel = provider.models[0] || '';
        if (!modelId()) modelInput.value = provider.defaultModel;
        refreshModels();
        renderList();
        ctx.save();
        ctx.onCatalogChange?.();
      }
      refreshModels();
      const testBtn = el('button', 'primary nowrap', '测试连接');
      testBtn.type = 'button';
      const modelActionRow = el('div', 'row provider-model-action-row');
      modelActionRow.append(picker.root, addModel, testBtn);
      addModel.addEventListener('click', () => {
        if (!modelId()) return;
        modelInput.value = modelId();
        importModels([modelId()]);
        listState.textContent = `已添加 ${modelId()}`;
      });

      const testState = el('p', 'muted small test-state', '');
      testState.setAttribute('role', 'status');
      const listState = el('p', 'muted small model-list-state', '');
      listState.setAttribute('role', 'status');
      modelSection.append(modelHeading, modelActionRow, testState, listState);
      root.appendChild(modelSection);

      // ---- 4. 高级折叠（别名、并发、请求路径、自定义请求头） ----
      const adv = el('details', 'advanced');
      const advSummary = el('summary');
      const syncAdvSummary = () => {
        const headerCount = Object.keys(provider.headers || {}).length;
        advSummary.textContent = headerCount ? `高级设置（${headerCount} 个请求头）` : '高级设置';
      };
      syncAdvSummary();

      const identityFields = el('div', 'two mt-14');
      const nameField = el('div', 'field');
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.placeholder = identityLabel(provider);
      nameInput.value = provider.name;
      nameInput.addEventListener('input', () => {
        provider.name = nameInput.value;
        ctx.save();
        renderList();
        ctx.onCatalogChange?.();
      });
      nameField.append(fieldLabel(nameInput, 'name', '自定义显示名称'), nameInput);

      const descField = el('div', 'field');
      const descInput = el('input');
      descInput.type = 'text';
      descInput.placeholder = '可选，如个人账号、备用接口';
      descInput.value = provider.description || '';
      descInput.addEventListener('input', () => { provider.description = descInput.value; ctx.save(); });
      descField.append(fieldLabel(descInput, 'description', '备注说明'), descInput);
      identityFields.append(nameField, descField);

      const netTwo = el('div', 'two');
      const concField = el('div', 'field');
      const conc = el('input');
      const concLabel = fieldLabel(conc, 'concurrency', '并发请求数');
      const concText = el('span', null, '');
      concLabel.replaceChildren(concText, tip('整片视频字幕与评论翻译的最大并发请求数，遇到 429 限流会自动退避等待。'));
      conc.type = 'range'; conc.min = '1'; conc.max = '6'; conc.step = '1';
      conc.value = String(provider.concurrency);
      const syncConc = () => { concText.textContent = `并发请求数：${provider.concurrency}`; };
      syncConc();
      conc.addEventListener('input', () => {
        provider.concurrency = parseInt(conc.value, 10);
        syncConc();
        ctx.save();
      });
      concField.append(concLabel, conc);

      const pathField = el('div', 'field');
      const pathSel = el('select');
      const pathLabel = fieldLabel(pathSel, 'path', '请求发送路径');
      pathLabel.appendChild(tip('官方接口直连即可；部分自建中转站若跨域被拒会自动切到扩展后台转发。'));
      for (const t of LT.TEXT_REQUEST_PATHS) option(pathSel, t.code, t.label);
      pathSel.value = provider.requestPath;
      pathSel.addEventListener('change', () => {
        provider.requestPath = pathSel.value;
        invalidate(false);
        ctx.save();
      });
      pathField.append(pathLabel, pathSel);
      netTwo.append(concField, pathField);

      const headerBox = el('div', 'custom-headers-inline');
      const headerTitle = el('div', 'label', '自定义 HTTP 请求头（可选）');
      headerTitle.appendChild(tip('仅特殊网关鉴权需要，同名项覆盖默认请求头。明文保存在本机，默认备份不包含。'));
      const headerRows = el('div', 'header-rows');
      const headerState = el('p', 'muted small');
      const addHeader = el('button', 'ghost small', '＋ 添加请求头');
      addHeader.type = 'button';
      const showHeaders = el('button', 'ghost small', '显示值');
      showHeaders.type = 'button';
      let valuesVisible = false;
      const rows = Object.entries(provider.headers || {}).map(([n, v]) => ({ name: n, value: v }));
      const saveHeaders = () => {
        provider.headers = LT.Settings.normalizeHeaders(Object.fromEntries(rows.map(r => [r.name, r.value])));
        headerState.textContent = LT.Settings.headerError(provider.headers);
        syncAdvSummary();
        invalidate(true);
        ctx.save();
      };
      function renderHeaders() {
        headerRows.replaceChildren();
        for (const row of rows) {
          const group = el('div', 'header-row');
          const hName = el('input'), hVal = el('input'), remove = el('button', 'ghost small', '移除');
          remove.type = 'button';
          hName.type = 'text'; hVal.type = valuesVisible ? 'text' : 'password';
          hName.placeholder = '名称，如 X-Api-Key'; hVal.placeholder = '请求头值';
          hName.autocomplete = 'off'; hVal.autocomplete = 'off'; hName.spellcheck = false; hVal.spellcheck = false;
          hName.value = row.name; hVal.value = row.value;
          hName.addEventListener('input', () => { row.name = hName.value; saveHeaders(); });
          hVal.addEventListener('input', () => { row.value = hVal.value; saveHeaders(); });
          remove.addEventListener('click', () => { rows.splice(rows.indexOf(row), 1); saveHeaders(); renderHeaders(); });
          group.append(hName, hVal, remove);
          headerRows.appendChild(group);
        }
      }
      addHeader.addEventListener('click', () => { rows.push({ name: '', value: '' }); renderHeaders(); });
      showHeaders.addEventListener('click', () => {
        valuesVisible = !valuesVisible;
        showHeaders.textContent = valuesVisible ? '隐藏值' : '显示值';
        renderHeaders();
      });
      renderHeaders();
      const headerActions = el('div', 'row');
      headerActions.append(addHeader, showHeaders);
      headerBox.append(headerTitle, headerRows, headerActions, headerState);

      adv.append(advSummary, identityFields, netTwo, headerBox, actions);
      root.appendChild(adv);

      // ---- 事件绑定与连通性/生成测试 ----
      let revision = 0, pending = null;
      accessWidgets.push({ dispose() { revision++; pending?.abort(); } });
      const busy = (on) => {
        testBtn.disabled = on || provider.enabled === false;
        listBtn.disabled = on || provider.enabled === false;
      };
      function invalidate(clearModels = false) {
        revision++;
        pending?.abort();
        pending = null;
        busy(false);
        testState.textContent = '';
        if (clearModels) {
          listState.textContent = '';
          listBtn.textContent = '获取模型列表';
        }
      }
      key.addEventListener('input', () => {
        provider.apiKey = key.value;
        invalidate(true);
        ctx.save();
      });
      base.addEventListener('input', () => {
        provider.baseUrl = base.value;
        invalidate(true);
        ctx.save();
        access.refresh();
      });
      apiTypeSelect?.addEventListener('change', () => {
        provider.apiType = apiTypeSelect.value;
        invalidate(true);
        ctx.save();
        access.refresh();
      });

      const viaNote = (via) => (via === 'relay' ? ' · 经后台转发' : '');
      async function runRequest(kind) {
        if (provider.enabled === false) {
          testState.textContent = '请先启用此服务商。';
          return;
        }
        const ticket = ++revision;
        pending?.abort();
        const controller = pending = new AbortController();
        const current = () => ticket === revision;
        const chosenModel = modelId();
        const actualKind = kind === 'test' ? (chosenModel ? 'generate' : 'probe') : kind;
        const stateNode = actualKind === 'list' ? listState : testState;
        busy(true);
        stateNode.textContent = actualKind === 'list' ? '正在从接口获取可用模型…'
          : actualKind === 'generate' ? `正在测试 ${chosenModel} 翻译生成…` : '正在查询接口连通性…';
        let testedConfig, testedSettingsSignature;
        try {
          const snapshot = LT.Settings.normalize(ctx.settings());
          testedConfig = LT.TextModel.resolve(snapshot, provider.id, chosenModel);
          testedSettingsSignature = LT.OptionsUI.providerSignature(snapshot, provider.id);
          if (!await access.authorize()) {
            if (current()) stateNode.textContent = '未获得该域名访问权限，请先点击上方「授权」后重试。';
            return;
          }
          if (!current()) return;
          if (actualKind === 'list') {
            const ids = await LT.TextModel.listModels(testedConfig, controller.signal);
            if (!current()) return;
            importModels(ids);
            listBtn.textContent = '刷新列表';
            listState.textContent = ids.length
              ? `已获取 ${new Set(ids).size} 个模型`
              : '未返回模型列表，可手动添加模型 ID。';
          } else if (actualKind === 'probe') {
            const result = await LT.TextModel.probe(testedConfig, controller.signal);
            if (!current()) return;
            testState.textContent = (result.ok ? '✓ ' : '✗ ') + result.message + (result.ms ? ` · ${result.ms} ms` : '') + viaNote(result.via);
            if (Array.isArray(result.models) && result.models.length) {
              importModels(result.models);
            }
          } else {
            const result = await LT.TextModel.generateTest(testedConfig, controller.signal);
            if (!current()) return;
            ctx.onTest?.({ providerId: provider.id, signature: JSON.stringify(testedConfig), settingsSignature: testedSettingsSignature, ok: true });
            testState.textContent = `✓ ${chosenModel} 测试通过 · ${result.ms} ms${viaNote(result.via)} · 试译「${result.sample}」`;
          }
        } catch (err) {
          if (!current() || err.name === 'AbortError') return;
          if (actualKind === 'generate' && testedConfig) {
            ctx.onTest?.({ providerId: provider.id, signature: JSON.stringify(testedConfig), settingsSignature: testedSettingsSignature, ok: false });
          }
          stateNode.textContent = (actualKind === 'list' ? '获取列表失败：' : '✗ 测试失败：') + describeError(err);
        } finally {
          if (current()) { pending = null; busy(false); }
        }
      }
      testBtn.addEventListener('click', () => runRequest('test'));
      listBtn.addEventListener('click', () => runRequest('list'));
      busy(false);

      return root;
    }

    function render(nextEditingId) {
      if (typeof nextEditingId === 'string' && nextEditingId) editingId = nextEditingId;
      for (const access of accessWidgets) access.dispose();
      accessWidgets = [];
      box.replaceChildren();
      const settings = ctx.settings();
      const shown = textProviders(settings);
      if (!shown.some(p => p.id === editingId)) {
        editingId = shown.find(p => p.id === settings.defaultTextProviderId)?.id || shown[0]?.id || '';
      }
      renderList();
      const active = shown.find(p => p.id === editingId);
      if (active) box.appendChild(card(active));
    }

    return { render, edit: id => render(id) };
  }

  LT.OptionsUI.mountProviders = mountProviders;
})();
