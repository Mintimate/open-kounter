<script setup>
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'

import BaseSelect from '../common/BaseSelect.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import CounterLoader from '../common/CounterLoader.vue'

import { createLatestRequest } from '../../utils/latestRequest.js'
import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['summary', 'load-state', 'filter-change', 'prefix-change'])
const latestRequest = createLatestRequest()
const numberFormatter = new Intl.NumberFormat('zh-CN')

const counters = ref([])
const currentPage = ref(1)
const pageSize = ref(20)
const totalPages = ref(0)
const totalItems = ref(0)
const allTotal = ref(0)
const searchQuery = ref('')
const filterOption = ref('all')
const prefixFilter = ref('')
const sortOption = ref('updated_at:desc')
const loading = ref(false)
const error = ref('')
let searchTimer = null
let skipNextSearchWatch = false
let copyTimer = null

// Copy feedback
const copiedTarget = ref('')

// Selection & batch delete state
const selectedTargets = ref([])
const showBatchDeleteModal = ref(false)
const batchDeleteLoading = ref(false)
const batchDeleteError = ref('')

// Edit / Create modal state
const showEditModal = ref(false)
const isCreateMode = ref(false)
const editingTarget = ref('')
const editValue = ref(0)
const editLoading = ref(false)
const editError = ref('')

// Single delete confirm state
const showDeleteModal = ref(false)
const deletingTarget = ref('')
const deleteLoading = ref(false)
const deleteError = ref('')

const filterTabs = [
  { value: 'all', label: '全部' },
  { value: 'pages', label: '页面计数' },
  { value: 'site', label: '全站指标' },
  { value: 'active24h', label: '24h 活跃' },
  { value: 'stale', label: '30 天未活跃' },
  { value: 'zero', label: '零值' }
]

const sortOptions = [
  { value: 'updated_at:desc', label: '最近更新' },
  { value: 'updated_at:asc', label: '最早更新' },
  { value: 'count:desc', label: '计数从高到低' },
  { value: 'count:asc', label: '计数从低到高' },
  { value: 'target:asc', label: 'Key A-Z' },
  { value: 'target:desc', label: 'Key Z-A' },
  { value: 'created_at:desc', label: '最近创建' },
  { value: 'created_at:asc', label: '最早创建' }
]

const pageSizeOptions = [
  { value: 10, label: '10 条/页' },
  { value: 20, label: '20 条/页' },
  { value: 50, label: '50 条/页' },
  { value: 100, label: '100 条/页' }
]

const hasActiveCriteria = computed(() => (
  Boolean(searchQuery.value.trim()) || filterOption.value !== 'all' || Boolean(prefixFilter.value)
))

const prefixDisplayLabel = computed(() => {
  if (!prefixFilter.value) return ''
  if (prefixFilter.value === '__custom__') return '自定义 Key'
  if (prefixFilter.value === '/') return '/ (首页)'
  return prefixFilter.value
})

const allPageSelected = computed(() => (
  counters.value.length > 0 && counters.value.every((item) => selectedTargets.value.includes(item.target))
))

const pageRangeText = computed(() => {
  if (totalItems.value === 0) return '0 条'
  const start = (currentPage.value - 1) * pageSize.value + 1
  const end = Math.min(totalItems.value, start + counters.value.length - 1)
  return `第 ${start}-${end} 条 / 共 ${numberFormatter.format(totalItems.value)} 条`
})

const loadCounters = () => latestRequest.run(async (signal) => {
  const [sortBy, sortOrder] = sortOption.value.split(':')
  const response = await fetch('/api/counter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${props.token}` },
    signal,
    body: JSON.stringify({
      action: 'list',
      page: currentPage.value,
      pageSize: pageSize.value,
      query: searchQuery.value,
      filter: filterOption.value,
      prefix: prefixFilter.value,
      sortBy,
      sortOrder,
      includeSummary: true
    })
  })
  if (!response.ok) throw new Error('列表加载失败，请重试')
  const result = await response.json()
  if (result.code !== 0) throw new Error(result.message || '列表加载失败')
  return result.data
}, {
  onStart: () => {
    loading.value = true
    error.value = ''
    emit('load-state', { loading: true, error: '' })
  },
  onSuccess: (data) => {
    counters.value = data.items
    totalPages.value = data.totalPages
    totalItems.value = data.total
    allTotal.value = data.allTotal
    // 仅保留当前页仍存在的已选项，避免误删不可见项
    const currentSet = new Set(data.items.map((item) => item.target))
    selectedTargets.value = selectedTargets.value.filter((target) => currentSet.has(target))
    emit('summary', data.summary)
    if (totalPages.value > 0 && currentPage.value > totalPages.value) {
      currentPage.value = totalPages.value
      return loadCounters()
    }
  },
  onError: (cause) => { error.value = cause.message },
  onFinally: () => {
    loading.value = false
    emit('load-state', { loading: false, error: error.value })
  }
})

