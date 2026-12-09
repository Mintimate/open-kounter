<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['change'])

const loading = ref(false)
const checking = ref(true)
const message = ref('')
const oidcConfigured = ref(false)
const oidcBound = ref(false)
const currentIssuerHost = ref('')
const identities = ref([])
const unbindTarget = ref(null)
const showUnbindModal = ref(false)
const lifecycleController = new AbortController()

const checkOidcStatus = async () => {
  if (lifecycleController.signal.aborted) return
  checking.value = true
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (props.token) {
      headers.Authorization = `Bearer ${props.token}`
    }
    const data = await requestJson('/api/oidc/status', {
      method: 'POST',
      headers,
      signal: lifecycleController.signal,
      body: JSON.stringify({ action: 'get_status' })
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0 && data.data) {
      oidcConfigured.value = Boolean(data.data.configured)
      oidcBound.value = Boolean(data.data.bound)
      currentIssuerHost.value = data.data.currentIssuerHost || ''
      identities.value = Array.isArray(data.data.identities) ? data.data.identities : []
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) {
      message.value = `OIDC 状态读取失败: ${e.message}`
    }
  } finally {
    if (!lifecycleController.signal.aborted) {
      checking.value = false
    }
  }
}

onMounted(checkOidcStatus)

onBeforeUnmount(() => {
  lifecycleController.abort()
})

const handleBind = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''
  try {
    const result = await requestJson('/api/oidc/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      body: JSON.stringify({ mode: 'bind' }),
      signal: lifecycleController.signal
    })
    if (lifecycleController.signal.aborted) return
    if (result.code !== 0 || !result.data?.authorizationUrl) {
      throw new Error(result.message || 'OIDC 绑定失败')
    }
    window.location.assign(result.data.authorizationUrl)
  } catch (error) {
    if (!lifecycleController.signal.aborted) {
      message.value = error.message
      loading.value = false
    }
  }
}

const confirmUnbind = (identity = null) => {
  unbindTarget.value = identity
  showUnbindModal.value = true
}

