/**
 * 本地 OpenAI 兼容 stub 服务。
 *
 * 用途：在没有真实 API Key 的情况下，端到端验证 Phase 2 打标流程
 * （提示词构造 → 分批 → 响应校验 → 写回 → SSE 进度）。
 *
 * 它不是 mock 掉业务逻辑，而是真的走 HTTP 契约：
 * POST /v1/chat/completions 返回符合 OpenAI 格式的 JSON。
 *
 * 用法：
 *   node apps/server/scripts/ai-stub.mjs            # 监听 8骨
 *   设置页 Base URL 填 http://127.0.0.1:8799/v1，Key 随便填
 *
 * 也会故意制造失败来验证容错：
 * - 曲名含 "FAILME" 时返回 500，验证批次重试与错误隔离
 * - 每 3 批返回一条非法枚举值，验证逐条校验会丢弃脏数据
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.AI_STUB_PORT ?? 8799);

/** 按曲名关键字推断一些合理的听感属性，让结果看起来可信 */
function infer(track) {
  const title = String(track.title ?? '');
  const artist = String(track.artist ?? '');
  const haystack = `${title} ${artist}`.toLowerCase();

  const instrumental =
    /ost|piano|ambient|lofi|lo-fi|merci|walk|月光|雲海|org|器乐|纯音|さくら|sakura/.test(haystack) ||
    /坂本|久石|tycho|okawari|s9ryne/i.test(artist);

  let energy = 3;
  if (/metal|rock|hard|skrillex|bangarang|怒|燃|rage|sicko|numb|hyperpop/.test(haystack)) energy = 4;
  if (/metal|hardcore|dubstep|bangarang|rage of dust/.test(haystack)) energy = 5;
  if (/ambient|piano|slow|merry|lullaby|月光|雲海/.test(haystack)) energy = 1;
  if (instrumental && energy > 2) energy = 2;

  const experimental = /hyperpop|experimental|math|gecs|untitled|remix|実験|实验/.test(haystack);

  return {
    language: instrumental ? 'instrumental' : /[ぁ-んァ-ヶ]/.test(title) ? 'ja' : /[一-龥]/.test(title) ? 'zh' : 'en',
    vocal_density: instrumental ? 'none' : energy >= 4 ? 'high' : 'medium',
    energy,
    bpm_feel: energy >= 4 ? 'fast' : energy <= 2 ? 'slow' : 'mid',
    mood: instrumental ? ['空灵', '宁静'] : energy >= 4 ? ['亢奋', '躁动'] : ['松弛', '温和'],
    sub_genre: instrumental ? 'Ambient / 器乐' : experimental ? '实验电子' : '流行',
    is_experimental: experimental,
    // 冷门曲目给 low，覆盖人工复核流程
    confidence: /untitled|同人|remix|ひまわり|org/.test(haystack) ? 'low' : 'medium',
    reason: '依据曲名与艺人风格推断',
  };
}

function extractTracks(prompt) {
  // 提示词每行形如：`1. id=xxx | 曲名《...》 | 歌手 ...`
  const lines = prompt.split('\n').filter((line) => /^\d+\.\s+id=/.test(line.trim()));
  return lines.map((line) => {
    const id = line.match(/id=([^\s|]+)/)?.[1] ?? '';
    const title = line.match(/曲名《([^》]*)》/)?.[1] ?? '';
    const artist = line.match(/歌手\s+([^|]+)/)?.[1]?.trim() ?? '';
    const album = line.match(/专辑《([^》]*)》/)?.[1] ?? '';
    return { id, title, artist, album };
  });
}

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
    return;
  }

  if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
    return;
  }

  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const userMessage = (payload.messages ?? []).find((m) => m.role === 'user')?.content ?? '';

    // 连通性测试
    if (userMessage.includes('返回 {"ok": true}')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"ok": true}' } }],
        }),
      );
      return;
    }

    const tracks = extractTracks(userMessage);

    // 刻意制造一次整批失败，验证重试与错误隔离
    if (tracks.some((t) => t.title.includes('FAILME'))) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'stub: 模拟上游 500' } }));
      return;
    }

    const results = tracks.map((track) => ({ id: track.id, ...infer(track) }));

    // 刻意混入一条非法数据，验证逐条校验会把它丢掉。
    // 设 AI_STUB_CLEAN=1 可关闭，用于需要稳定结果的端到端验证。
    if (!process.env.AI_STUB_CLEAN && results.length > 0 && Math.random() < 0.34) {
      results[0].energy = 99;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({ results }),
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 200 },
      }),
    );
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`AI stub 已启动: http://127.0.0.1:${PORT}/v1`);
});
