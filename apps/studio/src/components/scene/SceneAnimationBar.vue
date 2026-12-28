<script setup lang="ts">
/**
 * 场景视图底部动画播放控制坞。
 * - 当场景包含带内置动画的 3D 模型时，提供片段切换（含「绑定姿势」复位）、播放/暂停、首帧复位、实时进度条拖动、循环开关与倍速调节；
 * - 若同时存在含时间节点的动态着色器，在右侧以紧凑分段并列保留着色器时钟控制；
 * - 若场景仅含动态着色器而无模型动画，则退化为标准 `PlaybackTransportBar`。
 */

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  resolveModelAnimationState,
  type SceneModelAnimationClipInfo,
  type SceneModelAnimationState,
  type SceneModelEntry,
  type SceneRenderer,
  type SceneSelection,
} from '../../gpu'
import { blurOnEnter } from '../../editor/utils/ui'
import Icon from '../common/Icon.vue'
import PlaybackTransportBar from '../common/PlaybackTransportBar.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'

const props = defineProps<{
  models: readonly SceneModelEntry[]
  selection: SceneSelection
  modelAnimations: Readonly<Record<string, readonly SceneModelAnimationClipInfo[]>>
  renderer: SceneRenderer
  hasAnimatedShader: boolean
  shaderPlaying: boolean
  shaderSeconds: number
}>()

const emit = defineEmits<{
  'update-model-animation': [modelId: string, patch: Partial<SceneModelAnimationState>]
  'shader-play': [playing: boolean]
  'shader-seek': [seconds: number]
}>()

const SPEED_OPTIONS: readonly StudioSelectOption[] = [
  { value: '0.25', label: '0.25×' },
  { value: '0.5', label: '0.5×' },
  { value: '1', label: '1×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
]

const manualModelId = ref<string | null>(null)
const currentTime = ref(0)
const currentDuration = ref(0)
const clipFinished = ref(false)
const isScrubbing = ref(false)

/** 记录每个模型上次选中的动画片段索引，便于从「绑定姿势」点播放时一键恢复。 */
const lastClipByModel = new Map<string, number>()

let progressRaf = 0

const animatedModels = computed(() =>
  props.models.filter(m => (props.modelAnimations[m.id]?.length ?? 0) > 0),
)

const activeModel = computed<SceneModelEntry | null>(() => {
  const list = animatedModels.value
  if (list.length === 0) return null
  if (manualModelId.value) {
    const manual = list.find(m => m.id === manualModelId.value)
    if (manual) return manual
  }
  if (props.selection) {
    const selected = list.find(m => m.id === props.selection!.modelId)
    if (selected) return selected
  }
  return list.find(m => m.visible) ?? list[0] ?? null
})

const activeClips = computed<readonly SceneModelAnimationClipInfo[]>(() =>
  activeModel.value ? (props.modelAnimations[activeModel.value.id] ?? []) : [],
)

const activeAnimState = computed<SceneModelAnimationState>(() => {
  const raw = resolveModelAnimationState(activeModel.value?.animation)
  const count = activeClips.value.length
  if (count === 0) return { ...raw, clipIndex: -1 }
  return {
    ...raw,
    clipIndex: raw.clipIndex >= count ? 0 : raw.clipIndex,
  }
})

const isRestPose = computed(() => activeAnimState.value.clipIndex < 0)

const isActivelyPlaying = computed(
  () =>
    Boolean(activeModel.value?.visible) &&
    !isRestPose.value &&
    currentDuration.value > 1e-5 &&
    activeAnimState.value.playing &&
    !clipFinished.value,
)

const canScrub = computed(() => !isRestPose.value && currentDuration.value > 1e-5)

const progressPercent = computed(() => {
  if (!canScrub.value || currentDuration.value <= 1e-5) return '0%'
  const pct = Math.max(0, Math.min(100, (currentTime.value / currentDuration.value) * 100))
  return `${pct.toFixed(2)}%`
})

const modelSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  animatedModels.value.map(m => ({
    value: m.id,
    label: m.name,
    badge: `${props.modelAnimations[m.id]?.length ?? 0} 段`,
  })),
)

const clipSelectOptions = computed<readonly StudioSelectOption[]>(() => [
  { value: '-1', label: '绑定姿势（静止）', badge: 'Pose' },
  ...activeClips.value.map(clip => ({
    value: String(clip.index),
    label: clip.name,
    badge: formatClipDuration(clip.duration),
  })),
])

