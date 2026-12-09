<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['change'])

const activeSection = ref('domains') // 'domains' | 'ignored'
const allowedDomains = ref([])
const ignoredTargets = ref([])
const newDomain = ref('')
const newIgnored = ref('')
const configLoading = ref(false)
const configError = ref('')
const configSuccess = ref('')
const lifecycleController = new AbortController()
let successTimer = null

const COMMON_IGNORE_PRESETS = ['/404', '/.env', '*.php', '*.asp', '/wp-admin/*', '/wp-login.php']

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

const isValidIgnoredEntry = (raw) => {
  const value = String(raw || '').trim()
  if (!value || value.length > 256 || /[\s\u0000-\u001f]/.test(value)) return false
  if (value === 'site-pv' || value === 'site-uv') return false
  const stars = (value.match(/\*/g) || []).length
  if (stars > 1) return false
  if (stars === 1 && (value === '*' || (!value.startsWith('*') && !value.endsWith('*')))) return false
  return true
}

const formatConfigError = (message) => {
  if (message === 'Invalid allowed domain') {
    return '域名格式无效，请检查列表：支持域名（如 mintimate.cn）、通配子域（*.mintimate.cn）、完整来源（https://mintimate.cn）或 *'
  }
  if (message === 'Cannot ignore reserved site counter') {
    return '不能忽略全站核心计数器（site-pv / site-uv）'
  }
  if (message === 'Invalid ignored target pattern') {
    return '忽略路径格式无效：支持精确路径（/404）、前缀通配（/admin/*）或后缀通配（*.php）'
  }
  return message || '保存配置失败'
}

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
      ignoredTargets.value = Array.isArray(data.data?.ignoredTargets) ? data.data.ignoredTargets : []
    } else {
      configError.value = data.message || '读取访问控制配置失败'
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) configError.value = e.message
  } finally {
    if (!lifecycleController.signal.aborted) configLoading.value = false
  }
}

