<script setup>
import { ref } from 'vue'

import AnalyticsOverview from './dashboard/AnalyticsOverview.vue'
import ChallengeMaintenance from './dashboard/ChallengeMaintenance.vue'
import CounterList from './dashboard/CounterList.vue'
import DataBackup from './dashboard/DataBackup.vue'
import DomainConfig from './dashboard/DomainConfig.vue'
import IntegrationGuide from './dashboard/IntegrationGuide.vue'
import OidcManager from './dashboard/OidcManager.vue'
import PasskeyManager from './dashboard/PasskeyManager.vue'
import SingleCounterManager from './dashboard/SingleCounterManager.vue'
import StorageOverview from './dashboard/StorageOverview.vue'

defineProps(['token'])
const emit = defineEmits(['storage-mode'])

const activeTab = ref('analytics')
const summary = ref(null)
const summaryState = ref({ loading: true, error: '' })
const activeFilter = ref('all')
const activePrefix = ref('')
const counterListRef = ref(null)
const domainConfigRef = ref(null)
const storageOverviewRef = ref(null)
const listAnchorRef = ref(null)

const handleRefreshStorageInfo = () => {
  storageOverviewRef.value?.loadStorageInfo()
}

const handleRefreshList = () => {
  counterListRef.value?.loadCounters()
}

const handleFullRefresh = () => {
  handleRefreshList()
  domainConfigRef.value?.loadConfig()
  handleRefreshStorageInfo()
}

const scrollToCounterList = () => {
  listAnchorRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

const handleSelectFilter = (filter) => {
  activeTab.value = 'analytics'
  counterListRef.value?.applyFilter(filter)
  scrollToCounterList()
}

const handleSelectPrefix = (prefix) => {
  activeTab.value = 'analytics'
  counterListRef.value?.applyPrefix(prefix)
  scrollToCounterList()
}

const handleSelectTarget = (target) => {
  activeTab.value = 'analytics'
  counterListRef.value?.focusTarget(target)
  scrollToCounterList()
}
</script>

<template>
  <div class="space-y-5">
    <!-- 顶部分段视图导航 -->
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div
        class="inline-flex flex-wrap self-start rounded-xl border border-control-border bg-control p-1 shadow-sm"
        role="tablist"
        aria-label="仪表盘功能分区"
      >
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'analytics'"
          class="inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all"
          :class="activeTab === 'analytics'
            ? 'bg-primary/15 text-primary shadow-sm'
            : 'text-gray-400 hover:text-gray-200'"
          @click="activeTab = 'analytics'"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
          </svg>
          <span>数据看板</span>
        </button>

        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'settings'"
          class="inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all"
          :class="activeTab === 'settings'
            ? 'bg-primary/15 text-primary shadow-sm'
            : 'text-gray-400 hover:text-gray-200'"
          @click="activeTab = 'settings'"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <span>系统设置与维护</span>
        </button>

        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'guide'"
          class="inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all"
          :class="activeTab === 'guide'
            ? 'bg-primary/15 text-primary shadow-sm'
            : 'text-gray-400 hover:text-gray-200'"
          @click="activeTab = 'guide'"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
          </svg>
          <span>接入指南</span>
        </button>
      </div>

      <p class="text-xs text-gray-500">
        {{
          activeTab === 'analytics'
            ? '全宽展示统计趋势、目录分布与计数器列表'
            : activeTab === 'settings'
              ? '查看存储架构状态，管理无密码凭证、来源白名单与备份维护'
              : '查看公开计数与管理 API 语法、适配器约定与 AI 迁移命令'
        }}
      </p>
    </div>

    <!-- 分区一：数据看板（使用 v-show 保持列表与概览请求状态） -->
    <div v-show="activeTab === 'analytics'" class="space-y-5">
      <AnalyticsOverview
        :summary="summary"
        :loading="summaryState.loading"
        :error="summaryState.error"
        :active-filter="activeFilter"
        :active-prefix="activePrefix"
        @refresh="handleRefreshList"
        @select-filter="handleSelectFilter"
        @select-prefix="handleSelectPrefix"
        @select-target="handleSelectTarget"
      />

      <div ref="listAnchorRef">
        <CounterList
          ref="counterListRef"
          :token="token"
          @summary="summary = $event"
          @load-state="summaryState = $event"
          @filter-change="activeFilter = $event"
          @prefix-change="activePrefix = $event"
        />
      </div>
    </div>

    <!-- 分区二：系统设置与维护 -->
    <div v-show="activeTab === 'settings'" class="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
      <div class="space-y-5">
        <div>
          <h2 class="text-sm font-semibold text-gray-300 uppercase tracking-wider mb-3">身份认证与访问控制</h2>
          <div class="space-y-4">
            <PasskeyManager
              :token="token"
              @change="handleRefreshStorageInfo"
            />
            <OidcManager
              :token="token"
              @change="handleRefreshStorageInfo"
            />
            <DomainConfig
              ref="domainConfigRef"
              :token="token"
              @change="handleRefreshStorageInfo"
            />
          </div>
        </div>
      </div>

      <div class="space-y-5">
        <div>
          <h2 class="text-sm font-semibold text-gray-300 uppercase tracking-wider mb-3">数据管理与存储维护</h2>
          <div class="space-y-4">
            <StorageOverview
              ref="storageOverviewRef"
              :token="token"
              @storage-mode="emit('storage-mode', $event)"
            />
            <DataBackup
              :token="token"
              @refresh="handleFullRefresh"
            />
            <ChallengeMaintenance :token="token" />
            <SingleCounterManager
              :token="token"
              @refresh="handleRefreshList"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- 分区三：接入指南 -->
    <div v-show="activeTab === 'guide'">
      <IntegrationGuide />
    </div>
  </div>
</template>
