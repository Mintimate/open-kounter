# 维护与升级

[返回首页](../README.md) · [部署与配置](deployment.md) · [API 文档](api.md) · [开发与验证](development.md)

## 为什么从 KV 切换到 Blob

早期版本使用 EdgeOne Pages KV 存储计数、配置与认证信息。由于 KV 全球节点采用最终一致同步，刚写入的计数在后台列表或随后的读取中可能短暂不可见，域名白名单、Token 与 Passkey 状态也会出现跨节点延迟。

当前默认使用 `@edgeone/pages-blob`，核心读路径启用 `strong` 强一致模式，绕过边缘缓存直接读取最新数据。需要注意：强一致读并不等于原子递增，并发写入仍依赖分布式锁互斥；锁等待超时会返回失败，函数异常中断也可能留下遗留锁（不会自动抢占）。完整的并发边界与恢复流程见 [Blob 并发与恢复设计](blob-concurrency.md)。

## 从 Blob 迁入 PostgreSQL

`OPEN_KOUNTER_STORAGE` 同时决定构建是否打包数据库迁移，以及云函数使用的读写目标。更改该变量不会搬运已有数据。要保留已有数据，先确认目标数据库已经成功部署[正式迁移文件](../db/migrations/)，再使用专用接口转移。迁移包含计数、日桶、管理员配置、白名单、OIDC 身份、Passkey 用户与设备凭证，以及有效短期凭据和消费状态。后台「导出 JSON」只覆盖计数、趋势和白名单。

