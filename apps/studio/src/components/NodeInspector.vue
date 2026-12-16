<script setup lang="ts">
/**
 * 节点属性检查器面板。
 * 展示当前选中节点的身份信息、泛型签名说明、维度/标量或目标签名切换器、
 * 支持按物理模块折叠分组的参数列表（含位图上传转发）以及独立输出节点的删除保护规则。
 */

import { computed, ref } from 'vue'
import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_UNIFORM_GROUPS,
  definitionOf,
  formatSignature,
  isMaterialOutputKind,
  isOutputKind,
  nodeEn,
  nodeLabel,
  nodeSignature,
  paramsOf,
  resolveAttributeDef,
  resolveUniformDef,
  signaturePivot,
  visiblePhysicalSections,
  type GNode,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type Param,
  type ParamValue,
} from '../graph'
import type { TextureAssetRecord } from '../gpu'
import { typeTraits, type ScalarType, type Width } from '../math'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import type { DrivenParamState } from '../editor/DrivenValues'
import { portTypes } from '../editor/PortTypes'
import { buildSelectableSignatures, buildVectorControls } from '../editor/VectorControlModel'
import Icon from './Icon.vue'
import InspectorParamItem from './InspectorParamItem.vue'

const props = defineProps<{
  current: GNode | undefined
  selectedCount: number
  outputCount: number
  drivenInputs: ReadonlySet<string>
  drivenStates: ReadonlyMap<string, DrivenParamState>
  compatibleSignatures: ReadonlySet<string>
  assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
  materialUniforms?: readonly MaterialUniformDef[] | undefined
  materialAttributes?: readonly MaterialAttributeDef[] | undefined
}>()

const emit = defineEmits<{
  edit: [id: string, key: string, value: ParamValue]
  uploadAsset: [id: string, key: string, record: TextureAssetRecord]
  'change-signature': [id: string, signatureId: string]
  'bind-material-def': [id: string, refId: string]
  'open-material-defs': []
  finish: []
  reset: []
  remove: []
}>()

const foldedSections = ref<Set<string>>(new Set())

const activeParams = computed(() => (props.current ? paramsOf(props.current) : []))
const activeSig = computed(() => (props.current ? nodeSignature(props.current) : undefined))
const activeSignatureText = computed(() => (activeSig.value ? formatSignature(activeSig.value) : ''))

/** 按 `param.section` 归组参数，并对 `physicalMaterial` 按激活物理层动态过滤分组（`uniform` / `attribute` 走专用只选下拉面板）。 */
const paramSections = computed(() => {
  const node = props.current
  if (!node || node.kind === 'uniform' || node.kind === 'attribute') return []
  const allowed =
    node.kind === 'physicalMaterial' ? visiblePhysicalSections(node, props.drivenInputs) : null

  const groups: { name: string; items: Param[] }[] = []
  const map = new Map<string, Param[]>()

  for (const p of activeParams.value) {
    // 仅在透明模式设为裁剪时展示裁剪阈值滑块
    if (isMaterialOutputKind(node.kind) && p.key === 'alphaCutoff' && node.params.alphaMode !== 'mask') {
      continue
    }
    const sec = p.section ?? ''
    if (allowed && sec && !allowed.has(sec)) continue
    let list = map.get(sec)
    if (!list) {
      list = []
      map.set(sec, list)
      groups.push({ name: sec, items: list })
    }
    list.push(p)
  }
  return groups
})

const mrtConnectedLabels = computed(() => {
  if (props.current?.kind !== 'mrtOutput') return []
  const items: string[] = []
  if (props.drivenInputs.has('color')) items.push('Target 0')
  if (props.drivenInputs.has('mrt1')) items.push('MRT 1')
  if (props.drivenInputs.has('mrt2')) items.push('MRT 2')
  if (props.drivenInputs.has('mrt3')) items.push('MRT 3')
  return items
})

const vertexConnectedLabels = computed(() => {
  if (props.current?.kind !== 'vertexOutput') return []
  const items: string[] = []
  if (props.drivenInputs.has('position')) items.push('局部位置')
  if (props.drivenInputs.has('normal')) items.push('顶点法线')
  if (props.drivenInputs.has('displacement')) items.push('法线置换')
  if (props.drivenInputs.has('clipPosition')) items.push('裁剪空间')
  return items
})

const canRemoveCurrent = computed(() => {
  if (!props.current) return false
  if (!isOutputKind(props.current.kind)) return true
  return props.outputCount > 1
})

const genericClauses = computed<readonly string[]>(() => {
  const node = props.current
  if (!node) return []
  const def = definitionOf(node.kind)
  if (!def.isPolymorphic || !def.overloadable) return []
  return def.scheme.clauses.map(clause => wgslSolver.formatClause(clause))
})

