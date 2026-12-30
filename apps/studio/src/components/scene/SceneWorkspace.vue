<script setup lang="ts">
/**
 * 顶层 3D 预览场景视图（`#scene`）。
 * 组合左侧大纲树（模型→材质槽→网格）、中间 3D 实时 WebGPU 视窗（含全局环境光/色调映射/曝光控制条与播放条）
 * 以及右侧着色器引用列表与分配检查器。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  resolveDragAffectedMeshes,
  resolveMeshAssignment,
  resolveModelAnimationState,
  type ScenePickResult,
  type SceneShaderDragTarget,
} from '../../gpu'
import { useEditorContext } from '../../editor/state/editorContext'
import EnvIntensityControl from '../common/EnvIntensityControl.vue'
import Icon from '../common/Icon.vue'
import ToneMappingControl from '../common/ToneMappingControl.vue'
import SceneAnimationBar from './SceneAnimationBar.vue'
import SceneInspector from './SceneInspector.vue'
import SceneOutliner from './SceneOutliner.vue'
import SceneViewportCanvas from './SceneViewportCanvas.vue'

const { scene, preview, shell, actions } = useEditorContext()

const modelUploadInput = ref<HTMLInputElement>()
const shaderUploadInput = ref<HTMLInputElement>()
const zipUploadInput = ref<HTMLInputElement>()
const animationBarRef = ref<InstanceType<typeof SceneAnimationBar>>()

const playing = ref(true)
const displaySeconds = ref(0)
let clockTimer = 0

const hasModelAnimations = computed(() =>
  scene.sceneDoc.value.models.some(m => (scene.renderer.modelAnimations.value[m.id]?.length ?? 0) > 0),
)

const showPlaybackFooter = computed(
  () => hasModelAnimations.value || scene.renderer.hasAnimatedShader.value,
)

/** 当前正在拖放的着色器引用与悬停目标（分别记录视窗与大纲来源，消除跨面板 dragleave 时序抖动）。 */
const activeDragRefId = ref<string | null>(null)
const viewportDragTarget = ref<SceneShaderDragTarget | null>(null)
const outlinerDragTarget = ref<SceneShaderDragTarget | null>(null)

const activeDragShaderRef = computed(() =>
  activeDragRefId.value
    ? scene.sceneDoc.value.shaderRefs.find(r => r.refId === activeDragRefId.value) ?? null
    : null,
)

const activeDragPreview = computed<SceneShaderDragTarget | null>(() => {
  const raw = viewportDragTarget.value ?? outlinerDragTarget.value
  if (!raw) return null
  return {
    ...raw,
    color: activeDragShaderRef.value?.labelColor,
  }
})

const dragPreviewHud = computed(() => {
  const target = activeDragPreview.value
  if (!target) return null
  const doc = scene.sceneDoc.value
  const model = doc.models.find(m => m.id === target.modelId)
  if (!model) return null
  const { affectedPaths, skippedOverriddenCount } = resolveDragAffectedMeshes(doc, target)
  const color = activeDragShaderRef.value?.labelColor ?? '#34d399'
  const fromViewport = viewportDragTarget.value !== null

  if (!model.visible) {
    return { color, label: `${model.name} 已隐藏`, hint: '', empty: true }
  }

  if (target.kind === 'mesh') {
    const meshName = model.meshes.find(m => m.path === target.meshPath)?.name ?? target.meshPath
    return {
      color,
      label: `单网格 · ${meshName}`,
      hint: '',
      empty: affectedPaths.length === 0,
    }
  }

  const slotName = model.slots.find(s => s.key === target.slotKey)?.name ?? target.slotKey
  if (affectedPaths.length === 0) {
    return {
      color,
      label: `${slotName} 已全覆盖`,
      hint: fromViewport ? '按 Alt 单覆盖' : '拖至具体网格',
      empty: true,
    }
  }

  const countSuffix = affectedPaths.length > 1 ? ` ×${affectedPaths.length}` : ''
  const skipPart = skippedOverriddenCount > 0 ? `跳过 ${skippedOverriddenCount}` : ''
  const altPart = fromViewport ? 'Alt 单网格' : ''
  const hint = [skipPart, altPart].filter(Boolean).join(' · ')
  return {
    color,
    label: `材质槽 · ${slotName}${countSuffix}`,
    hint,
    empty: false,
  }
})

