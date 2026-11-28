/**
 * Phase 2.5 提示词测试。
 *
 * 重点锁两件事：
 * 1. 复核提示词的首行格式必须与批量打标**完全一致**（`N. id=xxx | 曲名《...》`）。
 *    曾经写成 `### 1. id=xxx`，导致按行解析的工具（本地 stub、离线回放）取不到曲目，
 *    整批复核静默返回空结果。
 * 2. 防噪音要求必须真的写在系统提示词里，而不是只在文档里提。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildReviewPrompt, buildUserPrompt, REVIEW_SYSTEM_PROMPT } from './prompt.js';

const sample = {
  id: 'netease-123',
  title: '0g',
  artist: '明透',
  album: '0g',
  durationMs: 180000,
};

/** 与 ai-stub.mjs / 离线回放脚本一致的解析口径 */
const TRACK_LINE = /^(\d+)\.\s+id=(\S+)/;

describe('复核提示词格式', () => {
  it('首行与批量打标提示词格式一致', () => {
    const batchLines = buildUserPrompt([sample]).split('\n');
    const reviewLines = buildReviewPrompt([{ ...sample, evidenceText: '' }]).split('\n');

    const batchTrackLine = batchLines.find((line) => TRACK_LINE.test(line.trim()));
    const reviewTrackLine = reviewLines.find((line) => TRACK_LINE.test(line.trim()));

    assert.ok(batchTrackLine, '批量提示词应含曲目行');
    assert.ok(reviewTrackLine, '复核提示词应含曲目行');
    assert.equal(
      reviewTrackLine!.trim(),
      batchTrackLine!.trim(),
      '两处的曲目行必须逐字一致，否则按行解析的工具会失效',
    );
  });

  it('不以 ### 前缀开头（会被行首正则判为不匹配）', () => {
    const lines = buildReviewPrompt([{ ...sample, evidenceText: '' }]).split('\n');
    const trackLine = lines.find((line) => line.includes('id=netease-123'));
    assert.ok(trackLine);
    assert.ok(!trackLine!.trim().startsWith('#'), `曲目行不应以 # 开头，实际: ${trackLine}`);
    assert.match(trackLine!.trim(), TRACK_LINE);
  });

  it('能解析出 id / 曲名 / 歌手', () => {
    const prompt = buildReviewPrompt([{ ...sample, evidenceText: '' }]);
    const line = prompt.split('\n').find((l) => TRACK_LINE.test(l.trim()))!;
    assert.match(line, /曲名《0g》/);
    assert.match(line, /歌手 明透/);
  });

  it('证据紧跟在曲目行之后', () => {
    const prompt = buildReviewPrompt([
      { ...sample, evidenceText: '【Last.fm 标签】post-rock / ambient' },
    ]);
    const lines = prompt.split('\n');
    const idx = lines.findIndex((l) => TRACK_LINE.test(l.trim()));
    assert.match(lines[idx + 1], /post-rock/);
  });

  it('无证据时给出明确占位，而不是留空', () => {
    const prompt = buildReviewPrompt([{ ...sample, evidenceText: '' }]);
    assert.match(prompt, /未采集到任何有效外部情报/);
  });

  it('多首曲目时编号连续且互不干扰', () => {
    const prompt = buildReviewPrompt([
      { ...sample, id: 'a', title: 'A', evidenceText: '证据A' },
      { ...sample, id: 'b', title: 'B', evidenceText: '证据B' },
    ]);
    const tracks = prompt
      .split('\n')
      .filter((l) => TRACK_LINE.test(l.trim()))
      .map((l) => TRACK_LINE.exec(l.trim())![2]);
    assert.deepEqual(tracks, ['a', 'b']);
  });
});

describe('复核系统提示词包含防噪音要求', () => {
  it('明确要求忽略个人故事与打卡', () => {
    assert.match(REVIEW_SYSTEM_PROMPT, /个人故事/);
    assert.match(REVIEW_SYSTEM_PROMPT, /打卡/);
  });

  it('要求只提取音乐相关客观信息', () => {
    assert.match(REVIEW_SYSTEM_PROMPT, /曲风|乐器|编曲/);
    assert.match(REVIEW_SYSTEM_PROMPT, /节奏|速度/);
  });

  it('要求 reason 注明实际采信的线索', () => {
    assert.match(REVIEW_SYSTEM_PROMPT, /reason/);
    assert.match(REVIEW_SYSTEM_PROMPT, /采信|证据/);
  });

  it('禁止越权决定归类', () => {
    assert.match(REVIEW_SYSTEM_PROMPT, /不要输出 target_playlist/);
  });

  it('要求证据不足时保持低置信度，不因复核过就升档', () => {
    assert.match(REVIEW_SYSTEM_PROMPT, /复核过不等于更可信|不要因为.*强行提高/);
  });
});
