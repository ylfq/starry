/**
 * 自定义聚合节点（Custom Aggregation Node）数据模型、纯运算安全白名单、无环依赖校验与运行时动态注册表。
 *
 * 设计约束：
 * - 聚合节点内部仅允许使用无外部着色器依赖的纯计算节点（数学、向量/矩阵、构造拆分、常量、仿射变换矩阵、
 *   纯数学程序噪声、纯数学色彩/混合工具、专属聚合输入输出节点以及无循环嵌套的其他聚合节点）；
 * - 严禁在聚合节点内部使用任何绑定于着色器管线或外部资源的节点（如 UV、时间、Uniform、几何流、Attribute、
 *   Varying、相机/空间矩阵、位图贴图、屏幕导数、视差、材质着色器与着色器终点输出）；
 * - 专属 `aggregateInput` / `aggregateOutput` 节点与外部 `agg:<id>` 实例严格共享同一份接口端口定义。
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
} from '../math'
import { isSplitOutput, sanitizeShaderIdent, splitOutput, type NodeOutput, type ShaderOps } from './compile/ShaderOperations'
import type {
  Graph,
  InputPort,
  Kind,
  NodeCompileContext,
  NodeDefinition,
  OutputPort,
} from './GraphTypes'
import {
  adaptUniformValueForType,
  defaultUniformValueForType,
  isUniformMathType,
  uniformValueToLanes,
  type MaterialUniformValue,
} from './MaterialDefs'
import { defineNode } from './NodeDefinitionFactory'
import { isBuiltinAllowedInAggregate } from './NodeTaxonomy'
import { rangeParam, stringParam, tupleParam, type ParamSpec } from './ParamSpecs'

/** 聚合节点实例 `kind` 统一前缀（`agg:<id>`）。 */
export const AGGREGATE_KIND_PREFIX = 'agg:'
/** 聚合节点内部专属输入锚点节点 `kind`。 */
export const AGGREGATE_INPUT_KIND = 'aggregateInput'
/** 聚合节点内部专属输出锚点节点 `kind`。 */
export const AGGREGATE_OUTPUT_KIND = 'aggregateOutput'
/** 聚合节点内部固定输入节点 ID。 */
export const AGGREGATE_INPUT_NODE_ID = 'aggregate-input'
/** 聚合节点内部固定输出节点 ID。 */
export const AGGREGATE_OUTPUT_NODE_ID = 'aggregate-output'

/** 聚合节点独立预览测试台允许的虚拟输入源（严禁参与外部着色器调用，仅作编辑期预览激励）。 */
export type AggregatePreviewSource = 'default' | 'uv' | 'position' | 'time'

/** 聚合节点单个输入或输出端口定义。 */
export interface AggregatePortDef {
  /** 端口稳定键（合法 WGSL 标识符，在输入或输出列表内唯一）。 */
  key: string
  /** 面向用户的可读展示标签（支持中文）。 */
  label: string
  /** 端口强类型 WGSL 数学类型（支持全部 19 种 MathType）。 */
  type: MathType
  /** 仅输入端口使用：未连线时的默认常量值。 */
  defaultValue?: MaterialUniformValue | undefined
  /** 可选端口说明文字。 */
  description?: string | undefined
  /** 仅输入端口且仅在独立编辑聚合节点时的预览测试台生效（不进入外部着色器调用）。 */
  previewSource?: AggregatePreviewSource | undefined
}

/** 自定义聚合节点的完整定义。 */
export interface AggregateNodeDef {
  /** 全局唯一稳定标识（如 `agg_amber_simplex`）。 */
  id: string
  /** 展示名称（如「琥珀单纯形」）。 */
  name: string
  /** 可选英文短标识（用于卡片副标题与 TSL 导出函数名）。 */
  en?: string | undefined
  /** 可选功能说明。 */
  description?: string | undefined
  /** 卡片主题强调色（十六进制）。 */
  color?: string | undefined
  /** 有序输入端口列表（0..16）。 */
  inputs: AggregatePortDef[]
  /** 有序输出端口列表（1..16）。 */
  outputs: AggregatePortDef[]
  /** 内部纯运算子图（含且仅含 1 个 `aggregateInput` 与 1 个 `aggregateOutput`）。 */
  graph: Graph
}

