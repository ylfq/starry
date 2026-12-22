<script setup lang="ts">
/**
 * 材质配置面板（内置默认 + 自定义 `Uniform` 与 `Attribute` 管理）。
 * 默认展示并可直接选用 Three.js / TSL 内置渲染 Uniform 与标准网格顶点属性 Attribute，
 * 同时支持新增材质专属的自定义 Uniform（含实时零重编译默认值调节）与自定义 Attribute。
 */

import { computed, ref } from 'vue'
import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_GROUPS,
  sanitizeShaderIdent,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
} from '../../graph'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import {
  portTypes,
  WGSL_ALL_TYPE_SELECT_GROUPS,
  WGSL_ATTRIBUTE_TYPE_SELECT_GROUPS,
} from '../../adapters/PortTypes'
import { useEditorContext } from '../../editor/state/editorContext'
import { axisLabel, blurOnEnter } from '../../editor/utils/ui'
import { laneType, type MathType } from '../../math'
import Icon from '../common/Icon.vue'
import StudioSelect from '../common/StudioSelect.vue'
import TypedValueEditor from '../common/TypedValueEditor.vue'

const { editor, actions } = useEditorContext()

const showBuiltinUniforms = ref(true)
const showBuiltinAttributes = ref(true)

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
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(u.type) : u.type
  return buildCustomPropertyTip({
    label: axis ? `${u.name} · ${axis}` : `${u.name} 默认值`,
    typeId,
    description: axis
      ? `设置自定义 Uniform「${u.name}」的 ${axis} 分量初始默认值（所有绑定该 Uniform 的画布节点实时同步更新）`
      : `设置自定义 Uniform「${u.name}」的初始默认值（所有绑定该 Uniform 的画布节点共享同一 GPU Uniform 数据源并实时同步）`,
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
  editor.updateMaterialUniform(def.id, { type: nextType as MathType })
  editor.endTransaction()
}

function editUniformValue(def: MaterialUniformDef, next: MaterialUniformValue): void {
  editor.updateMaterialUniform(def.id, { value: next })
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
      已默认包含 Three.js 内置 <code>Uniform</code> 与网格 <code>Attribute</code>，也可新增自定义项。画布节点上直接下拉选择并自动推断输出类型。
    </p>

    <!-- 1. Uniform 预定义区 -->
    <div class="def-block">
      <div class="def-block-head">
        <div class="def-block-title">
          <Icon name="uniform" :size="14" />
          <strong>Uniform 参数</strong>
          <span
            v-tip="`自定义 ${editor.materialUniforms.value.length} 项 · 内置 ${BUILTIN_MATERIAL_UNIFORMS.length} 项`"
            class="def-count"
          >
            {{ editor.materialUniforms.value.length }} 自定义
          </span>
        </div>
        <button type="button" class="def-add-btn" @click="editor.addMaterialUniform()">
          <Icon name="plus" :size="12" />
          新建
        </button>
      </div>

      <div v-if="editor.materialUniforms.value.length > 0" class="def-card-list">
        <div v-for="u in editor.materialUniforms.value" :key="u.id" class="def-card">
          <div class="def-card-top">
            <span
              v-tip="{ text: portTypes[u.type].name, badge: portTypes[u.type].shader, accent: portTypes[u.type].color }"
              class="type-dot"
              :style="{ background: portTypes[u.type].color }"
            />
            <input
              v-tip="{ text: 'Uniform 标识符名称', code: 'uniforms.<name>', description: '用于 WGSL / TSL 导出的全局统一参数名', placement: 'left' }"
              type="text"
              class="def-name-input"
              :value="u.name"
              maxlength="48"
              spellcheck="false"
              autocomplete="off"
              aria-label="Uniform 名称"
              @change="commitUniformName(u, $event)"
              @keydown="blurOnEnter"
            />
            <span class="ref-pill" :class="{ active: (uniformRefCounts.get(u.id) ?? 0) > 0 }">
              {{ uniformRefCounts.get(u.id) ?? 0 }} 引用
            </span>
            <button
              v-tip="'在画布中添加引用此 Uniform 的节点'"
              type="button"
              class="def-icon-btn"
              aria-label="添加此 Uniform 节点"
              @click="actions.spawnMaterialDefNode('uniform', u.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义 Uniform'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除 Uniform"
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
              :groups="WGSL_ALL_TYPE_SELECT_GROUPS"
              aria-label="Uniform 类型"
              align="right"
              :menu-min-width="236"
              searchable
              search-placeholder="搜索 WGSL 类型…"
              @change="changeUniformType(u, $event)"
            />
          </div>

          <TypedValueEditor
            :type="u.type"
            :value="u.value"
            :label="u.name"
            :matrix-description="`设置自定义 Uniform「${u.name}」的默认方阵元素`"
            :tip-of="laneIdx => uniformDefaultTip(u, laneIdx)"
            @change="editUniformValue(u, $event)"
            @finish="editor.endTransaction()"
          />
        </div>
      </div>

      <!-- 内置默认 Uniform 清单 -->
      <div class="builtin-section">
        <button
          type="button"
          class="builtin-toggle"
          :aria-expanded="showBuiltinUniforms"
          @click="showBuiltinUniforms = !showBuiltinUniforms"
        >
          <Icon name="chevron" :size="12" class="builtin-caret" :class="{ folded: !showBuiltinUniforms }" />
          <span>内置默认 Uniform</span>
          <small>{{ BUILTIN_MATERIAL_UNIFORMS.length }} 项</small>
        </button>

        <div v-if="showBuiltinUniforms" class="builtin-groups">
          <div v-for="grp in BUILTIN_UNIFORM_GROUPS" :key="grp.label" class="builtin-group">
            <div class="builtin-group-label">{{ grp.label }}</div>
            <div
              v-for="item in grp.items"
              :key="item.id"
              v-tip="{
                text: item.name,
                badge: portTypes[item.type].shader,
                description: item.description,
                accent: portTypes[item.type].color,
                placement: 'left',
              }"
              class="builtin-row"
            >
              <span class="type-dot" :style="{ background: portTypes[item.type].color }" />
              <code class="builtin-name">{{ item.name }}</code>
              <span class="builtin-desc">{{ item.description }}</span>
              <code class="builtin-type">{{ portTypes[item.type].short }}</code>
              <span v-if="(uniformRefCounts.get(item.id) ?? 0) > 0" class="ref-pill active">
                {{ uniformRefCounts.get(item.id) }}
              </span>
              <button
                v-tip="`在画布中添加 ${item.name} 节点`"
                type="button"
                class="builtin-spawn-btn"
                :aria-label="`添加 ${item.name} 节点`"
                @click="actions.spawnMaterialDefNode('uniform', item.id)"
              >
                <Icon name="plus" :size="11" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 2. Attribute 顶点属性预定义区 -->
    <div class="def-block">
      <div class="def-block-head">
        <div class="def-block-title">
          <Icon name="attribute" :size="14" />
          <strong>顶点 Attribute</strong>
          <span
            v-tip="`自定义 ${editor.materialAttributes.value.length} 项 · 内置 ${BUILTIN_MATERIAL_ATTRIBUTES.length} 项`"
            class="def-count"
          >
            {{ editor.materialAttributes.value.length }} 自定义
          </span>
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
              v-tip="{ text: '自定义顶点属性名称', code: 'BufferGeometry.setAttribute(name, ...)', placement: 'left' }"
              type="text"
              class="def-name-input"
              :value="a.name"
              maxlength="48"
              spellcheck="false"
              autocomplete="off"
              aria-label="Attribute 名称"
              @change="commitAttributeName(a, $event)"
              @keydown="blurOnEnter"
            />
            <span class="ref-pill" :class="{ active: (attributeRefCounts.get(a.id) ?? 0) > 0 }">
              {{ attributeRefCounts.get(a.id) ?? 0 }} 引用
            </span>
            <button
              v-tip="'在画布中添加引用此 Attribute 的节点'"
              type="button"
              class="def-icon-btn"
              aria-label="添加此 Attribute 节点"
              @click="actions.spawnMaterialDefNode('attribute', a.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义 Attribute'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除 Attribute"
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
              aria-label="Attribute 类型"
              align="right"
              :menu-min-width="236"
              searchable
              search-placeholder="搜索顶点属性类型…"
              @change="changeAttributeType(a, $event)"
            />
          </div>
        </div>
      </div>

      <!-- 内置默认 Attribute 清单 -->
      <div class="builtin-section">
        <button
          type="button"
          class="builtin-toggle"
          :aria-expanded="showBuiltinAttributes"
          @click="showBuiltinAttributes = !showBuiltinAttributes"
        >
          <Icon name="chevron" :size="12" class="builtin-caret" :class="{ folded: !showBuiltinAttributes }" />
          <span>内置默认 Attribute</span>
          <small>{{ BUILTIN_MATERIAL_ATTRIBUTES.length }} 项</small>
        </button>

        <div v-if="showBuiltinAttributes" class="builtin-groups">
          <div class="builtin-group">
            <div
              v-for="item in BUILTIN_MATERIAL_ATTRIBUTES"
              :key="item.id"
              v-tip="{
                text: item.name,
                badge: portTypes[item.type].shader,
                description: item.description,
                accent: portTypes[item.type].color,
                placement: 'left',
              }"
              class="builtin-row"
            >
              <span class="type-dot" :style="{ background: portTypes[item.type].color }" />
              <code class="builtin-name">{{ item.name }}</code>
              <span class="builtin-desc">{{ item.description }}</span>
              <code class="builtin-type">{{ portTypes[item.type].short }}</code>
              <span v-if="(attributeRefCounts.get(item.id) ?? 0) > 0" class="ref-pill active">
                {{ attributeRefCounts.get(item.id) }}
              </span>
              <button
                v-tip="`在画布中添加 ${item.name} 节点`"
                type="button"
                class="builtin-spawn-btn"
                :aria-label="`添加 ${item.name} 节点`"
                @click="actions.spawnMaterialDefNode('attribute', item.id)"
              >
                <Icon name="plus" :size="11" />
              </button>
            </div>
          </div>
        </div>
      </div>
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
.builtin-section {
  margin-top: 9px;
}
.builtin-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 4px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 560;
}
.builtin-toggle:hover {
  background: var(--surface);
  color: var(--text-1);
}
.builtin-toggle small {
  margin-left: auto;
  color: var(--text-3);
  font: 10px var(--mono);
}
.builtin-caret {
  transition: transform 0.14s ease;
}
.builtin-caret.folded {
  transform: rotate(-90deg);
}
.builtin-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 7px;
}
.builtin-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.builtin-group-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
  padding: 2px 2px 1px;
}
.builtin-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 4px;
  background: rgba(14, 20, 32, 0.65);
  border: 1px solid rgba(148, 174, 214, 0.08);
  min-width: 0;
}
.builtin-row:hover {
  border-color: rgba(148, 174, 214, 0.22);
  background: var(--surface);
}
.builtin-name {
  font: 10.5px var(--mono);
  color: #e2f1ff;
  flex-shrink: 0;
}
.builtin-desc {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.builtin-type {
  font: 9.5px var(--mono);
  color: var(--text-2);
  flex-shrink: 0;
}
.builtin-spawn-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 3px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  flex-shrink: 0;
}
.builtin-spawn-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
</style>
