<script setup lang="ts">
/**
 * 材质定义面板（自定义输入与自定义几何属性管理）。
 * 管理当前材质专属的自定义输入（含实时零重编译默认值调节与二维贴图资产）以及自定义网格几何属性；
 * 引擎内置的时间、视口、相机、模型与网格几何数据统一由节点库中的具名纯输出节点直接提供。
 */

import { computed, ref } from 'vue'
import {
  defaultTextureAssetFor,
  isTextureUniformType,
  sanitizeShaderIdent,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformType,
  type MaterialUniformValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import { modelTextureRoleColor, modelTextureRoleLabel } from '../../gpu/scene/SceneTypes'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import {
  portTypes,
  uniformTypeStyle,
  WGSL_ATTRIBUTE_TYPE_SELECT_GROUPS,
  WGSL_UNIFORM_TYPE_SELECT_GROUPS,
} from '../../adapters/PortTypes'
import {
  buildSceneModelTextureGroups,
  collectSceneModelTextures,
} from '../../editor/scene/modelTextureCatalog'
import { useEditorContext } from '../../editor/state/editorContext'
import { useAssetThumbnails } from '../../editor/utils/useAssetThumbnails'
import { axisLabel, blurOnEnter } from '../../editor/utils/ui'
import { laneType, type MathType } from '../../math'
import Icon from '../common/Icon.vue'
import StudioSelect from '../common/StudioSelect.vue'
import TextureUniformEditor, { type TextureAssetPresetMeta } from '../common/TextureUniformEditor.vue'
import TypedValueEditor from '../common/TypedValueEditor.vue'

const { editor, scene, actions } = useEditorContext()

const modelTexturesDrawerOpen = ref(Boolean(scene.sceneContext.value))

const sceneModelAssetGroups = computed(() =>
  buildSceneModelTextureGroups(scene.availableSceneDoc.value, {
    focusRefId: scene.sceneContext.value?.refId,
  }),
)

const sceneModelTextures = computed(() =>
  collectSceneModelTextures(scene.availableSceneDoc.value, {
    focusRefId: scene.sceneContext.value?.refId,
  }),
)

const focusedSceneTextures = computed(() => sceneModelTextures.value.filter(t => t.isFocusedSlot))
const batchImportCandidates = computed(() =>
  focusedSceneTextures.value.length > 0 ? focusedSceneTextures.value : sceneModelTextures.value,
)

const boundTextureAssetIds = computed(
  () =>
    new Set(
      editor.materialUniforms.value
        .filter(u => u.type === 'texture2d' && typeof u.value === 'string')
        .map(u => String(u.value)),
    ),
)

const unimportedCandidateCount = computed(
  () => batchImportCandidates.value.filter(t => !boundTextureAssetIds.value.has(t.assetId)).length,
)

const visibleSceneTexIds = computed(() =>
  modelTexturesDrawerOpen.value ? sceneModelTextures.value.map(t => t.assetId) : [],
)
const sceneTexThumbs = useAssetThumbnails(visibleSceneTexIds)

const uniformRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of editor.graph.value.nodes) {
    if (n.kind === 'uniform' && typeof n.params.refId === 'string' && n.params.refId) {
      counts.set(n.params.refId, (counts.get(n.params.refId) ?? 0) + 1)
    }
  }
  return counts
})

const attributeRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of editor.graph.value.nodes) {
    if (n.kind === 'attribute' && typeof n.params.refId === 'string' && n.params.refId) {
      counts.set(n.params.refId, (counts.get(n.params.refId) ?? 0) + 1)
    }
  }
  return counts
})

function uniformDefaultTip(u: MaterialUniformDef, laneIndex?: number) {
  if (isTextureUniformType(u.type)) {
    const label = uniformTypeStyle(u.type).name
    return buildCustomPropertyTip({
      label: `${u.name} ${label}`,
      typeId: u.type,
      description: `配置${label}自定义输入「${u.name}」的默认资源、色彩空间、过滤与边缘包裹方式（所有绑定节点共享采样配置）`,
    })
  }
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(u.type) : u.type
  return buildCustomPropertyTip({
    label: axis ? `${u.name} · ${axis}` : `${u.name} 默认值`,
    typeId,
    description: axis
      ? `设置自定义输入「${u.name}」的 ${axis} 分量初始默认值（所有绑定该自定义输入的画布节点实时同步更新）`
      : `设置自定义输入「${u.name}」的初始默认值（所有绑定该自定义输入的画布节点共享同一 GPU Uniform 数据源并实时同步）`,
  })
}

