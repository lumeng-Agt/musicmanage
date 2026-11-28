/**
 * 适配器冒烟：验证两个适配器在**真实依赖**下能正常加载与降级。
 *
 * 重点验证的不是「能登录」（需要真账号），而是：
 * 1. NeteaseAdapter 能真正 import 那个 CommonJS 包（否则运行时才炸）
 * 2. 未登录时方法给出可读错误，而不是 undefined is not a function
 * 3. QqCliAdapter 在 CLI 未安装时返回可用性 false 且报错可读
 */
import { NeteaseAdapter } from '../src/adapters/neteaseAdapter.js';
import { QqCliAdapter } from '../src/adapters/qqAdapter.js';

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

console.log('\n适配器加载冒烟\n');

// ---------------- 网易云 ----------------
const netease = new NeteaseAdapter();
record('NeteaseAdapter 实例化', netease.platform === 'netease' && netease.implemented === true);

try {
  // 这一步会真正 require 那个 CommonJS 包
  const status = await netease.checkLoginStatus();
  record(
    '能加载 @neteasecloudmusicapienhanced/api 并查询登录态',
    status.loggedIn === false,
    `loggedIn=${status.loggedIn}`,
  );
} catch (error) {
  record('能加载 @neteasecloudmusicapienhanced/api 并查询登录态', false, (error as Error).message);
}

try {
  await netease.login();
  record('未登录时 login() 行为', true, '返回了二维码（意外但可用）');
} catch (error) {
  const message = (error as Error).message;
  // 真实环境下的合理错误：网络不可达或接口返回异常，必须是可读中文
  record('未登录时 login() 错误可读', message.length > 0 && !/undefined|null/.test(message), message.slice(0, 90));
}

try {
  await netease.getUserPlaylists();
  record('未登录时 getUserPlaylists 应抛错', false, '竟然没有抛错');
} catch (error) {
  record('未登录时 getUserPlaylists 抛可读错误', true, (error as Error).message.slice(0, 80));
}

// 确认适配器对象上不存在任何删除能力
const neteaseKeys = Object.keys(netease as unknown as Record<string, unknown>);
const destructive = neteaseKeys.filter((key) => /delete|remove|clear|destroy/i.test(key));
record('网易云适配器无删除类方法', destructive.length === 0, destructive.join(',') || '干净');

// ---------------- QQ ----------------
const qq = new QqCliAdapter();
record('QqCliAdapter 实例化', qq.platform === 'qq' && qq.implemented === true);

const available = await qq.isAvailable();
record('QQ CLI 可用性探测不抛错', typeof available === 'boolean', `available=${available}`);

try {
  await qq.login();
  record('QQ CLI 未装时 login 应抛可读错误', !available, available ? 'CLI 已安装' : '未抛错');
} catch (error) {
  const message = (error as Error).message;
  record('QQ CLI 未装时 login 错误可读', /qqmusic|qq-music-cli|未检测到/.test(message), message.slice(0, 80));
}

const qqKeys = Object.keys(qq as unknown as Record<string, unknown>);
const qqDestructive = qqKeys.filter((key) => /delete|remove|clear|destroy/i.test(key));
record('QQ 适配器无删除类方法', qqDestructive.length === 0, qqDestructive.join(',') || '干净');

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length} 通过 / ${failed.length} 失败\n`);
process.exitCode = failed.length === 0 ? 0 : 1;
