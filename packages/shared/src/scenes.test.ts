import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explainMapping, mapScene, SCENES, SCENE_IDS } from './scenes.js';

test('五张主歌单定义完整且顺序稳定', () => {
  assert.deepEqual([...SCENE_IDS], ['focus', 'midnight', 'daily', 'hype', 'quirky']);
  assert.equal(SCENES.length, 5);
  for (const scene of SCENES) {
    assert.ok(scene.accent.startsWith('#'));
    assert.ok(scene.zh.length > 0);
  }
});

test('优先级 1：实验性优先于一切，包括高能量', () => {
  assert.equal(mapScene({ is_experimental: true, energy: 5, vocal_density: 'high' }), 'quirky');
  assert.equal(mapScene({ is_experimental: true, energy: 1, vocal_density: 'none' }), 'quirky');
});

test('优先级 2：无人声 + 低能量 -> focus', () => {
  assert.equal(mapScene({ energy: 1, vocal_density: 'none' }), 'focus');
  assert.equal(mapScene({ energy: 2, vocal_density: 'none' }), 'focus');
});

test('优先级 3：高能量 -> hype，无论人声密度', () => {
  assert.equal(mapScene({ energy: 4, vocal_density: 'none' }), 'hype');
  assert.equal(mapScene({ energy: 5, vocal_density: 'low' }), 'hype');
  assert.equal(mapScene({ energy: 4, vocal_density: 'none', is_experimental: false }), 'hype');
});

test('优先级 4：低能量 + 有人声 -> midnight', () => {
  assert.equal(mapScene({ energy: 2, vocal_density: 'low' }), 'midnight');
  assert.equal(mapScene({ energy: 1, vocal_density: 'high' }), 'midnight');
});

test('优先级 5：兜底 -> daily', () => {
  assert.equal(mapScene({ energy: 3, vocal_density: 'medium' }), 'daily');
  assert.equal(mapScene({ energy: 3, vocal_density: 'none' }), 'daily');
  assert.equal(mapScene({}), 'daily');
});

test('能量 3 的纯音乐不会被误判为 focus', () => {
  // 只有 E<=2 才走 focus，E3 无人声应落到 daily
  assert.equal(mapScene({ energy: 3, vocal_density: 'none' }), 'daily');
});

test('解释文案跟随实际命中分支', () => {
  assert.match(explainMapping({ is_experimental: true }), /优先级 1/);
  assert.match(explainMapping({ energy: 1, vocal_density: 'none' }), /优先级 2/);
  assert.match(explainMapping({ energy: 5, vocal_density: 'high' }), /优先级 3/);
  assert.match(explainMapping({ energy: 2, vocal_density: 'medium' }), /优先级 4/);
  assert.match(explainMapping({ energy: 3, vocal_density: 'medium' }), /优先级 5/);
});