const saveConfig = async () => {
  if (configLoading.value || lifecycleController.signal.aborted) return
  const invalidDomain = allowedDomains.value.find((item) => !isValidDomainEntry(item))
  if (invalidDomain !== undefined) {
    activeSection.value = 'domains'
    configError.value = `「${invalidDomain}」格式无效：请填写域名（如 mintimate.cn）、通配子域（*.mintimate.cn）、完整来源（https://mintimate.cn）或 *`
    return
  }
  const invalidIgnored = ignoredTargets.value.find((item) => !isValidIgnoredEntry(item))
  if (invalidIgnored !== undefined) {
    activeSection.value = 'ignored'
    configError.value = `「${invalidIgnored}」格式无效：支持精确路径（/404）、前缀通配（/admin/*）或后缀通配（*.php）`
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
        allowedDomains: allowedDomains.value,
        ignoredTargets: ignoredTargets.value
      })
    })
    if (lifecycleController.signal.aborted) return

    if (data.code === 0) {
      allowedDomains.value = Array.isArray(data.data?.allowedDomains) ? data.data.allowedDomains : []
      ignoredTargets.value = Array.isArray(data.data?.ignoredTargets) ? data.data.ignoredTargets : []
      configSuccess.value = '配置已保存'
      clearTimeout(successTimer)
      successTimer = setTimeout(() => {
        configSuccess.value = ''
      }, 2000)
      emit('change')
    } else {
      configError.value = formatConfigError(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) configError.value = formatConfigError(e.message)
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

const addIgnored = () => {
  const value = newIgnored.value.trim()
  if (!value) return
  if (!isValidIgnoredEntry(value)) {
    configError.value = value === 'site-pv' || value === 'site-uv'
      ? '不能忽略全站核心计数器（site-pv / site-uv）'
      : `「${value}」格式无效：支持精确路径（/404）、前缀通配（/admin/*）或后缀通配（*.php）`
    return
  }
  configError.value = ''
  if (!ignoredTargets.value.includes(value)) {
    ignoredTargets.value.push(value)
    newIgnored.value = ''
  }
}

const removeIgnored = (index) => {
  ignoredTargets.value.splice(index, 1)
}

const applyCommonIgnorePresets = () => {
  configError.value = ''
  for (const preset of COMMON_IGNORE_PRESETS) {
    if (!ignoredTargets.value.includes(preset)) {
      ignoredTargets.value.push(preset)
    }
  }
}

onMounted(loadConfig)

onBeforeUnmount(() => {
  lifecycleController.abort()
  clearTimeout(successTimer)
})

defineExpose({ loadConfig })
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
      <h3 class="text-base font-semibold text-white">访问控制与路径过滤</h3>
      <div class="inline-flex rounded-md border border-control-border bg-control p-0.5 text-xs">
        <button
          type="button"
          class="px-2 py-0.5 rounded transition-colors"
          :class="activeSection === 'domains' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
          @click="activeSection = 'domains'; configError = ''"
        >
          来源白名单 ({{ allowedDomains.length }})
        </button>
        <button
          type="button"
          class="px-2 py-0.5 rounded transition-colors"
          :class="activeSection === 'ignored' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
          @click="activeSection = 'ignored'; configError = ''"
        >
          忽略路径 ({{ ignoredTargets.length }})
        </button>
      </div>
    </div>

    <!-- Tab 1: 来源域名白名单 -->
    <div v-show="activeSection === 'domains'" class="space-y-3">
      <p class="text-xs text-gray-500">
        留空或 <code class="text-primary">*</code> 允许全部来源；支持域名（<code class="font-mono">example.com</code>）、通配子域（<code class="font-mono">*.example.com</code>）或完整来源（<code class="font-mono">https://example.com</code>）
      </p>

      <div class="flex flex-col sm:flex-row gap-2">
        <input
          v-model="newDomain"
          placeholder="example.com / *.example.com / https://example.com"
          class="form-control field-compact min-w-0 flex-1"
          @keyup.enter="addDomain"
        />
        <button
          type="button"
          :disabled="configLoading"
          class="button-success button-compact w-full min-w-16 shrink-0 sm:w-auto"
          @click="addDomain"
        >
          添加
        </button>
      </div>

      <div class="space-y-2 max-h-32 overflow-y-auto pr-1">
        <div v-for="(domain, index) in allowedDomains" :key="domain" class="group flex items-center justify-between rounded-lg border border-field-border bg-field p-1.5">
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
          未配置（允许所有来源）
        </div>
      </div>
    </div>

    <!-- Tab 2: 忽略路径规则（防脏数据） -->
    <div v-show="activeSection === 'ignored'" class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-gray-500">
          命中规则的递增请求不写入数据库；支持精确（<code class="font-mono">/404</code>）、前缀（<code class="font-mono">/admin/*</code>）或后缀（<code class="font-mono">*.php</code>）
        </p>
        <button
          type="button"
          class="text-xs text-primary hover:text-primary-hover transition-colors shrink-0"
          @click="applyCommonIgnorePresets"
        >
          + 填入常见扫描器预设
        </button>
      </div>

      <div class="flex flex-col sm:flex-row gap-2">
        <input
          v-model="newIgnored"
          placeholder="/404 / /wp-admin/* / *.php"
          class="form-control field-compact min-w-0 flex-1"
          @keyup.enter="addIgnored"
        />
        <button
          type="button"
          :disabled="configLoading"
          class="button-success button-compact w-full min-w-16 shrink-0 sm:w-auto"
          @click="addIgnored"
        >
          添加
        </button>
      </div>

      <div class="space-y-2 max-h-32 overflow-y-auto pr-1">
        <div v-for="(pattern, index) in ignoredTargets" :key="pattern" class="group flex items-center justify-between rounded-lg border border-field-border bg-field p-1.5">
          <span class="text-xs font-mono text-gray-300 truncate">{{ pattern }}</span>
          <button
            type="button"
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-danger/10 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/30"
            :aria-label="`移除规则 ${pattern}`"
            :title="`移除 ${pattern}`"
            @click="removeIgnored(index)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path fill-rule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clip-rule="evenodd" />
            </svg>
          </button>
        </div>
        <div v-if="ignoredTargets.length === 0" class="text-center py-2 text-xs text-gray-600">
          未配置（统计全部页面路径）
        </div>
      </div>
    </div>

    <div class="mt-3 space-y-1.5">
      <button
        type="button"
        :disabled="configLoading"
        class="button-secondary button-compact w-full"
        @click="saveConfig"
      >
        {{ configLoading ? '保存中...' : '保存配置' }}
      </button>

      <div v-if="configSuccess" class="text-xs text-success">{{ configSuccess }}</div>
      <div v-if="configError" class="text-xs text-danger">{{ configError }}</div>
    </div>
  </div>
</template>
