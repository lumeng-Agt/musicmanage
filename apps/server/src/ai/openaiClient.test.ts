/**
 * openaiClient 的空内容诊断测试。
 *
 * 对应一个真实 bug：`deepseek-v4-1-flash` 是推理模型，probe() 原本只给
 * max_tokens=20，模型把预算全花在 reasoning_content 上，正式 content
 * 是空字符串。旧代码统一报「接口返回内容为空」，用户完全看不出
 * 「配置是对的，只是 token 给少了」。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';

const realFetch = globalThis.fetch;

/** 起一个假的 OpenAI 兼容服务，按 mode 返回不同形状 */
let server: Server;
let port = 0;
let mode: 'reasoning-truncated' | 'content-filter' | 'empty' | 'ok' | 'http500' =
  'ok';

before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      if (mode === 'http500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'upstream boom' } }));
        return;
      }
      const message =
        mode === 'reasoning-truncated'
          ? {
              role: 'assistant',
              content: '',
              reasoning_content: 'We need answer to user...',
            }
          : mode === 'content-filter'
            ? { role: 'assistant', content: '' }
            : mode === 'empty'
              ? { role: 'assistant', content: '' }
              : { role: 'assistant', content: '{"ok": true}' };

      const finish =
        mode === 'reasoning-truncated'
          ? 'length'
          : mode === 'content-filter'
            ? 'content_filter'
            : 'stop';

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ index: 0, finish_reason: finish, message }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const settings = () => ({
  baseUrl: `http://127.0.0.1:${port}/v1`,
  apiKey: 'sk-test',
  model: 'test-model',
  batchSize: 10,
  temperature: 0.2,
});

describe('chat() 对空 content 的诊断', () => {
  it('推理模型 token 耗尽 -> 明确提示调大 max_tokens', async () => {
    mode = 'reasoning-truncated';
    const { chat } = await import('./openaiClient.js');
    await assert.rejects(
      () =>
        chat(settings(), [{ role: 'user', content: 'hi' }], {
          maxTokens: 20,
          timeoutMs: 5000,
        }),
      (error: Error) => {
        // 关键：不能只说「内容为空」，必须指出是推理模型 + 预算不足
        assert.match(error.message, /推理/);
        assert.match(error.message, /max_tokens/);
        assert.match(error.message, /20/);
        return true;
      },
    );
  });

  it('内容过滤 -> 提示被拦截', async () => {
    mode = 'content-filter';
    const { chat } = await import('./openaiClient.js');
    await assert.rejects(
      () => chat(settings(), [{ role: 'user', content: 'hi' }], { timeoutMs: 5000 }),
      /内容过滤/,
    );
  });

  it('真·空内容 -> 回退到通用提示并带 finish_reason', async () => {
    mode = 'empty';
    const { chat } = await import('./openaiClient.js');
    await assert.rejects(
      () => chat(settings(), [{ role: 'user', content: 'hi' }], { timeoutMs: 5000 }),
      /返回内容为空.*finish_reason=stop/s,
    );
  });

  it('正常返回 -> 拿到 content', async () => {
    mode = 'ok';
    const { chat } = await import('./openaiClient.js');
    const out = await chat(settings(), [{ role: 'user', content: 'hi' }], {
      timeoutMs: 5000,
    });
    assert.equal(out, '{"ok": true}');
  });

  it('HTTP 500 -> 带上游错误片段', async () => {
    mode = 'http500';
    const { chat } = await import('./openaiClient.js');
    await assert.rejects(
      () => chat(settings(), [{ role: 'user', content: 'hi' }], { timeoutMs: 5000 }),
      /接口返回 500.*upstream boom/s,
    );
  });
});

describe('probe() 的 max_tokens 预算', () => {
  it('默认给足 512，推理模型也能通过', async () => {
    // 模拟：只有 max_tokens >= 100 时才返回正常内容，
    // 否则像真实推理模型一样把预算烧在 reasoning 上。
    mode = 'ok';
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.max_tokens !== undefined && body.max_tokens < 100) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'length',
                message: { content: '', reasoning_content: 'thinking...' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '{"ok": true}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const { probe } = await import('./openaiClient.js');
    const result = await probe(settings());
    assert.equal(result.ok, true, `probe 应成功，实际: ${result.message}`);
  });
});
