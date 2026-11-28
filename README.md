# 跨平台杂食歌单 AI 整理与自动同步工具

把你散落在网易云音乐 / QQ 音乐里的杂乱歌单，按**听感**重新组织成五张场景歌单，
再自动同步回去。华语、日语、欧美、纯音乐、电音、小众——混在一起也不怕。

**核心主张：AI 只负责「读懂这首歌」，归属由代码决定。** 模型给出能量、人声密度、
实验性等听感字段，五张歌单的归属由 `mapScene()` 里写死的优先级算出，模型无权干预。
可解释、可复现、可人工推翻。

---

## 快速开始

```bash
pnpm install
pnpm dev
```

- 前端：http://localhost:5173
- 后端：http://127.0.0.1:8787/api/health

首次启动会自动灌入 **20 首跨曲风 Mock 数据**，无需账号即可完整体验看板与整理流程。

要真正用起来，只需两步（都在应用内完成）：

1. **设置页** 填入任意 OpenAI 兼容接口的 Base URL / API Key / 模型名 → 点「测试连接」
2. **平台账号页** 点「扫码登录」用网易云 App 扫码

低置信度曲目可以点看板顶部的 **「联网复核 N 首」**：自动采集网易云热评与歌词，
重新交给 AI 判断，并记录证据以便复查。Last.fm 标签与联网搜索为可选数据源，
在设置页填写 API Key 后启用；不填也能用，只是少几个信息源。

如果一批曲目复核过仍然是 `low`（查了但确实没查到有效信息），按钮会变成
**「重查已复核的 N 首」**——补配了 Last.fm 或搜索源之后可以再查一遍。

QQ 音乐为可选增强：需自行安装 `qq-music-cli`（GitHub 项目，MIT，未发布到 npm），
或用 `QQMUSIC_BIN` 指向可执行文件。未安装时该平台显示「CLI 未安装」并禁用，
不影响网易云单独使用。

### 数据保护与复核工作流

侧栏新增 **任务 / 备份 / 评测**：可继续失败或中断的任务、保存 / 恢复曲库快照、建立听感评测集。
平台拉取现在按 ID 合并，保留已有标签与人工结果；重要操作前自动保存快照。曲库损坏时停止加载并提供恢复入口。

人工确认不再把模型置信度改成 high，而是独立记录确认和归属锁定。详情支持个人标签、跳转试听、
`1–5` 改判并下一首、`Enter` 确认、`J/K` 前后切换、`Ctrl/Cmd+Z` 撤销。

同步计划绑定平台、账号、曲库版本和目标歌单 ID；按目标平台过滤，核对已存在歌曲，超时后先查询远端结果再重试。
评测集必须由你试听标注；评估当前结果不调用 AI，模型评测需在界面确认后才调用接口，结果不改写曲库。

完整使用说明与边界见 [数据保护、任务恢复与听感评测](docs/RELIABILITY.md)。

### 验证

```bash
pnpm verify                                    # 类型 + 单测 + 构建 + 隔离冒烟，一条命令跑完

pnpm test                                      # 125 个测试（领域 26 + 后端 99）
pnpm typecheck                                 # 三个包全量类型检查
pnpm --filter @musicmanage/server smoke:isolated  # 15 项 API 冒烟（自动起隔离实例）
node apps/server/scripts/phase2-check.mjs      # 15 项 AI 打标 / 平台 / 护栏验证
pnpm --filter @musicmanage/server exec tsx scripts/adapter-check.ts  # 9 项适配器加载
node apps/web/scripts/ui-check-phases.mjs      # 14 项新功能 UI 交互验证
node apps/web/scripts/ui-check-review.mjs      # 13 项联网复核 UI 验证
```

> **⚠️ 验证脚本会重置曲库。**
>
> `smoke` / `phase2-check` / `ui-check*` 为了让断言有确定起点，会调用
> `reset-mock` 把曲库变成 20 首内置 Mock。**打标结果无法从音乐平台恢复**
> （平台只存曲目，不存听感标签），所以这些脚本内置了保护闸门：
>
> - 检测到真实曲库 → 直接拒绝执行并打印指引，**什么都不做**
> - `pnpm verify` 已改为自动起一个**隔离实例**（独立端口 + 临时数据目录），
>   跑完即销毁，永远不碰你的 `apps/server/data`
> - 手动跑其它脚本时，请同样指向隔离实例（见下）
> - 确认某个实例的数据可弃时，`MUSICMANAGE_ALLOW_RESET=1` 可放行

`phase2-check.mjs` 与联网复核验证需要一个本地假模型服务：

```bash
node apps/server/scripts/ai-stub.mjs   # OpenAI 兼容 stub @ 8799，会故意返回脏数据
AI_STUB_CLEAN=1 node apps/server/scripts/ai-stub.mjs   # 关闭故障注入，结果可复现
```