/** 签名解析器与 WGSL 保留关键字集合，避免端口键与类型 DSL 冲突。 */
const RESERVED_PORT_KEYS = new Set([
  'f32',
  'i32',
  'u32',
  'bool',
  'void',
  'vec',
  'vec2',
  'vec3',
  'vec4',
  'gen',
  'mat',
  'mat2',
  'mat3',
  'mat4',
  'extends',
  'Tuple',
  'Dim',
  'GenDim',
  'Num',
  'Int',
  'Signed',
  'Scalar',
])

/** 聚合节点默认配色候选表。 */
export const AGGREGATE_COLOR_PRESETS: readonly string[] = [
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#f59e0b',
  '#f472b6',
  '#60a5fa',
  '#2dd4bf',
] as const

/** 判断 `kind` 是否为自定义聚合节点实例类型（`agg:<id>`）。 */
export function isAggregateKind(kind: unknown): kind is string {
  return typeof kind === 'string' && kind.startsWith(AGGREGATE_KIND_PREFIX) && kind.length > AGGREGATE_KIND_PREFIX.length
}

/** 从自定义聚合节点 `kind` 提取聚合定义 ID。 */
export function aggregateIdFromKind(kind: string): string {
  return isAggregateKind(kind) ? kind.slice(AGGREGATE_KIND_PREFIX.length) : ''
}

/** 由聚合定义 ID 构造对应节点 `kind`。 */
export function aggregateKindOf(id: string): Kind {
  return `${AGGREGATE_KIND_PREFIX}${id}`
}

/** 判断节点类型是否为聚合专属输入节点。 */
export function isAggregateInputKind(kind: unknown): kind is typeof AGGREGATE_INPUT_KIND {
  return kind === AGGREGATE_INPUT_KIND
}

/** 判断节点类型是否为聚合专属输出节点。 */
export function isAggregateOutputKind(kind: unknown): kind is typeof AGGREGATE_OUTPUT_KIND {
  return kind === AGGREGATE_OUTPUT_KIND
}

/** 判断节点类型是否为聚合专属输入或输出锚点节点。 */
export function isAggregateAnchorKind(kind: unknown): boolean {
  return kind === AGGREGATE_INPUT_KIND || kind === AGGREGATE_OUTPUT_KIND
}

/** 将任意文本规整为合法的聚合端口键（避开 DSL / WGSL 类型关键字）。 */
export function sanitizeAggregatePortKey(raw: string, fallback = 'port'): string {
  let ident = sanitizeShaderIdent(raw, fallback)
  if (RESERVED_PORT_KEYS.has(ident)) {
    ident = `p_${ident}`
  }
  return ident.slice(0, 40)
}

/** 生成端口列表内不冲突的唯一合法端口键。 */
export function uniqueAggregatePortKey(
  desired: string,
  fallbackPrefix: string,
  existingKeys: Iterable<string>,
): string {
  const taken = new Set(existingKeys)
  const base = sanitizeAggregatePortKey(desired, fallbackPrefix)
  if (!taken.has(base)) return base
  const stem = base.replace(/_\d+$/, '') || fallbackPrefix
  let idx = 2
  while (taken.has(`${stem}_${idx}`)) idx++
  return `${stem}_${idx}`
}

/** 校验并规整聚合输入端口的预览模拟源（仅类型匹配时保留，否则回退 `'default'`）。 */
export function normalizePreviewSource(
  raw: unknown,
  type: MathType,
): AggregatePreviewSource {
  if (raw === 'uv' && type === 'uv') return 'uv'
  if (raw === 'position' && type === 'color') return 'position'
  if (raw === 'time' && type === 'scalar') return 'time'
  return 'default'
}

