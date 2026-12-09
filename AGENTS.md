# AGENTS.md — Open Kounter Agent Guide

本文件只保留本仓库的关键架构约束、安全红线与工程约定；详细 API、环境变量、部署与并发恢复设计分别维护在 `docs/`。冲突优先级：**用户明确需求 > 安全与数据稳定性 > 本文件 > 现有代码风格**。

---

## 技术栈与硬红线

- **技术栈**：Vue 3（`<script setup>`，纯 JavaScript 无 TypeScript）+ Vue Router 4（仅 `/` 与 `/404`）+ Tailwind CSS + Vite 7 + EdgeOne Cloud Functions（`cloud-functions/api/`）+ `@edgeone/pages-blob`，可选 Makers PostgreSQL。
- **旧 KV 出口**：`edge-functions/legacy-api/migrate.js` 仅用于只读旧版 `OPEN_KOUNTER` KV 数据，禁止新增业务或写入路径。
- **零膨胀依赖**：禁止引入 Pinia / Vuex / axios / 第三方 UI 组件库。
- **分层隔离**：前端禁止 import 后端；Cloud Functions 禁止直接 `new BlobStore` 或手写 CORS/JSON 响应，统一使用 `_blobStore.js` 与 `_api.js`；所有 Blob Key 集中在 `_blobStore.js` 纯函数导出，禁止业务层拼接字符串。
- **安全基线**：
  - 禁止硬编码或 `console.log` 输出 Token / Secret / `id_token` / `code_verifier` 明文；状态接口仅返布尔或脱敏字段。
  - 外链 `<a target="_blank">` 必须带 `rel="noopener noreferrer"`；`v-html` 须先 sanitize；禁止 `alert` / `window.confirm`（统一走 `ConfirmModal.vue`）。

---

## 前端约定

- **单一信源**：`App.vue` 管理登录态（`localStorage.open_kounter_token`）与主题态（`localStorage.open_kounter_theme` ∈ `light|system|dark`），子组件通过 props / `emit('login')` 交互，不直接读写认证字段。已保存 Token 遇网络、HTTP 或无效响应时须保留并提供重试，仅明确认证失效时清除。
- **仪表盘数据流**：`CounterList` 以单次 `list + includeSummary: true` 请求向 `Dashboard` 上报概览与加载态；`AnalyticsOverview` 仅消费 props 并发出刷新/联动筛选事件，不额外发请求。列表请求使用 `src/utils/latestRequest.js`（取消旧请求、序号校验、15s 超时），登录与维护请求使用 `src/utils/requestJson.js`。
- **登录页渐进式检测**：`Login.vue` 挂载时并发检测 `/api/auth`、`/legacy-api/migrate`、`/api/passkey`（5s 超时、至少 600ms 占位）。Passkey 的公开 `get_status` 仅返回 `enabled` 和 `count`。未配置或未绑定的登录方式直接隐藏。初始化状态区分 `true`/`false`/未知，仅明确为 `false` 时允许调用 `/api/init`。登录页仅在绑定或建表缺失时显示 PostgreSQL 设置提示；存储模式及详细计数由管理员通过 `get_storage_info` 获取，后台顶栏和「当前存储引擎」展示。
- **样式与主题**：设计 Token 在 `src/style.css`（`@theme` + `:root[data-theme='light']`）与 `tailwind.config.js` 双声明同步；禁止业务组件硬编码色值（HEX/RGB/RGBA）或在 `<style scoped>` 中写 `@media`。优先复用 `.surface-card`、`.surface-subcard`、`.button-*`、`.form-control`、`.form-select`；亮色下 `.text-white` 映射为强文字色，实色强调按钮文字必须用 `text-on-accent`。
- **访客适配器（`client/adapter.js`）**：本次递增合并为单次 `batch_inc`、15s 超时且不自动重试；仅在 UV 递增确认成功后写入 24h 本地标记，失败不得伪造零值或未确认 `+1`。

---

## 后端、Blob 存储与认证边界

