import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
export function PreviewPlayer({ id }: { id: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.preview>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => { audio.current?.pause(); setPreview(null); setError(''); setLoading(false); }, [id]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.code !== 'Space' || event.repeat || target.closest('input,textarea,select,[contenteditable="true"]') || document.querySelector('dialog[open]') || !audio.current) return;
      event.preventDefault(); event.stopImmediatePropagation(); const element = audio.current;
      if (element.paused) { if (element.currentTime >= 30) element.currentTime = 0; void element.play().catch(() => setError('浏览器未能播放，请点击播放按钮或跳转平台')); }
      else element.pause();
    }; window.addEventListener('keydown', listener, true); return () => window.removeEventListener('keydown', listener, true);
  }, []);
  return <div className="space-y-1 rounded border border-line p-2" aria-label="内嵌试听">
    {!preview?.url && <button type="button" disabled={loading} className="text-xs text-midnight" onClick={() => {
      const requestedId = id; setLoading(true); setError('');
      void api.preview(requestedId).then(setPreview).catch((e: Error) => setError(e.message)).finally(() => setLoading(false));
    }}>{loading ? '正在获取预览…' : '加载试听（最多 30 秒）'}</button>}
    {preview?.url && <><audio key={id} ref={audio} controls preload="none" src={preview.url} className="h-8 w-full" onError={() => setError('该预览无法播放，可跳转平台试听')} onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= 30) { e.currentTarget.pause(); if (e.currentTarget.currentTime > 30) e.currentTarget.currentTime = 30; } }} /><p className="text-[10px] text-ink-4">{preview.source} · Space 播放 / 暂停</p></>}
    {(error || preview?.message) && <p role="status" className="text-[10px] text-caution">{error || preview?.message}</p>}
  </div>;
}
