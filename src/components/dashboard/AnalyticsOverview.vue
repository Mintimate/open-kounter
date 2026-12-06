<script setup>
import { computed, ref, toRefs } from 'vue'

const props = defineProps({
  summary: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  activeFilter: { type: String, default: 'all' },
  activePrefix: { type: String, default: '' }
})
const { summary, loading, error, activeFilter, activePrefix } = toRefs(props)
const emit = defineEmits(['refresh', 'select-filter', 'select-prefix', 'select-target'])

const trendMetric = ref('sitePv')
const hoveredDay = ref(null)

const numberFormatter = new Intl.NumberFormat('zh-CN')

const formatNumber = (value) => numberFormatter.format(Number(value) || 0)

const formatDate = (timestamp) => {
  if (!timestamp) return '-'
  return new Date(timestamp).toLocaleString('zh-CN')
}

const formatRelativeTime = (timestamp) => {
  if (!timestamp) return '-'
  const diffMs = Date.now() - Number(timestamp)
  if (diffMs < 60 * 1000) return '刚刚'
  const minutes = Math.floor(diffMs / (60 * 1000))
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(timestamp).toLocaleDateString('zh-CN')
}

const showSkeleton = computed(() => loading.value && !summary.value)

const metricCards = computed(() => {
  const s = summary.value
  const todayPv = s?.today?.sitePv || 0
  const pvPerUv = s?.pvPerUv ? `${s.pvPerUv} 页/人` : '暂无比率'
  return [
    {
      key: 'site-pv',
      filter: 'site',
      label: '累计 PV',
      value: s?.sitePv || 0,
      unit: '次',
      hint: `今日 +${formatNumber(todayPv)}`,
      valueClass: 'text-primary'
    },
    {
      key: 'site-uv',
      filter: 'site',
      label: '累计 UV',
      value: s?.siteUv || 0,
      unit: '人次',
      hint: `人均 ${pvPerUv}`,
      valueClass: 'text-success'
    },
    {
      key: 'pages',
      filter: 'pages',
      label: '页面计数器',
      value: s?.pageCounters || 0,
      unit: '个',
      hint: `累计 ${formatNumber(s?.totalPageViews || 0)} 次浏览`,
      valueClass: 'text-white'
    },
    {
      key: 'active24h',
      filter: 'active24h',
      label: '24h 活跃',
      value: s?.active24hCounters || 0,
      unit: '个',
      hint: `近 7 天活跃 ${formatNumber(s?.active7dCounters || 0)} 个`,
      valueClass: 'text-primary'
    },
    {
      key: 'stale',
      filter: 'stale',
      label: '30 天未活跃',
      value: s?.staleCounters || 0,
      unit: '个',
      hint: `全部共 ${formatNumber(s?.totalCounters || 0)} 个`,
      valueClass: 'text-warning'
    },
    {
      key: 'zero',
      filter: 'zero',
      label: '零值计数器',
      value: s?.zeroCounters || 0,
      unit: '个',
      hint: '点击筛选零值项',
      valueClass: 'text-danger'
    }
  ]
})

const trendOptions = [
  { key: 'sitePv', label: '站点 PV', barClass: 'bg-primary', textClass: 'text-primary' },
  { key: 'pageViews', label: '页面浏览', barClass: 'bg-primary-hover', textClass: 'text-primary' },
  { key: 'siteUv', label: '站点 UV', barClass: 'bg-success', textClass: 'text-success' }
]

const currentTrendMeta = computed(() => (
  trendOptions.find((item) => item.key === trendMetric.value) || trendOptions[0]
))

const dailySeries = computed(() => {
  const list = summary.value?.dailyTrend || []
  return list.map((entry) => ({
    date: entry.date,
    shortDate: entry.date.slice(5),
    value: Number(entry[trendMetric.value]) || 0
  }))
})

const maxDailyValue = computed(() => Math.max(
  1,
  ...dailySeries.value.map((item) => item.value)
))

const hasAnyDailyTraffic = computed(() => (
  (summary.value?.dailyTrend || []).some((item) => (item.sitePv || 0) + (item.siteUv || 0) + (item.pageViews || 0) > 0)
))

const todayMetricTotal = computed(() => Number(summary.value?.today?.[trendMetric.value]) || 0)
const last7dMetricTotal = computed(() => Number(summary.value?.last7d?.[trendMetric.value]) || 0)