/** 查询指定 WGSL 类型支持的预览测试台模拟源选项。 */
export function previewSourcesForType(type: MathType): readonly { value: AggregatePreviewSource; label: string }[] {
  if (type === 'uv') {
    return [
      { value: 'default', label: '使用默认常量' },
      { value: 'uv', label: '模拟预览 UV' },
    ]
  }
  if (type === 'color') {
    return [
      { value: 'default', label: '使用默认常量' },
      { value: 'position', label: '模拟预览坐标' },
    ]
  }
  if (type === 'scalar') {
    return [
      { value: 'default', label: '使用默认常量' },
      { value: 'time', label: '模拟预览时钟' },
    ]
  }
  return [{ value: 'default', label: '使用默认常量' }]
}

/** 深拷贝单个聚合端口定义。 */
export function cloneAggregatePortDef(port: AggregatePortDef): AggregatePortDef {
  return {
    key: port.key,
    label: port.label,
    type: port.type,
    ...(port.defaultValue !== undefined
      ? { defaultValue: Array.isArray(port.defaultValue) ? [...port.defaultValue] : port.defaultValue }
      : {}),
    ...(port.description ? { description: port.description } : {}),
    ...(port.previewSource && port.previewSource !== 'default' ? { previewSource: port.previewSource } : {}),
  }
}

/** 深拷贝聚合节点子图。 */
function cloneGraph(graph: Graph): Graph {
  return {
    nodes: graph.nodes.map(n => ({
      ...n,
      params: Object.fromEntries(
        Object.entries(n.params).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]),
      ),
      ...(n.overloadParams
        ? {
            overloadParams: Object.fromEntries(
              Object.entries(n.overloadParams).map(([sig, sub]) => [
                sig,
                sub
                  ? Object.fromEntries(
                      Object.entries(sub).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]),
                    )
                  : undefined,
              ]),
            ),
          }
        : {}),
    })),
    edges: graph.edges.map(e => ({ ...e })),
  }
}

/** 深拷贝完整聚合节点定义。 */
export function cloneAggregateDef(def: AggregateNodeDef): AggregateNodeDef {
  return {
    id: def.id,
    name: def.name,
    ...(def.en ? { en: def.en } : {}),
    ...(def.description ? { description: def.description } : {}),
    ...(def.color ? { color: def.color } : {}),
    inputs: def.inputs.map(cloneAggregatePortDef),
    outputs: def.outputs.map(cloneAggregatePortDef),
    graph: cloneGraph(def.graph),
  }
}

