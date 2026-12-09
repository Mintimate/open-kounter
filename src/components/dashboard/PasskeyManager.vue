<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

import { createPasskeyCeremony } from '../../utils/passkeyCeremony.js'
import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['change'])

const loading = ref(false)
const message = ref('')
const hasPasskey = ref(false)
const credentials = ref([])
const username = ref('admin')
const passkeyLabel = ref('')
const editingCredentialId = ref('')
const editingLabel = ref('')
const deletingCredential = ref(null)
const newToken = ref('')
const oldToken = ref('')
const authMethod = ref('passkey') // 'passkey' | 'token'
const hasAdminToken = ref(false)
const lifecycleController = new AbortController()
let reloadTimer = null

// Modal states
const showSyncModal = ref(false)
const showUpdateModal = ref(false)
const showDeleteModal = ref(false)

function isValidBase64Url(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length % 4 !== 1
    && /^[A-Za-z0-9_-]+$/.test(value)
}

async function syncAcceptedCredentialsWithBrowser(meta, list) {
  const SignalApi = globalThis.PublicKeyCredential
  if (!SignalApi || typeof SignalApi.signalAllAcceptedCredentials !== 'function') return
  const rpId = meta?.rpId
  const userId = meta?.userId
  const credentialIds = Array.isArray(list) ? list.map((item) => item.id) : []
  if (!rpId || !isValidBase64Url(userId) || !credentialIds.every(isValidBase64Url)) return
  try {
    await SignalApi.signalAllAcceptedCredentials({
      rpId,
      userId,
      allAcceptedCredentialIds: credentialIds
    })
  } catch (cause) {
    console.warn('Passkey Signal API sync skipped:', cause)
  }
}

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
      hasAdminToken.value = !!data.data.hasAdminToken
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `状态检测失败: ${e.message}`
  }
}

const checkPasskey = async () => {
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (props.token) {
      headers.Authorization = `Bearer ${props.token}`
    }
    const data = await requestJson('/api/passkey', {
      method: 'POST',
      headers,
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'listCredentials',
        data: { username: username.value }
      })
    })
    if (lifecycleController.signal.aborted) return
    const list = Array.isArray(data.data) ? data.data : []
    if (data.code === 0 && list.length > 0) {
      hasPasskey.value = true
      credentials.value = list
      authMethod.value = 'passkey'
    } else {
      hasPasskey.value = false
      credentials.value = []
      authMethod.value = 'token'
    }
    if (data.code === 0 && data.meta) {
      await syncAcceptedCredentialsWithBrowser(data.meta, list)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `Passkey 检测失败: ${e.message}`
  }
}

onMounted(() => Promise.all([checkPasskey(), checkStatus()]))

onBeforeUnmount(() => {
  lifecycleController.abort()
  clearTimeout(reloadTimer)
})

