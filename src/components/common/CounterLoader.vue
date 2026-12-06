<script setup>
import { computed } from 'vue'

const props = defineProps({
  size: {
    type: String,
    default: 'md'
  },
  label: {
    type: String,
    default: ''
  }
})

// 0-9 循环尾部衔接 0，配合精确行高位移实现无缝丝滑滚动
const digits = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0']

const isSmall = computed(() => props.size === 'sm')
</script>

<template>
  <div
    class="inline-flex flex-col items-center justify-center gap-3 select-none"
    role="status"
    aria-live="polite"
  >
    <!-- 拟物机械计数器外壳 -->
    <div
      class="odometer-housing inline-flex items-center rounded-xl border border-dark-600/80 bg-dark-800"
      :class="isSmall ? 'odometer-sm gap-1 p-1.5' : 'odometer-md gap-1.5 p-2'"
    >
      <!-- 千位滚轮 -->
      <div class="odometer-window font-mono font-bold text-gray-500 tabular-nums">
        <div class="odometer-drum odometer-drum-1 motion-reduce:animate-none">
          <span v-for="(digit, idx) in digits" :key="`d1-${idx}`" class="odometer-digit">{{ digit }}</span>
        </div>
        <div class="odometer-curvature" aria-hidden="true"></div>
        <div class="odometer-seam" aria-hidden="true"></div>
      </div>

      <!-- 百位滚轮 -->
      <div class="odometer-window font-mono font-bold text-gray-400 tabular-nums">
        <div class="odometer-drum odometer-drum-2 motion-reduce:animate-none">
          <span v-for="(digit, idx) in digits" :key="`d2-${idx}`" class="odometer-digit">{{ digit }}</span>
        </div>
        <div class="odometer-curvature" aria-hidden="true"></div>
        <div class="odometer-seam" aria-hidden="true"></div>
      </div>

      <!-- 十位滚轮 -->
      <div class="odometer-window font-mono font-bold text-gray-200 tabular-nums">
        <div class="odometer-drum odometer-drum-3 motion-reduce:animate-none">
          <span v-for="(digit, idx) in digits" :key="`d3-${idx}`" class="odometer-digit">{{ digit }}</span>
        </div>
        <div class="odometer-curvature" aria-hidden="true"></div>
        <div class="odometer-seam" aria-hidden="true"></div>
      </div>

      <!-- 个位滚轮（品牌主色刻度轮） -->
      <div class="odometer-window odometer-window-accent font-mono font-bold text-primary tabular-nums">
        <div class="odometer-drum odometer-drum-4 motion-reduce:animate-none">
          <span v-for="(digit, idx) in digits" :key="`d4-${idx}`" class="odometer-digit">{{ digit }}</span>
        </div>
        <div class="odometer-curvature" aria-hidden="true"></div>
        <div class="odometer-seam" aria-hidden="true"></div>
      </div>
    </div>

    <p
      v-if="label"
      class="font-medium tracking-wide text-gray-400"
      :class="isSmall ? 'text-xs' : 'text-sm'"
    >
      {{ label }}
    </p>
  </div>
</template>

<style scoped>
.odometer-md {
  --digit-h: 2.75rem;
  --digit-w: 2rem;
  --digit-size: 1.25rem;
}

.odometer-sm {
  --digit-h: 2rem;
  --digit-w: 1.5rem;
  --digit-size: 0.95rem;
}

.odometer-housing {
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--color-content-strong) 10%, transparent),
    inset 0 -1px 0 color-mix(in srgb, var(--color-dark-900) 24%, transparent);
}

.odometer-window {
  position: relative;
  height: var(--digit-h);
  width: var(--digit-w);
  overflow: hidden;
  border-radius: 0.45rem;
  border: 1px solid color-mix(in srgb, var(--color-dark-600) 75%, transparent);
  background-color: var(--color-field);
  box-shadow:
    inset 0 2px 3px color-mix(in srgb, var(--color-dark-900) 22%, transparent),
    inset 0 -2px 3px color-mix(in srgb, var(--color-dark-900) 14%, transparent);
}

.odometer-window-accent {
  border-color: color-mix(in srgb, var(--color-primary) 50%, transparent);
  background-color: color-mix(in srgb, var(--color-primary) 8%, var(--color-field));
}

.odometer-drum {
  display: block;
  height: calc(var(--digit-h) * 11);
  will-change: transform;
  transform: translate3d(0, 0, 0);
}

.odometer-digit {
  display: flex;
  height: var(--digit-h);
  width: 100%;
  align-items: center;
  justify-content: center;
  font-size: var(--digit-size);
  line-height: 1;
}

/* 模拟物理圆柱滚轮上下微暗高光 */
.odometer-curvature {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--color-dark-900) 24%, transparent) 0%,
    transparent 24%,
    transparent 76%,
    color-mix(in srgb, var(--color-dark-900) 24%, transparent) 100%
  );
}

/* 机械翻牌中缝刻线 */
.odometer-seam {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 1px;
  pointer-events: none;
  background: color-mix(in srgb, var(--color-dark-600) 35%, transparent);
}

.odometer-drum-4 {
  animation: odometer-roll 1.8s linear infinite;
}

.odometer-drum-3 {
  animation: odometer-roll 5.4s linear infinite;
  animation-delay: -1.1s;
}

.odometer-drum-2 {
  animation: odometer-roll 14s linear infinite;
  animation-delay: -2.8s;
}

.odometer-drum-1 {
  animation: odometer-roll 32s linear infinite;
  animation-delay: -6.4s;
}

@keyframes odometer-roll {
  from {
    transform: translate3d(0, 0, 0);
  }
  to {
    transform: translate3d(0, calc(-10 * var(--digit-h)), 0);
  }
}
</style>