const speedValue = computed(() => {
  const s = activeAnimState.value.speed
  const matched = SPEED_OPTIONS.find(opt => Math.abs(Number(opt.value) - s) < 1e-3)
  return matched ? matched.value : '1'
})

function formatClipDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '静止帧'
  return `${sec.toFixed(2)}s`
}

function formatTimeSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0.00'
  return sec.toFixed(2)
}

function syncProgressNow(): void {
  const model = activeModel.value
  if (!model) {
    currentTime.value = 0
    currentDuration.value = 0
    clipFinished.value = false
    return
  }
  const snap = props.renderer.getModelAnimationProgress(model.id)
  if (!snap) {
    currentTime.value = 0
    currentDuration.value = 0
    clipFinished.value = false
    return
  }
  if (!isScrubbing.value) {
    currentTime.value = snap.time
  }
  currentDuration.value = snap.duration
  clipFinished.value = snap.finished
}

function stopProgressLoop(): void {
  if (progressRaf) {
    window.cancelAnimationFrame(progressRaf)
    progressRaf = 0
  }
}

function startProgressLoop(): void {
  if (progressRaf) return
  const step = () => {
    progressRaf = 0
    syncProgressNow()
    if (isActivelyPlaying.value && !isScrubbing.value) {
      progressRaf = window.requestAnimationFrame(step)
    }
  }
  progressRaf = window.requestAnimationFrame(step)
}

watch(
  () => props.selection?.modelId ?? null,
  modelId => {
    if (modelId && (props.modelAnimations[modelId]?.length ?? 0) > 0) {
      manualModelId.value = modelId
    }
  },
)

watch(
  [activeModel, activeAnimState, activeClips],
  ([model, state]) => {
    if (model && state.clipIndex >= 0) {
      lastClipByModel.set(model.id, state.clipIndex)
    }
    syncProgressNow()
    if (isActivelyPlaying.value && !isScrubbing.value) {
      startProgressLoop()
    } else {
      stopProgressLoop()
    }
  },
  { immediate: true, deep: true, flush: 'post' },
)

onBeforeUnmount(() => {
  stopProgressLoop()
  if (isScrubbing.value && activeModel.value) {
    props.renderer.setModelAnimationScrubbing(activeModel.value.id, false)
  }
})

function onSelectModel(modelId: string): void {
  manualModelId.value = modelId
}

function onSelectClip(rawIndex: string): void {
  const model = activeModel.value
  if (!model) return
  const nextIndex = Number(rawIndex)
  if (!Number.isInteger(nextIndex) || nextIndex < -1) return
  if (nextIndex >= 0) {
    lastClipByModel.set(model.id, nextIndex)
  }
  emit('update-model-animation', model.id, { clipIndex: nextIndex })
}

function toggleModelPlay(): void {
  const model = activeModel.value
  if (!model) return
  const state = activeAnimState.value
  if (state.clipIndex < 0) {
    const fallback = lastClipByModel.get(model.id) ?? 0
    const safeIdx = fallback >= 0 && fallback < activeClips.value.length ? fallback : 0
    emit('update-model-animation', model.id, { clipIndex: safeIdx, playing: true })
    return
  }
  if (clipFinished.value) {
    props.renderer.restartModelAnimation(model.id)
    clipFinished.value = false
    currentTime.value = 0
    if (!state.playing) {
      emit('update-model-animation', model.id, { playing: true })
    } else {
      startProgressLoop()
    }
    return
  }
  emit('update-model-animation', model.id, { playing: !state.playing })
}

function rewindModelAnimation(): void {
  const model = activeModel.value
  if (!model || isRestPose.value) return
  props.renderer.restartModelAnimation(model.id)
  currentTime.value = 0
  clipFinished.value = false
  if (activeAnimState.value.playing && activeModel.value.visible) {
    startProgressLoop()
  }
}

function toggleLoop(): void {
  const model = activeModel.value
  if (!model) return
  emit('update-model-animation', model.id, { loop: !activeAnimState.value.loop })
}

function onSelectSpeed(rawSpeed: string): void {
  const model = activeModel.value
  if (!model) return
  const speed = Number(rawSpeed)
  if (!Number.isFinite(speed) || speed <= 0) return
  emit('update-model-animation', model.id, { speed })
}

function onScrubStart(): void {
  const model = activeModel.value
  if (!model || !canScrub.value) return
  isScrubbing.value = true
  stopProgressLoop()
  props.renderer.setModelAnimationScrubbing(model.id, true)
}