/** 生成一份起步可用的默认聚合节点（UV 坐标输入 → 缩放单纯形噪声 → 渐变色输出，零外部着色器依赖）。 */
export function createStarterAggregateDef(init?: {
  id?: string
  name?: string
  en?: string
  color?: string
  empty?: boolean
}): AggregateNodeDef {
  const token = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
  const id = init?.id ?? `agg_${token}`
  const name = init?.name ?? '自定义节点'
  const en = init?.en ?? 'Custom Node'
  const color = init?.color ?? '#38bdf8'

  if (init?.empty) {
    return {
      id,
      name,
      en,
      description: '纯运算自定义节点，仅包含无外部着色器依赖的数学与程序化运算。',
      color,
      inputs: [
        {
          key: 'coord',
          label: '坐标',
          type: 'uv',
          defaultValue: [0.5, 0.5],
          previewSource: 'uv',
          description: '输入二维采样坐标',
        },
        {
          key: 'scale',
          label: '缩放',
          type: 'scalar',
          defaultValue: 4,
          description: '运算缩放系数',
        },
      ],
      outputs: [
        {
          key: 'result',
          label: '结果',
          type: 'color',
          description: '自定义节点运算输出颜色',
        },
      ],
      graph: {
        nodes: [
          {
            id: 'aggregateInput-1',
            kind: AGGREGATE_INPUT_KIND,
            signature: 'uv',
            x: 0,
            y: 80,
            params: { portKey: 'coord' },
          },
          { id: AGGREGATE_OUTPUT_NODE_ID, kind: AGGREGATE_OUTPUT_KIND, x: 640, y: 80, params: {} },
        ],
        edges: [],
      },
    }
  }

  return {
    id,
    name,
    en,
    description: '基于输入坐标与缩放系数的纯运算程序化图案自定义节点，可在任意着色器中复用。',
    color,
    inputs: [
      {
        key: 'coord',
        label: '坐标',
        type: 'uv',
        defaultValue: [0.5, 0.5],
        previewSource: 'uv',
        description: '输入二维坐标（由调用方传入 UV 或自定义坐标）',
      },
      {
        key: 'scale',
        label: '频率缩放',
        type: 'scalar',
        defaultValue: 5,
        description: '图案空间缩放倍率',
      },
    ],
    outputs: [
      {
        key: 'color',
        label: '颜色',
        type: 'color',
        description: '程序化色带映射后的 RGB 颜色',
      },
      {
        key: 'mask',
        label: '灰度遮罩',
        type: 'scalar',
        description: '归一化噪声强度标量',
      },
    ],
    graph: {
      nodes: [
        {
          id: 'aggregateInput-1',
          kind: AGGREGATE_INPUT_KIND,
          signature: 'uv',
          x: 0,
          y: 20,
          params: { portKey: 'coord' },
        },
        {
          id: 'aggregateInput-2',
          kind: AGGREGATE_INPUT_KIND,
          x: 0,
          y: 170,
          params: { portKey: 'scale' },
        },
        { id: 'product-1', kind: 'product', signature: 'uv', x: 300, y: 80, params: { a: [0, 0], b: [5, 5] } },
        { id: 'simplexNoise-1', kind: 'simplexNoise', x: 600, y: 80, params: { seed: 0 } },
        {
          id: 'ramp-1',
          kind: 'ramp',
          x: 910,
          y: 20,
          params: { shadow: '#161b26', mid: '#2f8299', highlight: '#bdf4ff', contrast: 1.2 },
        },
        { id: AGGREGATE_OUTPUT_NODE_ID, kind: AGGREGATE_OUTPUT_KIND, x: 1230, y: 80, params: {} },
      ],
      edges: [
        { from: 'aggregateInput-1', to: 'product-1', input: 'a' },
        { from: 'aggregateInput-2', to: 'product-1', input: 'b' },
        { from: 'product-1', to: 'simplexNoise-1', input: 'coord' },
        { from: 'simplexNoise-1', to: 'ramp-1', input: 'factor' },
        { from: 'ramp-1', to: AGGREGATE_OUTPUT_NODE_ID, input: 'color' },
        { from: 'simplexNoise-1', to: AGGREGATE_OUTPUT_NODE_ID, input: 'mask' },
      ],
    },
  }
}

/** 收集聚合节点子图中直接引用的所有子聚合节点 ID 集合。 */
export function directAggregateDependencies(graph: Graph): Set<string> {
  const deps = new Set<string>()
  for (const node of graph.nodes) {
    if (isAggregateKind(node.kind)) {
      deps.add(aggregateIdFromKind(node.kind))
    }
  }
  return deps
}

/** 收集某聚合节点及其全部传递依赖的子聚合节点 ID（按拓扑深度由浅入深去重返回）。 */
export function collectTransitiveAggregateIds(
  rootIds: Iterable<string>,
  allAggregates: readonly AggregateNodeDef[],
): string[] {
  const byId = new Map(allAggregates.map(a => [a.id, a]))
  const visited = new Set<string>()
  const ordered: string[] = []
  const visit = (id: string): void => {
    if (visited.has(id)) return
    visited.add(id)
    const def = byId.get(id)
    if (!def) return
    for (const depId of directAggregateDependencies(def.graph)) {
      visit(depId)
    }
    ordered.push(id)
  }
  for (const id of rootIds) visit(id)
  return ordered
}