const applyFilter = (nextFilter) => {
  const normalized = filterTabs.some((tab) => tab.value === nextFilter) ? nextFilter : 'all'
  filterOption.value = normalized
  if (normalized === 'site' && prefixFilter.value) {
    prefixFilter.value = ''
    emit('prefix-change', '')
  }
  currentPage.value = 1
  selectedTargets.value = []
  emit('filter-change', normalized)
  loadCounters()
}

const applyPrefix = (nextPrefix) => {
  prefixFilter.value = nextPrefix || ''
  if (prefixFilter.value && filterOption.value === 'site') {
    filterOption.value = 'pages'
    emit('filter-change', 'pages')
  }
  currentPage.value = 1
  selectedTargets.value = []
  emit('prefix-change', prefixFilter.value)
  loadCounters()
}

const focusTarget = (targetKey) => {
  if (searchTimer) clearTimeout(searchTimer)
  const nextQuery = targetKey || ''
  skipNextSearchWatch = nextQuery !== searchQuery.value
  filterOption.value = 'all'
  prefixFilter.value = ''
  searchQuery.value = nextQuery
  currentPage.value = 1
  selectedTargets.value = []
  emit('filter-change', 'all')
  emit('prefix-change', '')
  loadCounters()
}

const resetAllCriteria = () => {
  if (searchTimer) clearTimeout(searchTimer)
  skipNextSearchWatch = Boolean(searchQuery.value)
  searchQuery.value = ''
  filterOption.value = 'all'
  prefixFilter.value = ''
  currentPage.value = 1
  selectedTargets.value = []
  emit('filter-change', 'all')
  emit('prefix-change', '')
  loadCounters()
}

const handlePageSizeChange = () => {
  currentPage.value = 1
  selectedTargets.value = []
  loadCounters()
}

const handleSortChange = () => {
  currentPage.value = 1
  selectedTargets.value = []
  loadCounters()
}

const toggleSelectTarget = (target) => {
  if (selectedTargets.value.includes(target)) {
    selectedTargets.value = selectedTargets.value.filter((item) => item !== target)
  } else {
    selectedTargets.value = [...selectedTargets.value, target]
  }
}

const toggleSelectAllOnPage = () => {
  if (allPageSelected.value) {
    selectedTargets.value = []
  } else {
    selectedTargets.value = counters.value.map((item) => item.target)
  }
}

const copyTargetKey = async (target) => {
  try {
    await navigator.clipboard.writeText(target)
    copiedTarget.value = target
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedTarget.value = ''
    }, 1500)
  } catch {
    error.value = '复制失败，请手动选择复制'
  }
}

const requestDelete = (targetKey) => {
  deletingTarget.value = targetKey
  deleteError.value = ''
  showDeleteModal.value = true
}

const confirmDelete = async () => {
  const targetKey = deletingTarget.value
  if (!targetKey) return

  deleteLoading.value = true
  deleteError.value = ''
  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({
        action: 'delete',
        target: targetKey
      })
    })

    if (data.code === 0) {
      showDeleteModal.value = false
      deletingTarget.value = ''
      selectedTargets.value = selectedTargets.value.filter((item) => item !== targetKey)
      loadCounters()
    } else {
      deleteError.value = data.message || '删除失败'
    }
  } catch (e) {
    deleteError.value = e.message || '删除失败'
  } finally {
    deleteLoading.value = false
  }
}

const openBatchDeleteModal = () => {
  batchDeleteError.value = ''
  showBatchDeleteModal.value = true
}

const confirmBatchDelete = async () => {
  if (selectedTargets.value.length === 0) return

  batchDeleteLoading.value = true
  batchDeleteError.value = ''
  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({
        action: 'batch_delete',
        targets: selectedTargets.value
      })
    })

    if (data.code === 0) {
      showBatchDeleteModal.value = false
      selectedTargets.value = []
      loadCounters()
    } else {
      batchDeleteError.value = data.message || '批量删除失败'
    }
  } catch (e) {
    batchDeleteError.value = e.message || '批量删除失败'
  } finally {
    batchDeleteLoading.value = false
  }
}

