<script setup>
import { onBeforeUnmount, ref } from 'vue'

const props = defineProps({
  interactive: {
    type: Boolean,
    default: true,
  },
  decorative: {
    type: Boolean,
    default: false,
  },
})

const uid = `brand-logo-${++brandLogoSeq}`
const speedArcId = `${uid}-speed`
const coreBlobId = `${uid}-core`

const jellyRef = ref(null)
const orbitRef = ref(null)

let rafId = 0
let lastTime = 0
let angle = 0
let velocity = 0
let hovering = false
let settling = false
let targetAngle = 0

const HOVER_SPEED = 165 // deg/s

const prefersReducedMotion = () => (
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches
)

const applyOrbitTransform = (deg) => {
  if (orbitRef.value) {
    orbitRef.value.style.transform = deg === 0 ? '' : `rotate(${deg.toFixed(3)}deg)`
  }
}

const stopOrbitLoop = () => {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastTime = 0
}

const stepOrbit = (now) => {
  if (!lastTime) lastTime = now
  const dt = Math.min((now - lastTime) / 1000, 0.05)
  lastTime = now

  if (hovering) {
    settling = false
    const blend = 1 - Math.exp(-9 * dt)
    velocity += (HOVER_SPEED - velocity) * blend
    angle += velocity * dt
    applyOrbitTransform(angle)
    rafId = requestAnimationFrame(stepOrbit)
    return
  }

  if (!settling) {
    settling = true
    const remainder = ((angle % 360) + 360) % 360
    if (remainder < 0.5 && Math.abs(velocity) < 15) {
      angle = 0
      velocity = 0
      settling = false
      applyOrbitTransform(0)
      stopOrbitLoop()
      return
    }
    const extraTurns = velocity > 240 ? 1 : 0
    targetAngle = Math.ceil((angle + 8) / 360) * 360 + extraTurns * 360
  }

  const remaining = targetAngle - angle
  const desiredSpeed = Math.max(0, Math.min(Math.max(velocity, HOVER_SPEED), remaining * 5.2))
  const damp = 1 - Math.exp(-8 * dt)
  velocity += (desiredSpeed - velocity) * damp
  angle += velocity * dt

  if ((targetAngle - angle <= 0.25 && velocity <= 12) || angle >= targetAngle) {
    angle = 0
    velocity = 0
    settling = false
    applyOrbitTransform(0)
    stopOrbitLoop()
    return
  }

  applyOrbitTransform(angle)
  rafId = requestAnimationFrame(stepOrbit)
}

const ensureOrbitRunning = () => {
  if (!rafId) {
    lastTime = 0
    rafId = requestAnimationFrame(stepOrbit)
  }
}

const handleMouseEnter = () => {
  if (!props.interactive || prefersReducedMotion()) return
  hovering = true
  settling = false
  ensureOrbitRunning()
}

const handleMouseLeave = () => {
  if (!props.interactive) return
  hovering = false
  if (angle !== 0 || velocity !== 0) {
    settling = false
    ensureOrbitRunning()
  }
}

const handleClick = () => {
  if (!props.interactive || prefersReducedMotion()) return
  const el = jellyRef.value
  if (el) {
    el.classList.remove('is-jelly-pop')
    void el.getBoundingClientRect()
    el.classList.add('is-jelly-pop')
  }
  settling = false
  velocity = Math.max(velocity + 180, 240)
  ensureOrbitRunning()
}

const handleJellyEnd = (event) => {
  if (event.target === jellyRef.value) {
    jellyRef.value.classList.remove('is-jelly-pop')
  }
}

onBeforeUnmount(() => {
  stopOrbitLoop()
})
</script>

<script>
let brandLogoSeq = 0
</script>

<template>
  <span
    class="brand-logo"
    :class="{ 'brand-logo-interactive': interactive }"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : 'Open Kounter'"
    :aria-hidden="decorative ? 'true' : undefined"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
    @click="handleClick"
  >
    <span
      ref="jellyRef"
      class="brand-logo-jelly"
      @animationend="handleJellyEnd"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        fill="none"
        class="block w-full h-full overflow-visible"
      >
        <defs>
          <linearGradient :id="speedArcId" x1="6" y1="56" x2="58" y2="8" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style="stop-color: var(--logo-arc-start)" />
            <stop offset="55%" style="stop-color: var(--logo-arc-mid)" />
            <stop offset="100%" style="stop-color: var(--logo-arc-end)" />
          </linearGradient>
          <linearGradient :id="coreBlobId" x1="14" y1="50" x2="50" y2="14" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style="stop-color: var(--logo-core-start)" />
            <stop offset="100%" style="stop-color: var(--logo-core-end)" />
          </linearGradient>
        </defs>

        <!-- 外圈开放环、尾迹与端点：hover / 点击时丝滑旋转并优雅回正 -->
        <g ref="orbitRef" class="brand-logo-orbit">
          <path
            d="M52.2 13.8A27.2 27.2 0 1 0 54.6 47.2"
            :stroke="`url(#${speedArcId})`"
            stroke-width="5.6"
            stroke-linecap="round"
          />
          <path
            d="M58.6 26.3A27.2 27.2 0 0 1 58.8 36.7"
            style="stroke: var(--logo-orange)"
            stroke-width="4.4"
            stroke-linecap="round"
          />
          <circle cx="52.2" cy="13.8" r="4.8" style="fill: var(--logo-orange)" />
          <circle cx="54.6" cy="47.2" r="4.4" style="fill: var(--logo-cyan)" />
          <circle cx="6.1" cy="23.6" r="3.4" style="fill: var(--logo-accent)" />
        </g>

        <!-- 中心动感核心与 +1：保持正向清晰，响应点击 Q 弹 -->
        <g class="brand-logo-core">
          <path
            d="M14.2 34.8C12.8 22.6 23 13.2 35.6 14.2C46.4 15.1 52.2 24.4 50.2 35.2C48.2 46.2 38 52 26.8 50.6C18.6 49.6 15.2 42.8 14.2 34.8Z"
            :fill="`url(#${coreBlobId})`"
          />
          <g transform="translate(0.2 0) skewX(-8)" transform-origin="32 32">
            <path
              d="M19.4 32.5H29.6M24.5 27.4V37.6"
              style="stroke: var(--logo-glyph)"
              stroke-width="4.6"
              stroke-linecap="round"
            />
            <path
              d="M34.4 28.2L39.4 23.4V40.6M34.4 40.6H44.2"
              style="stroke: var(--logo-glyph)"
              stroke-width="4.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </g>
        </g>
      </svg>
    </span>
  </span>
</template>
