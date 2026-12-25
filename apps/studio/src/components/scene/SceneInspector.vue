<script setup lang="ts">
/**
 * 场景视图右侧栏（上部「引用的着色器」列表 + 下部「分配与属性检查器」）。
 * 支持添加/导入/重新关联着色器项目、拖拽分配手势、单网格覆盖模式切换、模型 Transform 与归一化开关，以及几何诊断展示。
 */

import { computed, ref } from 'vue'
import {
  meshOverrideKey,
  resolveMeshAssignment,
  slotAssignmentKey,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneSelection,
  type SceneShaderOutputTarget,
  type SceneTransform,
  type ShaderRuntimeStatus,
} from '../../gpu'
import type { ProjectSummary } from '../../editor/document/ProjectStore'
import Icon from '../common/Icon.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import { SHADER_REF_DRAG_MIME } from './SceneViewportCanvas.vue'

const props = defineProps<{
  scene: SceneDocument
  selection: SceneSelection
  shaderProjects: readonly ProjectSummary[]
  shaderProjectById: ReadonlyMap<string, ProjectSummary>
  runtimeStatuses: Readonly<Record<string, { status: ShaderRuntimeStatus; error: string }>>
  diagnostics: readonly SceneDiagnostic[]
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
  'update-transform': [modelId: string, patch: Partial<SceneTransform>, txKey?: string]
  'set-normalize': [modelId: string, normalize: boolean]
  'toggle-visible': [modelId: string]
  'remove-model': [modelId: string]
}>()

const relinkingRefId = ref<string | null>(null)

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
  { value: 'auto', label: '自动输出' },
  { value: 'materialOutput', label: '常规材质输出' },
  { value: 'mrtOutput', label: 'MRT Target 0' },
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

function statusMeta(refId: string, projectId: string): { label: string; cls: string } {
  if (!props.shaderProjectById.has(projectId)) {
    return { label: '缺失', cls: 'is-missing' }
  }
  const st = props.runtimeStatuses[refId]?.status
  if (st === 'compiling') return { label: '编译中', cls: 'is-compiling' }
  if (st === 'error') return { label: '错误', cls: 'is-error' }
  if (st === 'missing') return { label: '缺失', cls: 'is-missing' }
  if (st === 'ready') return { label: '就绪', cls: 'is-ready' }
  return { label: '等待', cls: 'is-idle' }
}

function onStartDragRef(event: DragEvent, refId: string): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(SHADER_REF_DRAG_MIME, refId)
  event.dataTransfer.effectAllowed = 'link'
}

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
</script>

<template>
  <aside class="scene-inspector" aria-label="场景着色器与分配检查器">
    <!-- 上部：引用的着色器列表 -->
    <section class="refs-section">
      <header class="sec-head">
        <h3>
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
          :class="{ 'is-missing': !shaderProjectById.has(refEntry.projectId) }"
          draggable="true"
          @dragstart="onStartDragRef($event, refEntry.refId)"
        >
          <div class="ref-card-top">
            <span class="ref-color-bar" :style="{ background: refEntry.labelColor }" />
            <div class="ref-card-info">
              <strong>{{ shaderProjectById.get(refEntry.projectId)?.name ?? '已删除的着色器项目' }}</strong>
              <span class="ref-status-pill" :class="statusMeta(refEntry.refId, refEntry.projectId).cls">
                {{ statusMeta(refEntry.refId, refEntry.projectId).label }}
              </span>
            </div>

            <button
              v-if="shaderProjectById.has(refEntry.projectId)"
              v-tip="'跳转到设计台实时编辑此着色器'"
              type="button"
              class="ref-edit-btn"
              @click="emit('edit-shader-ref', refEntry.refId)"
            >
              <Icon name="edit" :size="12" />
              <span>编辑</span>
            </button>
            <button
              v-else
              type="button"
              class="ref-relink-btn"
              @click="relinkingRefId = relinkingRefId === refEntry.refId ? null : refEntry.refId"
            >
              重新关联
            </button>
            <button
              v-tip="'从场景移除引用'"
              type="button"
              class="ref-del-btn"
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

          <div v-else-if="shaderProjectById.has(refEntry.projectId)" class="ref-card-bottom">
            <span class="drag-hint">拖至大纲 / 视窗分配（Alt 单网格）</span>
            <StudioSelect
              class="ref-output-select"
              :model-value="refEntry.output"
              :options="outputModeOptions"
              aria-label="输出目标选择"
              align="right"
              :menu-min-width="140"
              @change="emit('set-ref-output', refEntry.refId, $event as SceneShaderOutputTarget)"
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
        </template>

        <!-- 模型 Transform 与归一化 -->
        <template v-else-if="selectedModel">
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
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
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
  gap: 6px;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: rgba(15, 22, 36, 0.85);
  cursor: grab;
}
.ref-card:hover {
  border-color: var(--border-strong);
}
.ref-card.is-missing {
  border-color: rgba(244, 63, 94, 0.45);
  background: rgba(65, 16, 28, 0.32);
}
.ref-card-top {
  display: flex;
  align-items: center;
  gap: 7px;
}
.ref-color-bar {
  width: 4px;
  height: 24px;
  border-radius: 999px;
  flex: none;
}
.ref-card-info {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}
.ref-card-info strong {
  font-size: 12px;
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
.ref-status-pill.is-ready {
  background: rgba(46, 229, 157, 0.16);
  color: #86efac;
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
.ref-status-pill.is-idle {
  background: rgba(148, 174, 214, 0.12);
  color: var(--text-3);
}
.ref-edit-btn,
.ref-relink-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 23px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--accent-border);
  background: var(--accent-bg);
  color: #dcf8ff;
  font-size: 10.5px;
  flex: none;
}
.ref-relink-btn {
  border-color: rgba(244, 63, 94, 0.5);
  background: rgba(244, 63, 94, 0.16);
  color: #ffe4e6;
}
.ref-del-btn {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  color: var(--text-3);
  flex: none;
}
.ref-del-btn:hover {
  color: #fca5a5;
  background: rgba(127, 29, 29, 0.3);
}
.ref-card-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.drag-hint {
  font-size: 10px;
  color: var(--text-3);
}
.ref-output-select {
  width: 112px;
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
