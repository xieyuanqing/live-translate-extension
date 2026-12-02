/**
 * 字幕稳定器。
 * 把 Live Translate 的碎片输出整理成「确认行 + 当前行」：
 * - 碎片边界重叠合并（服务端偶尔把结尾几个字重发一遍）
 * - 句末标点切句并吸附后置引号/括号/组合标点；与上一句相同/被包含的句子直接丢弃（治复读）
 * - 跨碎片迟到的孤立闭合标点直接补回上一句末尾，不单独占行闪现
 * - idleCommitMs 无新碎片、或当前行超 maxCurrentChars 时强制转正；分段结束对未完短半句做短时等待续接
 *
 * onRender 直接返回本次新确认的句子数组，调用方据此追加字幕。
 */
globalThis.LT = globalThis.LT || {};

(() => {
  const LT = globalThis.LT;
  const TERMINATORS = new Set(['。', '！', '？', '…', '～', '!', '?']);
  const CLOSERS = new Set([
    '”', '"', '’', "'", '」', '』', '）', ')', '】', ']', '》', '〉',
    '…', '～', '~', '！', '!', '？', '?', '。', '♪',
  ]);
  const ORPHAN_PUNCT_RE = /^[\s”"’'」』）)】\]》〉…～~。，、！？!?,.·♪]+$/;
  const SEGMENT_HOLD_MAX_CHARS = 14;
  const SEGMENT_HOLD_MS = 1200;

  class SubtitleStabilizer {
    /**
     * @param {{idleCommitMs:number, maxCurrentChars:number,
     *          detectOverlap?:boolean, suppressRepeats?:boolean,
     *          onRender:(current:string, committed:string[])=>void,
     *          onPatchLast?:(suffix:string)=>void}} opts
     */
    constructor(opts) {
      this.idleCommitMs = opts.idleCommitMs;
      this.maxCurrentChars = opts.maxCurrentChars;
      this.onRender = opts.onRender;
      this.onPatchLast = opts.onPatchLast || null;
      // 千问的 delta 是明确的增量；真实重复应保留，不能套用 Gemini 的文本猜测去重。
      this.detectOverlap = opts.detectOverlap !== false;
      this.suppressRepeats = opts.suppressRepeats !== false;
      this.current = '';
      this.lastCommitted = '';
      this.idleTimer = null;
    }

    onFragment(t) {
      if (!t) return;
      this.#appendWithOverlap(t);
      // 刚切完上一句后迟到的右引号等孤立闭合符，直接补回上一句末尾，避免单字符占行闪现。
      if (this.lastCommitted && ORPHAN_PUNCT_RE.test(this.current)) {
        const suffix = this.current.trim();
        this.current = '';
        clearTimeout(this.idleTimer);
        if (suffix) {
          this.lastCommitted += suffix;
          this.onPatchLast?.(suffix);
        }
        this.onRender(this.current, []);
        return;
      }
      const committed = this.#commit(this.current.length >= this.maxCurrentChars);
      this.#armIdle(this.idleCommitMs);
      this.onRender(this.current, committed);
    }

    /** 单个服务端输出段结束：已有长分句立即转正；未带句末标点的短半句暂留片刻等待下半句续接。 */
    completeSegment() {
      if (!this.current.trim()) {
        this.current = '';
        clearTimeout(this.idleTimer);
        return [];
      }
      if (ORPHAN_PUNCT_RE.test(this.current)) {
        const suffix = this.current.trim();
        this.current = '';
        clearTimeout(this.idleTimer);
        if (suffix && this.lastCommitted) {
          this.lastCommitted += suffix;
          this.onPatchLast?.(suffix);
        }
        this.onRender(this.current, []);
        return [];
      }
      if (this.current.length < SEGMENT_HOLD_MAX_CHARS) {
        const committed = this.#commit(false);
        this.#armIdle(Math.min(this.idleCommitMs, SEGMENT_HOLD_MS));
        if (committed.length) this.onRender(this.current, committed);
        return committed;
      }
      return this.flush();
    }

    /** 会话结束时把残留的当前行全部转正。 */
    flush() {
      clearTimeout(this.idleTimer);
      if (ORPHAN_PUNCT_RE.test(this.current)) {
        const suffix = this.current.trim();
        this.current = '';
        if (suffix && this.lastCommitted) {
          this.lastCommitted += suffix;
          this.onPatchLast?.(suffix);
        }
        this.onRender(this.current, []);
        return [];
      }
      const committed = this.#commit(true);
      if (committed.length) this.onRender(this.current, committed);
      return committed;
    }

    reset() {
      clearTimeout(this.idleTimer);
      this.current = '';
      this.lastCommitted = '';
    }

    #armIdle(delayMs) {
      clearTimeout(this.idleTimer);
      if (this.current.length > 0) {
        this.idleTimer = setTimeout(() => {
          const late = this.#commit(true);
          this.onRender(this.current, late);
        }, delayMs);
      }
    }

    /** 若新碎片的开头和缓冲区结尾重叠（>=2 字），只追加不重叠的部分。 */
    #appendWithOverlap(frag) {
      const tail = this.current;
      let k = this.detectOverlap ? Math.min(tail.length, frag.length) : 0;
      while (k > 0) {
        if (tail.slice(tail.length - k) === frag.slice(0, k)) break;
        k--;
      }
      if (k < 2) k = 0; // 单字重叠多半是巧合（"…的" + "的…"），不按重叠处理
      this.current = tail + frag.slice(k);
    }

    /** 把 current 中已到句末的部分（连同紧随其后的引号/括号）切出去转正。force = 无句末标点也全部转正。 */
    #commit(force) {
      const text = this.current;
      let cut = -1;
      for (let i = text.length - 1; i >= 0; i--) {
        if (TERMINATORS.has(text[i])) {
          cut = i;
          while (cut + 1 < text.length && CLOSERS.has(text[cut + 1])) cut++;
          break;
        }
      }
      let done;
      let rest;
      if (cut >= 0) {
        done = text.slice(0, cut + 1);
        rest = text.slice(cut + 1);
      } else if (force && text.trim()) {
        done = text;
        rest = '';
      } else {
        return [];
      }
      this.current = rest;
      if (ORPHAN_PUNCT_RE.test(this.current)) {
        done += this.current;
        this.current = '';
      }

      const committed = [];
      for (const raw of this.#splitSentences(done)) {
        const sentence = raw.trim();
        if (!sentence || ORPHAN_PUNCT_RE.test(sentence)) continue;
        // 连续重复：和上一句相同，或整句包含在上一句里 → 丢弃
        if (this.suppressRepeats && (sentence === this.lastCommitted || this.lastCommitted.includes(sentence))) continue;
        this.lastCommitted = sentence;
        committed.push(sentence);
      }
      // 一个服务端碎片可能同时包含多句；去重基线取合并后的整段
      if (committed.length > 0) this.lastCommitted = committed.join('');
      return committed;
    }

    #splitSentences(s) {
      const out = [];
      let cur = '';
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        cur += ch;
        if (TERMINATORS.has(ch)) {
          while (i + 1 < s.length && CLOSERS.has(s[i + 1])) {
            cur += s[++i];
          }
          out.push(cur);
          cur = '';
        }
      }
      if (cur.trim()) out.push(cur);
      return out;
    }
  }

  LT.SubtitleStabilizer = SubtitleStabilizer;
})();
