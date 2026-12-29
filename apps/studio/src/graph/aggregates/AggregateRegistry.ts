/**
 * 自定义聚合节点的动态 `NodeDefinition` 构建、编译期结构指纹与作用域注册表。
 */

import {
  isScalarType,
  laneCount,
  laneType,
  matrixIdentity,
  matrixSize,
  type MathType,
  type MatrixType,
  type VectorType,
} from '../../math'
import { splitOutput, type NodeOutput, type ShaderOps } from '../compile/ShaderOperations'
import { isMathPortType, type InputPort, type NodeCompileContext, type NodeDefinition, type OutputPort } from '../GraphTypes'
import {
  adaptUniformValueForType,
  defaultUniformValueForType,
  uniformValueToLanes,
  type MaterialUniformValue,
} from '../MaterialDefs'
import { defineNode } from '../NodeDefinitionFactory'
import { rangeParam, stringParam, tupleParam, type ParamSpec } from '../ParamSpecs'
import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  aggregateIdFromKind,
  aggregateKindOf,
  isAggregateKind,
  type AggregateNodeDef,
  type AggregatePortDef,
} from './AggregateModel'

/** 将单个聚合输入端口转换为外部实例节点上可编辑的 `ParamSpec`（支持全部 19 种 WGSL 数学类型）。 */
function aggregatePortToParamSpec(port: AggregatePortDef): ParamSpec {
  const lanes = uniformValueToLanes(port.defaultValue, port.type)
  const desc = port.description?.trim() || `传入自定义节点的「${port.label}」输入端口`
  if (!isScalarType(port.type)) {
    const fallback = matrixSize(port.type) ? matrixIdentity(matrixSize(port.type)!) : lanes
    return tupleParam(
      port.key,
      port.label,
      port.type as VectorType | MatrixType,
      lanes.length === laneCount(port.type) ? lanes.slice() : fallback,
      desc,
    )
  }
  if (port.type === 'bool') {
    return rangeParam(port.key, port.label, lanes[0] ? 1 : 0, 0, 1, 1, {
      valueType: 'bool',
      description: desc,
    })
  }
  return rangeParam(
    port.key,
    port.label,
    lanes[0] ?? 0,
    port.type === 'uint' ? 0 : -10,
    10,
    laneType(port.type) === 'scalar' ? 0.01 : 1,
    {
      valueType: port.type,
      softRange: true,
      description: desc,
    },
  )
}

/** 将单个聚合输入端口的持久化默认值安全迁移到新目标 `MathType`。 */
export function adaptAggregatePortDefault(
  prevValue: MaterialUniformValue | undefined,
  nextType: MathType,
  prevType?: MathType,
): MaterialUniformValue {
  return prevValue !== undefined
    ? adaptUniformValueForType(prevValue, nextType, prevType)
    : defaultUniformValueForType(nextType)
}

/** 计算单个聚合节点接口的轻量指纹（用于画布节点卡片元数据、输出节点缓存与悬停说明失效判定）。 */
export function aggregateInterfaceStamp(
  def: Pick<AggregateNodeDef, 'id' | 'name' | 'en' | 'description' | 'color' | 'inputs' | 'outputs'>,
): string {
  const ins = def.inputs
    .map(p => `${p.key}:${p.label}:${p.type}:${p.previewSource ?? ''}:${p.description ?? ''}`)
    .join(',')
  const outs = def.outputs.map(p => `${p.key}:${p.label}:${p.type}:${p.description ?? ''}`).join(',')
  return `${def.id}|${def.name}|${def.en ?? ''}|${def.description ?? ''}|${def.color ?? ''}|I[${ins}]|O[${outs}]`
}

function serializeParamValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(v => String(v)).join(',')}]`
  return String(value)
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

/**
 * 计算单个自定义节点及其完整内部子图的结构指纹（用于 GPU ProgramCache 与 ReadoutKernel 缓存键）。
 */
export function aggregateFullStructuralStamp(
  def: AggregateNodeDef,
  includeParams = true,
  visited: Set<string> = new Set(),
  memo: Map<string, string> = new Map(),
): string {
  const memoKey = `${includeParams ? '1' : '0'}:${def.id}`
  const cached = memo.get(memoKey)
  if (cached !== undefined) return cached
  if (visited.has(def.id)) return `cycle:${def.id}`
  visited.add(def.id)
  const ins = def.inputs.map(p => `${p.key}:${p.type}:${p.previewSource ?? 'default'}`).join(',')
  const outs = def.outputs.map(p => `${p.key}:${p.type}`).join(',')
  const nodesStr = def.graph.nodes
    .map(n => {
      let extra = ''
      if (isAggregateKind(n.kind)) {
        const sub = getAggregateDef(aggregateIdFromKind(n.kind))
        extra = sub ? `{${aggregateFullStructuralStamp(sub, true, new Set(visited), memo)}}` : '{missing}'
      }
      const paramEntries = Object.entries(n.params)
        .filter(([, v]) => {
          if (includeParams) return v !== undefined
          if (typeof v === 'boolean') return true
          return typeof v === 'string' && !HEX_COLOR_RE.test(v)
        })
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${serializeParamValue(v)}`)
        .join(';')
      return `${n.id}:${n.kind}:${n.signature ?? ''}${paramEntries ? `(${paramEntries})` : ''}${extra}`
    })
    .sort()
    .join('|')
  const edgesStr = def.graph.edges
    .map(e => `${e.from}.${e.output ?? ''}->${e.to}.${e.input}`)
    .sort()
    .join('|')
  const result = `AGG(${def.id}|I[${ins}]|O[${outs}]|N[${nodesStr}]|E[${edgesStr}])`
  memo.set(memoKey, result)
  return result
}