function onScrubInput(event: Event): void {
  const model = activeModel.value
  const input = event.currentTarget
  if (!model || !(input instanceof HTMLInputElement)) return
  const nextTime = Number(input.value)
  if (!Number.isFinite(nextTime)) return
  currentTime.value = nextTime
  props.renderer.seekModelAnimation(model.id, nextTime)
  clipFinished.value =
    !activeAnimState.value.loop &&
    currentDuration.value > 1e-5 &&
    nextTime >= currentDuration.value - 1e-4
}

function onScrubEnd(): void {
  const model = activeModel.value
  if (!isScrubbing.value) return
  isScrubbing.value = false
  if (model) {
    props.renderer.setModelAnimationScrubbing(model.id, false)
  }
  syncProgressNow()
  if (isActivelyPlaying.value) {
    startProgressLoop()
  }
}

function onShaderTimeInputChange(event: Event): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) {
    const next = Number(input.value)
    if (Number.isFinite(next) && next >= 0) {
      emit('shader-seek', next)
    }
  }
}

/** 供场景快捷键 `Space` 优先切换模型动画，若无模型动画则切换着色器播放。 */
function togglePrimaryPlayback(): void {
  if (activeModel.value) {
    toggleModelPlay()
  } else if (props.hasAnimatedShader) {
    emit('shader-play', !props.shaderPlaying)
  }
}

defineExpose({ togglePrimaryPlayback })
</script>

<template>
  <footer class="scene-anim-bar" role="region" aria-label="场景动画播放控制">
    <!-- 情况 1：场景存在含内置动画的模型 -->
    <template v-if="activeModel">
      <div class="model-anim-group">
        <StudioSelect
          v-if="animatedModels.length > 1"
          class="model-picker"
          size="xs"
          :model-value="activeModel.id"
          :options="modelSelectOptions"
          aria-label="选择要控制动画的模型"
          :menu-min-width="180"
          :show-trigger-badge="false"
          @change="onSelectModel"
        />

        <button
          v-tip="
            isRestPose
              ? '播放模型动画 (Space)'
              : clipFinished
                ? '重新播放动画 (Space)'
                : isActivelyPlaying
                  ? '暂停模型动画 (Space)'
                  : '播放模型动画 (Space)'
          "
          type="button"
          class="anim-btn is-play"
          :class="{ 'is-active': isActivelyPlaying }"
          :aria-label="isActivelyPlaying ? '暂停模型动画' : '播放模型动画'"
          @click="toggleModelPlay"
        >
          <Icon :name="isActivelyPlaying ? 'pause' : 'play'" :size="12" />
        </button>

        <button
          v-tip="'回到首帧'"
          type="button"
          class="anim-btn"
          :disabled="isRestPose"
          aria-label="回到首帧"
          @click="rewindModelAnimation"
        >
          <Icon name="rewind" :size="12" />
        </button>

        <StudioSelect
          class="clip-picker"
          size="xs"
          :model-value="String(activeAnimState.clipIndex)"
          :options="clipSelectOptions"
          :searchable="activeClips.length > 8"
          search-placeholder="搜索动画片段…"
          aria-label="选择模型内置动画片段"
          :menu-min-width="216"
          :show-trigger-badge="false"
          @change="onSelectClip"
        />

        <div class="scrubber-wrap" :class="{ 'is-disabled': !canScrub }">
          <input
            type="range"
            class="scrubber-range"
            min="0"
            :max="canScrub ? currentDuration : 1"
            step="0.001"
            :value="canScrub ? currentTime : 0"
            :disabled="!canScrub"
            :style="{ '--pct': progressPercent }"
            aria-label="模型动画进度条"
            @pointerdown="onScrubStart"
            @input="onScrubInput"
            @pointerup="onScrubEnd"
            @pointercancel="onScrubEnd"
            @change="onScrubEnd"
          />
          <span class="time-counter" aria-live="off">
            <template v-if="isRestPose">静止</template>
            <template v-else-if="currentDuration <= 1e-5">单帧姿态</template>
            <template v-else>
              {{ formatTimeSec(currentTime) }} / {{ formatTimeSec(currentDuration) }}s
            </template>
          </span>
        </div>

        <button
          v-tip="activeAnimState.loop ? '循环播放（点击切换为单次播放）' : '单次播放（点击开启循环）'"
          type="button"
          class="anim-pill-btn"
          :class="{ 'is-active': activeAnimState.loop }"
          :disabled="isRestPose"
          @click="toggleLoop"
        >
          <Icon name="repeat" :size="11.5" />
          <span>{{ activeAnimState.loop ? '循环' : '单次' }}</span>
        </button>

        <StudioSelect
          class="speed-picker"
          size="xs"
          mono
          align="right"
          :model-value="speedValue"
          :options="SPEED_OPTIONS"
          :disabled="isRestPose"
          aria-label="模型动画播放倍速"
          :menu-min-width="76"
          @change="onSelectSpeed"
        />
      </div>

      <!-- 若场景同时引用了含时间节点的着色器，右侧并列保留紧凑着色器时钟控制 -->
      <div v-if="hasAnimatedShader" class="shader-clock-group" role="group" aria-label="着色器时钟控制">
        <span class="group-divider" aria-hidden="true" />
        <span class="clock-tag">着色器</span>
        <button
          v-tip="shaderPlaying ? '暂停着色器时间' : '播放着色器时间'"
          type="button"
          class="anim-btn"
          :class="{ 'is-active': shaderPlaying }"
          :aria-label="shaderPlaying ? '暂停着色器时间' : '播放着色器时间'"
          @click="emit('shader-play', !shaderPlaying)"
        >
          <Icon :name="shaderPlaying ? 'pause' : 'play'" :size="11" />
        </button>
        <label class="shader-time-input">
          <input
            type="number"
            min="0"
            step="0.01"
            aria-label="着色器时钟（秒）"
            :value="shaderSeconds.toFixed(2)"
            @focus="emit('shader-play', false)"
            @change="onShaderTimeInputChange"
            @keydown="blurOnEnter"
          />
          <span>s</span>
        </label>
        <button
          v-tip="'着色器时钟归零'"
          type="button"
          class="anim-btn"
          aria-label="着色器时钟归零"
          @click="emit('shader-seek', 0)"
        >
          <Icon name="rewind" :size="11" />
        </button>
      </div>
    </template>

    <!-- 情况 2：仅存在动态着色器而无模型动画，复用原全局时钟条 -->
    <PlaybackTransportBar
      v-else-if="hasAnimatedShader"
      :playing="shaderPlaying"
      :seconds="shaderSeconds"
      expanded
      @play="emit('shader-play', $event)"
      @seek="emit('shader-seek', $event)"
    />
  </footer>