watch(
  [activeDragPreview, activeDragRefId],
  ([target, refId]) => {
    scene.renderer.setShaderDragPreview(target, refId !== null || target !== null)
  },
  { immediate: true },
)

function handlePlay(next: boolean): void {
  playing.value = next
  scene.renderer.setPlayback(next, scene.renderer.getCurrentSeconds())
}

function handleSeek(nextSec: number): void {
  displaySeconds.value = nextSec
  scene.renderer.setSeconds(nextSec)
}

function handleToggleModelPlay(modelId: string): void {
  const model = scene.sceneDoc.value.models.find(m => m.id === modelId)
  const clips = scene.renderer.modelAnimations.value[modelId]
  if (!model || !clips || clips.length === 0) return
  const state = resolveModelAnimationState(model.animation)
  if (state.clipIndex < 0) {
    scene.updateModelAnimation(modelId, { clipIndex: 0, playing: true })
    return
  }
  const progress = scene.renderer.getModelAnimationProgress(modelId)
  if (progress?.finished) {
    scene.renderer.restartModelAnimation(modelId)
    scene.updateModelAnimation(modelId, { playing: true })
    return
  }
  scene.updateModelAnimation(modelId, { playing: !state.playing })
}

function handlePick(hit: ScenePickResult | null): void {
  if (!hit) {
    scene.selection.value = null
    return
  }
  scene.selection.value = {
    kind: 'mesh',
    modelId: hit.modelId,
    meshPath: hit.meshPath,
    slotKey: hit.slotKey,
  }
}

async function handleDblClickPick(hit: ScenePickResult | null): Promise<void> {
  if (!hit) return
  const assigned = resolveMeshAssignment(scene.sceneDoc.value, hit.modelId, hit.meshPath, hit.slotKey)
  if (assigned === 'clay') {
    shell.notify('该部件当前为内置灰模，请先分配着色器项目')
    return
  }
  await actions.editShaderFromScene(assigned)
}

function handleShaderDragStart(refId: string): void {
  activeDragRefId.value = refId
}

function handleShaderDragEnd(): void {
  activeDragRefId.value = null
  viewportDragTarget.value = null
  outlinerDragTarget.value = null
}

function handleViewportDragHover(hit: ScenePickResult | null, altKey: boolean): void {
  if (!hit) {
    viewportDragTarget.value = null
    return
  }
  outlinerDragTarget.value = null
  viewportDragTarget.value = altKey
    ? {
        kind: 'mesh',
        modelId: hit.modelId,
        meshPath: hit.meshPath,
        slotKey: hit.slotKey,
      }
    : {
        kind: 'slot',
        modelId: hit.modelId,
        slotKey: hit.slotKey,
        hoveredMeshPath: hit.meshPath,
      }
}

function handleOutlinerDragPreview(target: SceneShaderDragTarget | null): void {
  if (!target) {
    outlinerDragTarget.value = null
    return
  }
  viewportDragTarget.value = null
  outlinerDragTarget.value = target
}

function handleDropShaderOnViewport(refId: string, hit: ScenePickResult | null, altKey: boolean): void {
  handleShaderDragEnd()
  if (!hit) return
  if (altKey) {
    scene.setMeshOverride(hit.modelId, hit.meshPath, refId)
    shell.notify('已单独覆盖该网格的着色器')
  } else {
    scene.assignSlotShader(hit.modelId, hit.slotKey, refId)
    shell.notify('已将该着色器分配给目标材质槽')
  }
}

async function onModelFileSelected(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (file) await scene.importModelFile(file)
  input.value = ''
}

