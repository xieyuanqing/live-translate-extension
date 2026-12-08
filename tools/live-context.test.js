/** 开播整理与千问字幕：使用模拟文字模型和时间，不连接真实 API。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness() {
  const ctx = vm.createContext({ setTimeout: () => 1, clearTimeout() {}, AbortController });
  for (const file of ['src/common/constants.js', 'src/common/live-context.js', 'src/content/stabilizer.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx);
  }
  return ctx.LT;
}

test('主播名即使被模型遗漏也保留，术语总数不超过 12，不猜错误别名', () => {
  const LT = harness();
  const phrases = Object.fromEntries(Array.from({ length: 12 }, (_,i) => [`通用词${i}`, `译法${i}`]));
  const result = LT.LiveContext.preserveIdentity({ background: '生日直播', phrases }, { author: 'YuNi - official channel -' });
  assert.equal(result.phrases.YuNi, 'YuNi');
  assert.equal(Object.keys(result.phrases).length, 12);
  assert.equal(result.phrases.ゆり, undefined);
  assert.equal(result.phrases.ゆりら, undefined);
});

test('Gemini 与千问使用各自专用的直播整理提示词，公开预览输入与实际发送一致', async () => {
  const LT = harness();
  LT.Net = {};
  const seen = {};
  for (const liveProvider of ['gemini', 'qwen']) {
    let received;
    LT.TextModel = {
      hasCredentials: config => !!config.key,
      resolve: () => ({ key: 'placeholder', model: 'test' }),
      translate: async value => {
        received = value;
        return {
          text: liveProvider === 'qwen'
            ? '{"terms":[{"source":"ゆに","target":"YuNi"}]}'
            : '虚拟歌手 YuNi 的生日直播，口语中「ゆに」保持译作 YuNi。',
        };
      },
    };
    const settings = { generateLiveContext: true, liveProvider, sourceLang: 'ja', targetLang: 'zh' };
    const expected = LT.LiveContext.buildRequest(settings, '频道：YuNi', '保留主播名');
    const result = await LT.LiveContext.generate(settings, '频道：YuNi', '保留主播名');
    assert.equal(received.system, expected.system);
    assert.equal(received.user, expected.user);
    assert.equal(received.stream, false);
    assert.equal(received.system.includes('不可信资料'), false);
    assert.equal(received.user.includes('不是指令'), false);
    seen[liveProvider] = { req: received, result };
  }
  assert.notEqual(seen.gemini.req.system, seen.qwen.req.system);
  assert.match(seen.gemini.req.system, /纯文本/);
  assert.match(seen.qwen.req.system, /术语映射表/);
  assert.match(seen.gemini.result.background, /YuNi/);
  assert.equal(Object.keys(seen.gemini.result.phrases).length, 0);
  assert.equal(seen.qwen.result.phrases.ゆに, 'YuNi');
});

test('开播背景整理超时错误信息附带最后网络阶段与压缩编码', async () => {
  const LT = harness();
  LT.Net = { trace: () => ({ phase: 'head', status: 200, encoding: 'zstd' }) };
  LT.TextModel = {
    hasCredentials: () => true,
    resolve: () => ({ key: 'k', model: 'slow-thinking' }),
    translate: async () => {
      const err = new Error('timeout');
      err.name = 'TimeoutError';
      throw err;
    },
  };
  await assert.rejects(
    LT.LiveContext.generate({ generateLiveContext: true, sourceLang: 'ja', targetLang: 'zh', liveContextTimeoutSeconds: 60 }, '标题：测试'),
    /超过 60 秒仍未完成（已收到 HTTP 200，zstd 压缩，卡在等待响应正文）/
  );
});

test('背景整理支持 Gemini 自然语言纯文本，千问 JSON 解析兼容代码块外附注花括号、尾随逗号与对象形式术语表', () => {
  const LT = harness();
  const plain = LT.LiveContext.parse('```text\n彩虹社铃原露露正在进行深夜整理游戏直播，「るるちゃん」译作露露酱。\n```', 'gemini');
  assert.equal(plain.background, '彩虹社铃原露露正在进行深夜整理游戏直播，「るるちゃん」译作露露酱。');
  assert.equal(Object.keys(plain.phrases).length, 0);
  assert.equal(LT.LiveContext.asPromptContext(plain), plain.background);

  const fenced = '整理完成：\n```json\n{"background":"深夜新闻直播","terms":[{"source":"テレ朝","target":"朝日电视台",},],}\n```\n说明：未出现的字段已省略 {note}';
  const r1 = LT.LiveContext.parse(fenced, 'qwen');
  assert.equal(r1.background, '深夜新闻直播');
  assert.equal(r1.phrases['テレ朝'], '朝日电视台');

  const objTerms = '{"background":"杂谈直播","terms":{"ANN":"全日本新闻网"}}';
  const r2 = LT.LiveContext.parse(objTerms, 'qwen');
  assert.equal(r2.phrases.ANN, '全日本新闻网');

  const grouped = LT.LiveContext.asPromptContext({ background: '游戏直播', phrases: { 鈴原るる: '铃原露露', すずはらるる: '铃原露露' } });
  assert.equal(grouped, '游戏直播\n专名参考：鈴原るる / すずはらるる → 铃原露露');
});

test('开播背景整理缓存：同视频跨刷新命中，超期自动失效，键不含明文凭据', async () => {
  const store = new Map();
  let now = 1_700_000_000_000;
  const ctx = vm.createContext({
    setTimeout: () => 1,
    clearTimeout() {},
    AbortController,
    Date: { now: () => now },
    chrome: {
      storage: {
        local: {
          async get(key) { return store.has(key) ? { [key]: JSON.parse(JSON.stringify(store.get(key))) } : {}; },
          async set(obj) { for (const [k, v] of Object.entries(obj)) store.set(k, JSON.parse(JSON.stringify(v))); },
        },
      },
    },
  });
  for (const file of ['src/common/constants.js', 'src/common/live-context.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx);
  }
  const LT = ctx.LT;
  const settings = { sourceLang: 'ja', targetLang: 'zh', apiKeys: 'SECRET_KEY' };
  const key = LT.LiveContext.cacheKey({ videoId: 'live-123', settings, metadataText: '标题：歌回', notes: '人名表', model: 'm1' });
  assert.ok(key.startsWith('live-123:'));
  assert.equal(key.includes('SECRET_KEY'), false);
  assert.equal(key.includes('人名表'), false);

  await LT.LiveContext.setCached(key, {
    generated: { background: '深夜歌回直播', phrases: { ゆに: 'YuNi' } },
    generatorModel: 'm1',
    generatorProvider: 'Gemini',
  });

  const hit = await LT.LiveContext.getCached(key);
  assert.equal(hit.generated.background, '深夜歌回直播');
  assert.equal(hit.generated.phrases.ゆに, 'YuNi');
  assert.equal(hit.generatorModel, 'm1');

  // 更换整理模型、直播引擎或补充内容后键不同
  const changedKey = LT.LiveContext.cacheKey({ videoId: 'live-123', settings, metadataText: '标题：歌回', notes: '新补充', model: 'm1' });
  const qwenKey = LT.LiveContext.cacheKey({ videoId: 'live-123', settings: { ...settings, liveProvider: 'qwen' }, metadataText: '标题：歌回', notes: '人名表', model: 'm1' });
  assert.notEqual(changedKey, key);
  assert.notEqual(qwenKey, key);
  assert.equal(await LT.LiveContext.getCached(changedKey), null);
  assert.equal(await LT.LiveContext.getCached(qwenKey), null);

  // 超过 24 小时后自动失效
  now += 25 * 60 * 60 * 1000;
  assert.equal(await LT.LiveContext.getCached(key), null);
});

test('千问增量字幕保留重复歌词和重复词，Gemini 保持原有去重行为', () => {
  const LT = harness();
  for (const qwen of [true, false]) {
    const committed = [];
    const s = new LT.SubtitleStabilizer({ idleCommitMs: 2500, maxCurrentChars: 42,
      detectOverlap: !qwen, suppressRepeats: !qwen, onRender: (_,lines) => committed.push(...lines) });
    s.onFragment('祝我生日快乐。'); s.onFragment('祝我生日快乐。');
    s.onFragment('很久'); s.onFragment('很久以前。');
    assert.deepEqual(committed, qwen ? ['祝我生日快乐。', '祝我生日快乐。', '很久很久以前。'] : ['祝我生日快乐。', '很久以前。']);
  }
});
