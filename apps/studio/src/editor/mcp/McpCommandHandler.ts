/**
 * 繁星（Starry）浏览器端 MCP 命令执行器。
 * 将 `@starry/mcp-server` 经本地桥接发来的 26 个强类型 RPC 指令映射到实时 `useGraphEditor`、
 * `GPUService`、预览视窗与文档校验/导出服务，保证与工作台人工交互遵循完全一致的规则与撤销栈语义。
 */

import { nextTick, type ComputedRef, type Ref } from 'vue'
import type {
  BridgeMethod,
  BridgeMethodMap,
  WorkspaceStateResult,
} from '@starry/mcp-server/protocol'
import {
  clampExposure,
  generateTslModuleCode,
  isToneMappingMode,
  type GPUService,
  type PreviewChannel,
  type PreviewMode,
  type ToneMappingMode,
} from '../../gpu'
import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  aggregateIdFromKind,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  collectTransitiveAggregateIds,
  compatibleSignatures,
  definitionOf,
  hasSignature,
  isAggregateAnchorKind,
  isAggregateKind,
  isAggregatePortMathType,
  isAllowedInAggregate,
  isAttributeMathType,
  isKind,
  isOutputAnchorKind,
  isOutputKind,
  isTextureColorSpace,
  isTextureFilterMode,
  isTextureWrapMode,
  isUniformValueType,
  isValidParamValue,
  makeNode,
  nodeLabel,
  nodeSignature,
  paramsOf,
  resolveGraphDetailed,
  tryConnectEdges,
  wouldAggregateCreateCycle,
  type AggregatePreviewSource,
  type Edge,
  type GNode,
  type Graph,
  type MaterialUniformType,
  type MaterialUniformValue,
  type OutputKind,
  type ParamValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import type { MathType } from '../../math'
import { sanitizeFileStem } from '../../utils/download'
import {
  DOCUMENT_SCHEMA_VERSION,
  parseDocumentDetailed,
  serializeDocument,
  serializeDocumentWithAssets,
  type DocumentState,
} from '../document/DocumentCodec'
import { MAX_AGGREGATES } from '../document/DocumentLimits'
import { applyLockedNodeSignature, syncUniformNodeParams } from '../state/helpers'
import type { GraphEditorState } from '../state/useGraphEditor'
import { computeGraphAutoLayout } from './GraphAutoLayout'
import {
  serializeActiveGraph,
  serializeAggregateSummary,
  serializeGraphNode,
  serializeMaterialDefs,
  serializeNodeCatalogSearch,
  serializeNodeSpec,
} from './McpCatalogSerializer'

/** 浏览器端 MCP 命令执行器所需的实时工作室依赖集合。 */
export interface McpCommandHandlerDeps {
  readonly sessionId: string
  readonly editor: GraphEditorState
  readonly gpu: GPUService
  readonly mode: Ref<PreviewMode>
  readonly previewChannel: Ref<PreviewChannel>
  readonly envIntensity: Ref<number>
  readonly toneMapping: Ref<ToneMappingMode>
  readonly exposure: Ref<number>
  readonly aggregateOutputPort: Ref<string>
  readonly hasMrtOutput: ComputedRef<boolean>
  readonly hasVertexOutput: ComputedRef<boolean>
  readonly hasTimeNode: ComputedRef<boolean>
  readonly presentOutputs: ComputedRef<readonly OutputKind[]>
  readonly materialColorConnected: ComputedRef<boolean>
  readonly playing: Ref<boolean>
  readonly seconds: Ref<number>
  readonly play: (state: boolean) => void
  readonly seek: (seconds: number) => void
  readonly selectOutputTarget: (kind: OutputKind) => void
  readonly centerPoint: () => { x: number; y: number }
  readonly fitCanvas: (animate?: boolean) => void
  readonly setPreviewCamera: (pose: {
    yaw?: number | undefined
    pitch?: number | undefined
    zoom?: number | undefined
    reset?: boolean | undefined
  }) => void
  readonly importDocument: (next: DocumentState) => void
  readonly createNewMaterialDoc: () => void
  readonly createNewMrtMaterialDoc: () => void
  readonly createNewAggregateDoc: () => void
  readonly enterAggregate: (id: string) => void
  readonly exitAggregate: (toDepth?: number) => void
  readonly notify: (message: string) => void
}

function resolveUniformRefInput(
  raw: string | undefined,
  customUniforms: readonly { id: string; name: string }[],
): string | undefined {
  if (!raw) return undefined
  if (customUniforms.some(u => u.id === raw)) return raw
  const byCustomName = customUniforms.find(u => u.name === raw)
  if (byCustomName) return byCustomName.id
  const builtinHit = BUILTIN_MATERIAL_UNIFORMS.find(u => u.id === raw || u.name === raw)
  if (builtinHit) {
    throw new Error(
      `「${raw}」属于引擎内置参数，uniform（自定义输入）节点仅支持绑定自定义输入；请改用对应具名纯输出节点（time / viewportInfo / cameraInfo / modelInfo）。`,
    )
  }
  return raw
}

function resolveAttributeRefInput(
  raw: string | undefined,
  customAttributes: readonly { id: string; name: string }[],
): string | undefined {
  if (!raw) return undefined
  if (customAttributes.some(a => a.id === raw)) return raw
  const byCustomName = customAttributes.find(a => a.name === raw)
  if (byCustomName) return byCustomName.id
  const builtinHit = BUILTIN_MATERIAL_ATTRIBUTES.find(a => a.id === raw || a.name === raw)
  if (builtinHit) {
    throw new Error(
      `「${raw}」属于内置网格顶点属性，attribute（自定义几何属性）节点仅支持绑定自定义几何属性；请改用「geometry（网格几何）」或「uv（UV 坐标）」节点。`,
    )
  }
  return raw
}

function coerceParamValue(param: ReturnType<typeof paramsOf>[number], raw: unknown): ParamValue | null {
  if (isValidParamValue(param, raw)) return raw
  // 容忍单数值赋给标量或合法颜色字符串大小写，其余严格拒绝
  if (param.type === 'color' && typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw.trim())) {
    return raw.trim()
  }
  return null
}

