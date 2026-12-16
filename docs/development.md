# 开发指南

[返回首页](../README.md) · [API 参考](api.md) · [维护与升级](maintenance.md)

## 主仓库与镜像

开发和 PR 以 [CNB 主仓库](https://cnb.cool/Mintimate/tool-forge/open-kounter) 为准，[GitHub](https://github.com/Mintimate/open-kounter) 是单向同步的 `main` 分支镜像。维护者本地的 `origin` 应指向 CNB，`main` 跟踪 `origin/main`；GitHub 可保留为 `github` remote 供读取对比。

CNB 的 `main` 推送会触发 GitHub 镜像同步与生产部署。镜像只同步 `main`，不执行强推；若两端分叉，同步应失败并人工整合，避免覆盖 GitHub 独有提交。请勿直接向 GitHub 推送或配置反向同步。[CNB 手动部署按钮](deployment.md#cnb-按钮部署) 使用独立事件。

## 目录与职责

完整目录和编码规范见 [AGENTS.md](../AGENTS.md)。以下是常用入口：

| 路径 | 职责 |
|---|---|
| [.cnb.yml](../.cnb.yml) / [.cnb/web_trigger.yml](../.cnb/web_trigger.yml) | CNB 推送同步、自动部署和手动部署按钮 |
| [client/adapter.js](../client/adapter.js) | 兼容 LeanCloud 的访客计数适配器 |
| [cloud-functions/api/](../cloud-functions/api/) | 认证、计数、Passkey、初始化与定时清理 API |
| [cloud-functions/api/_postgresRpc.js](../cloud-functions/api/_postgresRpc.js) | PostgreSQL Data API HTTPS RPC 客户端 |
| [cloud-functions/api/_counterStore.js](../cloud-functions/api/_counterStore.js) / [cloud-functions/api/_authStore.js](../cloud-functions/api/_authStore.js) | 计数与认证存储适配层 |
| [db/migrations/](../db/migrations/) | PostgreSQL 的表、约束、RLS、权限和事务函数（`001`~`006` 基线），按文件名顺序部署 |
| [src/App.vue](../src/App.vue) / [src/views/](../src/views/) | 登录态、主题状态和页面入口 |
| [src/components/](../src/components/) | 登录、仪表盘业务卡片及公共组件 |
| [src/utils/](../src/utils/) | 请求取消、超时、乱序保护、Base64URL 与 Passkey 流程 |
| [src/style.css](../src/style.css) / [tailwind.config.js](../tailwind.config.js) | 公共样式与设计 Token |
| [tests/](../tests/) | 认证、存储、前端请求及部署脚本回归 |
| [scripts/build-makers-manifest.mjs](../scripts/build-makers-manifest.mjs) | 生成私有函数路由、定时任务配置并打包待执行 PostgreSQL 迁移 |
| [scripts/deploy-makers.mjs](../scripts/deploy-makers.mjs) | CNB 部署参数校验、Token 脱敏与 CLI 调用 |
| [scripts/verify-makers.mjs](../scripts/verify-makers.mjs) | [首次部署验证](deployment.md#首次部署验证)，只读检查首页、管理员配置、Passkey 与计数接口 |
| [edgeone.json](../edgeone.json) / [vite.config.js](../vite.config.js) / [package.json](../package.json) | 平台、前端构建配置与项目依赖 |
| [other/](../other/) | README 界面截图 |

## 本地验证

```bash
npm ci
npm test
npm run build
npm run build:makers
```

回归测试使用内存 PostgreSQL RPC 模拟、本地生成的签名密钥和浏览器请求模拟，覆盖多设备 Passkey 注册/验证/重命名/解绑、管理员 Token 轮换、单次消费临时凭证、计数及白名单校验、按日趋势桶与目录分布、状态筛选与批量删除、CSV 导出防注入、JSON 备份导入、适配器请求合并与 UV 标记、登录故障处理及请求乱序，不连接线上存储。

原生调度回归验证专用凭证的用途隔离、无效请求无写入、私有 manifest 的路由与权限、密钥轮换以及静态产物不含凭证。`npm run build:makers` 核对 `db/migrations/` 文件名与 SHA-256，从绑定库读取已执行前缀并仅将待执行 SQL（附带版本登记语句）写入 `.edgeone/postgres/`；全部已执行时写入 `current.txt` 占位；离线构建缺少数据库绑定时会生成完整的首次安装产物（适用于空库）。

## PostgreSQL 集成测试

实际执行 SQL 可使用 [PostgreSQL 集成测试](../tests/integration/postgres.test.js)。准备本机 PostgreSQL 17，创建 `anon`、`authenticated`、`service_role` 三个测试角色，让测试用户能创建临时数据库。单独安装 `pg` 测试驱动，不变更应用依赖。按本机配置设置 `PGUSER` 和 `PGPORT` 后运行：

```bash
pg_test_deps=$(mktemp -d)
npm install --prefix "$pg_test_deps" pg
PGHOST=127.0.0.1 OPEN_KOUNTER_TEST_PG=1 NODE_PATH="$pg_test_deps/node_modules" \
  node --test tests/integration/postgres.test.js
```

## 文档维护

README 保留项目介绍、快速开始和文档导航；部署、API、维护及开发细节放在对应的 `docs/` 文档中。修改接口、环境变量或目录结构时，按 [文档同步规范](../AGENTS.md#文档同步规范) 更新对应页面，并检查跨文档链接。
