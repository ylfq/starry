<script setup lang="ts">
/**
 * 场景视图右侧栏（上部「引用的着色器」列表 + 下部「分配与属性检查器」）。
 * 支持添加/导入/重新关联着色器项目、拖拽分配手势、单网格覆盖模式切换、模型 Transform 与归一化开关，以及几何诊断展示。
 */

import { computed, onBeforeUnmount, ref } from 'vue'
import type {
  MaterialUniformDef,
  MaterialUniformValue,
  TextureColorSpace,
  TextureFilterMode,
  TextureWrapMode,
} from '../../graph'
import {
  meshOverrideKey,
  resolveMeshAssignment,
  resolveModelAnimationState,
  slotAssignmentKey,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneModelAnimationClipInfo,
  type SceneModelAnimationState,
  type SceneSelection,
  type SceneShaderOutputTarget,
  type SceneTransform,
  type ShaderRuntimeStatus,
  type TextureAssetRecord,
} from '../../gpu'
import type { ProjectSummary } from '../../editor/document/ProjectStore'
import Icon from '../common/Icon.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import UniformControlList from '../common/UniformControlList.vue'
import { SHADER_REF_DRAG_MIME } from './SceneViewportCanvas.vue'

const props = defineProps<{
  scene: SceneDocument
  selection: SceneSelection
  shaderProjects: readonly ProjectSummary[]
  shaderProjectById: ReadonlyMap<string, ProjectSummary>
  runtimeStatuses: Readonly<Record<string, { status: ShaderRuntimeStatus; error: string }>>
  shaderUniformDefs: Readonly<Record<string, readonly MaterialUniformDef[]>>
  shaderAssets: Readonly<Record<string, Readonly<Record<string, TextureAssetRecord>>>>
  diagnostics: readonly SceneDiagnostic[]
  modelAnimations: Readonly<Record<string, readonly SceneModelAnimationClipInfo[]>>
}>()

const emit = defineEmits<{
  'add-shader-ref': [projectId: string]
  'import-shader-file': []
  'edit-shader-ref': [refId: string]
  'remove-shader-ref': [refId: string]
  'relink-shader-ref': [refId: string, nextProjectId: string]
  'set-ref-output': [refId: string, output: SceneShaderOutputTarget]
  'assign-slot': [modelId: string, slotKey: string, refId: string]
  'set-mesh-override': [modelId: string, meshPath: string, value: string]
  'set-ref-uniform': [
    refId: string,
    uniformId: string,
    patch: {
      value?: MaterialUniformValue
      colorSpace?: TextureColorSpace
      wrap?: TextureWrapMode
      filter?: TextureFilterMode
    },
    txKey?: string,
  ]
  'reset-ref-uniform': [refId: string, uniformId: string]
  'reset-all-ref-uniforms': [refId: string]
  'set-slot-uniform': [
    modelId: string,
    slotKey: string,
    uniformId: string,
    patch: {
      value?: MaterialUniformValue
      colorSpace?: TextureColorSpace
      wrap?: TextureWrapMode
      filter?: TextureFilterMode
    },
    txKey?: string,
  ]
  'reset-slot-uniform': [modelId: string, slotKey: string, uniformId: string]
  'reset-all-slot-uniforms': [modelId: string, slotKey: string]
  'upload-scene-uniform-asset': [
    target:
      | { readonly scope: 'ref'; readonly refId: string; readonly uniformId: string }
      | { readonly scope: 'slot'; readonly modelId: string; readonly slotKey: string; readonly uniformId: string },
    record: TextureAssetRecord,
  ]
  'finish-edit': []
  'update-transform': [modelId: string, patch: Partial<SceneTransform>, txKey?: string]
  'set-normalize': [modelId: string, normalize: boolean]
  'update-model-animation': [modelId: string, patch: Partial<SceneModelAnimationState>]
  'toggle-model-play': [modelId: string]
  'restart-model-animation': [modelId: string]
  'toggle-visible': [modelId: string]
  'remove-model': [modelId: string]
  'drag-shader-start': [refId: string]
  'drag-shader-end': []
}>()

const relinkingRefId = ref<string | null>(null)
const expandedUniformRefId = ref<string | null>(null)
const draggingRefId = ref<string | null>(null)

const availableToAddOptions = computed<readonly StudioSelectOption[]>(() => {
  const existing = new Set(props.scene.shaderRefs.map(r => r.projectId))
  return props.shaderProjects
    .filter(p => !existing.has(p.id))
    .map(p => ({ value: p.id, label: p.name }))
})

const allShaderProjectOptions = computed<readonly StudioSelectOption[]>(() =>
  props.shaderProjects.map(p => ({ value: p.id, label: p.name })),
)

const outputModeOptions: readonly StudioSelectOption[] = [
  { value: 'auto', label: '自动', description: '自动选择主材质或 MRT 输出' },
  { value: 'materialOutput', label: '材质', description: '使用常规材质输出节点' },
  { value: 'mrtOutput', label: 'MRT', description: '使用 MRT Target 0 输出' },
]