const vectorControls = computed(() =>
  buildVectorControls(props.current, activeSig.value, props.compatibleSignatures),
)

const selectableSignatures = computed(() =>
  buildSelectableSignatures(props.current, vectorControls.value !== null, props.compatibleSignatures),
)

const description = computed(() => {
  const node = props.current
  if (!node) return ''
  const def = definitionOf(node.kind)
  return def.description || (genericClauses.value.length > 0 ? '' : def.library ? activeSignatureText.value : '')
})

function toggleSection(name: string): void {
  const next = new Set(foldedSections.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  foldedSections.value = next
}

function changeSignature(event: Event): void {
  const select = event.currentTarget
  if (props.current && select instanceof HTMLSelectElement) {
    emit('change-signature', props.current.id, select.value)
  }
}

const isMaterialBoundNode = computed(
  () => props.current?.kind === 'uniform' || props.current?.kind === 'attribute',
)

const customUniforms = computed(() => props.materialUniforms ?? [])
const customAttributes = computed(() => props.materialAttributes ?? [])

const currentRefId = computed(() =>
  props.current && typeof props.current.params.refId === 'string' ? props.current.params.refId : '',
)

const boundMaterialDef = computed(() => {
  const id = currentRefId.value
  if (!id || !props.current) return undefined
  return props.current.kind === 'uniform'
    ? resolveUniformDef(id, customUniforms.value)
    : props.current.kind === 'attribute'
      ? resolveAttributeDef(id, customAttributes.value)
      : undefined
})

const inferredOutputStyle = computed(() => {
  const out = activeSig.value?.output
  return out ? portTypes[out] : null
})

function onMaterialDefSelect(event: Event): void {
  const select = event.currentTarget
  if (props.current && select instanceof HTMLSelectElement) {
    emit('bind-material-def', props.current.id, select.value)
    emit('finish')
  }
}

function selectVectorWidth(width: 1 | Width): void {
  const node = props.current
  const active = activeSig.value
  const ctrl = vectorControls.value
  if (!node || !active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentScalar = pivot ? typeTraits(pivot).scalar : 'scalar'
  const nextId = ctrl.findSignature(width, currentScalar)
  if (nextId) emit('change-signature', node.id, nextId)
}

function selectVectorScalar(scalar: ScalarType): void {
  const node = props.current
  const active = activeSig.value
  const ctrl = vectorControls.value
  if (!node || !active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentWidth = pivot ? typeTraits(pivot).width : 2
  const nextId = ctrl.findSignature(currentWidth, scalar)
  if (nextId) emit('change-signature', node.id, nextId)
}
</script>

<template>
  <section class="properties">
    <header class="sub-head">
      <div class="title-pair">
        <div class="eyebrow">INSPECTOR</div>
        <h2>节点属性</h2>
      </div>
      <Icon name="sliders" :size="17" class="muted" />
    </header>
    <template v-if="current">
      <div v-if="selectedCount > 1" class="multi-select-banner">
        <span>已框选 {{ selectedCount }} 个节点</span>
        <button type="button" @click="emit('remove')">删除所选</button>
      </div>
      <div class="selected-node">
        <span class="selected-icon kind-icon" :style="{ '--node-color': definitionOf(current.kind).color }">
          <Icon :name="definitionOf(current.kind).icon ?? current.kind" :size="20" />
        </span>
        <div>
          <strong>{{ nodeLabel(current) }}</strong>
          <small>{{ nodeEn(current) }}</small>
        </div>
        <span class="selected-id">{{ definitionOf(current.kind).group }}</span>
      </div>
      <p v-if="description" class="node-description">{{ description }}</p>
      <div v-if="genericClauses.length" class="type-inference-box">
        <div class="type-inference-row" :class="{ multiline: genericClauses.length > 1 }">
          <span>泛型签名</span>
          <div class="type-clause-list">
            <code v-for="(clause, idx) in genericClauses" :key="idx" class="domain-code">{{ clause }}</code>
          </div>
        </div>
      </div>
      <div v-if="vectorControls" class="nt-controls" role="group" aria-label="向量聚合类型参数">
        <div v-if="vectorControls.widths.length" class="nt-row">
          <span>维度 N</span>
          <div class="nt-pills">
            <button
              v-for="item in vectorControls.widths"
              :key="item.value"
              type="button"
              :class="{ active: item.active }"
              :disabled="item.disabled"
              :aria-pressed="item.active"
              @click="selectVectorWidth(item.value)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
        <div v-if="vectorControls.scalars.length" class="nt-row">
          <span>类型 T</span>
          <div class="nt-pills">
            <button
              v-for="item in vectorControls.scalars"
              :key="item.value"
              type="button"
              :class="{ active: item.active }"
              :disabled="item.disabled"
              :aria-pressed="item.active"
              @click="selectVectorScalar(item.value)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
      </div>
      <label v-else-if="selectableSignatures.length" class="signature-line">
        <span>目标类型</span>
        <select :value="activeSig?.id" aria-label="目标类型" @change="changeSignature">
          <option v-for="sig in selectableSignatures" :key="sig.id" :value="sig.id" :disabled="sig.disabled">
            {{ sig.label }}
          </option>
        </select>
      </label>

      <div
        v-if="current.kind === 'materialOutput'"
        class="mrt-status-banner"
        :class="{ warning: !drivenInputs.has('color') }"
      >
        <Icon name="link" :size="14" />
        <span v-if="!drivenInputs.has('color')">
          未连接颜色输入：请将材质节点的「颜色」输出连接至「颜色」端口以渲染画面
        </span>
        <span v-else>
          常规单目标材质输出已就绪（导出不含 MRT 结构体，可直接用于任意普通渲染器与离屏 RenderTarget）
        </span>
      </div>

      <div
        v-else-if="current.kind === 'mrtOutput'"
        class="mrt-status-banner"
        :class="{ warning: !drivenInputs.has('color') }"
      >
        <Icon name="link" :size="14" />
        <span v-if="!drivenInputs.has('color')">
          未连接主颜色（Target 0）：请将材质节点的「颜色」输出连接至「主颜色」端口以渲染画面
        </span>
        <span v-else>
          已激活 {{ mrtConnectedLabels.length }} 路 MRT 渲染目标（{{ mrtConnectedLabels.join(' · ') }}）
        </span>
      </div>

      <div
        v-else-if="current.kind === 'vertexOutput'"
        class="mrt-status-banner"
        :class="{ warning: vertexConnectedLabels.length === 0 }"
      >
        <Icon name="link" :size="14" />
        <span v-if="vertexConnectedLabels.length === 0">
          未连接顶点端口：将三维偏移、法线、置换高度或裁剪坐标连入本节点，即可与当前材质输出联合编译
        </span>
        <span v-else>
          已激活顶点着色器输出（{{ vertexConnectedLabels.join(' · ') }}），与片元材质输出联合编译生效
        </span>
      </div>

      <div v-if="isMaterialBoundNode" class="material-ref-box">
        <div class="param-title">
          <strong>{{ current.kind === 'uniform' ? '绑定预定义 Uniform' : '绑定预定义 Attribute' }}</strong>
          <span class="readonly-hint">只选 · 自动推断</span>
        </div>

        <label class="signature-line material-ref-select">
          <span>{{ current.kind === 'uniform' ? '选择 Uniform' : '选择 Attribute' }}</span>
          <select
            :value="boundMaterialDef ? boundMaterialDef.id : ''"
            :aria-label="current.kind === 'uniform' ? '选择预定义 Uniform' : '选择预定义 Attribute'"
            @change="onMaterialDefSelect"
          >
            <option v-if="!boundMaterialDef" value="">— 请选择 —</option>
            <template v-if="current.kind === 'uniform'">
              <optgroup v-if="customUniforms.length" label="自定义 Uniform">
                <option v-for="def in customUniforms" :key="def.id" :value="def.id">
                  {{ def.name }} · {{ portTypes[def.type].shader }}
                </option>
              </optgroup>
              <optgroup v-for="grp in BUILTIN_UNIFORM_GROUPS" :key="grp.label" :label="grp.label">
                <option v-for="def in grp.items" :key="def.id" :value="def.id">
                  {{ def.name }} · {{ portTypes[def.type].shader }}（{{ def.description }}）
                </option>
              </optgroup>
            </template>
            <template v-else>
              <optgroup v-if="customAttributes.length" label="自定义 Attribute">
                <option v-for="def in customAttributes" :key="def.id" :value="def.id">
                  {{ def.name }} · {{ portTypes[def.type].shader }}
                </option>
              </optgroup>
              <optgroup label="内置 · 网格顶点属性">
                <option v-for="def in BUILTIN_MATERIAL_ATTRIBUTES" :key="def.id" :value="def.id">
                  {{ def.name }} · {{ portTypes[def.type].shader }}（{{ def.description }}）
                </option>
              </optgroup>
            </template>
          </select>
        </label>

        <div v-if="boundMaterialDef && boundMaterialDef.builtin" class="builtin-desc-note">
          <span class="builtin-tag">内置默认</span>
          <span>{{ boundMaterialDef.description }}</span>
        </div>

        <div v-if="inferredOutputStyle" class="inferred-type-row">
          <span>自动推断类型</span>
          <div class="inferred-badge" :class="{ unbound: !boundMaterialDef }">
            <i :style="{ background: inferredOutputStyle.color }" />
            <code>{{ inferredOutputStyle.shader }}</code>
            <small>{{ boundMaterialDef ? inferredOutputStyle.name : '未选择（回退零值）' }}</small>
          </div>
        </div>

        <button type="button" class="jump-material-defs" @click="emit('open-material-defs')">
          <Icon name="layers" :size="13" />
          <span>前往「材质配置」定义或修改 {{ current.kind === 'uniform' ? 'Uniform' : 'Attribute' }}</span>
          <Icon name="arrow-up-right" :size="13" />
        </button>
      </div>

      <template v-if="paramSections.length">
        <div class="param-title">
          <strong>参数</strong>
          <button class="reset" title="恢复默认参数" @click="emit('reset')">
            <Icon name="reset" :size="12" />
            重置
          </button>
        </div>

        <template v-for="section in paramSections" :key="section.name || 'default'">
          <button
            v-if="section.name"
            type="button"
            class="param-section-head"
            :aria-expanded="!foldedSections.has(section.name)"
            @click="toggleSection(section.name)"
          >
            <Icon
              name="chevron"
              :size="12"
              class="sec-caret"
              :class="{ folded: foldedSections.has(section.name) }"
            />
            <span>{{ section.name }}</span>
          </button>
          <div v-if="!section.name || !foldedSections.has(section.name)" class="blender-param-list">
            <InspectorParamItem
              v-for="field in section.items"
              :key="current.id + ':' + (current.signature ?? '') + ':' + field.key"
              :param="field"
              :value="current.params[field.key]"
              :driven="drivenInputs.has(field.key)"
              :driven-state="drivenStates.get(field.key)"
              :assets="assets"
              @edit="emit('edit', current.id, field.key, $event)"
              @upload-asset="emit('uploadAsset', current.id, field.key, $event)"
              @finish="emit('finish')"
            />
          </div>
        </template>
      </template>

      <div v-else-if="current.kind === 'output'" class="output-note">
        <Icon name="link" :size="15" />
        {{ drivenInputs.size > 0 ? '已连接到平面纹理预览' : '连接颜色或强度以显示纹理' }}
      </div>

      <button v-if="canRemoveCurrent" class="remove-node" @click="emit('remove')">
        <Icon name="trash" :size="13" />
        删除节点
      </button>
    </template>
    <p v-else class="empty-text">选择画布中的节点以查看参数。</p>
  </section>
</template>

<style scoped>
.param-section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-top: 10px;
  margin-bottom: 5px;
  padding: 4px 6px;
  border-radius: 4px;
  background: #1a1f20;
  border: 1px solid #2b3233;
  color: #b7c4bd;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
.param-section-head:hover {
  background: #22292a;
  color: #e4eee8;
}
.sec-caret {
  transition: transform 0.14s ease;
}
.sec-caret.folded {
  transform: rotate(-90deg);
}
.mrt-status-banner {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 5px;
  background: #172722;
  border: 1px solid #2b4a3e;
  color: #bde6d3;
  font-size: 11px;
  line-height: 1.45;
}
.mrt-status-banner.warning {
  background: #272017;
  border-color: #544126;
  color: #eed09d;
}
.material-ref-box {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 10px;
}
.readonly-hint {
  padding: 1px 6px;
  border-radius: 4px;
  background: #1b2823;
  border: 1px solid #304d40;
  color: #9ed7bc;
  font: 10px var(--mono);
}
.material-ref-select select:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.builtin-desc-note {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 4px;
  background: #151d1a;
  border: 1px solid #283b33;
  color: #b7cfc3;
  font-size: 11px;
}
.builtin-tag {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 3px;
  background: #1f332a;
  border: 1px solid #3c6552;
  color: #a6eac7;
  font: 10px var(--mono);
}
.inferred-type-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 5px;
  background: #161b1c;
  border: 1px solid #293132;
  font-size: 11px;
  color: #9ca8a2;
}
.inferred-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.inferred-badge i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.inferred-badge code {
  color: #e6f0eb;
  font: 11px var(--mono);
}
.inferred-badge small {
  color: #8f9c96;
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.inferred-badge.unbound small {
  color: #dfbe88;
}
.jump-material-defs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 5px;
  background: #1c2c25;
  border: 1px solid #385e4d;
  color: #c8f0dc;
  font-size: 11.5px;
  text-align: left;
}
.jump-material-defs span {
  flex: 1;
}
.jump-material-defs:hover {
  background: #243b31;
  border-color: #4f856d;
  color: #ecfff5;
}
</style>