/** 创建浏览器端全量 MCP RPC 分发器。 */
export function createMcpCommandHandler(deps: McpCommandHandlerDeps) {
  const { editor, gpu } = deps

  function buildWorkspaceState(): WorkspaceStateResult {
    return {
      sessionId: deps.sessionId,
      docName: editor.doc.value.name,
      docMode: editor.docMode.value,
      activeMode: editor.activeMode.value,
      activeAggregateId: editor.activeAggregateId.value,
      activeAggregateName: editor.activeAggregate.value?.name ?? null,
      breadcrumbs: editor.editBreadcrumbs.value.map(b => ({ depth: b.depth, label: b.label })),
      nodeCount: editor.graph.value.nodes.length,
      edgeCount: editor.graph.value.edges.length,
      selectedNodeId: editor.selected.value,
      selectedNodeIds: [...editor.selectedIds.value],
      activeOutputKind: gpu.activeOutputKind.value,
      presentOutputs: [...deps.presentOutputs.value],
      hasMrtOutput: deps.hasMrtOutput.value,
      hasVertexOutput: deps.hasVertexOutput.value,
      materialColorConnected: deps.materialColorConnected.value,
      uniformCount: editor.materialUniforms.value.length,
      attributeCount: editor.materialAttributes.value.length,
      aggregateCount: editor.docAggregates.value.length,
      canUndo: editor.canUndo.value,
      canRedo: editor.canRedo.value,
      gpuStatus: gpu.ctx.status.value,
      compilingCount: gpu.compilingNodes.value.size + (gpu.mainCompiling.value ? 1 : 0),
      lastError: gpu.ctx.lastError.value,
      preview: {
        mode: deps.mode.value,
        channel: deps.previewChannel.value,
        envIntensity: deps.envIntensity.value,
        toneMapping: deps.toneMapping.value,
        exposure: deps.exposure.value,
        aggregateOutputPort: deps.aggregateOutputPort.value,
        hasTimeNode: deps.hasTimeNode.value,
        playing: deps.playing.value,
        seconds: deps.seconds.value,
      },
    }
  }

  function currentGraphSnapshot(includeReadouts = true) {
    return serializeActiveGraph({
      rawGraph: editor.graph.value,
      resolvedGraph: editor.resolved.value,
      mode: editor.activeMode.value,
      activeAggregate: editor.activeAggregate.value,
      uniforms: editor.materialUniforms.value,
      attributes: editor.materialAttributes.value,
      readouts: includeReadouts ? gpu.readoutKernel.values.value : undefined,
    })
  }

  function serializeSingleNode(nodeId: string) {
    const resolvedNode = editor.resolved.value.nodes.find(n => n.id === nodeId)
    if (!resolvedNode) {
      throw new Error(`节点「${nodeId}」不存在`)
    }
    const rawNode = editor.graph.value.nodes.find(n => n.id === nodeId)
    const connected = new Set(editor.resolved.value.edges.filter(e => e.to === nodeId).map(e => e.input))
    const uniformNames = new Map(editor.materialUniforms.value.map(u => [u.id, u.name]))
    const attributeNames = new Map(editor.materialAttributes.value.map(a => [a.id, a.name]))
    return serializeGraphNode(
      resolvedNode,
      rawNode,
      connected,
      uniformNames,
      attributeNames,
      gpu.readoutKernel.values.value[nodeId],
    )
  }

  function listAggregatesPayload() {
    const docIds = new Set(editor.docAggregates.value.map(a => a.id))
    const libIds = new Set(editor.libraryAggregates.value.map(a => a.id))
    const aggregates = editor.availableAggregates.value.map(agg => {
      const inDoc = docIds.has(agg.id)
      const inLib = libIds.has(agg.id)
      const scope: 'document' | 'library' | 'both' = inDoc && inLib ? 'both' : inDoc ? 'document' : 'library'
      return serializeAggregateSummary(agg, scope)
    })
    return {
      activeAggregateId: editor.activeAggregateId.value,
      breadcrumbs: editor.editBreadcrumbs.value.map(b => ({ depth: b.depth, label: b.label })),
      aggregates,
    }
  }

  async function execute<M extends BridgeMethod>(
    method: M,
    rawParams: unknown,
  ): Promise<BridgeMethodMap[M]['result']> {
    const params = (rawParams ?? {}) as BridgeMethodMap[M]['params']

    switch (method) {
      case 'get_workspace_state':
        return buildWorkspaceState() as BridgeMethodMap[M]['result']

      case 'search_nodes': {
        const p = params as BridgeMethodMap['search_nodes']['params']
        return serializeNodeCatalogSearch({
          query: p.query,
          domain: p.domain,
          category: p.category,
          mode: p.mode ?? editor.activeMode.value,
          limit: p.limit,
          docAggregates: editor.docAggregates.value,
          libraryAggregates: editor.libraryAggregates.value,
          activeAggregateId: editor.activeAggregateId.value,
        }) as BridgeMethodMap[M]['result']
      }

      case 'get_node_spec': {
        const p = params as BridgeMethodMap['get_node_spec']['params']
        return serializeNodeSpec(p.kind, p.signature) as BridgeMethodMap[M]['result']
      }

      case 'check_connection_compatibility': {
        const p = params as BridgeMethodMap['check_connection_compatibility']['params']
        if (p.from && p.to && p.input) {
          const check = tryConnectEdges(editor.graph.value, p.from, p.to, p.input, p.output)
          return (
            check.ok
              ? { ok: true, message: '连线类型兼容，可直接连接' }
              : { ok: false, message: check.diagnostic.message }
          ) as BridgeMethodMap[M]['result']
        }
        if (p.nodeId && p.direction) {
          const pending =
            p.direction === 'in'
              ? { id: p.nodeId, input: p.portKey ?? '' }
              : { id: p.nodeId, ...(p.portKey ? { output: p.portKey } : {}) }
          const compat = editor.compatiblePorts(pending)
          const nodeById = new Map(editor.resolved.value.nodes.map(n => [n.id, n]))
          const list: {
            readonly nodeId: string
            readonly nodeKind: string
            readonly nodeLabel: string
            readonly direction: 'in' | 'out'
            readonly portKey?: string | undefined
          }[] = []
          for (const key of compat) {
            const firstColon = key.indexOf(':')
            const secondColon = key.indexOf(':', firstColon + 1)
            if (firstColon < 0 || secondColon < 0) continue
            const dir = key.slice(0, firstColon) as 'in' | 'out'
            const targetId = key.slice(firstColon + 1, secondColon)
            const portKey = key.slice(secondColon + 1)
            const node = nodeById.get(targetId)
            if (!node) continue
            list.push({
              nodeId: targetId,
              nodeKind: node.kind,
              nodeLabel: nodeLabel(node),
              direction: dir,
              ...(portKey ? { portKey } : {}),
            })
          }
          return {
            ok: true,
            message: `找到 ${list.length} 个类型兼容端口`,
            compatiblePorts: list,
          } as BridgeMethodMap[M]['result']
        }
        throw new Error('请传入 (from + to + input) 进行试连线校验，或传入 (nodeId + direction) 查询兼容端口。')
      }

      case 'get_graph': {
        const p = params as BridgeMethodMap['get_graph']['params']
        return currentGraphSnapshot(p.includeReadouts !== false) as BridgeMethodMap[M]['result']
      }

      case 'add_node': {
        const p = params as BridgeMethodMap['add_node']['params']
        if (!isKind(p.kind)) {
          throw new Error(`未知节点类型「${p.kind}」，请先调用 search_nodes 查询可用 kind。`)
        }
        const exact = p.x !== undefined && p.y !== undefined
        const pos = exact ? { x: p.x!, y: p.y! } : deps.centerPoint()
        let initialRef: string | undefined = p.portKey
        if (p.kind === 'uniform') {
          initialRef = resolveUniformRefInput(p.refId, editor.materialUniforms.value)
        } else if (p.kind === 'attribute') {
          initialRef = resolveAttributeRefInput(p.refId, editor.materialAttributes.value)
        }
        const prevSelected = editor.selected.value
        const outcome = editor.addNode(p.kind, pos, exact, p.signature, initialRef)
        if (!outcome.ok) {
          throw new Error(outcome.reason)
        }
        const warnings: string[] = []
        if (p.params) {
          const active = editor.resolved.value.nodes.find(n => n.id === outcome.nodeId)
          if (active) {
            const specByKey = new Map(paramsOf(active).map(spec => [spec.key, spec]))
            for (const [k, rawVal] of Object.entries(p.params)) {
              if (k === 'refId' && (p.kind === 'uniform' || p.kind === 'attribute')) {
                const resolvedRef =
                  p.kind === 'uniform'
                    ? resolveUniformRefInput(String(rawVal), editor.materialUniforms.value)
                    : resolveAttributeRefInput(String(rawVal), editor.materialAttributes.value)
                editor.bindNodeMaterialDef(outcome.nodeId, resolvedRef ?? '')
                continue
              }
              if (k === 'portKey' && p.kind === AGGREGATE_INPUT_KIND) {
                editor.bindNodeAggregateInput(outcome.nodeId, String(rawVal))
                continue
              }
              const spec = specByKey.get(k)
              if (!spec) {
                warnings.push(`节点「${p.kind}」不含参数「${k}」，已忽略`)
                continue
              }
              const coerced = coerceParamValue(spec, rawVal)
              if (coerced === null) {
                warnings.push(`参数「${k}」的值无效，已保留默认值`)
                continue
              }
              editor.editNodeParam(outcome.nodeId, k, coerced)
            }
            editor.endTransaction()
          }
        }
        if (p.select === false && prevSelected) {
          editor.select(prevSelected)
        }
        return {
          node: serializeSingleNode(outcome.nodeId),
          ...(warnings.length > 0 ? { warnings } : {}),
        } as BridgeMethodMap[M]['result']
      }

      case 'remove_nodes': {
        const p = params as BridgeMethodMap['remove_nodes']['params']
        const existingIds = new Set(editor.graph.value.nodes.map(n => n.id))
        const validTargets = p.nodeIds.filter(id => existingIds.has(id))
        if (validTargets.length === 0) {
          throw new Error('未找到任何匹配的待删除节点 ID')
        }
        const beforeIds = new Set(editor.graph.value.nodes.map(n => n.id))
        editor.selectMany(validTargets)
        const res = editor.removeNode()
        const afterIds = new Set(editor.graph.value.nodes.map(n => n.id))
        const removedIds = [...beforeIds].filter(id => !afterIds.has(id))
        return {
          removedCount: res.removed,
          removedIds,
          keptOutput: res.keptOutput,
          keptAggregateAnchor: res.keptAggregateAnchor,
        } as BridgeMethodMap[M]['result']
      }

      case 'connect_ports': {
        const p = params as BridgeMethodMap['connect_ports']['params']
        const outcome = editor.connect(p.from, p.to, p.input, p.output)
        if (!outcome.ok) {
          throw new Error(outcome.message)
        }
        const targetNode = editor.resolved.value.nodes.find(n => n.id === p.to)
        return {
          connected: true,
          edge: {
            from: p.from,
            ...(p.output !== undefined ? { output: p.output } : {}),
            to: p.to,
            input: p.input,
          },
          toNodeSignature: targetNode ? nodeSignature(targetNode).id : '',
        } as BridgeMethodMap[M]['result']
      }

      case 'disconnect_port': {
        const p = params as BridgeMethodMap['disconnect_port']['params']
        const before = editor.graph.value.edges.length
        editor.disconnect(p.to, p.input)
        return {
          disconnected: editor.graph.value.edges.length < before,
          remainingEdgeCount: editor.graph.value.edges.length,
        } as BridgeMethodMap[M]['result']
      }

      case 'update_node_params': {
        const p = params as BridgeMethodMap['update_node_params']['params']
        const warnings: string[] = []
        const touchedIds: string[] = []

        for (const item of p.updates) {
          const rawNode = editor.graph.value.nodes.find(n => n.id === item.nodeId)
          if (!rawNode) {
            throw new Error(`节点「${item.nodeId}」不存在`)
          }
          if (item.resetDefaults) {
            editor.select(item.nodeId)
            editor.resetParams()
          }
          if (item.signature !== undefined) {
            const def = definitionOf(rawNode.kind)
            if (!def.signatureSelectable) {
              warnings.push(`节点「${item.nodeId}」(${rawNode.kind}) 不支持手动切换签名，已忽略 signature`)
            } else if (!hasSignature(rawNode.kind, item.signature)) {
              throw new Error(`节点「${rawNode.kind}」不支持签名「${item.signature}」`)
            } else if (!compatibleSignatures(editor.graph.value, item.nodeId).includes(item.signature)) {
              throw new Error(`签名「${item.signature}」与节点「${item.nodeId}」当前连线类型冲突`)
            } else {
              editor.setNodeSignature(item.nodeId, item.signature)
            }
          }
          if (item.preview !== undefined) {
            editor.setNodePreview(item.nodeId, item.preview)
          }
          if (item.params) {
            const active = editor.resolved.value.nodes.find(n => n.id === item.nodeId)
            if (active) {
              const specByKey = new Map(paramsOf(active).map(spec => [spec.key, spec]))
              const connectedInputs = new Set(
                editor.graph.value.edges.filter(e => e.to === item.nodeId).map(e => e.input),
              )
              for (const [k, rawVal] of Object.entries(item.params)) {
                if (k === 'refId' && (rawNode.kind === 'uniform' || rawNode.kind === 'attribute')) {
                  const resolvedRef =
                    rawNode.kind === 'uniform'
                      ? resolveUniformRefInput(String(rawVal), editor.materialUniforms.value)
                      : resolveAttributeRefInput(String(rawVal), editor.materialAttributes.value)
                  editor.bindNodeMaterialDef(item.nodeId, resolvedRef ?? '')
                  continue
                }
                if (k === 'portKey' && rawNode.kind === AGGREGATE_INPUT_KIND) {
                  editor.bindNodeAggregateInput(item.nodeId, String(rawVal))
                  continue
                }
                if (connectedInputs.has(k)) {
                  warnings.push(`节点「${item.nodeId}」输入「${k}」正由上游连线驱动，修改本地参数无效`)
                  continue
                }
                const spec = specByKey.get(k)
                if (!spec) {
                  warnings.push(`节点「${item.nodeId}」(${rawNode.kind}) 不含参数「${k}」，已忽略`)
                  continue
                }
                const coerced = coerceParamValue(spec, rawVal)
                if (coerced === null) {
                  throw new Error(`节点「${item.nodeId}」参数「${k}」的值 ${JSON.stringify(rawVal)} 不符合规范`)
                }
                editor.editNodeParam(item.nodeId, k, coerced)
              }
            }
          }
          touchedIds.push(item.nodeId)
        }
        editor.endTransaction()
        return {
          updatedNodes: touchedIds.map(id => serializeSingleNode(id)),
          ...(warnings.length > 0 ? { warnings } : {}),
        } as BridgeMethodMap[M]['result']
      }

      case 'build_graph_batch': {
        const p = params as BridgeMethodMap['build_graph_batch']['params']
        return await handleBuildGraphBatch(p) as BridgeMethodMap[M]['result']
      }

      case 'auto_layout_graph': {
        const p = params as BridgeMethodMap['auto_layout_graph']['params']
        const layout = computeGraphAutoLayout(editor.resolved.value, {
          horizontalGap: p.horizontalGap,
          verticalGap: p.verticalGap,
        })
        const updates: { id: string; x: number; y: number }[] = []
        for (const [id, pos] of layout.positions) {
          updates.push({ id, x: pos.x, y: pos.y })
        }
        editor.moveMany(updates)
        editor.endTransaction()
        if (p.fitView !== false) {
          await nextTick()
          deps.fitCanvas(true)
        }
        return {
          movedCount: updates.length,
          bounds: layout.bounds,
        } as BridgeMethodMap[M]['result']
      }

      case 'undo_redo': {
        const p = params as BridgeMethodMap['undo_redo']['params']
        const steps = Math.max(1, Math.min(20, p.steps ?? 1))
        let applied = 0
        for (let i = 0; i < steps; i++) {
          if (p.action === 'undo') {
            if (!editor.canUndo.value) break
            editor.undo()
            applied++
          } else {
            if (!editor.canRedo.value) break
            editor.redo()
            applied++
          }
        }
        return {
          action: p.action,
          appliedSteps: applied,
          canUndo: editor.canUndo.value,
          canRedo: editor.canRedo.value,
          nodeCount: editor.graph.value.nodes.length,
          edgeCount: editor.graph.value.edges.length,
        } as BridgeMethodMap[M]['result']
      }

      case 'create_document': {
        const p = params as BridgeMethodMap['create_document']['params']
        if (p.template === 'material') deps.createNewMaterialDoc()
        else if (p.template === 'mrt') deps.createNewMrtMaterialDoc()
        else deps.createNewAggregateDoc()
        if (p.name?.trim()) {
          editor.renameDocument(p.name.trim().slice(0, 60))
        }
        await nextTick()
        return {
          state: buildWorkspaceState(),
          graph: currentGraphSnapshot(false),
        } as BridgeMethodMap[M]['result']
      }

      case 'validate_document': {
        const p = params as BridgeMethodMap['validate_document']['params']
        const target = p.documentJson !== undefined ? 'provided' : 'current'
        const rawJson = p.documentJson !== undefined ? p.documentJson : serializeDocument(editor.doc.value)
        const parsed = parseDocumentDetailed(rawJson)
        if (!parsed.ok) {
          return {
            ok: false,
            reason: parsed.error,
            target,
          } as BridgeMethodMap[M]['result']
        }
        return {
          ok: true,
          target,
          nodeCount: parsed.document.graph.nodes.length,
          edgeCount: parsed.document.graph.edges.length,
        } as BridgeMethodMap[M]['result']
      }

      case 'export_document_json': {
        const p = params as BridgeMethodMap['export_document_json']['params']
        const json = p.includeAssets
          ? await serializeDocumentWithAssets(editor.doc.value)
          : serializeDocument(editor.doc.value)
        return {
          name: editor.doc.value.name,
          version: DOCUMENT_SCHEMA_VERSION,
          json,
        } as BridgeMethodMap[M]['result']
      }

      case 'import_document_json': {
        const p = params as BridgeMethodMap['import_document_json']['params']
        const parsed = parseDocumentDetailed(p.json)
        if (!parsed.ok) {
          throw new Error(parsed.error)
        }
        parsed.document.name = parsed.document.name.slice(0, 60)
        deps.importDocument(parsed.document)
        await nextTick()
        return {
          imported: true,
          name: editor.doc.value.name,
          conversionNotes: parsed.conversion.notes,
          state: buildWorkspaceState(),
        } as BridgeMethodMap[M]['result']
      }

      case 'export_tsl_code': {
        const p = params as BridgeMethodMap['export_tsl_code']['params']
        const exportName =
          editor.activeMode.value === 'aggregate'
            ? (editor.activeAggregate.value?.name ?? editor.doc.value.name)
            : editor.doc.value.name
        const out = gpu.outputNode()
        const code = generateTslModuleCode(
          editor.resolved.value,
          p.targetId ?? out?.id,
          exportName,
          deps.envIntensity.value,
          { uniforms: editor.doc.value.uniforms, attributes: editor.doc.value.attributes },
          editor.availableAggregates.value,
          editor.activeAggregate.value,
          deps.toneMapping.value,
        )
        const stem = sanitizeFileStem(exportName)
        const filename = editor.activeAggregate.value ? `${stem}.custom-node.ts` : `${stem}.material.ts`
        return {
          filename,
          mode: editor.activeMode.value,
          code,
        } as BridgeMethodMap[M]['result']
      }

      case 'list_material_defs':
        return serializeMaterialDefs(
          editor.materialUniforms.value,
          editor.materialAttributes.value,
        ) as BridgeMethodMap[M]['result']

      case 'manage_material_uniform': {
        const p = params as BridgeMethodMap['manage_material_uniform']['params']
        let id = p.id
        if (p.action === 'add') {
          if (p.type !== undefined && !isUniformValueType(p.type)) {
            throw new Error(`不支持的 Uniform 类型「${p.type}」`)
          }
          if (p.colorSpace !== undefined && !isTextureColorSpace(p.colorSpace)) {
            throw new Error(`不支持的贴图色彩空间「${p.colorSpace}」`)
          }
          if (p.wrap !== undefined && !isTextureWrapMode(p.wrap)) {
            throw new Error(`不支持的贴图包裹模式「${p.wrap}」`)
          }
          if (p.filter !== undefined && !isTextureFilterMode(p.filter)) {
            throw new Error(`不支持的贴图过滤模式「${p.filter}」`)
          }
          id = editor.addMaterialUniform({
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.type !== undefined ? { type: p.type as MaterialUniformType } : {}),
            ...(p.value !== undefined ? { value: p.value as MaterialUniformValue } : {}),
            ...(p.colorSpace !== undefined ? { colorSpace: p.colorSpace as TextureColorSpace } : {}),
            ...(p.wrap !== undefined ? { wrap: p.wrap as TextureWrapMode } : {}),
            ...(p.filter !== undefined ? { filter: p.filter as TextureFilterMode } : {}),
          })
          if (!id) throw new Error('无法新增材质 Uniform：已达到项目上限')
        } else if (p.action === 'update') {
          if (!id || !editor.materialUniforms.value.some(u => u.id === id)) {
            throw new Error(`找不到要更新的自定义 Uniform「${id ?? ''}」`)
          }
          if (p.type !== undefined && !isUniformValueType(p.type)) {
            throw new Error(`不支持的 Uniform 类型「${p.type}」`)
          }
          if (p.colorSpace !== undefined && !isTextureColorSpace(p.colorSpace)) {
            throw new Error(`不支持的贴图色彩空间「${p.colorSpace}」`)
          }
          if (p.wrap !== undefined && !isTextureWrapMode(p.wrap)) {
            throw new Error(`不支持的贴图包裹模式「${p.wrap}」`)
          }
          if (p.filter !== undefined && !isTextureFilterMode(p.filter)) {
            throw new Error(`不支持的贴图过滤模式「${p.filter}」`)
          }
          editor.updateMaterialUniform(id, {
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.type !== undefined ? { type: p.type as MaterialUniformType } : {}),
            ...(p.value !== undefined ? { value: p.value as MaterialUniformValue } : {}),
            ...(p.colorSpace !== undefined ? { colorSpace: p.colorSpace as TextureColorSpace } : {}),
            ...(p.wrap !== undefined ? { wrap: p.wrap as TextureWrapMode } : {}),
            ...(p.filter !== undefined ? { filter: p.filter as TextureFilterMode } : {}),
          })
        } else {
          if (!id || !editor.materialUniforms.value.some(u => u.id === id)) {
            throw new Error(`找不到要删除的自定义 Uniform「${id ?? ''}」`)
          }
          editor.removeMaterialUniform(id)
        }
        return {
          action: p.action,
          ...(id ? { id } : {}),
          defs: serializeMaterialDefs(editor.materialUniforms.value, editor.materialAttributes.value),
        } as BridgeMethodMap[M]['result']
      }

      case 'manage_material_attribute': {
        const p = params as BridgeMethodMap['manage_material_attribute']['params']
        let id = p.id
        if (p.action === 'add') {
          if (p.type !== undefined && !isAttributeMathType(p.type)) {
            throw new Error(`不支持的顶点 Attribute 类型「${p.type}」`)
          }
          id = editor.addMaterialAttribute({
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.type !== undefined ? { type: p.type as MathType } : {}),
          })
          if (!id) throw new Error('无法新增材质 Attribute：已达到项目上限')
        } else if (p.action === 'update') {
          if (!id || !editor.materialAttributes.value.some(a => a.id === id)) {
            throw new Error(`找不到要更新的自定义 Attribute「${id ?? ''}」`)
          }
          if (p.type !== undefined && !isAttributeMathType(p.type)) {
            throw new Error(`不支持的顶点 Attribute 类型「${p.type}」`)
          }
          editor.updateMaterialAttribute(id, {
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.type !== undefined ? { type: p.type as MathType } : {}),
          })
        } else {
          if (!id || !editor.materialAttributes.value.some(a => a.id === id)) {
            throw new Error(`找不到要删除的自定义 Attribute「${id ?? ''}」`)
          }
          editor.removeMaterialAttribute(id)
        }
        return {
          action: p.action,
          ...(id ? { id } : {}),
          defs: serializeMaterialDefs(editor.materialUniforms.value, editor.materialAttributes.value),
        } as BridgeMethodMap[M]['result']
      }

      case 'list_aggregates':
        return listAggregatesPayload() as BridgeMethodMap[M]['result']

      case 'manage_aggregate': {
        const p = params as BridgeMethodMap['manage_aggregate']['params']
        let aggId = p.id
        let message = ''
        if (p.action === 'create') {
          const created = editor.createAggregate({
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.empty !== undefined ? { empty: p.empty } : {}),
            enter: p.enter !== false,
          })
          if (!created) throw new Error(`项目内自定义节点数量已达上限（${MAX_AGGREGATES} 个）`)
          aggId = created.id
          if (p.en !== undefined || p.description !== undefined || p.color !== undefined) {
            editor.updateAggregateMeta(created.id, {
              ...(p.en !== undefined ? { en: p.en } : {}),
              ...(p.description !== undefined ? { description: p.description } : {}),
              ...(p.color !== undefined ? { color: p.color } : {}),
            })
          }
          await nextTick()
          if (p.enter !== false) deps.fitCanvas(true)
          message = `已创建自定义节点「${created.name}」`
        } else if (p.action === 'duplicate') {
          if (!aggId) throw new Error('duplicate 操作需要提供 id')
          const copy = editor.duplicateAggregate(aggId)
          if (!copy) throw new Error('复制失败：找不到目标自定义节点或已达上限')
          aggId = copy.id
          message = `已复制自定义节点「${copy.name}」`
        } else if (p.action === 'update_meta') {
          if (!aggId) throw new Error('update_meta 操作需要提供 id')
          if (!editor.docAggregates.value.some(a => a.id === aggId)) {
            throw new Error(`找不到项目内自定义节点「${aggId}」`)
          }
          editor.updateAggregateMeta(aggId, {
            ...(p.name !== undefined ? { name: p.name } : {}),
            ...(p.en !== undefined ? { en: p.en } : {}),
            ...(p.description !== undefined ? { description: p.description } : {}),
            ...(p.color !== undefined ? { color: p.color } : {}),
          })
          message = '已更新自定义节点元数据'
        } else if (p.action === 'delete') {
          if (!aggId) throw new Error('delete 操作需要提供 id')
          if (!editor.deleteAggregate(aggId)) {
            throw new Error(`无法删除自定义节点「${aggId}」（不存在或为独立模式的根节点）`)
          }
          message = `已删除自定义节点「${aggId}」`
          aggId = undefined
        } else if (p.action === 'enter') {
          if (!aggId) throw new Error('enter 操作需要提供 id')
          if (!editor.availableAggregates.value.some(a => a.id === aggId)) {
            throw new Error(`找不到自定义节点「${aggId}」`)
          }
          deps.enterAggregate(aggId)
          await nextTick()
          message = `已进入自定义节点「${editor.activeAggregate.value?.name ?? aggId}」编辑画布`
        } else if (p.action === 'exit') {
          deps.exitAggregate(p.toDepth)
          await nextTick()
          message =
            editor.activeMode.value === 'shader'
              ? '已返回着色器主画布'
              : `已返回自定义节点「${editor.activeAggregate.value?.name ?? ''}」`
        } else {
          if (!aggId) throw new Error('save_to_library 操作需要提供 id')
          const res = editor.saveAggregateToLibrary(aggId)
          if (!res.ok) throw new Error(res.reason)
          message = '已保存到浏览器个人自定义节点库'
        }

        const currentAgg = aggId
          ? editor.availableAggregates.value.find(a => a.id === aggId)
          : editor.activeAggregate.value
        return {
          action: p.action,
          ...(currentAgg ? { aggregate: serializeAggregateSummary(currentAgg, 'document') } : {}),
          activeAggregateId: editor.activeAggregateId.value,
          activeMode: editor.activeMode.value,
          message,
        } as BridgeMethodMap[M]['result']
      }

      case 'manage_aggregate_port': {
        const p = params as BridgeMethodMap['manage_aggregate_port']['params']
        const agg = editor.docAggregates.value.find(a => a.id === p.aggregateId)
        if (!agg) {
          throw new Error(`项目内找不到自定义节点「${p.aggregateId}」`)
        }
        let portKey = p.key
        if (p.action === 'add') {
          if (p.type !== undefined && !isAggregatePortMathType(p.type)) {
            throw new Error(`不支持的自定义节点端口类型「${p.type}」`)
          }
          const added = editor.addAggregatePort(p.aggregateId, p.direction, {
            ...(p.key !== undefined ? { key: p.key } : {}),
            ...(p.label !== undefined ? { label: p.label } : {}),
            ...(p.type !== undefined ? { type: p.type as MathType } : {}),
          })
          if (!added) throw new Error('无法添加端口：已达端口数量上限')
          portKey = added
          if (
            p.defaultValue !== undefined ||
            p.previewSource !== undefined ||
            p.description !== undefined
          ) {
            editor.updateAggregatePort(p.aggregateId, p.direction, added, {
              ...(p.defaultValue !== undefined ? { defaultValue: p.defaultValue as MaterialUniformValue } : {}),
              ...(p.previewSource !== undefined ? { previewSource: p.previewSource as AggregatePreviewSource } : {}),
              ...(p.description !== undefined ? { description: p.description } : {}),
            })
          }
        } else if (p.action === 'update') {
          if (!p.key) throw new Error('update 端口操作需要提供 key')
          if (p.type !== undefined && !isAggregatePortMathType(p.type)) {
            throw new Error(`不支持的自定义节点端口类型「${p.type}」`)
          }
          editor.updateAggregatePort(p.aggregateId, p.direction, p.key, {
            ...(p.newKey !== undefined ? { key: p.newKey } : {}),
            ...(p.label !== undefined ? { label: p.label } : {}),
            ...(p.type !== undefined ? { type: p.type as MathType } : {}),
            ...(p.defaultValue !== undefined ? { defaultValue: p.defaultValue as MaterialUniformValue } : {}),
            ...(p.previewSource !== undefined ? { previewSource: p.previewSource as AggregatePreviewSource } : {}),
            ...(p.description !== undefined ? { description: p.description } : {}),
          })
          portKey = p.newKey ?? p.key
        } else if (p.action === 'remove') {
          if (!p.key) throw new Error('remove 端口操作需要提供 key')
          if (!editor.removeAggregatePort(p.aggregateId, p.direction, p.key)) {
            throw new Error(`无法删除端口「${p.key}」（不存在或为最后一个输出端口）`)
          }
        } else {
          if (!p.key || (p.delta !== -1 && p.delta !== 1)) {
            throw new Error('move 端口操作需要提供 key 与 delta (-1 或 1)')
          }
          editor.moveAggregatePort(p.aggregateId, p.direction, p.key, p.delta)
        }

        const updatedAgg = editor.docAggregates.value.find(a => a.id === p.aggregateId)
        if (!updatedAgg) throw new Error(`找不到自定义节点「${p.aggregateId}」`)
        return {
          ok: true,
          ...(portKey ? { portKey } : {}),
          aggregate: serializeAggregateSummary(updatedAgg, 'document'),
        } as BridgeMethodMap[M]['result']
      }

      case 'configure_preview': {
        const p = params as BridgeMethodMap['configure_preview']['params']
        if (p.mode !== undefined) deps.mode.value = p.mode
        if (p.channel !== undefined) deps.previewChannel.value = p.channel
        if (p.outputKind !== undefined) deps.selectOutputTarget(p.outputKind)
        if (p.aggregateOutputPort !== undefined) deps.aggregateOutputPort.value = p.aggregateOutputPort
        if (p.envIntensity !== undefined) deps.envIntensity.value = Math.max(0, Math.min(5, p.envIntensity))
        if (p.toneMapping !== undefined && isToneMappingMode(p.toneMapping)) {
          deps.toneMapping.value = p.toneMapping
        }
        if (p.exposure !== undefined) deps.exposure.value = clampExposure(p.exposure)
        if (p.playing !== undefined) deps.play(p.playing)
        if (p.seconds !== undefined) deps.seek(Math.max(0, p.seconds))
        if (p.resetCamera || p.yaw !== undefined || p.pitch !== undefined || p.zoom !== undefined) {
          deps.setPreviewCamera({
            yaw: p.yaw,
            pitch: p.pitch,
            zoom: p.zoom,
            reset: p.resetCamera,
          })
        }
        if (p.fitCanvas) {
          await nextTick()
          deps.fitCanvas(true)
        }
        const state = buildWorkspaceState()
        return {
          preview: state.preview,
          activeOutputKind: state.activeOutputKind,
        } as BridgeMethodMap[M]['result']
      }

      case 'capture_preview': {
        const p = params as BridgeMethodMap['capture_preview']['params']
        await nextTick()
        const source = p.source ?? '3d'
        const width = p.width ?? 512
        const height = p.height ?? width
        const renderSeconds = p.seconds ?? deps.seconds.value
        const renderMode = p.mode ?? deps.mode.value
        const renderChannel = p.channel ?? deps.previewChannel.value
        const captured = await gpu.capturePreviewPng({
          source,
          width,
          height,
          seconds: renderSeconds,
          mode: renderMode,
          channel: renderChannel,
          nodeId: p.nodeId,
          envIntensity: p.envIntensity ?? deps.envIntensity.value,
          toneMapping:
            p.toneMapping !== undefined && isToneMappingMode(p.toneMapping)
              ? p.toneMapping
              : deps.toneMapping.value,
          exposure: p.exposure !== undefined ? clampExposure(p.exposure) : deps.exposure.value,
          yaw: p.yaw,
          pitch: p.pitch,
          zoom: p.zoom,
          aggregateOutputPort: p.aggregateOutputPort ?? (deps.aggregateOutputPort.value || undefined),
          resolvedGraph: editor.resolved.value,
          aggregatesOverride: editor.availableAggregates.value,
          activeAggregateOverride: editor.activeAggregate.value,
          materialDefsOverride: {
            uniforms: editor.doc.value.uniforms,
            attributes: editor.doc.value.attributes,
          },
        })
        return {
          mimeType: 'image/png',
          base64: captured.base64,
          width: captured.width,
          height: captured.height,
          source,
          ...(source === '3d' ? { mode: renderMode } : {}),
          ...(source !== 'node' ? { channel: renderChannel } : {}),
          ...(source === 'node' && p.nodeId ? { nodeId: p.nodeId } : {}),
          seconds: renderSeconds,
          activeOutputKind: gpu.activeOutputKind.value,
        } as BridgeMethodMap[M]['result']
      }
    }
  }

  /**
   * 原子批量声明式构图：先在内存构造完整候选图并完成全部边界校验、类型求解与参数合法性检查，
   * 仅当全部通过时才作为单步可撤销事务写入画布；失败零副作用。
   */
  async function handleBuildGraphBatch(
    p: BridgeMethodMap['build_graph_batch']['params'],
  ): Promise<BridgeMethodMap['build_graph_batch']['result']> {
    const activeMode = editor.activeMode.value
    const activeAggId = editor.activeAggregateId.value
    const baseNodes: GNode[] =
      p.mode === 'append'
        ? editor.graph.value.nodes.map(n => ({
            ...n,
            params: { ...n.params },
            ...(n.overloadParams
              ? {
                  overloadParams: Object.fromEntries(
                    Object.entries(n.overloadParams).map(([k, v]) => [k, v ? { ...v } : {}]),
                  ),
                }
              : {}),
          }))
        : []
    const baseEdges: Edge[] = p.mode === 'append' ? editor.graph.value.edges.map(e => ({ ...e })) : []

    const refMap: Record<string, string> = {}
    const createdNodes: GNode[] = []
    const deferredParams: { readonly node: GNode; readonly params: Record<string, unknown> }[] = []
    const requiredAggIds = new Set<string>()
    const existingOutputAnchors = new Set<string>(
      baseNodes.filter(n => isOutputAnchorKind(n.kind)).map(n => n.kind),
    )

    for (let i = 0; i < p.nodes.length; i++) {
      const spec = p.nodes[i]!
      const alias = spec.ref?.trim() || String(i)
      if (Object.hasOwn(refMap, alias)) {
        throw new Error(`批量构图中存在重复节点别名 ref「${alias}」`)
      }
      if (!isKind(spec.kind)) {
        throw new Error(`节点「${alias}」使用了未知类型 kind「${spec.kind}」，请先用 search_nodes 查询`)
      }
      if (activeMode === 'shader' && isAggregateAnchorKind(spec.kind)) {
        throw new Error(`节点「${alias}」(${spec.kind}) 仅能在自定义聚合节点子图中使用`)
      }
      if (activeMode === 'aggregate') {
        if (isAggregateKind(spec.kind)) {
          const childId = aggregateIdFromKind(spec.kind)
          if (activeAggId && wouldAggregateCreateCycle(activeAggId, childId, editor.availableAggregates.value)) {
            throw new Error(`节点「${alias}」嵌套自定义节点会形成循环引用`)
          }
        } else if (!isAllowedInAggregate(spec.kind, activeAggId ?? undefined, editor.availableAggregates.value)) {
          throw new Error(`节点「${alias}」(${spec.kind}) 不是纯运算节点，禁止放入自定义聚合节点内部`)
        }
      }
      if (isOutputAnchorKind(spec.kind)) {
        if (existingOutputAnchors.has(spec.kind)) {
          throw new Error(`当前画布已存在唯一输出锚点「${spec.kind}」，不可重复添加`)
        }
        existingOutputAnchors.add(spec.kind)
      }
      if (isAggregateKind(spec.kind)) {
        const targetAggId = aggregateIdFromKind(spec.kind)
        if (!editor.availableAggregates.value.some(a => a.id === targetAggId)) {
          throw new Error(`节点「${alias}」引用了不存在的自定义节点「${targetAggId}」`)
        }
        for (const id of collectTransitiveAggregateIds([targetAggId], editor.availableAggregates.value)) {
          requiredAggIds.add(id)
        }
      }
      if (spec.signature && !hasSignature(spec.kind, spec.signature)) {
        throw new Error(`节点「${alias}」(${spec.kind}) 不支持签名「${spec.signature}」`)
      }

      const node = makeNode(
        spec.kind,
        spec.x !== undefined ? Math.round(spec.x) : 120 + i * 240,
        spec.y !== undefined ? Math.round(spec.y) : 180,
        spec.signature,
      )
      if (spec.preview !== undefined) node.preview = spec.preview

      if (spec.kind === 'uniform') {
        const refInput = spec.refId ?? (typeof spec.params?.refId === 'string' ? spec.params.refId : undefined)
        const resolvedRef = resolveUniformRefInput(refInput, editor.materialUniforms.value)
        const targetDef =
          (resolvedRef ? editor.materialUniforms.value.find(u => u.id === resolvedRef) : undefined) ??
          editor.materialUniforms.value[0]
        syncUniformNodeParams(node, targetDef ? targetDef.type : 'scalar', targetDef ? targetDef.id : '')
      } else if (spec.kind === 'attribute') {
        const refInput = spec.refId ?? (typeof spec.params?.refId === 'string' ? spec.params.refId : undefined)
        const resolvedRef = resolveAttributeRefInput(refInput, editor.materialAttributes.value)
        const targetDef =
          (resolvedRef ? editor.materialAttributes.value.find(a => a.id === resolvedRef) : undefined) ??
          editor.materialAttributes.value[0]
        node.params = { refId: targetDef ? targetDef.id : '' }
        applyLockedNodeSignature(node, targetDef ? targetDef.type : 'color')
      } else if (spec.kind === AGGREGATE_INPUT_KIND) {
        const keyInput = spec.portKey ?? (typeof spec.params?.portKey === 'string' ? spec.params.portKey : undefined)
        const inputs = editor.activeAggregate.value?.inputs ?? []
        const targetPort = (keyInput ? inputs.find(ip => ip.key === keyInput) : undefined) ?? inputs[0]
        node.params = { portKey: targetPort ? targetPort.key : '' }
        applyLockedNodeSignature(node, targetPort ? targetPort.type : 'scalar')
      }

      if (spec.params && Object.keys(spec.params).length > 0) {
        deferredParams.push({ node, params: spec.params })
      }
      refMap[alias] = node.id
      createdNodes.push(node)
    }

    if (requiredAggIds.size > 0) {
      const existingDocIds = new Set(editor.docAggregates.value.map(a => a.id))
      const newAggCount = [...requiredAggIds].filter(id => !existingDocIds.has(id)).length
      if (editor.docAggregates.value.length + newAggCount > MAX_AGGREGATES) {
        throw new Error(`引入自定义节点后总数将超过项目上限（${MAX_AGGREGATES} 个）`)
      }
    }

    const candidateNodes = [...baseNodes, ...createdNodes]
    if (p.mode === 'replace') {
      if (activeMode === 'shader' && !candidateNodes.some(n => isOutputKind(n.kind))) {
        throw new Error('replace 模式在着色器画布下至少需要包含一个 materialOutput 或 mrtOutput 输出节点')
      }
      if (activeMode === 'aggregate' && !candidateNodes.some(n => n.kind === AGGREGATE_OUTPUT_KIND)) {
        throw new Error('replace 模式在自定义节点子图下必须包含一个 aggregateOutput 输出节点')
      }
    }

    const candidateNodeIds = new Set(candidateNodes.map(n => n.id))
    const edgeList: Edge[] = [...baseEdges]

    for (const rawEdge of p.edges) {
      const fromId = refMap[rawEdge.from] ?? rawEdge.from
      const toId = refMap[rawEdge.to] ?? rawEdge.to
      if (!candidateNodeIds.has(fromId)) {
        throw new Error(`连线起点「${rawEdge.from}」既不是本批次 ref 别名，也不是画布已有节点 ID`)
      }
      if (!candidateNodeIds.has(toId)) {
        throw new Error(`连线终点「${rawEdge.to}」既不是本批次 ref 别名，也不是画布已有节点 ID`)
      }
      // 同一目标输入端口仅允许单条连线，后者覆盖前者
      for (let idx = edgeList.length - 1; idx >= 0; idx--) {
        if (edgeList[idx]!.to === toId && edgeList[idx]!.input === rawEdge.input) {
          edgeList.splice(idx, 1)
        }
      }
      edgeList.push(
        rawEdge.output !== undefined
          ? { from: fromId, output: rawEdge.output, to: toId, input: rawEdge.input }
          : { from: fromId, to: toId, input: rawEdge.input },
      )
    }

    // 第一轮 WGSL 类型求解：推断全部多态节点的具体签名
    const firstSolve = resolveGraphDetailed({ nodes: candidateNodes, edges: edgeList })
    if (!firstSolve.ok) {
      throw new Error(`批量构图类型求解失败：${firstSolve.diagnostic.message}`)
    }

    const resolvedById = new Map(firstSolve.graph.nodes.map(n => [n.id, n]))
    for (const { node, params: customParams } of deferredParams) {
      const resolvedNode = resolvedById.get(node.id)
      if (!resolvedNode) continue
      const baseSig = nodeSignature(node).id
      const activeSig = nodeSignature(resolvedNode).id
      const specByKey = new Map(paramsOf(resolvedNode).map(spec => [spec.key, spec]))

      let targetBucket: Record<string, ParamValue>
      if (baseSig === activeSig) {
        targetBucket = node.params
      } else {
        node.overloadParams ??= {}
        node.overloadParams[activeSig] ??= {}
        targetBucket = node.overloadParams[activeSig]
      }

      for (const [k, rawVal] of Object.entries(customParams)) {
        if ((node.kind === 'uniform' || node.kind === 'attribute') && k === 'refId') continue
        if (node.kind === AGGREGATE_INPUT_KIND && k === 'portKey') continue
        const spec = specByKey.get(k)
        if (!spec) {
          throw new Error(`节点「${node.kind}」(${node.id}) 在签名 ${activeSig} 下不存在参数「${k}」`)
        }
        const coerced = coerceParamValue(spec, rawVal)
        if (coerced === null) {
          throw new Error(`节点「${node.kind}」参数「${k}」的值 ${JSON.stringify(rawVal)} 不合法`)
        }
        targetBucket[k] = coerced
      }
    }

    // 第二轮验证并执行自动分层排版
    const finalSolve = resolveGraphDetailed({ nodes: candidateNodes, edges: edgeList })
    if (!finalSolve.ok) {
      throw new Error(`应用参数后类型求解失败：${finalSolve.diagnostic.message}`)
    }

    if (p.autoLayout !== false) {
      const layout = computeGraphAutoLayout(finalSolve.graph)
      for (const node of candidateNodes) {
        const pos = layout.positions.get(node.id)
        if (pos) {
          node.x = pos.x
          node.y = pos.y
        }
      }
    }

    const candidateGraph: Graph = { nodes: candidateNodes, edges: edgeList }
    editor.replaceActiveGraph(candidateGraph, createdNodes.at(-1)?.id, [...requiredAggIds])
    if (p.documentName?.trim()) {
      editor.renameDocument(p.documentName.trim().slice(0, 60))
    }
    if (p.fitView !== false) {
      await nextTick()
      deps.fitCanvas(true)
    }

    deps.notify(`MCP 已${p.mode === 'replace' ? '构建' : '追加'} ${createdNodes.length} 个节点与 ${p.edges.length} 条连线`)
    return {
      mode: p.mode,
      createdCount: createdNodes.length,
      edgeCount: edgeList.length,
      refMap,
      graph: currentGraphSnapshot(false),
    }
  }

  return { execute }
}
