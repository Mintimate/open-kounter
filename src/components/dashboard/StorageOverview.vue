<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['storage-mode'])

const loading = ref(true)
const error = ref('')
const info = ref(null)
const lifecycleController = new AbortController()
let activeController = null

const isPostgres = computed(() => info.value?.storageMode === 'postgresql')
const modeTitle = computed(() => {
  if (!info.value?.storageMode) return '正在读取...'
  return isPostgres.value ? 'Makers PostgreSQL' : 'EdgeOne Blob'
})
const modeBadgeText = computed(() => {
  if (!info.value?.storageMode) return '检测中'
  return isPostgres.value ? 'PostgreSQL 关系型事务' : 'Blob 强一致文档'
})
const modeDescription = computed(() => {
  if (!info.value) return ''
  return isPostgres.value
    ? '计数、访问趋势与登录凭证保存在当前绑定的 PostgreSQL 数据库中。'
    : '计数、访问趋势与登录凭证保存在当前绑定的 Blob Store 中。'
})

const loadStorageInfo = async () => {
  if (!props.token || lifecycleController.signal.aborted) return
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  loading.value = true
  error.value = ''

  try {
    const response = await requestJson('/api/auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({ action: 'get_storage_info' }),
      signal: controller.signal
    })
    if (controller.signal.aborted || lifecycleController.signal.aborted || controller !== activeController) return
    if (response.code === 0 && ['blob', 'postgresql'].includes(response.data?.storageMode)) {
      info.value = response.data
      emit('storage-mode', response.data.storageMode)
    } else {
      error.value = response.message || '读取存储状态失败'
    }
  } catch (cause) {
    if (!controller.signal.aborted && !lifecycleController.signal.aborted) {
      error.value = cause.message || '读取存储状态请求失败'
    }
  } finally {
    if (!controller.signal.aborted && !lifecycleController.signal.aborted && controller === activeController) {
      loading.value = false
    }
  }
}

defineExpose({ loadStorageInfo })

onMounted(loadStorageInfo)

onBeforeUnmount(() => {
  lifecycleController.abort()
  activeController?.abort()
})
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-1.5">
      <div class="flex items-center gap-2">
        <h3 class="text-base font-semibold text-white">当前存储引擎</h3>
        <span v-if="info"
          class="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium"
          :class="isPostgres
            ? 'border-primary/30 bg-primary/10 text-primary'
            : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-current"></span>
          {{ modeBadgeText }}
        </span>
      </div>

      <button
        type="button"
        class="button-secondary button-compact"
        :disabled="loading"
        title="刷新存储状态"
        @click="loadStorageInfo"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="h-3.5 w-3.5"
          :class="loading ? 'animate-spin' : ''"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        <span>刷新</span>
      </button>
    </div>

    <div v-if="loading && !info" role="status" class="py-3 text-sm text-gray-400">正在读取存储状态…</div>
    <div v-if="info" class="surface-subcard p-3 mb-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <svg v-if="isPostgres" xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-primary shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
          </svg>
          <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-emerald-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
          </svg>
          <span class="text-sm font-semibold text-white">{{ modeTitle }}</span>
        </div>
        <code class="text-[11px] font-mono text-gray-400">
          OPEN_KOUNTER_STORAGE={{ info.storageMode }}
        </code>
      </div>
      <p class="mt-2 text-xs text-gray-400 leading-relaxed">
        {{ modeDescription }}
      </p>
    </div>

    <div v-if="info" class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
      <div class="surface-subcard px-2.5 py-2">
        <p class="text-[11px] text-gray-500">Passkey 凭证</p>
        <p class="mt-0.5 text-sm font-semibold text-white tabular-nums">{{ info.passkeyCount }} 把</p>
      </div>
      <div class="surface-subcard px-2.5 py-2">
        <p class="text-[11px] text-gray-500">OIDC 绑定</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums" :class="info.oidcConfigured ? 'text-white' : 'text-gray-500'">
          {{ info.oidcConfigured ? `${info.oidcBoundCount} 个` : '未配置变量' }}
        </p>
      </div>
      <div class="surface-subcard px-2.5 py-2">
        <p class="text-[11px] text-gray-500">来源白名单</p>
        <p class="mt-0.5 text-sm font-semibold text-white tabular-nums">
          {{ info.allowedDomainCount > 0 ? `${info.allowedDomainCount} 项` : '不限来源' }}
        </p>
      </div>
      <div class="surface-subcard px-2.5 py-2">
        <p class="text-[11px] text-gray-500">Token 策略</p>
        <p class="mt-0.5 text-xs font-semibold leading-5" :class="info.hasAdminToken ? 'text-amber-400' : 'text-gray-300'">
          {{ info.hasAdminToken ? '环境变量优先' : '存储持久化' }}
        </p>
      </div>
    </div>

    <div v-if="error" class="mt-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">
      {{ error }}
    </div>
  </div>
</template>
