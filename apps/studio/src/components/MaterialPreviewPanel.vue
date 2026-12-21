<script setup lang="ts">
/**
 * 右侧栏顶部与放大沉浸态共享的实时着色器与自定义聚合节点预览视窗组件。
 * 统一承载 3D 常规材质输出、MRT 多目标材质输出以及聚合节点纯运算独立预览：
 * - 侧栏态保持紧凑折叠、单字几何体分段条与实时像素角标；
 * - 放大态切换为居中宽画幅工作室检视弹窗（真遮罩点击关闭、顶栏元数据/端口切换/视角复位/关闭、
 *   全出血舞台与底部比例均衡的统一控制坞），切换过程复用同一 WebGPU `<canvas>` 零重建闪屏。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import { isMaterialOutputKind, type AggregatePortDef, type OutputKind } from '../graph'
import { is3DPreviewMode, PREVIEW_CHANNELS, type PreviewChannel, type PreviewMode } from '../gpu'
import { computeBasePreviewSize, type PreviewResolutionMetrics } from '../editor/AdaptiveResolution'
import { buildCustomPropertyTip } from '../editor/PortDescriptions'
import { portTypes } from '../editor/PortTypes'
import {
  ADAPTIVE_RESOLUTION_VALUE,
  AGGREGATE_SHAPE_CHOICES,
  isFixedPreviewResolution,
  PBR_SHAPE_CHOICES,
  PREVIEW_RESOLUTIONS,
  type FixedPreviewResolution,
  type PreviewResolutionSetting,
} from '../editor/PreviewShapes'
import EnvIntensityControl from './EnvIntensityControl.vue'
import Icon from './Icon.vue'
import StudioSelect, { type StudioSelectOption } from './StudioSelect.vue'
import TexturePreview from './TexturePreview.vue'

const props = defineProps<{
  mode: PreviewMode
  resolution: PreviewResolutionSetting
  expanded: boolean
  hasTimeNode: boolean
  playing: boolean
  seconds: number
  lastError: string
  activeOutputKind: OutputKind | 'aggregateOutput'
  presentOutputs: readonly OutputKind[]
  materialColorConnected: boolean
  channel: PreviewChannel
  envIntensity: number
  aggregateOutputs?: readonly AggregatePortDef[] | undefined
  aggregateOutputPort?: string | undefined
}>()

const emit = defineEmits<{
  'update:mode': [mode: PreviewMode]
  'update:resolution': [resolution: PreviewResolutionSetting]
  'update:expanded': [expanded: boolean]
  'update:channel': [channel: PreviewChannel]
  'update:envIntensity': [value: number]
  'update:aggregateOutputPort': [portKey: string]
  'select-output': [kind: OutputKind]
  play: [playing: boolean]
  seek: [seconds: number]
}>()

const collapsed = ref(false)
const texturePreviewRef = ref<InstanceType<typeof TexturePreview>>()
const liveMetrics = ref<PreviewResolutionMetrics | null>(null)
const is3DMaterialOutput = computed(() => isMaterialOutputKind(props.activeOutputKind))
const isAggregatePreview = computed(() => props.activeOutputKind === 'aggregateOutput')
const isAutoResolution = computed(() => props.resolution === ADAPTIVE_RESOLUTION_VALUE)
const is3DModeActive = computed(() => is3DPreviewMode(props.mode))
const showEmptyHint = computed(
  () =>
    is3DMaterialOutput.value &&
    !props.materialColorConnected &&
    (props.activeOutputKind === 'materialOutput' || props.channel === 'target0'),
)
const shapeChoices = computed(() => (is3DMaterialOutput.value ? PBR_SHAPE_CHOICES : AGGREGATE_SHAPE_CHOICES))

const headerTitle = computed(() =>
  isAggregatePreview.value
    ? '自定义节点视窗'
    : props.activeOutputKind === 'mrtOutput'
      ? 'MRT 材质视窗'
      : '3D 材质视窗',
)

const headerIcon = computed(() =>
  isAggregatePreview.value
    ? 'aggregate'
    : props.activeOutputKind === 'mrtOutput'
      ? 'mrtOutput'
      : 'materialOutput',
)

const headerPipelineTag = computed(() =>
  isAggregatePreview.value ? 'PURE COMPUTE' : props.activeOutputKind === 'mrtOutput' ? '3D MRT' : '3D PBR',
)

const outputPillMeta: Record<OutputKind, { short: string; title: string }> = {
  materialOutput: { short: '材质', title: '预览常规「材质输出」节点' },
  mrtOutput: { short: 'MRT', title: '预览「MRT 材质输出」节点' },
}

const resolutionTip = computed(() => {
  const m = liveMetrics.value
  const liveDesc = m
    ? m.isScaledDown
      ? `当前实时渲染 ${m.width}×${m.height} px（动态 ${Math.round(m.scale * 100)}%，满清 ${m.baseWidth}×${m.baseHeight} px）。`
      : `当前实时渲染 ${m.width}×${m.height} px。`
    : ''

  if (isAutoResolution.value) {
    return buildCustomPropertyTip({
      label: '预览渲染分辨率',
      typeId: 'enum',
      codeLabel: 'Auto',
      color: '#38E8FF',
      description: `${liveDesc}按视窗尺寸与 DPR 启用最高 2× SSAA 超采样抗锯齿，仅在持续高负载时单向降采样保流畅，静止后恢复满清（PNG / MRT 烘焙尺寸在导出弹窗中独立设置）`,
    })
  }
  return buildCustomPropertyTip({
    label: '预览渲染分辨率',
    typeId: 'uint',
    description: `${liveDesc}锁定 ${props.resolution}×${props.resolution} 方形预览画布（1:1 比例，PNG / MRT 烘焙尺寸在导出弹窗中独立设置）`,
  })
})

const quadFrameStyle = computed<Record<string, string> | undefined>(() => {
  const m = liveMetrics.value
  if (isAutoResolution.value || !m) return undefined
  const side = Math.min(m.cssWidth, m.cssHeight)
  const insetX = Math.max(0, Math.round((m.cssWidth - side) / 2))
  const insetY = Math.max(0, Math.round((m.cssHeight - side) / 2))
  return {
    '--quad-inset-x': `${insetX}px`,
    '--quad-inset-y': `${insetY}px`,
  }
})

const resolutionBadgeText = computed(() => {
  const m = liveMetrics.value
  if (!m) return ''
  const dims = `${m.width}×${m.height}`
  if (isAutoResolution.value && m.isScaledDown) {
    return `${dims} · ${Math.round(m.scale * 100)}%`
  }
  if (props.expanded && isAutoResolution.value && m.ssaaRatio > 1.05) {
    return `${dims} · ${Number(m.ssaaRatio.toFixed(1))}× SSAA`
  }
  return dims
})

const resolutionBadgeTip = computed(() => {
  const m = liveMetrics.value
  if (!m) return undefined
  if (!isAutoResolution.value) {
    const squareSide = Math.min(m.cssWidth, m.cssHeight)
    return {
      text: `固定方形分辨率 · ${props.resolution}×${props.resolution} px`,
      hint: `1:1 方形画布（显示尺寸 ${squareSide}×${squareSide} CSS px）`,
      placement: 'top' as const,
    }
  }
  const dprLabel = Number.isInteger(m.dpr) ? `${m.dpr}x` : `${m.dpr.toFixed(2).replace(/0$/, '')}x`
  const ssaaLabel = m.ssaaRatio > 1.05 ? `${Number(m.ssaaRatio.toFixed(1))}× SSAA · ` : ''
  if (m.isScaledDown) {
    const modeTitle = m.reason === 'interactive' ? '交互动态降采样中' : '性能动态缩放中'
    return {
      text: `自适应分辨率 · ${modeTitle}`,
      hint: `当前 ${m.width}×${m.height} px（${Math.round(m.scale * 100)}% · 满清 ${m.baseWidth}×${m.baseHeight}）`,
      placement: 'top' as const,
    }
  }
  return {
    text: m.ssaaRatio > 1.05 ? '自适应分辨率 · 超采样满清' : '自适应分辨率 · 视窗满清',
    hint: `实际渲染 ${m.width}×${m.height} px（${ssaaLabel}容器 ${m.cssWidth}×${m.cssHeight} · DPR ${dprLabel}）`,
    placement: 'top' as const,
  }
})

const mrtChannelTip = buildCustomPropertyTip({
  label: 'MRT 检视目标',
  typeId: 'enum',
  codeLabel: 'MRT',
  color: '#38E8FF',
  description: '在主颜色（Target 0）、附加渲染目标（MRT 1 ~ 3）与 2×2 四宫格同屏对比模式之间切换实时视窗画面',
})

const aggregatePortTip = buildCustomPropertyTip({
  label: '自定义输出预览端口',
  typeId: 'enum',
  codeLabel: 'Output',
  color: '#38BDF8',
  description: '选择要实时可视化预览的「自定义输出」端口',
})

const globalClockTip = buildCustomPropertyTip({
  label: '全局动画时钟',
  typeId: 'scalar',
  description: '显示或直接输入当前播放秒数以定位到指定动画帧（驱动时间节点或已启用模拟时钟的自定义输入端口）',
})

const fixedResolutionMeta: Record<FixedPreviewResolution, { badge: string; description: string }> = {
  256: { badge: '1:1 · 极速', description: '锁定 256×256 方形画布，最低 GPU 负载' },
  512: { badge: '1:1 · 轻量', description: '锁定 512×512 方形画布，兼顾流畅与细节' },
  1024: { badge: '1:1 · 高清', description: '锁定 1024×1024 方形画布，精细材质检视' },
  2048: { badge: '1:1 · 超清', description: '锁定 2048×2048 方形画布，超采样锐利检视' },
}

const resolutionOptions = computed<readonly StudioSelectOption[]>(() => {
  const m = liveMetrics.value
  const autoTarget = m ? computeBasePreviewSize(m.cssWidth, m.cssHeight, m.dpr, ADAPTIVE_RESOLUTION_VALUE) : null
  const autoOption: StudioSelectOption = {
    value: ADAPTIVE_RESOLUTION_VALUE,
    label: '自适应',
    badge: autoTarget ? `${autoTarget.width}×${autoTarget.height}` : 'Auto',
    dotColor: '#38e8ff',
    description: '贴合视窗尺寸与 DPR，重负载或交互时动态缩放保流畅',
  }
  return [
    autoOption,
    ...PREVIEW_RESOLUTIONS.map(s => ({
      value: String(s),
      label: `${s} px`,
      badge: fixedResolutionMeta[s].badge,
      description: fixedResolutionMeta[s].description,
    })),
  ]
})

const channelOptions: readonly StudioSelectOption[] = PREVIEW_CHANNELS.map(ch => ({
  value: ch.id,
  label: ch.label,
}))

const aggregateOutputOptions = computed<readonly StudioSelectOption[]>(() =>
  (props.aggregateOutputs ?? []).map(port => ({
    value: port.key,
    label: `输出 · ${port.label}`,
    badge: portTypes[port.type].short,
    description: port.description?.trim() || port.key,
    dotColor: portTypes[port.type].color,
  })),
)

function onResolutionChange(nextValue: string): void {
  if (nextValue === ADAPTIVE_RESOLUTION_VALUE) {
    emit('update:resolution', ADAPTIVE_RESOLUTION_VALUE)
    return
  }
  const parsed = Number(nextValue)
  if (isFixedPreviewResolution(parsed)) {
    emit('update:resolution', parsed)
  }
}

function onChannelChange(nextValue: string): void {
  emit('update:channel', nextValue as PreviewChannel)
}

function onAggregatePortChange(nextKey: string): void {
  emit('update:aggregateOutputPort', nextKey)
}

function onTimeInputChange(event: Event): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) {
    emit('seek', Number(input.value))
  }
}

function onTimeInputEnter(event: KeyboardEvent): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) input.blur()
}

function resetCamera(): void {
  texturePreviewRef.value?.resetView()
}
</script>

<template>
  <div
    v-if="expanded"
    class="expanded-backdrop"
    aria-hidden="true"
    @click="emit('update:expanded', false)"
  />

  <section
    class="preview-section"
    :class="{ expanded, 'is-collapsed': collapsed && !expanded }"
    :role="expanded ? 'dialog' : undefined"
    :aria-modal="expanded ? 'true' : undefined"
    :aria-label="expanded ? `${headerTitle} 沉浸检视` : undefined"
  >
    <header class="sub-head" :class="{ 'expanded-head': expanded }">
      <div class="title-pair">
        <button
          v-if="!expanded"
          v-tip="collapsed ? '展开实时预览视窗' : '收起预览视窗以扩展检查器空间'"
          type="button"
          class="fold-preview-btn"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <Icon name="chevron" :size="12" :class="{ folded: collapsed }" />
        </button>
        <span v-else class="expanded-head-icon" aria-hidden="true">
          <Icon :name="headerIcon" :size="14" />
        </span>
        <h2>{{ headerTitle }}</h2>
        <span v-if="expanded" class="expanded-mode-chip">{{ headerPipelineTag }}</span>
      </div>

      <div class="head-actions">
        <div
          v-if="!isAggregatePreview && presentOutputs.length > 1"
          class="output-target-pills"
          role="group"
          aria-label="切换预览终点"
        >
          <button
            v-for="kind in presentOutputs"
            :key="kind"
            v-tip="outputPillMeta[kind].title"
            type="button"
            :class="{ active: activeOutputKind === kind }"
            @click="emit('select-output', kind)"
          >
            {{ outputPillMeta[kind].short }}
          </button>
        </div>

        <div
          v-if="expanded && activeOutputKind === 'mrtOutput'"
          v-port-tip="mrtChannelTip"
          class="select-wrap expanded-head-select"
        >
          <StudioSelect
            class="pbr-channel-select"
            :model-value="channel"
            :options="channelOptions"
            aria-label="MRT 检视目标"
            align="right"
            :menu-min-width="200"
            @change="onChannelChange"
          />
        </div>

        <div
          v-if="expanded && isAggregatePreview && (aggregateOutputs?.length ?? 0) > 1"
          v-port-tip="aggregatePortTip"
          class="select-wrap expanded-head-select"
        >
          <StudioSelect
            class="pbr-channel-select"
            :model-value="aggregateOutputPort ?? aggregateOutputs?.[0]?.key ?? ''"
            :options="aggregateOutputOptions"
            aria-label="自定义输出预览端口"
            align="right"
            :menu-min-width="200"
            @change="onAggregatePortChange"
          />
        </div>

        <button
          v-if="expanded && is3DModeActive"
          v-tip="'复位三维相机视角（或双击画布）'"
          type="button"
          class="expanded-head-btn"
          aria-label="复位三维相机视角"
          @click="resetCamera"
        >
          <Icon name="reset" :size="13" />
          <span>复位视角</span>
        </button>

        <button
          v-if="expanded"
          v-tip="{ text: '关闭放大预览', shortcut: 'Esc', placement: 'bottom' }"
          type="button"
          class="expanded-close-btn"
          aria-label="收起预览"
          @click="emit('update:expanded', false)"
        >
          <kbd>ESC</kbd>
          <Icon name="close" :size="14" />
        </button>
      </div>
    </header>

    <template v-if="!collapsed || expanded">
      <div class="preview-frame" :style="quadFrameStyle">
        <TexturePreview
          ref="texturePreviewRef"
          :resolution="resolution"
          :mode="mode"
          :playing="playing"
          :env-intensity="envIntensity"
          @update:metrics="liveMetrics = $event"
        />

        <span
          v-if="resolutionBadgeText"
          v-tip="resolutionBadgeTip"
          class="preview-res-badge"
          :class="{
            'is-auto': isAutoResolution,
            'is-scaled': isAutoResolution && liveMetrics?.isScaledDown,
            'at-top-right': showEmptyHint,
          }"
          @pointerdown.stop
        >
          <i class="res-dot" aria-hidden="true" />
          <span>{{ resolutionBadgeText }}</span>
        </span>

        <span v-if="expanded && is3DModeActive && !showEmptyHint" class="expanded-stage-hint" aria-hidden="true">
          拖动旋转 · 滚轮缩放 · 双击复位
        </span>

        <div v-if="showEmptyHint" class="mrt-empty-hint">
          <Icon name="link" :size="14" />
          <span>
            {{
              activeOutputKind === 'mrtOutput'
                ? '将材质节点的「颜色」连接至 MRT 输出「主颜色」即可渲染'
                : '将材质节点的「颜色」连接至材质输出「颜色」即可渲染'
            }}
          </span>
        </div>

        <template v-if="activeOutputKind === 'mrtOutput' && channel === 'quad'">
          <span class="quad-badge q-tl">T0 主渲染</span>
          <span class="quad-badge q-tr">T1 MRT 1</span>
          <span class="quad-badge q-bl">T2 MRT 2</span>
          <span class="quad-badge q-br">T3 MRT 3</span>
        </template>

        <button
          v-if="!expanded"
          v-tip="'放大预览'"
          class="expand-button"
          aria-label="放大预览"
          @click="emit('update:expanded', true)"
        >
          <Icon name="expand" :size="13" />
        </button>
      </div>

      <!-- ── 放大沉浸检视态：统一底部工作室控制坞 ── -->
      <footer v-if="expanded" class="expanded-dock">
        <div class="expanded-dock-main">
          <div
            class="segmented expanded-shapes"
            role="group"
            :aria-label="is3DMaterialOutput ? '三维预览模型' : '预览形状'"
          >
            <button
              v-for="shape in shapeChoices"
              :key="shape.id"
              v-tip="{ text: shape.title, placement: 'top' }"
              type="button"
              :class="{ active: mode === shape.id }"
              :aria-pressed="mode === shape.id"
              @click="emit('update:mode', shape.id)"
            >
              <Icon :name="shape.icon" :size="13" />
              <span>{{ shape.label }}</span>
            </button>
          </div>

          <div class="expanded-dock-right">
            <div v-if="is3DMaterialOutput" class="expanded-env-wrap">
              <EnvIntensityControl
                :model-value="envIntensity"
                compact
                @update:model-value="emit('update:envIntensity', $event)"
              />
            </div>

            <span v-if="is3DMaterialOutput" class="dock-sep" aria-hidden="true" />

            <div v-port-tip="resolutionTip" class="select-wrap resolution-wrap">
              <StudioSelect
                class="resolution-select expanded-res-select"
                :model-value="String(resolution)"
                :options="resolutionOptions"
                aria-label="预览分辨率"
                align="right"
                :menu-min-width="216"
                :show-trigger-badge="false"
                :mono="!isAutoResolution"
                @change="onResolutionChange"
              />
            </div>
          </div>
        </div>

        <div v-if="hasTimeNode" class="playback expanded-playback" role="group" aria-label="动画播放控制">
          <button
            v-tip="playing ? '暂停动画' : '播放动画'"
            class="transport"
            :aria-label="playing ? '暂停动画' : '播放动画'"
            @click="emit('play', !playing)"
          >
            <Icon :name="playing ? 'pause' : 'play'" :size="13" />
          </button>
          <span class="playback-label">全局时钟</span>
          <label v-port-tip="globalClockTip" class="time-readout">
            <input
              type="number"
              min="0"
              step="0.01"
              aria-label="动画时间（秒）"
              :value="seconds.toFixed(2)"
              @focus="emit('play', false)"
              @change="onTimeInputChange"
              @keydown.enter="onTimeInputEnter"
            />
            <span>s</span>
          </label>
          <button v-tip="'暂停并归零'" class="time-reset" aria-label="暂停并归零" @click="emit('seek', 0)">
            <Icon name="rewind" :size="13" />
          </button>
        </div>

        <p v-if="lastError" class="inline-error">{{ lastError }}</p>
      </footer>

      <!-- ── 侧栏紧凑态：保留原精简控件布局 ── -->
      <template v-else>
        <div class="preview-controls" :class="{ 'is-3d': is3DMaterialOutput }">
          <div
            class="segmented"
            :class="{ 'compact-shapes': is3DMaterialOutput }"
            :aria-label="is3DMaterialOutput ? '三维预览模型' : '预览形状'"
          >
            <button
              v-for="shape in shapeChoices"
              :key="shape.id"
              v-tip="shape.title"
              type="button"
              :class="{ active: mode === shape.id }"
              :aria-pressed="mode === shape.id"
              @click="emit('update:mode', shape.id)"
            >
              <Icon :name="shape.icon" :size="12" />
              {{ shape.shortLabel }}
            </button>
          </div>

          <div v-if="!is3DMaterialOutput" v-port-tip="resolutionTip" class="select-wrap resolution-wrap">
            <StudioSelect
              class="resolution-select"
              :model-value="String(resolution)"
              :options="resolutionOptions"
              aria-label="预览分辨率"
              align="right"
              :menu-min-width="216"
              :show-trigger-badge="false"
              :mono="!isAutoResolution"
              @change="onResolutionChange"
            />
          </div>
        </div>

        <div v-if="isAggregatePreview && (aggregateOutputs?.length ?? 0) > 1" class="pbr-env-toolbar">
          <div v-port-tip="aggregatePortTip" class="select-wrap pbr-select">
            <StudioSelect
              class="pbr-channel-select"
              :model-value="aggregateOutputPort ?? aggregateOutputs?.[0]?.key ?? ''"
              :options="aggregateOutputOptions"
              aria-label="自定义输出预览端口"
              :menu-min-width="200"
              @change="onAggregatePortChange"
            />
          </div>
        </div>

        <div v-if="is3DMaterialOutput" class="pbr-env-toolbar">
          <div
            v-if="activeOutputKind === 'mrtOutput'"
            v-port-tip="mrtChannelTip"
            class="select-wrap pbr-select"
          >
            <StudioSelect
              class="pbr-channel-select"
              :model-value="channel"
              :options="channelOptions"
              aria-label="MRT 检视目标"
              :menu-min-width="200"
              @change="onChannelChange"
            />
          </div>

          <div class="pbr-env-row">
            <EnvIntensityControl
              :model-value="envIntensity"
              compact
              @update:model-value="emit('update:envIntensity', $event)"
            />
            <div v-port-tip="resolutionTip" class="select-wrap resolution-wrap">
              <StudioSelect
                class="resolution-select"
                :model-value="String(resolution)"
                :options="resolutionOptions"
                aria-label="预览分辨率"
                align="right"
                :menu-min-width="216"
                :show-trigger-badge="false"
                :mono="!isAutoResolution"
                @change="onResolutionChange"
              />
            </div>
          </div>
        </div>

        <div v-if="hasTimeNode" class="playback" role="group" aria-label="动画播放控制">
          <button
            v-tip="playing ? '暂停动画' : '播放动画'"
            class="transport"
            :aria-label="playing ? '暂停动画' : '播放动画'"
            @click="emit('play', !playing)"
          >
            <Icon :name="playing ? 'pause' : 'play'" :size="13" />
          </button>
          <span class="playback-label">全局时钟</span>
          <label v-port-tip="globalClockTip" class="time-readout">
            <input
              type="number"
              min="0"
              step="0.01"
              aria-label="动画时间（秒）"
              :value="seconds.toFixed(2)"
              @focus="emit('play', false)"
              @change="onTimeInputChange"
              @keydown.enter="onTimeInputEnter"
            />
            <span>s</span>
          </label>
          <button v-tip="'暂停并归零'" class="time-reset" aria-label="暂停并归零" @click="emit('seek', 0)">
            <Icon name="rewind" :size="13" />
          </button>
        </div>

        <p v-if="lastError" class="inline-error">{{ lastError }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.expanded-backdrop {
  position: fixed;
  inset: 0;
  z-index: 24;
  background: rgba(4, 7, 13, 0.84);
  animation: preview-backdrop-in 0.16s ease;
}
@keyframes preview-backdrop-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
.preview-section.is-collapsed {
  padding-bottom: 10px;
}
.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fold-preview-btn {
  width: 20px;
  height: 20px;
  display: inline-grid;
  place-items: center;
  border-radius: 4px;
  color: var(--text-2);
  background: var(--surface);
  border: 1px solid var(--border);
}
.fold-preview-btn:hover {
  color: var(--text-1);
  border-color: var(--border-strong);
}
.fold-preview-btn :deep(svg) {
  transition: transform 0.14s ease;
}
.fold-preview-btn :deep(svg.folded) {
  transform: rotate(-90deg);
}
.output-target-pills {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 4px;
  background: #070a10;
  border: 1px solid var(--border);
}
.output-target-pills button {
  height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 10.5px;
  color: var(--text-2);
}
.output-target-pills button.active {
  background: var(--accent-bg-strong);
  color: #ebfcff;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--accent-border);
}
.preview-controls.is-3d .segmented {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
.compact-shapes button {
  justify-content: center;
  padding: 0 4px;
  gap: 3px;
  font-size: 11px;
}
.pbr-env-toolbar {
  display: grid;
  grid-template-columns: 1fr;
  gap: 6px;
  margin-top: 6px;
}
.pbr-env-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
}
.resolution-wrap {
  flex-shrink: 0;
}
.resolution-select {
  min-width: 82px;
  flex-shrink: 0;
}
.preview-res-badge {
  position: absolute;
  left: 9px;
  bottom: 9px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  /* 覆盖在实时 WebGPU 预览画布之上，禁用 backdrop-filter 避免每帧触发交换链模糊回读 */
  background: rgba(10, 15, 24, 0.88);
  border: 1px solid rgba(148, 174, 214, 0.24);
  color: #cfe0f5;
  font: 550 10px/1 var(--mono);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  user-select: none;
  cursor: default;
  transition:
    border-color 0.14s ease,
    color 0.14s ease;
}
.expanded .preview-res-badge {
  left: 14px;
  bottom: 14px;
  height: 24px;
  padding: 0 8.5px;
  font-size: 10.5px;
}
.preview-res-badge.at-top-right {
  left: auto;
  bottom: auto;
  top: 8px;
  right: 8px;
}
.expanded .preview-res-badge.at-top-right {
  top: 12px;
  right: 14px;
}
.preview-res-badge .res-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #7c93b5;
  flex-shrink: 0;
}
.preview-res-badge.is-auto {
  border-color: rgba(56, 232, 255, 0.28);
  color: #def8ff;
}
.preview-res-badge.is-auto .res-dot {
  background: #38e8ff;
  box-shadow: 0 0 6px rgba(56, 232, 255, 0.72);
}
.preview-res-badge.is-scaled {
  border-color: rgba(246, 189, 75, 0.42);
  color: #ffe3a3;
}
.preview-res-badge.is-scaled .res-dot {
  background: #f6bd4b;
  box-shadow: 0 0 6px rgba(246, 189, 75, 0.75);
}
.pbr-channel-select {
  width: 100%;
}
.mrt-empty-hint {
  position: absolute;
  inset: auto 10px 10px 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(12, 16, 25, 0.9);
  border: 1px solid rgba(246, 189, 75, 0.4);
  color: #fbd88a;
  font-size: 11px;
  pointer-events: none;
  text-align: center;
  z-index: 2;
}
.quad-badge {
  position: absolute;
  padding: 1.5px 6px;
  border-radius: 3px;
  background: rgba(8, 12, 20, 0.8);
  border: 1px solid rgba(56, 232, 255, 0.32);
  color: #dcf8ff;
  font: 600 9.5px var(--mono);
  letter-spacing: 0.04em;
  pointer-events: none;
  z-index: 2;
}
.q-tl {
  top: calc(var(--quad-inset-y, 0px) + 7px);
  left: calc(var(--quad-inset-x, 0px) + 8px);
}
.q-tr {
  top: calc(var(--quad-inset-y, 0px) + 7px);
  left: calc(50% + 6px);
}
.q-bl {
  top: calc(50% + 6px);
  left: calc(var(--quad-inset-x, 0px) + 8px);
}
.q-br {
  top: calc(50% + 6px);
  left: calc(50% + 6px);
}

