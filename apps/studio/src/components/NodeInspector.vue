<script setup lang="ts">
/**
 * 右侧节点技术检查器面板。
 * 展示当前选中节点的身份信息、精简 WGSL 实例签名与求值域、可按需展开的泛型约束、
 * 维度/标量或目标签名切换器、材质预定义绑定与分组参数编辑区；未选中节点时展示简洁操作引导。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import {
  aggregateIdFromKind,
  definitionOf,
  formatSignature,
  isAggregateInputKind,
  isAggregateKind,
  isAggregateOutputKind,
  isMaterialOutputKind,
  isOutputKind,
  nodeLabel,
  nodeSignature,
  nodeSubtitle,
  paramsOf,
  resolveAttributeDef,
  resolveUniformDef,
  signaturePivot,
  visiblePhysicalSections,
  type AggregatePortDef,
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
import { buildCustomPropertyTip } from '../editor/PortDescriptions'
import { portTypes } from '../editor/PortTypes'
import { buildSelectableSignatures, buildVectorControls } from '../editor/VectorControlModel'
import Icon from './Icon.vue'
import InspectorParamItem from './InspectorParamItem.vue'
import MaterialDefSelect from './MaterialDefSelect.vue'
import StudioSelect, { type StudioSelectOption } from './StudioSelect.vue'

const props = defineProps<{
  current: GNode | undefined
  selectedCount: number
  outputCount: number
  drivenInputs: ReadonlySet<string>
  drivenStates: ReadonlyMap<string, DrivenParamState>
  compatibleSignatures: ReadonlySet<string>
  isSpatial?: boolean
  assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
  materialUniforms?: readonly MaterialUniformDef[] | undefined
  materialAttributes?: readonly MaterialAttributeDef[] | undefined
  aggregateInputs?: readonly AggregatePortDef[] | undefined
}>()

const emit = defineEmits<{
  edit: [id: string, key: string, value: ParamValue]
  uploadAsset: [id: string, key: string, record: TextureAssetRecord]
  'change-signature': [id: string, signatureId: string]
  'bind-material-def': [id: string, refId: string]
  'bind-aggregate-input': [id: string, portKey: string]
  'open-material-defs': []
  'enter-aggregate': [id: string]
  'open-aggregate-panel': []
  'quick-add-aggregate-port': [direction: 'input' | 'output']
  finish: []
  reset: []
  remove: []
}>()

const foldedSections = ref<Set<string>>(new Set())

const activeParams = computed(() => (props.current ? paramsOf(props.current) : []))
const activeSig = computed(() => (props.current ? nodeSignature(props.current) : undefined))
const activeSignatureText = computed(() => (activeSig.value ? formatSignature(activeSig.value) : ''))
const isAnimatedNode = computed(() => {
  if (!props.current) return false
  if (definitionOf(props.current.kind).animated) return true
  if (isAggregateInputKind(props.current.kind) && boundAggregateInput.value?.previewSource === 'time') return true
  return false
})

/** 按 `param.section` 归组参数，并对 `physicalMaterial` 按激活物理层动态过滤分组（`uniform` / `attribute` / `aggregateInput` 走专用绑定面板）。 */
const paramSections = computed(() => {
  const node = props.current
  if (!node || node.kind === 'uniform' || node.kind === 'attribute' || isAggregateInputKind(node.kind)) return []
  const allowed =
    node.kind === 'physicalMaterial' ? visiblePhysicalSections(node, props.drivenInputs) : null

  const groups: { name: string; items: Param[] }[] = []
  const map = new Map<string, Param[]>()

  for (const p of activeParams.value) {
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
  if (!props.drivenInputs.has('clipPosition')) return []
  const items = ['裁剪空间顶点']
  if (props.current.params.normalMode !== 'keep') {
    items.push(props.current.params.normalMode === 'flat' ? '切面法线同步' : '平滑法线同步')
  }
  return items
})

const canRemoveCurrent = computed(() => {
  if (!props.current) return false
  if (isAggregateOutputKind(props.current.kind)) return false
  if (!isOutputKind(props.current.kind)) return true
  return props.outputCount > 1
})

const isCurrentAggregateInstance = computed(() =>
  props.current ? isAggregateKind(props.current.kind) : false,
)

const isCurrentAggregateInput = computed(() =>
  props.current ? isAggregateInputKind(props.current.kind) : false,
)

const isCurrentAggregateOutput = computed(() =>
  props.current ? isAggregateOutputKind(props.current.kind) : false,
)

const aggregateInputOptions = computed(() => props.aggregateInputs ?? [])

const boundAggregateInput = computed(() => {
  if (!props.current || !isAggregateInputKind(props.current.kind)) return undefined
  const pk = typeof props.current.params.portKey === 'string' ? props.current.params.portKey : ''
  if (!pk) return undefined
  return aggregateInputOptions.value.find(p => p.key === pk)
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

const overloadSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  selectableSignatures.value.map(sig => ({
    value: sig.id,
    label: sig.label,
    disabled: sig.disabled,
  })),
)

const description = computed(() => {
  const node = props.current
  if (!node) return ''
  return definitionOf(node.kind).description || ''
})

function toggleSection(name: string): void {
  const next = new Set(foldedSections.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  foldedSections.value = next
}

function changeSignature(signatureId: string): void {
  if (props.current) {
    emit('change-signature', props.current.id, signatureId)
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

const widthControlTip = buildCustomPropertyTip({
  label: '维度 N',
  codeLabel: 'GenDim',
  color: '#38E8FF',
  description: '切换当前多态节点的标量或向量维度 N（1 维标量或 2 / 3 / 4 维向量），已连线约束下不兼容的维度自动禁用',
})

const scalarControlTip = buildCustomPropertyTip({
  label: '标量 T',
  codeLabel: 'Scalar',
  color: '#A78BFA',
  description: '切换当前多态节点的元素标量类型 T（f32 / i32 / u32 / bool），已连线约束下不兼容的类型自动禁用',
})

const overloadSelectTip = buildCustomPropertyTip({
  label: '目标重载',
  codeLabel: 'overload',
  color: '#38E8FF',
  description: '在当前连线兼容的候选具体 WGSL 函数签名重载之间手动切换',
})

const materialRefSelectTip = computed(() => {
  const isUni = props.current?.kind === 'uniform'
  const outType = activeSig.value?.output ?? (isUni ? 'scalar' : 'color')
  const def = boundMaterialDef.value
  return buildCustomPropertyTip({
    label: isUni ? '选择 Uniform' : '选择 Attribute',
    typeId: outType,
    description: def
      ? def.builtin
        ? `当前绑定内置${isUni ? ' Uniform' : '网格属性'}「${def.name}」：${def.description}`
        : `当前绑定材质配置中的自定义${isUni ? ' Uniform' : '顶点属性'}「${def.name}」，输出类型自动推断`
      : `下拉选择在「材质定义」中预先声明的${isUni ? ' Uniform 参数' : '网格顶点属性 Attribute'}，节点输出类型自动推断`,
  })
})

const aggregateInputRefTip = computed(() => {
  const port = boundAggregateInput.value
  const outType = activeSig.value?.output ?? 'scalar'
  const customDesc = port?.description?.trim()
  return buildCustomPropertyTip({
    label: '选择输入端口',
    typeId: outType,
    description: port
      ? customDesc
        ? `${customDesc}（绑定输入端口 ${port.key}，输出类型自动推断）`
        : `当前绑定自定义输入端口「${port.label}」（${port.key}），输出端口类型随接口定义自动推断`
      : '下拉选择在「节点接口」中预先声明的输入端口，节点输出类型自动推断',
  })
})

function onMaterialDefChange(refId: string): void {
  if (!props.current) return
  emit('bind-material-def', props.current.id, refId)
  emit('finish')
}

const aggregateInputSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  aggregateInputOptions.value.map(p => ({
    value: p.key,
    label: p.label,
    badge: portTypes[p.type].shader,
    description: p.description?.trim() ? `${p.key} · ${p.description.trim()}` : p.key,
    dotColor: portTypes[p.type].color,
  })),
)

function onAggregateInputChange(portKey: string): void {
  if (!props.current) return
  emit('bind-aggregate-input', props.current.id, portKey)
  emit('finish')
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
    <template v-if="current">
      <div v-if="selectedCount > 1" class="multi-select-banner">
        <span>已框选 {{ selectedCount }} 个节点</span>
        <button type="button" @click="emit('remove')">删除所选</button>
      </div>

      <div class="selected-node">
        <span class="selected-icon kind-icon" :style="{ '--node-color': definitionOf(current.kind).color }">
          <Icon :name="definitionOf(current.kind).icon ?? current.kind" :size="18" />
        </span>
        <div
          v-tip="{ text: nodeLabel(current), badge: `#${current.id}`, accent: definitionOf(current.kind).color }"
          class="selected-titles"
        >
          <strong>{{ nodeLabel(current) }}</strong>
          <small>{{ nodeSubtitle(current, boundMaterialDef?.name ?? boundAggregateInput?.label) }}</small>
        </div>
        <span class="selected-id">{{ definitionOf(current.kind).group }}</span>
      </div>

      <p v-if="description" class="node-description">{{ description }}</p>

      <!-- 紧凑 WGSL 签名与求值域条，多态泛型约束默认折叠释放首屏参数区 -->
      <div v-if="activeSignatureText" class="node-sig-strip" aria-label="节点 WGSL 签名与求值域">
        <div class="sig-main-row">
          <code
            v-tip="{ text: 'WGSL 函数签名', code: activeSignatureText, placement: 'left' }"
            class="sig-code"
          >{{ activeSignatureText }}</code>
          <span class="sig-badges">
            <em class="domain-chip" :class="{ spatial: isSpatial }">
              {{ isSpatial ? '逐像素' : '一致量' }}
            </em>
            <em v-if="isAnimatedNode" class="time-chip">动画</em>
          </span>
        </div>

        <details v-if="genericClauses.length" class="generic-details">
          <summary>查看泛型约束 ({{ genericClauses.length }})</summary>
          <div class="type-clause-list">
            <code v-for="(clause, idx) in genericClauses" :key="idx">{{ clause }}</code>
          </div>
        </details>
      </div>

      <div v-if="vectorControls" class="nt-controls" role="group" aria-label="向量聚合类型参数">
        <div v-if="vectorControls.widths.length" v-port-tip="widthControlTip" class="nt-row">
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
        <div v-if="vectorControls.scalars.length" v-port-tip="scalarControlTip" class="nt-row">
          <span>标量 T</span>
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
      <div v-else-if="selectableSignatures.length" v-port-tip="overloadSelectTip" class="signature-line">
        <span>目标重载</span>
        <StudioSelect
          class="signature-select-control"
          :model-value="activeSig?.id ?? ''"
          :options="overloadSelectOptions"
          aria-label="目标类型"
          align="right"
          :menu-min-width="220"
          :searchable="overloadSelectOptions.length > 8"
          search-placeholder="筛选签名重载…"
          mono
          @change="changeSignature"
        />
      </div>

      <!-- MRT 多目标与顶点着色器连接状态（未连颜色告警统一由上方视窗提示，不在此重复） -->
      <div
        v-if="current.kind === 'mrtOutput' && drivenInputs.has('color')"
        class="mrt-status-banner"
      >
        <Icon name="link" :size="14" />
        <span>已激活 {{ mrtConnectedLabels.length }} 路 MRT 目标（{{ mrtConnectedLabels.join(' · ') }}）</span>
      </div>

      <div
        v-else-if="current.kind === 'vertexOutput'"
        class="mrt-status-banner"
        :class="{ warning: vertexConnectedLabels.length === 0 }"
      >
        <Icon name="link" :size="14" />
        <span v-if="vertexConnectedLabels.length === 0">
          未连接裁剪空间顶点：将 vec4 齐次裁剪坐标（如「坐标转裁剪空间」）连入本节点即可联合编译
        </span>
        <span v-else>
          已激活顶点输出（{{ vertexConnectedLabels.join(' · ') }}），与片元输出联合编译生效
        </span>
      </div>

      <div v-if="isMaterialBoundNode" class="material-ref-box">
        <div class="param-title">
          <strong>{{ current.kind === 'uniform' ? '绑定预定义 Uniform' : '绑定预定义 Attribute' }}</strong>
          <span class="readonly-hint">自动推断</span>
        </div>

        <div v-port-tip="materialRefSelectTip" class="signature-line material-ref-select">
          <span>{{ current.kind === 'uniform' ? 'Uniform' : 'Attribute' }}</span>
          <MaterialDefSelect
            class="signature-select-control"
            :kind="current.kind === 'uniform' ? 'uniform' : 'attribute'"
            :model-value="boundMaterialDef ? boundMaterialDef.id : ''"
            :custom-uniforms="customUniforms"
            :custom-attributes="customAttributes"
            :aria-label="current.kind === 'uniform' ? '选择预定义 Uniform' : '选择预定义 Attribute'"
            @change="onMaterialDefChange"
          />
        </div>

        <div v-if="boundMaterialDef && boundMaterialDef.builtin" class="builtin-desc-note">
          <span class="builtin-tag">内置</span>
          <span>{{ boundMaterialDef.description }}</span>
        </div>

        <button type="button" class="jump-material-defs" @click="emit('open-material-defs')">
          <Icon name="layers" :size="13" />
          <span>前往「材质定义」管理 {{ current.kind === 'uniform' ? 'Uniform' : 'Attribute' }}</span>
          <Icon name="arrow-up-right" :size="13" />
        </button>
      </div>

      <div v-if="isCurrentAggregateInstance" class="aggregate-action-box">
        <button
          type="button"
          class="jump-material-defs"
          @click="emit('enter-aggregate', aggregateIdFromKind(current.kind))"
        >
          <Icon name="edit" :size="13" />
          <span>进入编辑自定义节点内部纯运算子图</span>
          <Icon name="arrow-up-right" :size="13" />
        </button>
      </div>

      <div v-if="isCurrentAggregateInput" class="material-ref-box">
        <div class="param-title">
          <strong>绑定自定义输入端口</strong>
          <span class="readonly-hint">自动推断</span>
        </div>

        <div v-port-tip="aggregateInputRefTip" class="signature-line material-ref-select">
          <span>输入端口</span>
          <StudioSelect
            class="signature-select-control"
            :model-value="boundAggregateInput ? boundAggregateInput.key : ''"
            :options="aggregateInputSelectOptions"
            placeholder="请选择输入端口…"
            aria-label="选择自定义输入端口"
            :warning="!boundAggregateInput"
            align="right"
            :menu-min-width="236"
            :searchable="aggregateInputSelectOptions.length > 6"
            search-placeholder="搜索输入端口…"
            @change="onAggregateInputChange"
          />
        </div>

        <div v-if="boundAggregateInput?.description?.trim()" class="builtin-desc-note">
          <span class="builtin-tag">说明</span>
          <span>{{ boundAggregateInput.description.trim() }}</span>
        </div>

        <div
          v-if="boundAggregateInput?.previewSource && boundAggregateInput.previewSource !== 'default'"
          class="builtin-desc-note"
        >
          <span class="builtin-tag">预览模拟</span>
          <span>
            独立预览时注入模拟{{
              boundAggregateInput.previewSource === 'uv'
                ? '二维坐标 (UV)'
                : boundAggregateInput.previewSource === 'position'
                  ? '三维坐标'
                  : '动画时钟'
            }}
          </span>
        </div>

        <div class="agg-anchor-btns">
          <button type="button" class="jump-material-defs" @click="emit('open-aggregate-panel')">
            <Icon name="aggregate" :size="13" />
            <span>前往「节点接口」管理输入端口</span>
            <Icon name="arrow-up-right" :size="13" />
          </button>
          <button
            type="button"
            class="quick-port-btn"
            @click="emit('quick-add-aggregate-port', 'input')"
          >
            <Icon name="plus" :size="12" />
            <span>快速新增输入端口</span>
          </button>
        </div>
      </div>

      <div v-if="isCurrentAggregateOutput" class="aggregate-action-box">
        <div class="mrt-status-banner">
          <Icon name="aggregateOutput" :size="14" />
          <span>
            专属自定义输出节点：将内部纯运算结果连接至此节点的各端口，即对外暴露为自定义节点输出。
          </span>
        </div>
        <div class="agg-anchor-btns">
          <button
            type="button"
            class="jump-material-defs"
            @click="emit('open-aggregate-panel')"
          >
            <Icon name="aggregate" :size="13" />
            <span>管理自定义输出端口</span>
            <Icon name="arrow-up-right" :size="13" />
          </button>
          <button
            type="button"
            class="quick-port-btn"
            @click="emit('quick-add-aggregate-port', 'output')"
          >
            <Icon name="plus" :size="12" />
            <span>快速新增输出端口</span>
          </button>
        </div>
      </div>

      <template v-if="paramSections.length">
        <div class="param-title">
          <strong>节点参数</strong>
          <button v-tip="'恢复默认参数'" class="reset" @click="emit('reset')">
            <Icon name="reset" :size="12" />
            重置默认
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
              :node-kind="current.kind"
              :node-title="nodeLabel(current)"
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

      <button v-if="canRemoveCurrent" class="remove-node" @click="emit('remove')">
        <Icon name="trash" :size="13" />
        删除此节点
      </button>
    </template>

    <!-- 未选中节点时的极简引导态 -->
    <div v-else class="inspector-empty">
      <p>单击画布中任意节点可检视其签名并调节参数，双击空白区域可快速检索节点。</p>
      <ul>
        <li><kbd>/</kbd> 检索节点</li>
        <li><kbd>F</kbd> 适应画布</li>
        <li><kbd>G</kbd> 星座星河</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.selected-titles {
  min-width: 0;
}
.selected-titles strong,
.selected-titles small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-sig-strip {
  display: grid;
  gap: 6px;
  margin: 0 0 11px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  background: #080c14;
  border: 1px solid var(--border);
}
.sig-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.sig-code {
  font: 10.5px/1.35 var(--mono);
  color: #dff3ff;
  overflow-wrap: anywhere;
  min-width: 0;
}
.sig-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.domain-chip,
.time-chip {
  font-style: normal;
  font: 600 9.5px/1.35 var(--mono);
  padding: 1px 5px;
  border-radius: 3px;
  white-space: nowrap;
}
.domain-chip {
  background: rgba(46, 229, 157, 0.1);
  border: 1px solid rgba(46, 229, 157, 0.28);
  color: #8af4ca;
}
.domain-chip.spatial {
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.28);
  color: var(--accent-strong);
}
.time-chip {
  background: rgba(129, 140, 248, 0.14);
  border: 1px solid rgba(129, 140, 248, 0.34);
  color: #c7d2fe;
}
.generic-details {
  border-top: 1px solid var(--border-subtle);
  padding-top: 5px;
}
.generic-details summary {
  cursor: pointer;
  font-size: 10.5px;
  color: var(--text-3);
  user-select: none;
}
.generic-details summary:hover {
  color: var(--text-2);
}
.type-clause-list {
  display: grid;
  gap: 3px;
  margin-top: 5px;
}
.type-clause-list code {
  font: 10px/1.4 var(--mono);
  color: var(--accent);
  overflow-wrap: anywhere;
}
.param-section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-top: 9px;
  margin-bottom: 5px;
  padding: 4px 7px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
.param-section-head:hover {
  background: var(--raised);
  color: var(--text-1);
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
  margin-top: 6px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  background: rgba(34, 211, 238, 0.08);
  border: 1px solid rgba(56, 232, 255, 0.26);
  color: #c5f4ff;
  font-size: 11px;
  line-height: 1.48;
}
.mrt-status-banner.warning {
  background: rgba(246, 189, 75, 0.09);
  border-color: rgba(246, 189, 75, 0.34);
  color: #f8da94;
}
.material-ref-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
}
.readonly-hint {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.26);
  color: var(--accent);
  font: 10px var(--mono);
}
.signature-select-control {
  flex: 0 1 68%;
  min-width: 132px;
}
.builtin-desc-note {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 4px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
}
.builtin-tag {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.28);
  color: var(--accent);
  font: 10px var(--mono);
}
.jump-material-defs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.3);
  color: #d6f9ff;
  font-size: 11.5px;
  text-align: left;
}
.jump-material-defs span {
  flex: 1;
}
.jump-material-defs:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.aggregate-action-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.agg-anchor-btns {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.quick-port-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  width: 100%;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px dashed rgba(56, 232, 255, 0.34);
  color: var(--text-1);
  font-size: 11.5px;
}
.quick-port-btn:hover {
  background: var(--accent-bg);
  border-color: var(--accent-border);
}
.inspector-empty {
  padding: 12px;
  border-radius: var(--radius-md);
  background: #080c14;
  border: 1px solid var(--border-subtle);
}
.inspector-empty p {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
}
.inspector-empty ul {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.inspector-empty li {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-3);
}
.inspector-empty kbd {
  font: 10px var(--mono);
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--accent);
}
</style>
