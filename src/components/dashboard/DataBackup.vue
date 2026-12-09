<script setup>
import { onBeforeUnmount, ref } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

import { requestJson } from '../../utils/requestJson.js'

const props = defineProps(['token'])
const emit = defineEmits(['refresh'])

const importLoading = ref(false)
const showImportModal = ref(false)
const showExportModal = ref(false)
const importData = ref(null)
const fileInput = ref(null)
const successMessage = ref('')
const errorMessage = ref('')
const exportLoading = ref(false)
const csvExportLoading = ref(false)
const migrateLoading = ref(false)
const showMigrateModal = ref(false)
const lifecycleController = new AbortController()

const openExportModal = () => {
  showExportModal.value = true
}

const triggerDownload = (blob, filename) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

const fetchExportPayload = async () => {
  const data = await requestJson('/api/counter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${props.token}`
    },
    signal: lifecycleController.signal,
    body: JSON.stringify({
      action: 'export_all'
    })
  })
  if (data.code !== 0) {
    throw new Error(data.message || '导出请求失败')
  }
  return data.data
}

const escapeCsvCell = (raw) => {
  const text = String(raw ?? '')
  // 防止电子表格软件将访客可控的 Target Key 解析为公式
  const safeText = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  if (/[",\r\n]/.test(safeText)) {
    return `"${safeText.replace(/"/g, '""')}"`
  }
  return safeText
}

const buildCountersCsv = (countersObject) => {
  const header = ['target', 'count', 'created_at', 'updated_at', 'created_iso', 'updated_iso']
  const rows = Object.entries(countersObject || {})
    .map(([target, record]) => {
      const count = typeof record === 'object' && record !== null ? Number(record.time) || 0 : Number(record) || 0
      const createdAt = typeof record === 'object' && record !== null ? Number(record.created_at) || 0 : 0
      const updatedAt = typeof record === 'object' && record !== null ? Number(record.updated_at) || 0 : 0
      return {
        target,
        count,
        createdAt,
        updatedAt,
        createdIso: createdAt > 0 ? new Date(createdAt).toISOString() : '',
        updatedIso: updatedAt > 0 ? new Date(updatedAt).toISOString() : ''
      }
    })
    .sort((left, right) => (right.count - left.count) || left.target.localeCompare(right.target))

  const lines = [
    header.join(','),
    ...rows.map((row) => [
      escapeCsvCell(row.target),
      row.count,
      row.createdAt,
      row.updatedAt,
      escapeCsvCell(row.createdIso),
      escapeCsvCell(row.updatedIso)
    ].join(','))
  ]
  return `\uFEFF${lines.join('\r\n')}`
}

const executeExport = async () => {
  exportLoading.value = true
  errorMessage.value = ''
  try {
    const payload = await fetchExportPayload()
    if (lifecycleController.signal.aborted) return
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const datePart = new Date().toISOString().slice(0, 10)
    triggerDownload(blob, `open-kounter-backup-${datePart}.json`)
    showExportModal.value = false
    showSuccess('JSON 备份导出成功，文件已开始下载。')
  } catch (e) {
    if (!lifecycleController.signal.aborted) errorMessage.value = '导出失败: ' + e.message
  } finally {
    if (!lifecycleController.signal.aborted) exportLoading.value = false
  }
}

const executeCsvExport = async () => {
  if (csvExportLoading.value) return
  csvExportLoading.value = true
  errorMessage.value = ''
  try {
    const payload = await fetchExportPayload()
    if (lifecycleController.signal.aborted) return
    const csvContent = buildCountersCsv(payload.counters)
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' })
    const datePart = new Date().toISOString().slice(0, 10)
    triggerDownload(blob, `open-kounter-counters-${datePart}.csv`)
    showSuccess('CSV 统计报表已导出。')
  } catch (e) {
    if (!lifecycleController.signal.aborted) errorMessage.value = 'CSV 导出失败: ' + e.message
  } finally {
    if (!lifecycleController.signal.aborted) csvExportLoading.value = false
  }
}

const triggerImport = () => {
  fileInput.value.click()
}

let feedbackTimer = null
let errorTimer = null

const showSuccess = (msg) => {
  successMessage.value = msg
  clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    successMessage.value = ''
  }, 3000)
}

onBeforeUnmount(() => {
  lifecycleController.abort()
  clearTimeout(feedbackTimer)
  clearTimeout(errorTimer)
})

const openMigrateModal = () => {
  showMigrateModal.value = true
}

const executeLegacyMigration = async () => {
  migrateLoading.value = true
  errorMessage.value = ''

  try {
    const legacyData = await requestJson('/legacy-api/migrate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'export_all',
        token: props.token
      })
    })
    if (lifecycleController.signal.aborted) return
    if (legacyData.code !== 0) {
      throw new Error(legacyData.message || '旧 KV 导出失败')
    }

    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'migrate_legacy',
        legacyBundle: legacyData.data
      })
    })
    if (lifecycleController.signal.aborted) return

    if (data.code === 0) {
      showMigrateModal.value = false
      showSuccess(`旧 KV 数据已迁入当前存储，共导入 ${data.data.importedCounters} 个计数器。`)
      emit('refresh')
    } else {
      errorMessage.value = '迁移失败: ' + data.message
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) errorMessage.value = '迁移出错: ' + e.message
  } finally {
    if (!lifecycleController.signal.aborted) migrateLoading.value = false
  }
}

