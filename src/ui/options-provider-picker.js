/** 添加文字服务商。 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  LT.OptionsUI = LT.OptionsUI || {};

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function mountProviderPicker({ button, dialog, closeButton, catalog, onChoose }) {
    const search = node('input', 'provider-search');
    search.type = 'text';
    search.placeholder = '搜索服务商或模型';
    search.setAttribute('aria-label', search.placeholder);
    search.autocomplete = 'off';
    const grid = node('div', 'provider-catalog-cards');
    const empty = node('div', 'provider-catalog-empty', '没有匹配的服务商');
    empty.setAttribute('role', 'status');
    empty.hidden = true;
    catalog.replaceChildren(search, grid, empty);
    const entries = [];
    const presets = LT.PROVIDER_PRESETS.filter(item => item.kind === 'text' && !item.pending && !item.fixed);
    for (const preset of presets) {
      const item = node('button', 'provider-catalog-card');
      item.type = 'button';
      item.dataset.preset = preset.code;
      item.dataset.kind = 'text';

      item.appendChild(node('span', '', preset.label));
      const model = node('small', 'muted', preset.defaultModel);
      if (preset.defaultModel) item.appendChild(model);
      item.addEventListener('click', () => {
        dialog.close();
        onChoose(preset, model.textContent);
      });
      if (preset.code === 'custom') {
        catalog.appendChild(item);
      } else {
        grid.appendChild(item);
        entries.push({ item, preset, model });
      }
    }

    function filter() {
      const query = search.value.trim().toLowerCase();
      for (const { item, preset, model } of entries) {
        const byName = `${preset.label} ${preset.code}`.toLowerCase().includes(query);
        const match = !byName && preset.models.find(id => id.toLowerCase().includes(query));
        item.hidden = !match && !byName;
        model.textContent = match || preset.defaultModel;
      }
      empty.hidden = entries.some(({ item }) => !item.hidden);
      grid.scrollTop = 0;
    }
    search.addEventListener('input', filter);

    button.addEventListener('click', () => {
      search.value = '';
      filter();
      dialog.showModal();
      search.focus();
      button.setAttribute('aria-expanded', 'true');
    });
    closeButton.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => button.setAttribute('aria-expanded', 'false'));
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
  }

  LT.OptionsUI.mountProviderPicker = mountProviderPicker;
})();
