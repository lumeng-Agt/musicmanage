import { useEffect, useState } from 'react';
import { DEFAULT_PREFERENCES } from '@musicmanage/shared';
import { api, type MaskedSettings } from '@/lib/api';
import { Button } from '@/components/ui/Button';
export function PreferencesPanel({ settings, onSave, onChanged }: { settings: MaskedSettings | null; onChanged?: () => void; onSave: (body: unknown) => Promise<MaskedSettings> }) {
  const [form, setForm] = useState({ ...DEFAULT_PREFERENCES, ...settings?.preferences });
  const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => setForm({ ...DEFAULT_PREFERENCES, ...settings?.preferences }), [settings]);
  const save = async (remap: boolean) => { setBusy(true); try { await onSave({ preferences: form }); if (remap) { await api.remap(); onChanged?.(); } setMessage(remap ? '已保存并重算未锁定归属，人工锁定结果保留' : '已保存；新规则将在下一次分析或重算时生效'); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } };
  return <section className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs text-ink-2">
    <h2 className="text-sm font-semibold">个人规则与任务预算</h2>
    <label className="flex gap-2"><input type="checkbox" checked={form.allowLowVocals} onChange={(e) => setForm({ ...form, allowLowVocals: e.target.checked })} />允许少量人声进入「专注」</label>
    <div className="flex flex-wrap gap-4">{([
      ['focusMaxEnergy', '专注能量上限', 1, 3], ['hypeMinEnergy', '高能能量下限', 4, 5], ['reviewConcurrency', '联网复核并发上限', 1, 4], ['secondsPerSong', '每次调用预估秒数', 1, 120], ['inputPrice', '输入单价（美元 / 百万 token）', 0, 10000], ['outputPrice', '输出单价（美元 / 百万 token）', 0, 10000],
    ] as const).map(([key, label, min, max]) => <label key={key}>{label}<input type="number" min={min} max={max} step={key.endsWith('Price') ? 'any' : 1} className="ml-2 w-20 rounded border border-line bg-inset p-1.5" value={form[key]} onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })} /></label>)}</div>
    <p className="text-ink-4">实验性优先；人工锁定优先。并发越高，请求和费用消耗越集中。费用估算不含搜索服务，实际按服务商账单结算。</p>
    <div className="flex gap-2"><Button disabled={busy} onClick={() => void save(false)}>保存规则与预算</Button><Button disabled={busy} onClick={() => void save(true)}>保存并重算未锁定归属</Button></div>
    <p role="status">{message}</p>
  </section>;
}
