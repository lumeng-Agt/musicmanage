import { useEffect, useMemo, useState } from 'react';
import type { PlatformPlaylist, SongItem, TargetPlaylist } from '@musicmanage/shared';
import { api, type PlaylistCatalog } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { VirtualTracks } from '@/components/library/VirtualTracks';
import { TrackRow, TrackTableHeader } from '@/components/library/TrackRow';

export function AccountPlaylistsView({ songs, onChanged, onOpen, onAssign, onAdd, refreshVersion }: {
  refreshVersion: number;
  songs: SongItem[]; onChanged: () => void; onOpen: (song: SongItem) => void;
  onAssign: (ids: string[], target: TargetPlaylist | null) => void;
  onAdd: (target: PlatformPlaylist, ids: string[]) => void;
}) {
  const [platform, setPlatform] = useState<'netease' | 'qq'>('netease');
  const [catalog, setCatalog] = useState<PlaylistCatalog | null>(null);
  const [active, setActive] = useState(''); const [members, setMembers] = useState<SongItem[]>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [search, setSearch] = useState(''); const [picker, setPicker] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const target = catalog?.playlists.find((p) => p.id === active);
  const load = async (restore = false) => {
    setBusy(true); setError('');
    try {
      const saved = restore ? null : await api.playlistCatalog(platform);
      const next = saved ?? await api.restorePlaylists(platform);
      setCatalog(next); setActive((id) => next.playlists.some((p) => p.id === id) ? id : next.playlists[0]?.id ?? '');
      if (!saved) onChanged();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { setCatalog(null); setMembers([]); setActive(''); void load(); }, [platform]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false; setMembers([]); setError('');
    void (refreshVersion ? api.refreshPlaylist(platform, active) : api.playlistSongs(platform, active)).then((data) => { if (!cancelled) { setMembers(data.songs); setCatalog((old) => old ? { ...old, playlists: old.playlists.map((p) => p.id === active ? data.playlist : p) } : old); } }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [platform, active, catalog?.fetchedAt, refreshVersion]);
  const displayMembers = useMemo(() => { const local = new Map(songs.map((s) => [s.id, s])); return members.map((s) => ({ ...s, ...local.get(s.id) })); }, [members, songs]);
  const candidates = useMemo(() => {
    const existing = new Set(members.map((s) => s.platformTrackId));
    const needle = search.trim().toLowerCase();
    return songs.filter((s) => s.platform === platform && s.platformTrackId && !existing.has(s.platformTrackId) && `${s.title} ${s.artist} ${s.album ?? ''}`.toLowerCase().includes(needle));
  }, [songs, platform, members, search]);
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-3 text-xs text-ink-3">
      <label>账号平台 <select aria-label="我的歌单平台" value={platform} disabled={busy} onChange={(e) => setPlatform(e.target.value as typeof platform)} className="rounded border border-line bg-inset p-1.5"><option value="netease">网易云音乐</option><option value="qq">QQ 音乐</option></select></label>
      <Button disabled={busy} onClick={() => void load(true)}>{busy ? '正在读取账号歌单与歌曲…' : '刷新账号歌单'}</Button>
      <span>按账号原有名称、成员和顺序展示；一首歌可以属于多张歌单。{catalog ? `共 ${catalog.playlists.length} 张 · 更新于 ${new Date(catalog.fetchedAt).toLocaleString()}` : ''}</span>
    </div>
    {error && <p role="alert" className="px-6 py-3 text-xs text-danger">{error}</p>}
    <div className="flex min-h-0 flex-1">
      <nav aria-label="账号原有歌单" className="w-64 shrink-0 overflow-y-auto border-r border-line p-3">
        {catalog?.playlists.map((p) => <button key={p.id} aria-current={active === p.id ? 'true' : undefined} onClick={() => setActive(p.id)} className={`mb-1 block w-full rounded-lg border p-3 text-left text-xs ${active === p.id ? 'border-midnight/40 bg-midnight/10 text-ink' : 'border-line text-ink-3'}`}><span className="block font-medium">{p.name}</span><span className="mt-1 block text-ink-4">{p.trackCount} 首 · {p.canAppend === false ? '收藏歌单' : '我的歌单'}</span></button>)}
        {!busy && catalog?.playlists.length === 0 && <p className="p-3 text-xs text-ink-4">账号中还没有可读取的歌单。</p>}
      </nav>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-3 px-5 py-3"><h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{target?.name ?? '选择左侧歌单'}</h2><Button disabled={!target || target.canAppend === false || busy} onClick={() => { setChosen(new Set()); setSearch(''); setPicker(true); }}>加入歌曲到此歌单</Button></div>
        <div data-track-scroll className="mx-4 mb-4 min-h-0 flex-1 overflow-y-auto rounded-lg border border-line"><div role="table" aria-label="原歌单歌曲"><TrackTableHeader /><VirtualTracks songs={displayMembers}>{(song) => <TrackRow song={song} selected={false} draggable={false} onSelect={() => {}} onOpen={onOpen} onAssign={onAssign} onDragStartTracks={(ids) => ids} />}</VirtualTracks></div></div>
      </section>
    </div>
    <Modal open={picker} onClose={() => setPicker(false)} title={`加入「${target?.name ?? ''}」`} description="从本地曲库选择歌曲，下一步核对已有歌曲和追加计划。" width="xl" footer={<><span className="mr-auto text-xs text-ink-3">已选 {chosen.size} 首</span><Button onClick={() => setPicker(false)}>取消</Button><Button variant="primary" disabled={!chosen.size || !target} onClick={() => { if (target) { setPicker(false); onAdd(target, [...chosen]); } }}>预览加入已有歌单</Button></>}>
      <div className="mb-3 flex gap-2"><input aria-label="搜索待加入歌曲" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索歌名、歌手或专辑" className="min-w-0 flex-1 rounded border border-line bg-inset p-2 text-xs" /><Button disabled={!candidates.length} onClick={() => setChosen(new Set(candidates.map((s) => s.id)))}>全选匹配 {candidates.length} 首</Button><Button onClick={() => setChosen(new Set())}>清空选择</Button></div>
      <div data-track-scroll className="h-80 overflow-y-auto rounded border border-line"><VirtualTracks songs={candidates}>{(song) => <label className="flex h-16 cursor-pointer items-center gap-3 border-b border-line px-3 text-xs"><input type="checkbox" checked={chosen.has(song.id)} onChange={(e) => setChosen((old) => { const next = new Set(old); if (e.target.checked) next.add(song.id); else next.delete(song.id); return next; })} /><span className="min-w-0 flex-1 truncate">{song.title} · {song.artist}</span></label>}</VirtualTracks></div>
      {!candidates.length && <p className="mt-2 text-xs text-ink-3">没有匹配的可添加曲目；当前歌单已有歌曲已排除。</p>}
    </Modal>
  </div>;
}
