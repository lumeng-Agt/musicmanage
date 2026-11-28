import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dedupeKey,
  exportToCsv,
  exportToJson,
  exportToText,
  importSongs,
  parseCsv,
  parseJsonSongs,
  parseLine,
  parseText,
} from './importers.js';
import type { SongItem } from './types.js';

test('parseLine 支持多种分隔符', () => {
  assert.deepEqual(parseLine('晴天 - 周杰伦'), { title: '晴天', artist: '周杰伦' });
  assert.deepEqual(parseLine('晴天—周杰伦'), { title: '晴天', artist: '周杰伦' });
  assert.deepEqual(parseLine('晴天 | 周杰伦'), { title: '晴天', artist: '周杰伦' });
  assert.deepEqual(parseLine('  01. 晴天 - 周杰伦  '), { title: '晴天', artist: '周杰伦' });
});

test('parseLine 允许纯歌名与空行', () => {
  assert.deepEqual(parseLine('某首没有歌手的歌'), { title: '某首没有歌手的歌', artist: '未知歌手' });
  assert.equal(parseLine('   '), null);
  assert.equal(parseLine('# 这是注释'), null);
});

test('parseText 忽略空行与注释，保留非法行', () => {
  const { songs, invalid } = parseText('A - B\n\n# comment\nC - D\n');
  assert.equal(songs.length, 2);
  assert.equal(invalid.length, 0);
});

test('parseCsv 处理引号内的逗号与换行', () => {
  const rows = parseCsv('a,"b,c"\n"multi\nline",d\n');
  assert.deepEqual(rows, [
    ['a', 'b,c'],
    ['multi\nline', 'd'],
  ]);
});

test('CSV 带表头时按别名映射字段', () => {
  const csv = '歌名,歌手,专辑,歌曲ID\n晴天,周杰伦,叶惠美,186016\n小情歌,苏打绿,小宇宙,1330348068\n';
  const { added, invalidLines } = importSongs(csv, 'csv');
  assert.equal(invalidLines.length, 0);
  assert.equal(added.length, 2);
  assert.equal(added[0].title, '晴天');
  assert.equal(added[0].platformTrackId, '186016');
  assert.equal(added[1].album, '小宇宙');
});

test('CSV 无表头时按「歌名 - 歌手」回落', () => {
  const { added } = importSongs('晴天 - 周杰伦\n小情歌 - 苏打绿', 'csv');
  assert.equal(added.length, 2);
  assert.equal(added[1].artist, '苏打绿');
});

test('JSON 支持数组与 { songs } 包装，artists 支持数组', () => {
  const { songs } = parseJsonSongs(
    JSON.stringify({
      songs: [
        { name: 'Numb', artists: [{ name: 'Linkin Park' }], album: 'Meteora' },
        { title: '夜に駆ける', artist: 'YOASOBI', id: '12345' },
      ],
    }),
  );
  assert.equal(songs.length, 2);
  assert.equal(songs[0].artist, 'Linkin Park');
  assert.equal(songs[1].platformTrackId, '12345');
});

test('JSON 解析失败时返回可读错误而非抛异常', () => {
  const result = parseJsonSongs('{ bad json');
  assert.equal(result.songs.length, 0);
  assert.match(result.invalid[0], /JSON 解析失败/);
});

test('importSongs 自动嗅探 JSON / CSV / 纯文本', () => {
  assert.equal(importSongs('[{"title":"a","artist":"b"}]', 'auto').added.length, 1);
  assert.equal(importSongs('歌名,歌手\n晴天,周杰伦', 'auto').added.length, 1);
  assert.equal(importSongs('晴天 - 周杰伦', 'auto').added.length, 1);
});

test('dedupeKey 优先平台 ID，其次歌名+歌手归一化', () => {
  const byId = dedupeKey({
    platform: 'netease',
    platformTrackId: '1',
    title: 'A',
    artist: 'B',
  });
  assert.equal(byId, 'netease:id:1');
  const bySig = dedupeKey({ platform: 'manual', title: ' A ', artist: 'B ' });
  assert.equal(bySig, 'manual:sig:a|b');
});

test('导出三种格式且 CSV 正确转义', () => {
  const songs: SongItem[] = [
    {
      id: '1',
      platform: 'manual',
      title: 'A, B',
      artist: '他说"hi"',
      status: 'done',
      energy: 3,
      vocal_density: 'medium',
      target_playlist: 'daily',
      language: 'zh',
      confidence: 'high',
    },
  ];
  assert.equal(exportToText(songs), 'A, B - 他说"hi"');
  const csv = exportToCsv(songs);
  assert.match(csv, /"A, B"/);
  assert.match(csv, /"他说""hi"""/);
  const json = JSON.parse(exportToJson(songs));
  assert.equal(json[0].title, 'A, B');
});