/* ── 放大沉浸检视态专属顶栏、舞台浮标与统一控制坞 ── */
.expanded-head {
  flex: none;
  height: 46px;
  padding: 0 14px 0 16px;
  background: linear-gradient(180deg, #111827 0%, #0c121e 100%);
  border-bottom: 1px solid var(--border);
}
.expanded-head .title-pair {
  gap: 9px;
}
.expanded-head h2 {
  font-size: 13.5px;
  font-weight: 640;
  letter-spacing: 0.02em;
}
.expanded-head-icon {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: inline-grid;
  place-items: center;
  color: var(--accent);
  background: var(--accent-bg);
  border: 1px solid var(--accent-border);
  flex-shrink: 0;
}
.expanded-mode-chip {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(148, 174, 214, 0.08);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 600 9.5px/1.3 var(--mono);
  letter-spacing: 0.06em;
  white-space: nowrap;
}
.expanded-head .output-target-pills button {
  height: 22px;
  padding: 0 9px;
  font-size: 11px;
}
.expanded-head-select {
  width: 190px;
}
.expanded-head-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 27px;
  padding: 0 9px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11.5px;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.expanded-head-btn:hover {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
.expanded-close-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 27px;
  padding: 0 8px 0 7px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.expanded-close-btn kbd {
  font: 600 9.5px/1 var(--mono);
  letter-spacing: 0.04em;
  padding: 2px 4px;
  border-radius: 3px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--text-3);
}
.expanded-close-btn:hover {
  background: rgba(255, 107, 125, 0.12);
  border-color: rgba(255, 107, 125, 0.36);
  color: #ffe3e7;
}
.expanded-close-btn:hover kbd {
  border-color: rgba(255, 107, 125, 0.32);
  color: #ffc2cb;
}
.expanded-stage-hint {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 2;
  padding: 4px 9px;
  border-radius: var(--radius-xs);
  background: rgba(10, 15, 24, 0.84);
  border: 1px solid rgba(148, 174, 214, 0.18);
  color: var(--text-2);
  font: 10.5px/1.3 var(--mono);
  letter-spacing: 0.02em;
  pointer-events: none;
  user-select: none;
}
.expanded-dock {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 16px 12px;
  background: linear-gradient(180deg, #0e1523 0%, #0a0f19 100%);
  border-top: 1px solid var(--border);
}
.expanded-dock-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.expanded-shapes {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2.5px;
  border-radius: var(--radius-sm);
}
.expanded-shapes button {
  height: 26px;
  padding: 0 10px;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 520;
  white-space: nowrap;
}
.expanded-dock-right {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-left: auto;
  min-width: 0;
}
.expanded-env-wrap {
  width: 218px;
  min-width: 168px;
}
.dock-sep {
  width: 1px;
  height: 18px;
  background: var(--border);
  flex-shrink: 0;
}
.expanded-res-select {
  min-width: 92px;
}
.expanded-playback {
  margin-top: 0;
  min-height: 32px;
  padding: 3px 8px;
}
@media (max-width: 820px) {
  .expanded-head {
    height: auto;
    min-height: 44px;
    padding: 8px 12px;
    flex-wrap: wrap;
    gap: 8px;
  }
  .expanded-mode-chip,
  .expanded-head-btn span,
  .expanded-close-btn kbd,
  .expanded-stage-hint {
    display: none;
  }
  .expanded-head-select {
    width: 156px;
  }
  .expanded-dock {
    padding: 10px 12px;
  }
  .expanded-dock-right {
    width: 100%;
    margin-left: 0;
  }
  .expanded-env-wrap {
    flex: 1;
    width: auto;
    min-width: 0;
  }
}
</style>
