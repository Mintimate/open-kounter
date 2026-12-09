# API 参考

[返回首页](../README.md) · [部署与配置](deployment.md) · [维护与升级](maintenance.md)

主 API 基础路径为 `/api`，旧版 KV 只读迁移出口为 `/legacy-api/migrate`。除 `OPTIONS` 预检返回 `204`、OIDC 浏览器跳转返回 `302` 外，其余接口统一返回 HTTP `200` 的 JSON，通过业务码区分结果：`code: 0` 表示成功、`1000` 表示失败、`1404` 表示目标不存在，调用方须检查业务 `code`。

计数、配置、认证和旧 KV 导入使用 `OPEN_KOUNTER_STORAGE` 选定的后端。PostgreSQL 模式的数据库错误通过失败业务码返回。递增请求遇到不确定结果时须先核对数据。[存储配置](deployment.md#postgresql-存储)

**参数与防覆盖约束**：
- **Target Key**：读取、递增、设置、删除及导入统一要求非空且非纯空白字符串，长度 `≤ 2048`，合法键值原样保留。
- **计数值**：必须为非负安全整数（`0` ～ `Number.MAX_SAFE_INTEGER`，或纯数字字符串）；负数、小数、混合文本及溢出值均直接拒绝且不落盘。
- **Blob 首次写入保护**：首次创建计数或系统状态文档时若检测到存储层已存在同名对象，接口会返回 `code: 1000` 并拦截写入，防止瞬态读取未命中覆盖已有数据，详见 [首次写入与瞬态 404 防护](blob-concurrency.md#首次写入与瞬态-404-防护)。

## 公开接口 (无需认证)

### 1. 获取计数

- **URL**: `GET /api/counter`
- **参数**: `target` (必填，计数器的 Key，如 `site-pv`)
- **响应**:
  ```json
  {
    "code": 0,
    "data": {
      "time": 100,
      "target": "site-pv",
      "created_at": 1700000000000,
      "updated_at": 1700000000000
    }
  }
  ```

### 2. 增加计数 (自增)

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "inc",
    "target": "site-pv"
  }
  ```
- **说明**: 受域名白名单限制。

### 3. 批量增加计数

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "batch_inc",
    "requests": [
      { "target": "site-pv" },
      { "target": "/posts/hello-world/" }
    ]
  }
  ```
- **说明**: 常用于同时更新站点总 PV 和单页 PV。受域名白名单限制。
- **限制**: `requests` 最多 100 项，每项必须提供合法 `target`，或兼容的 `/classes/Counter/<target>` 形式 `path`。空数组返回 `[]`，不获取写锁。所有项目先校验再写入；任一项目非法或递增溢出，整批失败，不保存部分计数。
- **响应**: `data` 为按请求顺序返回的 `{ target, time }` 数组，`time` 是该次递增后的计数。同一 target 重复出现时依次递增，调用端可以直接使用响应更新显示。

### 4. 动态 SVG 访问量徽章

- **URL**: `GET /api/badge`
- **Query 参数**:
  - `target`（默认 `site-pv`）：计数器 Target Key
  - `label`（默认 `Visits`，≤ 40 字符）：左侧标签文案
  - `color`（默认 `blue`）：预设色名（`blue` / `emerald` / `indigo` / `purple` / `amber` / `rose` / `slate`）或 3/6 位 HEX（如 `3b82f6`）
  - `style`（默认 `flat`）：`flat`、`flat-square` 或 `pill`
  - `compact`（默认 `0`）：设为 `1` 时启用紧凑数字格式（如 `12.3k`）
  - `format`（默认 `svg`）：`svg` 返回 `image/svg+xml`，`json` 返回 Shields.io Endpoint JSON（`{ schemaVersion: 1, label, message, color }`）
- **缓存与安全**：输出 `Cache-Control: public, max-age=60, s-maxage=60` 与 `X-Content-Type-Options: nosniff`，所有文案与颜色均做严格校验与 XML 转义。

## 管理接口 (需要认证)

需要在 Header 中携带 `Authorization: Bearer <YOUR_TOKEN>`。

### 1. 设置计数器值

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "set",
    "target": "site-pv",
    "value": 1000
  }
  ```
- **限制**: `value` 遵循上述非负安全整数规则，与导入保持一致，不使用截断解析。

### 2. 删除计数器（单个与批量）

- **单个删除**:
  - **URL**: `POST /api/counter`
  - **Body**:
    ```json
    {
      "action": "delete",
      "target": "site-pv"
    }
    ```
- **批量删除**:
  - **URL**: `POST /api/counter`
  - **Body**:
    ```json
    {
      "action": "batch_delete",
      "targets": ["/old-page-1/", "/old-page-2/"]
    }
    ```
  - **限制**: `targets` 为数组，最多 100 项；自动去重，空数组返回 `{ "deleted": true, "deletedCount": 0, "targets": [] }` 且不持锁。任一 Target 非法时在持锁前拒绝整批请求，不发生部分删除。

### 3. 获取计数器列表

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "list",
    "page": 1,
    "pageSize": 20,
    "query": "/posts/",
    "filter": "pages",
    "prefix": "/posts/",
    "sortBy": "count",
    "sortOrder": "desc"
  }
  ```