// 添加 / 绑定新 Passkey（支持多设备并存）
const handleBindPasskey = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''
  const ceremony = createPasskeyCeremony({ signal: lifecycleController.signal })
  const requestedLabel = passkeyLabel.value.trim()

  try {
    const { options, challengeId } = await ceremony.generate('generateRegistrationOptions', {
      username: username.value,
      token: props.token,
      ...(requestedLabel ? { label: requestedLabel } : {})
    })
    if (!ceremony.active) return

    const credential = await ceremony.wait(navigator.credentials.create({
      signal: ceremony.signal,
      publicKey: {
        ...options,
        challenge: base64URLDecode(options.challenge),
        excludeCredentials: Array.isArray(options.excludeCredentials)
          ? options.excludeCredentials.map((cred) => ({
            ...cred,
            id: base64URLDecode(cred.id)
          }))
          : [],
        user: {
          ...options.user,
          id: base64URLDecode(options.user.id)
        }
      }
    }))
    if (!ceremony.active) return

    const verifyData = await requestJson('/api/passkey', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ceremony.signal,
      body: JSON.stringify({
        action: 'verifyRegistration',
        data: {
          challengeId,
          ...(requestedLabel ? { label: requestedLabel } : {}),
          response: {
            id: credential.id,
            rawId: credential.id,
            type: credential.type,
            response: {
              clientDataJSON: base64URLEncode(credential.response.clientDataJSON),
              attestationObject: base64URLEncode(credential.response.attestationObject),
              transports: credential.response.getTransports ? credential.response.getTransports() : []
            }
          }
        }
      })
    })

    if (!ceremony.active) return

    if (verifyData.code === 0) {
      ceremony.complete()
      passkeyLabel.value = ''
      message.value = 'Passkey 绑定成功！'
      await checkPasskey()
      emit('change')
    } else {
      throw new Error(verifyData.message)
    }
  } catch (e) {
    if (ceremony.active && !lifecycleController.signal.aborted) message.value = `绑定失败: ${e.message}`
  } finally {
    ceremony.cancel()
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

const startRenameCredential = (cred) => {
  editingCredentialId.value = cred.id
  editingLabel.value = cred.label || ''
  message.value = ''
}

const cancelRenameCredential = () => {
  editingCredentialId.value = ''
  editingLabel.value = ''
}

const saveCredentialLabel = async (credentialId) => {
  const trimmed = editingLabel.value.trim()
  if (!trimmed || loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''

  try {
    const data = await requestJson('/api/passkey', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'renameCredential',
        data: {
          username: username.value,
          credentialId,
          label: trimmed
        }
      })
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      editingCredentialId.value = ''
      editingLabel.value = ''
      message.value = 'Passkey 名称已更新成功'
      await checkPasskey()
    } else {
      throw new Error(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `重命名失败: ${e.message}`
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

const confirmDeleteCredential = (cred) => {
  deletingCredential.value = cred
  showDeleteModal.value = true
}

const executeDeleteCredential = async () => {
  const target = deletingCredential.value
  if (!target || loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''

  try {
    const data = await requestJson('/api/passkey', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'deleteCredential',
        data: {
          username: username.value,
          credentialId: target.id
        }
      })
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      showDeleteModal.value = false
      deletingCredential.value = null
      message.value = 'Passkey 已解绑成功'
      await checkPasskey()
      emit('change')
    } else {
      throw new Error(data.message)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) {
      message.value = `解绑失败: ${e.message}`
      showDeleteModal.value = false
    }
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

// Sync ADMIN_TOKEN to persistent storage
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
      message.value = '管理员 Token 已同步，即将重新加载…'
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

// 通过 Passkey 或旧 Token 更新 Token
const openUpdateModal = () => {
  if (!newToken.value) return

  if (authMethod.value === 'passkey' && !hasPasskey.value) {
    message.value = '请先绑定 Passkey'
    return
  }

  if (authMethod.value === 'token' && !oldToken.value) {
    message.value = '请输入旧 Token'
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
        username: username.value,
        purpose: 'management'
      })
      if (!ceremony.active) return

      const credential = await ceremony.wait(navigator.credentials.get({
        signal: ceremony.signal,
        publicKey: {
          ...options,
          challenge: base64URLDecode(options.challenge),
          allowCredentials: options.allowCredentials.map(c => ({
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

      if (tokenData.code !== 0) {
        throw new Error(tokenData.message)
      }
      if (typeof tokenData.data?.managementToken !== 'string' || !tokenData.data.managementToken) {
        throw new Error('Passkey 响应格式异常')
      }

      ceremony.complete()
      managementToken = tokenData.data.managementToken
    }

    const updateBody = {
      newToken: requestedToken
    }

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

const formatDate = (ts) => {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN')
}

function base64URLEncode(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

function base64URLDecode(base64url) {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/')
  const padding = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4))
  const binary = atob(base64 + padding)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between mb-1">
      <h3 class="text-base font-semibold text-white">Passkey 管理</h3>
      <div v-if="hasPasskey" class="px-2 py-0.5 bg-green-500/10 border border-green-500/20 rounded text-green-400 text-xs flex items-center gap-1">
        <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
        </svg>
        已绑定 {{ credentials.length }} 把
      </div>
      <div v-else class="px-2 py-0.5 bg-dark-700/60 border border-dark-600/60 rounded text-gray-400 text-xs">
        未绑定
      </div>
    </div>
    <p class="text-xs text-gray-500 mb-3">支持绑定多台设备或硬件安全密钥（RP 参数由服务端域名或 PASSKEY_* 环境变量控制）</p>

    <div class="space-y-3">
      <!-- 已绑定凭证列表 -->
      <div v-if="credentials.length > 0" class="space-y-2">
        <div
          v-for="(cred, idx) in credentials"
          :key="cred.id"
          class="surface-subcard p-3 space-y-2"
        >
          <div v-if="editingCredentialId === cred.id" class="flex items-center gap-1.5">
            <input
              v-model="editingLabel"
              type="text"
              maxlength="64"
              placeholder="输入设备备注名"
              class="form-control field-compact flex-1"
              @keyup.enter="saveCredentialLabel(cred.id)"
              @keyup.esc="cancelRenameCredential"
            />
            <button
              type="button"
              class="button-primary button-compact"
              :disabled="loading || !editingLabel.trim()"
              @click="saveCredentialLabel(cred.id)"
            >
              保存
            </button>
            <button
              type="button"
              class="button-secondary button-compact"
              :disabled="loading"
              @click="cancelRenameCredential"
            >
              取消
            </button>
          </div>

          <div v-else class="flex items-start justify-between gap-2">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs font-semibold text-white truncate">
                  {{ cred.label || `Passkey ${idx + 1}` }}
                </span>
                <span class="rounded border border-control-border bg-control px-1.5 py-0.5 text-[10px] text-gray-400">
                  {{ cred.deviceType === 'multiDevice' || cred.backedUp ? '同步通行密钥' : '单设备密钥' }}
                </span>
              </div>
              <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-gray-500">
                <span v-if="cred.createdAt">绑定于 {{ formatDate(cred.createdAt) }}</span>
                <span v-if="cred.lastUsedAt">最近使用 {{ formatDate(cred.lastUsedAt) }}</span>
              </div>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="button-secondary button-compact"
                :disabled="loading"
                title="重命名此 Passkey"
                @click="startRenameCredential(cred)"
              >
                重命名
              </button>
              <button
                type="button"
                class="button-danger button-compact"
                :disabled="loading"
                title="解绑此 Passkey"
                @click="confirmDeleteCredential(cred)"
              >
                解绑
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 添加新 Passkey -->
      <div class="flex flex-col sm:flex-row gap-2">
        <input
          v-model="passkeyLabel"
          type="text"
          maxlength="64"
          placeholder="备注名称（可选，如 MacBook / YubiKey）"
          class="form-control field-compact flex-1"
          @keyup.enter="handleBindPasskey"
        />
        <button
          type="button"
          :disabled="loading"
          class="button-secondary button-compact shrink-0"
          @click="handleBindPasskey"
        >
          <svg v-if="loading" class="animate-spin h-4 w-4 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <span>{{ loading ? '处理中...' : (hasPasskey ? '添加新 Passkey' : '绑定 Passkey') }}</span>
        </button>
      </div>

      <!-- Sync ADMIN_TOKEN to persistent storage -->
      <div v-if="hasAdminToken" class="border-t border-dark-700 pt-2 mt-2">
        <div class="flex items-center justify-between mb-1">
          <p class="text-xs text-gray-500">环境变量同步</p>
          <div class="px-2 py-0.5 bg-amber-500/10 border border-amber-500/20 rounded text-amber-400 text-xs flex items-center gap-1">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
            ADMIN_TOKEN
          </div>
        </div>
        <p class="text-xs text-gray-600 mb-2">使用环境变量 ADMIN_TOKEN 更新已保存的管理员 Token</p>
        <button
          type="button"
          :disabled="loading"
          class="button-warning-outline button-compact w-full"
          @click="openSyncModal"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <span>同步管理员 Token</span>
        </button>
      </div>

      <!-- 更新 Token（无论是否绑定 Passkey 均支持旧 Token 更新；已绑定 Passkey 时可切换为 Passkey 验证） -->
      <div class="border-t border-dark-700 pt-2 mt-2">
        <div class="flex items-center justify-between mb-2">
          <p class="text-xs text-gray-500">更新管理员 Token</p>
          <div v-if="hasPasskey" class="inline-flex rounded-md border border-control-border bg-control p-0.5 text-xs">
            <button
              type="button"
              class="px-2 py-0.5 rounded transition-colors"
              :class="authMethod === 'passkey' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
              @click="authMethod = 'passkey'"
            >Passkey</button>
            <button
              type="button"
              class="px-2 py-0.5 rounded transition-colors"
              :class="authMethod === 'token' ? 'bg-primary/15 text-primary font-medium' : 'text-gray-500 hover:text-gray-300'"
              @click="authMethod = 'token'"
            >旧 Token</button>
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
          />
          <button
            type="button"
            :disabled="loading || !newToken || ((authMethod === 'token' || !hasPasskey) && !oldToken)"
            class="button-secondary button-compact w-full"
            @click="openUpdateModal"
          >
            <span>{{ authMethod === 'passkey' && hasPasskey ? '验证 Passkey 并更新' : '更新 Token' }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="message"
        class="p-1.5 rounded text-xs text-center"
        :class="message.includes('成功') ? 'text-green-400' : 'text-red-400'"
      >
        {{ message }}
      </div>
    </div>
  </div>

  <!-- 解绑单个 Passkey 确认弹窗 -->
  <ConfirmModal
    v-model:show="showDeleteModal"
    title="解绑 Passkey"
    variant="danger"
    confirm-text="确认解绑"
    :loading="loading"
    @confirm="executeDeleteCredential"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      确定要解绑 <span class="text-white font-semibold">{{ deletingCredential?.label || '该 Passkey' }}</span> 吗？解绑后该设备将无法直接用于 Passkey 登录。
    </p>
  </ConfirmModal>

  <!-- Sync ADMIN_TOKEN Modal -->
  <ConfirmModal
    v-model:show="showSyncModal"
    title="同步 ADMIN_TOKEN"
    variant="warning"
    confirm-text="确认覆盖"
    :loading="loading"
    @confirm="executeSyncAdminToken"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      确定使用环境变量 <span class="text-amber-400 font-mono">ADMIN_TOKEN</span> 覆盖已保存的管理员 Token 吗？
    </p>
    <div class="mt-4 p-3 surface-subcard text-xs text-gray-400">
      <p>更新后需要重新登录。</p>
    </div>
  </ConfirmModal>

  <!-- Update Token Modal -->
  <ConfirmModal
    v-model:show="showUpdateModal"
    title="危险操作确认"
    variant="warning"
    confirm-text="确认更新"
    :loading="loading"
    @confirm="executeUpdateToken"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      您正在尝试更新 Token。此操作将 <span class="text-amber-400 font-bold">使当前 Token 失效</span>，更新后需要重新登录。
    </p>
    <div class="mt-4 p-3 surface-subcard text-xs text-gray-400">
      <p v-if="authMethod === 'passkey' && hasPasskey">将使用 Passkey 验证身份后更新 Token。</p>
      <p v-else>将使用旧 Token 验证身份后更新 Token。</p>
      <p class="mt-1 text-amber-400">注意：请确保牢记新的 Token，更新后旧 Token 将无法使用。</p>
    </div>
  </ConfirmModal>
</template>