const animSpeedOptions: readonly StudioSelectOption[] = [
  { value: '0.25', label: '0.25×' },
  { value: '0.5', label: '0.5×' },
  { value: '1', label: '1×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
]

const shaderChoiceOptions = computed<readonly StudioSelectOption[]>(() => [
  { value: 'clay', label: '内置灰模（Clay）', dotColor: '#8c949e' },
  ...props.scene.shaderRefs.map(r => ({
    value: r.refId,
    label: props.shaderProjectById.get(r.projectId)?.name ?? '缺失着色器',
    dotColor: r.labelColor,
  })),
])

const selectedModel = computed(() =>
  props.selection ? props.scene.models.find(m => m.id === props.selection!.modelId) ?? null : null,
)

const selectedModelClips = computed<readonly SceneModelAnimationClipInfo[]>(() =>
  selectedModel.value ? (props.modelAnimations[selectedModel.value.id] ?? []) : [],
)

const selectedModelAnimState = computed<SceneModelAnimationState>(() => {
  const raw = resolveModelAnimationState(selectedModel.value?.animation)
  const count = selectedModelClips.value.length
  if (count === 0) return { ...raw, clipIndex: -1 }
  return {
    ...raw,
    clipIndex: raw.clipIndex >= count ? 0 : raw.clipIndex,
  }
})

const selectedModelClipOptions = computed<readonly StudioSelectOption[]>(() => [
  { value: '-1', label: '绑定姿势（静止）', badge: 'Pose' },
  ...selectedModelClips.value.map(clip => ({
    value: String(clip.index),
    label: clip.name,
    badge: clip.duration > 0 ? `${clip.duration.toFixed(2)}s` : '静止帧',
  })),
])

const selectedModelSpeedValue = computed(() => {
  const s = selectedModelAnimState.value.speed
  const matched = animSpeedOptions.find(opt => Math.abs(Number(opt.value) - s) < 1e-3)
  return matched ? matched.value : '1'
})

const selectedSlot = computed(() => {
  const sel = props.selection
  if (!selectedModel.value || !sel || sel.kind !== 'slot') return null
  return selectedModel.value.slots.find(s => s.key === sel.slotKey) ?? null
})

const selectedMesh = computed(() => {
  const sel = props.selection
  if (!selectedModel.value || !sel || sel.kind !== 'mesh') return null
  return selectedModel.value.meshes.find(m => m.path === sel.meshPath) ?? null
})

const selectedSlotAssignedRef = computed(() => {
  if (!selectedModel.value || !selectedSlot.value) return 'clay'
  return props.scene.slotAssignments[slotAssignmentKey(selectedModel.value.id, selectedSlot.value.key)] || 'clay'
})

/** 当前材质槽（或继承材质槽的选中网格）对应的材质槽键、引用着色器与 Uniform 覆盖上下文。 */
const activeSlotUniformContext = computed(() => {
  if (!selectedModel.value) return null
  let slotKey: string | null = null
  if (selectedSlot.value) {
    slotKey = selectedSlot.value.key
  } else if (selectedMesh.value && selectedMeshOverrideMode.value === 'inherit') {
    slotKey = selectedMesh.value.slotKey
  }
  if (!slotKey) return null
  const sKey = slotAssignmentKey(selectedModel.value.id, slotKey)
  const refId = props.scene.slotAssignments[sKey]
  if (!refId) return null
  const uniforms = props.shaderUniformDefs[refId] ?? []
  if (uniforms.length === 0) return null
  const refEntry = props.scene.shaderRefs.find(r => r.refId === refId)
  const slotOverrides = props.scene.slotUniformOverrides?.[sKey]
  const overrideCount = slotOverrides ? Object.keys(slotOverrides).length : 0
  return {
    modelId: selectedModel.value.id,
    slotKey,
    refId,
    uniforms,
    refOverrides: refEntry?.uniformOverrides,
    slotOverrides,
    overrideCount,
  }
})

function mergedAssetsForRef(refId: string): Readonly<Record<string, TextureAssetRecord>> | undefined {
  const fromShader = props.shaderAssets[refId]
  const fromScene = props.scene.assets
  if (!fromShader && !fromScene) return undefined
  return { ...(fromShader ?? {}), ...(fromScene ?? {}) }
}

function refOverrideCount(refId: string): number {
  const refEntry = props.scene.shaderRefs.find(r => r.refId === refId)
  return refEntry?.uniformOverrides ? Object.keys(refEntry.uniformOverrides).length : 0
}

function toggleRefUniforms(refId: string): void {
  expandedUniformRefId.value = expandedUniformRefId.value === refId ? null : refId
}

const selectedMeshOverrideMode = computed<'inherit' | 'override' | 'clay'>(() => {
  if (!selectedModel.value || !selectedMesh.value) return 'inherit'
  const raw = props.scene.meshOverrides[meshOverrideKey(selectedModel.value.id, selectedMesh.value.path)]
  if (!raw) return 'inherit'
  return raw === 'clay' ? 'clay' : 'override'
})

const selectedMeshOverrideRef = computed(() => {
  if (!selectedModel.value || !selectedMesh.value) return ''
  const raw = props.scene.meshOverrides[meshOverrideKey(selectedModel.value.id, selectedMesh.value.path)]
  return raw && raw !== 'clay' ? raw : (props.scene.shaderRefs[0]?.refId ?? '')
})

const selectedMeshEffectiveName = computed(() => {
  if (!selectedModel.value || !selectedMesh.value) return '灰模'
  const resolved = resolveMeshAssignment(
    props.scene,
    selectedModel.value.id,
    selectedMesh.value.path,
    selectedMesh.value.slotKey,
  )
  if (resolved === 'clay') return '内置灰模（Clay）'
  const refEntry = props.scene.shaderRefs.find(r => r.refId === resolved)
  if (!refEntry) return '缺失引用'
  return props.shaderProjectById.get(refEntry.projectId)?.name ?? '缺失项目'
})

const relevantDiagnostics = computed(() => {
  const sel = props.selection
  if (!sel) return props.diagnostics
  return props.diagnostics.filter(d => {
    if (d.modelId !== sel.modelId) return false
    if (sel.kind === 'mesh') return !d.meshPath || d.meshPath === sel.meshPath
    return true
  })
})

function statusMeta(refId: string, projectId: string): { label: string; cls: string; tip?: string } | null {
  if (!props.shaderProjectById.has(projectId)) {
    return { label: '缺失', cls: 'is-missing', tip: '引用的着色器项目已删除' }
  }
  const rt = props.runtimeStatuses[refId]
  const st = rt?.status
  if (st === 'compiling') return { label: '编译中', cls: 'is-compiling', tip: '正在编译 WebGPU 着色器管线' }
  if (st === 'error') return { label: '错误', cls: 'is-error', tip: rt?.error || '着色器编译失败' }
  if (st === 'missing') return { label: '缺失', cls: 'is-missing', tip: rt?.error || '着色器项目无法加载' }
  return null
}

let activeDragGhostEl: HTMLDivElement | null = null
let activeDragGhostRaf = 0

function clearDragGhost(): void {
  if (activeDragGhostRaf) {
    window.cancelAnimationFrame(activeDragGhostRaf)
    activeDragGhostRaf = 0
  }
  if (activeDragGhostEl) {
    activeDragGhostEl.remove()
    activeDragGhostEl = null
  }
}

/** 构造精简的微型胶囊拖拽缩略图并向指针右下方轻微偏移，避免整张卡片遮挡 3D 模型视线。 */
function attachCompactDragGhost(dataTransfer: DataTransfer, label: string, accentColor: string): void {
  clearDragGhost()
  const wrapper = document.createElement('div')
  wrapper.style.cssText =
    'position:fixed;top:-9999px;left:-9999px;display:inline-block;width:max-content;padding:14px 4px 4px 16px;background:transparent;pointer-events:none;'

  const pill = document.createElement('div')
  pill.style.cssText =
    `display:inline-flex;align-items:center;gap:6px;height:22px;max-width:148px;padding:0 8px;border-radius:999px;background:rgba(10,15,26,0.92);border:1px solid ${accentColor};color:#f1f5f9;font:600 11px/1 system-ui,-apple-system,sans-serif;white-space:nowrap;box-sizing:border-box;`

  const dot = document.createElement('span')
  dot.style.cssText = `width:7px;height:7px;border-radius:50%;flex:none;background:${accentColor};`

  const text = document.createElement('span')
  text.textContent = label
  text.style.cssText = 'overflow:hidden;text-overflow:ellipsis;'

  pill.append(dot, text)
  wrapper.appendChild(pill)
  document.body.appendChild(wrapper)
  activeDragGhostEl = wrapper

  dataTransfer.setDragImage(wrapper, 0, 0)
  activeDragGhostRaf = window.requestAnimationFrame(() => {
    activeDragGhostRaf = 0
    if (activeDragGhostEl === wrapper) {
      wrapper.remove()
      activeDragGhostEl = null
    }
  })
}

function onStartDragRef(event: DragEvent, refId: string): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(SHADER_REF_DRAG_MIME, refId)
  event.dataTransfer.effectAllowed = 'link'

  const refEntry = props.scene.shaderRefs.find(r => r.refId === refId)
  const label = refEntry ? (props.shaderProjectById.get(refEntry.projectId)?.name ?? '着色器') : '着色器'
  const accentColor = refEntry?.labelColor ?? '#34d399'
  attachCompactDragGhost(event.dataTransfer, label, accentColor)

  draggingRefId.value = refId
  emit('drag-shader-start', refId)
}

