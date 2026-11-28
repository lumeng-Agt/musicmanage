import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SongItem } from '@musicmanage/shared';
export function VirtualTracks({ songs, children }: { songs: SongItem[]; children: (song: SongItem) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 600 });
  useEffect(() => {
    const container = ref.current?.closest<HTMLElement>('[data-track-scroll]'); if (!container) return;
    const update = () => setViewport({ top: container.scrollTop, height: container.clientHeight });
    const resize = new ResizeObserver(update); resize.observe(container); container.addEventListener('scroll', update, { passive: true }); update();
    return () => { resize.disconnect(); container.removeEventListener('scroll', update); };
  }, []);
  const count = Math.ceil(viewport.height / 64) + 12;
  const start = Math.min(Math.max(0, songs.length - count), Math.max(0, Math.floor((viewport.top - 32) / 64) - 6));
  return <div ref={ref} role="rowgroup" className="relative w-full" style={{ height: songs.length * 64 }} data-virtual-count={songs.length}>
    {songs.slice(start, start + count).map((song, index) => <div key={song.id} className="absolute inset-x-0 h-16" style={{ top: (start + index) * 64 }}>{children(song)}</div>)}
  </div>;
}
