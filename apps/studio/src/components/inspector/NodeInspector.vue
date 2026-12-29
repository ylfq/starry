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
  isOutputKind,
  nodeLabel,
  nodeSignature,
  nodeSubtitle,
  paramsOf,
  visiblePhysicalSections,
  visibleSampleTextureParamKeys,
  type Param,
} from '../../graph'
import { wgslSolver } from '../../adapters/wgslTypeDomain'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import { portTypes } from '../../adapters/PortTypes'
import { useEditorContext } from '../../editor/state/editorContext'
import Icon from '../common/Icon.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import FrameInspector from './FrameInspector.vue'
import InspectorParamItem from './InspectorParamItem.vue'
import InspectorSignatureControls from './InspectorSignatureControls.vue'
import MaterialDefSelect from './MaterialDefSelect.vue'

const { editor, shell, actions } = useEditorContext()

const foldedSections = ref<Set<string>>(new Set())

const current = editor.current
const drivenInputs = editor.drivenInputs

// ==================== 当前节点签名、参数分组与连接摘要 ====================

const activeParams = computed(() => (current.value ? paramsOf(current.value) : []))
const activeSig = computed(() => (current.value ? nodeSignature(current.value) : undefined))
const activeSignatureText = computed(() => (activeSig.value ? formatSignature(activeSig.value) : ''))

const aggregateInputOptions = computed(() => editor.activeAggregate.value?.inputs ?? [])

const boundAggregateInput = computed(() => {
  const node = current.value
  if (!node || !isAggregateInputKind(node.kind)) return undefined
  const pk = typeof node.params.portKey === 'string' ? node.params.portKey : ''
  if (!pk) return undefined
  return aggregateInputOptions.value.find(p => p.key === pk)
})

const isAnimatedNode = computed(() => {
  const node = current.value
  if (!node) return false
  if (definitionOf(node.kind).animated) return true
  if (isAggregateInputKind(node.kind) && boundAggregateInput.value?.previewSource === 'time') return true
  return false
})

