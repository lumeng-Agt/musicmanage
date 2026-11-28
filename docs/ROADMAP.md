# 路线图与实现状态

四个阶段 + Phase 2.5 及数据保护、任务恢复、分类评测工作流已实现。
当前操作契约以 [RELIABILITY.md](RELIABILITY.md) 为准，下文保留早期阶段开发记录。本文件记录**实际怎么做的**、
**哪些坑踩过**，以及后续可以继续推进的方向。

验证入口：

```bash
pnpm verify                # 类型 + 单测 + 构建 + 核心冒烟
pnpm --filter @musicmanage/server smoke          # 15 项 API 冒烟
node apps/server/scripts/phase2-check.mjs        # 15 项 AI / 平台 / 护栏
pnpm --filter @musicmanage/server exec tsx scripts/adapter-check.ts   # 9 项适配器
node apps/web/scripts/ui-check-phases.mjs        # 14 项 UI 交互
node apps/web/scripts/ui-check-review.mjs        # 13 项 Phase 2.5 UI
```

---

## Phase 1 · 骨架与看板 ✅

- pnpm workspace：`packages/shared` 是唯一领域内核，前后端共用类型与规则
- Fastify 5 本地后端 + React 19 前端，JSON 原子写盘（tmp + rename）
- 20 首 Mock 覆盖 5 个场景；筛选、改判、导入导出、SSE 心跳全部可用
- **归属由代码决定**：`mapScene` 的五条优先级写死，AI 无权决定

## Phase 2 · AI 批量解析 ✅

`apps/server/src/ai/` 三个文件分工：`openaiClient.ts` 只管请求，
`prompt.ts` 只管提示词与校验，`tagging.ts` 只管编排。

- OpenAI 兼容 `POST {baseUrl}/chat/completions`，`response_format: json_object`
- 每批 `settings.ai.batchSize` 首，指数退避，**单批失败隔离**：一批挂掉不影响其余批次
- `validateTag` 逐字段校验，脏数据直接丢弃而不是写进库：
  - `energy` 必须是 1–5 整数（模型爱返回 0、7、`"high"`）
  - `language === 'instrumental'` 时 `vocal_density` 必须是 `none`
  - `mood` 必须 2–3 个，缺失则整条丢弃
- 默认**保护人工改判**（`analysisSource === 'manual'`）与已打标曲目
- SSE `/api/ai/stream` 推进度，断线自动重连，另有 `/api/ai/progress` 轮询兜底

**验证方式**：`scripts/ai-stub.mjs` 启一个假模型服务，故意让约 1/3 的响应
返回 `energy=99`、并让含 `FAILME` 的请求返回 500。实测 20 首里 18 首入库、
2 首被校验拦下 —— 证明脏数据确实被挡住，而不是靠模型自觉。

**踩到的坑：推理模型的「空内容」误报**

`probe()`（设置页「测试连接」）原本只给 `max_tokens: 20`。
推理模型（`deepseek-v4-1-flash`、`o1`、各种 `*-thinking`）会先把预算花在
`reasoning_content` 上，于是返回 `200` 但 `content` 是空字符串：

```json
{"choices":[{"finish_reason":"length",
  "message":{"content":"","reasoning_content":"We need answer to user..."}}]}
```

旧代码统一报「接口返回内容为空」，用户看到的是「我的配置坏了」，
**实际配置完全正确，只是 token 给少了**。这种误报比直接报错更糟——
它会让人去改本来没问题的东西。

现在分三路诊断：

| 情况 | 提示 |
|---|---|
| `reasoning_content` 非空 | 模型是推理型，token 预算被思考过程耗尽，请调大 max_tokens |
| `finish_reason: content_filter` | 请求被内容过滤拦截 |
| 其余 | 返回内容为空（带 `finish_reason`） |

`probe()` 的预算提到 512，足够推理模型先思考再输出。
`openaiClient.test.ts` 用假服务复现了这三种形状，防止退回含糊报错。

## Phase 3 · 网易云闭环 ✅

