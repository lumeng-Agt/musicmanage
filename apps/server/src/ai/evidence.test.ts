/**
 * Phase 2.5 采集层测试。
 *
 * 重点是「防噪音」——需求明确要求忽略评论区里的个人故事与无意义打卡。
 * 但过滤规则写得太宽会误伤正常的乐评，所以正反两面都要锁。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatEvidence, hasMusicSignal, isUsefulComment } from './evidence.js';
import type { ReviewEvidence } from '@musicmanage/shared';

describe('热评噪音过滤', () => {
  it('挡掉无意义打卡', () => {
    for (const text of ['打卡', '签到', '前排', '沙发', '好听', '收藏了', '来了', '666']) {
      assert.equal(isUsefulComment(text), false, `「${text}」应被判为噪音`);
    }
  });

  it('挡掉纯标点与符号', () => {
    for (const text of ['。。。', '!!!!', '~~~', '...', '……']) {
      assert.equal(isUsefulComment(text), false, `「${text}」应被判为噪音`);
    }
  });

  it('挡掉纯情绪倾诉', () => {
    const noise = [
      '对不起情绪酱我染上明透了对不起',
      '谢谢这首歌陪我度过了最难的一年',
      '我中毒了啊啊啊',
      '太好听了😭😭😭',
      '啊啊啊',
    ];
    for (const text of noise) {
      assert.equal(isUsefulComment(text), false, `「${text}」应被判为噪音`);
    }
  });

  it('挡掉过短内容', () => {
    assert.equal(isUsefulComment('还行'), false);
    assert.equal(isUsefulComment(''), false);
    assert.equal(isUsefulComment('   '), false);
  });

  it('保留包含音乐信息的评论', () => {
    const useful = [
      '前奏是钢琴铺底，后面进来了失真吉他，典型的后摇结构',
      '这首歌的鼓点很密，全程 BPM 应该在 140 以上，适合健身房',
      '女声吟唱为主，几乎没有歌词，编曲很空灵',
      '明显的 City Pop 风格，贝斯线很突出，80 年代复古感',
      '全程无词，纯器乐，适合写代码的时候放',
    ];
    for (const text of useful) {
      assert.equal(isUsefulComment(text), true, `「${text}」应被保留`);
    }
  });

  it('长度足够但没音乐信息的抒情文仍会通过（交给提示词处理）', () => {
    // 这类很难用正则判断：它确实在谈感受，但篇幅长、不是纯情绪词。
    // 采集层放行，由 REVIEW_SYSTEM_PROMPT 明确要求模型只提取曲风乐器节奏。
    const prose =
      '每次听这首歌都会想起高三那个夏天的傍晚，教室里的风扇吱呀作响，窗外的晚霞烧得很红。';
    assert.equal(isUsefulComment(prose), true);
  });
});

describe('证据格式化', () => {
  const baseEvidence = (overrides: Partial<ReviewEvidence> = {}): ReviewEvidence => ({
    fetchedAt: new Date().toISOString(),
    hotComments: [],
    commentsScanned: 0,
    lyric: { available: false, lineCount: 0 },
    lastfmTags: [],
    searchSnippets: [],
    sourcesUsed: [],
    warnings: [],
    ...overrides,
  });

  it('无任何证据时为空字符串', () => {
    assert.equal(formatEvidence(baseEvidence()), '');
  });

  it('有歌词时注明行数', () => {
    const text = formatEvidence(baseEvidence({ lyric: { available: true, lineCount: 32 } }));
    assert.match(text, /歌词/);
    assert.match(text, /32/);
  });

  it('有热评时带上原扫描条数，便于判断过滤强度', () => {
    const text = formatEvidence(
      baseEvidence({
        hotComments: ['前奏是钢琴铺底，后面进来失真吉他'],
        commentsScanned: 10,
      }),
    );
    assert.match(text, /热评/);
    assert.match(text, /10/);
    assert.match(text, /钢琴/);
  });

  it('有 Last.fm 标签时带上匹配名，便于发现串味', () => {
    const text = formatEvidence(
      baseEvidence({ lastfmTags: ['post-rock', 'ambient'], lastfmMatch: '0g · 明透' }),
    );
    assert.match(text, /post-rock/);
    assert.match(text, /明透/);
  });

  it('有搜索摘要时列出标题与内容', () => {
    const text = formatEvidence(
      baseEvidence({
        searchSnippets: [{ title: '某乐评', snippet: '这是一首氛围电子', url: 'https://x' }],
      }),
    );
    assert.match(text, /氛围电子/);
    assert.match(text, /某乐评/);
  });

  it('长热评会被截断，避免撑爆上下文', () => {
    const long = '钢'.repeat(1000);
    const text = formatEvidence(baseEvidence({ hotComments: [long] }));
    // 单条截到 120 字，整体长度应该远小于原文
    assert.ok(text.length < 400, `格式化后应远短于原文，实际 ${text.length}`);
  });
});

/**
 * `hasMusicSignal` 决定要不要在热评之后继续调搜索兜底。
 *
 * 这组用例里的反例全部来自真实数据：103 首「复核后仍为 low」的曲目，
 * 每一首都拿到了 10 条热评、且有歌词，但热评里没有一个词能推出曲风/乐器/节奏。
 * 旧逻辑只看「热评条数 > 0」，于是搜索兜底对它们永远不触发。
 */