`ui-check-review.mjs` 会 reset-mock，**必须指向隔离数据目录的实例**：

```bash
# 隔离后端（不影响真实曲库）
MUSICMANAGE_DATA_DIR=/tmp/mm-test PORT=8788 CORS_ORIGINS=http://localhost:5174 pnpm --filter @musicmanage/server exec tsx src/index.ts
# 隔离前端
MUSICMANAGE_API_TARGET=http://127.0.0.1:8788 pnpm --filter @musicmanage/web exec vite --port 5174
API_BASE=http://127.0.0.1:8788/api UI_BASE=http://localhost:5174/ node apps/web/scripts/ui-check-review.mjs
```

---

## 目录结构

```
musicmanage/
├── apps/
│   ├── server/                     # 本地后端：绕过跨域 / 托管登录态 / 批量任务
│   │   ├── src/
│   │   │   ├── index.ts            # Fastify 启动、CORS 白名单、容错 JSON 解析
│   │   │   ├── routes.ts           # 全部 HTTP 契约（含 AI / 登录 / 同步 / SSE）
│   │   │   ├── adapters/
│   │   │   │   ├── types.ts        # MusicPlatformAdapter 接口（无删除方法）
│   │   │   │   ├── neteaseAdapter.ts# 扫码登录 / 拉取 / 新建 / 分片写入
│   │   │   │   ├── qqAdapter.ts    # qq-music-cli 子进程桥接
│   │   │   │   └── index.ts       # 适配器注册与运行时可用性探测
│   │   │   ├── ai/
│   │   │   │   ├── openaiClient.ts # OpenAI 兼容客户端
│   │   │   │   ├── prompt.ts       # 防幻觉提示词 + 逐字段校验（含复核专用）
│   │   │   │   ├── tagging.ts      # 分批编排 / 重试 / SSE 进度
│   │   │   │   ├── evidence.ts     # Phase 2.5 多源情报采集 + 噪音过滤
│   │   │   │   └── webReview.ts    # Phase 2.5 逐首复核编排
│   │   │   ├── sync/syncRunner.ts  # 同步执行器：分片、节流、重试、可取消
│   │   │   ├── lib/libraryService.ts# 歌单库服务：去重/改判/Dry Run 计划
│   │   │   ├── store/jsonStore.ts  # 原子写入 + 串行化排队
│   │   │   └── mock/tracks.ts      # 20 首 Mock 种子
│   │   ├── scripts/
│   │   │   ├── smoke.ts            # API 冒烟测试
│   │   │   ├── smoke-isolated.mjs  # 隔离实例冒烟（verify 用这个）
│   │   │   ├── guard-reset.ts      # 数据保护闸门
│   │   │   ├── ai-stub.mjs         # 本地假模型（故意返回脏数据）
│   │   │   ├── phase2-check.mjs    # AI / 平台 / 护栏端到端验证
│   │   │   └── adapter-check.ts    # 适配器加载与降级验证
│   │   └── data/                   # 运行时数据（已 gitignore）
│   └── web/                        # React 19 + Vite 6 + Tailwind 4
│       ├── src/
│       │   ├── App.tsx             # 应用外壳与视图切换
│       │   ├── components/
│       │   │   ├── layout/         # Sidebar / Topbar（含 AI 进度）
│       │   │   ├── library/        # SceneCard / FilterBar / TrackRow / Inspector
│       │   │   │                   #  + EvidencePanel（复核证据）
│       │   │   ├── views/          # Board / Library / Import / Platforms / Settings
│       │   │   │                   #  + SyncDialog（Dry Run + 实时进度）
│       │   │   │                   #  + QrLoginDialog（扫码登录）
│       │   │   │                   #  + WebReviewButton（联网复核）
│       │   │   └── ui/             # Button / Badge / Modal / Controls / Toaster
│       │   ├── hooks/useLibrary.ts # 全局状态与乐观更新
│       │   ├── lib/api.ts          # 类型化 API 客户端 + SSE 订阅
│       │   └── index.css           # 设计令牌（@theme）
│       └── scripts/
│           ├── ui-check.mjs        # Phase 1 UI 交互验证
│           ├── ui-check-phases.mjs # Phase 2–4 UI 交互验证
│           └── ui-check-review.mjs # Phase 2.5 联网复核 UI 验证
└── packages/shared/                # 唯一领域内核，前后端共用
    └── src/
        ├── types.ts                # SongItem / Settings / ReviewEvidence
        ├── scenes.ts               # mapScene 五条写死的优先级
        ├── importers.ts            # 三种格式导入解析
        └── stats.ts                # 统计聚合
```

---

## 五张场景歌单

归属完全由 `mapScene()` 决定，**按顺序匹配，先命中先归**：

