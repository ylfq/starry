/**
 * 全局节点注册目录与节点实例工厂。
 * 提供按 `kind` 查询定义、按需解析多态签名、实例化默认节点、端口类型校验及默认示例图构建。
 */

import { components, typeName } from '../math'
import { initClauseEnv, type TypeExpr } from '@starry/type-solver'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import type {
  GNode,
  Graph,
  InputPort,
  Kind,
  NodeDefinition,
  NodeSignature,
  OutputPort,
  Param,
  Params,
  PortType,
} from './GraphTypes'
import { allNodes } from './nodes'
import { cloneParamValue } from './ParamSpecs'

/** 向量分量键只读列表（`x` / `y` / `z` / `w`）。 */
export const componentKeys: readonly string[] = components
/** 已注册的全部节点定义列表。 */
export const nodeDefinitions: readonly NodeDefinition[] = allNodes

/** 全局节点定义字典（以 `kind` 为键，启动时拦截重复注册）。 */
export const catalog: Record<Kind, NodeDefinition> = Object.create(null)
for (const definition of nodeDefinitions) {
  if (Object.hasOwn(catalog, definition.kind)) {
    throw new Error(`重复注册节点类型 ${definition.kind}`)
  }
  catalog[definition.kind] = definition
}

/** 所有已注册节点 `kind` 的有序列表。 */
export const nodeKinds: Kind[] = nodeDefinitions.map(def => def.kind)

/** 类型守卫：判断未知值是否为已注册的合法节点类型 `Kind`。 */
export function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && Object.hasOwn(catalog, value)
}

/** 根据 `kind` 获取对应 `NodeDefinition`；未注册时抛出异常。 */
export function definitionOf(kind: Kind): NodeDefinition {
  const definition = catalog[kind]
  if (!definition) throw new Error(`未知节点类型 ${kind}`)
  return definition
}

/** 按 `kind` 与可选 `signatureId` 解析具体签名，缺省或无效时回退至默认签名。 */
export function signatureOf(kind: Kind, signatureId?: string): NodeSignature {
  const def = definitionOf(kind)
  if (!signatureId) return def.defaultSignature
  return def.resolveSignature(signatureId) ?? def.defaultSignature
}

/** 判断指定节点 `kind` 是否支持目标 `signatureId`。 */
export function hasSignature(kind: Kind, signatureId: string): boolean {
  return isKind(kind) && definitionOf(kind).resolveSignature(signatureId) !== null
}

/** 供旧版存档迁移按输入端口谓词查找匹配的具体签名（按需枚举，无启动期预展开）。 */
export function findSignatureByInputs(
  kind: Kind,
  predicate: (inputs: readonly InputPort[]) => boolean,
): NodeSignature | undefined {
  if (!isKind(kind)) return undefined
  return definitionOf(kind).selectableSignatures().find(sig => predicate(sig.inputs))
}

/** 节点查询轻量引用（仅需 `kind` 与可选 `signature` 即可定位具体签名）。 */
export type NodeRef = {
  kind: Kind
  signature?: string | undefined
}

/** 读取节点当前解析后的具体 `NodeSignature`。 */
export function nodeSignature(node: NodeRef): NodeSignature {
  return signatureOf(node.kind, node.signature)
}

/** 读取节点当前签名的输入端口列表。 */
export function inputsOf(node: NodeRef): InputPort[] {
  return nodeSignature(node).inputs
}

/** 读取节点当前签名的输出端口列表。 */
export function outputsOf(node: NodeRef): OutputPort[] {
  return nodeSignature(node).outputs
}

/** 读取节点当前签名的本地可编辑参数列表。 */
export function paramsOf(node: NodeRef): Param[] {
  return nodeSignature(node).params
}

/** 读取节点展示中文名称（优先使用具体签名覆写名称）。 */
export function nodeLabel(node: NodeRef): string {
  return nodeSignature(node).label ?? definitionOf(node.kind).label
}

/** 读取节点展示英文副标题（优先使用具体签名覆写名称）。 */
export function nodeEn(node: NodeRef): string {
  return nodeSignature(node).en ?? definitionOf(node.kind).en
}

/** 读取指定节点签名的只读默认参数表。 */
export function defaultsOf(kind: Kind, signatureId?: string): Readonly<Params> {
  return signatureOf(kind, signatureId).defaults
}

/** 为新节点实例克隆一份独立可编辑的默认参数字典，防止向量/矩阵数组在实例间共享。 */
export function defaultParams(kind: Kind, signatureId?: string): Params {
  return Object.fromEntries(
    Object.entries(defaultsOf(kind, signatureId)).map(([key, value]) => [key, cloneParamValue(value)]),
  )
}