/** 计算一组自定义节点定义的整体编译期指纹（对正在直接编辑的活动自定义节点排除其自身实时滑块与颜色值）。 */
export function aggregateDefsStructuralStamp(
  aggregates: readonly AggregateNodeDef[] | undefined,
  activeAggregateId?: string | null,
): string {
  if (!aggregates || aggregates.length === 0) return ''
  const memo = new Map<string, string>()
  return aggregates
    .map(a => aggregateFullStructuralStamp(a, a.id !== activeAggregateId, new Set(), memo))
    .join('##')
}

/** 构造专属 `aggregateInput`（自定义输入选择器）节点的静态多态 `NodeDefinition`。 */
export function buildAggregateInputDefinition(): NodeDefinition {
  return defineNode({
    kind: AGGREGATE_INPUT_KIND,
    label: '自定义输入',
    en: 'Custom Input',
    color: '#38e8ff',
    icon: 'aggregateInput',
    description:
      '引用当前自定义节点在「节点接口」中声明的单个输入端口。支持在画布不同位置放置多个引用节点，输出类型按所选输入端口自动推断。',
    types: ['<N extends GenDim, T>(): gen<N, T>', '<N>(): mat<N>'],
    idStyle: 'pivot',
    preferredFirst: 'scalar',
    overloadable: false,
    signatureSelectable: false,
    readout: true,
    wrapOutput: true,
    outputLabel: '输入值',
    monomorph({ outputs }) {
      const outType = outputs[0]?.type ?? 'scalar'
      return {
        output: outType,
        params: [
          stringParam('portKey', '选择输入端口', '', {
            compileTime: true,
            description: '绑定当前自定义节点在「节点接口」中预先定义的输入端口键',
          }),
        ],
        compile<T>(ctx: NodeCompileContext<T>): NodeOutput<T> {
          const portKey = String(ctx.node.params.portKey ?? '')
          return (portKey ? ctx.aggregateInputs?.get(portKey) : undefined) ?? ctx.ops.zero(outType)
        },
      }
    },
    compile<T>(ctx: NodeCompileContext<T>): NodeOutput<T> {
      const portKey = String(ctx.node.params.portKey ?? '')
      return (portKey ? ctx.aggregateInputs?.get(portKey) : undefined) ?? ctx.ops.zero('scalar')
    },
  })
}

/** 构造专属 `aggregateOutput` 节点在指定聚合定义下的具体 `NodeDefinition`。 */
export function buildAggregateOutputDefinition(def?: AggregateNodeDef): NodeDefinition {
  const inputs: InputPort[] = (def?.outputs ?? []).map(p => ({
    key: p.key,
    label: p.label,
    type: p.type,
    description: p.description?.trim() || `自定义节点输出端口「${p.label}」`,
  }))
  const firstType = inputs[0]?.type ?? 'color'
  return defineNode({
    kind: AGGREGATE_OUTPUT_KIND,
    label: '自定义输出',
    en: def ? `Out · ${inputs.length}` : 'Custom Output',
    color: '#34d399',
    icon: 'aggregateOutput',
    description: '自定义节点专属输出锚点；连入此节点各端口的纯运算结果将作为外部自定义节点的对应输出端口暴露。',
    inputs,
    output: null,
    previewType: firstType,
    compile<T>(ctx: NodeCompileContext<T>): NodeOutput<T> {
      const lanes: Record<string, T> = {}
      for (const port of inputs) {
        lanes[port.key] = ctx.ops.let(ctx.inputs.input(port.key, ctx.ops.zero(port.type)))
      }
      if (inputs.length === 0) return ctx.ops.zero('color')
      return splitOutput<T>(lanes[inputs[0]!.key]!, lanes)
    },
  })
}

/** 按接口指纹缓存 `aggregateOutput` 的动态 `NodeDefinition`，避免高频 `withAggregateInterface` 重复解析签名。 */
const outputDefCache = new Map<string, NodeDefinition>()