async function onShaderFileSelected(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (file) await scene.importShaderFileIntoScene(file)
  input.value = ''
}

async function onZipFileSelected(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (file) await scene.importSceneZip(file)
  input.value = ''
}

function onKeydown(event: KeyboardEvent): void {
  if (document.querySelector('dialog[open]')) return
  const target = event.target instanceof HTMLElement ? event.target : null
  if (target?.matches('input, textarea, select')) return

  const key = event.key.toLowerCase()
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z' || key === 'y') {
      event.preventDefault()
      if (key === 'y' || event.shiftKey) scene.redo()
      else scene.undo()
    }
    return
  }
  if (key === 'f') {
    event.preventDefault()
    scene.frameSelection('viewport')
  } else if (event.key === 'Home') {
    event.preventDefault()
    scene.resetCamera('viewport')
  } else if (event.code === 'Space' && showPlaybackFooter.value && !target?.matches('button, [role="combobox"]')) {
    event.preventDefault()
    animationBarRef.value?.togglePrimaryPlayback()
  }
}

onMounted(() => {
  void scene.ensureActiveScene()
  scene.renderer.setPlayback(playing.value, displaySeconds.value)
  clockTimer = window.setInterval(() => {
    if (scene.renderer.hasAnimatedShader.value && playing.value) {
      displaySeconds.value = scene.renderer.getCurrentSeconds()
    }
  }, 120)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('dragend', handleShaderDragEnd)
})

onBeforeUnmount(() => {
  window.clearInterval(clockTimer)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('dragend', handleShaderDragEnd)
  handleShaderDragEnd()
  scene.renderer.setShaderDragPreview(null, false)
  if (!scene.sceneContext.value) {
    scene.renderer.sleep()
  }
})
</script>