| 顺序 | 场景 | 条件 |
|---|---|---|
| 1 | `quirky` 怪趣 | `is_experimental === true` |
| 2 | `focus` 专注 | 纯器乐（`vocal_density === 'none'`）且 `energy <= 2` |
| 3 | `hype` 燃 | `energy >= 4` |
| 4 | `midnight` 深夜 | `energy <= 2` 且有 vocal |
| 5 | `daily` 日常 | 其余 |

之所以写死而不是让模型直接归：同一首歌在不同时间问模型，答案会漂移；
写死的优先级可以解释、可以复现、可以被人推翻后仍然一致。

---

## 各阶段实现

**Phase 1 · 骨架与看板**

- pnpm workspace：`packages/shared` 是唯一领域内核，前后端共用类型与规则
- Fastify 5 本地后端 + React 19 前端，JSON 原子写盘（tmp + rename）
- 20 首 Mock 覆盖五种语种与五种场景，含 3 首低置信度用于演示复核流程
- 主看板、五维筛选、行内改判 / 拖拽归类 / 批量归入、三格式导入导出
- 平台账号页：接入红线声明、能力矩阵、四阶段路线图
- 设置页：AI 接口配置与连通性测试、打标参数、同步护栏参数

**Phase 2 · AI 批量解析**

- 「AI 解析」一键跑全库，顶栏实时显示 `已处理/总数 · 百分比`
- 分批 + 指数退避 + 单批失败隔离，SSE 推进度、断线自动重连
- 逐字段校验：能量必须是 1–5 整数、纯器乐必须 `vocal_density: none`、
  mood 必须 2–3 个，不合格整条丢弃
- 默认保护人工改判结果，也可显式选择覆盖
- 打标后归类仍由 `mapScene` 重算，AI 不决定归属

**Phase 3 · 网易云闭环**

- 扫码登录弹窗：真实二维码 + `待扫 → 已扫 → 成功/过期` 状态机 + 倒计时
- 拉取账号歌单到本地曲库（按平台 ID 去重）
- Dry Run → 分片写入 → 实时进度 → 可中止
- 按平台、账号和场景绑定目标歌单 ID；同名歌单存在时必须明确选择目标

**Phase 4 · QQ 音乐桥接**

- `qq-music-cli` 子进程适配器，退出码翻译成可读原因
- CLI 未安装时如实显示「CLI 未安装」并禁用，不假装可用
- 与网易云共用同一套 Dry Run 与执行流程，仅适配器不同

**Phase 2.5 · 低置信度联网复核**

- 看板顶部「联网复核 N 首」，与低置信度筛选栏并列，独立进度条
- 多源采集：网易云热评（过滤打卡与情绪倾诉）+ 歌词状态、Last.fm 标签（可选）、
  联网搜索兜底（Tavily / Serper，可选），每源独立超时互不影响
- 搜索兜底只在「热评里没有音乐实词」时触发——歌词本身不算有效信息
- 采集不到有效情报时**不调用模型**，保持原判但标记已查过，避免反复重试
- 复核过的曲目打「已复核」角标，详情面板可展开查看本次抓到的热评与标签
- 支持单首复核（详情面板内），归类仍由 `mapScene` 计算
- 「查过仍是 low」的曲目有独立重查入口，不会因为没有新候选就永久卡住

**当前验证入口**：`pnpm verify`（125 个测试、类型检查、构建和 15 项隔离 API 冒烟）。
`node apps/web/scripts/ui-check-reliability.mjs` 自行启动隔离实例，验证 11 项 UI 操作。
早期阶段验证脚本保留用于历史回归，其中涉及同步旧契约的脚本不作为当前验收入口。

---

## 安全红线

- **绝不删除**：适配器接口层不存在删除方法，只新建 + 加歌
- **Dry Run 前置**：同步前必须先生成计划并确认，不是提示而是硬闸门
- **写入限速**：每批 30 首、间隔 1000ms、失败只重试单批
- **不手写加密**：网易云走 `@neteasecloudmusicapienhanced/api`，
  QQ 走 `qq-music-cli` 子进程，本项目没有一行签名/加密实现
- **登录态仅本地**：Cookie 只落盘到 `apps/server/data/`，不上传任何外部服务
- **密钥不回传**：`GET /api/settings` 结构性剥离所有 Key，只返回是否已配置

---

## 已知限制

- 曲库上万首需要分页或虚拟列表（当前全量渲染）
- 拖拽改判只支持拖到场景卡，不支持行间排序
- 默认跳过已完成解析；主动要求重跑仍会调用模型，尚无按提示词版本共享的结果缓存
- 联网复核逐首调用模型，低置信度很多时耗时较长
- Last.fm / 搜索源需要用户自己的 Key 才能端到端验证
- 新任务已持久化；旧版仅存在内存中的任务历史无法完整重建
- 曲库快照仅在本机保留，仍需另做外部备份

---

## 文档

- [数据保护、任务恢复与听感评测](docs/RELIABILITY.md)
- [路线图与实现状态](docs/ROADMAP.md) —— 每个阶段怎么做的、踩过哪些坑
