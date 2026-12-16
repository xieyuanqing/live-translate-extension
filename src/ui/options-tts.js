/** 朗读设置和真实试听；使用与右键相同的后台合成、播放和取消链路。 */
globalThis.LT = globalThis.LT || {};
(() => {
  const LT = globalThis.LT;
  LT.OptionsUI = LT.OptionsUI || {};
  function mountSpeech(ctx) {
    const $ = ctx.$;
    let port = null, heartbeat = null, requestId = 0, renderedSignature = '';

    function setPreviewState(text, active) {
      $('ttsPreviewState').textContent = text;
      $('ttsStopPreview').disabled = !active;
    }

    function stop() {
      requestId++;
      try { port?.postMessage({ type: 'stop' }); } catch (_) { /* 已断开 */ }
      if (!$('ttsStopPreview').disabled) setPreviewState('已停止', false);
      else setPreviewState($('ttsPreviewState').textContent, false);
    }

    function render() {
      const snapshot = LT.Settings.normalize(ctx.settings());
      let signature;
      try { signature = JSON.stringify(LT.Selection.resolve(snapshot)); }
      catch (error) { signature = JSON.stringify([snapshot.ttsProviderId, error.message]); }
      if (renderedSignature && signature !== renderedSignature) stop();
      renderedSignature = signature;
      $('ttsRate').value = String(snapshot.ttsRate);
    }

    async function preview(text) {
      setPreviewState('准备中…', true);
      const id = ++requestId;
      try {
        const snapshot = LT.Settings.normalize(ctx.settings());
        const config = LT.Selection.resolve(snapshot);
        if (config.provider === 'gemini') {
          const origins = [LT.Settings.hostPattern(config.baseUrl)];
          const granted = await chrome.permissions.request({ origins });
          if (id !== requestId) return;
          if (!granted) {
            setPreviewState('未获得接口域名权限，请在「API 与模型 → 语音合成」中授权后重试。', false);
            return;
          }
        }
        await ctx.flush();
        if (id !== requestId) return;
        if (!port) {
          port = chrome.runtime.connect({ name: LT.Selection.PORT });
          heartbeat = setInterval(() => { try { port.postMessage({ type: 'ping' }); } catch (_) { /* 断线回调处理 */ } }, 10000);
          port.onMessage.addListener(message => {
            if (message.type !== 'speech' || message.requestId !== requestId) return;
            const textMsg = message.error || ({ preparing: '准备中…', playing: '播放中', ended: '试听完成', stopped: '已停止' })[message.phase] || '';
            setPreviewState(textMsg, ['preparing', 'playing'].includes(message.phase));
          });
          port.onDisconnect.addListener(() => {
            clearInterval(heartbeat);
            port = null;
            setPreviewState('连接已断开，请重新试听', false);
          });
        }
        port.postMessage({ type: 'speak', text, requestId: id, rate: config.rate });
      } catch (error) {
        if (id !== requestId) return;
        setPreviewState(LT.Selection.safeError(error, ctx.settings()), false);
      }
    }

    function bind() {
      const choices = [[0.85, '慢一点 · 0.85×'], [1, '正常 · 1×'], [1.15, '快一点 · 1.15×']];
      const select = $('ttsRate');
      for (const [value, label] of choices) {
        const choice = document.createElement('option');
        choice.value = value;
        choice.textContent = label;
        select.append(choice);
      }
      select.addEventListener('change', () => {
        stop();
        ctx.save({ ttsRate: Number(select.value) });
        render();
      });
      const jaSample = '今日はいい天気ですね。東京で友達と会います。';
      const enSample = 'Hello! This is a short reading test. How are you today?';
      $('ttsPreviewJa').addEventListener('click', () => preview(jaSample));
      $('ttsPreviewEn').addEventListener('click', () => preview(enSample));
      $('ttsStopPreview').addEventListener('click', stop);
      window.addEventListener('pagehide', () => { clearInterval(heartbeat); port?.disconnect(); });
      render();
    }
    return { bind, stop, render };
  }
  LT.OptionsUI.mountSpeech = mountSpeech;
})();