- **可选参数**:
    - `query`: 按 Target Key 进行不区分大小写的包含匹配。
    - `filter`: `all`（默认）/ `pages`（排除 `site-pv`、`site-uv`）/ `site`（仅 `site-pv`、`site-uv`）/ `active24h`（24 小时内有更新）/ `stale`（30 天未活跃）/ `zero`（计数值为 0）。
    - `prefix`: 按一级目录前缀过滤页面计数器（如 `/posts/`、`/` 表示根首页、`__custom__` 表示不以 `/` 开头的自定义 Key）。
    - `sortBy`: `target` / `count` / `created_at` / `updated_at`，默认 `updated_at`。
    - `sortOrder`: `asc` / `desc`，默认 `desc`。
    - `includeSummary`: 布尔值，默认 `false`；为 `true` 时额外返回 `data.summary`，结构与 `summary` 接口一致，始终统计全部计数器。仪表盘列表与概览共用这次读取。
- **响应说明**: `total` 为筛选后的数量，`allTotal` 为全部计数器数量。

### 4. 获取统计概览

- **URL**: `POST /api/counter`
- **Body**: `{ "action": "summary" }`
- **响应**:
  ```json
  {
    "code": 0,
    "data": {
      "sitePv": 12000,
      "siteUv": 3500,
      "totalPageViews": 11200,
      "pvPerUv": 3.43,
      "totalCounters": 42,
      "pageCounters": 40,
      "active24hCounters": 8,
      "active7dCounters": 19,
      "created7dCounters": 2,
      "staleCounters": 3,
      "zeroCounters": 1,
      "staleAfterDays": 30,
      "latestUpdatedAt": 1700000000000,
      "generatedAt": 1700000000000,
      "today": { "date": "2026-12-06", "sitePv": 120, "siteUv": 45, "pageViews": 110 },
      "last7d": { "sitePv": 860, "siteUv": 310, "pageViews": 790 },
      "dailyTrend": [],
      "pathGroups": [],
      "topPages": [],
      "recentlyActive": []
    }
  }
  ```
- **说明**: 兼容 `system/counters.json` 的 `2.1` 格式；递增请求（`inc` / `batch_inc`）按 `Asia/Shanghai` 日期维护最多最近 30 天的有界按日统计桶 `daily`，`dailyTrend` 返回最近 14 天序列，`pathGroups` 返回按一级路径聚合的前 6 个分组（含页面数与阅读占比），热门页面与最近活跃各返回最多 8 条（排除 `site-pv` 和 `site-uv`）。

### 5. 导出所有数据

- **URL**: `POST /api/counter`
- **Body**: `{ "action": "export_all" }`
- **响应**: 包含所有计数器数据（`counters`）、按日趋势桶（`daily`）和域名白名单配置（`allowedDomains`）的 JSON 对象。管理后台同时支持基于该响应在浏览器端导出 UTF-8 CSV 报表。