describe('热评是否含音乐信息', () => {
  it('真实反例：与音乐无关的抒情/社交内容 -> 无信号', () => {
    const realNoise = [
      '每次进入网易云就像回到家一样，很温馨，这里的人都静静地听着自己喜欢的音乐，写着听歌时的感觉，没有争吵',
      '不要评论！不要评论！不要评论！评论即代表被发现，发现即是毁灭，广大的曲子中被私人mv发送坐标来的才基',
      '都给我来听原版！受不了每次搜这首第一项都是翻唱了！[流泪]',
      '你并不是想死 只是不想以这种方式活着',
      '好听！评论多少不代表歌曲质量！',
      '由于歌曲的主题是黎明和光，因此在创作过程中我特别注重光的色彩使用，以便通过人物独自表现出来',
    ];
    assert.equal(hasMusicSignal(realNoise), false, '这批真实热评不含音乐信息，应判为无信号');
  });

  it('提到曲风 -> 有信号', () => {
    assert.equal(hasMusicSignal(['这首 City Pop 味太正了']), true);
    assert.equal(hasMusicSignal(['前奏的爵士钢琴很抓耳']), true);
    assert.equal(hasMusicSignal(['典型的后摇结构，第三段才起来']), true);
    assert.equal(hasMusicSignal(['trap 鼓点配上她的气声很妙']), true);
  });

  it('提到乐器/编曲 -> 有信号', () => {
    assert.equal(hasMusicSignal(['吉他扫弦那一段最好听']), true);
    assert.equal(hasMusicSignal(['编曲很克制，只留了钢琴']), true);
    assert.equal(hasMusicSignal(['bassline 太顶了']), true);
  });

  it('提到节奏/速度/结构 -> 有信号', () => {
    assert.equal(hasMusicSignal(['副歌转调那里一下子亮了']), true);
    assert.equal(hasMusicSignal(['BPM 大概 90，很适合跑步']), true);
    assert.equal(hasMusicSignal(['drop 之后整个人都不好了']), true);
  });

  it('提到人声特征 -> 有信号', () => {
    assert.equal(hasMusicSignal(['她的转音和气声控制得很好']), true);
    assert.equal(hasMusicSignal(['这个高音直接封神']), true);
  });

  it('提到听感/氛围/制作 -> 有信号', () => {
    assert.equal(hasMusicSignal(['整体氛围很空灵']), true);
    assert.equal(hasMusicSignal(['混音太脏了，人声被压住']), true);
    assert.equal(hasMusicSignal(['这个 remix 比原版带感']), true);
  });

  it('空数组 -> 无信号', () => {
    assert.equal(hasMusicSignal([]), false);
  });

  it('只要有一条含音乐信息就算有信号', () => {
    assert.equal(
      hasMusicSignal(['好听', '打卡', '这个鼓点很上头', '来了']),
      true,
      '混在噪音里的有效评论不应被埋没',
    );
  });
});