function commitUniformName(def: MaterialUniformDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeShaderIdent(input.value, def.name)
  if (cleaned !== def.name) {
    editor.updateMaterialUniform(def.id, { name: cleaned })
  } else if (input.value !== def.name) {
    input.value = def.name
  }
  editor.endTransaction()
}

function changeUniformType(def: MaterialUniformDef, nextType: string): void {
  editor.updateMaterialUniform(def.id, { type: nextType as MaterialUniformType })
  editor.endTransaction()
}

function editUniformValue(def: MaterialUniformDef, next: MaterialUniformValue): void {
  editor.updateMaterialUniform(def.id, { value: next })
}

function selectUniformTextureAsset(
  def: MaterialUniformDef,
  assetId: string,
  presetMeta?: TextureAssetPresetMeta,
): void {
  actions.selectUniformAsset(def.id, assetId, presetMeta)
}

function editUniformTextureMeta(
  def: MaterialUniformDef,
  patch: { colorSpace?: TextureColorSpace; wrap?: TextureWrapMode; filter?: TextureFilterMode },
): void {
  editor.updateMaterialUniform(def.id, patch)
  editor.endTransaction()
}

function commitAttributeName(def: MaterialAttributeDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeShaderIdent(input.value, def.name)
  if (cleaned !== def.name) {
    editor.updateMaterialAttribute(def.id, { name: cleaned })
  } else if (input.value !== def.name) {
    input.value = def.name
  }
  editor.endTransaction()
}

function changeAttributeType(def: MaterialAttributeDef, nextType: string): void {
  editor.updateMaterialAttribute(def.id, { type: nextType as MathType })
  editor.endTransaction()
}
</script>