const activeDaySnapshot = computed(() => {
  if (!dailySeries.value.length) return null
  if (hoveredDay.value) {
    const found = dailySeries.value.find((item) => item.date === hoveredDay.value)
    if (found) return found
  }
  return dailySeries.value.at(-1)
})

const getTrendBarHeight = (value) => {
  if (value <= 0) return '4px'
  return `${Math.max(10, Math.round((value / maxDailyValue.value) * 100))}%`
}

const topPageMaximum = computed(() => Math.max(
  1,
  ...(summary.value?.topPages || []).map((item) => Number(item.count) || 0)
))

const pathGroupMaximum = computed(() => Math.max(
  1,
  ...(summary.value?.pathGroups || []).map((item) => Number(item.count) || 0)
))

const getBarWidth = (count, max) => {
  const value = Number(count) || 0
  if (value <= 0) return '0%'
  return `${Math.max(4, Math.round((value / max) * 100))}%`
}

const handleCardClick = (filter) => {
  const next = activeFilter.value === filter ? 'all' : filter
  emit('select-filter', next)
}

const handlePrefixClick = (prefix) => {
  const next = activePrefix.value === prefix ? '' : prefix
  emit('select-prefix', next)
}
</script>

<template>
  <section class="space-y-4" aria-labelledby="analytics-overview-title">
    <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 id="analytics-overview-title" class="text-base font-semibold text-white">统计概览</h2>
          <span
            v-if="summary?.latestUpdatedAt"
            class="rounded-full border border-dark-700 bg-dark-800 px-2.5 py-0.5 text-[11px] text-gray-400"
            :title="`精确时间：${formatDate(summary.latestUpdatedAt)}`"
          >
            最近写入：{{ formatRelativeTime(summary.latestUpdatedAt) }}
          </span>
        </div>
        <p class="mt-0.5 text-xs text-gray-500">
          点击下方指标卡片或目录行，可直接联动筛选计数器列表
        </p>
      </div>
      <button
        type="button"
        class="button-secondary button-compact self-start sm:self-auto"
        :disabled="loading"
        @click="emit('refresh')"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="h-3.5 w-3.5"
          :class="{ 'animate-spin': loading }"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        <span>{{ loading ? '加载中...' : '刷新数据' }}</span>
      </button>
    </div>

    <div v-if="error" class="rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400">
      {{ error }}
    </div>

    <!-- 初次加载骨架屏 -->
    <template v-if="showSkeleton">
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <div
          v-for="idx in 6"
          :key="idx"
          class="surface-card p-4 space-y-3 animate-pulse"
        >
          <div class="h-3 w-16 rounded bg-dark-700"></div>
          <div class="h-7 w-24 rounded bg-dark-700"></div>
          <div class="h-2.5 w-20 rounded bg-dark-700/70"></div>
        </div>
      </div>

      <div class="surface-card p-5 space-y-4 animate-pulse">
        <div class="flex items-center justify-between">
          <div class="h-4 w-32 rounded bg-dark-700"></div>
          <div class="h-7 w-40 rounded bg-dark-700"></div>
        </div>
        <div class="h-32 rounded-xl bg-dark-700/40"></div>
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div v-for="idx in 3" :key="idx" class="surface-card p-4 space-y-3 animate-pulse">
          <div class="h-4 w-24 rounded bg-dark-700"></div>
          <div v-for="row in 5" :key="row" class="h-6 rounded bg-dark-700/50"></div>
        </div>
      </div>
    </template>

    <template v-else>
      <!-- 6 项可点击核心指标卡片 -->
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <button
          v-for="metric in metricCards"
          :key="metric.key"
          type="button"
          class="surface-card group p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          :class="activeFilter === metric.filter ? 'border-primary/70 ring-1 ring-primary/30 bg-primary/5' : ''"
          :aria-pressed="activeFilter === metric.filter"
          @click="handleCardClick(metric.filter)"
        >
          <div class="flex items-center justify-between gap-1">
            <span class="text-xs font-medium text-gray-400 group-hover:text-gray-200 transition-colors">
              {{ metric.label }}
            </span>
            <span
              v-if="activeFilter === metric.filter"
              class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary"
            >
              筛选中
            </span>
          </div>
          <div class="mt-2.5 flex min-w-0 items-baseline gap-1.5">
            <span class="truncate text-2xl font-bold tabular-nums" :class="metric.valueClass">
              {{ formatNumber(metric.value) }}
            </span>
            <span class="shrink-0 text-xs text-gray-500">{{ metric.unit }}</span>
          </div>
          <p class="mt-1.5 truncate text-[11px] text-gray-500 tabular-nums">
            {{ metric.hint }}
          </p>
        </button>
      </div>

      <!-- 近 14 天访问增量趋势 -->
      <div class="surface-card p-4 sm:p-5">
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-semibold text-white">近 14 天增量趋势</h3>
              <span class="text-xs text-gray-500 tabular-nums">
                今日 <strong class="font-semibold" :class="currentTrendMeta.textClass">+{{ formatNumber(todayMetricTotal) }}</strong>
                <span class="mx-1.5 text-dark-600">·</span>
                近 7 天 <strong class="font-semibold text-gray-300">+{{ formatNumber(last7dMetricTotal) }}</strong>
              </span>
            </div>
            <p v-if="activeDaySnapshot" class="mt-0.5 text-xs text-gray-500 tabular-nums">
              {{ activeDaySnapshot.date }} {{ currentTrendMeta.label }}：{{ formatNumber(activeDaySnapshot.value) }}
              <span v-if="!hasAnyDailyTraffic" class="ml-1 text-gray-500">（新产生的递增访问将自动按日汇总）</span>
            </p>
          </div>

          <div
            class="inline-flex self-start rounded-md border border-control-border bg-control p-0.5 text-xs sm:self-auto"
            role="tablist"
            aria-label="趋势指标切换"
          >
            <button
              v-for="opt in trendOptions"
              :key="opt.key"
              type="button"
              role="tab"
              :aria-selected="trendMetric === opt.key"
              class="rounded px-2.5 py-1 transition-colors"
              :class="trendMetric === opt.key
                ? 'bg-primary/15 text-primary font-medium'
                : 'text-gray-500 hover:text-gray-200'"
              @click="trendMetric = opt.key"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div
          v-if="dailySeries.length"
          class="mt-4 grid grid-cols-[repeat(14,minmax(0,1fr))] items-end gap-1.5 sm:gap-2 h-32 pt-4 px-1"
          @mouseleave="hoveredDay = null"
        >
          <button
            v-for="(day, index) in dailySeries"
            :key="day.date"
            type="button"
            class="group flex h-full flex-col items-center justify-end gap-1.5 focus:outline-none"
            :title="`${day.date} ${currentTrendMeta.label}: ${formatNumber(day.value)}`"
            @mouseenter="hoveredDay = day.date"
            @focus="hoveredDay = day.date"
          >
            <div class="relative flex w-full flex-1 items-end justify-center">
              <div
                class="w-full max-w-7 rounded-t transition-all duration-200"
                :class="[
                  day.value > 0 ? currentTrendMeta.barClass : 'bg-dark-700/70',
                  hoveredDay === day.date ? 'opacity-100 ring-2 ring-primary/40' : 'opacity-80 group-hover:opacity-100'
                ]"
                :style="{ height: getTrendBarHeight(day.value) }"
              ></div>
            </div>
            <span
              class="text-[10px] tabular-nums leading-none transition-colors"
              :class="[
                hoveredDay === day.date ? 'text-primary font-semibold' : 'text-gray-500',
                index % 2 === 1 ? 'hidden sm:inline' : ''
              ]"
            >
              {{ day.shortDate }}
            </span>
          </button>
        </div>
      </div>

      <!-- 三栏深度洞察：热门页面 / 目录分布 / 最近活跃 -->
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <!-- 热门页面 -->
        <div class="surface-card overflow-hidden">
          <div class="flex items-center justify-between border-b border-dark-700/60 px-4 py-3">
            <h3 class="text-sm font-semibold text-white">热门页面 Top 8</h3>
            <span class="text-[11px] text-gray-500">点击定位</span>
          </div>
          <div v-if="summary?.topPages?.length" class="divide-y divide-dark-700/50">
            <button
              v-for="(item, index) in summary.topPages"
              :key="item.target"
              type="button"
              class="relative block w-full px-4 py-2.5 text-left transition-colors hover:bg-dark-700/30 focus-visible:outline-none focus-visible:bg-dark-700/40"
              @click="emit('select-target', item.target)"
            >
              <div
                class="pointer-events-none absolute inset-y-1 left-0 rounded-r bg-primary/10"
                :style="{ width: getBarWidth(item.count, topPageMaximum) }"
              ></div>
              <div class="relative flex min-w-0 items-center justify-between gap-3">
                <div class="flex min-w-0 items-center gap-2">
                  <span class="w-4 shrink-0 text-[11px] font-semibold text-gray-500 tabular-nums">
                    {{ index + 1 }}
                  </span>
                  <span class="truncate font-mono text-xs text-gray-200" :title="item.target">
                    {{ item.target }}
                  </span>
                </div>
                <span class="shrink-0 text-xs font-semibold text-primary tabular-nums">
                  {{ formatNumber(item.count) }}
                </span>
              </div>
            </button>
          </div>
          <div v-else class="px-4 py-8 text-center text-xs text-gray-500">暂无页面计数</div>
        </div>

        <!-- 目录 / 前缀热度分布 -->
        <div class="surface-card overflow-hidden">
          <div class="flex items-center justify-between border-b border-dark-700/60 px-4 py-3">
            <h3 class="text-sm font-semibold text-white">目录 / 前缀分布</h3>
            <span class="text-[11px] text-gray-500">按一级路径聚合</span>
          </div>
          <div v-if="summary?.pathGroups?.length" class="divide-y divide-dark-700/50">
            <button
              v-for="group in summary.pathGroups"
              :key="group.prefix"
              type="button"
              class="relative block w-full px-4 py-2.5 text-left transition-colors hover:bg-dark-700/30 focus-visible:outline-none focus-visible:bg-dark-700/40"
              :class="activePrefix === group.prefix ? 'bg-primary/10' : ''"
              @click="handlePrefixClick(group.prefix)"
            >
              <div
                class="pointer-events-none absolute inset-y-1 left-0 rounded-r bg-primary/10"
                :style="{ width: getBarWidth(group.count, pathGroupMaximum) }"
              ></div>
              <div class="relative flex min-w-0 items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="truncate font-mono text-xs text-gray-200" :title="group.label">
                      {{ group.label }}
                    </span>
                    <span
                      v-if="activePrefix === group.prefix"
                      class="rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                    >
                      已过滤
                    </span>
                  </div>
                  <p class="mt-0.5 text-[11px] text-gray-500 tabular-nums">
                    {{ formatNumber(group.pages) }} 个页面 · 占比 {{ group.share }}%
                  </p>
                </div>
                <span class="shrink-0 text-xs font-semibold text-primary tabular-nums">
                  {{ formatNumber(group.count) }}
                </span>
              </div>
            </button>
          </div>
          <div v-else class="px-4 py-8 text-center text-xs text-gray-500">暂无路径分组数据</div>
        </div>

        <!-- 最近活跃 -->
        <div class="surface-card overflow-hidden">
          <div class="flex items-center justify-between border-b border-dark-700/60 px-4 py-3">
            <h3 class="text-sm font-semibold text-white">最近活跃</h3>
            <span class="text-[11px] text-gray-500">按最后更新排序</span>
          </div>
          <div v-if="summary?.recentlyActive?.length" class="divide-y divide-dark-700/50">
            <button
              v-for="item in summary.recentlyActive"
              :key="item.target"
              type="button"
              class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-dark-700/30 focus-visible:outline-none focus-visible:bg-dark-700/40"
              @click="emit('select-target', item.target)"
            >
              <span class="truncate font-mono text-xs text-gray-200" :title="item.target">
                {{ item.target }}
              </span>
              <div class="text-right">
                <p class="text-xs font-semibold text-success tabular-nums">{{ formatNumber(item.count) }}</p>
                <p
                  class="mt-0.5 text-[11px] text-gray-500 tabular-nums"
                  :title="formatDate(item.updated_at)"
                >
                  {{ formatRelativeTime(item.updated_at) }}
                </p>
              </div>
            </button>
          </div>
          <div v-else class="px-4 py-8 text-center text-xs text-gray-500">暂无活跃页面</div>
        </div>
      </div>
    </template>
  </section>
</template>
