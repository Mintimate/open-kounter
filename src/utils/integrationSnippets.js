export const DEFAULT_BASE_URL = 'https://counter.example.com'
export const DEFAULT_SAMPLE_TARGET = '/posts/hello-world/'
export const TOKEN_PLACEHOLDER = '<YOUR_TOKEN>'

export const SAMPLE_TARGET_PRESETS = [
  { label: '文章页面', value: '/posts/hello-world/' },
  { label: '站点总 PV', value: 'site-pv' },
  { label: '站点总 UV', value: 'site-uv' }
]

export const SKILL_INSTALL_COMMANDS = {
  cnb: 'npx skills add https://cnb.cool/Mintimate/tool-forge/open-kounter.git --skill migrate-to-open-kounter -y',
  github: 'npx skills add https://github.com/Mintimate/open-kounter.git --skill migrate-to-open-kounter -y'
}

export function normalizeBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed) {
    return DEFAULT_BASE_URL
  }
  return trimmed.replace(/\/+$/, '') || DEFAULT_BASE_URL
}

export function normalizeSampleTarget(rawTarget) {
  const trimmed = typeof rawTarget === 'string' ? rawTarget.trim() : ''
  return trimmed || DEFAULT_SAMPLE_TARGET
}

function escapeShellSingleQuote(value) {
  return String(value).replace(/'/g, `'\\''`)
}

function formatCurlJson(url, payload, { requiresAuth = false } = {}) {
  const lines = [
    `curl -X POST '${escapeShellSingleQuote(url)}' \\`,
    `  -H 'Content-Type: application/json' \\`
  ]

  if (requiresAuth) {
    lines.push(`  -H 'Authorization: Bearer ${TOKEN_PLACEHOLDER}' \\`)
  }

  lines.push(`  -d '${escapeShellSingleQuote(JSON.stringify(payload, null, 2))}'`)
  return lines.join('\n')
}

function formatFetchJson(url, payload, { requiresAuth = false } = {}) {
  const headers = {
    'Content-Type': 'application/json'
  }
  if (requiresAuth) {
    headers.Authorization = `Bearer ${TOKEN_PLACEHOLDER}`
  }

  return [
    `const res = await fetch(${JSON.stringify(url)}, {`,
    `  method: 'POST',`,
    `  headers: ${JSON.stringify(headers, null, 4).replace(/\n/g, '\n  ')},`,
    `  body: JSON.stringify(${JSON.stringify(payload, null, 4).replace(/\n/g, '\n  ')})`,
    `})`,
    `const result = await res.json()`,
    `if (result.code === 0) {`,
    `  console.log(result.data)`,
    `}`
  ].join('\n')
}

function formatCurlGet(url) {
  return `curl -X GET '${escapeShellSingleQuote(url)}'`
}

function formatFetchGet(url) {
  return [
    `const res = await fetch(${JSON.stringify(url)})`,
    `const result = await res.json()`,
    `if (result.code === 0) {`,
    `  console.log(result.data.time)`,
    `}`
  ].join('\n')
}

export function buildIntegrationSnippets({ baseUrl, target, format = 'curl' } = {}) {
  const normalizedBase = normalizeBaseUrl(baseUrl)
  const normalizedTarget = normalizeSampleTarget(target)
  const counterUrl = `${normalizedBase}/api/counter`
  const getUrl = `${counterUrl}?target=${encodeURIComponent(normalizedTarget)}`
  const isFetch = format === 'fetch'

  const batchRequests = normalizedTarget === 'site-pv'
    ? [{ target: 'site-pv' }, { target: 'site-uv' }]
    : [{ target: 'site-pv' }, { target: normalizedTarget }]

  const renderPost = (payload, options) => (
    isFetch
      ? formatFetchJson(counterUrl, payload, options)
      : formatCurlJson(counterUrl, payload, options)
  )

  return {
    baseUrl: normalizedBase,
    target: normalizedTarget,
    counterUrl,
    publicEndpoints: [
      {
        id: 'get-counter',
        method: 'GET',
        endpoint: '/api/counter?target=...',
        title: '查询单个计数',
        access: '公开只读',
        description: '按 Target Key 读取当前计数值；未记录过时返回 time: 0。',
        code: isFetch ? formatFetchGet(getUrl) : formatCurlGet(getUrl),
        response: JSON.stringify({
          code: 0,
          data: {
            time: 128,
            target: normalizedTarget,
            created_at: 1700000000000,
            updated_at: 1700086400000
          }
        }, null, 2)
      },
      {
        id: 'inc-counter',
        method: 'POST',
        action: 'inc',
        endpoint: '/api/counter',
        title: '单次自增计数',
        access: '受域名白名单限制',
        description: '对指定 Target Key 执行 +1 自增，适合单个页面或按钮计数。',
        code: renderPost({
          action: 'inc',
          target: normalizedTarget
        }),
        response: JSON.stringify({
          code: 0,
          data: {
            time: 129,
            target: normalizedTarget
          }
        }, null, 2)
      },
      {
        id: 'batch-inc',
        method: 'POST',
        action: 'batch_inc',
        endpoint: '/api/counter',
        title: '批量自增计数（推荐）',
        access: '受域名白名单限制',
        description: '一次请求同时递增站点总 PV 与文章页 PV（最多 100 项，先全量校验再原子写入）。',
        code: renderPost({
          action: 'batch_inc',
          requests: batchRequests
        }),
        response: JSON.stringify({
          code: 0,
          data: batchRequests.map((item, idx) => ({
            target: item.target,
            time: idx === 0 ? 12001 : 129
          }))
        }, null, 2)
      }
    ],
    adminEndpoints: [
      {
        id: 'set-counter',
        method: 'POST',
        action: 'set',
        equivalentVerb: '覆盖写入（对应 PUT）',
        endpoint: '/api/counter',
        title: '设置 / 覆盖计数值',
        description: '将目标计数器直接设置为指定非负安全整数，用于初始化或数据校准。',
        code: renderPost({
          action: 'set',
          target: normalizedTarget,
          value: 1000
        }, { requiresAuth: true }),
        response: JSON.stringify({
          code: 0,
          data: {
            time: 1000,
            target: normalizedTarget,
            updated_at: 1700086400000
          }
        }, null, 2)
      },
      {
        id: 'delete-counter',
        method: 'POST',
        action: 'delete / batch_delete',
        equivalentVerb: '删除资源（对应 DELETE）',
        endpoint: '/api/counter',
        title: '删除单个 / 批量计数器',
        description: '单个删除传 action: "delete" 与 target；批量删除传 action: "batch_delete" 与 targets（最多 100 项）。',
        code: renderPost({
          action: 'delete',
          target: normalizedTarget
        }, { requiresAuth: true }),
        response: JSON.stringify({
          code: 0,
          data: {
            deleted: true,
            target: normalizedTarget
          }
        }, null, 2)
      },
      {
        id: 'list-summary',
        method: 'POST',
        action: 'list / summary',
        equivalentVerb: '分页检索与概览',
        endpoint: '/api/counter',
        title: '分页查询列表与统计概览',
        description: '支持 query、filter、prefix、sortBy 与 includeSummary: true 一次返回分页数据与全局概览。',
        code: renderPost({
          action: 'list',
          page: 1,
          pageSize: 20,
          filter: 'pages',
          sortBy: 'count',
          sortOrder: 'desc',
          includeSummary: true
        }, { requiresAuth: true }),
        response: JSON.stringify({
          code: 0,
          data: {
            items: [{ target: normalizedTarget, time: 129 }],
            total: 1,
            allTotal: 3
          }
        }, null, 2)
      },
      {
        id: 'config-backup',
        method: 'POST',
        action: 'set_config / export_all',
        equivalentVerb: '白名单与备份',
        endpoint: '/api/counter',
        title: '更新域名白名单',
        description: '配置允许浏览器端递增计数的 Origin 白名单；导出全量数据可使用 action: "export_all"。',
        code: renderPost({
          action: 'set_config',
          allowedDomains: ['https://blog.example.com', '*.example.com']
        }, { requiresAuth: true }),
        response: JSON.stringify({
          code: 0,
          data: {
            allowedDomains: ['https://blog.example.com', '*.example.com']
          }
        }, null, 2)
      }
    ],
    skillPrompt: `使用 $migrate-to-open-kounter，把当前项目的 LeanCloud 计数替换为 Open Kounter。\nOpen Kounter 服务地址：${normalizedBase}`
  }
}