function onEndDragRef(): void {
  clearDragGhost()
  if (draggingRefId.value !== null) {
    draggingRefId.value = null
  }
  emit('drag-shader-end')
}

onBeforeUnmount(() => {
  clearDragGhost()
  if (draggingRefId.value !== null) {
    onEndDragRef()
  }
})

function radToDeg(rad: number): number {
  return Math.round(((rad * 180) / Math.PI) * 10) / 10
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}

function updatePos(axis: 0 | 1 | 2, raw: string): void {
  if (!selectedModel.value) return
  const num = Number(raw)
  if (!Number.isFinite(num)) return
  const next: [number, number, number] = [...selectedModel.value.transform.position]
  next[axis] = num
  emit('update-transform', selectedModel.value.id, { position: next }, `pos:${selectedModel.value.id}:${axis}`)
}

function updateRotDeg(axis: 0 | 1 | 2, raw: string): void {
  if (!selectedModel.value) return
  const num = Number(raw)
  if (!Number.isFinite(num)) return
  const next: [number, number, number] = [...selectedModel.value.transform.rotation]
  next[axis] = degToRad(num)
  emit('update-transform', selectedModel.value.id, { rotation: next }, `rot:${selectedModel.value.id}:${axis}`)
}

function updateScale(raw: string): void {
  if (!selectedModel.value) return
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0.001) return
  emit('update-transform', selectedModel.value.id, { scale: num }, `scale:${selectedModel.value.id}`)
}