</template>

<style scoped>
.scene-anim-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 12px;
  background: #0b101b;
  border-top: 1px solid var(--border);
}
.model-anim-group {
  flex: 1 1 380px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}
.model-picker {
  width: 112px;
  flex: none;
}
.clip-picker {
  width: 158px;
  flex: none;
}
.speed-picker {
  width: 60px;
  flex: none;
}
.anim-btn {
  width: 26px;
  height: 26px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
}
.anim-btn:hover:enabled {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
.anim-btn:disabled {
  opacity: 0.35;
}
.anim-btn.is-play.is-active,
.anim-btn.is-active {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: #dff8ff;
}
.anim-pill-btn {
  height: 26px;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-3);
  font-size: 11px;
}
.anim-pill-btn:hover:enabled {
  background: var(--raised);
  color: var(--text-1);
}
.anim-pill-btn:disabled {
  opacity: 0.35;
}
.anim-pill-btn.is-active {
  border-color: rgba(56, 232, 255, 0.4);
  background: rgba(56, 232, 255, 0.12);
  color: #cffafe;
}
.scrubber-wrap {
  flex: 1 1 120px;
  min-width: 96px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.scrubber-wrap.is-disabled {
  opacity: 0.45;
}
.scrubber-range {
  flex: 1;
  min-width: 60px;
  height: 4px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    #38e8ff 0%,
    #38e8ff var(--pct, 0%),
    rgba(148, 174, 214, 0.22) var(--pct, 0%),
    rgba(148, 174, 214, 0.22) 100%
  );
  outline: none;
  cursor: pointer;
}
.scrubber-range:disabled {
  cursor: default;
}
.scrubber-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #e6fbff;
  border: 2px solid #38e8ff;
  box-shadow: 0 0 6px rgba(56, 232, 255, 0.45);
  cursor: pointer;
}
.scrubber-range::-moz-range-thumb {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #e6fbff;
  border: 2px solid #38e8ff;
  box-shadow: 0 0 6px rgba(56, 232, 255, 0.45);
  cursor: pointer;
}
.time-counter {
  flex: none;
  min-width: 78px;
  text-align: right;
  font: 11px var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}
.shader-clock-group {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}
.group-divider {
  width: 1px;
  height: 18px;
  background: var(--border);
  margin-right: 2px;
}
.clock-tag {
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}
.shader-time-input {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: #080c15;
  color: var(--text-3);
  font: 11px var(--mono);
}
.shader-time-input input {
  width: 48px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font: 11px var(--mono);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
</style>
