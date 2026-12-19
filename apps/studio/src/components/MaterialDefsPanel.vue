<script setup lang="ts">
/**
 * 材质配置面板（内置默认 + 自定义 `Uniform` 与 `Attribute` 管理）。
 * 默认展示并可直接选用 Three.js / TSL 内置渲染 Uniform 与标准网格顶点属性 Attribute，
 * 同时支持新增材质专属的自定义 Uniform（含实时零重编译默认值调节）与自定义 Attribute。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_GROUPS,
  sanitizeShaderIdent,
  uniformValueToLanes,
  type GNode,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
} from '../graph'
import { buildCustomPropertyTip } from '../editor/PortDescriptions'
import { portTypes } from '../editor/PortTypes'
import { isScalarType, laneType, matrixSize, type MathType, type MatrixType, type VectorType } from '../math'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import StudioSelect, { type StudioSelectGroup } from './StudioSelect.vue'
import TupleField from './TupleField.vue'

const props = defineProps<{
  uniforms: readonly MaterialUniformDef[]
  attributes: readonly MaterialAttributeDef[]
  nodes: readonly GNode[]
}>()

const emit = defineEmits<{
  'add-uniform': [init?: { name?: string; type?: MathType }]
  'update-uniform': [id: string, patch: { name?: string; type?: MathType; value?: MaterialUniformValue }]
  'remove-uniform': [id: string]
  'add-attribute': [init?: { name?: string; type?: MathType }]
  'update-attribute': [id: string, patch: { name?: string; type?: MathType }]
  'remove-attribute': [id: string]
  'spawn-node': [kind: 'uniform' | 'attribute', refId: string]
  finish: []
}>()

const showBuiltinUniforms = ref(true)
const showBuiltinAttributes = ref(true)

interface TypeGroup {
  readonly label: string
  readonly types: readonly MathType[]
}

const UNIFORM_TYPE_GROUPS: readonly TypeGroup[] = [
  { label: '浮点标量与向量', types: ['scalar', 'uv', 'color', 'vec4'] },
  { label: '有符号整数', types: ['int', 'ivec2', 'ivec3', 'ivec4'] },
  { label: '无符号整数', types: ['uint', 'uvec2', 'uvec3', 'uvec4'] },
  { label: '布尔', types: ['bool', 'bvec2', 'bvec3', 'bvec4'] },
  { label: '浮点方阵', types: ['mat2', 'mat3', 'mat4'] },
]

const ATTRIBUTE_TYPE_GROUPS: readonly TypeGroup[] = [
  { label: '浮点标量与向量', types: ['scalar', 'uv', 'color', 'vec4'] },
  { label: '有符号整数', types: ['int', 'ivec2', 'ivec3', 'ivec4'] },
  { label: '无符号整数', types: ['uint', 'uvec2', 'uvec3', 'uvec4'] },
]

const uniformRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of props.nodes) {
    if (n.kind === 'uniform' && typeof n.params.refId === 'string' && n.params.refId) {
      counts.set(n.params.refId, (counts.get(n.params.refId) ?? 0) + 1)
    }
  }
  return counts
})

const attributeRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of props.nodes) {
    if (n.kind === 'attribute' && typeof n.params.refId === 'string' && n.params.refId) {
      counts.set(n.params.refId, (counts.get(n.params.refId) ?? 0) + 1)
    }
  }
  return counts
})

function axisLabel(index: number): string {
  return 'XYZW'[index] ?? String(index + 1)
}

function uniformDefaultTip(u: MaterialUniformDef, laneIndex?: number) {
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(u.type) : u.type
  return buildCustomPropertyTip({
    direction: 'Uniform',
    label: axis ? `${u.name} · ${axis}` : `${u.name} 默认值`,
    typeId,
    description: axis
      ? `设置自定义 Uniform「${u.name}」的 ${axis} 分量初始默认值（所有绑定该 Uniform 的画布节点实时同步更新）`
      : `设置自定义 Uniform「${u.name}」的初始默认值（所有绑定该 Uniform 的画布节点共享同一 GPU Uniform 数据源并实时同步）`,
  })
}

function toTypeSelectGroups(groups: readonly TypeGroup[]): readonly StudioSelectGroup[] {
  return groups.map(grp => ({
    label: grp.label,
    options: grp.types.map(t => ({
      value: t,
      label: portTypes[t].name,
      badge: portTypes[t].shader,
      dotColor: portTypes[t].color,
    })),
  }))
}

const UNIFORM_TYPE_SELECT_GROUPS = toTypeSelectGroups(UNIFORM_TYPE_GROUPS)
const ATTRIBUTE_TYPE_SELECT_GROUPS = toTypeSelectGroups(ATTRIBUTE_TYPE_GROUPS)

function commitUniformName(def: MaterialUniformDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeShaderIdent(input.value, def.name)
  if (cleaned !== def.name) {
    emit('update-uniform', def.id, { name: cleaned })
  } else if (input.value !== def.name) {
    input.value = def.name
  }
  emit('finish')
}

function changeUniformType(def: MaterialUniformDef, nextType: string): void {
  emit('update-uniform', def.id, { type: nextType as MathType })
  emit('finish')
}

function editUniformScalar(def: MaterialUniformDef, next: number): void {
  emit('update-uniform', def.id, { value: next })
}

function toggleUniformBool(def: MaterialUniformDef): void {
  emit('update-uniform', def.id, { value: !Boolean(def.value) })
  emit('finish')
}

function editUniformLane(def: MaterialUniformDef, index: number, nextLane: number): void {
  const lanes = uniformValueToLanes(def.value, def.type)
  lanes[index] = nextLane
  emit('update-uniform', def.id, { value: lanes })
}

function toggleUniformBoolLane(def: MaterialUniformDef, index: number): void {
  const lanes = uniformValueToLanes(def.value, def.type)
  lanes[index] = lanes[index] ? 0 : 1
  emit('update-uniform', def.id, { value: lanes })
  emit('finish')
}

function commitUniformMatrix(def: MaterialUniformDef, next: number[]): void {
  emit('update-uniform', def.id, { value: next })
  emit('finish')
}

function rgbLanesToHex(lanes: readonly number[]): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round((Number.isFinite(v) ? v : 0) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${toByte(lanes[0] ?? 0)}${toByte(lanes[1] ?? 0)}${toByte(lanes[2] ?? 0)}`
}

function editUniformColorSwatch(def: MaterialUniformDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const hex = input.value.replace('#', '')
  if (hex.length !== 6) return
  const r = Number((parseInt(hex.slice(0, 2), 16) / 255).toFixed(4))
  const g = Number((parseInt(hex.slice(2, 4), 16) / 255).toFixed(4))
  const b = Number((parseInt(hex.slice(4, 6), 16) / 255).toFixed(4))
  emit('update-uniform', def.id, { value: [r, g, b] })
}

function commitAttributeName(def: MaterialAttributeDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeShaderIdent(input.value, def.name)
  if (cleaned !== def.name) {
    emit('update-attribute', def.id, { name: cleaned })
  } else if (input.value !== def.name) {
    input.value = def.name
  }
  emit('finish')
}

function changeAttributeType(def: MaterialAttributeDef, nextType: string): void {
  emit('update-attribute', def.id, { type: nextType as MathType })
  emit('finish')
}

function blurOnEnter(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    const input = event.currentTarget
    if (input instanceof HTMLInputElement) input.blur()
  }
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
            v-tip="`自定义 ${uniforms.length} 项 · 内置 ${BUILTIN_MATERIAL_UNIFORMS.length} 项`"
            class="def-count"
          >
            {{ uniforms.length }} 自定义
          </span>
        </div>
        <button type="button" class="def-add-btn" @click="emit('add-uniform')">
          <Icon name="plus" :size="12" />
          新建
        </button>
      </div>

      <div v-if="uniforms.length > 0" class="def-card-list">
        <div v-for="u in uniforms" :key="u.id" class="def-card">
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
              @click="emit('spawn-node', 'uniform', u.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义 Uniform'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除 Uniform"
              @click="emit('remove-uniform', u.id)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>

          <div class="def-field-row">
            <span>类型</span>
            <StudioSelect
              class="def-type-select"
              :model-value="u.type"
              :groups="UNIFORM_TYPE_SELECT_GROUPS"
              aria-label="Uniform 类型"
              align="right"
              :menu-min-width="236"
              searchable
              search-placeholder="搜索 WGSL 类型…"
              @change="changeUniformType(u, $event)"
            />
          </div>

          <div class="def-value-area">
            <template v-if="u.type === 'bool'">
              <button
                v-port-tip="uniformDefaultTip(u)"
                type="button"
                class="blender-prop-bar bool-bar def-bool-btn"
                :class="{ active: Boolean(u.value) }"
                :aria-pressed="Boolean(u.value)"
                @click="toggleUniformBool(u)"
              >
                <span class="bar-left"><span>默认值</span></span>
                <span class="bar-value">{{ u.value ? 'true' : 'false' }}</span>
              </button>
            </template>

            <template v-else-if="isScalarType(u.type)">
              <div v-port-tip="uniformDefaultTip(u)" class="blender-prop-bar">
                <ScrubNumberField
                  :value="typeof u.value === 'number' ? u.value : 0"
                  :label="u.name + ' 默认值'"
                  inline-label="默认值"
                  :value-type="u.type"
                  :step="u.type === 'scalar' ? 0.01 : 1"
                  soft-range
                  @change="editUniformScalar(u, $event)"
                  @finish="emit('finish')"
                />
              </div>
            </template>

            <template v-else-if="matrixSize(u.type)">
              <div v-port-tip="uniformDefaultTip(u)" class="blender-prop-bar">
                <TupleField
                  :type="u.type as MatrixType"
                  :value="uniformValueToLanes(u.value, u.type)"
                  :label="u.name + ' 默认矩阵'"
                  inline-label="默认矩阵"
                  :description="`设置自定义 Uniform「${u.name}」的默认方阵元素`"
                  @change="commitUniformMatrix(u, $event)"
                />
              </div>
            </template>

            <template v-else>
              <div v-port-tip="uniformDefaultTip(u)" class="def-vec-head">
                <span>默认值</span>
                <input
                  v-if="u.type === 'color'"
                  type="color"
                  class="def-color-swatch"
                  aria-label="拾取 RGB 颜色"
                  :value="rgbLanesToHex(uniformValueToLanes(u.value, u.type))"
                  @input="editUniformColorSwatch(u, $event)"
                  @change="emit('finish')"
                />
              </div>
              <div class="def-vec-grid" :data-lanes="uniformValueToLanes(u.value, u.type).length">
                <template v-for="(laneVal, idx) in uniformValueToLanes(u.value, u.type)" :key="idx">
                  <button
                    v-if="laneType(u.type as VectorType) === 'bool'"
                    v-port-tip="uniformDefaultTip(u, idx)"
                    type="button"
                    class="blender-prop-bar bool-bar def-bool-lane"
                    :class="{ active: Boolean(laneVal) }"
                    :aria-pressed="Boolean(laneVal)"
                    @click="toggleUniformBoolLane(u, idx)"
                  >
                    <span>{{ axisLabel(idx) }}</span>
                    <strong>{{ laneVal ? 'T' : 'F' }}</strong>
                  </button>
                  <div v-else v-port-tip="uniformDefaultTip(u, idx)" class="blender-prop-bar">
                    <ScrubNumberField
                      :value="laneVal"
                      :label="u.name + ' ' + axisLabel(idx)"
                      :inline-label="axisLabel(idx)"
                      :value-type="laneType(u.type)"
                      :step="laneType(u.type) === 'scalar' ? 0.01 : 1"
                      soft-range
                      @change="editUniformLane(u, idx, $event)"
                      @finish="emit('finish')"
                    />
                  </div>
                </template>
              </div>
            </template>
          </div>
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
                @click="emit('spawn-node', 'uniform', item.id)"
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
            v-tip="`自定义 ${attributes.length} 项 · 内置 ${BUILTIN_MATERIAL_ATTRIBUTES.length} 项`"
            class="def-count"
          >
            {{ attributes.length }} 自定义
          </span>
        </div>
        <button type="button" class="def-add-btn" @click="emit('add-attribute')">
          <Icon name="plus" :size="12" />
          新建
        </button>
      </div>

      <div v-if="attributes.length > 0" class="def-card-list">
        <div v-for="a in attributes" :key="a.id" class="def-card">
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
              @click="emit('spawn-node', 'attribute', a.id)"
            >
              <Icon name="plus" :size="12" />
            </button>
            <button
              v-tip="'删除此自定义 Attribute'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除 Attribute"
              @click="emit('remove-attribute', a.id)"
            >
              <Icon name="trash" :size="12" />
            </button>
          </div>

          <div class="def-field-row">
            <span>类型</span>
            <StudioSelect
              class="def-type-select"
              :model-value="a.type"
              :groups="ATTRIBUTE_TYPE_SELECT_GROUPS"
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
                @click="emit('spawn-node', 'attribute', item.id)"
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
  margin-top: 13px;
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
  min-width: 0;
  white-space: nowrap;
}
.def-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 10px var(--mono);
  white-space: nowrap;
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
  flex-shrink: 0;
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
  flex: 1;
  min-width: 0;
}
.def-value-area {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.def-bool-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 25px;
  padding: 0 9px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #141c2c;
  color: var(--text-2);
}
.def-bool-btn.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.def-vec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-2);
}
.def-color-swatch {
  width: 24px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 3px;
  background: transparent;
  cursor: pointer;
}
.def-vec-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
}
.def-bool-lane {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #141c2c;
  color: var(--text-2);
  font: 11px var(--mono);
}
.def-bool-lane.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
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
  gap: 7px;
  margin-top: 6px;
}
.builtin-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.builtin-group-label {
  padding: 2px 4px 1px;
  font-size: 10px;
  color: var(--text-3);
  letter-spacing: 0.03em;
}
.builtin-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 25px;
  padding: 2px 6px 2px 8px;
  border-radius: 4px;
  background: #080c14;
  border: 1px solid var(--border-subtle);
}
.builtin-row:hover {
  background: var(--surface);
  border-color: var(--border);
}
.builtin-name {
  color: var(--text-1);
  font: 11px var(--mono);
  white-space: nowrap;
}
.builtin-desc {
  flex: 1;
  min-width: 0;
  color: var(--text-3);
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.builtin-type {
  flex-shrink: 0;
  color: var(--text-2);
  font: 10px var(--mono);
}
.builtin-spawn-btn {
  width: 19px;
  height: 19px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 3.5px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.28);
  color: var(--accent);
  flex-shrink: 0;
}
.builtin-spawn-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
</style>
