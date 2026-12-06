/**
 * Gemini Live Translate WebSocket 客户端。
 *
 * - setup 结构见 docs/development.md，修改字段位置前先验证协议
 * - 单连接约 590s 被服务端 GoAway 断开：505s 主动轮换 + goAway 消息即时轮换
 * - 异常断线：指数退避重连，并把最近 1 秒已发送音频塞回队首弥补断点
 * - 音频块进有界队列，断线期间自动积压、恢复后追发
 *
 * 浏览器由事件循环执行连接回调，异步操作仍然可能交错。generation 计数必须保留：轮换/重连之后，
 * 旧 socket 的 onclose / onmessage 还会继续到达，得靠代际号作废掉。
 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;

  const MAX_QUEUE = 200; // 约 20 秒积压上限，超出丢最旧
  const OVERLAP_CHUNKS = 10; // 异常断线重发最近 1 秒
  const HANDSHAKE_TIMEOUT_MS = 12000;
  const MAX_BUFFERED = 512 * 1024;

  function toBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  }

  /** WebSocket 拿不到 HTTP 状态码，只能按关闭码猜原因，否则用户完全看不出为什么连不上。 */
  function handshakeHint(code) {
    if (code === 1006) return '连不上服务器（检查网络代理是否放行 generativelanguage.googleapis.com）';
    if (code === 1008) return '被服务端拒绝（多半是 API Key 无效或没有 Live API 权限）';
    if (code === 1007 || code === 1002) return '服务端拒绝了 setup 配置';
    return `握手失败（close ${code}）`;
  }

  class GeminiLiveClient {
    /**
     * @param {{keyProvider:()=>string, baseUrl:string, prompt:string, targetLang:string,
     *          echoTargetLanguage:boolean, rotateAfterMs:number,
     *          listener:{onState:(s:string)=>void, onInputText:(t:string)=>void,
     *                    onOutputText:(t:string)=>void}}} opts
     */
    constructor(opts) {
      this.opts = opts;
      this.listener = opts.listener;

      this.queue = [];
      this.sentRing = [];
      this.running = false;
      this.ws = null;
      this.ready = false;
      this.generation = 0;
      this.reconnectDelayMs = 1000;
      this.failedHandshakes = 0;
      this.chunksSent = 0;
      this.droppedChunks = 0;

      this.rotateTimer = null;
      this.watchdogTimer = null;
      this.reconnectTimer = null;
      this.drainTimer = null;
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.drainTimer = setInterval(() => this.#drain(), 100);
      this.#connect('connecting');
    }

    stop() {
      if (!this.running) return;
      this.running = false;
      this.generation++;
      clearTimeout(this.rotateTimer);
      clearTimeout(this.watchdogTimer);
      clearTimeout(this.reconnectTimer);
      clearInterval(this.drainTimer);
      const ws = this.ws;
      this.ws = null;
      this.ready = false;
      if (ws) ws.close(1000, 'bye');
      this.queue.length = 0;
      this.sentRing.length = 0;
      this.#state('stopped');
    }

    /** 采集侧调用：塞入一块 100ms/16k/mono 的 PCM。 */
    feedChunk(u8) {
      if (!this.running) return;
      if (this.queue.length >= MAX_QUEUE) { this.queue.shift(); this.droppedChunks++; }
      this.queue.push(u8);
      this.#drain();
    }

    // ---------- 连接管理 ----------

    #connect(state = 'reconnecting') {
      if (!this.running) return;
      this.ready = false;
      clearTimeout(this.rotateTimer);
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.watchdogTimer);
      const gen = ++this.generation;
      const old = this.ws;
      this.ws = null;
      if (old) old.close(1000, 'replace');
      this.#state(state);

      const key = this.opts.keyProvider();
      if (!key) {
        this.#state('error:未配置 API Key');
        return;
      }
      const url =
        this.opts.baseUrl.replace(/\/+$/, '') +
        LT.WS_PATH +
        '?key=' +
        encodeURIComponent(key);

      let ws;
      try {
        ws = new WebSocket(url);
      } catch (err) {
        this.#state('error:' + (err && err.message ? err.message : '无法创建连接'));
        this.#scheduleReconnect(true);
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      let sawError = false;
      ws.onopen = () => {
        if (gen !== this.generation) return;
        ws.send(this.#buildSetupJson());
      };
      ws.onerror = () => {
        sawError = true;
      };
      ws.onmessage = (e) => {
        if (gen !== this.generation || !this.running) return;
        const text =
          typeof e.data === 'string'
            ? e.data
            : new TextDecoder().decode(new Uint8Array(e.data));
        this.#handle(gen, text);
      };
      ws.onclose = (e) => {
        if (gen !== this.generation || !this.running) return;
        this.listener.onDiagnostic?.('connection_close', { code: e.code, reason: e.reason || '', generation: gen });
        if (!this.ready) {
          this.failedHandshakes++;
          if (this.failedHandshakes >= 2) {
            this.#state('error:' + handshakeHint(e.code));
          }
        }
        this.#scheduleReconnect(sawError || !this.ready);
      };

      this.#armWatchdog(gen);
    }

    /** 连上却拿不到 setupComplete（卡在握手）时强制重连自愈。 */
    #armWatchdog(gen) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = setTimeout(() => {
        if (!this.running || this.generation !== gen || this.ready) return;
        console.warn('[流译] 握手超时，强制重连 gen=' + gen);
        const old = this.ws;
        this.generation++; // 作废旧连接回调，避免它的 onclose 再触发一次重连
        if (old) old.close(4000, 'handshake timeout');
        this.#scheduleReconnect(true);
      }, HANDSHAKE_TIMEOUT_MS);
    }

    /**
     * 轮换。fromGen 是触发时的代际：定时任务与 goAway 可能同时排队，
     * 后到的看到代际已推进就跳过，避免重复轮换。
     */
    #rotate(fromGen) {
      if (!this.running || this.generation !== fromGen) return;
      this.#connect('rotating'); // 统一作废旧回调、取消旧定时器并关闭旧连接
    }

    #scheduleReconnect(abrupt) {
      if (!this.running) return;
      this.ready = false;
      clearTimeout(this.rotateTimer);
      clearTimeout(this.watchdogTimer);
      clearTimeout(this.reconnectTimer);
      if (abrupt) this.#prependOverlap();
      if (this.failedHandshakes < 2) this.#state('reconnecting');
      const delay = this.reconnectDelayMs;
      this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 15000);
      this.reconnectTimer = setTimeout(() => {
        if (this.running) this.#connect();
      }, delay);
    }

    #prependOverlap() {
      if (this.sentRing.length === 0) return;
      this.queue = this.sentRing.concat(this.queue);
      this.sentRing.length = 0;
      if (this.queue.length > MAX_QUEUE) {
        this.queue.splice(0, this.queue.length - MAX_QUEUE);
      }
    }

    // ---------- 收发 ----------

    #handle(gen, text) {
      let o;
      try {
        o = JSON.parse(text);
      } catch (_) {
        console.warn('[流译] 无法解析的消息：', text.slice(0, 120));
        return;
      }

      if (o.setupComplete) {
        this.ready = true;
        this.reconnectDelayMs = 1000;
        this.failedHandshakes = 0;
        clearTimeout(this.watchdogTimer);
        clearTimeout(this.rotateTimer);
        this.rotateTimer = setTimeout(() => this.#rotate(gen), this.opts.rotateAfterMs);
        this.#state('ready');
        this.#drain();
        return;
      }
      if (o.goAway) {
        this.#rotate(gen);
        return;
      }

      const sc = o.serverContent;
      if (!sc) return;
      const input = sc.inputTranscription && sc.inputTranscription.text;
      if (input) this.listener.onInputText(input, { generation: gen });
      const output = sc.outputTranscription && sc.outputTranscription.text;
      if (output) this.listener.onOutputText(output, { generation: gen });
      // 当前使用 TEXT 模态不请求语音输出；即使服务端附带 modelTurn 音频块也直接忽略
    }

    #drain() {
      const ws = this.ws;
      if (!this.ready || !ws || ws.readyState !== WebSocket.OPEN) return;
      while (this.queue.length > 0) {
        if (ws.bufferedAmount > MAX_BUFFERED) break;
        const chunk = this.queue.shift();
        let payload;
        try {
          payload =
            '{"realtimeInput":{"audio":{"data":"' +
            toBase64(chunk) +
            '","mimeType":"audio/pcm;rate=16000"}}}';
        } catch (err) {
          this.droppedChunks++;
          this.sendErrors = (this.sendErrors || 0) + 1;
          if (this.sendErrors === 1 || this.sendErrors % 50 === 0) {
            console.warn('[流译] Gemini 音频编码失败：', err);
            this.listener.onDiagnostic?.('audio_encode_error', { message: String(err && err.message || err), count: this.sendErrors });
          }
          continue;
        }
        try {
          ws.send(payload);
        } catch (err) {
          this.queue.unshift(chunk);
          this.sendErrors = (this.sendErrors || 0) + 1;
          if (this.sendErrors === 1 || this.sendErrors % 50 === 0) {
            console.warn('[流译] Gemini 音频发送失败：', err);
            this.listener.onDiagnostic?.('audio_send_error', { message: String(err && err.message || err), count: this.sendErrors });
          }
          break;
        }
        this.sentRing.push(chunk);
        if (this.sentRing.length > OVERLAP_CHUNKS) this.sentRing.shift();
        this.chunksSent++;
        if (this.chunksSent % 150 === 0) this.#audioStats();
      }
    }

    #audioStats() {
      this.listener.onDiagnostic?.('audio_sent', { sentChunks: this.chunksSent, queuedChunks: this.queue.length, droppedChunks: this.droppedChunks });
    }

    #buildSetupJson() {
      const setup = {
        model: LT.MODEL,
        generationConfig: {
          responseModalities: ['TEXT'],
          translationConfig: {
            targetLanguageCode: this.opts.targetLang,
            echoTargetLanguage: !!this.opts.echoTargetLanguage,
          },
        },
        // 这两个必须在 setup 顶层，放进 generationConfig 会 close 1007
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      };
      if (this.opts.prompt && this.opts.prompt.trim()) {
        setup.systemInstruction = { parts: [{ text: this.opts.prompt }] };
      }
      return JSON.stringify({ setup });
    }

    #state(s) {
      this.listener.onState(s);
    }
  }

  LT.GeminiLiveClient = GeminiLiveClient;
})();