/** 判断在 `parentId` 内部嵌套调用 `candidateChildId` 是否会产生直接或间接循环引用。 */
export function wouldAggregateCreateCycle(
  parentId: string,
  candidateChildId: string,
  allAggregates: readonly AggregateNodeDef[],
): boolean {
  if (parentId === candidateChildId) return true
  const byId = new Map(allAggregates.map(a => [a.id, a]))
  const visited = new Set<string>()
  const stack = [candidateChildId]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur === parentId) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    const def = byId.get(cur)
    if (!def) continue
    for (const dep of directAggregateDependencies(def.graph)) {
      stack.push(dep)
    }
  }
  return false
}

/** 校验整组聚合节点定义之间是否严格无循环引用（DAG）。 */
export function validateAggregateDag(aggregates: readonly AggregateNodeDef[]): boolean {
  const byId = new Map(aggregates.map(a => [a.id, a]))
  const state = new Map<string, 1 | 2>() // 1 = visiting, 2 = done
  const dfs = (id: string): boolean => {
    const st = state.get(id)
    if (st === 1) return false
    if (st === 2) return true
    state.set(id, 1)
    const def = byId.get(id)
    if (def) {
      for (const dep of directAggregateDependencies(def.graph)) {
        if (!byId.has(dep) || !dfs(dep)) return false
      }
    }
    state.set(id, 2)
    return true
  }
  for (const agg of aggregates) {
    if (!dfs(agg.id)) return false
  }
  return true
}

/**
 * 判断指定节点类型 `kind` 是否允许出现在聚合节点子图中：
 * - 允许专属 `aggregateInput` / `aggregateOutput` 锚点节点；
 * - 允许白名单内的纯计算内建节点（严禁着色器输入/输出/几何/贴图/导数/材质着色器）；
 * - 允许嵌套无循环引用的其他自定义聚合节点。
 */
export function isAllowedInAggregate(
  kind: Kind,
  currentAggregateId?: string,
  allAggregates?: readonly AggregateNodeDef[],
): boolean {
  if (isAggregateAnchorKind(kind)) return true
  if (isAggregateKind(kind)) {
    const childId = aggregateIdFromKind(kind)
    if (!childId) return false
    if (currentAggregateId && allAggregates) {
      return !wouldAggregateCreateCycle(currentAggregateId, childId, allAggregates)
    }
    return currentAggregateId ? childId !== currentAggregateId : true
  }
  return isBuiltinAllowedInAggregate(kind)
}