/** 按 `param.section` 归组参数，并对 `physicalMaterial` / `sampleTexture` 按当前模式动态过滤可见项。 */
const paramSections = computed(() => {
  const node = current.value
  if (!node || node.kind === 'uniform' || node.kind === 'attribute' || isAggregateInputKind(node.kind)) return []
  const allowed =
    node.kind === 'physicalMaterial' ? visiblePhysicalSections(node, drivenInputs.value) : null
  const allowedParamKeys =
    node.kind === 'sampleTexture' ? visibleSampleTextureParamKeys(node, drivenInputs.value) : null

  const groups: { name: string; items: Param[] }[] = []
  const map = new Map<string, Param[]>()

  for (const p of activeParams.value) {
    if (isOutputKind(node.kind) && p.key === 'alphaCutoff' && node.params.alphaMode !== 'mask') {
      continue
    }
    if (allowedParamKeys && !allowedParamKeys.has(p.key)) continue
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
  if (current.value?.kind !== 'mrtOutput') return []
  const items: string[] = []
  if (drivenInputs.value.has('color')) items.push('Target 0')
  if (drivenInputs.value.has('mrt1')) items.push('MRT 1')
  if (drivenInputs.value.has('mrt2')) items.push('MRT 2')
  if (drivenInputs.value.has('mrt3')) items.push('MRT 3')
  return items
})

const vertexConnectedLabels = computed(() => {
  if (current.value?.kind !== 'vertexOutput') return []
  if (!drivenInputs.value.has('clipPosition')) return []
  const items = ['裁剪空间顶点']
  if (current.value.params.normalMode !== 'keep') {
    items.push(current.value.params.normalMode === 'flat' ? '切面法线同步' : '平滑法线同步')
  }
  return items
})

const canRemoveCurrent = computed(() => {
  if (!current.value) return false
  if (isAggregateOutputKind(current.value.kind)) return false
  if (!isOutputKind(current.value.kind)) return true
  return editor.outputNodeCount.value > 1
})

const isCurrentAggregateInstance = computed(() =>
  current.value ? isAggregateKind(current.value.kind) : false,
)
const isCurrentAggregateInput = computed(() =>
  current.value ? isAggregateInputKind(current.value.kind) : false,
)
const isCurrentAggregateOutput = computed(() =>
  current.value ? isAggregateOutputKind(current.value.kind) : false,
)

const genericClauses = computed<readonly string[]>(() => {
  const node = current.value
  if (!node) return []
  const def = definitionOf(node.kind)
  if (!def.isPolymorphic || !def.overloadable) return []
  return def.scheme.clauses.map(clause => wgslSolver.formatClause(clause))
})

const description = computed(() => (current.value ? definitionOf(current.value.kind).description || '' : ''))

function toggleSection(name: string): void {
  const next = new Set(foldedSections.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  foldedSections.value = next
}

// ==================== 材质级 Uniform/Attribute 与聚合输入绑定 ====================

const isMaterialBoundNode = computed(
  () => current.value?.kind === 'uniform' || current.value?.kind === 'attribute',
)

const boundMaterialDef = computed(() => {
  const node = current.value
  const id = node && typeof node.params.refId === 'string' ? node.params.refId : ''
  if (!id || !node) return undefined
  return node.kind === 'uniform'
    ? editor.materialUniforms.value.find(u => u.id === id)
    : node.kind === 'attribute'
      ? editor.materialAttributes.value.find(a => a.id === id)
      : undefined
})

const materialRefSelectTip = computed(() => {
  const isUni = current.value?.kind === 'uniform'
  const outType = activeSig.value?.output ?? (isUni ? 'scalar' : 'color')
  const def = boundMaterialDef.value
  return buildCustomPropertyTip({
    label: isUni ? '选择自定义输入' : '选择自定义几何属性',
    typeId: outType,
    description: def
      ? `当前绑定材质定义中的${isUni ? '自定义输入' : '自定义几何属性'}「${def.name}」，输出类型自动推断`
      : `下拉选择在「材质定义」中创建的${isUni ? '自定义输入' : '自定义几何属性'}，节点输出类型自动推断`,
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

const aggregateInputSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  aggregateInputOptions.value.map(p => ({
    value: p.key,
    label: p.label,
    badge: portTypes[p.type].shader,
    description: p.description?.trim() ? `${p.key} · ${p.description.trim()}` : p.key,
    dotColor: portTypes[p.type].color,
  })),
)

function onMaterialDefChange(refId: string): void {
  if (!current.value) return
  editor.bindNodeMaterialDef(current.value.id, refId)
  editor.endTransaction()
}

function quickCreateAndBindMaterialDef(mode: 'uniform-scalar' | 'uniform-texture' | 'attribute'): void {
  if (!current.value) return
  const nodeId = current.value.id
  const createdId =
    mode === 'attribute'
      ? editor.addMaterialAttribute()
      : editor.addMaterialUniform(mode === 'uniform-texture' ? { type: 'texture2d' } : undefined)
  if (createdId) {
    editor.bindNodeMaterialDef(nodeId, createdId)
    editor.endTransaction()
  }
}

function onAggregateInputChange(portKey: string): void {
  if (!current.value) return
  editor.bindNodeAggregateInput(current.value.id, portKey)
  editor.endTransaction()
}
</script>

<template>
  <section class="properties">
    <FrameInspector
      v-if="editor.selectedFrame.value"
      :frame="editor.selectedFrame.value"
      @update="(patch, txKey) => editor.updateFrameMeta(editor.selectedFrame.value!.id, patch, txKey)"
      @finish="editor.endTransaction()"
      @remove="actions.remove()"
    />
    <template v-else-if="current">
      <div v-if="editor.selectedIds.value.size > 1" class="multi-select-banner">
        <span>已框选 {{ editor.selectedIds.value.size }} 个节点</span>
        <button type="button" @click="actions.remove()">删除所选</button>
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

      <div v-if="activeSignatureText" class="node-sig-strip" aria-label="节点 WGSL 签名与求值域">
        <div class="sig-main-row">
          <code
            v-tip="{ text: 'WGSL 函数签名', code: activeSignatureText, placement: 'left' }"
            class="sig-code"
          >{{ activeSignatureText }}</code>
          <span class="sig-badges">
            <em class="domain-chip" :class="{ spatial: actions.currentIsSpatial.value }">
              {{ actions.currentIsSpatial.value ? '逐像素' : '一致量' }}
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

      <InspectorSignatureControls
        :node="current"
        :active-sig="activeSig"
        :compatible-signatures="editor.compatibleNodeSignatures.value"
        @change="editor.setNodeSignature(current.id, $event)"
      />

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
          <strong>{{ current.kind === 'uniform' ? '绑定自定义输入' : '绑定自定义几何属性' }}</strong>
          <span class="readonly-hint">自动推断</span>
        </div>

        <div v-port-tip="materialRefSelectTip" class="signature-line material-ref-select">
          <span>{{ current.kind === 'uniform' ? '自定义输入' : '自定义属性' }}</span>
          <MaterialDefSelect
            class="signature-select-control"
            :kind="current.kind === 'uniform' ? 'uniform' : 'attribute'"
            :model-value="boundMaterialDef ? boundMaterialDef.id : ''"
            :custom-uniforms="editor.materialUniforms.value"
            :custom-attributes="editor.materialAttributes.value"
            :aria-label="current.kind === 'uniform' ? '选择自定义输入' : '选择自定义几何属性'"
            @change="onMaterialDefChange"
          />
        </div>

        <div class="agg-anchor-btns">
          <div v-if="current.kind === 'uniform'" class="quick-def-row">
            <button
              type="button"
              class="quick-port-btn"
              @click="quickCreateAndBindMaterialDef('uniform-scalar')"
            >
              <Icon name="plus" :size="12" />
              <span>新建数值输入</span>
            </button>
            <button
              type="button"
              class="quick-port-btn"
              @click="quickCreateAndBindMaterialDef('uniform-texture')"
            >
              <Icon name="imageTexture" :size="12" />
              <span>新建贴图输入</span>
            </button>
          </div>
          <button
            v-else
            type="button"
            class="quick-port-btn"
            @click="quickCreateAndBindMaterialDef('attribute')"
          >
            <Icon name="plus" :size="12" />
            <span>快速新建自定义几何属性</span>
          </button>

          <button type="button" class="jump-material-defs" @click="shell.inspectorTab.value = 'material'">
            <Icon name="layers" :size="13" />
            <span>前往「材质定义」管理{{ current.kind === 'uniform' ? '自定义输入' : '自定义几何属性' }}</span>
            <Icon name="arrow-up-right" :size="13" />
          </button>
        </div>
      </div>

      <div v-if="isCurrentAggregateInstance" class="aggregate-action-box">
        <button
          type="button"
          class="jump-material-defs"
          @click="actions.enterAggregate(aggregateIdFromKind(current.kind))"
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
          <button type="button" class="jump-material-defs" @click="shell.inspectorTab.value = 'aggregate'">
            <Icon name="aggregate" :size="13" />
            <span>前往「节点接口」管理输入端口</span>
            <Icon name="arrow-up-right" :size="13" />
          </button>
          <button
            type="button"
            class="quick-port-btn"
            @click="actions.quickAddAggregatePort('input')"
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
            @click="shell.inspectorTab.value = 'aggregate'"
          >
            <Icon name="aggregate" :size="13" />
            <span>管理自定义输出端口</span>
            <Icon name="arrow-up-right" :size="13" />
          </button>
          <button
            type="button"
            class="quick-port-btn"
            @click="actions.quickAddAggregatePort('output')"
          >
            <Icon name="plus" :size="12" />
            <span>快速新增输出端口</span>
          </button>
        </div>
      </div>

      <template v-if="paramSections.length">
        <div class="param-title">
          <strong>节点参数</strong>
          <button v-tip="'恢复默认参数'" class="reset" @click="actions.resetCurrent()">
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
              :driven-state="actions.drivenStates.value.get(field.key)"
              :assets="editor.doc.value.assets"
              @edit="editor.editNodeParam(current.id, field.key, $event)"
              @upload-asset="actions.uploadAsset(current.id, field.key, $event)"
              @finish="editor.endTransaction()"
            />
          </div>
        </template>
      </template>

      <button v-if="canRemoveCurrent" class="remove-node" @click="actions.remove()">
        <Icon name="trash" :size="13" />
        删除此节点
      </button>
    </template>

    <div v-else class="inspector-empty">
      <p>单击画布中任意节点可检视其签名并调节参数，双击空白区域可快速检索节点。</p>
      <ul>
        <li><kbd>/</kbd> 检索节点</li>
        <li><kbd>F</kbd> 适应画布</li>
        <li><kbd>G</kbd> 切换星图</li>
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
.quick-def-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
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
