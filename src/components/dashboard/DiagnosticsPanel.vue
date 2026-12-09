<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])

const loading = ref(false)
const simLoading = ref(false)
const error = ref('')
const diag = ref(null)
const probe = ref(null)
const testOrigin = ref(typeof window !== 'undefined' ? window.location.origin : '')
const testTarget = ref('')
const simResult = ref(null)
const lifecycleController = new AbortController()

const currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
const currentHost = typeof window !== 'undefined' ? window.location.hostname : ''

const passkeyAligned = computed(() => {
  if (!diag.value?.passkey || !currentOrigin) return null
  return diag.value.passkey.origin === currentOrigin && diag.value.passkey.rpId === currentHost
})

const originSummary = computed(() => {
  const check = simResult.value?.originCheck
  if (!check) return null
  if (check.reason === 'allow_all') return { ok: true, text: '允许（当前未配置白名单限制，默认放行全部来源）' }
  if (check.reason === 'wildcard_all') return { ok: true, text: '允许（命中全局通配规则 *）' }
  if (check.reason === 'matched') return { ok: true, text: `允许（命中规则 ${check.matchedRule}）` }
  if (check.reason === 'invalid_origin') return { ok: false, text: '来源格式无效（需输入如 https://example.com 的完整来源）' }
  return { ok: false, text: '已拒绝（未命中当前域名白名单）' }
})

const targetSummary = computed(() => {
  const check = simResult.value?.targetCheck
  if (!check) return null
  if (check.ignored) return { ok: false, text: `已忽略（命中规则 ${check.matchedRule}，递增请求不入库）` }
  return { ok: true, text: '正常计数（未被忽略规则拦截）' }
})

const runDiagnostics = async () => {
  if (loading.value || lifecycleController.signal.aborted) return
  loading.value = true
  error.value = ''

  try {
    const probeStart = Date.now()
    const [diagRes, probeRes] = await Promise.all([
      requestJson('/api/counter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${props.token}`
        },
        signal: lifecycleController.signal,
        body: JSON.stringify({ action: 'diagnose' })
      }),
      requestJson('/api/counter?target=site-pv', {
        method: 'GET',
        signal: lifecycleController.signal
      }).then((data) => ({
        ok: data.code === 0,
        latencyMs: Math.max(1, Date.now() - probeStart),
        sitePv: data.code === 0 ? data.data?.time ?? 0 : null
      })).catch(() => ({ ok: false, latencyMs: Math.max(1, Date.now() - probeStart), sitePv: null }))
    ])
    if (lifecycleController.signal.aborted) return

    if (diagRes.code === 0 && diagRes.data) {
      diag.value = diagRes.data
    } else {
      error.value = diagRes.message || '读取诊断信息失败'
    }
    probe.value = probeRes
  } catch (e) {
    if (!lifecycleController.signal.aborted) error.value = e.message || '自检请求失败'
  } finally {
    if (!lifecycleController.signal.aborted) loading.value = false
  }
}

const runSimulation = async () => {
  const origin = testOrigin.value.trim()
  const target = testTarget.value.trim()
  if ((!origin && !target) || simLoading.value || lifecycleController.signal.aborted) return
  simLoading.value = true
  error.value = ''

  try {
    const res = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'diagnose',
        ...(origin ? { testOrigin: origin } : {}),
        ...(target ? { testTarget: target } : {})
      })
    })
    if (lifecycleController.signal.aborted) return
    if (res.code === 0 && res.data) {
      diag.value = res.data
      simResult.value = {
        originCheck: res.data.originCheck,
        targetCheck: res.data.targetCheck
      }
    } else {
      error.value = res.message || '模拟校验失败'
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) error.value = e.message || '模拟校验请求失败'
  } finally {
    if (!lifecycleController.signal.aborted) simLoading.value = false
  }
}

defineExpose({ runDiagnostics })

onMounted(runDiagnostics)

onBeforeUnmount(() => {
  lifecycleController.abort()
})
</script>

