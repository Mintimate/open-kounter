<script setup>
import { ref } from 'vue'

import ConfirmModal from '../common/ConfirmModal.vue'

const props = defineProps(['token'])
const emit = defineEmits(['refresh'])

const target = ref('')
const value = ref('')
const result = ref(null)
const singleError = ref('')
const singleLoading = ref(false)

const showDeleteModal = ref(false)
const deleteLoading = ref(false)

const callApi = async (action, payload = {}) => {
  singleLoading.value = true
  singleError.value = ''
  result.value = null
  
  try {
    let url = '/api/counter'
    let options = {
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${props.token}`
      }
    }

    if (action === 'get') {
      url += `?target=${encodeURIComponent(target.value)}`
      options.method = 'GET'
    } else {
      options.method = 'POST'
      options.body = JSON.stringify({
        action,
        target: target.value,
        ...payload
      })
    }

    const res = await fetch(url, options)
    const data = await res.json()
    
    if (data.code === 0) {
      result.value = data.data
      if (data.data.time !== undefined) {
        value.value = data.data.time
      }
      // Refresh list if needed
      if (action !== 'get') {
        emit('refresh')
      }
    } else {
      singleError.value = data.message
    }
  } catch (e) {
    singleError.value = e.message
  } finally {
    singleLoading.value = false
  }
}

const handleGet = () => {
  if (!target.value) return
  callApi('get')
}

const handleSet = () => {
  if (!target.value) return
  const count = typeof value.value === 'number' ? value.value
    : typeof value.value === 'string' && /^\d+$/.test(value.value) ? Number(value.value) : NaN
  if (!Number.isSafeInteger(count) || count < 0) {
    singleError.value = '请输入非负安全整数'
    return
  }
  callApi('set', { value: count })
}

const handleDelete = () => {
  if (!target.value) return
  showDeleteModal.value = true
}

const confirmDelete = async () => {
  deleteLoading.value = true
  try {
    await callApi('delete')
  } finally {
    deleteLoading.value = false
    showDeleteModal.value = false
  }
}

const numberFormatter = new Intl.NumberFormat('zh-CN')

const formatFieldLabel = (key) => {
  const labels = {
    target: 'Target Key',
    time: '当前计数',
    created_at: '创建时间',
    updated_at: '更新时间',
    deleted: '状态'
  }
  return labels[key] || key
}

const formatFieldValue = (key, val) => {
  if (key === 'created_at' || key === 'updated_at') {
    return val ? new Date(val).toLocaleString('zh-CN') : '-'
  }
  if (key === 'time') {
    return numberFormatter.format(Number(val) || 0)
  }
  if (key === 'deleted') {
    return val ? '已删除' : '-'
  }
  return typeof val === 'object' ? JSON.stringify(val) : val
}
</script>

<template>
  <div class="surface-card p-5">
    <h3 class="text-base font-semibold text-white mb-1">管理单个计数器</h3>
    <p class="text-xs text-gray-500 mb-3">按完整 Target Key 精确查询、创建、修改或删除</p>
    
    <div class="space-y-2">
      <div>
        <div class="flex flex-col sm:flex-row gap-2">
          <input 
            v-model="target" 
            placeholder="Target Key" 
            maxlength="2048"
            class="form-control field-compact min-w-0 flex-1"
          />
          <button 
            @click="handleGet" 
            :disabled="singleLoading" 
            class="button-primary button-compact w-full min-w-16 shrink-0 whitespace-nowrap sm:w-auto"
          >
            查询
          </button>
        </div>
      </div>

      <div v-if="result || target" class="pt-2 border-t border-dark-700">
        <div class="flex flex-col sm:flex-row gap-2">
          <input 
            type="number" 
            v-model="value" 
            placeholder="Value"
            min="0"
            max="9007199254740991"
            step="1"
            class="form-control field-compact min-w-0 flex-1"
          />
          <button 
            @click="handleSet" 
            :disabled="singleLoading" 
            class="button-warning button-compact w-full min-w-16 shrink-0 whitespace-nowrap sm:w-auto"
          >
            更新
          </button>
        </div>
      </div>

      <div v-if="target" class="pt-2 border-t border-dark-700">
        <button 
          @click="handleDelete" 
          :disabled="singleLoading" 
          class="button-danger button-compact w-full"
        >
          删除此计数器
        </button>
      </div>

      <div v-if="result" class="mt-2 surface-subcard overflow-hidden text-left divide-y divide-dark-700/50">
        <div v-for="(val, key) in result" :key="key" class="flex items-center justify-between gap-3 px-3 py-2">
          <span class="text-xs text-gray-500 shrink-0 font-medium" :title="key">{{ formatFieldLabel(key) }}</span>
          <span class="text-xs text-green-400 font-mono tabular-nums break-all text-right">{{ formatFieldValue(key, val) }}</span>
        </div>
      </div>

      <div v-if="singleError" class="text-xs text-danger mt-1">{{ singleError }}</div>
    </div>

    <ConfirmModal
      :show="showDeleteModal"
      title="删除计数器"
      variant="danger"
      :loading="deleteLoading"
      confirm-text="确认删除"
      @confirm="confirmDelete"
      @cancel="showDeleteModal = false"
      @update:show="showDeleteModal = $event"
    >
      <p class="text-sm text-gray-400">
        确定要删除计数器 <span class="font-mono text-primary">{{ target }}</span> 吗？该操作不可恢复。
      </p>
    </ConfirmModal>
  </div>
</template>
