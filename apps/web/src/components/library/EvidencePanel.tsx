/**
 * Phase 2.5：复核证据面板。
 *
 * 用途：让用户看到「AI 凭什么这么判」，而不是只看到一个升高的置信度。
 * 这很重要——联网复核会引入外部数据，如果不透明，
 * 用户无法判断是复核起了作用，还是模型在编。
 *
 * 展示顺序按信息价值排：数据源 → 热评 → 歌词 → 标签 → 搜索 → 警告。
 */
import { ChevronDown, ChevronRight, Quote } from 'lucide-react';
import { useState } from 'react';
import type { ReviewEvidence } from '@musicmanage/shared';

const SOURCE_LABEL: Record<ReviewEvidence['sourcesUsed'][number], string> = {
  netease: '网易云',
  lastfm: 'Last.fm',
  search: '联网搜索',
};

interface Props {
  evidence: ReviewEvidence;
}

export function EvidencePanel({ evidence }: Props) {
  const [open, setOpen] = useState(false);

  const fetchedAt = (() => {
    try {
      const date = new Date(evidence.fetchedAt);
      return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    } catch {
      return '';
    }
  })();

  const empty =
    evidence.hotComments.length === 0 &&
    evidence.lastfmTags.length === 0 &&
    evidence.searchSnippets.length === 0 &&
    !evidence.lyric.available;

  return (
    <section className="border-t border-line">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-white/[0.02]"
      >
        <div className="flex items-center gap-1.5">
          {open ? (
            <ChevronDown size={12} strokeWidth={2.2} className="text-ink-4" />
          ) : (
            <ChevronRight size={12} strokeWidth={2.2} className="text-ink-4" />
          )}
          <span className="text-[10px] font-medium tracking-[0.08em] text-ink-4 uppercase">
            复核证据
          </span>
          <span className="font-mono text-[10px] text-ink-4">{fetchedAt}</span>
        </div>
        <div className="flex items-center gap-1">
          {evidence.sourcesUsed.length > 0 ? (
            evidence.sourcesUsed.map((source) => (
              <span
                key={source}
                className="rounded-[3px] border border-line px-1 py-px text-[9px] text-ink-3"
              >
                {SOURCE_LABEL[source] ?? source}
              </span>
            ))
          ) : (
            <span className="text-[10px] text-ink-4">无有效情报</span>
          )}
        </div>
      </button>

      {open ? (
        <div className="space-y-3 px-4 pb-4">
          {empty ? (
            <p className="text-[11px] leading-relaxed text-ink-4">
              本次未采集到任何有效外部情报，标签保持原判。
              {evidence.warnings.length > 0 ? '（存在采集问题，见下方）' : ''}
            </p>
          ) : null}

          {/* 热评 */}
          {evidence.hotComments.length > 0 ? (
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-[10px] font-medium tracking-[0.06em] text-ink-4 uppercase">
                  热评
                </span>
                <span className="font-mono text-[9.5px] text-ink-4">
                  保留 {evidence.hotComments.length} / 扫描 {evidence.commentsScanned}
                </span>
              </div>
              <ul className="mt-1.5 space-y-1.5">
                {evidence.hotComments.map((comment, index) => (
                  <li key={index} className="flex gap-1.5">
                    <Quote size={9} strokeWidth={2} className="mt-1 shrink-0 text-ink-4" />
                    <p className="text-[11px] leading-relaxed text-ink-2">{comment}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* 歌词 */}
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-medium tracking-[0.06em] text-ink-4 uppercase">
              歌词
            </span>
            <span className="font-mono text-[10px] text-ink-3">
              {evidence.lyric.available ? `${evidence.lyric.lineCount} 行` : '无（可能是器乐）'}
            </span>
          </div>

          {/* Last.fm */}
          {evidence.lastfmTags.length > 0 ? (
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-[10px] font-medium tracking-[0.06em] text-ink-4 uppercase">
                  Last.fm
                </span>
                {evidence.lastfmMatch ? (
                  <span className="font-mono text-[9.5px] text-ink-4">
                    {evidence.lastfmMatch}
                  </span>
                ) : null}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {evidence.lastfmTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-[3px] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-ink-2"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {/* 搜索摘要 */}
          {evidence.searchSnippets.length > 0 ? (
            <div>
              <span className="text-[10px] font-medium tracking-[0.06em] text-ink-4 uppercase">
                搜索摘要
              </span>
              <ul className="mt-1.5 space-y-1.5">
                {evidence.searchSnippets.map((item, index) => (
                  <li key={index} className="text-[10.5px] leading-relaxed text-ink-3">
                    <span className="text-ink-2">{item.title}</span>
                    {item.snippet ? <span>：{item.snippet}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* 采集警告 */}
          {evidence.warnings.length > 0 ? (
            <div className="rounded-[5px] border border-line/60 bg-inset/50 px-2 py-1.5">
              <span className="text-[10px] font-medium text-ink-4">采集提示</span>
              <ul className="mt-1 space-y-0.5">
                {evidence.warnings.map((warning, index) => (
                  <li key={index} className="text-[10px] leading-relaxed text-ink-4">
                    {warning}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
