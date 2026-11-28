import { useEffect, useRef, useState } from 'react';
import { SCENES, type SongItem, type TargetPlaylist } from '@musicmanage/shared';
import { Button } from '@/components/ui/Button';
import { PreviewPlayer } from './PreviewPlayer';
import { api } from '@/lib/api';

export function playbackUrl(song: SongItem): string | null {
  if (song.platform === 'netease' && song.platformTrackId) return `https://music.163.com/#/song?id=${encodeURIComponent(song.platformTrackId)}`;
  if (song.platform === 'qq') return `https://y.qq.com/n/ryqq/search?w=${encodeURIComponent(`${song.title} ${song.artist}`)}`;
  return null;
}

/** 快捷键只在详情打开且未编辑输入框/弹窗时生效，保存成功后才移至下一首。 */
export function ReviewControls({ song, onPatch, onNext, onPrevious, onUndo }: {
  song: SongItem;
  onPatch: (id: string, patch: Partial<SongItem>) => Promise<SongItem | null>;
  onNext?: () => void; onPrevious?: () => void; onUndo?: () => Promise<void>;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [tags, setTags] = useState((song.personalTags ?? []).join('，'));
  const [metadataMessage, setMetadataMessage] = useState('');
  const [acousticId, setAcousticId] = useState(song.acousticId ?? '');
  useEffect(() => { setAcousticId(song.acousticId ?? ''); setMetadataMessage(''); }, [song.id, song.acousticId]);
  useEffect(() => setTags((song.personalTags ?? []).join('，')), [song.id, song.personalTags]);
  const confirm = async (target?: TargetPlaylist) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try {
      const result = await onPatch(song.id, { ...(target ? { target_playlist: target } : {}), humanReviewed: true, assignmentLocked: true });
      if (result) onNext?.();
    } finally { inFlight.current = false; setBusy(false); }
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.repeat || target.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('dialog[open]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); void onUndo?.(); return; }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const index = Number(event.key) - 1;
      if (Number.isInteger(index) && index >= 0 && index < SCENES.length) { event.preventDefault(); void confirm(SCENES[index].id); }
      else if (event.key === 'Enter') { event.preventDefault(); if (song.target_playlist) void confirm(); }
      else if (event.key.toLowerCase() === 'j') { event.preventDefault(); onNext?.(); }
      else if (event.key.toLowerCase() === 'k') { event.preventDefault(); onPrevious?.(); }
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  });
  const url = playbackUrl(song);
  return <section className="space-y-2 border-b border-line px-4 py-3 text-xs">
    <PreviewPlayer key={song.id} id={song.id} />
    <div className="flex flex-wrap items-center gap-2">
      {url ? <a href={url} target="_blank" rel="noreferrer" className="text-midnight underline underline-offset-2">{song.platform === 'qq' ? '去 QQ 音乐试听并核对版本' : '去网易云试听'}</a> : <span className="text-ink-4">无平台播放链接</span>}
      <span className="ml-auto text-ink-3">{song.humanReviewed ? '人工已确认' : '人工未确认'}</span>
    </div>
    <p className="text-[10px] text-ink-4">模型置信度保留原值；人工确认会锁定归属。</p>
    <div className="flex flex-wrap gap-1">
      {SCENES.map((scene, i) => <Button size="sm" key={scene.id} disabled={busy} onClick={() => void confirm(scene.id)}>{i + 1} {scene.name}</Button>)}
    </div>
    <div className="flex flex-wrap gap-1">
      <Button size="sm" onClick={onPrevious} disabled={busy}>上一首 K</Button>
      <Button size="sm" onClick={onNext} disabled={busy}>下一首 J</Button>
      <Button size="sm" onClick={() => void confirm()} disabled={busy || !song.target_playlist}>确认并下一首 ↵</Button>
      <Button size="sm" onClick={() => void onUndo?.()} disabled={busy}>撤销 Ctrl+Z</Button>
    </div>
    <label className="flex items-center gap-2 text-ink-3"><input type="checkbox" checked={song.assignmentLocked ?? false} onChange={(e) => void onPatch(song.id, { assignmentLocked: e.target.checked })} />锁定此歌的场景归属</label>
    <label className="block text-ink-3">个人标签（逗号分隔）
      <input className="mt-1 w-full rounded border border-line bg-inset px-2 py-1.5 text-ink" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="通勤，雨天，无人声" />
    </label>
    <Button size="sm" onClick={() => void onPatch(song.id, { personalTags: tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean) })}>保存个人标签</Button>
    <details><summary className="cursor-pointer text-ink-3">声学证据与个人校准</summary>
      <label className="mt-2 block">ReccoBeats / Spotify 曲目 ID<input value={acousticId} onChange={(e) => setAcousticId(e.target.value)} className="mt-1 w-full rounded border border-line bg-inset p-1.5" /></label>
      <Button size="sm" onClick={() => { void (async () => { const saved = await onPatch(song.id, { acousticId }); if (!saved) return; const data = await api.fetchAcoustics(song.id); setMetadataMessage(`BPM ${data?.bpm ?? '未知'} · Energy ${data?.energy ?? '未知'} · Valence ${data?.valence ?? '未知'} · 首版 ${data?.firstReleaseYear ?? '未知'}`); })().catch((e: Error) => setMetadataMessage(e.message)); }}>获取并核对声学字段</Button>
      <p className="mt-1 text-[10px] text-ink-4">需要对应录音版本的 ID；不匹配时不会应用。联网复核将引用已核对字段。</p>
      <Button size="sm" disabled={!song.humanReviewed} onClick={() => void api.calibration(song.id).then(() => setMetadataMessage('已选为个人校准样本，下次 AI 解析与联网复核将引用')).catch((e: Error) => setMetadataMessage(e.message))}>选为个人校准样本</Button>
      <p role="status" className="text-[10px] text-caution">{metadataMessage}</p>
    </details>
    {song.reviewOutcome && <p className="text-ink-3">联网复核：{{ updated: '已更新听感标签', no_signal: '未找到有效证据', failed: '请求失败，可重试', invalid: '模型结果未通过校验，可重试' }[song.reviewOutcome]}{song.reviewError ? ` · ${song.reviewError}` : ''}</p>}
  </section>;
}