### 6. 导入数据

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "import_all",
    "data": {
      "counters": {
        "site-pv": 12000,
        "/posts/hello-world/": {
          "time": 256,
          "created_at": 1700000000000,
          "updated_at": 1700086400000
        }
      },
      "daily": {
        "2026-12-06": { "sitePv": 120, "siteUv": 45, "pageViews": 110 }
      },
      "allowedDomains": ["https://blog.example.com"]
    }
  }
  ```

**导入校验**：`data.counters` 必须为对象（允许 `{}` 清空）；Key 与计数值遵循上述共同规则，记录形式使用 `time`，可选时间戳 `created_at` / `updated_at` 为非负安全整数。可选 `data.daily` 缺省时置为空对象（兼容旧版无 `daily` 备份），提供时校验 `YYYY-MM-DD` 有效日期及非负安全整数并保留最近 30 天。可选 `allowedDomains` 与白名单配置接口使用相同校验及规范化。Blob 在文档锁内替换计数和日桶，PostgreSQL 在一个数据库事务内替换两张表，均先校验再写入。域名白名单随后单独更新；若该步失败，应分别回读计数和配置。后台 JSON 备份与 CSV 均不包含 Passkey、OIDC 和会话数据。

### 7. 配置域名白名单与忽略路径

- **读取**：`POST /api/counter`，Body `{ "action": "get_config" }`，返回 `{ allowedDomains, ignoredTargets }`。
- **保存**：`POST /api/counter`，Body `{ "action": "set_config", "allowedDomains": [...], "ignoredTargets": [...] }`（两字段均可单独提交）。
- **忽略路径规则**：最多 100 项，支持精确匹配（`/404`）、前缀通配（`/wp-admin/*`）与后缀通配（`*.php`），不可忽略 `site-pv` / `site-uv`。命中忽略规则的 `inc` / `batch_inc` 项不会写入数据库，直接返回 `{ target, time: 0, ignored: true }`。

### 8. 接口与策略自检（诊断）

- **URL**：`POST /api/counter`（需管理员 Bearer 鉴权）
- **Body**：`{ "action": "diagnose", "testOrigin": "https://mintimate.cn", "testTarget": "/wp-login.php" }`（`testOrigin` 与 `testTarget` 均可选）
- **响应**：返回 `originCheck`（`allowed` / `matchedRule` / `reason`）、`targetCheck`（`ignored` / `matchedRule`）、服务端当前生效的 `passkey`（`rpId` / `origin` / `rpName`）、规则数量与 `lastChallengeCleanup`。

### 9. 回收过期 Challenge 与清理状态查询

- 在 `POST /api/maintenance/challenges` 携带管理员 Bearer Token 且传入 `{ "action": "status" }`，可只读查询 `{ lastCleanup, scheduledEnabled }` 而不触发清理。

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "set_config",
    "allowedDomains": ["https://blog.example.com", "*.example.com"]
  }
  ```

白名单接受 HTTP(S) Origin（例如 `https://blog.example.com`）、子域通配项（例如 `*.example.com`）和 `*`。保存及导入时去掉首尾空白、规范化域名大小写与默认端口并去重；不接受带用户名/密码、非根路径、查询参数或 fragment 的配置。

`*.example.com` 只匹配 `blog.example.com`、`a.blog.example.com` 等子域，不匹配 `example.com`、`evil-example.com` 或 `example.com.evil.test`；裸域名（如 `example.com`）精确匹配该主机名（不限协议，不匹配子域或近似域名）；精确 Origin（如 `https://example.com:8443`）同时匹配协议和端口。空数组或 `*` 允许所有来源，无 `Origin` 的请求保持兼容放行。白名单用于限制浏览器计数来源，不能替代防刷措施或管理接口的 Bearer 鉴权。

读取历史白名单时，无效条目不参与匹配、不阻断其余合法条目，也不会被自动删除；保存配置或通过 `import_all` 导入时仍需修正全部无效条目。

## Passkey 校验与兼容

同一管理员可以绑定多台设备或硬件安全密钥（最多 20 把）。`POST /api/passkey` 接收 `{ "action": "...", "data": { ... } }`。登录页通过公开的 `get_status` 查询 `{ "username": "admin" }`，返回的 `data` 只包含 `enabled` 和 `count`。

| 后台 action | `data` 字段 | 行为 |
|---|---|---|
| `listCredentials` | `username` | 使用管理员 Bearer Token 列出设备，包括凭证 ID、备注、绑定和最近使用时间。响应的 `meta` 提供 `rpId` 和 `userId` |
| `renameCredential` | `username`、`credentialId`、`label` | 使用管理员 Bearer Token 修改选中凭证的备注。去除首尾空白后长度须为 1–64 |
| `deleteCredential` | `username`、`credentialId` | 使用管理员 Bearer Token 解绑选中凭证。也可在不带鉴权头时传入该用户的一次性 `data.managementToken` |

- **强校验与用户验证**：服务端基于 `@simplewebauthn/server` 校验 Challenge、可信 Origin、RP ID、用户存在/验证标志及签名计数器；注册与登录均强制 `userVerification: required`。
- **用途隔离**：`generateAuthenticationOptions` 支持 `data.purpose`（默认 `authentication`，生成管理凭证前须传 `management`），两类 Challenge 严格隔离、不可混用，且管理凭证仅可一次性消费。
- **公钥格式平滑升级**：新注册凭证保存为 Base64URL 编码的 COSE 公钥（`publicKeyFormat: "cose"`）；旧版存储的 `attestationObject` 会在首次成功验签后自动提取并升级格式。

## Passkey Challenge 生命周期与清理

- **多流程并行隔离**：每次注册、登录或管理验证都创建有效期 5 分钟且 ID 独立的 Challenge。注册 Challenge 仅保存管理员 Token 的摘要，用户记录不保存管理员 Token。PostgreSQL 事务与行锁保护凭证列表和签名计数器更新，同一管理员并行注册的多个设备可以共存。
- **前端主动取消**：当用户取消弹窗、认证失败、卸载组件或离开页面（`pagehide`）时，前端会调用 `POST /api/passkey`（`{ "action": "cancelChallenge", "data": { "challengeId": "<本次 ID>" } }`，5 秒独立超时 + `keepalive`）尽力清理本次 Challenge。取消未过期 Challenge 仍保留防重放消费回执，不影响其他并行流程。

### 回收过期 Challenge

- **URL**：`POST /api/maintenance/challenges`
- **鉴权方式（二选一）**：
  - **管理员手动调用**：携带 `Authorization: Bearer <管理员 Token>`，Body 传 `{}`（只要带 `Authorization` 头即严格走管理员鉴权，不回退定时凭证）。
  - **原生定时调用**：不带 `Authorization` 头，请求体传入构建期派生的 `{ "cleanupToken": "<清理专用凭证>" }`（按原始字节流限制 `≤ 1024` 字节，兼容 Makers 运行时包装行为）。专用凭证仅限该端点可用。
- **响应示例**：`{ "code": 0, "data": { "scanned": 100, "deleted": 80, "skipped": 20, "failed": 0, "hasMore": true } }`

| 字段 | 含义 |
|---|---|
| `scanned` | 本批实际读取检查的 Challenge 记录数 |
| `deleted` | 本批成功删除的过期记录数 |
| `skipped` | 未满过期阈值（60 秒）而跳过的条目数 |
| `failed` | 失败的条目数 |
| `hasMore` | 是否仍有剩余条目待扫描；为 `true` 时可继续调用同一接口续扫 |

PostgreSQL 事务对 `open_kounter_ephemeral_tokens` 中已过期至少 60 秒的未消费 Challenge 分批加行锁回收（每批最多 100 条），保留已消费凭据的记录。详见 [Makers 原生定时任务](maintenance.md#makers-原生定时任务)。
