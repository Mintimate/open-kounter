import { optionsResponse } from './_api.js'
import { createCounterStore } from './_counterStore.js'
import { validateCounterTarget } from './_counterValidation.js'

const PRESET_COLORS = {
  blue: '#3b82f6',
  emerald: '#10b981',
  indigo: '#6366f1',
  purple: '#8b5cf6',
  amber: '#f59e0b',
  rose: '#f43f5e',
  slate: '#475569'
}

const VALID_STYLES = new Set(['flat', 'flat-square', 'pill'])

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function parseColor(raw) {
  const value = String(raw || '').trim().toLowerCase()
  if (!value) return PRESET_COLORS.blue
  if (Object.hasOwn(PRESET_COLORS, value)) return PRESET_COLORS[value]
  const hex = value.startsWith('#') ? value.slice(1) : value
  if (/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(hex)) return `#${hex}`
  return PRESET_COLORS.blue
}

function parseLabel(raw) {
  const value = String(raw ?? 'Visits').trim()
  if (!value) return 'Visits'
  return value.slice(0, 40)
}

function formatCount(count, compact) {
  const num = Number.isSafeInteger(count) && count >= 0 ? count : 0
  if (!compact) return num.toLocaleString('en-US')
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(num)
}

function estimateTextWidth(text) {
  let width = 0
  for (const ch of text) {
    width += ch.codePointAt(0) > 0x7f ? 11.5 : 6.6
  }
  return Math.ceil(width) + 14
}

export function renderBadgeSvg({ label, message, color, style = 'flat' }) {
  const safeStyle = VALID_STYLES.has(style) ? style : 'flat'
  const safeLabel = escapeXml(label)
  const safeMessage = escapeXml(message)
  const safeColor = parseColor(color)
  const labelWidth = Math.max(36, estimateTextWidth(label))
  const valueWidth = Math.max(36, estimateTextWidth(message))
  const totalWidth = labelWidth + valueWidth
  const radius = safeStyle === 'flat-square' ? 0 : safeStyle === 'pill' ? 10 : 4
  const labelCenter = (labelWidth / 2).toFixed(1)
  const valueCenter = (labelWidth + valueWidth / 2).toFixed(1)

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${safeLabel}: ${safeMessage}">
  <title>${safeLabel}: ${safeMessage}</title>
  <linearGradient id="ok-grad" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".12"/>
  </linearGradient>
  <clipPath id="ok-clip">
    <rect width="${totalWidth}" height="20" rx="${radius}" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#ok-clip)">
    <rect width="${labelWidth}" height="20" fill="#334155"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${safeColor}"/>
    <rect width="${totalWidth}" height="20" fill="url(#ok-grad)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="${labelCenter}" y="14.5" fill="#0f172a" fill-opacity=".35">${safeLabel}</text>
    <text x="${labelCenter}" y="13.5">${safeLabel}</text>
    <text x="${valueCenter}" y="14.5" fill="#0f172a" fill-opacity=".35">${safeMessage}</text>
    <text x="${valueCenter}" y="13.5">${safeMessage}</text>
  </g>
</svg>`
}

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return optionsResponse(request)
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }

  const url = new URL(request.url)
  const rawTarget = url.searchParams.get('target') || 'site-pv'
  const label = parseLabel(url.searchParams.get('label'))
  const color = parseColor(url.searchParams.get('color'))
  const style = url.searchParams.get('style') || 'flat'
  const format = (url.searchParams.get('format') || 'svg').toLowerCase()
  const compact = ['1', 'true'].includes((url.searchParams.get('compact') || '').toLowerCase())

  let message = 'N/A'
  let isError = false
  try {
    const target = validateCounterTarget(rawTarget)
    const record = await createCounterStore(env).get(target)
    message = formatCount(record ? record.time : 0, compact)
  } catch {
    isError = true
  }

  if (format === 'json') {
    return new Response(JSON.stringify({
      schemaVersion: 1,
      label,
      message,
      color: isError ? '#64748b' : color
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60, s-maxage=60',
        'Access-Control-Allow-Origin': '*'
      }
    })
  }

  const svg = renderBadgeSvg({
    label,
    message,
    color: isError ? '#64748b' : color,
    style
  })

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=60',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*'
    }
  })
}

export default { onRequest }
