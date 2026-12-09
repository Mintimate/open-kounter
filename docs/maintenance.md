# 维护、定时清理与版本升级

本文档说明过期 Passkey Challenge 的清理机制、历史快照导入与破坏性版本升级注意事项。

## 过期 Passkey Challenge 回收

每次发起 Passkey 注册或认证都会在 `open_kounter_ephemeral_tokens` 表中写入独立 Challenge，并在流程中断、取消或离开页面时由前端尽力清理。对于网络断开等未能及时回收的残留记录，系统提供手动清理与 Makers 原生定时清理两种方式。

### 后台手动清理

管理员可在后台「系统设置与维护 → 临时凭证清理」卡片中查看上次自动/手动清理时间与回收条数，或一键触发分批清理；也可携带管理员 Bearer Token 调用 `POST /api/maintenance/challenges`（传入 `{ "action": "status" }` 只读查询状态，传 `{}` 触发清理，详见 [API：回收过期 Challenge](api.md#回收过期-challenge)）。PostgreSQL 存储层对关系表分批加行锁，每批最多处理 100 条，并将本次执行结果与来源（`scheduled` / `manual`）持久化至 `open_kounter_system_config`。清理仅删除已过期满 60 秒的未消费原始 Challenge，不会删除一次性消费回执、Passkey 凭证或用户数据。

### Makers 原生定时任务

- [edgeone.json](../edgeone.json) 声明了默认定时计划：`passkey-challenge-cleanup`（`0 3 * * *`，时区 `Asia/Shanghai`，调用 `POST /api/maintenance/challenges`）。
- 如需启用定时清理，在构建与运行环境中配置同一个至少 32 字符的随机环境变量 `OPEN_KOUNTER_CLEANUP_SECRET`。
- `npm run build:makers` 会通过 `scripts/build-makers-manifest.mjs` 从该密钥派生单用途 `cleanupToken`，写入仅用于部署上传的私有清单 `.edgeone/routes.json`（权限 `0600`），不会写入 `edgeone.json` 或 `dist/` 静态产物。
- 定时调用只会处理 `cleanupToken` 校验通过的请求，单次仅执行一批并输出脱敏统计日志；若 `OPEN_KOUNTER_CLEANUP_SECRET` 未配置则自动停用定时任务，配置但长度不足 32 字符时构建直接失败。
- 更换 `OPEN_KOUNTER_CLEANUP_SECRET` 后需要重新执行构建部署，确保私有清单中的派生凭证同步更新。

## 升级与数据恢复说明

### 破坏性版本（纯 PostgreSQL 基线）

当前版本已移除 OIDC 登录、EdgeOne Blob 双存储兼容与旧版 KV 迁移链路，统一以 Makers PostgreSQL 作为唯一数据源，并将 `db/migrations/` 整合为干净的 `001`~`006` 全新初始基线。

- **从旧版 Blob 或旧版 PostgreSQL 升级**：
  1. 升级前在旧版后台执行「导出 JSON」保存完整备份（包含计数器、近 30 天按日趋势与域名白名单）。
  2. 若之前已运行过旧版 `001`~`009` 迁移，请清空或重建目标 PostgreSQL 数据库（删除原有 `open_kounter_*` 表与函数），再部署新版以自动执行全新的 `001`~`006` 基线迁移。
  3. 部署完成后初始化管理员 Token，在后台「数据备份与报表导出 → 导入 JSON」恢复备份数据，并重新绑定 Passkey 设备。

### 历史 Blob 统计快照导入

从旧版 Blob 控制台下载的 `system/counters.json`（版本 `2.1`）仍可直接在管理后台选择「导入 JSON」。确认后，后台用其中的 `items` 和可选的 `daily` 替换当前数据库中的所有计数器和按日统计；原始快照不含域名白名单，导入会保留目标站点的白名单。

本地开发与回归测试命令见 [开发与验证](development.md)。
