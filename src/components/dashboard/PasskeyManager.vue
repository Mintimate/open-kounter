<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

import { base64URLDecode, base64URLEncode } from '../../utils/base64url.js'
import { createPasskeyCeremony } from '../../utils/passkeyCeremony.js'
import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['passkey-state'])

const loading = ref(false)
const message = ref('')
const hasPasskey = ref(false)
const credentials = ref([])
const username = ref('admin')
const passkeyLabel = ref('')
const editingCredentialId = ref('')
const editingLabel = ref('')
const deletingCredential = ref(null)
const showDeleteModal = ref(false)
const lifecycleController = new AbortController()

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
    hasPasskey.value = data.code === 0 && list.length > 0
    credentials.value = hasPasskey.value ? list : []
    emit('passkey-state', hasPasskey.value)
    if (data.code === 0 && data.meta) {
      await syncAcceptedCredentialsWithBrowser(data.meta, list)
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = `Passkey 检测失败: ${e.message}`
  }
}

onMounted(checkPasskey)

onBeforeUnmount(() => {
  lifecycleController.abort()
})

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

const formatDate = (ts) => {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN')
}
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between gap-2 mb-1">
      <h3 class="text-base font-semibold text-white">Passkey 通行密钥</h3>
      <span
        v-if="hasPasskey"
        class="px-2 py-0.5 bg-green-500/10 border border-green-500/20 rounded text-green-400 text-xs inline-flex items-center gap-1"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
        </svg>
        已绑定 {{ credentials.length }} 把
      </span>
      <span
        v-else
        class="px-2 py-0.5 bg-dark-700/60 border border-dark-600/60 rounded text-gray-400 text-xs"
      >
        未绑定
      </span>
    </div>
    <p class="text-xs text-gray-500 mb-3">支持绑定多台设备或硬件安全密钥（最多 20 把），用于无密码登录与敏感操作校验</p>

    <div class="space-y-3">
      <!-- 已绑定凭证列表 -->
      <div v-if="credentials.length > 0" class="space-y-2 max-h-60 overflow-y-auto pr-0.5">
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
          placeholder="备注名称（可选，如 MacBook / 1Password / YubiKey）"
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

      <div
        v-if="message"
        class="p-2.5 rounded-lg text-xs text-center"
        :class="message.includes('成功') ? 'bg-green-500/10 text-green-400 border border-green-500/20' : 'bg-red-500/10 text-red-400 border border-red-500/20'"
      >
        {{ message }}
      </div>
    </div>
  </div>

  <!-- 解绑确认 Modal -->
  <ConfirmModal
    v-model:show="showDeleteModal"
    title="确认解绑 Passkey"
    variant="danger"
    confirm-text="确认解绑"
    :loading="loading"
    @confirm="executeDeleteCredential"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      即将解绑设备 <span class="text-white font-semibold">{{ deletingCredential?.label || '未命名 Passkey' }}</span>。解绑后该密钥将无法用于登录或管理操作。
    </p>
    <p v-if="credentials.length <= 1" class="mt-3 text-amber-400 text-xs">
      注意：这是当前唯一绑定的 Passkey，解绑后将仅能通过管理员 Token 登录。
    </p>
  </ConfirmModal>
</template>