const openCreateModal = () => {
  isCreateMode.value = true
  editingTarget.value = ''
  editValue.value = 0
  editError.value = ''
  showEditModal.value = true
}

const openEditModal = (item) => {
  isCreateMode.value = false
  editingTarget.value = item.target
  editValue.value = item.count
  editError.value = ''
  showEditModal.value = true
}

const closeEditModal = () => {
  if (editLoading.value) return
  showEditModal.value = false
}

const handleModalKeydown = (event) => {
  if (event.key === 'Escape' && showEditModal.value && !editLoading.value) {
    event.preventDefault()
    closeEditModal()
  }
}

watch(showEditModal, (visible) => {
  if (visible) {
    window.addEventListener('keydown', handleModalKeydown)
  } else {
    window.removeEventListener('keydown', handleModalKeydown)
  }
})

const parseSafeCount = (raw) => {
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw)
  return NaN
}

const updateCounter = async () => {
  editError.value = ''

  const targetKey = editingTarget.value
  if (typeof targetKey !== 'string' || !targetKey.trim() || targetKey.length > 2048) {
    editError.value = '请输入有效的 Target Key（非空白且不超过 2048 字符）'
    return
  }

  const parsedCount = parseSafeCount(editValue.value)
  if (!Number.isSafeInteger(parsedCount) || parsedCount < 0) {
    editError.value = '请输入非负安全整数'
    return
  }

  editLoading.value = true
  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({
        action: 'set',
        target: targetKey,
        value: parsedCount
      })
    })

    if (data.code === 0) {
      showEditModal.value = false
      loadCounters()
    } else {
      editError.value = data.message || '保存失败'
    }
  } catch (e) {
    editError.value = '保存失败：' + e.message
  } finally {
    editLoading.value = false
  }
}

const goToPage = (page) => {
  if (page < 1 || page > totalPages.value) return
  currentPage.value = page
  selectedTargets.value = []
  loadCounters()
}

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

onMounted(() => {
  loadCounters()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleModalKeydown)
})

onUnmounted(() => {
  latestRequest.cancel()
  if (searchTimer) clearTimeout(searchTimer)
  if (copyTimer) clearTimeout(copyTimer)
})

watch(searchQuery, () => {
  if (skipNextSearchWatch) {
    skipNextSearchWatch = false
    return
  }
  latestRequest.cancel()
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    currentPage.value = 1
    selectedTargets.value = []
    loadCounters()
  }, 300)
})

watch(() => props.token, loadCounters)

defineExpose({ loadCounters, applyFilter, applyPrefix, focusTarget })
</script>

