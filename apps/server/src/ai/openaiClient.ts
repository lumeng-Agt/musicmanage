/**
 * OpenAI 兼容客户端（Phase 2 打标引擎的地基）。
 *
 * Phase 1 只做两件事：
 * 1. `probe()` —— 设置页「测试连接」按钮，验证 Base URL / Key / Model 是否可用
 * 2. 暴露 `chat()` —— 供 Phase 2 批量打标复用，含超时与错误归一化
 *
 * 安全：Key 只在服务端内存与本地 settings.json 中出现，绝不下发到前端。
 */
import type { Settings } from '@musicmanage/shared';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  model?: string;
  message: string;
}

export class AiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiConfigError';
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export async function chat(
  settings: Settings['ai'],
  messages: ChatMessage[],
  options: { timeoutMs?: number; temperature?: number; maxTokens?: number; onUsage?: (usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }) => void } = {},
): Promise<string> {
  const baseUrl = normalizeBaseUrl(settings.baseUrl);
  if (!baseUrl) throw new AiConfigError('未配置 Base URL');
  if (!settings.apiKey.trim()) throw new AiConfigError('未配置 API Key');
  if (!settings.model.trim()) throw new AiConfigError('未配置 Model Name');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.model.trim(),
        messages,
        temperature: options.temperature ?? settings.temperature,
        max_tokens: options.maxTokens,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new AiConfigError(`接口返回 ${response.status}: ${detail.slice(0, 300)}`);
    }

    const data = (await response.json()) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string; reasoning_content?: string };
      }>;
    };
    options.onUsage?.(data.usage ?? {});
    const choice = data.choices?.[0];
    const content = choice?.message?.content;

    if (!content) {
      // 空内容有两种常见原因，必须分开报，否则用户只会看到「接口返回内容为空」而无从下手。
      //
      // 1. 推理模型（deepseek-r1 / o1 / 各种 *-thinking）把 token 预算全花在
      //    reasoning_content 上，正式内容还没开始就被 max_tokens 截断了。
      //    实测 deepseek-v4-1-flash 用 max_tokens=20 时必然踩中。
      // 2. 内容过滤器拦了。
      const reasoning = choice?.message?.reasoning_content ?? '';
      if (reasoning.length > 0) {
        throw new AiConfigError(
          `模型是推理型，token 预算被思考过程耗尽（finish_reason=${choice?.finish_reason ?? '未知'}）。` +
            `请调大 max_tokens（当前 ${options.maxTokens ?? '未限制'}），或换用非推理模型。`,
        );
      }
      if (choice?.finish_reason === 'content_filter') {
        throw new AiConfigError('请求被内容过滤拦截，请调整提示词');
      }
      throw new AiConfigError(
        `接口返回内容为空（finish_reason=${choice?.finish_reason ?? '未知'}）`,
      );
    }
    return content;
  } catch (error) {
    if (error instanceof AiConfigError) throw error;
    if ((error as Error).name === 'AbortError') throw new AiConfigError('请求超时');
    throw new AiConfigError(`请求失败: ${(error as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }
}

/** 测试连接：发一条最小 token 的请求，验证配置是否可用 */
export async function probe(settings: Settings['ai']): Promise<ProbeResult> {
  const started = Date.now();
  try {
    await chat(
      settings,
      [
        { role: 'system', content: '你是连通性测试助手。只返回 JSON。' },
        { role: 'user', content: '返回 {"ok": true}' },
      ],
      // maxTokens 不能压得太低：推理模型会先把预算烧在 reasoning_content 上，
      // 只给 20 会导致 content 为空、误报「配置不可用」——而实际配置是好的。
      // 512 足够推理模型先思考再输出 {"ok": true}。
      { timeoutMs: 30_000, temperature: 0, maxTokens: 512 },
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      model: settings.model,
      message: '连接成功，模型可用',
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: (error as Error).message,
    };
  }
}