1. 确认绑定目标数据库，记录源项目和 Blob Store 名称，并确认目标中的现有数据可以被完整替换。在受控的维护环境设置至少 32 字符的随机 `OPEN_KOUNTER_MIGRATION_KEY` 以及 `OPEN_KOUNTER_STORAGE_MAINTENANCE=1`。维护窗口须覆盖所有向源或目标写入的部署，等待在途请求完成。
2. 使用专用密钥请求 `POST /api/maintenance/storage`，先提交 `{"action":"plan"}`，复核两侧数量与指纹，再用同一次计划给出的 `expectedSource`、`expectedDestination` 提交 `apply`。目标写入在单个数据库事务中执行。若源或目标已变化，重新核对计划；若响应中断，先执行 `verify` 检查结果。[请求字段](api.md#全库迁移接口)
3. `verify` 成功后，将正常部署的构建和运行环境均切换为 `OPEN_KOUNTER_STORAGE=postgresql`，解除维护状态并移除迁移密钥，重新部署。回读计数、白名单和身份绑定，并用原有登录方式验收。

源 Blob 数据会保留。PostgreSQL 尚未接收新写入时，可切回已核对的原 Blob Store。接收新计数、登录或凭据更新后，旧 Blob 副本不能代表当前状态；回退前须冻结写入，并先恢复和核对包含这些变更的完整快照。

## Challenge 清理

前端在 Passkey 流程取消或失败时会尽力清理当次生成的 Challenge，但遇到断网、浏览器强退或响应未到达时，仍可能遗留过期的原始文档。

管理员可在后台「系统设置与维护 → Challenge 存储维护」卡片中一键触发分批清理，或携带管理员 Bearer Token 调用 `POST /api/maintenance/challenges`（参数与返回字段见 [API：回收过期 Challenge](api.md#回收过期-challenge)）。Blob 模式按游标扫描，PostgreSQL 模式对关系表分批加行锁。清理仅删除已过期满 60 秒的原始 Challenge，不会删除一次性消费回执、Passkey 凭证、用户数据或其他业务锁。

## 原生定时清理

[`edgeone.json`](../edgeone.json) 已声明定时任务 `passkey-challenge-cleanup`：每天北京时间 **03:00**（`Asia/Shanghai`）自动调用一次 `POST /api/maintenance/challenges` 执行单批回收。若返回 `hasMore: true`，剩余条目会由次日任务继续扫描，也可随时在后台手动补跑。

启用方式：

1. **配置环境变量**：在 Makers 项目的目标部署环境中设置至少 32 字符的随机密钥 `OPEN_KOUNTER_CLEANUP_SECRET`（建议仅在生产环境配置，且构建阶段与函数运行时必须保持一致）。
2. **使用 Makers 构建脚本部署**：运行 `npm run build:makers` 构建并部署。脚本会派生仅限清理接口使用的 HMAC 凭证，写入权限为 `0600` 且被 Git 忽略的私有 `.edgeone/routes.json`，不会泄露到 `edgeone.json`、前端构建产物或日志中。
3. **核对运行日志**：在 Makers 控制台查看定时任务执行记录。鉴权通过的定时运行会输出结构化日志 `passkey_challenge_cleanup`（不含任何密钥或请求体明文），可根据 `failed` 与 `hasMore` 判断是否需要手动介入。

安全注意事项：

- **密钥轮换与校验**：定时任务采用静态 JSON payload，轮换 `OPEN_KOUNTER_CLEANUP_SECRET` 后必须重新执行 `build:makers` 并部署以同步凭证。未配置密钥时构建产物不会注册定时任务（仅保留手动清理）；配置了非空但不足 32 字符的密钥会直接阻断构建。
- **禁止公开私有产物**：切勿将 `.edgeone/routes.json` 作为公开静态资源上传或共享。若手动上传预构建的 `.edgeone` 目录，请确保其刚由当前目标环境的密钥生成。详见 [定时配置](https://pages.edgeone.ai/zh/document/edgeone-json#schedules) 与 [构建输出规范](https://pages.edgeone.ai/zh/document/building-output-configuration)。

## 升级注意事项

升级前建议先在后台导出计数器与域名配置备份。Blob 模式沿用 `system/counters.json` 的 `2.1` 数据结构，已有 Blob 计数无需格式迁移。

- **条件创建冲突排障**：若写入计数或系统状态时返回失败，且报错提示条件创建冲突（对象已存在），说明连续两次强一致读取均未命中（返回 `404`），但存储层拦截了随后可能覆盖已有文档的创建请求。请先核对当前部署绑定的项目与 Blob Store 名称；若确认文档确已丢失或损坏，可通过后台「数据备份与恢复」执行全量导入（`import_all`）恢复。原理详见 [首次写入与瞬态 404 防护](blob-concurrency.md#首次写入与瞬态-404-防护)。
- **Passkey 兼容**：旧版凭证会在首次验签成功后自动升级为 COSE 公钥格式；若旧凭证无法解析，使用管理员 Token 登录后重新绑定即可。平台内部请求域名与公开访问域名不一致时，请显式配置 `PASSKEY_ORIGIN`。
- **OIDC 绑定方式**：OIDC Provider 必须支持 PKCE S256。绑定入口已改为带 Bearer 鉴权的 `POST` 请求，不再接受旧版 URL 拼接 `?mode=bind&token=...` 的调用方式（前端后台已同步适配）。
- **在途会话失效**：升级瞬间正在进行中的旧版 Challenge、OIDC Session 及未验签临时管理 Token 会被拒绝，刷新页面重新发起即可。
- **Challenge 回收混部提示**：新版多流程 Challenge 互不覆盖；若新旧版本实例同时在线，旧实例仍可能按历史 `currentChallengeId` 误删并行流程，升级时请确保全量切换。
- **数据导入与参数校验**：设置计数与导入备份统一要求非负安全整数，不再截断“数字+杂字符”的混合字符串；单次批量递增/删除上限为 100 项。历史备份中若含有非法数值或域名格式，需修正后再导入。
- **遗留锁处理**：遇到锁超时需恢复时，务必先暂停写流量并确认所有在途请求已结束，再按 [遗留锁恢复步骤](blob-concurrency.md#遗留锁恢复) 定向清理。

旧版 KV 迁入流程见 [旧版 KV 迁移](deployment.md#旧版-kv-迁移)，本地开发与回归测试命令见 [开发与验证](development.md)。
