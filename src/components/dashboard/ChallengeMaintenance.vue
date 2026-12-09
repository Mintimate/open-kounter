<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])

const loading = ref(false)
const error = ref('')
const result = ref(null)
const lastCleanup = ref(null)
const scheduledEnabled = ref(false)
const lifecycleController = new AbortController()

const loadStatus = async () => {
  if (!props.token || lifecycleController.signal.aborted) return
  try {
    const response = await requestJson('/api/maintenance/challenges', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({ action: 'status' }),
      signal: lifecycleController.signal
    })
    if (lifecycleController.signal.aborted) return
    if (response.code === 0 && response.data) {
      lastCleanup.value = response.data.lastCleanup ?? null
      scheduledEnabled.value = response.data.scheduledEnabled === true
    }
  } catch {
    // Non-blocking status lookup; manual cleanup remains available.
  }
}

const runCleanup = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  error.value = ''

  try {
    const response = await requestJson('/api/maintenance/challenges', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({}),
      signal: lifecycleController.signal
    })
    if (lifecycleController.signal.aborted) return
    if (response.code === 0 && response.data) {
      result.value = response.data
      lastCleanup.value = { ...response.data, at: Date.now(), source: 'manual' }
    } else {
      error.value = response.message || '清理任务执行失败'
    }
  } catch (cause) {
    if (!lifecycleController.signal.aborted) {
      error.value = cause.message || '清理任务请求失败'
    }
  } finally {
    if (!lifecycleController.signal.aborted) {
      loading.value = false
    }
  }
}

const formatTime = (ts) => {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN')
}

onMounted(loadStatus)

onBeforeUnmount(() => {
  lifecycleController.abort()
})
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
      <h3 class="text-base font-semibold text-white">临时凭证清理</h3>
      <span
        v-if="result?.hasMore"
        class="px-2 py-0.5 rounded text-xs bg-amber-500/10 border border-amber-500/20 text-amber-400"
      >
        仍有待续扫批次
      </span>
      <span
        v-else
        class="px-2 py-0.5 rounded text-xs border"
        :class="scheduledEnabled
          ? 'bg-green-500/10 border-green-500/20 text-green-400'
          : 'bg-dark-700/60 border-dark-600/60 text-gray-400'"
      >
        {{ scheduledEnabled ? '每日定时清理已启用' : '仅手动清理' }}
      </span>
    </div>
    <p class="text-xs text-gray-500 mb-3">
      分批回收已过期 60 秒以上的 Passkey 临时 Challenge（每批最多 100 条），不影响已绑定的通行密钥与防重放记录。
    </p>

    <div class="space-y-3">
      <div v-if="lastCleanup" class="surface-subcard px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
        <span>
          上次{{ lastCleanup.source === 'scheduled' ? '自动定时' : '手动' }}清理：
          <span class="text-gray-200 tabular-nums">{{ formatTime(lastCleanup.at) }}</span>
        </span>
        <span class="tabular-nums">
          扫描 <strong class="text-white">{{ lastCleanup.scanned ?? 0 }}</strong> · 回收
          <strong class="text-success">{{ lastCleanup.deleted ?? 0 }}</strong>
        </span>
      </div>

      <button
        type="button"
        :disabled="loading"
        :class="result?.hasMore ? 'button-primary' : 'button-secondary'"
        class="button-compact w-full"
        @click="runCleanup"
      >
        <svg v-if="loading" class="animate-spin h-4 w-4 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
        </svg>
        <span>{{ loading ? '正在回收...' : (result?.hasMore ? '继续清理下一批' : '手动清理过期 Challenge') }}</span>
      </button>

      <div v-if="result" class="grid grid-cols-4 gap-2 text-center">
        <div class="surface-subcard px-2 py-2">
          <p class="text-[11px] text-gray-500">已扫描</p>
          <p class="mt-0.5 text-sm font-semibold text-white tabular-nums">{{ result.scanned }}</p>
        </div>
        <div class="surface-subcard px-2 py-2">
          <p class="text-[11px] text-gray-500">已删除</p>
          <p class="mt-0.5 text-sm font-semibold text-success tabular-nums">{{ result.deleted }}</p>
        </div>
        <div class="surface-subcard px-2 py-2">
          <p class="text-[11px] text-gray-500">已跳过</p>
          <p class="mt-0.5 text-sm font-semibold text-gray-300 tabular-nums">{{ result.skipped }}</p>
        </div>
        <div class="surface-subcard px-2 py-2">
          <p class="text-[11px] text-gray-500">失败</p>
          <p class="mt-0.5 text-sm font-semibold tabular-nums" :class="result.failed > 0 ? 'text-danger' : 'text-gray-400'">
            {{ result.failed }}
          </p>
        </div>
      </div>

      <div v-if="error" class="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">
        {{ error }}
      </div>
    </div>
  </div>
</template>