const handleFileChange = (event) => {
  const file = event.target.files[0]
  if (!file) return

  const reader = new FileReader()
  reader.onload = (e) => {
    try {
      const json = JSON.parse(e.target.result)

      // Check for LeanCloud format (Array)
      if (Array.isArray(json)) {
        const counters = {}
        let validCount = 0

        json.forEach((item) => {
          if (item.target && typeof item.time === 'number') {
            counters[item.target] = {
              time: item.time,
              created_at: item.createdAt ? new Date(item.createdAt).getTime() : Date.now(),
              updated_at: item.updatedAt ? new Date(item.updatedAt).getTime() : Date.now()
            }
            validCount++
          }
        })

        if (validCount === 0) {
          throw new Error('无法识别的 LeanCloud 导出格式：未找到有效的计数器数据')
        }

        importData.value = {
          counters,
          allowedDomains: []
        }
      } else {
        if (!json.counters || !json.allowedDomains) {
          throw new Error('无效的备份文件格式：缺少必要字段')
        }
        importData.value = json
      }

      showImportModal.value = true
    } catch (err) {
      errorMessage.value = '解析文件失败: ' + err.message
      clearTimeout(errorTimer)
      errorTimer = setTimeout(() => {
        errorMessage.value = ''
      }, 3000)
    }
    event.target.value = ''
  }
  reader.readAsText(file)
}

const closeImportModal = () => {
  showImportModal.value = false
  importData.value = null
}

const executeImport = async () => {
  importLoading.value = true
  errorMessage.value = ''
  try {
    const data = await requestJson('/api/counter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${props.token}`
      },
      signal: lifecycleController.signal,
      body: JSON.stringify({
        action: 'import_all',
        data: importData.value
      })
    })
    if (lifecycleController.signal.aborted) return

    if (data.code === 0) {
      showSuccess(`导入成功！共恢复 ${data.data.imported} 个计数器。`)
      closeImportModal()
      emit('refresh')
    } else {
      errorMessage.value = '导入失败: ' + data.message
    }
  } catch (e) {
    if (!lifecycleController.signal.aborted) errorMessage.value = '导入出错: ' + e.message
  } finally {
    if (!lifecycleController.signal.aborted) importLoading.value = false
  }
}
</script>

<template>
  <div class="surface-card p-5">
    <h3 class="text-base font-semibold text-white mb-1">数据备份与报表导出</h3>
    <p class="text-xs text-gray-500 mb-3">导出完整 JSON 备份、CSV 分析报表，或从备份 / LeanCloud 数据恢复</p>

    <div class="space-y-2.5">
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          class="button-secondary button-compact"
          @click="openExportModal"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span>导出 JSON</span>
        </button>

        <button
          type="button"
          class="button-secondary button-compact"
          :disabled="csvExportLoading"
          @click="executeCsvExport"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <span>{{ csvExportLoading ? '导出中...' : '导出 CSV' }}</span>
        </button>

        <input
          ref="fileInput"
          type="file"
          accept=".json"
          class="hidden"
          @change="handleFileChange"
        />
        <button
          type="button"
          class="button-secondary button-compact"
          @click="triggerImport"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          <span>导入 JSON</span>
        </button>
      </div>

      <button
        type="button"
        class="button-success-outline button-compact w-full"
        @click="openMigrateModal"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 7h16M4 12h16M4 17h10" />
        </svg>
        <span>迁移旧 KV 数据</span>
      </button>

      <div v-if="successMessage" class="text-xs text-green-400 text-center py-1.5 px-2 bg-green-500/10 rounded-lg border border-green-500/20">
        {{ successMessage }}
      </div>

      <div v-if="errorMessage" class="text-xs text-red-400 text-center py-1.5 px-2 bg-red-500/10 rounded-lg border border-red-500/20">
        {{ errorMessage }}
      </div>
    </div>
  </div>

  <!-- Export Confirmation Modal -->
  <ConfirmModal
    v-model:show="showExportModal"
    title="确认导出备份数据"
    confirm-text="确认导出"
    :loading="exportLoading"
    @confirm="executeExport"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      您即将导出完整 JSON 备份文件（包含全部计数器、按日趋势及白名单配置）。
    </p>
    <div class="mt-4 p-3 surface-subcard text-xs text-gray-400">
      <p>导出的备份文件可直接用于「导入 JSON」完整恢复。</p>
    </div>
  </ConfirmModal>

  <!-- Import Confirmation Modal -->
  <ConfirmModal
    v-model:show="showImportModal"
    title="危险操作确认"
    variant="danger"
    confirm-text="确认覆盖导入"
    require-confirm-input="我确认覆盖全部数据"
    :loading="importLoading"
    @confirm="executeImport"
    @cancel="closeImportModal"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      您正在尝试导入数据。此操作将 <span class="text-red-400 font-bold">永久覆盖并替换</span> 当前所有的计数器和配置数据。
    </p>
    <div class="mt-4 p-3 surface-subcard text-xs text-gray-400 space-y-1">
      <p>包含计数器：<span class="text-white tabular-nums">{{ importData ? Object.keys(importData.counters).length : 0 }}</span> 个</p>
      <p>包含配置项：<span class="text-white tabular-nums">{{ importData ? (importData.allowedDomains || []).length : 0 }}</span> 个</p>
    </div>
  </ConfirmModal>

  <ConfirmModal
    v-model:show="showMigrateModal"
    title="迁移旧 KV 数据"
    confirm-text="确认迁移"
    :loading="migrateLoading"
    @confirm="executeLegacyMigration"
  >
    <p class="text-gray-400 text-sm leading-relaxed">
      将尝试从旧版 KV 存储读取计数器、配置和 Passkey 数据，并覆盖写入当前配置的存储。
    </p>
    <div class="mt-4 p-3 surface-subcard text-xs text-gray-400">
      <p>建议在首次迁移旧 KV 数据时执行一次。</p>
      <p class="mt-1 text-amber-400">此操作会覆盖当前存储中的历史迁移数据，请确认当前登录 Token 仍可访问旧 KV。</p>
    </div>
  </ConfirmModal>
</template>
