/**
 * 验证脚本的数据保护闸门。
 *
 * 背景：`reset-mock` 这类接口会把曲库重置成 20 首内置 Mock。验证脚本为了
 * 让断言有确定起点必须调用它，但**绝不能对着用户的真实曲库调用**——
 * 曾经因为验证脚本直接连 8787，把用户 1383 首已打标的歌覆盖掉，
 * 而打标结果无法从平台恢复（平台只存曲目，不存听感标签）。
 *
 * 规则：
 * - 全部曲目 id 以 `mock-` 开头 → 放行（安全的内置数据集）
 * - 接口明确返回空库 → 放行（新实例）
 * - 读不到 / 读到非 200 → **拒绝**（宁可什么都不做）
 * - 其余（含真实曲目）→ 拒绝，并打印正确的隔离实例用法
 * - 显式设置 MUSICMANAGE_ALLOW_RESET=1 → 无条件放行
 */

export interface ResetVerdict {
  allowed: boolean;
  count: number;
  reason: string;
}

type ApiFn = (path: string) => Promise<{ data?: { songs?: Array<{ id?: unknown }> } }>;

/**
 * @param base API base，可带或不带 `/api` 后缀
 * @param apiFn 可选，复用调用方已有的请求函数（需返回已解包的 body）
 */
export async function guardDestructiveReset(
  base: string,
  apiFn?: ApiFn,
): Promise<ResetVerdict> {
  if (process.env.MUSICMANAGE_ALLOW_RESET === '1') {
    return { allowed: true, count: -1, reason: '显式放行 (MUSICMANAGE_ALLOW_RESET=1)' };
  }

  let songs: Array<{ id?: unknown }> = [];
  try {
    if (apiFn) {
      const body = await apiFn('/songs');
      if (!Array.isArray(body?.data?.songs)) return { allowed: false, count: -1, reason: '曲库响应结构无效，拒绝重置' };
      songs = body.data.songs;
    } else {
      // base 可能带也可能不带 /api 后缀（不同脚本传的不一样）。
      // 少写这一段会 404，而 404 的空 body 会被误判成「空库」从而放行——
      // 这正是第一版闸门失效的原因。
      const root = base.replace(/\/+$/, '');
      const url = root.endsWith('/api') ? `${root}/songs` : `${root}/api/songs`;
      const res = await fetch(url);
      if (!res.ok) {
        return {
          allowed: false,
          count: -1,
          reason: `读取曲库失败（HTTP ${res.status} @ ${url}），为安全起见拒绝重置`,
        };
      }
      const body = (await res.json()) as { data?: { songs?: Array<{ id?: unknown }> } };
      if (!Array.isArray(body?.data?.songs)) return { allowed: false, count: -1, reason: '曲库响应结构无效，拒绝重置' };
      songs = body.data.songs;
    }
  } catch (error) {
    return {
      allowed: false,
      count: -1,
      reason: `无法读取曲库（${(error as Error).message}），为安全起见拒绝重置`,
    };
  }

  // 读到了 0 首也要警惕：可能是新实例，也可能是接口返回了非预期结构。
  // 只有「全部是内置 Mock」或「接口明确返回空库」才放行。
  const mockCount = songs.filter((s) => String(s.id).startsWith('mock-')).length;
  const looksLikeMock = songs.length === 0 || mockCount === songs.length;

  if (looksLikeMock) {
    return {
      allowed: true,
      count: songs.length,
      reason: songs.length === 0 ? '空库' : `全部为内置 Mock（${mockCount} 首）`,
    };
  }

  return {
    allowed: false,
    count: songs.length,
    reason: `检测到真实曲库（${songs.length} 首，其中内置 Mock 仅 ${mockCount} 首）`,
  };
}

/** 打印拒绝执行时的指引并退出 */
export function abortWithGuide(
  { count, reason }: ResetVerdict,
  scriptName = '该验证脚本',
): never {
  console.error(
    [
      '',
      `✗ 已中止：${reason}${count >= 0 ? `，共 ${count} 首` : ''}。`,
      `  ${scriptName}会把它重置成 20 首 Mock。`,
      '',
      '  打标结果无法从音乐平台恢复（平台只存曲目，不存听感标签），',
      '  所以这里宁可什么都不做。',
      '',
      '  正确的做法是用隔离数据目录起一个实例：',
      '',
      '    # 后端（独立端口 + 独立数据目录）',
      '    MUSICMANAGE_DATA_DIR=/tmp/mm-test PORT=8788 tsx apps/server/src/index.ts',
      '',
      '    # 把验证指向它',
      '    SMOKE_BASE=http://127.0.0.1:8788 node apps/server/scripts/phase2-check.mjs',
      '',
      '  若确认当前实例的数据可弃，显式放行：',
      '    MUSICMANAGE_ALLOW_RESET=1 <原命令>',
      '',
    ].join('\n'),
  );
  process.exit(1);
}
