<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'

import BaseSelect from '../common/BaseSelect.vue'

import {
  buildIntegrationSnippets,
  DEFAULT_BASE_URL,
  DEFAULT_SAMPLE_TARGET,
  SAMPLE_TARGET_PRESETS,
  SKILL_INSTALL_COMMANDS
} from '../../utils/integrationSnippets.js'

const detectedOrigin = typeof window !== 'undefined' && window.location?.origin
  ? window.location.origin
  : DEFAULT_BASE_URL

const baseUrl = ref(detectedOrigin)
const sampleTarget = ref(DEFAULT_SAMPLE_TARGET)
const codeFormat = ref('curl')
const copiedId = ref('')
const copyError = ref('')
const expandedResponses = ref({})
let copyResetTimer = null

const guideData = computed(() => buildIntegrationSnippets({
  baseUrl: baseUrl.value,
  target: sampleTarget.value,
  format: codeFormat.value
}))

const badgeTarget = ref('site-pv')
const badgeLabel = ref('Visits')
const badgeColor = ref('blue')
const badgeStyle = ref('flat')
const badgeCompact = ref(false)

const BADGE_COLORS = [
  { id: 'blue', name: '蓝色', dotClass: 'bg-primary' },
  { id: 'emerald', name: '绿色', dotClass: 'bg-success' },
  { id: 'purple', name: '紫色', dotClass: 'bg-purple-500' },
  { id: 'amber', name: '琥珀', dotClass: 'bg-amber-500' },
  { id: 'rose', name: '玫红', dotClass: 'bg-danger' },
  { id: 'slate', name: '石板灰', dotClass: 'bg-gray-500' }
]

const BADGE_STYLES = [
  { value: 'flat', label: '圆角 (flat)' },
  { value: 'flat-square', label: '直角 (square)' },
  { value: 'pill', label: '胶囊 (pill)' }
]

const badgeQuery = computed(() => {
  const params = new URLSearchParams()
  params.set('target', badgeTarget.value.trim() || 'site-pv')
  if (badgeLabel.value.trim() && badgeLabel.value.trim() !== 'Visits') {
    params.set('label', badgeLabel.value.trim())
  }
  if (badgeColor.value !== 'blue') params.set('color', badgeColor.value)
  if (badgeStyle.value !== 'flat') params.set('style', badgeStyle.value)
  if (badgeCompact.value) params.set('compact', '1')
  return params.toString()
})

const badgePreviewPath = computed(() => `/api/badge?${badgeQuery.value}`)
const badgeFullUrl = computed(() => `${guideData.value.baseUrl}/api/badge?${badgeQuery.value}`)
const badgeJsonUrl = computed(() => `${guideData.value.baseUrl}/api/badge?${badgeQuery.value}&format=json`)
const badgeMarkdown = computed(() => `![${badgeLabel.value.trim() || 'Visits'}](${badgeFullUrl.value})`)
const badgeHtml = computed(() => `<img src="${badgeFullUrl.value}" alt="${badgeLabel.value.trim() || 'Visits'}" />`)

const toggleResponse = (id) => {
  expandedResponses.value = {
    ...expandedResponses.value,
    [id]: !expandedResponses.value[id]
  }
}

const resetBaseUrl = () => {
  baseUrl.value = detectedOrigin
}

const copyText = async (id, text) => {
  copyError.value = ''
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else if (typeof document !== 'undefined') {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(textarea)
      if (!ok) {
        throw new Error('浏览器拒绝剪贴板写入')
      }
    } else {
      throw new Error('当前环境不支持剪贴板')
    }

    copiedId.value = id
    if (copyResetTimer) {
      clearTimeout(copyResetTimer)
    }
    copyResetTimer = setTimeout(() => {
      copiedId.value = ''
      copyResetTimer = null
    }, 1800)
  } catch (err) {
    copyError.value = `复制失败：${err?.message || '请手动选中代码复制'}`
  }
}

onBeforeUnmount(() => {
  if (copyResetTimer) {
    clearTimeout(copyResetTimer)
    copyResetTimer = null
  }
})
</script>

