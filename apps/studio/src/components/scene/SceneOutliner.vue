<script setup lang="ts">
/**
 * 场景视图左侧大纲树（模型 → 材质槽 → 网格三级结构）。
 * 展示每行当前分配的着色器色块与名称、网格「覆盖」标记、诊断警告黄点，
 * 并支持从右侧拖拽着色器卡片直接分配到材质槽或单个网格。
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  meshOverrideKey,
  resolveModelAnimationState,
  slotAssignmentKey,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneModelAnimationClipInfo,
  type SceneModelEntry,
  type SceneSelection,
  type SceneShaderDragTarget,
} from '../../gpu'
import type { ProjectSummary } from '../../editor/document/ProjectStore'
import Icon from '../common/Icon.vue'
import { SHADER_REF_DRAG_MIME } from './SceneViewportCanvas.vue'

const props = defineProps<{
  scene: SceneDocument
  selection: SceneSelection
  shaderProjectById: ReadonlyMap<string, ProjectSummary>
  diagnostics: readonly SceneDiagnostic[]
  modelAnimations: Readonly<Record<string, readonly SceneModelAnimationClipInfo[]>>
  canUndo: boolean
  canRedo: boolean
}>()

const emit = defineEmits<{
  select: [selection: SceneSelection]
  'rename-scene': [name: string]
  undo: []
  redo: []
  'import-model': []
  'import-zip': []
  'export-zip': []
  screenshot: []
  'toggle-visible': [modelId: string]
  'toggle-model-play': [modelId: string]
  'remove-model': [modelId: string]
  'assign-slot': [modelId: string, slotKey: string, refId: string]
  'override-mesh': [modelId: string, meshPath: string, refId: string]
  'drag-preview': [target: SceneShaderDragTarget | null]
}>()

const foldedModels = ref<Set<string>>(new Set())
const foldedSlots = ref<Set<string>>(new Set())
const dragOverKey = ref('')
const editingTitle = ref(false)
const titleDraft = ref('')

const refById = computed(() => new Map(props.scene.shaderRefs.map(r => [r.refId, r])))

const modelDiagnostics = computed(() => {
  const map = new Map<string, number>()
  for (const d of props.diagnostics) {
    map.set(d.modelId, (map.get(d.modelId) ?? 0) + 1)
  }
  return map
})

const meshDiagnostics = computed(() => {
  const map = new Map<string, number>()
  for (const d of props.diagnostics) {
    if (d.meshPath) {
      const k = `${d.modelId}::${d.meshPath}`
      map.set(k, (map.get(k) ?? 0) + 1)
    }
  }
  return map
})

function shaderDisplayForRef(refId: string | undefined): { name: string; color: string; missing: boolean } | null {
  if (!refId || refId === 'clay') return null
  const r = refById.value.get(refId)
  if (!r) return { name: '缺失引用', color: '#f43f5e', missing: true }
  const proj = props.shaderProjectById.get(r.projectId)
  return {
    name: proj ? proj.name : '缺失项目',
    color: r.labelColor,
    missing: !proj,
  }
}

function meshesInSlot(model: SceneModelEntry, slotKey: string) {
  return model.meshes.filter(m => m.slotKey === slotKey)
}

function modelAnimBadge(model: SceneModelEntry): { playing: boolean; count: number; tip: string } | null {
  const clips = props.modelAnimations[model.id]
  if (!clips || clips.length === 0) return null
  const st = resolveModelAnimationState(model.animation)
  const activeIdx = st.clipIndex >= clips.length ? 0 : st.clipIndex
  const playing = model.visible && activeIdx >= 0 && st.playing
  const clipLabel = activeIdx >= 0 ? (clips[activeIdx]?.name ?? `动画 ${activeIdx + 1}`) : '绑定姿势（静止）'
  return {
    playing,
    count: clips.length,
    tip: `内置 ${clips.length} 段动画 · 当前：${clipLabel}（点击${playing ? '暂停' : '播放'}）`,
  }
}

function toggleFoldModel(modelId: string): void {
  const next = new Set(foldedModels.value)
  if (next.has(modelId)) next.delete(modelId)
  else next.add(modelId)
  foldedModels.value = next
}

function toggleFoldSlot(modelId: string, slotKey: string): void {
  const k = `${modelId}::${slotKey}`
  const next = new Set(foldedSlots.value)
  if (next.has(k)) next.delete(k)
  else next.add(k)
  foldedSlots.value = next
}

function startRename(): void {
  titleDraft.value = props.scene.name
  editingTitle.value = true
}

function commitRename(): void {
  if (!editingTitle.value) return
  editingTitle.value = false
  if (titleDraft.value.trim()) emit('rename-scene', titleDraft.value.trim())
}

function clearDragOver(): void {
  if (!dragOverKey.value) return
  dragOverKey.value = ''
  emit('drag-preview', null)
}

function onSlotDragOver(event: DragEvent, modelId: string, slotKey: string): void {
  if (!event.dataTransfer?.types.includes(SHADER_REF_DRAG_MIME)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'link'
  const key = `slot:${modelId}:${slotKey}`
  if (dragOverKey.value !== key) {
    dragOverKey.value = key
    emit('drag-preview', { kind: 'slot', modelId, slotKey })
  }
}

function onMeshDragOver(event: DragEvent, modelId: string, meshPath: string, slotKey: string): void {
  if (!event.dataTransfer?.types.includes(SHADER_REF_DRAG_MIME)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'link'
  const key = `mesh:${modelId}:${meshPath}`
  if (dragOverKey.value !== key) {
    dragOverKey.value = key
    emit('drag-preview', { kind: 'mesh', modelId, meshPath, slotKey })
  }
}

function onRowDragLeave(event: DragEvent, key: string): void {
  const row = event.currentTarget
  if (row instanceof HTMLElement && event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) {
    return
  }
  if (dragOverKey.value === key) {
    clearDragOver()
  }
}

function onSlotDrop(event: DragEvent, modelId: string, slotKey: string): void {
  clearDragOver()
  const refId = event.dataTransfer?.getData(SHADER_REF_DRAG_MIME)
  if (!refId) return
  event.preventDefault()
  emit('assign-slot', modelId, slotKey, refId)
}

function onMeshDrop(event: DragEvent, modelId: string, meshPath: string): void {
  clearDragOver()
  const refId = event.dataTransfer?.getData(SHADER_REF_DRAG_MIME)
  if (!refId) return
  event.preventDefault()
  emit('override-mesh', modelId, meshPath, refId)
}

onMounted(() => {
  window.addEventListener('dragend', clearDragOver)
})

onBeforeUnmount(() => {
  window.removeEventListener('dragend', clearDragOver)
  clearDragOver()
})
</script>

<template>
  <aside class="scene-outliner" aria-label="场景大纲">
    <header class="outliner-head">
      <div class="outliner-title-row">
        <Icon name="scene" :size="15" class="scene-accent-icon" />
        <input
          v-if="editingTitle"
          v-model="titleDraft"
          class="scene-title-input"
          maxlength="60"
          @keydown.enter.prevent="commitRename"
          @keydown.escape.prevent="editingTitle = false"
          @blur="commitRename"
        />
        <button v-else v-tip="'双击或点击重命名场景'" type="button" class="scene-title-btn" @click="startRename">
          <strong>{{ scene.name }}</strong>
          <Icon name="edit" :size="11" />
        </button>
      </div>

      <div class="outliner-tools">
        <button v-tip="'撤销场景修改 (Ctrl+Z)'" type="button" class="mini-btn" :disabled="!canUndo" @click="emit('undo')">
          <Icon name="undo" :size="13" />
        </button>
        <button v-tip="'重做场景修改 (Ctrl+Shift+Z)'" type="button" class="mini-btn" :disabled="!canRedo" @click="emit('redo')">
          <Icon name="redo" :size="13" />
        </button>
        <span class="tool-sep" />
        <button v-tip="'导入 .glb / 自包含 .gltf 3D 模型'" type="button" class="mini-btn is-accent" @click="emit('import-model')">
          <Icon name="upload" :size="13" />
          <span>模型</span>
        </button>
        <button v-tip="'导入 .starry-scene.zip 场景归档'" type="button" class="mini-btn" @click="emit('import-zip')">
          <Icon name="import" :size="13" />
        </button>
        <button v-tip="'打包导出 .starry-scene.zip（含模型与着色器）'" type="button" class="mini-btn" @click="emit('export-zip')">
          <Icon name="export" :size="13" />
        </button>
        <button v-tip="'导出当前视窗高清 PNG 截图'" type="button" class="mini-btn" @click="emit('screenshot')">
          <Icon name="image" :size="13" />
        </button>
      </div>
    </header>

    <div class="outliner-body">
      <div v-if="scene.models.length === 0" class="outliner-empty">
        <Icon name="box" :size="22" />
        <p>场景中还没有模型</p>
        <small>点击上方「模型」或将 <code>.glb</code> 拖入视窗即可开始分配着色器</small>
      </div>

      <div v-for="model in scene.models" :key="model.id" class="model-block">
        <!-- 1. 模型行 -->
        <div
          class="tree-row level-model"
          :class="{
            selected: selection?.kind === 'model' && selection.modelId === model.id,
            hidden: !model.visible,
          }"
          @click="emit('select', { kind: 'model', modelId: model.id })"
        >
          <button type="button" class="fold-btn" @click.stop="toggleFoldModel(model.id)">
            <Icon name="chevron" :size="11" :class="{ folded: foldedModels.has(model.id) }" />
          </button>
          <Icon name="box" :size="13" class="row-icon" />
          <span class="row-name">{{ model.name }}</span>
          <span
            v-if="(model.textures?.length ?? 0) > 0"
            v-tip="`已保留 ${model.textures?.length ?? 0} 张模型内置贴图，可供着色器引用`"
            class="tex-badge-pill"
          >
            <Icon name="imageTexture" :size="9" />
            <span>{{ model.textures?.length }}</span>
          </span>
          <button
            v-if="modelAnimBadge(model)"
            v-tip="modelAnimBadge(model)?.tip"
            type="button"
            class="anim-badge-btn"
            :class="{ 'is-playing': modelAnimBadge(model)?.playing }"
            @click.stop="emit('toggle-model-play', model.id)"
          >
            <Icon :name="modelAnimBadge(model)?.playing ? 'pause' : 'play'" :size="8.5" />
            <span>{{ modelAnimBadge(model)?.count }}</span>
          </button>
          <span
            v-if="(modelDiagnostics.get(model.id) ?? 0) > 0"
            v-tip="`${modelDiagnostics.get(model.id)} 条几何或属性诊断提示`"
            class="warn-dot"
          />
          <button
            v-tip="model.visible ? '隐藏模型' : '显示模型'"
            type="button"
            class="row-icon-btn"
            @click.stop="emit('toggle-visible', model.id)"
          >
            <Icon :name="model.visible ? 'eye' : 'eye-off'" :size="12" />
          </button>
          <button
            v-tip="'从场景移除模型'"
            type="button"
            class="row-icon-btn is-danger"
            @click.stop="emit('remove-model', model.id)"
          >
            <Icon name="trash" :size="12" />
          </button>
        </div>

        <!-- 2. 材质槽列表 -->
        <template v-if="!foldedModels.has(model.id)">
          <div v-for="slot in model.slots" :key="slot.key" class="slot-block">
            <div
              class="tree-row level-slot"
              :class="{
                selected: selection?.kind === 'slot' && selection.modelId === model.id && selection.slotKey === slot.key,
                'drop-target': dragOverKey === `slot:${model.id}:${slot.key}`,
              }"
              @click="emit('select', { kind: 'slot', modelId: model.id, slotKey: slot.key })"
              @dragover="onSlotDragOver($event, model.id, slot.key)"
              @dragleave="onRowDragLeave($event, `slot:${model.id}:${slot.key}`)"
              @drop="onSlotDrop($event, model.id, slot.key)"
            >
              <button type="button" class="fold-btn" @click.stop="toggleFoldSlot(model.id, slot.key)">
                <Icon name="chevron" :size="10" :class="{ folded: foldedSlots.has(`${model.id}::${slot.key}`) }" />
              </button>
              <Icon name="layers" :size="12" class="row-icon" />
              <span class="row-name">{{ slot.name }}</span>
              <span
                v-if="shaderDisplayForRef(scene.slotAssignments[slotAssignmentKey(model.id, slot.key)])"
                class="assign-chip"
                :class="{ missing: shaderDisplayForRef(scene.slotAssignments[slotAssignmentKey(model.id, slot.key)])?.missing }"
              >
                <i
                  class="swatch-dot"
                  :style="{
                    background: shaderDisplayForRef(scene.slotAssignments[slotAssignmentKey(model.id, slot.key)])?.color,
                  }"
                />
                <span>{{ shaderDisplayForRef(scene.slotAssignments[slotAssignmentKey(model.id, slot.key)])?.name }}</span>
              </span>
              <span v-else class="assign-chip is-clay">灰模</span>
            </div>

            <!-- 3. 该材质槽下的网格列表 -->
            <template v-if="!foldedSlots.has(`${model.id}::${slot.key}`)">
              <div
                v-for="mesh in meshesInSlot(model, slot.key)"
                :key="mesh.path"
                class="tree-row level-mesh"
                :class="{
                  selected: selection?.kind === 'mesh' && selection.modelId === model.id && selection.meshPath === mesh.path,
                  'drop-target': dragOverKey === `mesh:${model.id}:${mesh.path}`,
                }"
                @click="emit('select', { kind: 'mesh', modelId: model.id, meshPath: mesh.path, slotKey: slot.key })"
                @dragover="onMeshDragOver($event, model.id, mesh.path, slot.key)"
                @dragleave="onRowDragLeave($event, `mesh:${model.id}:${mesh.path}`)"
                @drop="onMeshDrop($event, model.id, mesh.path)"
              >
                <span class="mesh-dot" aria-hidden="true" />
                <span class="row-name">{{ mesh.name }}</span>
                <span
                  v-if="(meshDiagnostics.get(`${model.id}::${mesh.path}`) ?? 0) > 0"
                  v-tip="'该网格存在 UV 或自定义属性诊断警告'"
                  class="warn-dot"
                />
                <span
                  v-if="scene.meshOverrides[meshOverrideKey(model.id, mesh.path)] === 'clay'"
                  class="override-badge is-clay"
                >
                  覆盖·灰模
                </span>
                <span
                  v-else-if="scene.meshOverrides[meshOverrideKey(model.id, mesh.path)]"
                  class="override-badge"
                >
                  <i
                    class="swatch-dot"
                    :style="{
                      background: shaderDisplayForRef(scene.meshOverrides[meshOverrideKey(model.id, mesh.path)])?.color ?? '#38e8ff',
                    }"
                  />
                  覆盖
                </span>
              </div>
            </template>
          </div>
        </template>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.scene-outliner {
  display: flex;
  flex-direction: column;
  width: 288px;
  flex: none;
  min-height: 0;
  background: #0a0f18;
  border-right: 1px solid var(--border);
}
.outliner-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: #0c121e;
}
.outliner-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.scene-accent-icon {
  color: #34d399;
  flex: none;
}
.scene-title-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  text-align: left;
  padding: 2px 5px;
  border-radius: 4px;
  color: var(--text-1);
}
.scene-title-btn strong {
  font-size: 13px;
  font-weight: 620;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-title-btn:hover {
  background: var(--surface);
}
.scene-title-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--accent-border);
  background: #080c15;
  color: #fff;
  font-size: 12.5px;
  outline: none;
}
.outliner-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}
.mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
}
.mini-btn:hover:enabled {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
.mini-btn:disabled {
  opacity: 0.35;
}
.mini-btn.is-accent {
  border-color: rgba(52, 211, 153, 0.38);
  background: rgba(16, 42, 36, 0.6);
  color: #bbf7d0;
  font-weight: 560;
}
.mini-btn.is-accent:hover {
  border-color: rgba(52, 211, 153, 0.72);
  color: #ecfdf5;
}
.tool-sep {
  width: 1px;
  height: 16px;
  background: var(--border);
  margin: 0 2px;
}
.outliner-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.outliner-empty {
  padding: 36px 16px;
  text-align: center;
  color: var(--text-3);
  border: 1px dashed var(--border);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.outliner-empty p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-2);
}
.outliner-empty small {
  font-size: 11px;
  line-height: 1.5;
}
.tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 2px 6px;
  border-radius: 5px;
  cursor: pointer;
  border: 1px solid transparent;
  color: var(--text-2);
  font-size: 11.5px;
  user-select: none;
}
.tree-row:hover {
  background: rgba(148, 174, 214, 0.08);
  color: var(--text-1);
}
.tree-row.selected {
  background: rgba(56, 232, 255, 0.12);
  border-color: rgba(56, 232, 255, 0.36);
  color: #ecfcff;
}
.tree-row.drop-target {
  background: rgba(52, 211, 153, 0.16);
  border-color: rgba(52, 211, 153, 0.65);
}
.tree-row.hidden {
  opacity: 0.48;
}
.level-model {
  font-weight: 600;
  color: var(--text-1);
}
.level-slot {
  padding-left: 16px;
}
.level-mesh {
  padding-left: 34px;
  font-size: 11px;
}
.fold-btn {
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  color: var(--text-3);
  flex: none;
}
.fold-btn :deep(svg.folded) {
  transform: rotate(-90deg);
}
.row-icon {
  color: var(--text-3);
  flex: none;
}
.mesh-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--text-3);
  flex: none;
}
.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.warn-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f59e0b;
  box-shadow: 0 0 6px rgba(245, 158, 11, 0.75);
  flex: none;
}
.tex-badge-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 17px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid rgba(56, 232, 255, 0.28);
  background: rgba(56, 232, 255, 0.09);
  color: #9beeff;
  font: 10px var(--mono);
  flex: none;
}
.anim-badge-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 17px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid rgba(148, 174, 214, 0.24);
  background: rgba(148, 174, 214, 0.08);
  color: var(--text-3);
  font: 10px var(--mono);
  flex: none;
}
.anim-badge-btn:hover {
  border-color: var(--accent-border);
  color: var(--text-1);
}
.anim-badge-btn.is-playing {
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(16, 42, 36, 0.65);
  color: #6ee7b7;
}
.row-icon-btn {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--text-3);
  flex: none;
}
.row-icon-btn:hover {
  background: var(--surface);
  color: var(--text-1);
}
.row-icon-btn.is-danger:hover {
  color: #fca5a5;
}
.assign-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 102px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.1);
  border: 1px solid rgba(148, 174, 214, 0.18);
  font-size: 10px;
  color: var(--text-1);
  flex: none;
}
.assign-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.assign-chip.is-clay {
  color: var(--text-3);
  background: rgba(100, 116, 139, 0.14);
}
.assign-chip.missing {
  border-color: rgba(244, 63, 94, 0.45);
  color: #fda4af;
}
.swatch-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.override-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(56, 232, 255, 0.14);
  border: 1px solid rgba(56, 232, 255, 0.34);
  color: #bff6ff;
  font-size: 9.5px;
  font-weight: 600;
  flex: none;
}
.override-badge.is-clay {
  background: rgba(148, 163, 184, 0.18);
  border-color: rgba(148, 163, 184, 0.36);
  color: #cbd5e1;
}
</style>
