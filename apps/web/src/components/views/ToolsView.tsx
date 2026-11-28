import { useCallback, useEffect, useState } from 'react';
import { SCENES, type TargetPlaylist } from '@musicmanage/shared';
import { api, type PersistentJob, type EvaluationData } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { downloadFile, todayStamp } from '@/lib/utils';
import { playbackUrl } from '@/components/library/ReviewControls';
import { RecordingLinks } from './RecordingLinks';

const input = 'rounded border border-line bg-inset px-2 py-1.5 text-xs text-ink';
const names: Record<string, string> = { ai: 'AI 解析', review: '联网复核', sync: '平台同步', evaluation: '分类评测',
  running: '进行中', done: '完成', failed: '失败待重试', cancelled: '已停止', interrupted: '已中断', pending: '待处理', no_signal: '证据不足', invalid: '校验未通过', skipped: '已跳过' };

export function ToolsView({ onChanged, onResumeSync, recoveryOnly = false }: {
  onChanged: () => void; onResumeSync?: (job: PersistentJob) => void; recoveryOnly?: boolean;
}) {
  const [snapshots, setSnapshots] = useState<string[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState('');
  const [jobs, setJobs] = useState<PersistentJob[]>([]);
  const [evaluation, setEvaluation] = useState<EvaluationData | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [prices, setPrices] = useState({ input: '', output: '' });
  const [expanded, setExpanded] = useState<string | null>(null);
  const reload = useCallback(async () => {
    const [a, b, c] = await Promise.all([api.snapshots(), api.jobs(), recoveryOnly ? Promise.resolve(null) : api.evaluation()]);
    setSnapshots(a); setJobs(b.slice().reverse()); if (c) setEvaluation(c);
  }, [recoveryOnly]);
  useEffect(() => { void reload().catch((e: Error) => setMessage(e.message));
    const timer = window.setInterval(() => { void reload().catch(() => undefined); }, 4000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const action = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true); setMessage('');
    try { await work(); await reload(); setMessage(success); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  };
  const running = jobs.some((j) => j.state === 'running');
  const label = (id: string, expected: TargetPlaylist[]) => action(async () => {
    const result = await api.evaluationLabels([{ id, expected }]); setEvaluation(result);
  }, '评测标签已保存');

  return <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-6 text-ink">
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold">曲库快照与恢复</h2>
      <p className="text-xs leading-relaxed text-ink-3">拉取、重算、批量解析、同步和清空前会自动保存完整曲库。恢复前也会留存当前文件。快照不包含 API Key 或平台登录态。</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || recoveryOnly} onClick={() => void action(() => api.snapshot(), '快照已保存')}>保存当前快照</Button>
        <select aria-label="选择曲库快照" className={`${input} max-w-full`} value={selectedSnapshot} onChange={(e) => setSelectedSnapshot(e.target.value)}>
          <option value="">选择要恢复的快照（{snapshots.length} 份）</option>
          {snapshots.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <Button disabled={!selectedSnapshot || busy || running} onClick={() => {
          if (window.confirm('恢复此快照会替换当前本地曲库。当前文件会先另存快照；平台歌单不受影响。继续恢复？'))
            void action(async () => { await api.restore(selectedSnapshot); onChanged(); }, '曲库已恢复');
        }}>恢复所选快照</Button>
      </div>
      {!snapshots.length && <p className="text-xs text-ink-4">尚无快照。曲库损坏时请先保留原文件，再从你已有的备份恢复。</p>}
    </section>
    <p role="status" aria-live="polite" className="text-xs text-caution">{message}</p>
    {!recoveryOnly && <>
      <RecordingLinks onChanged={onChanged} />
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="text-sm font-semibold">任务中心</h2>
        <p className="text-xs text-ink-3">重启后可继续未完成项；已成功和证据不足的曲目会跳过。同步需重新预览并确认。</p>
        {!jobs.length && <p className="text-xs text-ink-4">新任务会在这里保留进度与失败原因。</p>}
        {jobs.map((job) => {
          const unfinished = job.items.filter((i) => !['done', 'no_signal', 'skipped'].includes(i.state));
          const completed = job.items.length - unfinished.length;
          return <div key={job.id} className="rounded-lg border border-line p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{names[job.kind]}</strong><span>{names[job.state] ?? job.state}</span>
              <span className="text-ink-4">{completed}/{job.items.length} 首 · {new Date(job.createdAt).toLocaleString()}</span>
              <div className="ml-auto flex gap-2">
                <Button size="sm" onClick={() => setExpanded(expanded === job.id ? null : job.id)}>查看明细</Button>
                {job.state === 'running' ? <Button size="sm" onClick={() => void action(() => api.cancelJob(job.id), '正在停止，当前请求结束后退出')}>停止任务</Button>
                  : unfinished.length > 0 && <Button size="sm" disabled={busy || running} onClick={() => {
                    if (job.kind === 'sync') onResumeSync?.(job);
                    else void action(() => api.resumeJob(job.id), '正在继续未完成项');
                  }}>{job.kind === 'sync' ? '预览剩余同步' : '继续未完成项'}</Button>}
              </div>
            </div>
            {job.message && <p className="mt-2 text-ink-3">{job.message}</p>}
            {expanded === job.id && <div className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {job.items.map((item) => <p key={item.id}>{item.title} · {names[item.state] ?? item.state}{item.message ? ` · ${item.message}` : ''}</p>)}
            </div>}
          </div>;
        })}
      </section>
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="text-sm font-semibold">听感评测集</h2>
        <p className="text-xs leading-relaxed text-ink-3">从不同场景、置信度和平台抽取约 75 首。请亲自试听后选择可接受的场景，可多选。未标注曲目不参与评分；已有标签会保留。</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || running} onClick={() => void action(() => api.sampleEvaluation(), '已准备评测曲目，请标注可接受场景')}>准备 / 补充评测集</Button>
          <Button disabled={!evaluation?.dataset.some((i) => i.expected.length) || busy || running} onClick={() => void action(() => api.runEvaluation('snapshot', {}), '正在评估当前曲库结果，不调用 AI')}>评估当前结果</Button>
          <Button disabled={!evaluation?.dataset.some((i) => i.expected.length) || busy || running} onClick={() => {
            if (window.confirm('将使用设置中的模型逐首分析已标注的评测曲目，会产生 API 费用。结果单独保存，不修改曲库。继续？'))
              void action(() => api.runEvaluation('model', { inputPrice: prices.input === '' ? undefined : Number(prices.input), outputPrice: prices.output === '' ? undefined : Number(prices.output) }), '评测已开始，可在任务中心停止或恢复');
          }}>用当前模型评测（调用 API）</Button>
          <Button disabled={!evaluation?.dataset.length} onClick={() => downloadFile(`songline-evaluation-${todayStamp()}.json`, JSON.stringify(evaluation, null, 2), 'application/json')}>导出评测与记录</Button>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-ink-3">
          <label>输入单价（美元 / 百万 token，可选）<input type="number" min="0" step="any" value={prices.input} onChange={(e) => setPrices({ ...prices, input: e.target.value })} className={`${input} ml-2 w-20`} /></label>
          <label>输出单价（美元 / 百万 token，可选）<input type="number" min="0" step="any" value={prices.output} onChange={(e) => setPrices({ ...prices, output: e.target.value })} className={`${input} ml-2 w-20`} /></label>
        </div>
        <div className="max-h-80 overflow-y-auto">
          {evaluation?.dataset.map((item) => <div key={item.song.id} className="flex flex-wrap items-center gap-2 border-b border-line py-2 text-xs">
            <span className="min-w-44 flex-1">{item.song.title} · {item.song.artist}</span>
            {playbackUrl(item.song) && <a href={playbackUrl(item.song)!} target="_blank" rel="noreferrer" className="text-midnight underline">去试听</a>}
            {SCENES.map((scene) => <label key={scene.id} className="flex items-center gap-1"><input type="checkbox" checked={item.expected.includes(scene.id)} disabled={busy} onChange={() => void label(item.song.id, item.expected.includes(scene.id) ? item.expected.filter((s) => s !== scene.id) : [...item.expected, scene.id])} />{scene.name}</label>)}
          </div>)}
        </div>
        {evaluation?.runs.slice().reverse().map((run) => <div key={run.id} className="space-y-2 rounded-lg border border-line p-3 text-xs">
          <p className="font-medium">{run.mode === 'snapshot' ? '当前结果快照' : run.model} · {names[run.state] ?? run.state} · 提示词 {run.promptVersion} · 评测集 {run.datasetVersion}</p>
          <p>命中率 {run.metrics.accuracy === null ? '未评分' : `${(run.metrics.accuracy * 100).toFixed(1)}%`} · 需改判 {run.metrics.needsCorrection}/{run.metrics.labeled} 首 · 相比{run.baselineRunId ? '上次同评测集结果' : '运行前曲库'}纠正 {run.metrics.fixed} 首 / 退步 {run.metrics.regressed} 首</p>
          <p className="text-ink-3">{run.requests} 次调用 · {run.tokens === null ? '接口未提供完整 token 用量' : `${run.tokens} token`} · {(run.latencyMs / 1000).toFixed(1)} 秒 · {run.costUsd === null ? '费用未估算（需用量和单价）' : `估算 $${run.costUsd.toFixed(4)}`} · 每纠正一首 {run.metrics.fixed && run.costUsd !== null ? `$${(run.costUsd / run.metrics.fixed).toFixed(4)}` : '暂无数据'}</p>
          <details><summary className="cursor-pointer">查看混淆与逐首结果</summary>
            {Object.entries(run.metrics.confusion).map(([pair, n]) => <p key={pair}>{pair}：{n} 首</p>)}
            {run.items.map((item) => <p key={item.song.id}>{item.song.title} · 预期 {item.expected.join('/')} · 结果 {item.predicted ?? item.error ?? '未处理'}</p>)}
          </details>
        </div>)}
      </section>
    </>}
  </div>;
}