<template>
  <main class="scene-workspace">
    <SceneOutliner
      :scene="scene.sceneDoc.value"
      :selection="scene.selection.value"
      :shader-project-by-id="scene.shaderProjectById.value"
      :diagnostics="scene.renderer.diagnostics.value"
      :model-animations="scene.renderer.modelAnimations.value"
      :can-undo="scene.canUndo.value"
      :can-redo="scene.canRedo.value"
      @select="scene.selection.value = $event"
      @rename-scene="scene.renameScene"
      @undo="scene.undo"
      @redo="scene.redo"
      @import-model="modelUploadInput?.click()"
      @import-zip="zipUploadInput?.click()"
      @export-zip="scene.exportSceneZip()"
      @screenshot="scene.exportScreenshot()"
      @toggle-visible="scene.toggleModelVisible"
      @toggle-model-play="handleToggleModelPlay"
      @remove-model="scene.removeModel"
      @assign-slot="scene.assignSlotShader"
      @override-mesh="scene.setMeshOverride"
      @drag-preview="handleOutlinerDragPreview"
    />

    <section class="scene-stage-col">
      <header class="scene-stage-toolbar">
        <div class="stage-bar-left">
          <button
            v-tip="'对准选中部件 (F)'"
            type="button"
            class="stage-btn"
            @click="scene.frameSelection('viewport')"
          >
            <Icon name="expand" :size="12" />
            <span>对准 (F)</span>
          </button>
          <button
            v-tip="'重置视角 (Home)'"
            type="button"
            class="stage-btn"
            @click="scene.resetCamera('viewport')"
          >
            <Icon name="reset" :size="12" />
            <span>复位</span>
          </button>

          <span v-if="scene.renderer.isCompiling.value" class="compile-pill" role="status">
            <i class="compile-dot" aria-hidden="true" />
            编译中 {{ scene.renderer.compilingDone.value }}/{{ scene.renderer.compilingTotal.value }}
          </span>
        </div>

        <div class="stage-bar-right">
          <div class="stage-env-wrap">
            <EnvIntensityControl
              :model-value="preview.envIntensity.value"
              compact
              @update:model-value="preview.envIntensity.value = $event"
            />
          </div>
          <div class="stage-tm-wrap">
            <ToneMappingControl
              :tone-mapping="preview.toneMapping.value"
              :exposure="preview.exposure.value"
              compact
              align="right"
              @update:tone-mapping="preview.toneMapping.value = $event"
              @update:exposure="preview.exposure.value = $event"
            />
          </div>
        </div>
      </header>

      <div class="scene-stage-wrap">
        <SceneViewportCanvas
          :renderer="scene.renderer"
          surface-slot="viewport"
          accept-drops
          @camera-commit="scene.updateCameraState"
          @pick="handlePick"
          @dblclick-pick="handleDblClickPick"
          @drag-shader-hover="handleViewportDragHover"
          @drop-shader-ref="handleDropShaderOnViewport"
          @drop-model-file="scene.importModelFile"
        />

        <div
          v-if="dragPreviewHud"
          class="stage-drag-hud"
          :class="{ 'is-empty': dragPreviewHud.empty }"
          role="status"
          aria-live="polite"
        >
          <i class="drag-hud-dot" :style="{ background: dragPreviewHud.color }" aria-hidden="true" />
          <span class="drag-hud-label">{{ dragPreviewHud.label }}</span>
          <span v-if="dragPreviewHud.hint" class="drag-hud-hint">{{ dragPreviewHud.hint }}</span>
        </div>

        <div v-if="scene.sceneDoc.value.models.length === 0 && !scene.importingModel.value" class="stage-empty-overlay">
          <Icon name="scene" :size="28" />
          <h3>拖入 3D 模型（.glb / 自包含 .gltf）开始场景预览</h3>
          <p>按材质槽一键分配多个着色器项目，按住 Alt 拖放可单独覆盖单个网格；双击部件可立即跳转设计台实时编辑。</p>
          <div class="stage-empty-actions">
            <button type="button" class="primary" @click="modelUploadInput?.click()">
              <Icon name="upload" :size="14" />
              选择 3D 模型文件
            </button>
            <button type="button" @click="zipUploadInput?.click()">
              <Icon name="import" :size="14" />
              导入 .starry-scene.zip
            </button>
          </div>
        </div>

        <div v-if="scene.importingModel.value" class="stage-loading-overlay" role="status">
          <span class="loading-pill">{{ scene.importingStatusText.value || '正在处理模型…' }}</span>
        </div>

        <span v-if="scene.sceneDoc.value.models.length > 0" class="stage-hint">
          左键旋转 · 右键/Shift 平移 · 滚轮缩放 · 单击选中 · 双击编辑着色器
        </span>
      </div>

      <SceneAnimationBar
        v-if="showPlaybackFooter"
        ref="animationBarRef"
        :models="scene.sceneDoc.value.models"
        :selection="scene.selection.value"
        :model-animations="scene.renderer.modelAnimations.value"
        :renderer="scene.renderer"
        :has-animated-shader="scene.renderer.hasAnimatedShader.value"
        :shader-playing="playing"
        :shader-seconds="displaySeconds"
        @update-model-animation="scene.updateModelAnimation"
        @shader-play="handlePlay"
        @shader-seek="handleSeek"
      />
    </section>

    <SceneInspector
      :scene="scene.sceneDoc.value"
      :selection="scene.selection.value"
      :shader-projects="scene.shaderProjects.value"
      :shader-project-by-id="scene.shaderProjectById.value"
      :runtime-statuses="scene.renderer.runtimeStatuses.value"
      :shader-uniform-defs="scene.renderer.shaderUniformDefs.value"
      :shader-assets="scene.renderer.shaderAssets.value"
      :diagnostics="scene.renderer.diagnostics.value"
      :model-animations="scene.renderer.modelAnimations.value"
      @add-shader-ref="scene.addShaderRef"
      @import-shader-file="shaderUploadInput?.click()"
      @edit-shader-ref="actions.editShaderFromScene"
      @remove-shader-ref="scene.removeShaderRef"
      @relink-shader-ref="scene.relinkShaderRef"
      @set-ref-output="scene.setShaderRefOutput"
      @assign-slot="scene.assignSlotShader"
      @set-mesh-override="scene.setMeshOverride"
      @set-ref-uniform="scene.setShaderRefUniformOverride"
      @reset-ref-uniform="scene.resetShaderRefUniformOverride"
      @reset-all-ref-uniforms="scene.resetAllShaderRefUniformOverrides"
      @set-slot-uniform="scene.setSlotUniformOverride"
      @reset-slot-uniform="scene.resetSlotUniformOverride"
      @reset-all-slot-uniforms="scene.resetAllSlotUniformOverrides"
      @auto-match-slot-textures="scene.autoMatchSlotTextures"
      @upload-scene-uniform-asset="scene.uploadSceneUniformAsset"
      @finish-edit="scene.endTransaction"
      @update-transform="scene.updateModelTransform"
      @set-normalize="scene.setModelNormalize"
      @update-model-animation="scene.updateModelAnimation"
      @toggle-model-play="handleToggleModelPlay"
      @restart-model-animation="scene.renderer.restartModelAnimation"
      @toggle-visible="scene.toggleModelVisible"
      @remove-model="scene.removeModel"
      @drag-shader-start="handleShaderDragStart"
      @drag-shader-end="handleShaderDragEnd"
    />

    <input ref="modelUploadInput" hidden type="file" accept=".glb,.gltf" @change="onModelFileSelected" />
    <input ref="shaderUploadInput" hidden type="file" accept=".json,application/json" @change="onShaderFileSelected" />
    <input ref="zipUploadInput" hidden type="file" accept=".zip,application/zip" @change="onZipFileSelected" />
  </main>