function cachedAggregateOutputDefinition(def: AggregateNodeDef, stamp = aggregateInterfaceStamp(def)): NodeDefinition {
  const hit = outputDefCache.get(stamp)
  if (hit) return hit
  const built = buildAggregateOutputDefinition(def)
  if (outputDefCache.size > 128) outputDefCache.clear()
  outputDefCache.set(stamp, built)
  return built
}

/** 将用户自定义 `AggregateNodeDef` 构造为完全兼容类型求解器、画布与编译器的 `NodeDefinition`。 */
function buildAggregateNodeDefinition(def: AggregateNodeDef): NodeDefinition {
  const inputs: InputPort[] = def.inputs.map(p => ({
    key: p.key,
    label: p.label,
    type: p.type,
    description: p.description?.trim() || `传入自定义节点「${def.name}」的「${p.label}」参数`,
  }))
  const outputs: OutputPort[] = def.outputs.map(p => ({
    key: p.key,
    label: p.label,
    type: p.type,
    description: p.description?.trim() || `自定义节点「${def.name}」的「${p.label}」输出`,
  }))
  const params: ParamSpec[] = def.inputs.map(aggregatePortToParamSpec)
  const firstOutType = outputs[0]?.type ?? 'color'
  const shortEn = (def.en?.trim() || 'Custom Node').slice(0, 15)

  return defineNode({
    kind: aggregateKindOf(def.id),
    label: def.name,
    en: shortEn,
    group: '自定义节点',
    color: def.color || '#38bdf8',
    icon: 'aggregate',
    description: def.description || `纯运算自定义节点「${def.name}」（${def.inputs.length} 输入 · ${def.outputs.length} 输出）。`,
    inputs,
    outputs,
    params,
    defaultPreview: firstOutType === 'color' || firstOutType === 'scalar',
    previewType: firstOutType,
    readout: outputs.length === 1 && isMathPortType(outputs[0]!.type) && isScalarType(outputs[0]!.type),
    compile<T>(ctx: NodeCompileContext<T>): NodeOutput<T> {
      const liveDef = getAggregateDef(def.id) ?? def
      if (!ctx.compileAggregate) {
        const lanes: Record<string, T> = {}
        for (const p of outputs) lanes[p.key!] = ctx.ops.zero(p.type)
        const primary = outputs[0] ? lanes[outputs[0].key!]! : ctx.ops.zero('color')
        return splitOutput(primary, lanes)
      }
      const boundInputs = new Map<string, T>()
      for (const port of liveDef.inputs) {
        const defaultLanes = uniformValueToLanes(port.defaultValue, port.type)
        const val = ctx.inputs.typed(port.key, port.type, defaultLanes)
        boundInputs.set(port.key, ctx.ops.let(val))
      }
      return ctx.compileAggregate(liveDef.id, boundInputs)
    },
  })
}

interface RegisteredAggregate {
  def: AggregateNodeDef
  nodeDef: NodeDefinition
  stamp: string
}

const activeAggregateMap = new Map<string, RegisteredAggregate>()
let activeEditorInterface: {
  def: AggregateNodeDef
  outputDef: NodeDefinition
  stamp: string
} | null = null

const defaultAnchorOutputDef = buildAggregateOutputDefinition()

interface AggregateScopeLayer {
  readonly map: Map<string, RegisteredAggregate>
  readonly isolated: boolean
}

const aggregateScopeStack: AggregateScopeLayer[] = []
const interfaceScopeStack: { def: AggregateNodeDef; outputDef: NodeDefinition }[] = []

let registryVersion = 0

/** 读取当前聚合节点注册表递增版本号（用于 Vue 响应刷新与画布元数据缓存键失效）。 */
export function getAggregateRegistryVersion(): number {
  return registryVersion
}

/** 同步编辑器当前激活文档（及可选额外可见聚合库）的全部自定义聚合节点定义到运行时目录。 */
export function syncAggregateRegistry(aggregates: readonly AggregateNodeDef[]): void {
  const nextIds = new Set<string>()
  let changed = false

  for (const def of aggregates) {
    nextIds.add(def.id)
    const stamp = aggregateInterfaceStamp(def)
    const prev = activeAggregateMap.get(def.id)
    if (!prev || prev.stamp !== stamp) {
      activeAggregateMap.set(def.id, { def, nodeDef: buildAggregateNodeDefinition(def), stamp })
      changed = true
    } else if (prev.def !== def) {
      prev.def = def
    }
  }

  for (const existingId of [...activeAggregateMap.keys()]) {
    if (!nextIds.has(existingId)) {
      activeAggregateMap.delete(existingId)
      changed = true
    }
  }

  if (changed) registryVersion++
}

