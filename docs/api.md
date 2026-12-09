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

### 7. 配置域名白名单

- **URL**: `POST /api/counter`
- **Body**:
  ```json
  {
    "action": "set_config",
    "allowedDomains": ["https://blog.example.com", "*.example.com"]
  }
  ```

白名单接受 HTTP(S) Origin（例如 `https://blog.example.com`）、子域通配项（例如 `*.example.com`）和 `*`。保存及导入时去掉首尾空白、规范化域名大小写与默认端口并去重；不接受带用户名/密码、非根路径、查询参数或 fragment 的配置。

`*.example.com` 只匹配 `blog.example.com`、`a.blog.example.com` 等子域，不匹配 `example.com`、`evil-example.com` 或 `example.com.evil.test`；精确 Origin 同时匹配协议和端口。空数组或 `*` 允许所有来源，无 `Origin` 的请求保持兼容放行。白名单用于限制浏览器计数来源，不能替代防刷措施或管理接口的 Bearer 鉴权。

读取历史白名单时，无效条目不参与匹配、不阻断其余合法条目，也不会被自动删除；保存配置或通过 `import_all` 导入时仍需修正全部无效条目。

## OIDC 接口

OIDC 相关接口用于单点登录绑定、登录回调和状态管理。

### 1. 发起 OIDC 授权

- **登录**：`GET /api/oidc/login?mode=login`，要求当前 Issuer 已绑定，成功后返回 302。
- **绑定**：`POST /api/oidc/login`，携带 `Authorization: Bearer <YOUR_TOKEN>`，Body 为 `{ "mode": "bind" }`。返回 `{ "code": 0, "data": { "authorizationUrl": "..." } }`，前端再跳转。
- **安全约定**：不再接受 URL 中的管理员 Token。后端保存 5 分钟的 `state` / `nonce` / PKCE verifier 和浏览器随机值的摘要，通过 HttpOnly、Secure、SameSite=Lax Cookie 将回调绑定到发起登录的浏览器。Provider 须支持 HTTPS、OIDC Discovery/JWKS、PKCE S256，以及 `client_secret_basic` 或 `client_secret_post`。
- 同一浏览器同时发起多个 OIDC 流程时，仅最新流程的 Cookie 有效；旧流程需重新发起。

### 2. OIDC 回调

- **URL**: `GET /api/oidc/callback?code=xxx&state=yyy`
- 验证浏览器 Cookie 和配置，唯一消费 state，再携带 PKCE verifier 换码。
- 使用 `jose` 和 Provider JWKS 验证签名及 `iss` / `aud` / `exp` / `iat` / `nonce`；多 audience 时校验 `azp`。仅接受配置的非对称签名算法集合，不回退到未验证的 userinfo。
- `bind` 模式重新确认管理员授权仍有效，并保存身份；`login` 模式匹配 `issuer + sub`。
- 登录成功返回有效期 60 秒的一次性 Session；Session 只保存身份及 Token 摘要，不保存实际管理员 Token。

### 3. 查询 / 解绑 OIDC 状态

- **URL**: `POST /api/oidc/status`
- **Body**:
  ```json
  { "action": "get_status" }
  ```
- 公开查询仅返回 `configured` 和 `bound` 两个布尔值。携带有效的管理员 Bearer Token 时，还会返回 `currentIssuerHost` 和 `identities`。列表中的 `maskedSub` 和脱敏后的 `email` 用于显示，`issuer`、`sub` 用于选定身份。
- 解绑需携带管理员 Bearer Token。传入 `{ "action": "unbind", "issuer": "...", "sub": "..." }` 可解绑指定身份。仅传入 `{ "action": "unbind" }` 会解绑全部身份。成功响应中的 `data.unboundCount` 是实际解绑数量。

### 4. 使用 OIDC Session 换取管理 Token

- **URL**: `POST /api/auth`
- **Body**:
  ```json
  {
    "action": "oidc_verify",
    "oidcSession": "<session-id>"
  }
  ```
- **说明**: 前端在 OIDC 回调后自动调用；Session 在 Blob 中通过条件创建消费回执、在 PostgreSQL 中通过行锁保证单次交换，同时核对当前绑定身份、绑定时间和 Token 摘要。解绑、重新绑定或 Token 变更后，旧 Session 失效。

## Passkey 校验与兼容

同一管理员可以绑定多台设备或硬件安全密钥。`POST /api/passkey` 接收 `{ "action": "...", "data": { ... } }`。登录页通过公开的 `get_status` 查询 `{ "username": "admin" }`，返回的 `data` 只包含 `enabled` 和 `count`。

| 后台 action | `data` 字段 | 行为 |
|---|---|---|
| `listCredentials` | `username` | 使用管理员 Bearer Token 列出设备，包括凭证 ID、备注、绑定和最近使用时间。响应的 `meta` 提供 `rpId` 和 `userId` |
| `renameCredential` | `username`、`credentialId`、`label` | 使用管理员 Bearer Token 修改选中凭证的备注。去除首尾空白后长度须为 1–64 |
| `deleteCredential` | `username`、`credentialId` | 使用管理员 Bearer Token 解绑选中凭证。也可在不带鉴权头时传入该用户的一次性 `data.managementToken` |