<template>
  <div class="surface-card relative">
    <Transition name="fade">
      <div v-if="loading" class="absolute inset-0 rounded-2xl bg-dark-900/50 z-20 flex items-center justify-center backdrop-blur-[2px]">
        <CounterLoader size="sm" label="正在同步计数..." />
      </div>
    </Transition>

    <!-- 顶部标题与筛选工具栏 -->
    <div class="flex flex-col gap-3 border-b border-dark-700/60 p-4 sm:p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="text-base font-semibold text-white">计数器列表</h3>
          <p class="mt-0.5 text-xs text-gray-500 tabular-nums">
            {{ hasActiveCriteria
              ? `筛选命中 ${formatNumber(totalItems)} 条（总计 ${formatNumber(allTotal)} 条）`
              : `共 ${formatNumber(allTotal)} 条计数器` }}
          </p>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="button-primary button-compact"
            :disabled="loading"
            @click="openCreateModal"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
            </svg>
            <span>新增 / 设定计数</span>
          </button>
          <button
            type="button"
            class="button-secondary button-compact shrink-0"
            :disabled="loading"
            @click="loadCounters"
          >
            {{ loading ? '加载中...' : '刷新' }}
          </button>
        </div>
      </div>

      <!-- 状态过滤胶囊 + 目录过滤标签 -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="计数器状态筛选">
          <button
            v-for="tab in filterTabs"
            :key="tab.value"
            type="button"
            class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="filterOption === tab.value
              ? 'border-primary/50 bg-primary/15 text-primary'
              : 'border-control-border bg-control text-gray-400 hover:border-control-border-hover hover:text-gray-200'"
            @click="applyFilter(tab.value)"
          >
            {{ tab.label }}
          </button>

          <button
            v-if="prefixFilter"
            type="button"
            class="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-mono text-primary hover:bg-primary/20 transition-colors"
            title="点击移除目录过滤"
            @click="applyPrefix('')"
          >
            <span>目录: {{ prefixDisplayLabel }}</span>
            <span aria-hidden="true">&times;</span>
          </button>
        </div>

        <button
          v-if="hasActiveCriteria"
          type="button"
          class="text-xs text-gray-400 hover:text-primary transition-colors"
          @click="resetAllCriteria"
        >
          清除全部筛选
        </button>
      </div>

      <!-- 搜索与排序栏 -->
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索 Target Key（例如 /posts/ 或 site-pv）"
          class="form-control field-compact min-w-0"
        />
        <BaseSelect
          v-model="sortOption"
          :options="sortOptions"
          aria-label="排序方式"
          min-width-class="sm:min-w-36"
          :disabled="loading"
          @change="handleSortChange"
        />
        <BaseSelect
          v-model="pageSize"
          :options="pageSizeOptions"
          aria-label="每页条数"
          min-width-class="sm:min-w-28"
          :disabled="loading"
          @change="handlePageSizeChange"
        />
      </div>

      <!-- 批量操作提示栏 -->
      <div
        v-if="selectedTargets.length > 0"
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2"
      >
        <span class="text-xs font-medium text-primary tabular-nums">
          已勾选当前页 {{ selectedTargets.length }} 个计数器
        </span>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="button-secondary button-compact"
            @click="selectedTargets = []"
          >
            取消选择
          </button>
          <button
            type="button"
            class="button-danger button-compact"
            :disabled="loading"
            @click="openBatchDeleteModal"
          >
            批量删除 ({{ selectedTargets.length }})
          </button>
        </div>
      </div>
    </div>

    <div v-if="error" class="m-4 p-3 bg-red-500/10 border border-red-500/20 text-red-400 rounded-xl text-xs">
      {{ error }}
    </div>

    <!-- 桌面端表格视图 -->
    <div class="hidden md:block overflow-x-auto">
      <table class="w-full text-left border-collapse table-fixed">
        <thead>
          <tr class="bg-dark-900/50 border-b border-dark-700/60 text-xs uppercase text-gray-400">
            <th class="pl-5 pr-2 py-3 w-10">
              <input
                type="checkbox"
                class="h-4 w-4 rounded border-field-border bg-field accent-primary cursor-pointer"
                :checked="allPageSelected"
                :disabled="counters.length === 0 || loading"
                aria-label="全选本页计数器"
                @change="toggleSelectAllOnPage"
              />
            </th>
            <th class="px-3 py-3 font-medium">Target Key</th>
            <th class="px-4 py-3 font-medium w-32 text-right">计数</th>
            <th class="px-4 py-3 font-medium w-44">创建时间</th>
            <th class="px-4 py-3 font-medium w-44">最近更新</th>
            <th class="pl-4 pr-5 py-3 font-medium text-right w-32">操作</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-dark-700/50 relative transition-opacity duration-200" :class="{ 'opacity-50': loading }">
          <tr
            v-for="item in counters"
            :key="item.target"
            class="hover:bg-dark-700/30 transition-colors group"
            :class="{ 'bg-primary/5': selectedTargets.includes(item.target) }"
          >
            <td class="pl-5 pr-2 py-3">
              <input
                type="checkbox"
                class="h-4 w-4 rounded border-field-border bg-field accent-primary cursor-pointer"
                :checked="selectedTargets.includes(item.target)"
                :aria-label="`选择 ${item.target}`"
                @change="toggleSelectTarget(item.target)"
              />
            </td>
            <td class="px-3 py-3">
              <div class="flex items-center gap-2 min-w-0">
                <span class="font-mono text-primary text-sm truncate" :title="item.target">{{ item.target }}</span>
                <button
                  type="button"
                  class="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-gray-500 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-control hover:text-gray-200 transition-all"
                  :title="`复制 ${item.target}`"
                  @click="copyTargetKey(item.target)"
                >
                  {{ copiedTarget === item.target ? '已复制' : '复制' }}
                </button>
              </div>
            </td>
            <td class="px-4 py-3 font-bold text-green-400 text-right tabular-nums truncate" :title="String(item.count)">
              {{ formatNumber(item.count) }}
            </td>
            <td class="px-4 py-3 text-xs text-gray-400 whitespace-nowrap tabular-nums">
              {{ formatDate(item.created_at) }}
            </td>
            <td class="px-4 py-3 text-xs text-gray-400 whitespace-nowrap tabular-nums" :title="formatDate(item.updated_at)">
              <span>{{ formatRelativeTime(item.updated_at) }}</span>
              <span class="block text-[11px] text-gray-500">{{ formatDate(item.updated_at) }}</span>
            </td>
            <td class="pl-4 pr-5 py-3 text-right space-x-2.5 whitespace-nowrap">
              <button
                type="button"
                class="text-xs font-medium text-primary hover:text-primary-hover hover:underline disabled:opacity-50"
                :disabled="loading"
                @click="openEditModal(item)"
              >
                编辑
              </button>
              <button
                type="button"
                class="text-xs font-medium text-danger hover:text-danger-hover hover:underline disabled:opacity-50"
                :disabled="loading"
                @click="requestDelete(item.target)"
              >
                删除
              </button>
            </td>
          </tr>
          <tr v-if="counters.length === 0 && !loading">
            <td colspan="6" class="px-4 py-10 text-center text-gray-500 text-xs">
              {{ hasActiveCriteria ? '没有符合当前筛选条件的计数器。' : '暂无数据。计数器将在首次访问或手动设定时创建。' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 移动端紧凑卡片列表视图 -->
    <div class="md:hidden divide-y divide-dark-700/50" :class="{ 'opacity-50': loading }">
      <div
        v-if="counters.length > 0"
        class="flex items-center justify-between bg-dark-900/40 px-4 py-2 text-xs text-gray-400"
      >
        <label class="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            class="h-4 w-4 rounded border-field-border bg-field accent-primary"
            :checked="allPageSelected"
            :disabled="loading"
            @change="toggleSelectAllOnPage"
          />
          <span>全选本页</span>
        </label>
        <span class="tabular-nums">{{ pageRangeText }}</span>
      </div>

      <div
        v-for="item in counters"
        :key="item.target"
        class="p-4 space-y-2.5"
        :class="{ 'bg-primary/5': selectedTargets.includes(item.target) }"
      >
        <div class="flex items-start justify-between gap-3">
          <label class="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
            <input
              type="checkbox"
              class="mt-0.5 h-4 w-4 shrink-0 rounded border-field-border bg-field accent-primary"
              :checked="selectedTargets.includes(item.target)"
              @change="toggleSelectTarget(item.target)"
            />
            <span class="font-mono text-sm text-primary break-all leading-snug">{{ item.target }}</span>
          </label>
          <span class="shrink-0 rounded-md bg-green-500/10 border border-green-500/20 px-2 py-0.5 text-xs font-bold text-green-400 tabular-nums">
            {{ formatNumber(item.count) }}
          </span>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pl-6 text-[11px] text-gray-500">
          <span class="tabular-nums" :title="formatDate(item.updated_at)">
            更新于 {{ formatRelativeTime(item.updated_at) }}
          </span>
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="text-gray-400 hover:text-gray-200"
              @click="copyTargetKey(item.target)"
            >
              {{ copiedTarget === item.target ? '已复制' : '复制' }}
            </button>
            <button
              type="button"
              class="font-medium text-primary"
              :disabled="loading"
              @click="openEditModal(item)"
            >
              编辑
            </button>
            <button
              type="button"
              class="font-medium text-danger"
              :disabled="loading"
              @click="requestDelete(item.target)"
            >
              删除
            </button>
          </div>
        </div>
      </div>

      <div v-if="counters.length === 0 && !loading" class="px-4 py-10 text-center text-gray-500 text-xs">
        {{ hasActiveCriteria ? '没有符合当前筛选条件的计数器。' : '暂无数据。计数器将在首次访问或手动设定时创建。' }}
      </div>
    </div>

    <!-- 分页栏 -->
    <div
      v-if="totalItems > 0"
      class="px-4 sm:px-5 py-3 border-t border-dark-700/60 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <span class="hidden sm:inline text-xs text-gray-500 tabular-nums">
        {{ pageRangeText }}
      </span>
      <div class="flex items-center justify-center gap-2">
        <button
          type="button"
          class="button-secondary button-compact"
          :disabled="currentPage === 1 || loading"
          @click="goToPage(1)"
        >
          首页
        </button>
        <button
          type="button"
          class="button-secondary button-compact"
          :disabled="currentPage === 1 || loading"
          @click="goToPage(currentPage - 1)"
        >
          上一页
        </button>
        <span class="px-2 text-xs text-gray-400 tabular-nums">
          {{ currentPage }} / {{ totalPages }}
        </span>
        <button
          type="button"
          class="button-secondary button-compact"
          :disabled="currentPage === totalPages || loading"
          @click="goToPage(currentPage + 1)"
        >
          下一页
        </button>
        <button
          type="button"
          class="button-secondary button-compact"
          :disabled="currentPage === totalPages || loading"
          @click="goToPage(totalPages)"
        >
          末页
        </button>
      </div>
    </div>

    <!-- 新增 / 编辑计数器弹窗 -->
    <div
      v-if="showEditModal"
      class="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      :aria-label="isCreateMode ? '新增或设定计数器' : '修改计数器'"
      @click.self="closeEditModal"
    >
      <div class="surface-card p-6 w-full max-w-md space-y-4">
        <h3 class="text-lg font-semibold text-white">
          {{ isCreateMode ? '新增 / 设定计数器' : '修改计数器' }}
        </h3>

        <div>
          <label class="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">
            {{ isCreateMode ? 'Target Key' : 'Target Key（不可修改）' }}
          </label>
          <input
            v-model="editingTarget"
            type="text"
            :disabled="!isCreateMode || editLoading"
            maxlength="2048"
            placeholder="例如 /posts/hello-world/ 或 site-pv"
            class="form-control w-full px-3 py-2 text-base md:text-sm font-mono"
            @keyup.enter="updateCounter"
          />
        </div>

        <div>
          <label class="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">
            计数值
          </label>
          <input
            v-model="editValue"
            type="number"
            min="0"
            max="9007199254740991"
            step="1"
            :disabled="editLoading"
            class="form-control w-full px-3 py-2 text-base md:text-sm tabular-nums"
            @keyup.enter="updateCounter"
          />
          <p class="text-xs text-gray-500 mt-1">支持 0 及正安全整数；若 Key 已存在将直接覆盖更新计数。</p>
        </div>

        <p v-if="editError" class="text-xs text-danger">{{ editError }}</p>

        <div class="flex justify-end gap-3 pt-2">
          <button
            type="button"
            class="button-secondary px-4 py-2 text-sm"
            :disabled="editLoading"
            @click="closeEditModal"
          >
            取消
          </button>
          <button
            type="button"
            class="button-primary px-4 py-2 text-sm"
            :disabled="editLoading"
            @click="updateCounter"
          >
            {{ editLoading ? '保存中...' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 单个删除确认弹窗 -->
    <ConfirmModal
      :show="showDeleteModal"
      title="删除计数器"
      variant="danger"
      :loading="deleteLoading"
      confirm-text="确认删除"
      @confirm="confirmDelete"
      @cancel="showDeleteModal = false"
      @update:show="showDeleteModal = $event"
    >
      <p class="text-sm text-gray-400">
        确定要删除计数器 <span class="font-mono text-primary break-all">{{ deletingTarget }}</span> 吗？该操作不可恢复。
      </p>
      <p v-if="deleteError" class="mt-3 text-xs text-danger">{{ deleteError }}</p>
    </ConfirmModal>

    <!-- 批量删除确认弹窗 -->
    <ConfirmModal
      :show="showBatchDeleteModal"
      title="批量删除计数器"
      variant="danger"
      :loading="batchDeleteLoading"
      confirm-text="确认批量删除"
      @confirm="confirmBatchDelete"
      @cancel="showBatchDeleteModal = false"
      @update:show="showBatchDeleteModal = $event"
    >
      <div class="space-y-3">
        <p class="text-sm text-gray-400 leading-relaxed">
          确定要永久删除选中的 <span class="font-bold text-red-400 tabular-nums">{{ selectedTargets.length }}</span> 个计数器吗？该操作不可恢复。
        </p>
        <div class="surface-subcard max-h-32 overflow-y-auto p-2.5 text-xs font-mono text-gray-300 space-y-1">
          <div v-for="key in selectedTargets.slice(0, 10)" :key="key" class="truncate">{{ key }}</div>
          <div v-if="selectedTargets.length > 10" class="text-gray-500">
            … 以及另外 {{ selectedTargets.length - 10 }} 项
          </div>
        </div>
        <p v-if="batchDeleteError" class="text-xs text-danger">{{ batchDeleteError }}</p>
      </div>
    </ConfirmModal>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