委派给 `@neteasecloudmusicapienhanced/api`，**本项目没有一行加密代码**。

- 扫码登录：`login_qr_key` → `login_qr_create` → `login_qr_check` 轮询
  （800 过期 / 801 待扫 / 802 已扫 / 803 成功），实测能拿到真实二维码与有效 unikey
- Cookie 仅落盘到 `apps/server/data/netease-cookie.json`，不上传任何外部服务
- 适配器方法白名单只含 11 个读写方法，**结构性排除** `playlist_delete` /
  `playlist_track_delete`；`phase2-check.mjs` 还会扫描源码确认没有删除调用

**踩到的坑（已在代码里注释固化）**：

1. 该库把响应包成 `{ status, body, cookie }`，业务数据在 `body` 里。
   最初按扁平结构写，导致登录全部失败。现在统一走 `unwrap()`。
2. 该库**失败时抛的是普通对象而不是 `Error`**（`{status, body:{code, message}}`），
   直接取 `.message` 得到 `undefined`。现在统一走 `describeError()`。
3. 成功码有 200 和 201 两种，判定统一走 `isSuccessCode()`。

这三条都有单测锁住（`neteaseResponse.test.ts`），防止以后又退回错误假设。

## Phase 4 · QQ 音乐桥接 ✅

`apps/server/src/adapters/qqAdapter.ts` 用 `execFile`（不是 `exec`，避免 shell 注入）
调 `qq-music-cli`，`windowsHide: true`、60s 超时、16MB 缓冲。

- 退出码翻译成人话：1 接口错误 / 2 用法错误 / 3 未登录 / 4 风控 / 5 网络
- 加歌走 `--stdin`，绕开 Windows 32k 命令行长度限制
- CLI 缺失时 `isAvailable()` 探测失败，前端显示「CLI 未安装」并禁用按钮，
  **不假装可用**
- `QQMUSIC_BIN` 可指向自定义可执行文件

> `qq-music-cli` 不在 npm 上（GitHub 项目，MIT）。因此这一路始终是
> 「可选增强」：没装就只用网易云，装了自动解锁。

## Phase 2.5 · 低置信度联网复核 ✅

低置信度（`confidence === 'low'`）意味着模型诚实承认「信息不足」。这一阶段给它
补充外部证据再判一次——**而不是让它硬猜一个高置信度**。

代码分工：

- `ai/evidence.ts` — 多源采集 + 噪音过滤 + 证据格式化
- `ai/webReview.ts` — 逐首编排（采集 → 有信号才调模型 → 写回）
- `ai/prompt.ts` — `REVIEW_SYSTEM_PROMPT` / `buildReviewPrompt`
- `components/library/EvidencePanel.tsx` — 证据可视化

**数据源（全部可选，缺一个不影响其它）**：

| 源 | 配置 | 拿什么 |
|---|---|---|
| 网易云 | 默认可用 | 前 10 条热评 + 是否有歌词 |
| Last.fm | 设置页填 API Key | `track.getTopTags` → 退到 `artist.getTopTags`，取前 5 |
| 联网搜索 | Tavily / Serper | 仅在前两者**都无有效信息**时才触发 |

**关键设计取舍**：

1. **逐首调用而非合批**：每首的证据都不一样，合批会串味。
2. **无信号不调模型**：采集不到有效情报就直接标记「已复核但保持原判」。
   这样既省钱，也不会让模型在零信息下编一个高置信度。
3. **每源独立超时**：单源超时只记 `warnings`，不影响其余源，也不让整首失败。
4. **归类仍由 `mapScene` 决定**：复核只改听感字段，模型无权决定歌单归属。
5. **人工结果硬保护**：`analysisSource === 'manual'` 的曲目不会被复核覆盖。
6. **校验失败也保留证据**：采集花了时间，用户点开详情应该看得到「查到了什么」。

**防噪音**（需求明确要求忽略个人故事与打卡）分两层：

- 采集层正则挡掉明显噪音（打卡、纯标点、纯情绪倾诉、过短内容）。
  实测某首歌 10 条热评过滤后剩 4 条。
