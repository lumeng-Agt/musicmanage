import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
export function RecordingLinks({ onChanged }: { onChanged: () => void }) {
  const [context, setContext] = useState<Awaited<ReturnType<typeof api.maintenanceContext>> | null>(null);
  const [message, setMessage] = useState(''); const [limit, setLimit] = useState(20); const [busy, setBusy] = useState(false);
  useEffect(() => { void api.maintenanceContext().then(setContext).catch((e: Error) => setMessage(e.message)); }, []);
  const change = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); setContext(await api.maintenanceContext()); onChanged(); setMessage('已保存，平台原歌曲与 ID 保留'); } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); } };
  return <section className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs text-ink-2">
    <h2 className="text-sm font-semibold">个人校准与跨平台来源</h2>
    <p className="text-ink-3">校准样本在详情中明确选择，最多 8 首。相同录音共享解析缓存；标题和艺人相同仅视作候选，确认关联前请核对专辑、时长与版本。</p>
    <div>{context?.calibration.map((s) => <div key={s.id} className="flex items-center gap-2 py-1"><span>{s.song.title} · {s.song.artist} → {s.song.target_playlist}</span><Button size="sm" disabled={busy} onClick={() => void change(() => api.calibration(s.id, true))}>移除校准样本</Button></div>)}</div>
    <details><summary className="cursor-pointer">检查同名跨平台候选（{context?.candidates.length ?? 0} 组）</summary>
      {context?.candidates.slice(0, limit).map((group) => <div key={group.map((s) => s.id).join(':')} className="my-2 space-y-2 rounded border border-line p-2">
        {group.map((s) => <p key={s.id}>{s.platform} · {s.title} · {s.artist} · {s.album ?? '专辑未知'} · {s.durationMs ? `${Math.round(s.durationMs / 1000)} 秒` : '时长未知'}</p>)}
        <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={() => { if (window.confirm('确认这些曲目是同一录音版本？将合并展示并共享解析缓存；平台 ID 和原始曲目仍保留。')) void change(() => api.linkRecordings(group.map((s) => s.id))); }}>确认同一录音并关联</Button><Button size="sm" disabled={busy} onClick={() => void change(() => api.linkRecordings(group.map((s) => s.id), true))}>保持独立版本</Button></div>
      </div>)}
      {(context?.candidates.length ?? 0) > limit && <Button size="sm" onClick={() => setLimit((n) => n + 20)}>显示更多候选</Button>}
    </details>
    <p role="status">{message}</p>
  </section>;
}