function onMeshOverrideModeChange(mode: 'inherit' | 'override' | 'clay'): void {
  if (!selectedModel.value || !selectedMesh.value) return
  if (mode === 'inherit') {
    emit('set-mesh-override', selectedModel.value.id, selectedMesh.value.path, '')
  } else if (mode === 'clay') {
    emit('set-mesh-override', selectedModel.value.id, selectedMesh.value.path, 'clay')
  } else {
    const fallbackRef = selectedMeshOverrideRef.value || props.scene.shaderRefs[0]?.refId || ''
    if (fallbackRef) emit('set-mesh-override', selectedModel.value.id, selectedMesh.value.path, fallbackRef)
  }
}

function onModelClipChange(rawIndex: string): void {
  if (!selectedModel.value) return
  const idx = Number(rawIndex)
  if (!Number.isInteger(idx) || idx < -1) return
  emit('update-model-animation', selectedModel.value.id, { clipIndex: idx })
}

function onToggleSelectedModelPlay(): void {
  if (!selectedModel.value) return
  emit('toggle-model-play', selectedModel.value.id)
}

function onModelSpeedChange(rawSpeed: string): void {
  if (!selectedModel.value) return
  const speed = Number(rawSpeed)
  if (!Number.isFinite(speed) || speed <= 0) return
  emit('update-model-animation', selectedModel.value.id, { speed })
}
</script>

