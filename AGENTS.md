# AGENTS.md — Open Kounter Agent Guide

本文件只保留本仓库的关键架构约束、安全红线与工程约定；详细 API、环境变量、部署与维护设计分别维护在 `docs/`。冲突优先级：**用户明确需求 > 安全与数据稳定性 > 本文件 > 现有代码风格**。

---

## 技术栈与硬红线

- **技术栈**：Vue 3（`<script setup>`，纯 JavaScript 无 TypeScript）+ Vue Router 4（仅 `/` 与 `/404`）+ Tailwind CSS + Vite 7 + EdgeOne Cloud Functions（`cloud-functions/api/`）+ Makers PostgreSQL（唯一数据源）。
- **零膨胀依赖**：禁止引入 Pinia / Vuex / axios / 第三方 UI 组件库 / OIDC 或 Blob SDK。
- **分层隔离**：前端禁止 import 后端；Cloud Functions 禁止手写 CORS/JSON 响应，统一使用 `_api.js`；所有数据库访问统一通过 `_postgresRpc.js`、`_counterStore.js` 与 `_authStore.js`。
- **安全基线**：
  - 禁止硬编码或 `console.log` 输出 Token / Secret / 数据库密钥明文；状态接口仅返布尔或脱敏字段。
  - 外链 `<a target="_blank">` 必须带 `rel="noopener noreferrer"`；`v-html` 须先 sanitize；禁止 `alert` / `window.confirm`（统一走 `ConfirmModal.vue`）。

---

## 前端约定

- **单一信源**：`App.vue` 管理登录态（`localStorage.open_kounter_token`）与主题态（`localStorage.open_kounter_theme` ∈ `light|system|dark`），子组件通过 props / `emit('login')` 交互，不直接读写认证字段。已保存 Token 遇网络、HTTP 或无效响应时须保留并提供重试，仅明确认证失效时清除。
- **仪表盘数据流**：`CounterList` 以单次 `list + includeSummary: true` 请求向 `Dashboard` 上报概览与加载态；`AnalyticsOverview` 仅消费 props 并发出刷新/联动筛选事件，不额外发请求。列表请求使用 `src/utils/latestRequest.js`（取消旧请求、序号校验、15s 超时），登录与维护请求使用 `src/utils/requestJson.js`。
- **设置页对称布局**：`Dashboard.vue`「系统设置与维护」采用左右对称 `3 + 3` 双栏结构——左栏为 `PasskeyManager`（多设备通行密钥）、`AdminTokenManager`（管理员 Token 轮换与 `ADMIN_TOKEN` 同步）、`DomainConfig`（来源白名单 + 忽略路径过滤）；右栏为 `DataBackup`（支持 JSON/CSV 导出，以及标准备份、历史 Blob `system/counters.json` v2.1 快照与 LeanCloud JSON 导入）、`DiagnosticsPanel`（接口探活、Passkey 环境核对与白名单/忽略路径策略模拟）、`ChallengeMaintenance`（含上次定时/手动清理状态回显）。接入指南内置动态 SVG 徽章生成器（`GET /api/badge`）。
- **登录页渐进式检测**：`Login.vue` 挂载时并发检测 `/api/auth` 与 `/api/passkey`（5s 超时、至少 600ms 占位）。Passkey 的公开 `get_status` 仅返回 `enabled` 和 `count`。未绑定的登录方式直接隐藏。初始化状态区分 `true`/`false`/未知，仅明确为 `false` 时允许调用 `/api/init`。登录页仅在数据库绑定或建表缺失时显示 PostgreSQL 设置提示。
- **样式与主题**：设计 Token 在 `src/style.css`（`@theme` + `:root[data-theme='light']`）与 `tailwind.config.js` 双声明同步；禁止业务组件硬编码色值（HEX/RGB/RGBA）或在 `<style scoped>` 中写 `@media`。优先复用 `.surface-card`、`.surface-subcard`、`.button-*`、`.form-control`、`.form-select`；亮色下 `.text-white` 映射为强文字色，实色强调按钮文字必须用 `text-on-accent`。
- **访客适配器（`client/adapter.js`）**：本次递增合并为单次 `batch_inc`、15s 超时且不自动重试；仅在 UV 递增确认成功后写入 24h 本地标记，失败不得伪造零值或未确认 `+1`。

---

## 后端、PostgreSQL 存储与认证边界