<template>
  <div class="surface-card p-5">
    <div class="flex items-center justify-between gap-2 mb-1">
      <div class="flex items-center gap-2">
        <h3 class="text-base font-semibold text-white">接口与策略自检</h3>
        <span
          v-if="probe"
          class="px-2 py-0.5 rounded text-xs border tabular-nums"
          :class="probe.ok
            ? 'bg-green-500/10 border-green-500/20 text-green-400'
            : 'bg-red-500/10 border-red-500/20 text-red-400'"
        >
          {{ probe.ok ? `正常 · ${probe.latencyMs}ms` : '探活异常' }}
        </span>
      </div>

      <button
        type="button"
        class="button-secondary button-compact"
        :disabled="loading"
        title="重新运行服务自检"
        @click="runDiagnostics"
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
    <p class="text-xs text-gray-500 mb-3">核对 Passkey 服务端域名参数、探测计数接口，并模拟验证来源白名单与忽略路径</p>

    <div class="space-y-3">
      <!-- 环境与 Passkey 核对 -->
      <div v-if="diag?.passkey" class="surface-subcard p-3 space-y-1.5 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="font-medium text-gray-300">Passkey 环境核对</span>
          <span
            v-if="passkeyAligned !== null"
            class="px-1.5 py-0.5 rounded text-[11px] border"
            :class="passkeyAligned
              ? 'bg-green-500/10 border-green-500/20 text-green-400'
              : 'bg-amber-500/10 border-amber-500/20 text-amber-400'"
          >
            {{ passkeyAligned ? '与当前域名一致' : '域名不一致' }}
          </span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] text-gray-400">
          <p class="truncate">RP ID：<code class="font-mono text-gray-200">{{ diag.passkey.rpId }}</code></p>
          <p class="truncate">Origin：<code class="font-mono text-gray-200">{{ diag.passkey.origin }}</code></p>
        </div>
        <p v-if="passkeyAligned === false" class="text-[11px] text-amber-400 leading-relaxed">
          当前访问地址为 <code class="font-mono">{{ currentOrigin }}</code>，若使用反代或自定义域名，请配置环境变量 <code class="font-mono">PASSKEY_ORIGIN</code>。
        </p>
      </div>

      <!-- 白名单 & 忽略路径模拟 -->
      <div class="space-y-2">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            v-model="testOrigin"
            type="text"
            placeholder="测试来源（如 https://mintimate.cn）"
            class="form-control field-compact"
            @keyup.enter="runSimulation"
          />
          <input
            v-model="testTarget"
            type="text"
            placeholder="测试路径（可选，如 /wp-login.php）"
            class="form-control field-compact"
            @keyup.enter="runSimulation"
          />
        </div>

        <button
          type="button"
          class="button-secondary button-compact w-full"
          :disabled="simLoading || (!testOrigin.trim() && !testTarget.trim())"
          @click="runSimulation"
        >
          {{ simLoading ? '校验中...' : '模拟策略校验' }}
        </button>
      </div>

      <div v-if="originSummary || targetSummary" class="surface-subcard p-3 space-y-1.5 text-xs">
        <div v-if="originSummary" class="flex items-start gap-2">
          <span class="shrink-0 font-semibold" :class="originSummary.ok ? 'text-green-400' : 'text-red-400'">
            {{ originSummary.ok ? '✓ 来源' : '✕ 来源' }}
          </span>
          <span class="text-gray-300 break-all">{{ originSummary.text }}</span>
        </div>
        <div v-if="targetSummary" class="flex items-start gap-2">
          <span class="shrink-0 font-semibold" :class="targetSummary.ok ? 'text-green-400' : 'text-amber-400'">
            {{ targetSummary.ok ? '✓ 路径' : '⊘ 路径' }}
          </span>
          <span class="text-gray-300 break-all">{{ targetSummary.text }}</span>
        </div>
      </div>

      <div v-if="error" class="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">
        {{ error }}
      </div>
    </div>
  </div>
</template>
