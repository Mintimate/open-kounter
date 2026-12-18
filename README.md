<p align="center">
  <img src="public/favicon.svg" width="128" height="128" alt="Open Kounter">
</p>

<h1 align="center">Open Kounter</h1>

<p align="center">
  开源、自托管的网站 PV / UV 计数器<br>
  支持 Docker（MySQL / PostgreSQL）和 EdgeOne Makers，可替代 LeanCloud 访客统计
</p>

<p align="center">
  <a href="#快速开始"><strong>快速部署</strong></a> ·
  <a href="docs/deployment.md#用-agent-部署"><strong>Agent 部署提示词</strong></a> ·
  <a href="docs/integration.md"><strong>网站接入</strong></a> ·
  <a href="https://cnb.cool/Mintimate/tool-forge/open-kounter">CNB 主仓库</a> ·
  <a href="https://github.com/Mintimate/open-kounter">GitHub 镜像</a>
</p>

<p align="center">
  <a href="#功能概览">主要功能</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/deployment.md#环境变量">配置说明</a> ·
  <a href="docs/api.md">API 文档</a> ·
  <a href="docs/maintenance.md">维护升级</a> ·
  <a href="docs/development.md">开发指南</a>
</p>

## 功能概览

| 功能 | 说明 |
|---|---|
| 访问计数 | 单个 / 批量递增，支持站点和页面自定义 Target Key |
| 统计概览 | 累计 PV / UV、近 14 天趋势、目录前缀分布、热门页面与最近活跃 |
| 计数管理 | 概览联动筛选、搜索、排序、分页、新建/修改与批量删除 |
| 登录认证 | Token 与多设备 Passkey（最多 20 把），按已绑定能力显示登录入口；后台支持重命名或解绑单个 Passkey，以及独立轮换管理员 Token |
| 数据维护 | JSON 备份恢复（兼容历史 Blob `system/counters.json` 与 LeanCloud 数据）、CSV 报表导出、域名白名单与临时凭证清理 |
| 界面主题 | 亮色 / 跟随系统 / 暗色，适配桌面和移动端 |