/** 创建带唯一标识与独立默认参数的新节点实例。 */
export function makeNode(kind: Kind, x: number, y: number, signature?: string): GNode {
  const suffix = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  const def = definitionOf(kind)
  const resolvedSig = signature ? signatureOf(kind, signature) : def.defaultSignature
  const keepSig = resolvedSig.id !== def.defaultSignature.id
  return {
    id: `${kind}-${suffix}`,
    kind,
    ...(keepSig ? { signature: resolvedSig.id } : {}),
    x,
    y,
    params: defaultParams(kind, resolvedSig.id),
  }
}

/** 读取指定节点签名的输出端口列表。 */
export function outputPorts(kind: Kind, signatureId?: string): OutputPort[] {
  return signatureOf(kind, signatureId).outputs
}

/** 读取节点指定输出端口（未传键时取单输出）的具体类型。 */
export function outputTypeOf(node: NodeRef | undefined, output?: string): PortType | null {
  return node ? (outputsOf(node).find(port => port.key === output)?.type ?? null) : null
}

/** 判断节点上方的独立 WebGPU 缩略图预览当前是否开启。 */
export function isPreviewEnabled(node: GNode): boolean {
  return node.preview ?? Boolean(definitionOf(node.kind).defaultPreview)
}

/** 提取具体签名用于展示与距离排序的代表主类型（pivot）。 */
export function signaturePivot(sig: NodeSignature): PortType | undefined {
  return sig.pivot ?? sig.output ?? sig.previewType ?? sig.inputs[0]?.type
}

/** 格式化节点对外展示的类 TS 冒号风格泛型签名（如 `<N, T extends Num>(vec<N, T>, T | vec<N, T>): vec<N, T>`）。 */
export function formatGenericSignature(kindOrDef: Kind | NodeDefinition, separator = ' ; '): string {
  const def = typeof kindOrDef === 'string' ? definitionOf(kindOrDef) : kindOrDef
  return wgslSolver.formatScheme(def.scheme, separator)
}

/** 获取指定端口在泛型子句中的 `TypeExpr`（供悬浮提示展示聚合约束）。 */
export function portTypeExprOf(
  node: NodeRef,
  direction: 'in' | 'out',
  portKey?: string,
): { expr: TypeExpr; clause: NodeDefinition['scheme']['clauses'][number] } | null {
  const def = definitionOf(node.kind)
  const sig = nodeSignature(node)
  const clause = def.scheme.clauses[sig.bindings.clauseIndex] ?? def.scheme.clauses[0]
  if (!clause) return null
  const resolved = wgslSolver.resolveClausePort(clause, direction, portKey, initClauseEnv(clause))
  return resolved ? { expr: resolved.expr, clause } : null
}

/** 检查具体上游输出类型能否合法接入目标节点当前具体签名的指定输入端口（支持精确匹配与合法隐式转换）。 */
export function portAcceptsType(node: NodeRef, inputKey: string, emitted: PortType | null | undefined): boolean {
  if (!emitted || !isKind(node.kind)) return false
  const targetPort = nodeSignature(node).inputs.find(p => p.key === inputKey)
  if (!targetPort) return false
  return wgslSolver.canImplicitlyConvert(emitted, targetPort.type)
}

/** 以类 TS 冒号风格格式化具体签名（如 `(vec2<f32>, f32): f32`）。 */
export function formatSignature(sig: Pick<NodeSignature, 'inputs' | 'outputs'>): string {
  const result =
    sig.outputs.length > 1
      ? '(' + sig.outputs.map(p => `${p.label}: ${typeName(p.type)}`).join(', ') + ')'
      : sig.outputs[0]
        ? typeName(sig.outputs[0].type)
        : 'void'
  return `(${sig.inputs.map(p => typeName(p.type)).join(', ')}): ${result}`
}

/** 构造默认启动文档「琥珀单纯形」的基础节点图。 */
export function defaultGraph(): Graph {
  const initial = (kind: Kind, x: number, y: number, overrides?: Params): GNode => ({
    id: `${kind}-1`,
    kind,
    x,
    y,
    params: { ...defaultParams(kind), ...overrides },
  })
  return {
    nodes: [
      initial('uv', 0, 0),
      initial('transformMatrix', 0, 150, { scale: [5, 5] }),
      initial('transform', 310, 40),
      initial('simplexNoise', 620, 40),
      initial('ramp', 930, 0, { contrast: 1.2 }),
      initial('output', 1240, 60),
    ],
    edges: [
      { from: 'uv-1', to: 'transform-1', input: 'coord' },
      { from: 'transformMatrix-1', to: 'transform-1', input: 'matrix' },
      { from: 'transform-1', to: 'simplexNoise-1', input: 'coord' },
      { from: 'simplexNoise-1', to: 'ramp-1', input: 'factor' },
      { from: 'ramp-1', to: 'output-1', input: 'surface' },
    ],
  }
}
