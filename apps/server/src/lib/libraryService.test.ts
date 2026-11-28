/**
 * 复核流程回归测试。
 *
 * 曾经的 bug：人工改判后 analysisSource 变成 manual，但 confidence 仍是 low，
 * 于是这首会永远留在「待复核」队列里，无论用户改多少次都清不掉。
 *
 * 这里直接测 libraryService 的写入路径（不经过 HTTP），
 * 覆盖单首 updateSong 与批量 updateMany 两条入口。
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SongItem } from '@musicmanage/shared';

const dir = mkdtempSync(join(tmpdir(), 'mm-lib-'));
process.env.MUSICMANAGE_DATA_DIR = dir;

const { LibraryService } = await import('./libraryService.js');

function seedSong(overrides: Partial<SongItem> = {}): SongItem {
  return {
    id: 'test-1',
    platform: 'netease',
    platformTrackId: '999',
    title: '冷门曲目',
    artist: '佚名',
    status: 'done',
    language: 'instrumental',
    vocal_density: 'none',
    energy: 1,
    bpm_feel: 'slow',
    mood: ['安静', '孤独'],
    sub_genre: '氛围',
    is_experimental: false,
    confidence: 'low',
    reason: '信息极少，按曲名推断',
    analysisSource: 'ai',
    target_playlist: 'focus',
    ...overrides,
  };
}

describe('人工确认与模型置信度独立', () => {
  beforeEach(async () => { await new LibraryService().clear(); });
  it('单首改判确认并锁定，保留 low', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform([seedSong()], []);

    // 前端「应用并重算」会同时传 mapScene 的结果，这里照同样方式调用
    const updated = await service.updateSong('test-1', { energy: 4, target_playlist: 'hype' });
    assert.ok(updated);
    assert.equal(updated!.confidence, 'low', '人工确认不改变模型置信度');
    assert.equal(updated!.humanReviewed, true);
    assert.equal(updated!.assignmentLocked, true);
    assert.equal(updated!.analysisSource, 'manual');
    assert.equal(updated!.target_playlist, 'hype');
  });

  it('只改归类也独立标记人工确认', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform([seedSong()], []);

    const updated = await service.updateSong('test-1', { target_playlist: 'midnight' });
    assert.equal(updated!.confidence, 'low');
    assert.equal(updated!.humanReviewed, true);
    assert.equal(updated!.analysisSource, 'manual');
  });

  it('批量改判保留置信度并确认', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform(
      [seedSong(), seedSong({ id: 'test-2', platformTrackId: '1000' })],
      [],
    );

    await service.updateMany(['test-1', 'test-2'], { target_playlist: 'daily' });
    const songs = await service.songs();
    for (const song of songs) {
      assert.equal(song.confidence, 'low', '批量改判保留模型置信度');
      assert.equal(song.humanReviewed, true);
      assert.equal(song.analysisSource, 'manual');
    }
  });

  it('error 状态在复核后恢复为 done', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform([seedSong({ status: 'error' })], []);

    const updated = await service.updateSong('test-1', { energy: 2 });
    assert.equal(updated!.status, 'done');
  });

  it('只改歌名不动置信度（不算复核）', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform([seedSong()], []);

    const updated = await service.updateSong('test-1', { title: '改了名字' });
    assert.equal(updated!.confidence, 'low', '改歌名不是听感复核');
    assert.equal(updated!.analysisSource, 'ai', '改歌名不应标记为人工改判');
  });

  it('待复核统计随复核下降', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform(
      [seedSong(), seedSong({ id: 'test-2', platformTrackId: '1000' })],
      [],
    );

    const before = await service.stats();
    assert.equal(before.needsReview, 2);

    await service.updateSong('test-1', { energy: 3 });
    const after = await service.stats();
    assert.equal(after.needsReview, 1, '复核一首后待复核数应减一');
  });

  it('已打标的曲目重跑 AI 时仍受人工结果保护', async () => {
    const service = new LibraryService();
    await service.replaceFromPlatform([seedSong()], []);
    await service.updateSong('test-1', { energy: 3 });

    const result = await service.taggingCandidates({});
    assert.equal(result.candidates.length, 0, '人工改判过的曲目默认不应被 AI 重跑');
    assert.equal(result.skipped, 1);
  });
});

// 收尾：清掉临时数据目录
process.on('exit', () => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});