- 提示词层要求模型「只提取曲风/乐器/节奏/场景，忽略私人叙事」。
  正则挡不住「看似在谈音乐实则在写散文」的内容，这层交给模型。

**踩到的坑**：

1. 复核提示词最初用 `### 1. id=xxx`，而批量打标是 `1. id=xxx`。
   按行解析的工具（本地 stub、离线回放）因此取不到曲目，整批静默返回空结果。
   现在两边格式强制一致，`reviewPrompt.test.ts` 逐字比对锁住。
2. CORS 拒绝原本抛普通 `Error` 被记成 **500**，看起来像服务故障。
   现在带 `statusCode: 403`，日志里能区分「不允许」和「服务坏了」。
3. `ai-stub.mjs` 的故障注入（34% 概率返回 `energy=99`）会让端到端验证不稳定。
   加 `AI_STUB_CLEAN=1` 可关闭，用于需要确定结果时。
4. **搜索兜底几乎从不触发**（真实数据暴露的设计缺陷）。
   判断条件是 `hotComments.length > 0 || lastfmTags.length > 0 || lyric.available`，
   结果只要歌曲有热评（哪怕 10 条全是「好听」「每次进网易云像回家」）或有歌词
   （歌词本身不含曲风信息），搜索就永远不启动——而那恰恰是最需要外部信息的冷门曲目。
   实测 103 首「复核后仍为 low」的曲目，**全部**因为这条判断拿到了无信息热评而跳过了搜索。
   修复：新增 `hasMusicSignal()`，只有热评里出现曲风/乐器/节奏/人声/听感/制作类实词
   才算「有有效信息」；歌词不再算。
5. **查过仍 low 的曲目没有重查入口**。`webReviewCandidates()` 排除已复核的，
   前端按钮在 `count === 0` 时直接不渲染，于是这批曲目被永久卡住——
   哪怕后来修好了采集逻辑或补配了数据源也救不回来。
   修复：`/review/candidates` 增加 `stillLowAfterReview`，按钮在无新候选但存在
   这类曲目时显示「重查已复核的 N 首」；`/review/run` 支持 `includeReviewed: true`。
6. 未配置搜索源时静默跳过，用户只看到「证据源: netease」不知道为什么没搜。
   现在记一条 warning 说明原因。

**验证**：`ui-check-review.mjs` 13 项 + 后端 30 项相关单测，
端到端实测「热评 4 条 / 歌词 32 行 → 复核 → confidence 升到 medium → 待复核数 241→240」。

## 同步执行器 ✅

`apps/server/src/sync/syncRunner.ts`，护栏全部可配置：

- 每批 `chunkSize`（默认 30）首，批间隔 `throttleMs`（默认 1000ms）
- 单批失败只重试该批，最多 `maxRetries` 次，指数退避
- 已存在的同名歌单默认**复用**而不是再建一个副本
- 可随时取消，已写入的曲目保留
- 只调用 `createPlaylist` / `addTracksToPlaylist`，接口层不存在删除

**踩到的坑**：被拒绝的曲目原本会在每次重试时重复累加，实测 8 首失败记成 24 首。
现在批次有了结论（成功或被明确拒绝）就停止重试，`syncRunner.test.ts` 里
有 9 个用例锁住分批、重试、部分成功、取消与重复计数。

---

## 一次真实的数据事故（必读）

**做了什么**：`pnpm verify` 的最后一环是冒烟测试，它连默认的 8787，
而冒烟测试第一行就是 `reset-mock`。结果用户真实的 **1383 首已打标曲库被覆盖成 20 首 Mock**。

**为什么严重**：曲目能从网易云重新拉回来（Cookie 还在，实测拉回 1383 首 / 16 个歌单），
但**听感标签、置信度、归类结果全部丢失且无法恢复**——音乐平台只存曲目，
不存你让 AI 打的那些标签。重跑一遍要重新烧 token，人工复核过的判断也回不来。

