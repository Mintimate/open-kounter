# 维护、定时清理与版本升级

本文档说明过期 Passkey Challenge 的清理机制、历史快照导入与破坏性版本升级注意事项。

## 迁移到 Docker

1. 按[部署说明](deployment.md#docker-自托管)准备独立的目标实例和空库，保留旧实例。最终导出前暂停旧端写入，避免两边同时计数。
2. 在原后台「系统设置与维护 → 数据备份与报表导出」导出 JSON。若 Makers 函数不可用但数据库 Data API 仍可达，可使用下面的只读工具。
3. 在新实例首次设置管理员 Token 或使用预设 Token 登录，在后台导入 JSON。导入会**覆盖**目标库中的计数和日统计。备份中提供的白名单和忽略路径一并替换，未提供的规则保留。自托管版将这些变更放在同一事务中。
4. 核对计数器总数、站点 PV / UV、日趋势、域名和忽略规则。确认目标公开域名和 Passkey Origin 后重新绑定通行密钥，再切换流量。若域名变化，同步修改[网站接入地址](integration.md#接入方式)。切换后旧库不再接收写入，回退前需核对新增计数。

JSON 只迁移统计与规则，不含管理员 Token、Passkey 或临时凭据。完整灾备还需妥善保存配置文件并对数据库做独立备份。恢复内置数据库的原始卷时，请同时恢复配套的密码卷（PostgreSQL 为 `postgres-access`，MySQL 为 `mysql-access` 和 `mysql-admin`）。仅有旧数据卷时不要重置密码卷。请勿使用 `docker compose down -v` 停止生产服务，该选项会删除数据卷。

### Makers 数据库只读导出

适用于当前 Makers PostgreSQL 版本。在受信任的主机上用 Node.js 22 运行。将源库的 `MY_PG_URL` 和 `MY_PG_SECRET_KEY` 写入权限为 `0600` 的私有文件 `.env.makers-export`，不要把密钥放进命令参数、前端或版本库。

```sh
node --env-file=.env.makers-export scripts/export-makers.mjs
```

脚本只调用 `get_state` 与 `snapshot`，在当前目录新建 `open-kounter-backup-<时间戳>.json`，不覆盖已有文件。仅在脚本成功退出后使用此文件。若数据库也不可用，优先从已有备份恢复。迁移后撤去临时导出环境中的密钥。

## 过期 Passkey Challenge 回收

每次发起 Passkey 注册或认证都会在临时凭据表中（Makers 为 `open_kounter_ephemeral_tokens`，Docker 为 `ok_tokens`）写入独立 Challenge，并在流程中断、取消或离开页面时由前端尽力清理。对于网络断开等未能及时回收的残留记录，可手动或定时清理。

### 后台手动清理

管理员可在后台「系统设置与维护 → 临时凭证清理」卡片中查看上次自动/手动清理时间与回收条数，或一键触发分批清理；也可携带管理员 Bearer Token 调用 `POST /api/maintenance/challenges`（传入 `{ "action": "status" }` 只读查询状态，传 `{}` 触发清理，详见 [API：回收过期 Challenge](api.md#回收过期-challenge)）。存储层对关系表分批加行锁，每批最多处理 100 条，并将本次执行结果与来源（`scheduled` / `manual`）持久化至配置表。清理仅删除已过期满 60 秒的未消费原始 Challenge，不会删除一次性消费回执、Passkey 凭证或用户数据。

### Docker 定时清理

配置 `OPEN_KOUNTER_CLEANUP_SECRET` 后，Node 进程在北京时间每天 03:00 调用相同的清理逻辑。服务停机期间不会补跑，可在后台手动清理。多副本部署建议只在一个副本启用调度。

### Makers 原生定时任务

- [edgeone.json](../edgeone.json) 声明了默认定时计划：`passkey-challenge-cleanup`（`0 3 * * *`，时区 `Asia/Shanghai`，调用 `POST /api/maintenance/challenges`）。
- 如需启用定时清理，在构建与运行环境中配置同一个至少 32 字符的随机环境变量 `OPEN_KOUNTER_CLEANUP_SECRET`。
- `npm run build:makers` 会通过 `scripts/build-makers-manifest.mjs` 从该密钥派生单用途 `cleanupToken`，写入仅用于部署上传的私有清单 `.edgeone/routes.json`（权限 `0600`），不会写入 `edgeone.json` 或 `dist/` 静态产物。
- 定时调用只会处理 `cleanupToken` 校验通过的请求，单次仅执行一批并输出脱敏统计日志；若 `OPEN_KOUNTER_CLEANUP_SECRET` 未配置则自动停用定时任务，配置但长度不足 32 字符时构建直接失败。
- 更换 `OPEN_KOUNTER_CLEANUP_SECRET` 后需要重新执行构建部署，确保私有清单中的派生凭证同步更新。

## 升级与数据恢复说明

### 破坏性版本（纯 PostgreSQL 基线）

Makers 版已移除 OIDC 登录、EdgeOne Blob 双存储兼容与旧版 KV 迁移链路，统一以 Makers PostgreSQL 作为唯一数据源，并将 `db/migrations/` 整合为干净的 `001`~`006` 全新初始基线。

- **从旧版 Blob 或旧版 PostgreSQL 升级**：
  1. 升级前在旧版后台执行「导出 JSON」保存完整备份（包含计数器、近 30 天按日趋势与域名白名单）。
  2. 若之前已运行过旧版 `001`~`009` 迁移，请清空或重建目标 PostgreSQL 数据库（删除原有 `open_kounter_*` 表与函数），再部署新版以自动执行全新的 `001`~`006` 基线迁移。
  3. 部署完成后初始化管理员 Token，在后台「数据备份与报表导出 → 导入 JSON」恢复备份数据，并重新绑定 Passkey 设备。

### 历史 Blob 统计快照导入

从旧版 Blob 控制台下载的 `system/counters.json`（版本 `2.1`）仍可直接在管理后台选择「导入 JSON」。确认后，后台用其中的 `items` 和可选的 `daily` 替换当前数据库中的所有计数器和按日统计；原始快照不含域名白名单，导入会保留目标站点的白名单。

本地开发与回归测试命令见 [开发与验证](development.md)。
