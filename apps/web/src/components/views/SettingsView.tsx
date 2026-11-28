import { useEffect, useState } from 'react';
import { Check, Database, Eye, EyeOff, Loader2, RefreshCw, RotateCcw, Save, Trash2, Zap } from 'lucide-react';
import type { MaskedSettings } from '@/lib/api';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Field, Switch } from '@/components/ui/Controls';
import { SectionLabel } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/Modal';

type SaveState = 'idle' | 'saving' | 'saved';

export function SettingsView({
  settings,
  onSave,
  onResetMock,
  onClearLibrary,
  busy,
  pushToast,
}: {
  settings: MaskedSettings | null;
  onSave: (body: unknown) => Promise<MaskedSettings>;
  onResetMock: () => Promise<void>;
  onClearLibrary: () => Promise<void>;
  busy: string | null;
  pushToast: (toast: { tone: 'success' | 'error' | 'info'; title: string; detail?: string }) => void;
}) {
  const [form, setForm] = useState({
    baseUrl: '',
    model: '',
    batchSize: 16,
    temperature: 0.2,
    chunkSize: 30,
    throttleMs: 1000,
    maxRetries: 2,
    // Phase 2.5：联网复核情报源
    searchProvider: 'none' as 'none' | 'tavily' | 'serper',
    reviewTimeoutMs: 8000,
  });
  const [apiKey, setApiKey] = useState('');
  const [lastfmKey, setLastfmKey] = useState('');
  const [searchKey, setSearchKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [confirmAction, setConfirmAction] = useState<'reset' | 'clear' | null>(null);

  useEffect(() => {
    if (!settings) return;
    setForm({
      baseUrl: settings.ai.baseUrl,
      model: settings.ai.model,
      batchSize: settings.ai.batchSize,
      temperature: settings.ai.temperature,
      chunkSize: settings.sync.chunkSize,
      throttleMs: settings.sync.throttleMs,
      maxRetries: settings.sync.maxRetries,
      searchProvider: settings.review?.searchProvider ?? 'none',
      reviewTimeoutMs: settings.review?.timeoutMs ?? 8000,
    });
  }, [settings]);

  const save = async () => {
    setSaveState('saving');
    try {
      const body: Record<string, unknown> = {
        ai: {
          baseUrl: form.baseUrl,
          model: form.model,
          batchSize: form.batchSize,
          temperature: form.temperature,
          // 只有用户真的输入了才带上 Key，否则后端保留原值
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
        sync: {
          chunkSize: form.chunkSize,
          throttleMs: form.throttleMs,
          maxRetries: form.maxRetries,
        },
        review: {
          searchProvider: form.searchProvider,
          timeoutMs: form.reviewTimeoutMs,
          // 同样：留空表示不修改已保存的 Key
          ...(lastfmKey.trim() ? { lastfmApiKey: lastfmKey.trim() } : {}),
          ...(searchKey.trim() ? { searchApiKey: searchKey.trim() } : {}),
        },
      };
      await onSave(body);
      setApiKey('');
      setLastfmKey('');
      setSearchKey('');
      setSaveState('saved');
      pushToast({ tone: 'success', title: '设置已保存到本地' });
      window.setTimeout(() => setSaveState('idle'), 1800);
    } catch (error) {
      setSaveState('idle');
      pushToast({ tone: 'error', title: '保存失败', detail: (error as Error).message });
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (apiKey.trim()) {
        await onSave({ ai: { baseUrl: form.baseUrl, model: form.model, apiKey: apiKey.trim() } });
        setApiKey('');
      }
      const result = await api.testAi();
      setTestResult(result);
      pushToast({
        tone: result.ok ? 'success' : 'error',
        title: result.ok ? '连接成功' : '连接失败',
        detail: result.ok ? `${result.model} · ${result.latencyMs}ms` : result.message,
      });
    } catch (error) {
      setTestResult({ ok: false, message: (error as Error).message, latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const clearKey = async () => {
    const next = await api.clearApiKey();
    pushToast({ tone: 'info', title: 'API Key 已清除' });
    setApiKey('');
    return next;
  };

  const numeric = (value: string, fallback: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-[760px] space-y-4">
        {/* AI 配置 */}
        <section className="rounded-[12px] border border-line bg-surface/60 p-4">
          <div className="flex items-center justify-between">
            <div>
              <SectionLabel>AI 接口</SectionLabel>
              <p className="mt-1 text-[11.5px] text-ink-3">
                任意 OpenAI 兼容接口。Key 仅存本地 <code className="font-mono text-ink-4">data/settings.json</code>，
                绝不下发到浏览器。
              </p>
            </div>
            {settings?.ai.apiKeySet ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-positive/25 bg-positive/[0.08] px-2 py-0.5 text-[10.5px] text-positive">
                <Check size={10} strokeWidth={2.6} />
                已配置 Key
              </span>
            ) : (
              <span className="shrink-0 rounded-full border border-line bg-white/[0.03] px-2 py-0.5 text-[10.5px] text-ink-4">
                未配置 Key
              </span>
            )}
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Base URL" hint="例如 https://api.openai.com/v1" htmlFor="baseUrl">
              <input
                id="baseUrl"
                value={form.baseUrl}
                onChange={(event) => setForm((f) => ({ ...f, baseUrl: event.target.value }))}
                placeholder="https://api.openai.com/v1"
                className={inputClass}
                spellCheck={false}
              />
            </Field>

            <Field label="Model Name" htmlFor="model">
              <input
                id="model"
                value={form.model}
                onChange={(event) => setForm((f) => ({ ...f, model: event.target.value }))}
                placeholder="gpt-4o-mini"
                className={inputClass}
                spellCheck={false}
              />
            </Field>

            <div className="sm:col-span-2">
              <Field
                label="API Key"
                hint={
                  settings?.ai.apiKeySet
                    ? `已保存 ${settings.ai.apiKeyLength} 个字符 · 留空表示不修改`
                    : '仅保存在本地服务端，不会出现在任何前端响应里'
                }
                htmlFor="apiKey"
              >
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      id="apiKey"
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      placeholder={settings?.ai.apiKeySet ? '••••••••••••••••' : 'sk-…'}
                      className={cn(inputClass, 'pr-9')}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? '隐藏 Key' : '显示 Key'}
                      className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-ink-4 hover:text-ink"
                    >
                      {showKey ? <EyeOff size={13} strokeWidth={2} /> : <Eye size={13} strokeWidth={2} />}
                    </button>
                  </div>
                  {settings?.ai.apiKeySet ? (
                    <Button size="md" variant="ghost" onClick={() => void clearKey()}>
                      清除
                    </Button>
                  ) : null}
                </div>
              </Field>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2">
            <Button
              size="sm"
              variant="surface"
              onClick={() => void testConnection()}
              disabled={testing}
              icon={
                testing ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Zap size={13} strokeWidth={2} />
                )
              }
            >
              {testing ? '测试中…' : '测试连接'}
            </Button>
            {testResult ? (
              <span
                className={cn(
                  'text-[11.5px]',
                  testResult.ok ? 'text-positive' : 'text-danger',
                )}
              >
                {testResult.ok
                  ? `可用 · ${testResult.latencyMs}ms`
                  : testResult.message.slice(0, 80)}
              </span>
            ) : null}
          </div>
        </section>

        {/* 打标参数 */}
        <section className="rounded-[12px] border border-line bg-surface/60 p-4">
          <SectionLabel>打标参数（Phase 2 生效）</SectionLabel>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="每批歌曲数" hint="建议 15–20，过多会降低 JSON 稳定性">
              <input
                type="number"
                min={5}
                max={40}
                value={form.batchSize}
                onChange={(event) =>
                  setForm((f) => ({ ...f, batchSize: numeric(event.target.value, f.batchSize) }))
                }
                className={inputClass}
              />
            </Field>
            <Field label="Temperature" hint="打标任务建议 0.1–0.3">
              <input
                type="number"
                min={0}
                max={1.5}
                step={0.1}
                value={form.temperature}
                onChange={(event) =>
                  setForm((f) => ({ ...f, temperature: numeric(event.target.value, f.temperature) }))
                }
                className={inputClass}
              />
            </Field>
          </div>
        </section>

        {/* 同步护栏 */}
        <section className="rounded-[12px] border border-line bg-surface/60 p-4">
          <div className="flex items-center justify-between">
            <SectionLabel>同步护栏</SectionLabel>
            <span className="font-mono text-[10px] text-ink-4">
              Phase 3 生效 · 只增不删
            </span>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="每批曲目数">
              <input
                type="number"
                min={5}
                max={100}
                value={form.chunkSize}
                onChange={(event) =>
                  setForm((f) => ({ ...f, chunkSize: numeric(event.target.value, f.chunkSize) }))
                }
                className={inputClass}
              />
            </Field>
            <Field label="批间隔 (ms)">
              <input
                type="number"
                min={200}
                max={10000}
                step={100}
                value={form.throttleMs}
                onChange={(event) =>
                  setForm((f) => ({ ...f, throttleMs: numeric(event.target.value, f.throttleMs) }))
                }
                className={inputClass}
              />
            </Field>
            <Field label="失败重试次数">
              <input
                type="number"
                min={0}
                max={5}
                value={form.maxRetries}
                onChange={(event) =>
                  setForm((f) => ({ ...f, maxRetries: numeric(event.target.value, f.maxRetries) }))
                }
                className={inputClass}
              />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[7px] bg-inset/60 px-2.5 py-2">
            {[
              '不实现删除接口',
              '同步前强制 Dry Run',
              '失败只重试单批',
            ].map((item) => (
              <span key={item} className="inline-flex items-center gap-1.5 text-[11px] text-ink-3">
                <Check size={11} strokeWidth={2.6} className="text-positive" />
                {item}
              </span>
            ))}
            <div className="ml-auto">
              <Switch checked onChange={() => {}} label="护栏常开（不可关闭）" disabled />
            </div>
          </div>
        </section>

        {/* Phase 2.5：联网复核情报源（全部可选） */}
        <section className="rounded-[12px] border border-line bg-surface/60 p-4">
          <div className="flex items-center justify-between">
            <SectionLabel>联网复核情报源</SectionLabel>
            <span className="font-mono text-[10px] text-ink-4">全部可选 · 留空即跳过</span>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-4">
            低置信度曲目可一键联网复核。网易云热评与歌词默认可用；
            下面两项留空时只是少几个证据来源，复核仍可运行。
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field
              label="Last.fm API Key"
              hint={
                settings?.review?.lastfmApiKeySet
                  ? '已保存 · 留空表示不修改'
                  : '免费申请：last.fm/api/account/create'
              }
            >
              <input
                type="password"
                value={lastfmKey}
                onChange={(event) => setLastfmKey(event.target.value)}
                placeholder={settings?.review?.lastfmApiKeySet ? '••••••••••••' : '可选'}
                autoComplete="off"
                className={inputClass}
              />
            </Field>

            <Field label="联网搜索服务商" hint="仅在前两个源都无信息时触发">
              <select
                value={form.searchProvider}
                onChange={(event) =>
                  setForm((f) => ({
                    ...f,
                    searchProvider: event.target.value as 'none' | 'tavily' | 'serper',
                  }))
                }
                className={inputClass}
              >
                <option value="none">不启用</option>
                <option value="tavily">Tavily</option>
                <option value="serper">Serper</option>
              </select>
            </Field>
          </div>

          {form.searchProvider !== 'none' ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field
                label={`${form.searchProvider === 'tavily' ? 'Tavily' : 'Serper'} API Key`}
                hint={
                  settings?.review?.searchApiKeySet ? '已保存 · 留空表示不修改' : '填写后生效'
                }
              >
                <input
                  type="password"
                  value={searchKey}
                  onChange={(event) => setSearchKey(event.target.value)}
                  placeholder={settings?.review?.searchApiKeySet ? '••••••••••••' : '可选'}
                  autoComplete="off"
                  className={inputClass}
                />
              </Field>
              <Field label="单曲采集超时 (ms)" hint="每个数据源独立计时">
                <input
                  type="number"
                  min={2000}
                  max={30000}
                  step={500}
                  value={form.reviewTimeoutMs}
                  onChange={(event) =>
                    setForm((f) => ({
                      ...f,
                      reviewTimeoutMs: numeric(event.target.value, f.reviewTimeoutMs),
                    }))
                  }
                  className={inputClass}
                />
              </Field>
            </div>
          ) : null}
        </section>

        {/* 数据维护 */}
        <section className="rounded-[12px] border border-line bg-surface/60 p-4">
          <div className="flex items-center justify-between">
            <SectionLabel>本地数据</SectionLabel>
            <span className="font-mono text-[10px] text-ink-4">JSON 持久化 · 刷新不丢</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="surface"
              onClick={() => setConfirmAction('reset')}
              disabled={busy !== null}
              icon={<RotateCcw size={13} strokeWidth={2} />}
            >
              恢复 20 首 Mock
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmAction('clear')}
              disabled={busy !== null}
              icon={<Trash2 size={13} strokeWidth={2} />}
            >
              清空歌单库
            </Button>
          </div>
          <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-4">
            <Database size={11} className="mt-0.5 shrink-0" />
            数据保存在 <code className="font-mono">apps/server/data/library.json</code>，
            可以直接备份或迁移。清空操作不可撤销。
          </p>
        </section>

        {/* 保存栏 */}
        <div className="sticky bottom-0 flex items-center justify-end gap-2 rounded-[10px] border border-line bg-base/90 px-3 py-2.5 backdrop-blur">
          <span className="mr-auto flex items-center gap-1.5 text-[11px] text-ink-4">
            <RefreshCw size={11} />
            修改后需保存才会写入本地文件
          </span>
          <Button
            variant="primary"
            size="md"
            onClick={() => void save()}
            disabled={saveState === 'saving'}
            icon={
              saveState === 'saving' ? (
                <Loader2 size={13} className="animate-spin" />
              ) : saveState === 'saved' ? (
                <Check size={13} strokeWidth={2.4} />
              ) : (
                <Save size={13} strokeWidth={2} />
              )
            }
          >
            {saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已保存' : '保存设置'}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmAction === 'reset'}
        title="恢复内置 Mock 数据？"
        description="当前曲库将被替换为 20 首示例曲目，原有数据会丢失。"
        confirmLabel="恢复 Mock"
        busy={busy === 'reset'}
        onClose={() => setConfirmAction(null)}
        onConfirm={async () => {
          await onResetMock();
          setConfirmAction(null);
        }}
      />

      <ConfirmDialog
        open={confirmAction === 'clear'}
        title="清空整个歌单库？"
        description="所有曲目、归类与解析结果都会被删除，且不可撤销。建议先导出备份。"
        confirmLabel="确认清空"
        tone="danger"
        busy={busy === 'clear'}
        onClose={() => setConfirmAction(null)}
        onConfirm={async () => {
          await onClearLibrary();
          setConfirmAction(null);
        }}
      />
    </div>
  );
}

const inputClass = cn(
  'h-8 w-full rounded-[7px] border border-line bg-inset px-2.5 text-[12.5px] text-ink',
  'placeholder:text-ink-4 transition-colors duration-150 hover:border-line-strong',
  'focus:border-line-focus focus:outline-none',
  '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
);