<template>
  <div class="space-y-5">
    <!-- 顶部概览与实时示例参数 -->
    <div class="surface-card p-5 space-y-4">
      <div class="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-base font-semibold text-white">API 接入与语法指引</h2>
            <span class="rounded border border-success/30 bg-success/10 px-2 py-0.5 text-xs font-mono text-success">
              GET /api/counter
            </span>
            <span class="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-mono text-primary">
              POST /api/counter
            </span>
          </div>
          <p class="mt-1.5 text-xs leading-relaxed text-gray-400">
            Open Kounter 统一采用 <code class="text-gray-200">GET</code>（查询）与
            <code class="text-gray-200">POST + JSON action</code>（自增、设置、删除、列表与配置），不使用
            <code class="text-gray-200">PUT</code> / <code class="text-gray-200">DELETE</code> HTTP 方法；所有 JSON 接口返回 HTTP
            <code class="text-gray-200">200</code> 与业务字段
            <code class="text-gray-200">code: 0 | 1000 | 1404</code>。
          </p>
        </div>

        <div
          class="inline-flex self-start rounded-lg border border-control-border bg-control p-0.5 shrink-0"
          role="group"
          aria-label="代码示例格式"
        >
          <button
            type="button"
            class="rounded-md px-3 py-1 text-xs font-medium transition-colors"
            :class="codeFormat === 'curl'
              ? 'bg-primary/15 text-primary'
              : 'text-gray-400 hover:text-gray-200'"
            @click="codeFormat = 'curl'"
          >
            cURL
          </button>
          <button
            type="button"
            class="rounded-md px-3 py-1 text-xs font-medium transition-colors"
            :class="codeFormat === 'fetch'
              ? 'bg-primary/15 text-primary'
              : 'text-gray-400 hover:text-gray-200'"
            @click="codeFormat = 'fetch'"
          >
            JavaScript (fetch)
          </button>
        </div>
      </div>

      <!-- 可编辑基础地址与示例 Target -->
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div class="surface-subcard p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <label for="guide-base-url" class="text-xs font-medium text-gray-300">
              服务基础地址（Base URL）
            </label>
            <div class="flex items-center gap-1.5">
              <button
                v-if="baseUrl !== detectedOrigin"
                type="button"
                class="button-secondary button-compact"
                @click="resetBaseUrl"
              >
                恢复当前域名
              </button>
              <button
                type="button"
                class="button-secondary button-compact"
                @click="copyText('base-url', guideData.counterUrl)"
              >
                {{ copiedId === 'base-url' ? '已复制端点' : '复制端点' }}
              </button>
            </div>
          </div>
          <input
            id="guide-base-url"
            v-model="baseUrl"
            type="url"
            class="form-control field-compact w-full font-mono text-xs"
            placeholder="https://counter.example.com"
          >
        </div>

        <div class="surface-subcard p-3.5 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label for="guide-sample-target" class="text-xs font-medium text-gray-300">
              示例 Target Key
            </label>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="preset in SAMPLE_TARGET_PRESETS"
                :key="preset.value"
                type="button"
                class="rounded-md border px-2 py-0.5 text-xs transition-colors"
                :class="sampleTarget === preset.value
                  ? 'border-primary/50 bg-primary/15 text-primary'
                  : 'border-control-border bg-control text-gray-400 hover:text-gray-200'"
                @click="sampleTarget = preset.value"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>
          <input
            id="guide-sample-target"
            v-model="sampleTarget"
            type="text"
            class="form-control field-compact w-full font-mono text-xs"
            placeholder="/posts/hello-world/"
          >
        </div>
      </div>

      <p
        v-if="copyError"
        class="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning"
      >
        {{ copyError }}
      </p>
    </div>

    <!-- 分区一：公开计数接口 -->
    <section class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-gray-300 uppercase tracking-wider">
          公开计数接口（无需认证）
        </h3>
        <span class="text-xs text-gray-500">
          写操作受「域名白名单」限制；Target Key 非空且 ≤ 2048 字符
        </span>
      </div>

      <div class="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <article
          v-for="item in guideData.publicEndpoints"
          :key="item.id"
          class="surface-card p-4 flex flex-col gap-3"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="space-y-1 min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span
                  class="rounded border px-1.5 py-0.5 text-xs font-mono font-semibold"
                  :class="item.method === 'GET'
                    ? 'border-success/30 bg-success/10 text-success'
                    : 'border-primary/30 bg-primary/10 text-primary'"
                >
                  {{ item.method }}
                </span>
                <code class="text-xs text-gray-300 truncate">{{ item.endpoint }}</code>
              </div>
              <h4 class="text-sm font-semibold text-white">{{ item.title }}</h4>
            </div>
            <button
              type="button"
              class="button-secondary button-compact shrink-0"
              @click="copyText(item.id, item.code)"
            >
              {{ copiedId === item.id ? '已复制' : '复制' }}
            </button>
          </div>

          <p class="text-xs leading-relaxed text-gray-400">
            {{ item.description }}
          </p>

          <pre class="surface-subcard p-3 text-xs font-mono text-gray-200 overflow-x-auto leading-relaxed flex-1"><code>{{ item.code }}</code></pre>

          <div class="flex items-center justify-between gap-2 pt-1">
            <span class="text-xs text-gray-500">{{ item.access }}</span>
            <button
              type="button"
              class="text-xs text-primary hover:text-primary-hover transition-colors"
              @click="toggleResponse(item.id)"
            >
              {{ expandedResponses[item.id] ? '收起响应示例' : '查看响应示例' }}
            </button>
          </div>

          <pre
            v-if="expandedResponses[item.id]"
            class="surface-subcard p-3 text-xs font-mono text-gray-300 overflow-x-auto leading-relaxed"
          ><code>{{ item.response }}</code></pre>
        </article>
      </div>
    </section>

    <!-- 分区二：管理接口 -->
    <section class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-gray-300 uppercase tracking-wider">
          管理接口（Bearer Token 鉴权）
        </h3>
        <span class="text-xs text-gray-500">
          均通过 POST /api/counter + action 调用，覆盖与删除分别对应 set / delete
        </span>
      </div>

      <div class="rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-xs leading-relaxed text-warning">
        管理接口需在请求头携带 <code class="font-mono">Authorization: Bearer &lt;YOUR_TOKEN&gt;</code>，仅限服务端脚本、CI 或受信任工具调用，切勿将管理员 Token 写入前端公开页面。示例仅展示占位符，不输出当前登录凭证。
      </div>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <article
          v-for="item in guideData.adminEndpoints"
          :key="item.id"
          class="surface-card p-4 flex flex-col gap-3"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="space-y-1 min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-xs font-mono font-semibold text-primary">
                  {{ item.method }}
                </span>
                <span class="rounded border border-dark-600/80 bg-dark-700/60 px-1.5 py-0.5 text-xs font-mono text-gray-300">
                  {{ item.action }}
                </span>
                <span class="text-xs text-gray-500">{{ item.equivalentVerb }}</span>
              </div>
              <h4 class="text-sm font-semibold text-white">{{ item.title }}</h4>
            </div>
            <button
              type="button"
              class="button-secondary button-compact shrink-0"
              @click="copyText(item.id, item.code)"
            >
              {{ copiedId === item.id ? '已复制' : '复制' }}
            </button>
          </div>

          <p class="text-xs leading-relaxed text-gray-400">
            {{ item.description }}
          </p>

          <pre class="surface-subcard p-3 text-xs font-mono text-gray-200 overflow-x-auto leading-relaxed flex-1"><code>{{ item.code }}</code></pre>

          <div class="flex items-center justify-end">
            <button
              type="button"
              class="text-xs text-primary hover:text-primary-hover transition-colors"
              @click="toggleResponse(item.id)"
            >
              {{ expandedResponses[item.id] ? '收起响应示例' : '查看响应示例' }}
            </button>
          </div>

          <pre
            v-if="expandedResponses[item.id]"
            class="surface-subcard p-3 text-xs font-mono text-gray-300 overflow-x-auto leading-relaxed"
          ><code>{{ item.response }}</code></pre>
        </article>
      </div>
    </section>

    <!-- 分区三：动态 SVG 访问量徽章生成器 -->
    <section class="surface-card p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-semibold text-white">动态 SVG 访问量徽章</h3>
          <p class="text-xs text-gray-500 mt-0.5">
            直接嵌入 GitHub README、个人主页或博客页脚，无需 JavaScript，支持原生 SVG 与 Shields.io JSON 端点
          </p>
        </div>
        <div class="surface-subcard px-3 py-2 flex items-center gap-2">
          <span class="text-[11px] text-gray-500">实时预览</span>
          <img :src="badgePreviewPath" :alt="badgeLabel || 'Visits'" class="h-5" />
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-4">
        <div class="space-y-1">
          <label class="text-xs text-gray-400">目标 Target Key</label>
          <input
            v-model="badgeTarget"
            type="text"
            placeholder="site-pv"
            class="form-control field-compact w-full font-mono"
          />
          <div class="flex flex-wrap gap-1 pt-0.5">
            <button
              v-for="preset in ['site-pv', 'site-uv', '/']"
              :key="preset"
              type="button"
              class="rounded border border-control-border bg-control px-1.5 py-0.5 text-[11px] font-mono text-gray-400 hover:text-primary"
              @click="badgeTarget = preset"
            >
              {{ preset }}
            </button>
          </div>
        </div>

        <div class="space-y-1">
          <label class="text-xs text-gray-400">徽章标签文案</label>
          <input
            v-model="badgeLabel"
            type="text"
            maxlength="40"
            placeholder="Visits"
            class="form-control field-compact w-full"
          />
        </div>

        <div class="space-y-1">
          <label class="text-xs text-gray-400">样式与数字格式</label>
          <div class="flex items-center gap-2.5">
            <BaseSelect
              v-model="badgeStyle"
              :options="BADGE_STYLES"
              aria-label="选择徽章样式"
              min-width-class="flex-1 min-w-32"
            />
            <label class="inline-flex items-center gap-1.5 text-xs text-gray-400 shrink-0 cursor-pointer select-none">
              <input v-model="badgeCompact" type="checkbox" class="rounded border-control-border" />
              <span>紧凑 (1.2k)</span>
            </label>
          </div>
        </div>

        <div class="space-y-1">
          <label class="text-xs text-gray-400">主题色</label>
          <div class="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              v-for="c in BADGE_COLORS"
              :key="c.id"
              type="button"
              :title="c.name"
              class="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors"
              :class="badgeColor === c.id
                ? 'border-primary/40 bg-primary/10 text-primary font-medium'
                : 'border-control-border bg-control text-gray-400 hover:text-gray-200'"
              @click="badgeColor = c.id"
            >
              <span class="h-2 w-2 rounded-full" :class="c.dotClass"></span>
              <span>{{ c.name }}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
        <div class="surface-subcard p-3 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-gray-300">Markdown</span>
            <button
              type="button"
              class="button-secondary button-compact"
              @click="copyText('badge-md', badgeMarkdown)"
            >
              {{ copiedId === 'badge-md' ? '已复制' : '复制' }}
            </button>
          </div>
          <pre class="text-[11px] font-mono text-gray-200 overflow-x-auto"><code>{{ badgeMarkdown }}</code></pre>
        </div>

        <div class="surface-subcard p-3 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-gray-300">HTML</span>
            <button
              type="button"
              class="button-secondary button-compact"
              @click="copyText('badge-html', badgeHtml)"
            >
              {{ copiedId === 'badge-html' ? '已复制' : '复制' }}
            </button>
          </div>
          <pre class="text-[11px] font-mono text-gray-200 overflow-x-auto"><code>{{ badgeHtml }}</code></pre>
        </div>

        <div class="surface-subcard p-3 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-gray-300">Shields.io Endpoint JSON</span>
            <button
              type="button"
              class="button-secondary button-compact"
              @click="copyText('badge-json', badgeJsonUrl)"
            >
              {{ copiedId === 'badge-json' ? '已复制' : '复制' }}
            </button>
          </div>
          <pre class="text-[11px] font-mono text-gray-200 overflow-x-auto"><code>{{ badgeJsonUrl }}</code></pre>
        </div>
      </div>
    </section>

    <!-- 分区四：站点接入要点与 AI Skill 迁移 -->
    <section class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div class="surface-card p-5 space-y-3">
        <h3 class="text-base font-semibold text-white">站点接入与数据约束</h3>
        <ul class="space-y-2 text-xs leading-relaxed text-gray-400">
          <li class="surface-subcard p-3">
            <span class="font-semibold text-gray-200">站点 PV / UV 约定：</span>
            数据看板读取 <code class="font-mono text-gray-200">site-pv</code> 与
            <code class="font-mono text-gray-200">site-uv</code> 作为全站累计指标；UV 去重由接入端控制（官方
            <code class="font-mono text-gray-200">client/adapter.js</code> 采用 24 小时本地记录并在服务端确认递增后写入）。
          </li>
          <li class="surface-subcard p-3">
            <span class="font-semibold text-gray-200">减少请求与跨域预检：</span>
            页面加载同时统计全站与文章页时，优先使用 <code class="font-mono text-gray-200">batch_inc</code> 合并为单次请求；前端可配合
            <code class="font-mono text-gray-200">client/adapter.js</code> 直接兼容 LeanCloud <code class="font-mono text-gray-200">AV.Counter</code>。
          </li>
          <li class="surface-subcard p-3">
            <span class="font-semibold text-gray-200">字段与响应校验：</span>
            计数值仅接受非负安全整数（<code class="font-mono text-gray-200">0</code>～<code class="font-mono text-gray-200">Number.MAX_SAFE_INTEGER</code>）；调用端务必判断
            <code class="font-mono text-gray-200">result.code === 0</code> 而非仅判断 HTTP 200。
          </li>
        </ul>
      </div>

      <div class="surface-card p-5 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-base font-semibold text-white">AI Skill 自动迁移（LeanCloud → Open Kounter）</h3>
          <span class="rounded border border-primary/20 bg-primary/10 px-2 py-0.5 text-xs font-mono text-primary">
            migrate-to-open-kounter
          </span>
        </div>
        <p class="text-xs leading-relaxed text-gray-400">
          在目标网站根目录安装 Skill 后，直接把当前部署地址交给 AI 即可自动审查并替换 LeanCloud 计数逻辑。
        </p>

        <div class="space-y-2.5">
          <div class="surface-subcard p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium text-gray-300">安装命令（CNB 推荐）</span>
              <button
                type="button"
                class="button-secondary button-compact"
                @click="copyText('skill-cnb', SKILL_INSTALL_COMMANDS.cnb)"
              >
                {{ copiedId === 'skill-cnb' ? '已复制' : '复制' }}
              </button>
            </div>
            <pre class="text-xs font-mono text-gray-200 overflow-x-auto"><code>{{ SKILL_INSTALL_COMMANDS.cnb }}</code></pre>
          </div>

          <div class="surface-subcard p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium text-gray-300">安装命令（GitHub）</span>
              <button
                type="button"
                class="button-secondary button-compact"
                @click="copyText('skill-github', SKILL_INSTALL_COMMANDS.github)"
              >
                {{ copiedId === 'skill-github' ? '已复制' : '复制' }}
              </button>
            </div>
            <pre class="text-xs font-mono text-gray-200 overflow-x-auto"><code>{{ SKILL_INSTALL_COMMANDS.github }}</code></pre>
          </div>

          <div class="surface-subcard p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium text-gray-300">一键调用提示词（已填入当前地址）</span>
              <button
                type="button"
                class="button-primary button-compact"
                @click="copyText('skill-prompt', guideData.skillPrompt)"
              >
                {{ copiedId === 'skill-prompt' ? '已复制' : '复制提示词' }}
              </button>
            </div>
            <pre class="text-xs font-mono text-gray-200 whitespace-pre-wrap break-all"><code>{{ guideData.skillPrompt }}</code></pre>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
