/**
 * 繁星（Starry）文档序列化、反序列化与结构校验编解码器。
 * 本地缓存与外部 JSON 文件导入导出共用同一套严格校验与整图类型求解检查。
 */

import {
  hasSignature,
  isKind,
  resolveGraph,
  signatureOf,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
} from '../graph'
import { isShowcaseId, type ShowcaseId } from '../showcase'
import { migrateRawDocument } from './LegacyMigration'
import { isValidParamValue } from './ParameterFormat'

/** 存盘文档结构（仅包含用户编辑内容；类型推断、选中态、播放位置与撤销栈由编辑器运行时维护）。 */
export interface DocumentState {
  name: string
  preset: ShowcaseId
  graph: Graph
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验非默认签名的参数覆盖表（仅允许保存有效签名的有效参数子集）。 */
function validOverrides(kind: Kind, baseSignature: string, overrides: unknown): boolean {
  if (!isRecord(overrides)) return false
  for (const [sigId, values] of Object.entries(overrides)) {
    if (sigId === baseSignature || !hasSignature(kind, sigId) || !isRecord(values)) return false
    const sig = signatureOf(kind, sigId)
    for (const [key, value] of Object.entries(values)) {
      const param = sig.params.find(p => p.key === key)
      if (!param || !isValidParamValue(param, value)) return false
    }
  }
  return true
}

/** 校验单个节点对象的标识、坐标、签名及全部参数合法性。 */
function isValidNode(value: unknown): value is GNode {
  if (!isRecord(value) || !isKind(value.kind) || typeof value.id !== 'string') return false
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) return false
  if (value.preview !== undefined && typeof value.preview !== 'boolean') return false
  if (value.signature !== undefined && (typeof value.signature !== 'string' || !hasSignature(value.kind, value.signature))) {
    return false
  }
  const sig = signatureOf(value.kind, value.signature)
  const params = value.params
  if (!isRecord(params) || !sig.params.every(p => isValidParamValue(p, params[p.key]))) return false
  return value.overloadParams === undefined || validOverrides(value.kind, sig.id, value.overloadParams)
}

/** 校验单条连线对象的端口引用字段类型。 */
function isValidEdge(value: unknown): value is Edge {
  return (
    isRecord(value) &&
    typeof value.from === 'string' &&
    typeof value.to === 'string' &&
    typeof value.input === 'string' &&
    (value.output === undefined || typeof value.output === 'string')
  )
}

/** 先校验文档基础结构与规模上限，再按整张图执行类型求解、输出唯一性与无环验证。 */
function isDocument(value: unknown): value is DocumentState {
  if (!isRecord(value) || typeof value.name !== 'string' || !isShowcaseId(value.preset)) return false
  if (!isRecord(value.graph)) return false
  const { nodes, edges } = value.graph
  if (!Array.isArray(nodes) || nodes.length > 256 || !nodes.every(isValidNode)) return false
  if (!Array.isArray(edges) || edges.length > 1024 || !edges.every(isValidEdge)) return false
  return nodes.filter(n => n.kind === 'output').length === 1 && resolveGraph({ nodes, edges }) !== null
}

/** 解析 JSON 文本为经过兼容迁移与严格验证的 `DocumentState`；非法输入时抛出异常。 */
export function parseDocument(text: string): DocumentState {
  const value: unknown = JSON.parse(text)
  migrateRawDocument(value)
  if (!isDocument(value)) throw new Error('无效的繁星（Starry）节点图')
  return { name: value.name, preset: value.preset, graph: value.graph }
}

/** 序列化文档为带版本号的格式化 JSON 字符串（旧版本地缓存仍兼容读取）。 */
export function serializeDocument(doc: DocumentState): string {
  return JSON.stringify({ version: 1, ...doc }, null, 2)
}
