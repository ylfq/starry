/**
 * 编辑器命令切片共享的轻量纯函数与公共类型。
 */

export type { ConnectOutcome } from '@starry/node-canvas'
import {
  definitionOf,
  isAggregateAnchorKind,
  isAggregateKind,
  isMaterialShaderKind,
  isNoiseKind,
  isOutputKind,
  isTextureUniformType,
  uniformValueToLanes,
  type AggregatePortDef,
  type GNode,
  type Graph,
  type MaterialUniformDef,
  type MaterialUniformType,
  type ParamValue,
} from '../../graph'
import { isScalarType } from '../../math'
import type { DocumentState } from '../document/DocumentCodec'

/** 尝试添加节点的结果。 */
export type AddNodeOutcome =
  | { readonly ok: true; readonly nodeId: string }
  | { readonly ok: false; readonly reason: string }

/** 编辑面包屑单项。 */
export interface EditBreadcrumbItem {
  readonly id: string | null
  readonly label: string
  readonly depth: number
}

/** 载入新文档或切入子图时的默认初始选中节点策略。 */
export function initialSelection(graph: Graph): string {
  return (
    graph.nodes.find(n => isMaterialShaderKind(n.kind))?.id ??
    graph.nodes.find(n => isAggregateKind(n.kind))?.id ??
    graph.nodes.find(n => isOutputKind(n.kind))?.id ??
    graph.nodes.find(n => isNoiseKind(n.kind))?.id ??
    graph.nodes.find(n => n.kind !== 'uv' && !isOutputKind(n.kind) && !isAggregateAnchorKind(n.kind))?.id ??
    graph.nodes[0]?.id ??
    ''
  )
}

/** 生成短随机唯一标识符。 */
export function makeShortUid(prefix: string): string {
  const token = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
  return `${prefix}_${token}`
}

/** 锁定绑定型节点（`uniform` / `attribute` / `aggregateInput`）的输出签名并清理残留重载参数。 */
export function applyLockedNodeSignature(node: GNode, targetType: MaterialUniformType): void {
  const primaryId = definitionOf(node.kind).defaultSignature.id
  if (targetType === primaryId) delete node.signature
  else node.signature = targetType
  delete node.overloadParams
}

/** 按目标材质级 Uniform 类型同步纯输出 `uniform` 节点的参数与输出签名（不含任何输入参数）。 */
export function syncUniformNodeParams(node: GNode, targetType: MaterialUniformType, refId: string): void {
  node.params = { refId }
  applyLockedNodeSignature(node, targetType)
}

/** 将聚合输入端口默认值转换为外部实例节点对应的参数值格式。 */
export function portDefaultToNodeParam(port: AggregatePortDef): ParamValue {
  const lanes = uniformValueToLanes(port.defaultValue, port.type)
  if (port.type === 'bool') return lanes[0] ? 1 : 0
  if (isScalarType(port.type)) return lanes[0] ?? 0
  return lanes
}

/** 比较两个参数值是否完全一致（支持数值数组逐元素比对）。 */
export function sameParamValue(a: ParamValue | undefined, b: ParamValue): boolean {
  if (Object.is(a, b)) return true
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
}

/**
 * 收集节点列表与材质级 Uniform 列表中全部被引用的自定义贴图资产 ID（`asset:*`）。
 * 支持排除某个节点的指定当前参数键或某个 Uniform 条目 ID，供上传覆盖时准确判断旧资产是否会被回收。
 */
export function collectReferencedAssetIds(
  nodes: readonly GNode[],
  exclude?: { readonly nodeId: string; readonly activeParamKey: string; readonly activeSigId: string },
  uniforms?: readonly MaterialUniformDef[],
  excludeUniformId?: string,
): Set<string> {
  const referenced = new Set<string>()
  for (const n of nodes) {
    const isExcludedBase =
      exclude !== undefined &&
      n.id === exclude.nodeId &&
      (n.signature ?? definitionOf(n.kind).defaultSignature.id) === exclude.activeSigId
    for (const [key, v] of Object.entries(n.params)) {
      if (isExcludedBase && key === exclude.activeParamKey) continue
      if (typeof v === 'string' && v.startsWith('asset:')) referenced.add(v)
    }
    if (n.overloadParams) {
      for (const [sigId, sub] of Object.entries(n.overloadParams)) {
        const isExcludedOverload =
          exclude !== undefined && n.id === exclude.nodeId && sigId === exclude.activeSigId
        for (const [key, v] of Object.entries(sub ?? {})) {
          if (isExcludedOverload && key === exclude.activeParamKey) continue
          if (typeof v === 'string' && v.startsWith('asset:')) referenced.add(v)
        }
      }
    }
  }
  for (const u of uniforms ?? []) {
    if (excludeUniformId !== undefined && u.id === excludeUniformId) continue
    if (isTextureUniformType(u.type) && typeof u.value === 'string' && u.value.startsWith('asset:')) {
      referenced.add(u.value)
    }
  }
  return referenced
}

/** 清理文档 `assets` 字典中不再被任何着色器节点或材质级贴图 Uniform 引用的孤立贴图条目。 */
export function pruneUnusedAssetsInDoc(doc: DocumentState): void {
  const assets = doc.assets
  if (!assets) return
  const referenced = collectReferencedAssetIds(doc.graph.nodes, undefined, doc.uniforms)
  for (const key of Object.keys(assets)) {
    if (!referenced.has(key)) delete assets[key]
  }
  if (Object.keys(assets).length === 0) delete doc.assets
}