</template>

<style scoped>
.scene-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: #070a10;
}
.scene-stage-col {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.scene-stage-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 7px 12px;
  background: #0b101b;
  border-bottom: 1px solid var(--border);
}
.stage-bar-left,
.stage-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.stage-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
}
.stage-btn:hover {
  background: var(--raised);
  color: var(--text-1);
}
.stage-env-wrap {
  width: 176px;
}
.stage-tm-wrap {
  width: 232px;
}
.scene-stage-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}
.stage-empty-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  text-align: center;
  color: var(--text-2);
  pointer-events: none;
}
.stage-empty-overlay h3 {
  margin: 0;
  font-size: 16px;
  color: var(--text-1);
}
.stage-empty-overlay p {
  margin: 0;
  max-width: 440px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-3);
}
.stage-empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  pointer-events: auto;
}
.stage-empty-actions button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-1);
  font-size: 12px;
}
.stage-loading-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(5, 8, 15, 0.72);
  z-index: 4;
}
.loading-pill {
  padding: 10px 18px;
  border-radius: 8px;
  background: #0e1626;
  border: 1px solid var(--accent-border);
  color: #dff8ff;
  font-size: 12.5px;
}
.stage-drag-hud {
  position: absolute;
  top: 9px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  max-width: calc(100% - 28px);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(8, 13, 23, 0.8);
  border: 1px solid rgba(148, 174, 214, 0.28);
  color: var(--text-1);
  font-size: 11px;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stage-drag-hud.is-empty {
  border-color: rgba(245, 158, 11, 0.55);
  color: #fde68a;
}
.drag-hud-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.drag-hud-label {
  font-weight: 580;
  overflow: hidden;
  text-overflow: ellipsis;
}
.drag-hud-hint {
  color: var(--text-3);
  font-size: 10px;
  flex: none;
}
.stage-hint {
  position: absolute;
  right: 12px;
  bottom: 12px;
  padding: 4px 9px;
  border-radius: 5px;
  background: rgba(8, 12, 20, 0.84);
  border: 1px solid rgba(148, 174, 214, 0.18);
  color: var(--text-2);
  font: 10.5px var(--mono);
  pointer-events: none;
}
</style>