/** 将单个聚合输入端口转换为外部实例节点上可编辑的 `ParamSpec`（支持全部 19 种 WGSL 数学类型）。 */
export function aggregatePortToParamSpec(port: AggregatePortDef): ParamSpec {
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

/** 计算单个聚合节点接口的轻量指纹（用于画布节点卡片元数据与悬停说明缓存失效判定）。 */
export function aggregateInterfaceStamp(
  def: Pick<AggregateNodeDef, 'id' | 'name' | 'en' | 'description' | 'color' | 'inputs' | 'outputs'>,
): string {
  const ins = def.inputs
    .map(p => `${p.key}:${p.label}:${p.type}:${p.previewSource ?? ''}:${p.description ?? ''}`)
    .join(',')
  const outs = def.outputs.map(p => `${p.key}:${p.label}:${p.type}:${p.description ?? ''}`).join(',')
  return `${def.id}|${def.name}|${def.en ?? ''}|${def.description ?? ''}|${def.color ?? ''}|I[${ins}]|O[${outs}]`
}

/** 确定性序列化节点参数值（用于已固化自定义节点的编译期常量指纹）。 */
function serializeParamValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(v => String(v)).join(',')}]`
  return String(value)
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

/**
 * 计算单个自定义节点及其完整内部子图的结构指纹（用于 GPU ProgramCache 与 ReadoutKernel 缓存键）：
 * - `includeParams = true`（已固化/被外层调用时）：包含所有内部节点参数值，因为这些参数在调用期已内联为编译期常量；
 * - `includeParams = false`（正在画布中直接编辑时）：仅保留非颜色的编译期字符串/布尔开关，确保拖动内部节点滑块与拾色器时走 `UniformStore` 零重编译；
 * - 内置 `memo` 缓存避免菱形嵌套聚合节点造成指数级指纹膨胀。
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
        // 嵌套子自定义节点在任意场景下都是已固化调用，始终包含其全部内部常量参数
        extra = sub ? `{${aggregateFullStructuralStamp(sub, true, new Set(visited), memo)}}` : '{missing}'
      }
      const paramEntries = Object.entries(n.params)
        .filter(([, v]) => {
          if (includeParams) return v !== undefined
          if (typeof v === 'boolean') return true
          // 拾色器十六进制颜色值在编辑期通过 UniformStore 实时更新，不计入编译期结构指纹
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

// ── 运行时作用域与动态注册表 ──────────────────────────────────────────────────

/** 编译内部子图回调函数（由 `compile/index.ts` 启动期注入，避免循环依赖）。 */
export type AggregateSubgraphCompiler = <T>(
  def: AggregateNodeDef,
  ctx: NodeCompileContext<T>,
  boundInputs: ReadonlyMap<string, T>,
) => NodeOutput<T>

let subgraphCompilerImpl: AggregateSubgraphCompiler | null = null

/** 由 `graph/compile/index.ts` 注册聚合子图递归编译入口。 */
export function registerAggregateSubgraphCompiler(fn: AggregateSubgraphCompiler): void {
  subgraphCompilerImpl = fn
}

/**
 * 构造专属 `aggregateInput`（自定义输入选择器）节点的静态多态 `NodeDefinition`。
 * 与 `uniform` 节点一致：单个节点绑定一个输入端口，输出类型按所选输入端口定义自动推断，可在画布中按需放置多个引用节点。
 */
export function buildAggregateInputDefinition(): NodeDefinition {
  return defineNode({
    kind: AGGREGATE_INPUT_KIND,
    label: '自定义输入',
    en: 'Custom Input',
    group: '节点接口',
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
    group: '节点接口',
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

/** 将用户自定义 `AggregateNodeDef` 构造为完全兼容类型求解器、画布与编译器的 `NodeDefinition`。 */
export function buildAggregateNodeDefinition(def: AggregateNodeDef): NodeDefinition {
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
    readout: outputs.length === 1 && isScalarType(outputs[0]!.type),
    compile<T>(ctx: NodeCompileContext<T>): NodeOutput<T> {
      const liveDef = getAggregateDef(def.id) ?? def
      if (!subgraphCompilerImpl) {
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
      return subgraphCompilerImpl(liveDef, ctx, boundInputs)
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
    outputDef: buildAggregateOutputDefinition(def),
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

/** 在同步回调函数内临时压栈指定的 `aggregateOutput` 接口定义（支持任意嵌套调用）。 */
export function withAggregateInterface<R>(def: AggregateNodeDef, fn: () => R): R {
  interfaceScopeStack.push({
    def,
    outputDef: buildAggregateOutputDefinition(def),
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
 * 作用域内仅允许解析当前文档自身声明的 `aggregates`，绝不穿透读取全局编辑器或个人本地聚合库，
 * 确保缺失自定义节点定义的外部/不兼容文档不会误通过校验。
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

/** 列出当前全局注册表中全部已注册的自定义聚合节点定义。 */
export function getRegisteredAggregates(): readonly AggregateNodeDef[] {
  return [...activeAggregateMap.values()].map(item => item.def)
}

/** 校验聚合端口类型是否属于合法的 19 种 WGSL 数学类型。 */
export function isAggregatePortMathType(raw: unknown): raw is MathType {
  return isUniformMathType(raw)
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

/** 判断节点是否为聚合节点内有效且已绑定非零默认输出的拆分产物（供辅助检查）。 */
export function hasSplitAggregateOutput<T>(out: NodeOutput<T>): boolean {
  return isSplitOutput(out)
}