- **统一响应与鉴权**：JSON 接口统一返回 HTTP 200 + `{ code: 0|1000|1404, data?, message? }`（`OPTIONS` 返回 204，OIDC 浏览器跳转允许 302）；管理接口首行调用 `requireAuth`（`env.ADMIN_TOKEN` 优先于存储中的管理员 Token）。
- **存储选择**：构建与运行时共用 `OPEN_KOUNTER_STORAGE` 的解析规则。未设置、空值或 `blob` 选择 Blob；`postgresql` 支持大小写变体（例如 `PostgreSQL`），其他值报错。计数请求经 `_counterStore.js`，认证请求经 `_authStore.js`。PostgreSQL 模式使用服务端 HTTPS RPC 和关系表，批量计数与日桶在一个事务内更新，短期凭证由行锁保证单次消费。数据库写入结果不明时先回读核对，禁止重放写入或自动切换后端。
- **迁移打包**：`edgeone.json` 声明 `integrations.postgres.migrations=.edgeone/postgres`。仅 PostgreSQL 模式读取并校验 `db/migrations/`，已执行文件的 SHA-256 必须与原始字节一致，升级只能追加编号靠后的文件。构建只打包待执行 SQL，在每份原文末尾追加版本记录，合计最长 10,000 字符。Blob 模式无需数据库或源迁移目录，清除上次构建的 SQL 后以非 SQL 占位文件保留上传目录。禁止将 SQL 放入 `dist/`。
- **Blob 布局与并发**：维持 `system/counters.json` 的 `2.1` 布局（`items[target]` + 可选近 30 天 `daily` 按日桶，缺省为空以兼容旧备份）；核心读路径保持 `strong` 一致性。`withBlobLock` 仅对 `PreconditionFailedError` 重试获取锁且不重放回调，**严禁按 `expiresAt` 抢占或删除他人锁**（遗留锁恢复见 `docs/blob-concurrency.md`）。
- **统一校验与批量原子边界**：Target Key（非空白字符串、≤2048，通过自有属性访问兼容 `__proto__` 等键名）、计数值（非负安全整数）与来源白名单集中在 `_counterValidation.js`。`batch_inc` 与 `batch_delete` 上限 100 项，空批次不持锁，全量校验通过后才持锁；`import_all` 先完整校验计数、可选 `daily` 与域名配置再覆盖，禁止预先删除旧文档。
- **Passkey 与 OIDC**：
  - 使用 `@simplewebauthn/server`（要求 `userVerification: required`，登录与管理 `purpose` 隔离）与 `jose`（强制 PKCE S256 + `HttpOnly; Secure; SameSite=Lax` Cookie，禁止 URL 传管理员 Token 或未验签回退）。
  - 可信 Origin 仅取 `PASSKEY_ORIGIN` 或服务端请求 URL，禁止从 `Origin`/`Referer` 推导。
  - Passkey 支持多设备并存。用户记录和 Challenge 禁止存储管理员 Token 明文。后台列举、重命名或删除凭证均须管理员鉴权，删除也支持与用户匹配的一次性管理凭证。OIDC 支持多身份绑定，查询身份详情及解绑须管理员鉴权。
  - Challenge、OIDC state/session 与管理 Token 在 Blob 中通过 `consumeTransientJson` 条件创建 `auth/consumed/` 回执，在 PostgreSQL 中通过 `open_kounter_ephemeral_tokens` 行锁单次消费；每个 Passkey 流程独立 Challenge ID，签名计数器更新在用户锁内串行执行；前端通过 `src/utils/passkeyCeremony.js` 在中断/离开时按本次 ID 尽力取消。
- **Challenge 回收与 Makers 原生定时**：
  - `POST /api/maintenance/challenges` 带 `Authorization` 走管理员鉴权，否则仅校验 `_scheduledCleanupAuth.js` 派生的 `cleanupToken`（原始流 ≤1024 字节，需通过原型 getter 兼容 Makers 遮蔽 `Request.body`）；回收仅删除过期 ≥60s 的原始 Challenge，Blob 模式共用 `legacyMigrationLockKey`，不删除消费回执或凭证。
  - `npm run build:makers` 由 `scripts/build-makers-manifest.mjs` 生成 `0600` 私有 `.edgeone/routes.json`；`OPEN_KOUNTER_CLEANUP_SECRET` 缺失时停用定时任务、非空且 <32 字符须构建失败，禁止凭证进入 `dist/`、公开配置或日志。

---

## 文档同步规范

`README.md` 仅保留项目概览、快速开始、截图与文档导航，详细内容统一维护在 `docs/`。发生以下变更时同步更新对应文档并核对链接锚点：

| 变更范围 | 同步目标 |
|---|---|
| `cloud-functions/api/**`（接口/参数/action） | [docs/api.md](docs/api.md) |
| 环境变量 / 部署方式 / 登录流程 | [docs/deployment.md](docs/deployment.md) |
| 访客适配器 / 接入与迁移 | [docs/integration.md](docs/integration.md) |
| 定时清理 / 升级 / 锁与并发恢复 | [docs/maintenance.md](docs/maintenance.md)、[docs/blob-concurrency.md](docs/blob-concurrency.md) |
| 目录职责 / 开发与测试流程 | [docs/development.md](docs/development.md) |
| 影响首页功能概览或文档入口 | [README.md](README.md) |

---

## Git、CNB 部署与验证门禁

- **仓库与提交**：CNB（`origin`）为主仓库，GitHub 仅为 `main` 单向镜像，**禁止直接推送 GitHub 或强推覆盖**。提交遵循 `<type>(<scope>): <中文说明>`（如 `feat(dashboard): ...`、`fix(counter): ...`、`style(frontend): ...`、`docs: ...`、`test: ...`）。
- **CNB 手动部署按钮**：`.cnb/web_trigger.yml` 与 `.cnb.yml` 的 `main.web_trigger_deploy_makers` 独立于维护者推送流程；`scripts/deploy-makers.mjs` 须以无 shell 参数数组调用 CLI 并脱敏 Token，测试仅用假 CLI；修改两份 YAML 后使用 `cnb-pipeline` 校验。
- **提交前门禁**：必须通过 `npm test` 与 `npm run build`（无新增警告）；涉及 Makers 路由、定时或数据库迁移打包变更时补充验证 `npm run build:makers`。