const executeUnbind = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''

  try {
    const payload = { action: 'unbind' }
    if (unbindTarget.value?.issuer && unbindTarget.value?.sub) {
      payload.issuer = unbindTarget.value.issuer
      payload.sub = unbindTarget.value.sub
    }
    const data = await requestJson('/api/oidc/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify(payload)
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      showUnbindModal.value = false
      unbindTarget.value = null
      message.value = 'OIDC 身份已解绑'
      await checkOidcStatus()
      emit('change')
    } else {
      throw new Error(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) {
      message.value = `解绑失败: ${e.message}`
      showUnbindModal.value = false
    }
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

const formatDate = (ts) => {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN')
}
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between gap-2 mb-1">
      <h3 class="text-base font-semibold text-white">OIDC 登录管理</h3>
      <div v-if="checking" class="px-2 py-0.5 bg-dark-700/60 border border-dark-600/60 rounded text-gray-400 text-xs">
        检测中
      </div>
      <div v-else-if="!oidcConfigured" class="px-2 py-0.5 bg-dark-700/60 border border-dark-600/60 rounded text-gray-400 text-xs">
        环境变量未配置
      </div>
      <div v-else-if="oidcBound" class="px-2 py-0.5 bg-green-500/10 border border-green-500/20 rounded text-green-400 text-xs flex items-center gap-1">
        <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
        </svg>
        已绑定 {{ identities.filter(item => item.matchesCurrentIssuer).length }} 个
      </div>
      <div v-else class="px-2 py-0.5 bg-dark-700/60 border border-dark-600/60 rounded text-gray-400 text-xs">
        未绑定
      </div>
    </div>
    <p class="text-xs text-gray-500 mb-3">
      {{ oidcConfigured && currentIssuerHost ? `当前身份源：${currentIssuerHost}（通过环境变量配置）` : '通过 OIDC_* 环境变量接入身份提供商并管理绑定身份' }}
    </p>

    <!-- 未配置 OIDC_* 环境变量时显示清晰只读提示 -->
    <div v-if="!checking && !oidcConfigured" class="surface-subcard p-3 space-y-2">
      <p class="text-xs text-gray-400 leading-relaxed">
        当前未启用 OIDC。如需使用企业 SSO 或第三方 OIDC 登录，请在项目运行环境变量中配置
        <code class="font-mono text-gray-300">OIDC_ISSUER</code>、
        <code class="font-mono text-gray-300">OIDC_CLIENT_ID</code>、
        <code class="font-mono text-gray-300">OIDC_CLIENT_SECRET</code> 与
        <code class="font-mono text-gray-300">OIDC_REDIRECT_URI</code> 后重新部署。
      </p>
      <div v-if="identities.length > 0" class="flex items-center justify-between gap-2 border-t border-dark-700 pt-2">
        <span class="text-xs text-amber-400">存储中保留了 {{ identities.length }} 条历史绑定记录</span>
        <button
          type="button"
          class="button-danger button-compact"
          :disabled="loading"
          @click="confirmUnbind(null)"
        >
          清理解绑
        </button>
      </div>
    </div>

    <!-- 已配置 OIDC 环境变量 -->
    <div v-else-if="!checking" class="space-y-3">
      <div v-if="identities.length > 0" class="space-y-2">
        <div
          v-for="item in identities"
          :key="`${item.issuer}:${item.sub}`"
          class="surface-subcard p-3 flex items-start justify-between gap-2"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-xs font-semibold text-white truncate">
                {{ item.name || item.email || item.maskedSub || 'OIDC 身份' }}
              </span>
              <span
                class="rounded border px-1.5 py-0.5 text-[10px]"
                :class="item.matchesCurrentIssuer
                  ? 'border-green-500/25 bg-green-500/10 text-green-400'
                  : 'border-amber-500/25 bg-amber-500/10 text-amber-400'"
              >
                {{ item.matchesCurrentIssuer ? '当前 Issuer' : '历史 Issuer' }}
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-gray-500">
              <span v-if="item.email" class="font-mono text-gray-400">{{ item.email }}</span>
              <span v-if="item.maskedSub" class="font-mono">sub: {{ item.maskedSub }}</span>
              <span v-if="item.boundAt">绑定于 {{ formatDate(item.boundAt) }}</span>
            </div>
          </div>

          <button
            type="button"
            class="button-danger button-compact shrink-0"
            :disabled="loading"
            @click="confirmUnbind(item)"
          >
            解绑
          </button>
        </div>
      </div>

      <div v-else class="rounded-lg border border-primary/20 bg-primary/10 px-3 py-2">
        <p class="text-xs text-primary leading-relaxed">
          绑定后可直接使用 OIDC 身份提供商登录管理后台，支持绑定一个或多个管理员账号。
        </p>
      </div>

      <div class="flex gap-2">
        <button
          type="button"
          :disabled="loading"
          class="button-secondary button-compact flex-1"
          @click="handleBind"
        >
          <svg v-if="loading" class="animate-spin h-4 w-4 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
          </svg>
          <span>{{ loading ? '跳转中...' : (identities.length > 0 ? '添加 / 更新绑定身份' : '绑定 OIDC 身份') }}</span>
        </button>

        <button
          v-if="identities.length > 1"
          type="button"
          :disabled="loading"
          class="button-danger button-compact px-3"
          @click="confirmUnbind(null)"
        >
          全部解绑
        </button>
      </div>
    </div>

    <div
      v-if="message"
      class="mt-2 p-1.5 rounded text-xs text-center"
      :class="message.includes('成功') || message.includes('已解绑') ? 'text-green-400' : 'text-red-400'"
    >
      {{ message }}
    </div>
  </div>

  <!-- 解绑确认弹窗 -->
  <ConfirmModal
    v-model:show="showUnbindModal"
    title="解绑 OIDC 身份"
    variant="danger"
    confirm-text="确认解绑"
    :loading="loading"
    @confirm="executeUnbind"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      <template v-if="unbindTarget">
        确定要解绑身份 <span class="text-white font-semibold">{{ unbindTarget.name || unbindTarget.email || unbindTarget.maskedSub }}</span> 吗？
      </template>
      <template v-else>
        确定要解绑全部已关联的 OIDC 身份吗？解绑后需要使用管理员 Token 或 Passkey 登录。
      </template>
    </p>
  </ConfirmModal>
</template>
