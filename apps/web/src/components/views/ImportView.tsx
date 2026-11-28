import { useRef, useState } from 'react';
import {
  ArrowRight,
  ClipboardPaste,
  FileJson,
  FileSpreadsheet,
  FileText,
  Info,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { ImportResult, SongItem } from '@musicmanage/shared';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { SectionLabel } from '@/components/ui/Badge';

// 示例刻意包含 Mock 数据中没有的曲目，让「一键填入」能真正演示出新增效果
const SAMPLE_TEXT = `# 支持「歌名 - 歌手」，也支持 tab、| 、全角破折号分隔
稻香 - 周杰伦
Lemon - 米津玄師
Blinding Lights - The Weeknd
Flower Dance - DJ Okawari
千本桜 - 初音ミク`;

const SAMPLE_CSV = `歌名,歌手,专辑,歌曲ID
Lemon,米津玄師,BOOTLEG,1407542191
Blinding Lights,The Weeknd,After Hours,1805259961
千本桜,初音ミク,千本桜,498004`;

const SAMPLE_JSON = `[
  { "title": "Lemon", "artist": "米津玄師", "album": "BOOTLEG", "id": "1407542191" },
  { "title": "稻香", "artist": "周杰伦", "album": "魔杰座", "id": "185809" }
]`;

type Format = 'auto' | 'text' | 'csv' | 'json';

/**
 * 导入视图：兜底通道。
 * 没有账号、没有 Key 也能把歌单搬进来 —— 这是整个工具的最低可用门槛。
 */
export function ImportView({
  onImport,
  busy,
}: {
  onImport: (content: string, format: Format, platform: SongItem['platform']) => Promise<ImportResult>;
  busy: boolean;
}) {
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<Format>('auto');
  const [platform, setPlatform] = useState<SongItem['platform']>('manual');
  const [result, setResult] = useState<(ImportResult & { songs?: SongItem[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const lineCount = content.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length;

  const readFile = async (file: File) => {
    const text = await file.text();
    setContent(text);
    const name = file.name.toLowerCase();
    if (name.endsWith('.json')) setFormat('json');
    else if (name.endsWith('.csv')) setFormat('csv');
    else setFormat('text');
    setResult(null);
    setError(null);
  };

  const submit = async () => {
    if (!content.trim() || busy) return;
    setError(null);
    try {
      const response = await onImport(content, format, platform);
      setResult(response);
      if (response.added.length === 0 && response.duplicates === 0) {
        setError('没有解析出任何有效曲目，请检查格式');
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const samples: Array<{ id: Format; label: string; icon: typeof FileText; sample: string }> = [
    { id: 'text', label: '纯文本', icon: FileText, sample: SAMPLE_TEXT },
    { id: 'csv', label: 'CSV', icon: FileSpreadsheet, sample: SAMPLE_CSV },
    { id: 'json', label: 'JSON', icon: FileJson, sample: SAMPLE_JSON },
  ];

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_320px] gap-4 overflow-hidden px-6 py-5">
      {/* 左：输入区 */}
      <div className="flex min-h-0 flex-col">
        <div className="mb-2 flex items-center justify-between">
          <SectionLabel>粘贴歌单内容</SectionLabel>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10.5px] text-ink-4 tnum">{lineCount} 行</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Upload size={12.5} strokeWidth={2} />}
              onClick={() => fileRef.current?.click()}
            >
              导入文件
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv,.json,text/plain,text/csv,application/json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
                event.target.value = '';
              }}
            />
          </div>
        </div>

        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (file) void readFile(file);
          }}
          className={cn(
            'relative flex min-h-0 flex-1 flex-col rounded-[10px] border bg-inset/70 transition-colors',
            dragging ? 'border-midnight/50 bg-midnight/[0.05]' : 'border-line',
          )}
        >
          <textarea
            value={content}
            onChange={(event) => {
              setContent(event.target.value);
              setResult(null);
            }}
            spellCheck={false}
            placeholder={`把歌单粘贴到这里，或用右上角导入 .txt / .csv / .json 文件\n\n晴天 - 周杰伦\n夜に駆ける - YOASOBI`}
            className="min-h-0 flex-1 resize-none bg-transparent p-4 font-mono text-[12.5px] leading-[1.9] text-ink placeholder:text-ink-4/70 focus:outline-none"
          />
          {dragging ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[10px] bg-base/60">
              <span className="flex items-center gap-2 text-[13px] text-ink-2">
                <ClipboardPaste size={15} /> 松开以读取文件
              </span>
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-[7px] border border-line bg-inset/60 p-0.5">
            {(['auto', 'text', 'csv', 'json'] as Format[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setFormat(value)}
                className={cn(
                  'h-6 rounded-[5px] px-2 text-[11.5px] font-medium transition-colors',
                  format === value ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2',
                )}
              >
                {value === 'auto' ? '自动识别' : value.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-[7px] border border-line bg-inset/60 p-0.5">
            {(
              [
                { id: 'manual', label: '手动导入' },
                { id: 'netease', label: '标记为网易云' },
                { id: 'qq', label: '标记为 QQ' },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setPlatform(option.id)}
                className={cn(
                  'h-6 rounded-[5px] px-2 text-[11.5px] font-medium transition-colors',
                  platform === option.id ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink-2',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          <Button
            variant="primary"
            size="md"
            className="ml-auto"
            onClick={() => void submit()}
            disabled={!content.trim() || busy}
            icon={<ArrowRight size={14} strokeWidth={2.2} />}
          >
            {busy ? '导入中…' : '导入到曲库'}
          </Button>
        </div>

        {error ? (
          <p className="mt-2 rounded-[7px] border border-danger/25 bg-danger/[0.07] px-2.5 py-2 text-[11.5px] text-danger/90">
            {error}
          </p>
        ) : null}

        {result ? (
          <div className="animate-rise mt-2 rounded-[8px] border border-positive/25 bg-positive/[0.06] px-3 py-2.5">
            <p className="text-[12px] font-medium text-positive">
              导入完成：新增 {result.added.length} 首
              {result.duplicates > 0 ? `，跳过重复 ${result.duplicates} 首` : ''}
            </p>
            {result.added.length > 0 ? (
              <p className="mt-1 truncate text-[11px] text-ink-3">
                {result.added.slice(0, 4).map((s) => `${s.title} · ${s.artist}`).join('　')}
                {result.added.length > 4 ? `　等 ${result.added.length} 首` : ''}
              </p>
            ) : null}
            {result.invalidLines.length > 0 ? (
              <p className="mt-1 text-[11px] text-caution/90">
                {result.invalidLines.length} 行未能解析：{result.invalidLines.slice(0, 2).join('；')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 右：格式说明 */}
      <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <div className="rounded-[10px] border border-line bg-surface/60 p-3.5">
          <SectionLabel>支持的格式</SectionLabel>
          <ul className="mt-2 space-y-2 text-[11.5px] leading-relaxed text-ink-3">
            <li className="flex gap-2">
              <FileText size={12} className="mt-0.5 shrink-0 text-ink-4" />
              <span>
                <span className="font-medium text-ink-2">纯文本</span>：每行「歌名 - 歌手」，
                支持 <code className="font-mono text-ink-2">tab</code>、
                <code className="font-mono text-ink-2">|</code>、全角破折号分隔
              </span>
            </li>
            <li className="flex gap-2">
              <FileSpreadsheet size={12} className="mt-0.5 shrink-0 text-ink-4" />
              <span>
                <span className="font-medium text-ink-2">CSV</span>：带表头（歌名/歌手/专辑/歌曲ID），
                也支持无表头的「歌名 - 歌手」
              </span>
            </li>
            <li className="flex gap-2">
              <FileJson size={12} className="mt-0.5 shrink-0 text-ink-4" />
              <span>
                <span className="font-medium text-ink-2">JSON</span>：数组或
                <code className="font-mono text-ink-2"> {'{ songs: [...] }'} </code>
                ，字段支持 title/artist/album/id
              </span>
            </li>
          </ul>
        </div>

        <div className="rounded-[10px] border border-line bg-surface/60 p-3.5">
          <SectionLabel>一键填入示例</SectionLabel>
          <div className="mt-2 flex flex-col gap-1.5">
            {samples.map((sample) => {
              const Icon = sample.icon;
              return (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => {
                    setContent(sample.sample);
                    setFormat(sample.id);
                    setResult(null);
                  }}
                  className="flex items-center gap-2 rounded-[6px] border border-line px-2.5 py-2 text-[11.5px] text-ink-2 transition-colors hover:border-line-strong hover:bg-white/[0.04] hover:text-ink"
                >
                  <Icon size={12.5} strokeWidth={1.9} className="text-ink-4" />
                  {sample.label} 示例
                  <ArrowRight size={11} strokeWidth={2} className="ml-auto text-ink-4" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-[10px] border border-line bg-surface/60 p-3.5">
          <div className="flex items-center gap-1.5">
            <Info size={12} className="text-ink-4" />
            <SectionLabel>导入后的下一步</SectionLabel>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">
            导入的曲目状态为「待解析」。Phase 2 接通 AI 后，会按{' '}
            <span className="font-mono text-ink-2">15–20 首/批</span>{' '}
            批量补齐语种、能量、人声密度等听感字段，再由确定性规则归到 5 张主歌单。
          </p>
          <div className="mt-2.5 flex items-center gap-1.5 rounded-[6px] bg-inset/70 px-2 py-1.5">
            <Sparkles size={11} className="text-ink-4" />
            <span className="text-[10.5px] text-ink-4">当前为 Phase 1：仅规则与手动归类</span>
          </div>
        </div>

        <div className="rounded-[10px] border border-line bg-surface/60 p-3.5">
          <SectionLabel>导出</SectionLabel>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">
            在「曲库」页可按当前筛选导出纯文本 / CSV / JSON，也可按 5 张场景歌单分别导出，
            直接用于在平台侧人工建单。
          </p>
        </div>
      </aside>
    </div>
  );
}
