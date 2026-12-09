<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

import { base64URLDecode, base64URLEncode } from '../../utils/base64url.js'
import { createPasskeyCeremony } from '../../utils/passkeyCeremony.js'
import { requestJson } from '../../utils/requestJson.js'

const props = defineProps({
  token: { type: String, default: '' },
  hasPasskey: { type: Boolean, default: false }
})

const loading = ref(false)
const message = ref('')
const hasAdminToken = ref(false)
const oldToken = ref('')
const newToken = ref('')
const authMethod = ref(props.hasPasskey ? 'passkey' : 'token')
const showSyncModal = ref(false)
const showUpdateModal = ref(false)
const lifecycleController = new AbortController()
let reloadTimer = null

watch(() => props.hasPasskey, (enabled) => {
  authMethod.value = enabled ? 'passkey' : 'token'
})

const checkStatus = async () => {
  try {
    const data = await requestJson('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: lifecycleController.signal,
      body: JSON.stringify({ action: 'get_status' })
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      hasAdminToken.value = !!data.data?.hasAdminToken
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `状态检测失败: ${e.message}`
  }
}

onMounted(checkStatus)

onBeforeUnmount(() => {
  lifecycleController.abort()
  clearTimeout(reloadTimer)
})

const openSyncModal = () => {
  showSyncModal.value = true
}

const executeSyncAdminToken = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''

  try {
    const data = await requestJson('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'syncAdminToken',
        token: props.token
      })
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      showSyncModal.value = false
      message.value = '管理员 Token 已同步成功，即将重新加载…'
      reloadTimer = setTimeout(() => {
        window.location.reload()
      }, 1500)
    } else {
      throw new Error(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `同步失败: ${e.message}`
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

const openUpdateModal = () => {
  if (!newToken.value) return
  if (authMethod.value === 'passkey' && !props.hasPasskey) {
    message.value = '请先绑定 Passkey'
    return
  }
  if (authMethod.value === 'token' && !oldToken.value) {
    message.value = '请输入当前旧 Token'
    return
  }
  showUpdateModal.value = true
}

const executeUpdateToken = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''
  const method = authMethod.value
  const requestedToken = newToken.value
  const currentToken = oldToken.value
  const ceremony = method === 'passkey' ? createPasskeyCeremony({ signal: lifecycleController.signal }) : null

  try {
    let managementToken = null

    if (ceremony) {
      const { options, challengeId } = await ceremony.generate('generateAuthenticationOptions', {
        username: 'admin',
        purpose: 'management'
      })
      if (!ceremony.active) return

      const credential = await ceremony.wait(navigator.credentials.get({
        signal: ceremony.signal,
        publicKey: {
          ...options,
          challenge: base64URLDecode(options.challenge),
          allowCredentials: options.allowCredentials.map((c) => ({
            ...c,
            id: base64URLDecode(c.id)
          }))
        }
      }))
      if (!ceremony.active) return

      const tokenData = await requestJson('/api/passkey', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ceremony.signal,
        body: JSON.stringify({
          action: 'generateManagementToken',
          data: {
            challengeId,
            response: {
              id: credential.id,
              rawId: credential.id,
              type: credential.type,
              response: {
                clientDataJSON: base64URLEncode(credential.response.clientDataJSON),
                authenticatorData: base64URLEncode(credential.response.authenticatorData),
                signature: base64URLEncode(credential.response.signature),
                userHandle: credential.response.userHandle ? base64URLEncode(credential.response.userHandle) : null
              }
            }
          }
        })
      })
      if (!ceremony.active) return
      if (tokenData.code !== 0) throw new Error(tokenData.message)
      if (typeof tokenData.data?.managementToken !== 'string' || !tokenData.data.managementToken) {
        throw new Error('Passkey 响应格式异常')
      }

      ceremony.complete()
      managementToken = tokenData.data.managementToken
    }

    const updateBody = { newToken: requestedToken }
    if (method === 'passkey') {
      updateBody.managementToken = managementToken
    } else {
      updateBody.token = currentToken
    }

    const updateData = await requestJson('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: lifecycleController.signal,
      body: JSON.stringify(updateBody)
    })
    if (lifecycleController.signal.aborted) return

    if (updateData.code === 0) {
      showUpdateModal.value = false
      message.value = 'Token 更新成功！即将重新加载...'
      newToken.value = ''
      oldToken.value = ''
      reloadTimer = setTimeout(() => {
        window.location.reload()
      }, 1500)
    } else {
      throw new Error(updateData.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted && (!ceremony || ceremony.active)) {
      message.value = `更新失败: ${e.message}`
      showUpdateModal.value = false
    }
  } finally {
    ceremony?.cancel()
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between gap-2 mb-1">
      <h3 class="text-base font-semibold text-white">管理员 Token</h3>
      <span
        class="px-2 py-0.5 rounded text-xs border"
        :class="hasAdminToken
          ? 'bg-amber-500/10 border-amber-500/20 text-amber-400'
          : 'bg-dark-700/60 border-dark-600/60 text-gray-400'"
      >
        {{ hasAdminToken ? '环境变量覆盖' : '数据库持久化' }}
      </span>
    </div>
    <p class="text-xs text-gray-500 mb-3">
      {{ hasAdminToken ? '当前由环境变量 ADMIN_TOKEN 优先接管鉴权，可同步至数据库或轮换备份凭证' : '定期轮换管理员访问凭证，支持旧 Token 或已绑定的 Passkey 验证' }}
    </p>

    <div class="space-y-3">
      <div v-if="hasPasskey" class="flex items-center justify-between">
        <span class="text-xs text-gray-500">身份验证方式</span>
        <div class="inline-flex rounded-md border border-control-border bg-control p-0.5 text-xs">
          <button
            type="button"
            class="px-2 py-0.5 rounded transition-colors"
            :class="authMethod === 'passkey' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
            @click="authMethod = 'passkey'"
          >
            Passkey
          </button>
          <button
            type="button"
            class="px-2 py-0.5 rounded transition-colors"
            :class="authMethod === 'token' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
            @click="authMethod = 'token'"
          >
            旧 Token
          </button>
        </div>
      </div>

      <div class="space-y-2">
        <input
          v-if="authMethod === 'token' || !hasPasskey"
          v-model="oldToken"
          type="password"
          placeholder="输入当前旧 Token"
          class="form-control field-compact w-full"
        />

        <input
          v-model="newToken"
          type="password"
          placeholder="输入新 Token"
          class="form-control field-compact w-full"
          @keyup.enter="openUpdateModal"
        />

        <button
          type="button"
          :disabled="loading || !newToken || ((authMethod === 'token' || !hasPasskey) && !oldToken)"
          class="button-secondary button-compact w-full"
          @click="openUpdateModal"
        >
          {{ loading ? '验证中...' : '更新管理员 Token' }}
        </button>
      </div>

      <div v-if="hasAdminToken" class="border-t border-dark-700 pt-3">
        <button
          type="button"
          :disabled="loading"
          class="button-warning-outline button-compact w-full"
          @click="openSyncModal"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <span>同步环境变量 ADMIN_TOKEN 至数据库</span>
        </button>
      </div>

      <div
        v-if="message"
        class="p-2.5 rounded-lg text-xs text-center"
        :class="message.includes('成功') ? 'bg-green-500/10 text-green-400 border border-green-500/20' : 'bg-red-500/10 text-red-400 border border-red-500/20'"
      >
        {{ message }}
      </div>
    </div>
  </div>

  <!-- 同步 ADMIN_TOKEN 确认 Modal -->
  <ConfirmModal
    v-model:show="showSyncModal"
    title="同步管理员 Token"
    variant="warning"
    confirm-text="确认同步"
    :loading="loading"
    @confirm="executeSyncAdminToken"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      即将使用环境变量 <code class="text-amber-400 bg-dark-900 px-1.5 py-0.5 rounded">ADMIN_TOKEN</code> 覆盖数据库中的管理员 Token。
    </p>
    <p class="mt-3 text-gray-500 text-xs">
      操作完成后页面将自动重新加载。
    </p>
  </ConfirmModal>

  <!-- 更新 Token 确认 Modal -->
  <ConfirmModal
    v-model:show="showUpdateModal"
    title="确认更新管理员 Token"
    variant="warning"
    confirm-text="确认更新"
    :loading="loading"
    @confirm="executeUpdateToken"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      您即将更新管理员 Token。<span v-if="authMethod === 'passkey' && hasPasskey">系统将请求 Passkey 身份验证以确认此操作。</span>
    </p>
    <p class="mt-3 text-amber-400 text-xs">
      警告：更新后旧 Token 将立即失效，您需要使用新 Token 重新登录。
    </p>
  </ConfirmModal>
</template>