- **强校验与用户验证**：服务端基于 `@simplewebauthn/server` 校验 Challenge、可信 Origin、RP ID、用户存在/验证标志及签名计数器；注册与登录均强制 `userVerification: required`。
- **用途隔离**：`generateAuthenticationOptions` 支持 `data.purpose`（默认 `authentication`，生成管理凭证前须传 `management`），两类 Challenge 严格隔离、不可混用，且管理凭证仅可一次性消费。
- **公钥格式平滑升级**：新注册凭证保存为 Base64URL 编码的 COSE 公钥（`publicKeyFormat: "cose"`）；旧版存储的 `attestationObject` 会在首次成功验签后自动提取并升级格式，无法解析的异常旧凭证可通过管理员 Token 登录后重新绑定。
- **升级切换说明**：版本切换期间未完成的旧版登录/绑定流程会被拒绝，重新发起即可；管理员 Token 仅在完整验签通过后下发。

## Passkey Challenge 生命周期与清理

- **多流程并行隔离**：每次注册、登录或管理验证都创建有效期 5 分钟且 ID 独立的 Challenge。注册 Challenge 仅保存管理员 Token 的摘要，用户记录不保存管理员 Token。Blob 用户锁或 PostgreSQL 事务保护凭证列表和签名计数器更新，同一管理员并行注册的多个设备可以共存。
- **前端主动取消**：当用户取消弹窗、认证失败、卸载组件或离开页面（`pagehide`）时，前端会调用 `POST /api/passkey`（`{ "action": "cancelChallenge", "data": { "challengeId": "<本次 ID>" } }`，5 秒独立超时 + `keepalive`）尽力清理本次 Challenge。取消未过期 Challenge 仍保留防重放消费回执，不影响其他并行流程。

### 回收过期 Challenge

- **URL**：`POST /api/maintenance/challenges`
- **鉴权方式（二选一）**：
  - **管理员手动调用**：携带 `Authorization: Bearer <管理员 Token>`，Body 传 `{}`（只要带 `Authorization` 头即严格走管理员鉴权，不回退定时凭证）。
  - **原生定时调用**：不带 `Authorization` 头，请求体传入构建期派生的 `{ "cleanupToken": "<清理专用凭证>" }`（按原始字节流限制 `≤ 1024` 字节，兼容 Makers 运行时包装行为）。专用凭证仅限该端点可用。
- **响应示例**：`{ "code": 0, "data": { "scanned": 100, "deleted": 80, "skipped": 20, "failed": 0, "hasMore": true } }`

| 字段 | 含义 |
|---|---|
| `scanned` | 本批实际读取检查的 Challenge 文档数 |
| `deleted` | 本批成功删除的过期原文档数 |
| `skipped` | 未满过期阈值、字段缺失或不在目标前缀内而跳过的条目数 |
| `failed` | 读取、JSON 解析或删除失败的条目数（`code: 0` 时仍可能大于 `0`） |
| `hasMore` | 是否仍有剩余条目待扫描；为 `true` 时可继续调用同一接口续扫 |

**Blob 执行边界**：单批最多扫描 100 条，仅删除 `passkey/challenges/` 下已过期至少 60 秒的原文档（保留 `auth/consumed/` 回执），单次协作预算约 10 秒，进度持久化于 `system/maintenance/passkey-challenges.json` 并在全扫完成后归零。该接口与旧版 KV 迁移共用不可抢占锁，锁忙时直接返回失败等待下次重试。详见 [Blob 并发与恢复设计](blob-concurrency.md) 与 [原生定时清理](maintenance.md#原生定时清理)。

PostgreSQL 模式对 `open_kounter_ephemeral_tokens` 中的过期未消费 Challenge 分批加行锁回收，保留已消费凭据的记录。两种后端返回相同的清理统计字段。

## 后台存储状态

`POST /api/auth` 支持 `{"action":"get_storage_info"}`，需要管理员 Bearer Token。成功响应的 `data` 包含 `storageMode`、`hasAdminToken`、`oidcConfigured`、`oidcBoundCount`、`passkeyCount`、`allowedDomainCount`、`initializedAt` 和 `updatedAt`。公开的 `get_status` 仅供登录页检测，不返回存储模式或数据库地址。

## 全库迁移接口

`POST /api/maintenance/storage` 从项目的 Blob Store 向已绑定的 PostgreSQL 复制应用数据。请求头使用 `Authorization: Bearer <OPEN_KOUNTER_MIGRATION_KEY>`。未配置专用密钥时接口关闭。响应返回数量、指纹和状态，认证数据在服务端处理。

| `action` | 请求参数 | 响应或行为 |
|---|---|---|
| `inspect` | `component` 为 `source` 或 `destination` | 检查源 Blob 的首个枚举页或目标数据库摘要，并返回耗时 |
| `plan` | 无 | 完整校验源数据，返回 `source.fingerprint`、`destination.fingerprint` 及两侧数量 |
| `apply` | `expectedSource`、`expectedDestination` 均取自同一份计划 | 要求 `OPEN_KOUNTER_STORAGE_MAINTENANCE=1`，核对指纹，在目标库中执行全量替换并对账 |
| `verify` | 无 | 重新比较完整的源与目标，成功时返回 `verified: true` |

操作顺序和回退限制见[从 Blob 迁入 PostgreSQL](maintenance.md#从-blob-迁入-postgresql)。
