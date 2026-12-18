# 部署与配置

[返回首页](../README.md) · [网站接入](integration.md) · [API 文档](api.md) · [维护与升级](maintenance.md)

新建实例可以直接复制[给 Agent 的部署提示词](#用-agent-部署)，也可以手动选择以下入口。

| 方式 | 操作入口 |
|---|---|
| [Docker 自托管](#docker-自托管) | 内置或外置 PostgreSQL、MySQL |
| [Git Clone + CLI](#git-clone--cli) | 将仓库克隆到本地，通过 EdgeOne CLI 登录、构建和部署 |
| [CNB Fork 后点击部署按钮](#cnb-按钮部署) | 在 CNB 上 Fork 仓库，在自己的仓库中填写 Token 与项目名并启动流水线 |
| [EdgeOne Makers 一键部署按钮](#edgeone-makers-按钮部署) | 点击部署按钮，在 Makers 控制台导入 GitHub 仓库并部署 |

Makers 的三种部署方式都使用绑定的 PostgreSQL。建议在首次绑定数据库前[预设管理员 Token](#初始化与登录)，再按[绑定与重新部署步骤](#postgresql-存储)完成建表。

> **已有 Blob 实例请在部署前备份。** 本次升级移除了 Blob 存储支持。可从旧版 Open Kounter 后台导出 JSON，也可从 EdgeOne（EO）控制台下载 Blob 统计快照。若生产环境跟随 `main` 自动部署，请在新版触发部署前保存文件。[从 Blob 版升级](#从-blob-版升级)

## Docker 自托管

准备 Docker Compose v2。在空目录创建 **一个** `compose.yml`，按下表选择一份完整模板。所有模板都从 CNB 拉取 Linux AMD64 / ARM64 镜像，不依赖仓库中的其他文件。

| 选择 | 复制为 `compose.yml` | 运行的服务 |
|---|---|---|
| 内置 PostgreSQL 17（默认） | [compose.yml](../compose.yml)，可原样使用 | 应用和 PostgreSQL |
| 内置 MySQL 8.4 | [compose.mysql.yml](../compose.mysql.yml)，可原样使用 | 应用和 MySQL |
| 外置 PostgreSQL | [compose.external.yml](../compose.external.yml)，填写 PostgreSQL 连接参数 | 仅应用 |
| 外置 MySQL 8.0.17+ | [compose.external.yml](../compose.external.yml)，填写 MySQL 连接参数 | 仅应用 |

在该目录执行以下命令。

```sh
docker compose up -d
```

首次启动需要拉取镜像和建表。用 `docker compose ps` 查看健康状态。打开 [http://localhost:8080](http://localhost:8080)，在初始化页面设置并保存管理员 Token。若预设了 `ADMIN_TOKEN` 则直接登录。首次启动无需创建 `.env`，也无需手动执行 SQL。

### 外置数据库

外置 PostgreSQL 和 MySQL 共用 [compose.external.yml](../compose.external.yml)。在 `services.app.environment` 中选择对应的连接配置，填写实际地址、端口、库名、账号和密码。若从默认模板改为外置库，请将 `DB_TYPE` 这一行到文件末尾全部替换为以下任一片段，保持缩进。

**PostgreSQL**

```yaml
      DB_TYPE: postgres
      DB_HOST: postgres.example.com
      DB_PORT: "5432"
      DB_NAME: open_kounter
      DB_USER: kounter
      DB_PASSWORD: ""  # 填写实际密码
      DB_TLS: "true"
```

**MySQL**

```yaml
      DB_TYPE: mysql
      DB_HOST: mysql.example.com
      DB_PORT: "3306"
      DB_NAME: open_kounter
      DB_USER: kounter
      DB_PASSWORD: ""  # 填写实际密码
      DB_TLS: "true"
```

- 使用容器能访问的地址，容器中的 `localhost` 指向应用容器自身。确认数据库允许应用主机连接。示例启用 TLS 并验证服务器证书。使用不支持 TLS 的本机隔离网络时可显式设为 `"false"`。
- 使用专用空库，授予应用账号建表、建索引和读写权限。PostgreSQL 还需 public schema 的 USAGE 和 CREATE。应用启动后自动维护 `ok_*` 表。Makers HTTPS Data API URL 不能作为 PostgreSQL 主机名，已有数据按[迁移说明](maintenance.md#迁移到-docker)转移。
- MySQL 使用 InnoDB 和 utf8mb4。建表依赖 [MySQL 8.0.17 引入的 `utf8mb4_0900_bin`](https://dev.mysql.com/doc/relnotes/mysql/8.0/en/news-8-0-17.html) 排序规则，已在 MySQL 8.0.46 和 8.4 上验证。
- 配置文件中的密码若含 `$`，请用 `$$` 表示字面量。妥善保管含凭据的文件，勿提交到版本库或分享完整的 `docker compose config` 输出。

### 自托管配置

默认镜像为 `docker.cnb.cool/mintimate/tool-forge/open-kounter:latest`，首次正式版 Tag 成功发布后可用。生产环境可将 `image` 改成带已发布版本标签的完整地址。使用 Fork 时改为其 CNB 制品路径。以下设置均可直接在 `compose.yml` 中修改。

| 设置 | 说明 |
|---|---|
| `ports` | 默认 `127.0.0.1:8080:8080`，仅监听宿主机回环地址。要更换端口，修改中间的 8080 并相应调整 Origin |
| `ADMIN_TOKEN` | 可选。留空时首次通过网页初始化，已初始化的实例使用数据库中的 Token。预设值优先于数据库值 |
| `PASSKEY_ORIGIN` | 默认 `http://localhost:8080`。使用自有域名时改为实际 HTTPS Origin，例如 `https://counter.example.com`，不含路径 |
| `PASSKEY_RP_ID`、`PASSKEY_RP_NAME` | 可在应用环境中添加，默认使用 Origin 主机名和 Open Kounter |
| `OPEN_KOUNTER_CLEANUP_SECRET` | 可选，设置至少 32 字符的随机密钥以启用[每日清理](maintenance.md#docker-定时清理)。留空时仍可手动清理 |
| `DB_PASSWORD_FILE` | 内置库自动生成密码，应用以只读方式挂载普通账号的密码卷。不可与 `DB_PASSWORD` 同时设置 |

**开放公网之前**，先在本机完成管理员初始化或预设管理员 Token。通过 HTTPS 反向代理将请求转发至应用端口，保留请求路径和 Authorization，关闭动态计数与认证接口的缓存。通过 `curl -fsS http://127.0.0.1:8080/healthz` 检查应用和数据库，成功返回 HTTP 200 和空正文。

升级前先备份，保留部署目录名、配置和所有命名卷。在原目录执行以下命令。若固定了版本，先更新 `image`。

```sh
docker compose pull app
docker compose up -d
```

切换数据库需要单独[迁移统计](maintenance.md#迁移到-docker)。只更换模板不会复制旧数据。

## 用 Agent 部署

在空目录里打开 Codex、WorkBuddy 等支持终端和浏览器操作的 Agent，复制下面整段话。准备好 GitHub、腾讯云账号和一个密码管理器。此流程适用于**全新实例**，已有数据请先看[升级与备份](maintenance.md#升级与数据恢复说明)。

```text
请直接帮我把开源 PV/UV 计数器 Open Kounter 全新部署到腾讯云 EdgeOne Makers，并验证服务可用。

项目：https://github.com/Mintimate/open-kounter
部署指南：https://github.com/Mintimate/open-kounter/blob/main/docs/deployment.md
官方 Skills：https://github.com/TencentEdgeOne/edgeone-makers-tools
PostgreSQL：https://makers.edgeone.link/document/postgresql-quick-start

1. 先读部署指南和 edgeone.json。使用官方 Makers Skills 和 EdgeOne CLI，缺少时先安装。
   协助我登录腾讯云和 GitHub，确认目标工作空间。
2. Fork 到我的 GitHub 账号，在 Makers 用「导入 Git 仓库」选择我的 Fork。
   开启 main 分支生产环境自动部署，加速区域选全球（含中国大陆）。
   不要用 CLI 直接上传或覆盖已有项目。
3. 从仓库根目录构建，使用 Vite、Node.js 22、npm run build:makers，输出目录 dist。
4. 绑定数据库前，用我的密码管理器生成并保存随机 ADMIN_TOKEN，安全填入生产环境变量。
   无法安全填充时，让我自行生成、保存并在控制台填写。首次登录和绑定 Passkey 留给我。
5. 在同一工作空间新建专用 Makers PostgreSQL 空库，优先广州。
   绑定到该项目的生产环境，变量前缀保留 MY_PG。若需申请内测，引导我申请，通过后继续。
6. 重新部署同一项目，确认迁移和部署成功。让仓库自带的 SQL 自动创建表和 RPC。
   不要手动执行示例 SQL，也不用开通 Blob。
7. 打开登录页，在本地克隆的 Fork 中按部署指南运行 node scripts/verify-makers.mjs。
   只读检查管理员状态、Passkey 和计数查询，接口都要返回 code=0。
   不要调用 /api/init 或写入测试计数。

优先用免费资源。付费或更换地域前先征得我同意。密钥不得出现在聊天、日志、前端或 Git 中。
遇到问题请先自行排查。需要授权、人工验证或工具无法操作控制台时，告诉我具体点击位置，完成后继续。

完成后给我 Fork 和项目控制台链接、站点地址及逐项验证结果。
若只有临时签名链接，告诉我在哪里打开。说明如何安全取用管理员 Token。
最后告诉我如何绑定自定义域名和填写 Hexo 的 server_url。
```

### 执行要点

- **登录和授权**。按[官方 Skills 说明](https://cloud.tencent.com/document/product/1552/129329)使用 `npx skills add TencentEdgeOne/edgeone-makers-tools` 安装缺少的技能。按其中的 CLI 指引检查版本，用 `PAGES_SOURCE=skills edgeone whoami --json` 核对登录状态。登录、GitHub 授权和内测申请由本人确认。若 Agent 无权操作控制台，只需本人接手对应步骤，完成后在同一对话中继续。
- **核对部署目标**。在 Makers [导入 Git 仓库](https://cloud.tencent.com/document/product/1552/127369)时仅授权目标 Fork。确认生产环境关联的是自己 Fork 的 `main`，并核对[构建配置](#构建配置)。上游更新需要先同步到 Fork 才能触发部署。[直接上传](https://cloud.tencent.com/document/product/1552/127371)创建的项目无法切换为 Git 集成，不要另跑 `edgeone makers deploy`。
- **保护凭证**。用密码管理器生成并保存高强度随机 `ADMIN_TOKEN`。只通过安全填充或本人输入设置生产环境变量。无需读取 CLI 凭证缓存、拉取整份环境变量或复制数据库密钥。若需要[定时清理](maintenance.md#makers-原生定时任务)，另设至少 32 字符的随机 `OPEN_KOUNTER_CLEANUP_SECRET`，构建和运行时使用同一值。省略该变量仍可手动清理。
- **绑定与恢复**。按[官方 PostgreSQL 快速开始](https://makers.edgeone.link/document/postgresql-quick-start)申请权限、建库，并按[本项目的步骤](#postgresql-存储)绑定和重新部署。恢复中断任务时先核对已有 Fork、项目、数据库绑定和部署记录，避免重复创建、覆盖密钥或重放 SQL。

### 首次部署验证

确认生产部署详情中的迁移成功，打开站点查看登录页。在新克隆的 Fork 根目录用 Node.js 22 运行以下命令，将示例替换为实际的公开 HTTPS 根地址。脚本无需安装依赖或提供管理员凭证。

```bash
node scripts/verify-makers.mjs https://counter.example.com
```

如果只有临时签名链接，可通过工具的安全环境变量通道向进程注入完整的 `EDGEONE_DEPLOY_URL`，然后运行不带参数的 `node scripts/verify-makers.mjs`。不要把签名写入命令历史。

无法安全注入或访问需要浏览器会话时，在控制台打开临时链接，通过浏览器网络面板核对登录页发出的两个状态请求，再在同一站点打开下表中的计数查询地址。未能验证的项目应标记为待确认。

| 检查项 | 预期结果 |
|---|---|
| `GET /` | 返回 Open Kounter 管理页 HTML |
| `POST /api/auth` | 发送 `{"action":"get_status"}`，`data.hasAdminToken` 和 `data.initialized` 都为 `true` |
| `POST /api/passkey` | 同样发送 `{"action":"get_status"}`，首次绑定设备前 `data.enabled` 为 `false`、`data.count` 为 `0` |
| `GET /api/counter?target=__open_kounter_probe__` | 返回同名 `data.target`，全新实例的 `data.time` 为 `0` |

三个 API 均须返回 HTTP 200、JSON 且 `code: 0`。脚本全部通过时输出 `"ok":true` 并以 0 退出。失败时按 `checks` 核对访问权限、生产环境变量和迁移记录。已绑定 Passkey 或未预设 `ADMIN_TOKEN` 的旧站不符合这组新站条件，请勿为通过检查重置数据。

首次登录由本人完成。长期接入网站请使用无需签名即可访问的 HTTPS 根地址作为 `server_url`，不要把临时链接写进网站配置。绑定自定义域名后再检查 [Passkey 配置](#passkey-配置)。

## Git Clone + CLI

本地准备 Git、Node.js 22 和 npm，无需先在 CNB 上 Fork：

```bash
git clone https://cnb.cool/Mintimate/tool-forge/open-kounter.git
cd open-kounter
npm ci
npm install -g edgeone@1.7.7
edgeone login
edgeone makers deploy -n open-kounter
```

`edgeone login` 会引导选择站点并在浏览器中登录自己的 Makers 账号。部署命令中的 `open-kounter` 是项目名，可以替换；项目不存在时自动创建，已有同名项目须为「直接上传」类型，并会更新其生产部署。

从仓库根目录执行部署命令，CLI 会按 [构建配置](#构建配置) 自动构建前端、Cloud Functions 和 Edge Functions，无需另行运行构建或单独上传 `dist`。部署完成后打开 CLI 返回的访问地址，保留完整查询参数。命令与登录说明见 [EdgeOne CLI 官方文档](https://pages.edgeone.ai/document/edgeone-cli)。

## CNB 按钮部署

> **前置步骤：在 CNB 平台上 Fork 本仓库。** 部署按钮位于你 Fork 后的 CNB 仓库中；仅在 GitHub 上 Fork 不会出现 CNB 的部署按钮。

1. 登录 CNB，打开 [Open Kounter 的 CNB 仓库](https://cnb.cool/Mintimate/tool-forge/open-kounter)，点击 **Fork**，创建自己的 CNB 仓库副本。
2. 进入**自己 Fork 后的 CNB 仓库**，打开「代码」→ `main` 分支页面，找到并点击 **部署到 EdgeOne Makers**。触发按钮需要该仓库的写权限。
3. 填写自己的 **EdgeOne Makers Token**（在 Makers 控制台的 [API Token](https://pages.edgeone.ai/document/api-token) 页面创建）和 **EdgeOne Makers 项目名**；项目名默认 `open-kounter`，可修改。
4. 确认后，CNB 使用 Node.js 22 安装依赖及固定版本的 EdgeOne CLI，从仓库根目录构建并部署到**生产环境**。项目不存在时自动创建；已有同名项目会更新部署，且须为支持 CLI 部署的「直接上传」类型。
5. 项目创建后，按[PostgreSQL 存储](#postgresql-存储)中的步骤绑定数据库，再用同一项目名运行一次部署流水线。成功后，从部署日志最后的 JSON 结果中打开 `url`，保留完整查询参数。

按钮定义在 [`.cnb/web_trigger.yml`](../.cnb/web_trigger.yml)，对应 [`.cnb.yml`](../.cnb.yml) 的 `main.web_trigger_deploy_makers` 事件。此流程不依赖维护者的密钥仓库，与 `push` 自动同步及部署流程独立。CLI 自动执行 `edgeone.json` 的 `npm run build:makers`，同时构建前端、Cloud Functions 和 Edge Functions，无需手动上传 `dist`。

**Token 输入说明**：CNB 的按钮表单只有普通文本输入，没有密码框；请仅在自己信任的仓库填写 Token，不要分享含 Token 的表单、构建参数或截图。公开仓库的构建日志可能公开可见。部署脚本从环境变量读取 Token，不将它拼入命令行参数，并过滤 CLI 输出中的 Token；这不代表 CNB 的输入参数会被平台作为密钥保存。此 Token 用于 Makers 部署，与 Open Kounter 的管理员 Token 不同。平台规则见 [CNB 按钮触发器](https://docs.cnb.cool/zh/build/web-trigger.html)、[CNB 角色权限](https://docs.cnb.cool/zh/guide/role-permissions.html) 和 [EdgeOne CLI](https://pages.edgeone.ai/document/edgeone-cli)。

## EdgeOne Makers 按钮部署

点击一键部署按钮，在 EdgeOne Makers 控制台按提示导入仓库并创建项目：

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/pages/new?repository-url=https://github.com/Mintimate/open-kounter)

按钮预填 Open Kounter 的 GitHub 镜像地址。如果使用自己的 Fork，请在控制台确认导入地址。核对下方构建配置后开始部署。项目创建后绑定 PostgreSQL，再在该项目的控制台点击「重新部署」。[PostgreSQL 绑定步骤](#postgresql-存储)

## 构建配置

| 配置项 | 值 |
|---|---|
| 框架预设 | Vite（`framework: "vite"`） |
| Makers 构建命令 | `npm run build:makers` |
| 输出目录 | `dist`（配置字段为 `outputDirectory`） |
| Node 版本 | `22` |

配置以 [`edgeone.json`](../edgeone.json) 为准。`npm run build` 用于本地前端构建。`npm run build:makers` 还会生成 `.edgeone/routes.json`，保留函数路由、静态资源优先匹配和 SPA fallback，并按配置注册定时清理。迁移 SQL 打包到私有目录 `.edgeone/postgres/`，与路由文件一起保存在 `dist/` 之外。[Makers 原生定时任务](maintenance.md#makers-原生定时任务)

manifest 生成器适配本仓库的静态 JavaScript 函数入口和 SPA。新增动态函数路由、其它函数运行时、框架默认导出、Middleware、Agents 或额外的 `headers` / `redirects` / `rewrites` 时，须同步扩展生成器；遇到这些不支持的配置会明确中止构建，避免静默丢失路由配置。

## PostgreSQL 存储

Makers 部署使用 **Makers PostgreSQL**，将计数、近 30 天按日趋势、管理员配置、Passkey 用户与设备凭证、短期凭据及其消费状态全部保存在关系表中。Cloud Functions 通过服务端 HTTPS Data API 调用数据库事务 RPC。

1. **创建项目。** 通过上文任一入口在 Makers 中创建 Open Kounter 项目。如果首次构建已启动，可以等项目出现在控制台后继续绑定。此时构建脚本可以打包迁移文件，登录和计数功能要等数据库建表后才能使用。
2. **绑定数据库。** 在同一工作空间的「PostgreSQL」页面，创建或选择一个专用于 Open Kounter 的空库，绑定到刚创建的项目，选择生产环境。变量前缀保留默认的 `MY_PG`，平台会向所选环境注入 `MY_PG_URL` 和 `MY_PG_SECRET_KEY`。[Makers 存储说明](https://edgeone.ai/zh/document/210063123181080576)
3. **重新部署同一项目。** Git 导入的项目在 Makers 控制台点击「重新部署」。使用 CLI 的项目再次运行 `edgeone makers deploy -n <原项目名>`。使用 CNB 按钮的项目用原项目名再次触发流水线。Makers 会在部署过程中执行随包的 SQL 迁移。
4. **确认建表成功。** 在部署详情中确认数据库迁移和部署均成功，再打开站点[初始化与登录](#初始化与登录)。若登录页仍提示需要配置 PostgreSQL，请检查数据库绑定的项目、环境和变量前缀，并查看这次部署的迁移结果。

**首次部署和后续升级。** 首次绑定空库后，Makers 执行 `001` 至 `006` 迁移，创建 `public.open_kounter_schema_migrations` 和业务表。每份迁移末尾都记下文件名和源文件的 SHA-256 摘要。下次发布时，构建通过服务端 Data API 只读核对这份记录，只提交新增文件。如果已执行文件被改写、移除，或记录出现断档，构建停止并报错。

## 从 Blob 版升级

Makers 版已经升级为 PostgreSQL，旧 Blob 中的统计需要通过 JSON 备份迁入。

1. **升级前保存备份。** 任选下列一种方式，确认文件已下载到本地。跟随 `main` 自动部署的项目，请在新版触发部署前完成此步。在线站点可在保存最终备份前暂停上报，避免后续计数继续写入旧库。

   - **从旧版 Open Kounter 后台导出。** 在「系统设置与维护 → 数据备份与报表导出」点击「导出 JSON」。文件包含计数器、近 30 天按日统计和域名白名单。
   - **从 EO 控制台下载。** 打开旧项目的 Blob 存储，选择旧版使用的存储空间（默认 `open-kounter`，自定义过则选择实际名称），进入 `system` 目录，下载 `counters.json`。这份 v2.1 快照包含计数器及已保存的按日统计。若旧站配置了域名白名单，请另行记录，以便在新版恢复。

2. **绑定空库并部署新版。** 在现有 Makers 项目上绑定专用 PostgreSQL 空库，保留 `MY_PG` 前缀，然后部署新版。检查迁移和部署结果后，按[初始化与登录](#初始化与登录)进入新版后台。曾使用旧版 PostgreSQL `001`~`009` 迁移的实例也应使用新空库。[旧版 PostgreSQL 升级说明](maintenance.md#破坏性版本纯-postgresql-基线)
3. **导入备份。** 在新版「数据备份与报表导出」点击「导入 JSON」，直接选择后台导出的 JSON 或 EO 下载的 `system/counters.json`。核对弹窗中的计数器数量后确认覆盖导入，两种文件都会替换目标库的全部计数器和按日统计。后台备份同时恢复文件里的域名白名单。EO 快照保留目标站点当前的白名单，如需沿用旧站规则，请按升级前的记录手动配置。[历史快照导入说明](maintenance.md#历史-blob-统计快照导入)
4. **核对后恢复上报。** 抽查常用页面的计数、按日趋势和来源白名单。用过 Passkey 的管理员需在新版后台重新绑定设备。

## 初始化与登录

建议在绑定生产库前预设 `ADMIN_TOKEN`，部署后直接用保存的 Token 登录。未预设时，首位访问者可以在登录页设置管理员 Token，请在开放访问前自行完成初始化。Token 登录成功后，可在后台「系统设置与维护 → Passkey 通行密钥」中绑定多台设备或硬件安全密钥。

| 登录方式 | 何时显示 | 使用方式 |
|---|---|---|
| Token | 始终可用 | 使用管理员 Token，也用于首次初始化和找回访问权限 |
| Passkey | 后台绑定后 | 使用已绑定的 Passkey 无密码登录 |

### Passkey 配置

Passkey 默认使用服务端 `request.url` 的 Origin 和 hostname，不信任请求的 `Origin` / `Referer` 头。平台内部转发地址与公开域名不同时，需设置 `PASSKEY_ORIGIN=https://你的公开域名`。如需固定 RP ID 或跨环境统一配置，设置 `PASSKEY_RP_ID`；显示名称通过 `PASSKEY_RP_NAME` 自定义。

登录后台后，可为同一管理员绑定多台设备或硬件安全密钥（最多 20 把）。Passkey 列表显示每个凭证的备注、同步类型、绑定和最近使用时间，可单独重命名或解绑。支持 WebAuthn Signal API 的浏览器会同步当前可用的凭证列表。

### 检测与重试

登录页并发检测初始化与 Passkey 状态，加载占位至少显示 600ms，检测请求最多等待 5 秒。Passkey 状态仅包含是否启用及凭证数量。Passkey 检测失败时隐藏对应入口，Token 登录仍可使用。初始化状态未知或检测失败时提供重试，并按 Token 登录处理；仅明确检测到未初始化时才允许初始化。

登录网络请求超时为 15 秒，支持卸载取消。已保存 Token 的校验遇到网络故障、服务器错误或无效响应时，保留本地 Token、保持未认证状态并提供重试；只有明确的认证失效响应才清除 Token。

## 环境变量

下表适用于 EdgeOne Makers。Docker 版见[自托管配置](#自托管配置)。

| 变量名 | 必需 | 说明 |
|---|---|---|
| `MY_PG_URL` / `MY_PG_SECRET_KEY` | 必需 | 绑定 Makers PostgreSQL 时注入的 HTTPS Data API 地址和服务端密钥。构建只读核对迁移记录，云函数使用该身份调用业务 RPC。禁止使用 `VITE_` 前缀 |
| `OPEN_KOUNTER_CLEANUP_SECRET` | 启用定时清理时需要 | 至少 32 字符的随机密钥；构建与函数运行时保持一致。缺失时不注册定时任务，手动清理仍可用；轮换后需重新构建部署，禁止使用 `VITE_` 前缀或公开该值 |
| `ADMIN_TOKEN` | 否 | 预设管理员 Token，优先级高于数据库中的持久化 Token |
| `PASSKEY_RP_ID` | 否 | Passkey RP ID，默认使用当前域名 |
| `PASSKEY_ORIGIN` | 否 | 可信的公开 Origin，例如 `https://counter.example.com`；默认从服务端请求 URL 推导，内部转发域名不一致时必须配置 |
| `PASSKEY_RP_NAME` | 否 | Passkey 显示名称，默认 `Open Kounter` |
| `EDGEONE_PAGES_API_TOKEN` | CNB 按钮部署时必需 | 用户在按钮表单填写的 Makers API Token，仅供部署 CLI 鉴权，不是管理员 Token；缺失或包含空白字符时在安装依赖前中止 |
| `EDGEONE_MAKERS_PROJECT_NAME` | 否（仅 CNB 部署） | Makers 目标项目名，表单默认 `open-kounter`；脚本对缺失或空白值同样回退该名称，非法名称中止部署 |

最后两项仅用于 CNB 构建环境，无需添加到 Makers 项目的运行时环境变量中。定时清理的密钥配置和轮换步骤见 [Makers 原生定时任务](maintenance.md#makers-原生定时任务)。

## 界面主题

登录页右上角和登录后的顶栏提供亮色、跟随系统、暗色三种模式，默认跟随操作系统并实时响应变化。选择保存在浏览器的 `open_kounter_theme` 中，仅用于界面偏好，不包含认证信息。

两种主题共享控件样式，仪表盘紧凑按钮与相邻输入框等高，输入框保留移动端可读字号；按钮、输入区域和背景网格均随主题调整。