<template>
  <section class="properties material-defs-panel">
    <p class="schema-intro">
      在此管理当前材质的 <code>自定义输入</code> 与 <code>自定义几何属性</code>。时间、视口、相机、模型与网格几何等内置数据请直接从节点库添加对应的具名节点。
    </p>

    <!-- 1. 自定义输入管理区 -->
    <div class="def-block">
      <div class="def-block-head">
        <div class="def-block-title">
          <Icon name="uniform" :size="14" />
          <strong>自定义输入</strong>
          <span class="def-count">{{ editor.materialUniforms.value.length }} 项</span>
        </div>
        <div class="def-head-actions">
          <button
            v-tip="'新建二维贴图自定义输入'"
            type="button"
            class="def-add-btn is-tex"
            @click="editor.addMaterialUniform({ type: 'texture2d' })"
          >
            <Icon name="imageTexture" :size="12" />
            贴图
          </button>
          <button
            v-tip="'新建数值 / 向量 / 矩阵自定义输入'"
            type="button"
            class="def-add-btn"
            @click="editor.addMaterialUniform()"
          >
            <Icon name="plus" :size="12" />
            新建
          </button>
        </div>
      </div>

      <!-- 场景模型保留贴图快捷引入栏（仅在活动场景存在已提取模型贴图时展示） -->
      <div v-if="sceneModelTextures.length > 0" class="scene-tex-shelf">
        <div class="scene-tex-shelf-head">
          <button
            type="button"
            class="scene-tex-toggle"
            :aria-expanded="modelTexturesDrawerOpen"
            @click="modelTexturesDrawerOpen = !modelTexturesDrawerOpen"
          >
            <Icon name="chevron" :size="11" class="shelf-caret" :class="{ folded: !modelTexturesDrawerOpen }" />
            <Icon name="scene" :size="12" class="shelf-icon" />
            <span>场景模型贴图</span>
            <small>{{ sceneModelTextures.length }}</small>
          </button>
          <button
            v-if="unimportedCandidateCount > 0"
            v-tip="focusedSceneTextures.length > 0 ? '将关联材质槽的全部内置贴图一键引入为自定义输入' : '将场景模型的内置贴图一键引入为自定义输入'"
            type="button"
            class="scene-tex-batch-btn"
            @click="actions.importSceneTexturesBatch(batchImportCandidates)"
          >
            <Icon name="sparkles" :size="10.5" />
            <span>{{ focusedSceneTextures.length > 0 ? '引入槽位贴图' : '全部引入' }}</span>
          </button>
        </div>

        <div v-if="modelTexturesDrawerOpen" class="scene-tex-shelf-list">
          <div
            v-for="item in sceneModelTextures"
            :key="item.assetId"
            class="scene-tex-item"
            :class="{ 'is-focused': item.isFocusedSlot }"
          >
            <div class="scene-tex-thumb">
              <img v-if="sceneTexThumbs[item.assetId]" :src="sceneTexThumbs[item.assetId]" :alt="item.name" />
              <Icon v-else name="imageTexture" :size="13" />
            </div>
            <div class="scene-tex-info">
              <strong :title="item.name">{{ item.name }}</strong>
              <div class="scene-tex-meta">
                <span
                  v-for="role in item.roles"
                  :key="role"
                  class="scene-role-tag"
                  :style="{ '--role-color': modelTextureRoleColor(role) }"
                >
                  {{ modelTextureRoleLabel(role) }}
                </span>
                <span v-if="item.width && item.height" class="scene-dim-tag">{{ item.width }}×{{ item.height }}</span>
                <span class="scene-dim-tag">{{ item.colorSpace === 'linear' ? 'Linear' : 'sRGB' }}</span>
              </div>
            </div>
            <span v-if="boundTextureAssetIds.has(item.assetId)" class="scene-bound-pill">已引用</span>
            <button
              v-tip="`引入为自定义输入 ${item.suggestedUniformName}`"
              type="button"
              class="scene-tex-add-btn"
              :aria-label="`引入模型贴图 ${item.name}`"
              @click="actions.importSceneTextureAsUniform(item)"
            >
              <Icon name="plus" :size="11.5" />
            </button>
          </div>
        </div>
      </div>

      <div v-if="editor.materialUniforms.value.length > 0" class="def-card-list">
        <div v-for="u in editor.materialUniforms.value" :key="u.id" class="def-card">
          <div class="def-card-top">
            <span
              v-tip="{
                text: uniformTypeStyle(u.type).name,
                badge: uniformTypeStyle(u.type).shader,
                accent: uniformTypeStyle(u.type).color,
              }"
              class="type-dot"
              :style="{ background: uniformTypeStyle(u.type).color }"
            />
            <input
              v-tip="{ text: '自定义输入标识符名称', code: 'uniforms.<name>', description: '用于 WGSL / TSL 导出的全局统一参数名', placement: 'left' }"
              type="text"
              class="def-name-input"
              :value="u.name"
              maxlength="48"
              spellcheck="false"
              autocomplete="off"
              aria-label="自定义输入名称"
              @change="commitUniformName(u, $event)"
              @keydown="blurOnEnter"
            />
            <span class="ref-pill" :class="{ active: (uniformRefCounts.get(u.id) ?? 0) > 0 }">
              {{ uniformRefCounts.get(u.id) ?? 0 }} 引用
            </span>
            <button
              v-tip="'在画布中添加引用此自定义输入的节点'"
              type="button"
              class="def-icon-btn"
              aria-label="添加此自定义输入节点"
              @click="actions.spawnMaterialDefNode('uniform', u.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义输入'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除自定义输入"
              @click="editor.removeMaterialUniform(u.id)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>

          <div class="def-field-row">
            <span>类型</span>
            <StudioSelect
              class="def-type-select"
              :model-value="u.type"
              :groups="WGSL_UNIFORM_TYPE_SELECT_GROUPS"
              aria-label="自定义输入类型"
              align="right"
              :menu-min-width="236"
              searchable
              search-placeholder="搜索 WGSL / 贴图类型…"
              @change="changeUniformType(u, $event)"
            />
          </div>

          <TextureUniformEditor
            v-if="isTextureUniformType(u.type)"
            :asset-id="typeof u.value === 'string' ? u.value : defaultTextureAssetFor(u.type)"
            :texture-type="u.type"
            :color-space="u.colorSpace"
            :wrap="u.wrap"
            :filter="u.filter"
            :label="u.name"
            :assets="editor.doc.value.assets"
            :extra-asset-groups="sceneModelAssetGroups"
            :tip="uniformDefaultTip(u)"
            @update:asset="(assetId, meta) => selectUniformTextureAsset(u, assetId, meta)"
            @update:color-space="editUniformTextureMeta(u, { colorSpace: $event })"
            @update:wrap="editUniformTextureMeta(u, { wrap: $event })"
            @update:filter="editUniformTextureMeta(u, { filter: $event })"
            @upload-asset="actions.uploadUniformAsset(u.id, $event)"
            @finish="editor.endTransaction()"
          />

          <TypedValueEditor
            v-else
            :type="u.type"
            :value="u.value"
            :label="u.name"
            :matrix-description="`设置自定义输入「${u.name}」的默认方阵元素`"
            :tip-of="laneIdx => uniformDefaultTip(u, laneIdx)"
            @change="editUniformValue(u, $event)"
            @finish="editor.endTransaction()"
          />
        </div>
      </div>

      <p v-else class="def-empty-hint">
        暂无自定义输入。点击右上角「新建」或「贴图」创建后，可在画布「自定义输入」节点与预览面板中实时调节。
      </p>
    </div>

    <!-- 2. 自定义几何属性管理区 -->
    <div class="def-block">
      <div class="def-block-head">
        <div class="def-block-title">
          <Icon name="attribute" :size="14" />
          <strong>自定义几何属性</strong>
          <span class="def-count">{{ editor.materialAttributes.value.length }} 项</span>
        </div>
        <button type="button" class="def-add-btn" @click="editor.addMaterialAttribute()">
          <Icon name="plus" :size="12" />
          新建
        </button>
      </div>

      <div v-if="editor.materialAttributes.value.length > 0" class="def-card-list">
        <div v-for="a in editor.materialAttributes.value" :key="a.id" class="def-card">
          <div class="def-card-top">
            <span
              v-tip="{ text: portTypes[a.type].name, badge: portTypes[a.type].shader, accent: portTypes[a.type].color }"
              class="type-dot"
              :style="{ background: portTypes[a.type].color }"
            />
            <input
              v-tip="{ text: '自定义几何属性名称', code: 'BufferGeometry.setAttribute(name, ...)', placement: 'left' }"
              type="text"
              class="def-name-input"
              :value="a.name"
              maxlength="48"
              spellcheck="false"
              autocomplete="off"
              aria-label="自定义几何属性名称"
              @change="commitAttributeName(a, $event)"
              @keydown="blurOnEnter"
            />
            <span class="ref-pill" :class="{ active: (attributeRefCounts.get(a.id) ?? 0) > 0 }">
              {{ attributeRefCounts.get(a.id) ?? 0 }} 引用
            </span>
            <button
              v-tip="'在画布中添加引用此自定义几何属性的节点'"
              type="button"
              class="def-icon-btn"
              aria-label="添加此自定义几何属性节点"
              @click="actions.spawnMaterialDefNode('attribute', a.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义几何属性'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除自定义几何属性"
              @click="editor.removeMaterialAttribute(a.id)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>

          <div class="def-field-row">
            <span>类型</span>
            <StudioSelect
              class="def-type-select"
              :model-value="a.type"
              :groups="WGSL_ATTRIBUTE_TYPE_SELECT_GROUPS"
              aria-label="自定义几何属性类型"
              align="right"
              :menu-min-width="236"
              searchable
              search-placeholder="搜索几何属性类型…"
              @change="changeAttributeType(a, $event)"
            />
          </div>
        </div>
      </div>

      <p v-else class="def-empty-hint">
        暂无自定义几何属性。标准位置、法线、切线、UV、顶点色与骨骼属性请直接使用「网格几何」或「UV 坐标」节点。
      </p>
    </div>
  </section>
