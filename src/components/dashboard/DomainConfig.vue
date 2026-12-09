<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['change'])

const allowedDomains = ref([])
const newDomain = ref('')
const configLoading = ref(false)
const configError = ref('')
const configSuccess = ref('')
const lifecycleController = new AbortController()
let successTimer = null

const loadConfig = async () => {
  if (lifecycleController.signal.aborted) return
  configLoading.value = true
  configError.value = ''

  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'get_config'
      })
    })
    if (lifecycleController.signal.aborted) return

    if (data.code === 0) {
      allowedDomains.value = Array.isArray(data.data?.allowedDomains) ? data.data.allowedDomains : []
    } else {
      configError.value = data.message || '读取域名配置失败'
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) configError.value = e.message
  } finally {
    if (!lifecycleController.signal.aborted) configLoading.value = false
  }
}

const isValidHostname = (raw) => {
  if (!raw || /[\s/:@?#\\*]/.test(raw)) return false
  try {
    const url = new URL(`https://${raw}`)
    const hostname = url.hostname
    if (url.pathname !== '/' || hostname.length > 253) return false
    return hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  } catch {
    return false
  }
}

const isValidDomainEntry = (raw) => {
  const value = String(raw || '').trim()
  if (!value) return false
  if (value === '*') return true
  if (value.startsWith('*.')) return isValidHostname(value.slice(2))
  if (/^https?:\/\//i.test(value)) {
    if (!/^https?:\/\/[^/?#@]+\/?$/i.test(value) || /[\s\\]/.test(value)) return false
    try {
      const url = new URL(value)
      return !url.username && !url.password && url.pathname === '/' && !url.hostname.includes('*')
    } catch {
      return false
    }
  }
  return isValidHostname(value)
}

const formatDomainError = (message) => {
  if (message === 'Invalid allowed domain') {
    return '域名格式无效，请检查列表：支持域名（如 mintimate.cn）、通配子域（*.mintimate.cn）、完整来源（https://mintimate.cn）或 *'
  }
  return message || '保存配置失败'
}

const saveConfig = async () => {
  if (configLoading.value || lifecycleController.signal.aborted) return
  const invalidItem = allowedDomains.value.find((item) => !isValidDomainEntry(item))
  if (invalidItem !== undefined) {
    configError.value = `「${invalidItem}」格式无效：请填写域名（如 mintimate.cn）、通配子域（*.mintimate.cn）、完整来源（https://mintimate.cn）或 *`
    return
  }
  configLoading.value = true
  configError.value = ''
  configSuccess.value = ''

  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'set_config',
        allowedDomains: allowedDomains.value
      })
    })
    if (lifecycleController.signal.aborted) return

    if (data.code === 0) {
      allowedDomains.value = Array.isArray(data.data?.allowedDomains) ? data.data.allowedDomains : []
      configSuccess.value = '配置已保存'
      clearTimeout(successTimer)
      successTimer = setTimeout(() => {
        configSuccess.value = ''
      }, 2000)
      emit('change')
    } else {
      configError.value = formatDomainError(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) configError.value = formatDomainError(e.message)
  } finally {
    if (!lifecycleController.signal.aborted) configLoading.value = false
  }
}

const addDomain = () => {
  const value = newDomain.value.trim()
  if (!value) return
  if (!isValidDomainEntry(value)) {
    configError.value = `「${value}」格式无效：支持域名（如 mintimate.cn）、通配子域（*.mintimate.cn）、完整来源（https://mintimate.cn）或 *`
    return
  }
  configError.value = ''
  if (!allowedDomains.value.includes(value)) {
    allowedDomains.value.push(value)
    newDomain.value = ''
  }
}

const removeDomain = (index) => {
  allowedDomains.value.splice(index, 1)
}

onMounted(() => {
  loadConfig()
})

onBeforeUnmount(() => {
  lifecycleController.abort()
  clearTimeout(successTimer)
})

defineExpose({ loadConfig })
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between gap-2 mb-1">
      <h3 class="text-base font-semibold text-white">域名白名单</h3>
      <span
        class="px-2 py-0.5 rounded text-xs border"
        :class="allowedDomains.length > 0
          ? 'bg-primary/10 border-primary/20 text-primary'
          : 'bg-dark-700/60 border-dark-600/60 text-gray-400'"
      >
        {{ allowedDomains.length > 0 ? `已限制 ${allowedDomains.length} 项` : '允许全部来源' }}
      </span>
    </div>
    <p class="text-xs text-gray-500 mb-3">
      留空或 <code class="text-primary">*</code> 允许全部来源；支持域名（<code class="font-mono">example.com</code>）、通配子域（<code class="font-mono">*.example.com</code>）或完整来源（<code class="font-mono">https://example.com</code>）
    </p>

    <div class="space-y-3">
      <div class="flex flex-col sm:flex-row gap-2">
        <input 
          v-model="newDomain" 
          placeholder="example.com / *.example.com / https://example.com"
          @keyup.enter="addDomain"
          class="form-control field-compact min-w-0 flex-1"
        />
        <button 
          type="button"
          @click="addDomain" 
          :disabled="configLoading" 
          class="button-success button-compact w-full min-w-16 shrink-0 sm:w-auto"
        >
          添加
        </button>
      </div>

      <div class="space-y-2 max-h-32 overflow-y-auto pr-1">
        <div v-for="(domain, index) in allowedDomains" :key="index" class="group flex items-center justify-between rounded-lg border border-field-border bg-field p-1.5">
          <span class="text-xs font-mono text-gray-300 truncate">{{ domain }}</span>
          <button
            type="button"
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-danger/10 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/30"
            :aria-label="`移除域名 ${domain}`"
            :title="`移除 ${domain}`"
            @click="removeDomain(index)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path fill-rule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clip-rule="evenodd" />
            </svg>
          </button>
        </div>
        <div v-if="allowedDomains.length === 0" class="text-center py-2 text-xs text-gray-600">
          未配置（允许所有）
        </div>
      </div>

      <button 
        type="button"
        @click="saveConfig" 
        :disabled="configLoading" 
        class="button-secondary button-compact mt-1 w-full"
      >
        {{ configLoading ? '保存中...' : '保存配置' }}
      </button>

      <div v-if="configSuccess" class="text-xs text-success mt-1">{{ configSuccess }}</div>
      <div v-if="configError" class="text-xs text-danger mt-1">{{ configError }}</div>
    </div>
  </div>
</template>
