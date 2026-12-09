<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import BrandLogo from './components/common/BrandLogo.vue'
import CounterLoader from './components/common/CounterLoader.vue'
import ThemeSwitcher from './components/common/ThemeSwitcher.vue'

import { applyThemeMode, getStoredThemeMode, saveThemeMode } from './theme.js'
import { requestJson } from './utils/requestJson.js'
import { postgresSetupHint } from './utils/postgresSetupHint.js'

const route = useRoute()
const router = useRouter()

const token = ref(localStorage.getItem('open_kounter_token') || '')
const isLoggedIn = ref(false)
const isLoading = ref(true)
const storageMode = ref('')
const themeMode = ref(getStoredThemeMode())
const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)')

const oidcMessage = ref('')
const authMessage = ref('')
const lifecycleController = new AbortController()
let tokenCheckController = null

const setThemeMode = (mode) => {
  themeMode.value = mode
  saveThemeMode(mode)
  applyThemeMode(mode, systemThemeQuery.matches)
}

const handleSystemThemeChange = ({ matches }) => {
  if (themeMode.value === 'system') {
    applyThemeMode('system', matches)
  }
}

const handleStorageMode = (mode) => {
  if (mode === 'blob' || mode === 'postgresql') {
    storageMode.value = mode
  }
}

const handleLogin = (newToken) => {
  if (lifecycleController.signal.aborted) return
  tokenCheckController?.abort()
  token.value = newToken
  localStorage.setItem('open_kounter_token', newToken)
  isLoggedIn.value = true
  isLoading.value = false
  authMessage.value = ''
}

const handleLogout = () => {
  tokenCheckController?.abort()
  token.value = ''
  storageMode.value = ''
  localStorage.removeItem('open_kounter_token')
  isLoggedIn.value = false
  authMessage.value = ''
  router.push('/')
}

const isNotFoundPage = computed(() => route.name === 'NotFound')
const storageBadgeLabel = computed(() => {
  if (storageMode.value === 'postgresql') return 'PostgreSQL'
  if (storageMode.value === 'blob') return 'Blob'
  return ''
})

const verifyStoredToken = async () => {
  if (!token.value || lifecycleController.signal.aborted) return
  tokenCheckController?.abort()
  const controller = new AbortController()
  tokenCheckController = controller
  const checkedToken = token.value
  isLoading.value = true
  isLoggedIn.value = false
  authMessage.value = ''
  try {
    const data = await requestJson('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: checkedToken }),
      signal: controller.signal
    })
    if (controller.signal.aborted || lifecycleController.signal.aborted || token.value !== checkedToken) return
    if (data.code === 0 && data.data?.authorized === true) {
      handleStorageMode(data.data.storageMode)
      isLoggedIn.value = true
    } else if (data.code === 1000 && ['Invalid token or unauthorized', 'Not initialized'].includes(data.message)) {
      // Only explicit credential rejection may remove a saved token.
      token.value = ''
      localStorage.removeItem('open_kounter_token')
      authMessage.value = '已保存的 Token 已失效，请重新登录。'
    } else {
      const hint = data.code === 1000 ? postgresSetupHint(data.message) : ''
      authMessage.value = hint
        ? `${hint} 已保留登录凭证。`
        : '暂时无法验证已保存的 Token，凭证已保留，请重试。'
    }
  } catch (e) {
    if (!controller.signal.aborted && !lifecycleController.signal.aborted) {
      authMessage.value = `${e.message}；已保留登录凭证，请重试验证。`
    }
  } finally {
    if (!controller.signal.aborted && !lifecycleController.signal.aborted) isLoading.value = false
  }
}

onMounted(async () => {
  systemThemeQuery.addEventListener('change', handleSystemThemeChange)

  // 等待路由就绪，防止 404 页面判定错误
  await router.isReady()
  if (lifecycleController.signal.aborted) return

  // 处理 OIDC 回调参数
  const urlParams = new URLSearchParams(window.location.search)
  const oidcSession = urlParams.get('oidc_session')
  const oidcBound = urlParams.get('oidc_bound')
  const oidcError = urlParams.get('oidc_error')

  // 清理 URL 参数
  if (oidcSession || oidcBound || oidcError) {
    window.history.replaceState({}, '', '/')
  }

  if (oidcError) {
    oidcMessage.value = `OIDC 错误: ${oidcError}`
    isLoading.value = false
    return
  }

  if (oidcBound === 'true') {
    oidcMessage.value = 'OIDC 身份绑定成功！'
  }

  if (oidcSession) {
    try {
      const data = await requestJson('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'oidc_verify', oidcSession }),
        signal: lifecycleController.signal
      })
      if (lifecycleController.signal.aborted) return
      if (data.code === 0 && typeof data.data?.token === 'string' && data.data.token) {
        handleStorageMode(data.data.storageMode)
        handleLogin(data.data.token)
        isLoading.value = false
        return
      } else {
        oidcMessage.value = data.message || 'OIDC 登录失败'
      }
    } catch (e) {
      if (lifecycleController.signal.aborted) return
      oidcMessage.value = `OIDC 登录验证失败：${e.message}。请重新发起 OIDC 登录。`
    }
  }

  if (token.value) {
    await verifyStoredToken()
  } else {
    isLoading.value = false
  }
})

