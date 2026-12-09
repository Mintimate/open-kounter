const DAY_MS = 24 * 60 * 60 * 1000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAILY_STATS_MAX_DAYS = 30
const DAILY_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function validateCounterTarget(target) {
  if (typeof target !== 'string' || !target.trim() || target.length > 2048) {
    throw new Error('Invalid counter target')
  }
  return target
}

export function validateCounterValue(value) {
  const count = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid counter value')
  return count
}

export function validateDeleteTargets(targets) {
  if (!Array.isArray(targets) || targets.length > 100) {
    throw new Error('targets must be an array with at most 100 items')
  }
  return [...new Set(targets.map(validateCounterTarget))]
}

export function formatStatsDayKey(timestamp = Date.now()) {
  const numeric = Number(timestamp)
  const base = Number.isFinite(numeric) ? numeric : Date.now()
  return new Date(base + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

export function listRecentDayKeys(days = 14, now = Date.now()) {
  const safeDays = Math.max(1, Math.min(DAILY_STATS_MAX_DAYS, Number.parseInt(days, 10) || 14))
  const keys = []
  for (let offset = safeDays - 1; offset >= 0; offset--) {
    keys.push(formatStatsDayKey(now - offset * DAY_MS))
  }
  return keys
}

function isValidDayKey(key) {
  if (typeof key !== 'string' || !DAILY_DATE_PATTERN.test(key)) return false
  const parsed = Date.parse(`${key}T00:00:00.000Z`)
  if (!Number.isFinite(parsed)) return false
  return new Date(parsed).toISOString().slice(0, 10) === key
}

export function validateDailyImport(daily) {
  if (daily === undefined) return {}
  if (!daily || typeof daily !== 'object' || Array.isArray(daily)) {
    throw new Error('daily must be an object')
  }
  const entries = Object.entries(daily).map(([day, bucket]) => {
    if (!isValidDayKey(day) || !bucket || typeof bucket !== 'object' || Array.isArray(bucket)) {
      throw new Error('Invalid daily stats entry')
    }
    return [day, {
      sitePv: bucket.sitePv === undefined ? 0 : validateCounterValue(bucket.sitePv),
      siteUv: bucket.siteUv === undefined ? 0 : validateCounterValue(bucket.siteUv),
      pageViews: bucket.pageViews === undefined ? 0 : validateCounterValue(bucket.pageViews)
    }]
  })
  return Object.fromEntries(
    entries
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(-DAILY_STATS_MAX_DAYS)
  )
}

export function validateCounterImport(counters) {
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) {
    throw new Error('counters must be an object')
  }
  const now = Date.now()
  return Object.fromEntries(Object.entries(counters).map(([target, raw]) => {
    validateCounterTarget(target)
    const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
    const value = record ? record.time : raw
    const count = validateCounterValue(value)
    const timestamps = {}
    for (const field of ['created_at', 'updated_at']) {
      const ts = record?.[field] ?? now
      if (!Number.isSafeInteger(ts) || ts < 0) throw new Error('Invalid counter timestamp')
      timestamps[field] = ts
    }
    return [target, { target, time: count, ...timestamps }]
  }))
}

function parseHttpOrigin(value) {
  if (!/^https?:\/\/[^/?#@]+\/?$/i.test(value) || /[\s\\]/.test(value)) throw new Error('Invalid allowed domain')
  const url = new URL(value)
  if (url.username || url.password || url.pathname !== '/' || url.hostname.includes('*')) {
    throw new Error('Invalid allowed domain')
  }
  return url
}

function normalizeHostname(raw) {
  if (/[\s/:@?#\\*]/.test(raw)) throw new Error('Invalid allowed domain')
  const hostname = parseHttpOrigin(`https://${raw}`).hostname
  if (hostname.length > 253 || hostname.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new Error('Invalid allowed domain')
  }
  return hostname
}

function normalizeAllowedDomain(domain) {
  if (typeof domain !== 'string' || !domain.trim()) throw new Error('Invalid allowed domain')
  const value = domain.trim()
  if (value === '*') return value
  if (value.startsWith('*.')) {
    return `*.${normalizeHostname(value.slice(2))}`
  }
  if (/^https?:\/\//i.test(value)) {
    return parseHttpOrigin(value).origin
  }
  return normalizeHostname(value)
}

export function normalizeAllowedDomains(domains) {
  if (!Array.isArray(domains)) throw new Error('allowedDomains must be an array')
  return [...new Set(domains.map(normalizeAllowedDomain))]
}

export function evaluateCounterOrigin(origin, domains) {
  if (!Array.isArray(domains)) return { allowed: false, matchedRule: null, reason: 'invalid_config' }
  if (domains.length === 0) return { allowed: true, matchedRule: null, reason: 'allow_all' }
  // Ignore invalid legacy entries without blocking valid entries or rewriting state.
  const allowedDomains = domains.flatMap((domain) => {
    try {
      return [normalizeAllowedDomain(domain)]
    } catch {
      return []
    }
  })
  if (allowedDomains.includes('*')) return { allowed: true, matchedRule: '*', reason: 'wildcard_all' }
  let url
  try {
    url = parseHttpOrigin(origin)
  } catch {
    return { allowed: false, matchedRule: null, reason: 'invalid_origin' }
  }
  const matched = allowedDomains.find((domain) => {
    if (domain.startsWith('*.')) return url.hostname.endsWith(domain.slice(1))
    if (/^https?:\/\//i.test(domain)) return url.origin === domain
    return url.hostname === domain
  })
  return matched
    ? { allowed: true, matchedRule: matched, reason: 'matched' }
    : { allowed: false, matchedRule: null, reason: 'not_matched' }
}

export function isCounterOriginAllowed(origin, domains) {
  return evaluateCounterOrigin(origin, domains).allowed
}

const RESERVED_TARGETS = new Set(['site-pv', 'site-uv'])

function normalizeIgnoredTarget(pattern) {
  if (typeof pattern !== 'string') throw new Error('Invalid ignored target pattern')
  const value = pattern.trim()
  if (!value || value.length > 256 || /[\s\u0000-\u001f]/.test(value)) {
    throw new Error('Invalid ignored target pattern')
  }
  if (RESERVED_TARGETS.has(value)) {
    throw new Error('Cannot ignore reserved site counter')
  }
  const starCount = (value.match(/\*/g) || []).length
  if (starCount > 1) throw new Error('Invalid ignored target pattern')
  if (starCount === 1) {
    if (value === '*') throw new Error('Invalid ignored target pattern')
    if (!value.startsWith('*') && !value.endsWith('*')) {
      throw new Error('Invalid ignored target pattern')
    }
  }
  return value
}

export function normalizeIgnoredTargets(patterns) {
  if (!Array.isArray(patterns) || patterns.length > 100) {
    throw new Error('ignoredTargets must be an array with at most 100 items')
  }
  return [...new Set(patterns.map(normalizeIgnoredTarget))]
}

export function matchIgnoredTarget(target, patterns) {
  if (typeof target !== 'string' || RESERVED_TARGETS.has(target) || !Array.isArray(patterns) || patterns.length === 0) {
    return null
  }
  for (const raw of patterns) {
    let rule
    try {
      rule = normalizeIgnoredTarget(raw)
    } catch {
      continue
    }
    if (rule.endsWith('*') && target.startsWith(rule.slice(0, -1))) return rule
    if (rule.startsWith('*') && target.endsWith(rule.slice(1))) return rule
    if (target === rule) return rule
  }
  return null
}

export function isTargetIgnored(target, patterns) {
  return matchIgnoredTarget(target, patterns) !== null
}
