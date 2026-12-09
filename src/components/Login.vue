<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

import BrandLogo from './common/BrandLogo.vue'
import CounterLoader from './common/CounterLoader.vue'

import { base64URLDecode, base64URLEncode } from '../utils/base64url.js'
import { createPasskeyCeremony } from '../utils/passkeyCeremony.js'
import { requestJson } from '../utils/requestJson.js'
import { postgresSetupHint } from '../utils/postgresSetupHint.js'

const emit = defineEmits(['login'])

const tokenInput = ref('')
// Only a successful status response can authorize initialization.
const isInitialized = ref(null)
const loading = ref(false)
const message = ref('')
const username = ref('admin')
const passkeyLoginEnabled = ref(false)
const checkingStatus = ref(true)
const statusMessage = ref('')
const lifecycleController = new AbortController()
let statusController = null

const checkLoginStatus = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  statusController?.abort()
  const controller = new AbortController()
  statusController = controller
  checkingStatus.value = true
  isInitialized.value = null
  passkeyLoginEnabled.value = false
  statusMessage.value = ''

  const postStatus = (url, body) => requestJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal,
    timeoutMs: 5000
  })
  const minimumDelay = new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, 600)
    controller.signal.addEventListener('abort', finish, { once: true })
  })
  const [results] = await Promise.all([
    Promise.allSettled([
      postStatus('/api/auth', { action: 'get_status' }),
      postStatus('/api/passkey', { action: 'get_status', data: { username: 'admin' } })
    ]),
    minimumDelay
  ])
  if (controller.signal.aborted || lifecycleController.signal.aborted || controller !== statusController) return

  const [auth, passkey] = results.map(result => result.status === 'fulfilled' ? result.value : null)
  const authKnown = auth?.code === 0 && typeof auth.data?.initialized === 'boolean'
  const passkeyKnown = passkey?.code === 0
    && (typeof passkey.data?.enabled === 'boolean' || Array.isArray(passkey.data))
  if (authKnown) {
    isInitialized.value = auth.data.initialized
  }
  passkeyLoginEnabled.value = passkeyKnown
    && (typeof passkey.data?.enabled === 'boolean' ? passkey.data.enabled : passkey.data.length > 0)
  if (!authKnown) {
    const hint = auth?.code === 1000 ? postgresSetupHint(auth.message) : ''
    statusMessage.value = hint || '暂时无法确认系统状态，请重试检测；已有 Token 可直接登录。'
  } else if (!passkeyKnown) {
    statusMessage.value = 'Passkey 登录方式检测失败，可重试检测或使用 Token 登录。'
  }
  checkingStatus.value = false
}

onMounted(checkLoginStatus)

onBeforeUnmount(() => {
  lifecycleController.abort()
  statusController?.abort()
})