/** 设置当前画布正在编辑的聚合节点接口（供 `aggregateInput` / `aggregateOutput` 动态反射端口）。 */
export function setActiveAggregateInterface(def: AggregateNodeDef | null): void {
  if (!def) {
    if (activeEditorInterface !== null) {
      activeEditorInterface = null
      registryVersion++
    }
    return
  }
  const stamp = aggregateInterfaceStamp(def)
  if (activeEditorInterface && activeEditorInterface.stamp === stamp && activeEditorInterface.def === def) {
    return
  }
  activeEditorInterface = {
    def,
    outputDef: cachedAggregateOutputDefinition(def, stamp),
    stamp,
  }
  registryVersion++
}

/** 获取当前处于活动作用域或编辑器的自定义节点接口定义。 */
export function getActiveAggregateInterface(): AggregateNodeDef | null {
  const scoped = interfaceScopeStack.at(-1)
  if (scoped) return scoped.def
  return activeEditorInterface?.def ?? null
}

/** 在同步回调函数内临时压栈指定的 `aggregateOutput` 接口定义（支持任意嵌套调用，按接口指纹缓存）。 */
export function withAggregateInterface<R>(def: AggregateNodeDef, fn: () => R): R {
  interfaceScopeStack.push({
    def,
    outputDef: cachedAggregateOutputDefinition(def),
  })
  try {
    return fn()
  } finally {
    interfaceScopeStack.pop()
  }
}

function buildAggregateScopeMap(aggregates: readonly AggregateNodeDef[] | undefined): Map<string, RegisteredAggregate> {
  const layer = new Map<string, RegisteredAggregate>()
  if (!aggregates) return layer
  for (const def of aggregates) {
    layer.set(def.id, {
      def,
      nodeDef: buildAggregateNodeDefinition(def),
      stamp: aggregateInterfaceStamp(def),
    })
  }
  return layer
}

/** 在同步回调函数内临时叠加一组聚合节点定义（供 Showcase 案例池与离线导出使用；未命中时允许回退至外层注册表）。 */
export function withScopedAggregates<R>(aggregates: readonly AggregateNodeDef[] | undefined, fn: () => R): R {
  if (!aggregates || aggregates.length === 0) return fn()
  aggregateScopeStack.push({ map: buildAggregateScopeMap(aggregates), isolated: false })
  try {
    return fn()
  } finally {
    aggregateScopeStack.pop()
  }
}

/**
 * 在完全隔离的作用域内执行同步回调（供文档导入与反序列化严格校验使用）。
 * 作用域内仅允许解析当前文档自身声明的 `aggregates`，绝不穿透读取全局编辑器或个人本地聚合库。
 */
export function withIsolatedAggregates<R>(aggregates: readonly AggregateNodeDef[] | undefined, fn: () => R): R {
  aggregateScopeStack.push({ map: buildAggregateScopeMap(aggregates), isolated: true })
  try {
    return fn()
  } finally {
    aggregateScopeStack.pop()
  }
}

/** 按聚合定义 ID 查询当前作用域或全局注册表中的 `AggregateNodeDef`。 */
export function getAggregateDef(id: string): AggregateNodeDef | undefined {
  for (let i = aggregateScopeStack.length - 1; i >= 0; i--) {
    const layer = aggregateScopeStack[i]!
    const hit = layer.map.get(id)
    if (hit) return hit.def
    if (layer.isolated) return undefined
  }
  return activeAggregateMap.get(id)?.def
}

/** 按自定义节点 `kind`（`agg:<id>` 或 `aggregateOutput`）解析动态 `NodeDefinition`。 */
export function resolveDynamicAggregateNodeDef(kind: string): NodeDefinition | undefined {
  if (kind === AGGREGATE_OUTPUT_KIND) {
    return interfaceScopeStack.at(-1)?.outputDef ?? activeEditorInterface?.outputDef ?? defaultAnchorOutputDef
  }
  if (!isAggregateKind(kind)) return undefined
  const id = aggregateIdFromKind(kind)
  for (let i = aggregateScopeStack.length - 1; i >= 0; i--) {
    const layer = aggregateScopeStack[i]!
    const hit = layer.map.get(id)
    if (hit) return hit.nodeDef
    if (layer.isolated) return undefined
  }
  return activeAggregateMap.get(id)?.nodeDef
}

/**
 * 构造调用/导出自定义节点时使用的固化内联 `ShaderOps` 包装器：
 * 自定义节点在使用时内部参数已固化，所有未连线固定参数直接内联为强类型编译期字面常量，不分配任何 Uniform。
 */
export function wrapOpsForAggregate<T>(ops: ShaderOps<T>): ShaderOps<T> {
  return {
    ...ops,
    param: (_nodeId, _key, value, _channel, valueType = 'scalar') =>
      ops.scalar(laneType(valueType), value),
  }
}