onBeforeUnmount(() => {
  lifecycleController.abort()
  tokenCheckController?.abort()
  systemThemeQuery.removeEventListener('change', handleSystemThemeChange)
})
</script>

<template>
  <div class="app-grid-background flex min-h-screen flex-col text-gray-200 font-sans selection:bg-primary selection:text-white">
    <div v-if="!isLoading && (!isLoggedIn || isNotFoundPage)" class="fixed right-4 top-4 z-[60]">
      <ThemeSwitcher :model-value="themeMode" @update:model-value="setThemeMode" />
    </div>

    <div v-if="isLoading" class="app-grid-background fixed inset-0 z-50 flex items-center justify-center">
      <CounterLoader label="正在加载 Open Kounter..." />
    </div>

    <template v-else>
      <header v-if="isLoggedIn && !isNotFoundPage" class="sticky top-0 z-40 bg-dark-800/85 backdrop-blur-xl border-b border-dark-700/60">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div class="flex items-center gap-3 group cursor-default">
            <BrandLogo class="w-8 h-8" />
            <div class="flex flex-col items-start">
              <h1 class="text-lg font-bold text-white tracking-tight leading-none group-hover:text-transparent group-hover:bg-clip-text group-hover:bg-gradient-to-r group-hover:from-primary group-hover:to-purple-500 transition-all duration-300">
                Open Kounter
              </h1>
              <span class="hidden text-[10px] text-gray-500 font-medium uppercase tracking-wider leading-none mt-1 md:block">访客计数与访问趋势</span>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <span
              v-if="storageBadgeLabel"
              role="status"
              :title="`当前存储引擎：${storageMode === 'postgresql' ? 'Makers PostgreSQL' : 'EdgeOne Blob'}`"
              class="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium select-none"
              :class="storageMode === 'postgresql'
                ? 'border-primary/30 bg-primary/10 text-primary'
                : 'border-control-border bg-control text-gray-300'"
            >
              <svg v-if="storageMode === 'postgresql'" xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
              </svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
              </svg>
              <span class="hidden sm:inline">存储:</span>
              <span>{{ storageBadgeLabel }}</span>
            </span>

            <ThemeSwitcher :model-value="themeMode" @update:model-value="setThemeMode" />
            <button
              class="button-secondary button-compact group sm:px-3"
              title="退出登录"
              @click="handleLogout"
            >
              <span class="hidden sm:inline">退出登录</span>
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 group-hover:translate-x-0.5 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main class="w-full flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div v-if="authMessage && !isLoggedIn" role="status" class="mb-6 max-w-md mx-auto space-y-3 rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-400">
          <p>{{ authMessage }}</p>
          <button v-if="token" class="button-secondary button-compact" @click="verifyStoredToken">重试验证已保存的 Token</button>
        </div>
        <!-- OIDC 消息提示 -->
        <div
          v-if="oidcMessage && !isLoggedIn"
          class="mb-6 max-w-md mx-auto p-4 rounded-xl text-sm text-center flex items-center justify-center gap-2"
          :class="oidcMessage.includes('成功') ? 'bg-green-500/10 text-green-400 border border-green-500/20' : 'bg-red-500/10 text-red-400 border border-red-500/20'"
        >
          <svg v-if="oidcMessage.includes('成功')" xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <svg v-else xmlns="http://www.w3.org/2000/svg" class="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          {{ oidcMessage }}
        </div>

        <router-view v-slot="{ Component }">
          <transition
            enter-active-class="transition ease-out duration-200"
            enter-from-class="opacity-0 translate-y-2"
            enter-to-class="opacity-100 translate-y-0"
            leave-active-class="transition ease-in duration-150"
            leave-from-class="opacity-100 translate-y-0"
            leave-to-class="opacity-0 translate-y-2"
            mode="out-in"
          >
            <component
              :is="Component"
              :token="token"
              :isLoggedIn="isLoggedIn"
              @login="handleLogin"
              @storage-mode="handleStorageMode"
            />
          </transition>
        </router-view>
      </main>

      <footer v-if="!isNotFoundPage" class="mt-auto border-t border-dark-700/50 bg-dark-800/75 backdrop-blur-xl">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col items-center justify-between gap-3 sm:flex-row">
          <div class="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-xs text-gray-500 sm:justify-start">
            <span class="inline-flex items-center gap-1.5 font-semibold text-gray-300">
              <BrandLogo class="h-4 w-4" :interactive="false" decorative />
              Open Kounter
            </span>
            <span class="text-dark-600" aria-hidden="true">·</span>
            <span>
              Designed by
              <a href="https://www.mintimate.cn" target="_blank" rel="noopener noreferrer" class="font-medium text-gray-400 hover:text-primary transition-colors">Mintimate</a>
            </span>
            <span class="text-dark-600" aria-hidden="true">·</span>
            <span>Powered by EdgeOne Makers</span>
          </div>

          <div class="flex items-center gap-2">
            <a
              href="https://github.com/Mintimate/open-kounter"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1.5 rounded-md border border-control-border bg-control px-2.5 py-1 text-xs font-medium text-gray-400 transition-colors hover:border-control-border-hover hover:bg-control-hover hover:text-primary"
            >
              <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" clip-rule="evenodd" /></svg>
              <span>GitHub</span>
            </a>
            <a
              href="https://cnb.cool/Mintimate/tool-forge/open-kounter"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1.5 rounded-md border border-control-border bg-control px-2.5 py-1 text-xs font-medium text-gray-400 transition-colors hover:border-control-border-hover hover:bg-control-hover hover:text-primary"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 320 320" fill="currentColor" aria-hidden="true">
                <path d="M228.906 40.2412C229.882 37.5108 228.906 34.3903 226.759 32.44C219.342 26.004 200.799 12.3519 173.082 10.4016C141.852 8.06121 122.528 16.4475 112.769 22.6885C108.474 25.4189 108.279 31.4649 112.183 34.3903L191.625 96.2149C198.652 101.676 208.997 98.5553 211.729 90.169L228.711 40.2412H228.906Z" />
                <path d="M32.9381 223.564C29.6199 225.71 28.2536 229.805 29.2295 233.511C32.1573 244.432 41.3312 266.861 66.9009 287.534C92.4706 308.012 122.725 310.353 135.607 309.963C139.511 309.963 142.829 307.427 144 303.722L194.945 142.627C198.653 130.925 185.576 121.173 175.426 127.999L32.9381 223.564Z" />
                <path d="M70.2169 53.4955C67.6794 52.5203 64.9468 52.7153 62.6045 53.8855C53.2355 58.9563 29.032 74.7538 16.54 107.324C6.78054 132.288 10.0987 159.982 12.8314 173.439C13.6121 177.925 18.2967 180.46 22.5908 178.705L175.424 119.026C186.354 114.735 186.354 99.3276 175.424 95.0369L70.2169 53.4955Z" />
                <path d="M297.03 168.968C301.519 171.893 307.57 169.358 308.351 164.092C310.303 150.05 312.06 125.866 304.057 107.338C293.321 82.9591 274.974 67.7468 266.19 61.7008C263.458 59.7505 259.749 59.9456 257.212 62.2859L218.564 96.4162C212.318 102.072 212.904 112.019 219.931 116.699L297.03 168.968Z" />
                <path d="M189.089 299.428C188.699 303.914 192.603 307.814 197.092 307.229C211.731 305.669 241.79 299.818 264.237 278.365C286.098 257.496 293.32 232.728 295.272 222.781C295.858 220.051 295.272 217.32 293.515 215.175L225.98 131.897C218.758 122.925 204.119 127.411 203.143 138.918L189.089 299.233V299.428Z" />
              </svg>
              <span>CNB</span>
            </a>
          </div>
        </div>
      </footer>
    </template>
  </div>
</template>

<style>
.animate-gradient-xy {
  background-size: 200% 200%;
  animation: gradient-xy 3s ease infinite;
}

@keyframes gradient-xy {
  0%, 100% {
    background-position: 0% 50%;
  }
  50% {
    background-position: 100% 50%;
  }
}
</style>