- **统一响应与鉴权**：JSON 接口统一返回 HTTP 200 + `{ code: 0|1000|1404, data?, message? }`（`OPTIONS` 返回 204）；管理接口首行调用 `requireAuth`（`env.ADMIN_TOKEN` 优先于存储中的管理员 Token）。
- **PostgreSQL 唯一数据源**：计数请求经 `_counterStore.js`（`open_kounter_counters_v1`），认证请求经 `_authStore.js`（`open_kounter_auth_v1`）。使用服务端 HTTPS RPC 和关系表，批量计数与近 30 天日桶在一个事务内更新，短期凭证由行锁保证单次消费。数据库写入结果不明时先回读核对，禁止盲目重放写入。
- **迁移打包**：`edgeone.json` 声明 `integrations.postgres.migrations=.edgeone/postgres`。构建始终读取并校验 `db/migrations/`（`001`~`006` 基线），已执行文件的 SHA-256 必须与原始字节一致，后续升级只能追加编号靠后的文件。构建只打包待执行 SQL，在每份原文末尾追加版本记录，单份最长 10,000 字符；若全部已执行则写入 `current.txt` 占位。禁止将 SQL 放入 `dist/`。
- **统一校验与批量原子边界**：Target Key（非空白字符串、≤2048，通过自有属性访问兼容 `__proto__` 等键名）、计数值（非负安全整数）、按日统计导入与来源白名单集中在 `_counterValidation.js`。`batch_inc` 与 `batch_delete` 上限 100 项，空批次不发起写入 RPC，全量校验通过后才写入；`import_all` 先完整校验计数、可选 `daily` 与域名配置再在单事务内替换。
- **Passkey 认证**：
  - 使用 `@simplewebauthn/server`（要求 `userVerification: required`，登录与管理 `purpose` 隔离）。
  - 可信 Origin 仅取 `PASSKEY_ORIGIN` 或服务端请求 URL，禁止从 `Origin`/`Referer` 推导。
  - Passkey 支持多设备并存（最多 20 把）。用户记录和 Challenge 禁止存储管理员 Token 明文。后台列举、重命名或删除凭证均须管理员鉴权，删除也支持与用户匹配的一次性管理凭证。
  - Challenge 与一次性管理 Token 在 `open_kounter_ephemeral_tokens` 表中通过行锁单次消费；每个 Passkey 流程独立 Challenge ID，签名计数器单调更新；前端通过 `src/utils/passkeyCeremony.js` 在中断/离开时按本次 ID 尽力取消。
- **Challenge 回收与 Makers 原生定时**：
  - `POST /api/maintenance/challenges` 带 `Authorization` 走管理员鉴权，否则仅校验 `_scheduledCleanupAuth.js` 派生的 `cleanupToken`（原始流 ≤1024 字节，需通过原型 getter 兼容 Makers 遮蔽 `Request.body`）；回收仅删除过期 ≥60s 的未消费原始 Challenge，不删除消费回执或凭证。
  - `npm run build:makers` 由 `scripts/build-makers-manifest.mjs` 生成 `0600` 私有 `.edgeone/routes.json`；`OPEN_KOUNTER_CLEANUP_SECRET` 缺失时停用定时任务、非空且 <32 字符须构建失败，禁止凭证进入 `dist/`、公开配置或日志。

---

## 文档同步规范

`README.md` 仅保留项目概览、快速开始、截图与文档导航，详细内容统一维护在 `docs/`。发生以下变更时同步更新对应文档并核对链接锚点：

| 变更范围 | 同步目标 |
|---|---|
| `cloud-functions/api/**`（接口/参数/action） | [docs/api.md](docs/api.md) |
| 环境变量 / 部署方式 / 登录流程 | [docs/deployment.md](docs/deployment.md) |
| 访客适配器 / 接入与迁移 | [docs/integration.md](docs/integration.md) |
| 定时清理 / 升级与备份恢复 | [docs/maintenance.md](docs/maintenance.md) |
| 目录职责 / 开发与测试流程 | [docs/development.md](docs/development.md) |
| 影响首页功能概览或文档入口 | [README.md](README.md) |

---

## Git、CNB 部署与验证门禁

- **Agent 部署**：用户要求新建 Open Kounter 实例并开启 Git 自动部署时，按 [用 Agent 部署](docs/deployment.md#用-agent-部署) 导入用户自己的 Fork。不要套用旧 Pages 直接上传流程，禁止读取或打印 CLI 凭证缓存。绑定生产库后重新部署同一项目，使用 `scripts/verify-makers.mjs` 做首次只读验证。
- **仓库与提交**：CNB（`origin`）为主仓库，GitHub 仅为 `main` 单向镜像，**禁止直接推送 GitHub 或强推覆盖**。提交遵循 `<type>(<scope>): <中文说明>`（如 `feat(dashboard): ...`、`fix(counter): ...`、`style(frontend): ...`、`docs: ...`、`test: ...`）。
- **CNB 手动部署按钮**：`.cnb/web_trigger.yml` 与 `.cnb.yml` 的 `main.web_trigger_deploy_makers` 独立于维护者推送流程；`scripts/deploy-makers.mjs` 须以无 shell 参数数组调用 CLI 并脱敏 Token，测试仅用假 CLI；修改两份 YAML 后使用 `cnb-pipeline` 校验。
- **提交前门禁**：必须通过 `npm test` 与 `npm run build`（无新增警告）；涉及 Makers 路由、定时或数据库迁移打包变更时补充验证 `npm run build:makers`。
