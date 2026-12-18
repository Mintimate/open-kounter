# 开发指南

[返回首页](../README.md) · [API 参考](api.md) · [维护与升级](maintenance.md)

## 主仓库与镜像

开发和 PR 以 [CNB 主仓库](https://cnb.cool/Mintimate/tool-forge/open-kounter) 为准，[GitHub](https://github.com/Mintimate/open-kounter) 是单向同步的 `main` 分支镜像。维护者本地的 `origin` 应指向 CNB，`main` 跟踪 `origin/main`；GitHub 可保留为 `github` remote 供读取对比。

CNB 的 `main` 推送会触发 GitHub 镜像同步与生产部署。分支只同步 `main`，不执行强推；若两端分叉，同步应失败并人工整合，避免覆盖 GitHub 独有提交。请勿直接向 GitHub 推送或配置反向同步。[CNB 手动部署按钮](deployment.md#cnb-按钮部署) 使用独立事件。

## CNB 镜像发布

### 容器镜像

推送 Git Tag 到 CNB 后，[Tag 流水线](../.cnb.yml)先执行 `npm ci && npm test`，通过后调用 [publish-image.mjs](../scripts/publish-image.mjs)，用 Buildx 一次发布 Linux AMD64 和 ARM64 镜像。流水线使用 CNB Docker 服务提供的当前仓库凭据，Fork 的镜像写入 Fork 自己的制品库。普通分支推送不会发布容器镜像。

| Git Tag 示例 | 生成的镜像标签 |
|---|---|
| `v1.2.3` 或 `1.2.3` | 原标签及 `latest` |
| `v1.2.3-rc.1`、`nightly` 或 CNB 标为预发布的版本 | 仅原标签 |
| `latest` 或含斜杠等不符合 Docker 标签规则的名称 | 发布前报错，不改写标签 |

`latest` 由最近一次成功发布的正式版更新，补发旧正式版也会更新它。首次发布后可运行 `docker buildx imagetools inspect docker.cnb.cool/mintimate/tool-forge/open-kounter:latest` 检查平台清单。构建阶段在构建机原生架构上运行，跨平台复用前端产物与纯 JS 生产依赖。若加入原生扩展，需要改为按目标架构安装。

CNB 参考文档包括[触发规则](https://docs.cnb.cool/zh/build/trigger-rule.html)、[内置变量](https://docs.cnb.cool/zh/build/build-in-env.html)、[构建服务](https://docs.cnb.cool/zh/build/grammar.html#service-docker)和 [Docker 制品库](https://docs.cnb.cool/zh/artifact/docker.html)。

### 同步发布 Release

先推送 `main` 到 CNB 并等待 GitHub 镜像同步成功，再从该分支的提交创建带注释的标签，例如 `git tag -a v1.2.3 -m "本次更新说明"`，然后执行 `git push origin v1.2.3`。无需向 GitHub 推送。

镜像推送成功后，[发布脚本](../scripts/publish-release.mjs) 使用流水线内置的 `CNB_TOKEN`（需要 `repo-code:rw`）创建 CNB Release。已有公开版本保留原文和预发布状态。新版本按上表区分正式版和预发布版，说明优先采用 Release 描述、标签注释、提交标题中的首个可用值，并附上固定版本的镜像拉取命令。

仅主仓库的 GitHub 同步步骤复用 `SyncToGitHub.yml` 中的 `GIT_ACCESS_TOKEN`，需要目标仓库的 Contents 读写权限。脚本将 CNB 的标题、正文和预发布状态同步到 GitHub，缺少标签时由 GitHub Release API 在同一提交上创建。发布物为 CNB 容器镜像，不另传二进制附件。

若 GitHub 的 `main` 尚未包含该提交，等待镜像同步后重跑失败步骤。若同名标签指向其他提交，流水线会停止，请核对两端标签。重跑同步会按 CNB 内容更新已有 GitHub Release，内容一致时跳过。重跑整条流水线也会重新发布镜像，注意旧正式版对 `latest` 的影响。

## 目录与职责

完整目录和编码规范见 [AGENTS.md](../AGENTS.md)。以下是常用入口：

| 路径 | 职责 |
|---|---|
| [.cnb.yml](../.cnb.yml) / [.cnb/web_trigger.yml](../.cnb/web_trigger.yml) | CNB 推送同步、自动部署和手动部署按钮 |
| [client/adapter.js](../client/adapter.js) | 兼容 LeanCloud 的访客计数适配器 |
| [server/](../server/) | Docker 的 Node HTTP 服务、静态资源和定时清理，驱动依赖由独立锁文件管理 |
| [server/sql/](../server/sql/) | MySQL / PostgreSQL 共用的建表和事务实现，通过 `SQL_DATABASE` 注入现有存储层，独立于 Makers 迁移 |
| [scripts/export-makers.mjs](../scripts/export-makers.mjs) | 从 Makers 数据库只读导出统计和规则 |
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

## Docker 集成测试

用户部署只需一份独立模板。开发时在仓库根目录叠加 [compose.build.yaml](../compose.build.yaml)，移除远端镜像名并从工作树构建。以下命令使用独立项目名与测试端口。

```sh
APP_PORT=18080 docker compose -p kounter-dev -f compose.yml -f compose.build.yaml up -d --build --wait
```

准备 Docker Compose v2、OpenSSL 和 POSIX shell，在仓库根目录运行 `npm run test:docker`。脚本在随机项目中分别启动 MySQL 8.4 和 PostgreSQL 17，构建应用镜像，使用真实驱动和本地 HTTP 服务测试并发递增、回滚、跨连接一致性、Passkey 签名及清理。结束后移除测试项目的容器和数据卷。无需提供真实凭证。

本机直接调试可在根目录执行 `npm ci`、`npm ci --prefix server` 和 `npm run build -- --mode selfhost`，按[自托管配置](deployment.md#自托管配置)提供可从宿主机直连的数据库参数，通过环境变量注入后执行 `node server/index.js`。Node 服务监听 8080 端口，`APP_PORT` 仅控制 Compose 的宿主机映射。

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
