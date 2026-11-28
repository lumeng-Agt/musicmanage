import { useEffect, useState } from 'react';
import { EMPTY_FILTERS, type LibraryFilters, type LibraryState, type SongItem } from '@musicmanage/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
export function MaintenanceBar({ songs, lastPull, filters, onFilters, onAnalyze, onReview, onSync }: {
  songs: SongItem[]; lastPull?: LibraryState['lastPull']; filters: LibraryFilters;
  onFilters: (filters: LibraryFilters) => void; onAnalyze: (ids: string[]) => void; onReview: (ids: string[]) => void; onSync: (ids: string[]) => void;
}) {
  const [estimate, setEstimate] = useState(''); const [viewName, setViewName] = useState('');
  const [saved, setSaved] = useState<Array<{ name: string; filters: LibraryFilters }>>(() => {
    try { const v = JSON.parse(localStorage.getItem('songline-subviews') ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x.name === 'string' && x.filters && Object.keys(EMPTY_FILTERS).every((k) => typeof x.filters[k] === typeof (EMPTY_FILTERS as unknown as Record<string, unknown>)[k])).slice(0, 20) : []; } catch { return []; }
  });
  const ids = lastPull ? songs.filter((s) => s.pullBatchId === lastPull.id).map((s) => s.id) : [];
  const active = Boolean(lastPull?.id && filters.pullBatchId === lastPull.id);
  const selected = active ? ids : songs.map((s) => s.id);
  useEffect(() => { setEstimate(''); }, [filters.pullBatchId, songs]);
  return <div className="flex flex-wrap items-center gap-2 border-b border-line px-6 py-2 text-xs text-ink-3">
    <Button size="sm" disabled={!lastPull} onClick={() => onFilters({ ...filters, pullBatchId: active ? undefined : lastPull?.id })}>{active ? '✓ ' : ''}本次新增 {ids.length} 首</Button>
    <Button size="sm" disabled={!active || !ids.length} onClick={() => onAnalyze(ids)}>只解析本次新增</Button>
    <Button size="sm" disabled={!active || !ids.length} onClick={() => onReview(ids)}>复核本次新增</Button>
    <Button size="sm" disabled={!active || !ids.length} onClick={() => onSync(ids)}>追加同步本次新增</Button>
    <Button size="sm" onClick={() => void Promise.all([api.estimate('ai', active ? lastPull?.id : undefined), api.estimate('review', active ? lastPull?.id : undefined)]).then(([a, r]) => setEstimate(`解析 ${a.songs} 首 / 约 ${a.seconds} 秒${a.costUsd === null ? '（未配置单价）' : ` / 约 $${a.costUsd.toFixed(4)}`}；复核 ${r.songs} 首 / 并发 ${r.concurrency} / 约 ${r.seconds} 秒。${r.note}`)).catch((e: Error) => setEstimate(e.message))}>估算耗时 / 费用</Button>
    <input aria-label="子视图名称" placeholder="如：日语高能" className="w-28 rounded border border-line bg-inset p-1.5" value={viewName} onChange={(e) => setViewName(e.target.value)} />
    <Button size="sm" disabled={!viewName.trim()} onClick={() => { const next = [...saved.filter((v) => v.name !== viewName.trim()), { name: viewName.trim().slice(0, 30), filters }].slice(-20); localStorage.setItem('songline-subviews', JSON.stringify(next)); setSaved(next); setViewName(''); }}>保存组合筛选</Button>
    {saved.map((v) => <span key={v.name}><button className="text-midnight" onClick={() => onFilters({ ...EMPTY_FILTERS, ...v.filters })}>{v.name}</button><button aria-label={`移除子视图 ${v.name}`} className="ml-1" onClick={() => { const next = saved.filter((s) => s !== v); setSaved(next); localStorage.setItem('songline-subviews', JSON.stringify(next)); }}>×</button></span>)}
    <span className="w-full text-[10px]" role="status">{estimate || (active ? `当前操作范围：本次拉取新增的 ${selected.length} 首。组合筛选可在曲库底部导出。` : '组合语种、能量、场景和标签筛选后，可保存为子视图并导出。')}</span>
  </div>;
}
