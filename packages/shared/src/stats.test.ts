import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStats, countActiveFilters, EMPTY_FILTERS, filterSongs, resolveScene } from './stats.js';
import type { SongItem } from './types.js';

const base = (over: Partial<SongItem>): SongItem => ({
  id: over.id ?? 'x',
  platform: 'manual',
  title: 't',
  artist: 'a',
  status: 'done',
  ...over,
});

const songs: SongItem[] = [
  base({ id: '1', title: 'Rain', artist: 'A', energy: 1, vocal_density: 'none', target_playlist: 'focus', confidence: 'high', language: 'instrumental' }),
  base({ id: '2', title: 'Night', artist: 'B', energy: 2, vocal_density: 'high', target_playlist: 'midnight', confidence: 'low', language: 'zh' }),
  base({ id: '3', title: 'Day', artist: 'C', energy: 3, vocal_density: 'medium', target_playlist: 'daily', confidence: 'medium', language: 'en', platform: 'netease', platformTrackId: '3' }),
  base({ id: '4', title: 'Fire', artist: 'D', energy: 5, vocal_density: 'high', target_playlist: 'hype', confidence: 'high', language: 'ja' }),
  base({ id: '5', title: 'Odd', artist: 'E', energy: 4, is_experimental: true, target_playlist: 'quirky', confidence: 'low', status: 'error' }),
];

test('computeStats 汇总各场景与全局指标', () => {
  const stats = computeStats(songs);
  assert.equal(stats.total, 5);
  assert.equal(stats.tagged, 4);
  assert.equal(stats.lowConfidence, 2);
  // 第 5 首同时是 low + error，按曲目去重后仍需复核的是 2 首
  assert.equal(stats.needsReview, 2);
  assert.equal(stats.syncReady, 1);
  assert.equal(stats.missingId, 4);
  const focus = stats.buckets.find((b) => b.id === 'focus');
  assert.equal(focus?.total, 1);
  assert.equal(focus?.avgEnergy, 1);
});

test('能量分布覆盖全部 5 档', () => {
  const stats = computeStats(songs);
  assert.equal(stats.energyDistribution.length, 5);
  assert.equal(stats.energyDistribution.find((e) => e.energy === 3)?.count, 1);
});

test('filterSongs 支持搜索、场景与低置信度', () => {
  assert.equal(filterSongs(songs, { filters: { search: 'night' } }).length, 1);
  assert.equal(filterSongs(songs, { filters: { scenes: ['focus', 'hype'] } }).length, 2);
  assert.equal(filterSongs(songs, { filters: { onlyLowConfidence: true } }).length, 2);
});

test('filterSongs 组合过滤是交集', () => {
  const result = filterSongs(songs, {
    filters: { languages: ['zh', 'ja'], energies: [2, 5] },
  });
  assert.deepEqual(result.map((s) => s.id).sort(), ['2', '4']);
});

test('排序按能量升序、置信度升序稳定', () => {
  const byEnergy = filterSongs(songs, { sort: 'energy' });
  assert.deepEqual(byEnergy.map((s) => s.energy), [1, 2, 3, 4, 5]);
  const byConfidence = filterSongs(songs, { sort: 'confidence' });
  assert.equal(byConfidence[0].confidence, 'high');
  assert.equal(byConfidence.at(-1)?.confidence, 'low');
});

test('resolveScene 在缺少 target_playlist 时用规则现算', () => {
  const s = base({ id: '9', energy: 5, vocal_density: 'high' });
  assert.equal(resolveScene(s), 'hype');
  assert.equal(resolveScene(base({ id: '10', energy: 2, vocal_density: 'none' })), 'focus');
});

test('countActiveFilters 统计已激活的筛选维度', () => {
  assert.equal(countActiveFilters(EMPTY_FILTERS), 0);
  assert.equal(
    countActiveFilters({ ...EMPTY_FILTERS, search: 'x', scenes: ['focus'], onlyLowConfidence: true }),
    3,
  );
});
