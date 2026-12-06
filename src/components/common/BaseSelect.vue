<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  modelValue: {
    type: [String, Number],
    required: true
  },
  options: {
    type: Array,
    required: true
  },
  ariaLabel: {
    type: String,
    default: '选择选项'
  },
  disabled: {
    type: Boolean,
    default: false
  },
  minWidthClass: {
    type: String,
    default: 'min-w-28'
  }
})

const emit = defineEmits(['update:modelValue', 'change'])

const isOpen = ref(false)
const rootRef = ref(null)
const highlightedIndex = ref(0)

const selectedIndex = computed(() => (
  props.options.findIndex((item) => item.value === props.modelValue)
))

const selectedLabel = computed(() => (
  props.options[selectedIndex.value]?.label ?? String(props.modelValue)
))

const openMenu = () => {
  if (props.disabled) return
  highlightedIndex.value = selectedIndex.value >= 0 ? selectedIndex.value : 0
  isOpen.value = true
}

const closeMenu = () => {
  isOpen.value = false
}

const toggleMenu = () => {
  if (isOpen.value) {
    closeMenu()
  } else {
    openMenu()
  }
}

const selectOption = (option) => {
  const changed = option.value !== props.modelValue
  emit('update:modelValue', option.value)
  if (changed) {
    emit('change', option.value)
  }
  closeMenu()
}

const handleKeydown = (event) => {
  if (props.disabled) return

  if (!isOpen.value) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openMenu()
    }
    return
  }

  const max = props.options.length - 1
  if (event.key === 'Escape') {
    event.preventDefault()
    closeMenu()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    highlightedIndex.value = highlightedIndex.value >= max ? 0 : highlightedIndex.value + 1
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedIndex.value = highlightedIndex.value <= 0 ? max : highlightedIndex.value - 1
  } else if (event.key === 'Home') {
    event.preventDefault()
    highlightedIndex.value = 0
  } else if (event.key === 'End') {
    event.preventDefault()
    highlightedIndex.value = max
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const option = props.options[highlightedIndex.value]
    if (option) selectOption(option)
  } else if (event.key === 'Tab') {
    closeMenu()
  }
}

const handleClickOutside = (event) => {
  if (isOpen.value && rootRef.value && !rootRef.value.contains(event.target)) {
    closeMenu()
  }
}

onMounted(() => {
  document.addEventListener('mousedown', handleClickOutside)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', handleClickOutside)
})

watch(() => props.disabled, (disabled) => {
  if (disabled) closeMenu()
})
</script>

<template>
  <div ref="rootRef" class="relative" :class="minWidthClass">
    <button
      type="button"
      class="form-select field-compact flex w-full items-center justify-between gap-2 pl-3 pr-2.5 text-left"
      :class="isOpen ? 'border-primary ring-2 ring-primary/20' : ''"
      :aria-label="ariaLabel"
      aria-haspopup="listbox"
      :aria-expanded="isOpen"
      :disabled="disabled"
      @click="toggleMenu"
      @keydown="handleKeydown"
    >
      <span class="truncate text-xs sm:text-sm text-gray-200">{{ selectedLabel }}</span>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        class="h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform duration-200"
        :class="{ 'rotate-180 text-primary': isOpen }"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
      </svg>
    </button>

    <Transition name="select-pop">
      <ul
        v-if="isOpen"
        role="listbox"
        :aria-label="ariaLabel"
        class="surface-card absolute right-0 z-30 mt-1.5 min-w-full w-max max-h-64 overflow-y-auto rounded-xl p-1"
      >
        <li
          v-for="(option, index) in options"
          :key="option.value"
          role="option"
          :aria-selected="option.value === modelValue"
          class="flex cursor-pointer items-center justify-between gap-4 rounded-lg px-2.5 py-1.5 text-xs transition-colors"
          :class="[
            option.value === modelValue
              ? 'bg-primary/15 text-primary font-medium'
              : highlightedIndex === index
                ? 'bg-control-hover text-gray-100'
                : 'text-gray-300 hover:bg-control-hover hover:text-gray-100'
          ]"
          @mouseenter="highlightedIndex = index"
          @click="selectOption(option)"
        >
          <span class="whitespace-nowrap">{{ option.label }}</span>
          <svg
            v-if="option.value === modelValue"
            xmlns="http://www.w3.org/2000/svg"
            class="h-3.5 w-3.5 shrink-0 text-primary"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M5 13l4 4L19 7" />
          </svg>
        </li>
      </ul>
    </Transition>
  </div>
</template>

<style scoped>
.select-pop-enter-active,
.select-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1);
  transform-origin: top right;
}

.select-pop-enter-from,
.select-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.97);
}
</style>