<template>
  <aside class="scene-inspector" aria-label="场景着色器与分配检查器">
    <!-- 上部：引用的着色器列表 -->
    <section class="refs-section">
      <header class="sec-head">
        <h3 v-tip="'拖动条目至视窗或大纲分配（按住 Alt 单网格覆盖）'">
          引用的着色器
          <small>{{ scene.shaderRefs.length }}</small>
        </h3>
        <div class="sec-head-actions">
          <StudioSelect
            v-if="availableToAddOptions.length > 0"
            class="add-ref-select"
            model-value=""
            :options="availableToAddOptions"
            placeholder="+ 添加项目"
            aria-label="添加着色器项目引用"
            align="right"
            :menu-min-width="200"
            @change="emit('add-shader-ref', $event)"
          />
          <button
            v-tip="'从 .starry.json 文件导入着色器（新建项目并引用）'"
            type="button"
            class="mini-btn"
            @click="emit('import-shader-file')"
          >
            <Icon name="import" :size="12" />
            <span>导入</span>
          </button>
        </div>
      </header>

      <div class="refs-list">
        <p v-if="scene.shaderRefs.length === 0" class="refs-empty">
          尚未引用着色器。可从上方添加已有着色器项目或导入 <code>.starry.json</code>，再将卡片拖到模型部件或大纲上分配。
        </p>

        <div
          v-for="refEntry in scene.shaderRefs"
          :key="refEntry.refId"
          class="ref-card"
          :class="{
            'is-missing': !shaderProjectById.has(refEntry.projectId),
            'is-dragging': draggingRefId === refEntry.refId,
          }"
          draggable="true"
          @dragstart="onStartDragRef($event, refEntry.refId)"
          @dragend="onEndDragRef"
        >
          <div class="ref-card-row">
            <span class="ref-color-bar" :style="{ background: refEntry.labelColor }" />
            <div class="ref-card-info">
              <strong :title="shaderProjectById.get(refEntry.projectId)?.name ?? '已删除的着色器项目'">
                {{ shaderProjectById.get(refEntry.projectId)?.name ?? '已删除的着色器项目' }}
              </strong>
              <span
                v-if="statusMeta(refEntry.refId, refEntry.projectId)"
                v-tip="statusMeta(refEntry.refId, refEntry.projectId)?.tip"
                class="ref-status-pill"
                :class="statusMeta(refEntry.refId, refEntry.projectId)?.cls"
              >
                {{ statusMeta(refEntry.refId, refEntry.projectId)?.label }}
              </span>
            </div>

            <template v-if="shaderProjectById.has(refEntry.projectId)">
              <button
                v-if="(shaderUniformDefs[refEntry.refId]?.length ?? 0) > 0"
                v-tip="`配置此着色器的 Uniform 覆盖（共 ${shaderUniformDefs[refEntry.refId]?.length ?? 0} 项）`"
                type="button"
                class="ref-icon-btn is-uni"
                :class="{
                  active: expandedUniformRefId === refEntry.refId,
                  'has-override': refOverrideCount(refEntry.refId) > 0,
                }"
                :aria-expanded="expandedUniformRefId === refEntry.refId"
                aria-label="配置着色器 Uniform 覆盖"
                @click.stop="toggleRefUniforms(refEntry.refId)"
              >
                <Icon name="uniform" :size="12" />
              </button>
              <StudioSelect
                class="ref-output-select"
                size="xs"
                :model-value="refEntry.output"
                :options="outputModeOptions"
                aria-label="输出目标选择"
                align="right"
                :menu-min-width="172"
                @change="emit('set-ref-output', refEntry.refId, $event as SceneShaderOutputTarget)"
              />
              <button
                v-tip="'编辑此着色器'"
                type="button"
                class="ref-icon-btn is-edit"
                aria-label="编辑此着色器"
                @click="emit('edit-shader-ref', refEntry.refId)"
              >
                <Icon name="edit" :size="12" />
              </button>
            </template>
            <button
              v-else
              type="button"
              class="ref-relink-btn"
              @click="relinkingRefId = relinkingRefId === refEntry.refId ? null : refEntry.refId"
            >
              重新关联
            </button>
            <button
              v-tip="'移除引用'"
              type="button"
              class="ref-icon-btn is-del"
              aria-label="移除引用"
              @click="emit('remove-shader-ref', refEntry.refId)"
            >
              <Icon name="close" :size="12" />
            </button>
          </div>

          <div v-if="relinkingRefId === refEntry.refId" class="ref-relink-row">
            <StudioSelect
              model-value=""
              :options="allShaderProjectOptions"
              placeholder="选择新的着色器项目…"
              aria-label="重新关联着色器项目"
              @change="
                emit('relink-shader-ref', refEntry.refId, $event);
                relinkingRefId = null
              "
            />
          </div>

          <div
            v-if="
              expandedUniformRefId === refEntry.refId &&
              (shaderUniformDefs[refEntry.refId]?.length ?? 0) > 0
            "
            class="ref-uniform-panel"
            draggable="false"
            @pointerdown.stop
            @mousedown.stop
            @dragstart.stop.prevent
          >
            <div class="uni-override-head">
              <span>Uniform 覆盖（作用于此着色器引用）</span>
              <button
                v-if="refOverrideCount(refEntry.refId) > 0"
                type="button"
                class="uni-reset-all"
                @click="emit('reset-all-ref-uniforms', refEntry.refId)"
              >
                全部还原
              </button>
            </div>
            <UniformControlList
              :uniforms="shaderUniformDefs[refEntry.refId] ?? []"
              :overrides="refEntry.uniformOverrides"
              :assets="mergedAssetsForRef(refEntry.refId)"
              override-badge-label="引用覆盖"
              compact
              @update-value="
                (uid, val) =>
                  emit('set-ref-uniform', refEntry.refId, uid, { value: val }, `ref-u:${refEntry.refId}:${uid}`)
              "
              @update-texture-meta="(uid, patch) => emit('set-ref-uniform', refEntry.refId, uid, patch)"
              @upload-asset="
                (uid, rec) =>
                  emit('upload-scene-uniform-asset', { scope: 'ref', refId: refEntry.refId, uniformId: uid }, rec)
              "
              @reset-one="uid => emit('reset-ref-uniform', refEntry.refId, uid)"
              @finish="emit('finish-edit')"
            />
          </div>
        </div>
      </div>
    </section>

    <!-- 下部：分配与模型属性检查器 -->
    <section class="assign-section">
      <header class="sec-head">
        <h3>
          {{
            selectedMesh
              ? '网格覆盖检查器'
              : selectedSlot
                ? '材质槽分配'
                : selectedModel
                  ? '模型变换与设置'
                  : '场景概览'
          }}
        </h3>
      </header>

      <div class="assign-body">
        <!-- 材质槽分配 -->
        <template v-if="selectedModel && selectedSlot">
          <div class="prop-block">
            <label class="prop-label">材质槽</label>
            <div class="prop-readonly">{{ selectedModel.name }} › {{ selectedSlot.name }}</div>
          </div>
          <div class="prop-block">
            <label class="prop-label">分配着色器（槽内所有网格同步切换）</label>
            <StudioSelect
              :model-value="selectedSlotAssignedRef"
              :options="shaderChoiceOptions"
              aria-label="选择材质槽着色器"
              @change="emit('assign-slot', selectedModel.id, selectedSlot.key, $event)"
            />
          </div>

          <div v-if="activeSlotUniformContext" class="prop-block slot-uniform-card">
            <div class="uni-override-head">
              <span class="prop-label">材质槽 Uniform 覆盖</span>
              <button
                v-if="activeSlotUniformContext.overrideCount > 0"
                type="button"
                class="uni-reset-all"
                @click="emit('reset-all-slot-uniforms', activeSlotUniformContext.modelId, activeSlotUniformContext.slotKey)"
              >
                全部还原
              </button>
            </div>
            <UniformControlList
              :uniforms="activeSlotUniformContext.uniforms"
              :overrides="activeSlotUniformContext.slotOverrides"
              :inherited-overrides="activeSlotUniformContext.refOverrides"
              :assets="mergedAssetsForRef(activeSlotUniformContext.refId)"
              override-badge-label="槽位覆盖"
              compact
              @update-value="
                (uid, val) =>
                  emit(
                    'set-slot-uniform',
                    activeSlotUniformContext!.modelId,
                    activeSlotUniformContext!.slotKey,
                    uid,
                    { value: val },
                    `slot-u:${activeSlotUniformContext!.modelId}:${activeSlotUniformContext!.slotKey}:${uid}`,
                  )
              "
              @update-texture-meta="
                (uid, patch) =>
                  emit(
                    'set-slot-uniform',
                    activeSlotUniformContext!.modelId,
                    activeSlotUniformContext!.slotKey,
                    uid,
                    patch,
                  )
              "
              @upload-asset="
                (uid, rec) =>
                  emit(
                    'upload-scene-uniform-asset',
                    {
                      scope: 'slot',
                      modelId: activeSlotUniformContext!.modelId,
                      slotKey: activeSlotUniformContext!.slotKey,
                      uniformId: uid,
                    },
                    rec,
                  )
              "
              @reset-one="
                uid =>
                  emit('reset-slot-uniform', activeSlotUniformContext!.modelId, activeSlotUniformContext!.slotKey, uid)
              "
              @finish="emit('finish-edit')"
            />
          </div>
        </template>

        <!-- 单网格覆盖 -->
        <template v-else-if="selectedModel && selectedMesh">
          <div class="prop-block">
            <label class="prop-label">选中网格</label>
            <div class="prop-readonly">{{ selectedMesh.name }} <small>({{ selectedMesh.slotKey }})</small></div>
          </div>

          <div class="prop-block">
            <label class="prop-label">材质分配模式</label>
            <div class="override-segmented">
              <button
                type="button"
                :class="{ active: selectedMeshOverrideMode === 'inherit' }"
                @click="onMeshOverrideModeChange('inherit')"
              >
                跟随材质槽
              </button>
              <button
                type="button"
                :disabled="scene.shaderRefs.length === 0"
                :class="{ active: selectedMeshOverrideMode === 'override' }"
                @click="onMeshOverrideModeChange('override')"
              >
                单独覆盖
              </button>
              <button
                type="button"
                :class="{ active: selectedMeshOverrideMode === 'clay' }"
                @click="onMeshOverrideModeChange('clay')"
              >
                强制灰模
              </button>
            </div>
          </div>

          <div v-if="selectedMeshOverrideMode === 'override'" class="prop-block">
            <label class="prop-label">覆盖着色器</label>
            <StudioSelect
              :model-value="selectedMeshOverrideRef"
              :options="shaderChoiceOptions.filter(o => o.value !== 'clay')"
              aria-label="选择单网格覆盖着色器"
              @change="emit('set-mesh-override', selectedModel.id, selectedMesh.path, $event)"
            />
          </div>

          <p class="effective-note">当前生效：<strong>{{ selectedMeshEffectiveName }}</strong></p>

          <div v-if="activeSlotUniformContext" class="prop-block slot-uniform-card">
            <div class="uni-override-head">
              <span class="prop-label">所属材质槽 Uniform 覆盖</span>
              <button
                v-if="activeSlotUniformContext.overrideCount > 0"
                type="button"
                class="uni-reset-all"
                @click="emit('reset-all-slot-uniforms', activeSlotUniformContext.modelId, activeSlotUniformContext.slotKey)"
              >
                全部还原
              </button>
            </div>
            <UniformControlList
              :uniforms="activeSlotUniformContext.uniforms"
              :overrides="activeSlotUniformContext.slotOverrides"
              :inherited-overrides="activeSlotUniformContext.refOverrides"
              :assets="mergedAssetsForRef(activeSlotUniformContext.refId)"
              override-badge-label="槽位覆盖"
              compact
              @update-value="
                (uid, val) =>
                  emit(
                    'set-slot-uniform',
                    activeSlotUniformContext!.modelId,
                    activeSlotUniformContext!.slotKey,
                    uid,
                    { value: val },
                    `slot-u:${activeSlotUniformContext!.modelId}:${activeSlotUniformContext!.slotKey}:${uid}`,
                  )
              "
              @update-texture-meta="
                (uid, patch) =>
                  emit(
                    'set-slot-uniform',
                    activeSlotUniformContext!.modelId,
                    activeSlotUniformContext!.slotKey,
                    uid,
                    patch,
                  )
              "
              @upload-asset="
                (uid, rec) =>
                  emit(
                    'upload-scene-uniform-asset',
                    {
                      scope: 'slot',
                      modelId: activeSlotUniformContext!.modelId,
                      slotKey: activeSlotUniformContext!.slotKey,
                      uniformId: uid,
                    },
                    rec,
                  )
              "
              @reset-one="
                uid =>
                  emit('reset-slot-uniform', activeSlotUniformContext!.modelId, activeSlotUniformContext!.slotKey, uid)
              "
              @finish="emit('finish-edit')"
            />
          </div>
        </template>

        <!-- 模型 Transform 与归一化 -->
        <template v-else-if="selectedModel">
          <div v-if="selectedModelClips.length > 0" class="prop-block anim-inspector-card">
            <div class="anim-card-head">
              <label class="prop-label">内置动画</label>
              <span class="anim-count-tag">{{ selectedModelClips.length }} 段</span>
            </div>
            <StudioSelect
              :model-value="String(selectedModelAnimState.clipIndex)"
              :options="selectedModelClipOptions"
              :searchable="selectedModelClips.length > 8"
              search-placeholder="搜索动画片段…"
              aria-label="选择模型动画片段"
              @change="onModelClipChange"
            />
            <div class="anim-controls-row">
              <button
                type="button"
                class="anim-ctrl-btn is-play"
                :class="{ 'is-active': selectedModelAnimState.clipIndex >= 0 && selectedModelAnimState.playing }"
                @click="onToggleSelectedModelPlay"
              >
                <Icon
                  :name="selectedModelAnimState.clipIndex >= 0 && selectedModelAnimState.playing ? 'pause' : 'play'"
                  :size="11"
                />
                <span>
                  {{ selectedModelAnimState.clipIndex >= 0 && selectedModelAnimState.playing ? '暂停' : '播放' }}
                </span>
              </button>
              <button
                v-tip="'回到首帧'"
                type="button"
                class="anim-ctrl-icon"
                :disabled="selectedModelAnimState.clipIndex < 0"
                aria-label="回到首帧"
                @click="emit('restart-model-animation', selectedModel.id)"
              >
                <Icon name="rewind" :size="11.5" />
              </button>
              <button
                v-tip="selectedModelAnimState.loop ? '循环播放' : '单次播放'"
                type="button"
                class="anim-ctrl-btn"
                :class="{ 'is-active': selectedModelAnimState.loop }"
                :disabled="selectedModelAnimState.clipIndex < 0"
                @click="emit('update-model-animation', selectedModel.id, { loop: !selectedModelAnimState.loop })"
              >
                <Icon name="repeat" :size="11" />
                <span>{{ selectedModelAnimState.loop ? '循环' : '单次' }}</span>
              </button>
              <StudioSelect
                class="anim-speed-select"
                size="xs"
                mono
                align="right"
                :model-value="selectedModelSpeedValue"
                :options="animSpeedOptions"
                :disabled="selectedModelAnimState.clipIndex < 0"
                aria-label="动画倍速"
                :menu-min-width="74"
                @change="onModelSpeedChange"
              />
            </div>
          </div>

          <div class="prop-block">
            <label class="prop-label">位置 (Position)</label>
            <div class="vec3-inputs">
              <label><span>X</span><input type="number" step="0.1" :value="selectedModel.transform.position[0]" @input="updatePos(0, ($event.target as HTMLInputElement).value)" /></label>
              <label><span>Y</span><input type="number" step="0.1" :value="selectedModel.transform.position[1]" @input="updatePos(1, ($event.target as HTMLInputElement).value)" /></label>
              <label><span>Z</span><input type="number" step="0.1" :value="selectedModel.transform.position[2]" @input="updatePos(2, ($event.target as HTMLInputElement).value)" /></label>
            </div>
          </div>

          <div class="prop-block">
            <label class="prop-label">旋转角度 (°)</label>
            <div class="vec3-inputs">
              <label><span>X</span><input type="number" step="5" :value="radToDeg(selectedModel.transform.rotation[0])" @input="updateRotDeg(0, ($event.target as HTMLInputElement).value)" /></label>
              <label><span>Y</span><input type="number" step="5" :value="radToDeg(selectedModel.transform.rotation[1])" @input="updateRotDeg(1, ($event.target as HTMLInputElement).value)" /></label>
              <label><span>Z</span><input type="number" step="5" :value="radToDeg(selectedModel.transform.rotation[2])" @input="updateRotDeg(2, ($event.target as HTMLInputElement).value)" /></label>
            </div>
          </div>

          <div class="prop-block">
            <label class="prop-label">统一缩放 (Scale)</label>
            <input
              type="number"
              step="0.1"
              min="0.01"
              class="scalar-input"
              :value="selectedModel.transform.scale"
              @input="updateScale(($event.target as HTMLInputElement).value)"
            />
          </div>

          <label class="toggle-row">
            <input
              type="checkbox"
              :checked="selectedModel.normalize"
              @change="emit('set-normalize', selectedModel.id, ($event.target as HTMLInputElement).checked)"
            />
            <span>尺寸归一化（居中并缩放包围球半径为 1）</span>
          </label>

          <label class="toggle-row">
            <input
              type="checkbox"
              :checked="selectedModel.visible"
              @change="emit('toggle-visible', selectedModel.id)"
            />
            <span>在场景中可见</span>
          </label>
        </template>

        <!-- 无选中时：场景概览 -->
        <template v-else>
          <dl class="scene-summary">
            <div><dt>模型数量</dt><dd>{{ scene.models.length }}</dd></div>
            <div><dt>引用着色器</dt><dd>{{ scene.shaderRefs.length }}</dd></div>
            <div><dt>诊断提示</dt><dd>{{ diagnostics.length }}</dd></div>
          </dl>
          <p class="scene-tip">
            单击视窗部件选中，双击部件跳转编辑所用着色器；按 <kbd>F</kbd> 对准选中部件，<kbd>Home</kbd> 复位视角。
          </p>
        </template>

        <!-- 诊断信息区 -->
        <div v-if="relevantDiagnostics.length > 0" class="diag-box">
          <h4>
            <Icon name="warning" :size="12" />
            <span>诊断信息 ({{ relevantDiagnostics.length }})</span>
          </h4>
          <ul>
            <li v-for="(diag, idx) in relevantDiagnostics" :key="`${diag.code}-${idx}`">
              {{ diag.message }}
            </li>
          </ul>
        </div>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.scene-inspector {
  display: flex;
  flex-direction: column;
  width: 320px;
  flex: none;
  min-height: 0;
  background: #0a0f18;
  border-left: 1px solid var(--border);
}
.refs-section {
  flex: 1 1 52%;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--border);
}
.assign-section {
  flex: 1 1 48%;
  min-height: 160px;
  display: flex;
  flex-direction: column;
}
.sec-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border);
  background: #0c121e;
}
.sec-head h3 {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 620;
  color: var(--text-1);
}
.sec-head h3 small {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.12);
  font: 10px var(--mono);
  color: var(--text-2);
}
.sec-head-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.add-ref-select {
  width: 112px;
}
.mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
}
.mini-btn:hover {
  background: var(--raised);
  color: var(--text-1);
}
.refs-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.refs-empty {
  margin: 0;
  padding: 16px 12px;
  border: 1px dashed var(--border);
  border-radius: 7px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
}
.ref-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 4px 6px 4px 7px;
  border-radius: 6px;
  border: 1px solid rgba(148, 174, 214, 0.12);
  background: rgba(15, 22, 36, 0.62);
  cursor: grab;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease;
}
.ref-card:hover {
  border-color: var(--border-strong);
  background: rgba(20, 30, 48, 0.88);
}
.ref-card.is-dragging {
  opacity: 0.55;
  cursor: grabbing;
}
.ref-card.is-missing {
  border-color: rgba(244, 63, 94, 0.45);
  background: rgba(65, 16, 28, 0.32);
}
.ref-card-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
}
.ref-color-bar {
  width: 3px;
  height: 16px;
  border-radius: 999px;
  flex: none;
}
.ref-card-info {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
}
.ref-card-info strong {
  font-size: 11.5px;
  font-weight: 560;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ref-status-pill {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 9.5px;
  font-weight: 600;
  flex: none;
}
.ref-status-pill.is-compiling {
  background: rgba(56, 232, 255, 0.16);
  color: #7eeeff;
}
.ref-status-pill.is-missing,
.ref-status-pill.is-error {
  background: rgba(244, 63, 94, 0.2);
  color: #fda4af;
}
.ref-output-select {
  width: 54px;
  flex: none;
  opacity: 0.72;
  transition: opacity 0.12s ease;
}
.ref-card:hover .ref-output-select,
.ref-output-select:focus-within {
  opacity: 1;
}
.ref-icon-btn {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  color: var(--text-3);
  flex: none;
}
.ref-icon-btn.is-uni {
  position: relative;
}
.ref-icon-btn.is-uni:hover,
.ref-icon-btn.is-uni.active {
  color: #dcf8ff;
  background: var(--accent-bg);
}
.ref-icon-btn.is-uni.has-override::after {
  content: '';
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #38e8ff;
  box-shadow: 0 0 6px #38e8ff;
}
.ref-uniform-panel {
  margin-top: 4px;
  padding-top: 7px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: default;
}
.uni-override-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--text-2);
}
.uni-reset-all {
  height: 20px;
  padding: 0 7px;
  border-radius: 3px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 10px;
}
.uni-reset-all:hover {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
.slot-uniform-card {
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.ref-icon-btn.is-edit:hover {
  color: #dcf8ff;
  background: var(--accent-bg);
}
.ref-icon-btn.is-del:hover {
  color: #fca5a5;
  background: rgba(127, 29, 29, 0.3);
}
.ref-relink-btn {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid rgba(244, 63, 94, 0.5);
  background: rgba(244, 63, 94, 0.16);
  color: #ffe4e6;
  font-size: 10.5px;
  flex: none;
}
.assign-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.prop-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.prop-label {
  font-size: 11px;
  font-weight: 560;
  color: var(--text-2);
}
.prop-readonly {
  padding: 6px 8px;
  border-radius: 5px;
  background: #0d1422;
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-1);
}
.prop-readonly small {
  color: var(--text-3);
  font-family: var(--mono);
}
.override-segmented {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  padding: 2px;
  border-radius: 6px;
  background: #080c15;
  border: 1px solid var(--border);
}
.override-segmented button {
  height: 25px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-2);
}
.override-segmented button.active {
  background: var(--accent-bg-strong);
  color: #ecfcff;
  font-weight: 600;
}
.override-segmented button:disabled {
  opacity: 0.35;
}
.effective-note {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-2);
}
.effective-note strong {
  color: var(--text-1);
}
.anim-inspector-card {
  padding: 8px 9px;
  border-radius: 7px;
  background: rgba(15, 23, 38, 0.72);
  border: 1px solid rgba(56, 232, 255, 0.18);
  gap: 7px;
}
.anim-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.anim-count-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(56, 232, 255, 0.12);
  color: #a5f3fc;
  font: 10px var(--mono);
}
.anim-controls-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.anim-ctrl-btn {
  height: 24px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
  flex: none;
}
.anim-ctrl-btn.is-play {
  flex: 1;
  justify-content: center;
}
.anim-ctrl-btn:hover:enabled,
.anim-ctrl-icon:hover:enabled {
  background: var(--raised);
  color: var(--text-1);
}
.anim-ctrl-btn:disabled,
.anim-ctrl-icon:disabled {
  opacity: 0.35;
}
.anim-ctrl-btn.is-active {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: #dff8ff;
}
.anim-ctrl-icon {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  flex: none;
}
.anim-speed-select {
  width: 58px;
  flex: none;
}
.vec3-inputs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.vec3-inputs label {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  height: 28px;
  border-radius: 5px;
  background: #0d1422;
  border: 1px solid var(--border);
}
.vec3-inputs span {
  font: 600 10px var(--mono);
  color: var(--text-3);
}
.vec3-inputs input,
.scalar-input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font: 11.5px var(--mono);
}
.scalar-input {
  height: 28px;
  padding: 0 8px;
  box-sizing: border-box;
  border-radius: 5px;
  background: #0d1422;
  border: 1px solid var(--border);
}
.toggle-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-2);
  cursor: pointer;
}
.scene-summary {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.scene-summary div {
  padding: 8px;
  border-radius: 6px;
  background: #0d1422;
  border: 1px solid var(--border);
  text-align: center;
}
.scene-summary dt {
  font-size: 10px;
  color: var(--text-3);
}
.scene-summary dd {
  margin: 3px 0 0;
  font: 650 15px var(--mono);
  color: var(--text-1);
}
.scene-tip {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-3);
}
.scene-tip kbd {
  padding: 1px 4px;
  border-radius: 3px;
  background: #080c15;
  border: 1px solid var(--border);
  font: 600 10px var(--mono);
  color: var(--text-1);
}
.diag-box {
  padding: 9px 10px;
  border-radius: 7px;
  background: rgba(120, 72, 14, 0.2);
  border: 1px solid rgba(245, 158, 11, 0.36);
}
.diag-box h4 {
  margin: 0 0 6px;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: #fde68a;
}
.diag-box ul {
  margin: 0;
  padding-left: 16px;
  display: grid;
  gap: 4px;
  font-size: 11px;
  line-height: 1.45;
  color: #fef3c7;
}
</style>