**根因**：验证脚本需要确定的起点，于是复用了一个面向 Mock 的数据接口，
却没有区分「测试实例」和「用户实例」。默认配置把两者指向了同一个数据目录。

**修复（三道）**：

1. `guard-reset.ts` —— 所有会 reset 的脚本先过闸门：
   只有「全部曲目 id 以 `mock-` 开头」或「空库」才放行；
   读不到、非 200、有任何真实曲目一律拒绝并打印指引。
   第一版闸门因为把 `/api` 前缀写错，404 被误判成「空库」而放行，
   所以现在**非 200 也算拒绝**。
2. `pnpm verify` 改用 `smoke:isolated` —— 自动起独立端口 + 临时数据目录的实例，
   跑完连进程带目录一起销毁，`apps/server/data` 永不参与。
3. 其它脚本（`phase2-check` / `ui-check*`）内置同样的判断，
   默认拒绝，`MUSICMANAGE_ALLOW_RESET=1` 可显式放行。

**教训**：会破坏数据的测试工具，默认必须是「安全失败」——
拿不准的时候什么都不做，而不是猜一个看起来合理的默认值。

## 当前维护功能与验证

截至 2026-11-28，以下功能已经落地，日常用法见 [RELIABILITY.md](RELIABILITY.md)。

| 功能 | 实现与边界 |
| --- | --- |
| 复核试听 | 网易云预览优先，iTunes 严格匹配保底；最多 30 秒，Space 控制，无匹配保留跳转 |
| 声学证据 | ReccoBeats ID 查询、版本核对、BPM / Energy / Valence，MusicBrainz 补年份；真实网络返回 403，未完成来源验收 |
| 原歌单管理 | 默认「我的歌单」首页，原名 / 多重成员 / 顺序快照，选歌后预览追加；五场景保留为辅助分析 |
| 已同步收纳 | 默认待同步视图、独立已同步入口、账号与场景记录、历史成功任务回填 |
| 增量整理 | 保存拉取批次与新增集合，只解析 / 复核 / 同步本次新增 |
| 同步排序 | 原序、能量上升、语种分组、热身曲线；仅作用于本次追加请求 |
| 个人校准 | 用户显式选最多 8 首示例，提示词指纹随之变化，评测排除自身及同名艺人别名 |
| 规则与子视图 | 少量人声与能量阈值可调，组合筛选保存到浏览器并导出 |
| 跨平台来源 | 强元信息匹配折叠、候选确认 / 独立版本、来源标记、解析缓存；原始 ID 保留 |
| 文字保底 | 同步页按场景复制 / 下载，无需平台登录或 QQ CLI |
| 大曲库 | 虚拟行、复核并发 1–4、耗时 / 费用估算；仍全量读入内存 |
| 网易云写入 | 用户确认 5 首后真实新建并添加，独立查询确认 5/5，无额外曲目 |
| 仓库配置 | Node 24 / pnpm 11.19.0、严格 peer、MIT、忽略规则、README 流程图和设计取舍 |

验证包含 138 个测试、15 项隔离 API 冒烟和 16 项独立浏览器检查。浏览器以 5,000 首临时数据验证视窗行与末尾滚动；媒体播放控制使用替身，不在回归过程中播放用户音乐。

真实网易云验收暴露了旧添加接口的 401：已改用 SDK 的 `playlist_tracks`，操作固定为 `add`。不确定的超时和 429 / 5xx 交回安全同步器核对远端后重试，显式拒绝保留失败结果。

## 仍需外部条件验证

- ReccoBeats 当前网络 HTTP 403；不能宣称真实声学数值已验收，暂需填写核对过的曲目 ID。
- QQ 外部 CLI 与真实账号、Last.fm / 搜索的用户 Key 尚未验收。它们不阻碍网易云和文本导出流程。
- 现有平台歌单的展示顺序由平台决定，本项目只追加，不提供远端重排。
- 跨平台自动搜索歌曲 ID 与一键迁移尚未提供；当前提供本地来源关联。

后续可扩展服务端分页、同步审计归档与替代声学数据源。不会把这些事项列作当前已完成能力。