</template>

<style scoped>
.schema-intro {
  margin-top: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-2);
}
.schema-intro code {
  padding: 1px 5px;
  border-radius: 3px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--accent-strong);
  font: 10.5px var(--mono);
}
.def-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.def-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.def-block-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-1);
  font-size: 12px;
}
.def-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 10px var(--mono);
}
.def-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.def-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 4px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.32);
  color: #d8f9ff;
  font-size: 11px;
  font-weight: 560;
}
.def-add-btn.is-tex {
  background: rgba(212, 149, 106, 0.14);
  border-color: rgba(212, 149, 106, 0.38);
  color: #f6d4bc;
}
.def-add-btn.is-tex:hover {
  background: rgba(212, 149, 106, 0.24);
  border-color: rgba(212, 149, 106, 0.6);
  color: #ffffff;
}
.def-add-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.def-card-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 9px;
}
.scene-tex-shelf {
  margin-top: 9px;
  border-radius: var(--radius-sm);
  background: rgba(12, 20, 34, 0.78);
  border: 1px solid rgba(56, 232, 255, 0.24);
  overflow: hidden;
}
.scene-tex-shelf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 7px;
  background: rgba(16, 28, 46, 0.65);
}
.scene-tex-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
  text-align: left;
  font-size: 11px;
  font-weight: 560;
  color: #d8f8ff;
}
.scene-tex-toggle small {
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(56, 232, 255, 0.14);
  color: var(--accent);
  font: 9.5px var(--mono);
}
.shelf-caret {
  color: var(--text-3);
  transition: transform 0.14s ease;
}
.shelf-caret.folded {
  transform: rotate(-90deg);
}
.shelf-icon {
  color: #34d399;
}
.scene-tex-batch-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 21px;
  padding: 0 7px;
  border-radius: 4px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.34);
  color: #d6f9ff;
  font-size: 10.5px;
  font-weight: 560;
  flex: none;
}
.scene-tex-batch-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.scene-tex-shelf-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px;
  max-height: 200px;
  overflow-y: auto;
  border-top: 1px solid rgba(56, 232, 255, 0.14);
}
.scene-tex-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 6px;
  border-radius: 4px;
  background: rgba(8, 12, 21, 0.84);
  border: 1px solid rgba(148, 174, 214, 0.14);
}
.scene-tex-item.is-focused {
  border-color: rgba(56, 232, 255, 0.3);
}
.scene-tex-thumb {
  width: 30px;
  height: 30px;
  border-radius: 4px;
  overflow: hidden;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--text-3);
  border: 1px solid rgba(148, 174, 214, 0.2);
  background:
    repeating-conic-gradient(#1a2335 0% 25%, #0e1421 0% 50%) 50% / 8px 8px;
}
.scene-tex-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.scene-tex-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.scene-tex-info strong {
  font-size: 11px;
  font-weight: 560;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-tex-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.scene-role-tag {
  padding: 0 4px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  border-radius: 3px;
  font-size: 9.5px;
  color: var(--role-color, #94a3b8);
  background: rgba(148, 174, 214, 0.08);
  border: 1px solid color-mix(in srgb, var(--role-color, #94a3b8) 38%, transparent);
}
.scene-dim-tag {
  font: 9.5px var(--mono);
  color: var(--text-3);
}
.scene-bound-pill {
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(52, 211, 153, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.32);
  color: #6ee7b7;
  font-size: 9.5px;
  flex: none;
}
.scene-tex-add-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  flex: none;
}
.scene-tex-add-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.def-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--border);
}
.def-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.type-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.def-name-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #070a10;
  color: var(--text-1);
  font: 11.5px var(--mono);
}
.def-name-input:focus {
  outline: none;
  border-color: var(--accent);
}
.ref-pill {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.07);
  color: var(--text-3);
  font: 10px var(--mono);
}
.ref-pill.active {
  background: var(--accent-bg);
  color: var(--accent);
}
.def-icon-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  flex-shrink: 0;
}
.def-icon-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.def-icon-btn.danger:hover {
  background: rgba(255, 107, 125, 0.18);
  border-color: rgba(255, 107, 125, 0.44);
  color: #ffd8df;
}
.def-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.def-field-row span {
  font-size: 11px;
  color: var(--text-2);
  flex-shrink: 0;
}
.def-type-select {
  flex: 0 1 74%;
  min-width: 140px;
}
.def-empty-hint {
  margin: 9px 0 0;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: #080c14;
  border: 1px dashed var(--border);
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.55;
}
</style>