UV 由接入端按浏览器本地记录去重，不代表跨设备独立用户；详见 [计数与访客去重](docs/integration.md#计数与访客去重)。

## 快速开始

### Docker 自托管

在空目录中将所选模板保存为 `compose.yml`。内置数据库会自动创建账号和密码。使用[外置数据库](docs/deployment.md#外置数据库)时，填写连接信息后仅启动应用。

| 部署方式 | 模板 | 需要修改 |
|---|---|---|
| 内置 PostgreSQL 17（默认） | [compose.yml](compose.yml) | 无 |
| 内置 MySQL 8.4 | [compose.mysql.yml](compose.mysql.yml) | 无 |
| 外置 PostgreSQL | [compose.external.yml](compose.external.yml) | 保留 `DB_TYPE: postgres`，按需调整 `DB_PORT: "5432"` |
| 外置 MySQL 8.0.17+ | [compose.external.yml](compose.external.yml) | 改为 `DB_TYPE: mysql`，通常设置 `DB_PORT: "3306"` |

```sh
docker compose up -d
```

打开 [http://localhost:8080](http://localhost:8080)，按提示设置管理员 Token。默认仅监听本机，请在开放公网访问前完成初始化。详见[外接数据库与 HTTPS 配置](docs/deployment.md#docker-自托管)及[迁移与备份](docs/maintenance.md#迁移到-docker)。

### EdgeOne Makers

Makers 版使用绑定的 PostgreSQL。可把[部署提示词](docs/deployment.md#用-agent-部署)复制给 Codex、WorkBuddy 等 Agent，让它导入你的 GitHub Fork、绑定数据库并验证部署。手动部署可选下方三种方式。

> **已有 Blob 实例请先备份。** 可在旧版 Open Kounter 后台点击「导出 JSON」，也可在 EdgeOne（EO）控制台从旧项目的 Blob 存储下载 `system/counters.json`（v2.1）。两种文件都能在新版后台通过「导入 JSON」恢复统计。后台导出的备份还包含域名白名单。选用 EO 快照时，请另行保存原白名单。跟随 `main` 自动部署的项目，请在新版触发部署前完成备份。[从 Blob 版升级](docs/deployment.md#从-blob-版升级)

### 方式一：Git Clone + CLI

本地准备 Git 和 Node.js 22，克隆后通过 CLI 登录并部署：

```bash
git clone https://cnb.cool/Mintimate/tool-forge/open-kounter.git
cd open-kounter
npm ci
npm install -g edgeone
# 这里使用 login 模式，你也可以使用 token 模式
edgeone login
edgeone makers deploy -n open-kounter
```

项目名可修改；CLI 从仓库根目录自动构建并部署。已有同名的直接上传项目会更新生产部署，详见 [CLI 部署说明](docs/deployment.md#git-clone--cli)。

### 方式二：CNB Fork 后点击部署按钮

1. **先在 CNB 上 Fork** [本仓库](https://cnb.cool/Mintimate/tool-forge/open-kounter)。
2. 进入**自己 Fork 后的 CNB 仓库**，在「代码」→ `main` 分支页面点击 **部署到 EdgeOne Makers**。
3. 填写自己的 Makers Token 和项目名（默认 `open-kounter`），启动生产部署。

仅在 GitHub 上 Fork 不会出现 CNB 的部署按钮。Token 为普通文本输入，请在自己信任的仓库中填写；已有同名项目会更新，详见 [CNB 按钮部署说明](docs/deployment.md#cnb-按钮部署)。

### 方式三：EdgeOne Makers 一键部署按钮

点击下方按钮，在 EdgeOne Makers 控制台按提示导入仓库并部署。此入口使用 GitHub 镜像，建议先在 GitHub 上 Fork，并确认控制台中的仓库地址。详见 [Makers 按钮部署说明](docs/deployment.md#edgeone-makers-按钮部署)。

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/pages/new?repository-url=https://github.com/Mintimate/open-kounter)

三种方式使用相同构建配置：**Vite · Node.js 22 · `npm run build:makers` · 输出目录 `dist`**。

**首次部署**时，创建项目后还需完成以下步骤。

1. 建议先在生产环境预设并妥善保存 `ADMIN_TOKEN`，避免他人抢先初始化。再在 Makers 控制台的「PostgreSQL」页面创建专用空库，绑定到同一工作空间中刚创建的项目，选择生产环境，变量前缀保留 `MY_PG`。
2. 使用上面选定的入口重新部署同一项目。通过 Makers 按钮导入的项目，在控制台点击「重新部署」。此次部署会自动建表。[绑定与重新部署说明](docs/deployment.md#postgresql-存储)
3. 确认部署成功后打开站点，按提示创建管理员 Token（已预设 `ADMIN_TOKEN` 时直接登录），再为网站接入统计。[网站接入指南](docs/integration.md)

## 界面预览

以下为实际界面截图，统计值、页面路径和账号信息均为示例数据。

**统计概览**

![数据看板左半为暗色、右半为亮色，展示累计 PV、UV 等六项指标和近 14 天访问趋势](other/demoOfAdmin.webp)

**计数器列表**

![搜索 /docs/ 后的计数器列表，展示五个页面的访问计数、更新时间和编辑入口](other/demoOfCounters.webp)

<details>
<summary>查看亮色系统设置与登录页</summary>

![亮色系统设置，展示登录认证、来源白名单、数据备份与存储维护](other/demoOfAdminLight.webp)

![登录页：Token 与 Passkey](other/demoOfLogin.webp)

</details>

## 文档

| 文档 | 内容 |
|---|---|
| [部署与配置](docs/deployment.md) | Agent 部署提示词、CLI、CNB 与 Makers 部署按钮、首次部署验证 |
| [网站接入与 AI 迁移](docs/integration.md) | 适配器行为、UV 去重和 LeanCloud 迁移 Skill |
| [API 参考](docs/api.md) | 请求参数、响应示例、鉴权与 Passkey |
| [维护与升级](docs/maintenance.md) | 原生定时清理、旧版本升级及数据维护 |
| [开发指南](docs/development.md) | 主仓库工作流、目录职责、本地验证和文档维护 |

开发和 PR 请提交到 **CNB 主仓库**。GitHub 的 `main` 由 CNB 单向同步，详细约定见 [开发指南](docs/development.md#主仓库与镜像)。

项目背景：[LeanCloud 遗憾谢幕，用 EdgeOne Makers 和 PostgreSQL 搭建 PV/UV 计数器](https://www.mintimate.cn/2026/02/14/openKounter/)。部署和接口行为以当前仓库文档与代码为准。

## 许可证

[MIT License](LICENSE)