const handleSubmit = async () => {
  if (!tokenInput.value || loading.value || checkingStatus.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''
  const submittedToken = tokenInput.value
  const initialize = isInitialized.value === false

  try {
    const data = await requestJson(initialize ? '/api/init' : '/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: submittedToken }),
      signal: lifecycleController.signal
    })
    if (lifecycleController.signal.aborted) return
    if (data.code === 0) {
      if (!initialize && data.data?.authorized !== true) throw new Error('服务响应格式异常，请重试')
      if (initialize) message.value = '初始化成功！正在登录...'
      emit('login', submittedToken)
    } else {
      message.value = data.message || '登录失败，请重试'
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) message.value = e.message
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

// Passkey 登录
const handlePasskeyLogin = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  message.value = ''
  const ceremony = createPasskeyCeremony({ signal: lifecycleController.signal })

  try {
    const { options, challengeId } = await ceremony.generate('generateAuthenticationOptions', {
      username: username.value
    })
    if (!ceremony.active) return

    const credential = await ceremony.wait(navigator.credentials.get({
      signal: ceremony.signal,
      publicKey: {
        ...options,
        challenge: base64URLDecode(options.challenge),
        allowCredentials: options.allowCredentials.map(cred => ({
          ...cred,
          id: base64URLDecode(cred.id)
        }))
      }
    }))
    if (!ceremony.active) return

    const verifyData = await requestJson('/api/passkey', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ceremony.signal,
      body: JSON.stringify({
        action: 'verifyAuthentication',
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

    if (verifyData.code === 0) {
      if (typeof verifyData.data?.token !== 'string' || !verifyData.data.token) throw new Error('Passkey 响应格式异常')
      ceremony.complete()
      message.value = 'Passkey 登录成功！'
      emit('login', verifyData.data.token)
    } else {
      throw new Error(verifyData.message)
    }
  } catch (e) {
    if (ceremony.active && !lifecycleController.signal.aborted) message.value = `Passkey 登录失败: ${e.message}`
  } finally {
    ceremony.cancel()
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}
</script>

<template>
  <div class="w-full max-w-md">
    <!-- Logo/Brand Section -->
    <div class="text-center mb-8">
      <div class="relative inline-flex items-center justify-center mb-5">
        <BrandLogo class="w-20 h-20" />
      </div>

      <h1 class="text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-primary to-primary-dark mb-2">
        Open Kounter
      </h1>
      <p class="text-gray-400">
        访客计数与访问趋势 <span class="mx-2 text-gray-600">|</span> {{ isInitialized === false ? '系统初始化' : '欢迎回来' }}
      </p>
    </div>

    <!-- Card -->
    <div class="surface-card p-8 relative overflow-hidden min-h-[320px] flex flex-col justify-center">
      <!-- Loading State -->
      <div v-if="checkingStatus" class="flex flex-col items-center justify-center py-6 animate-fade-in">
        <CounterLoader label="正在检测登录环境..." />
      </div>

      <div v-else class="relative space-y-6 animate-fade-in">
        <div v-if="statusMessage" role="status" class="space-y-3 rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-400">
          <p>{{ statusMessage }}</p>
          <button class="button-secondary button-compact" :disabled="loading" @click="checkLoginStatus">重试检测</button>
        </div>
        <div class="space-y-2">
          <label class="text-sm font-medium text-gray-300 ml-1">管理员 Token</label>
          <div class="relative">
            <div class="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
            </div>
            <input
              type="password"
              v-model="tokenInput"
              placeholder="请输入您的访问令牌"
              @keyup.enter="handleSubmit"
              class="form-control w-full rounded-xl py-3.5 pl-11 pr-4"
            />
          </div>
        </div>

        <button
          type="button"
          @click="handleSubmit"
          :disabled="loading"
          class="tactile-primary-btn group w-full h-11 px-4 rounded-xl border border-content-strong bg-content-strong hover:opacity-90 hover:-translate-y-0.5 text-dark-800 text-sm font-semibold tracking-wide active:scale-[0.97] active:translate-y-px transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center justify-center gap-2"
        >
          <svg v-if="loading" class="animate-spin h-4 w-4 text-current" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <span>{{ loading ? '验证中...' : (isInitialized === false ? '设置并登录' : '立即登录') }}</span>
          <svg v-if="!loading" xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        </button>

        <!-- Passkey 快捷认证 -->
        <div v-if="isInitialized && passkeyLoginEnabled" class="relative">
          <div class="absolute inset-0 flex items-center">
            <div class="w-full border-t border-dark-700"></div>
          </div>
          <div class="relative flex justify-center text-xs">
            <span class="bg-dark-800 px-2.5 text-gray-500">或使用快捷认证</span>
          </div>
        </div>

        <button
          v-if="isInitialized && passkeyLoginEnabled"
          type="button"
          @click="handlePasskeyLogin"
          :disabled="loading"
          class="tactile-auth-btn group w-full h-11 px-3.5 rounded-xl border border-control-border border-b-2 bg-dark-900/40 hover:bg-control-hover hover:border-control-border-hover hover:-translate-y-0.5 text-sm font-medium text-gray-200 active:scale-[0.98] active:translate-y-px active:border-b transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-3"
        >
          <span class="flex items-center gap-2.5">
            <span class="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-green-500/20 bg-green-500/10 text-green-400">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </span>
            <span>使用 Passkey 登录</span>
          </span>
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 text-gray-500 group-hover:text-green-400 group-hover:translate-x-0.5 transition-all" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
          </svg>
        </button>

        <div
          v-if="message"
          class="p-4 rounded-xl text-sm text-center flex items-center justify-center gap-2 animate-fade-in"
          :class="message.includes('成功') ? 'bg-green-500/10 text-green-400 border border-green-500/20' : 'bg-red-500/10 text-red-400 border border-red-500/20'"
        >
          <svg v-if="message.includes('成功')" xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          {{ message }}
        </div>
      </div>
    </div>

    <div class="mt-8 text-center">
      <p class="text-xs text-gray-600">
        &copy; {{ new Date().getFullYear() }} Open Kounter. All rights reserved.
      </p>
    </div>
  </div>
</template>

<style scoped>
.animate-fade-in {
  animation: fadeIn 0.25s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-6px); }
  to { opacity: 1; transform: translateY(0); }
}

.tactile-primary-btn {
  transition-timing-function: cubic-bezier(0.34, 1.56, 0.64, 1);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--color-dark-800) 14%, transparent);
}

.tactile-auth-btn {
  transition-timing-function: cubic-bezier(0.34, 1.56, 0.64, 1);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--color-content-strong) 8%, transparent);
}
</style>
