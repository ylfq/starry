/**
 * 自定义聚合节点（Custom Aggregation Node）数据模型、端口命名规整、深拷贝与起步模板。
 */

import type { CanvasFrame } from '@starry/node-canvas/core'
import type { MathType } from '../../math'
import type { Graph, Kind } from '../GraphTypes'
import { isUniformMathType, type MaterialUniformValue } from '../MaterialDefs'
import { sanitizeShaderIdent, uniqueIdentifier } from '../ShaderIdent'

/** 聚合节点实例 `kind` 统一前缀（`agg:<id>`）。 */
export const AGGREGATE_KIND_PREFIX = 'agg:'
/** 聚合节点内部专属输入锚点节点 `kind`。 */
export const AGGREGATE_INPUT_KIND = 'aggregateInput'
/** 聚合节点内部专属输出锚点节点 `kind`。 */
export const AGGREGATE_OUTPUT_KIND = 'aggregateOutput'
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
  /** 内部纯运算子图（含 1 个 `aggregateOutput` 与 0..N 个 `aggregateInput`）。 */
  graph: Graph
  /** 子图画布上的框架注释列表（不进入计算图）。 */
  frames?: CanvasFrame[] | undefined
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

/** 校验聚合端口类型是否属于合法的 19 种 WGSL 数学类型。 */
export function isAggregatePortMathType(raw: unknown): raw is MathType {
  return isUniformMathType(raw)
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
  return uniqueIdentifier(desired, fallbackPrefix, existingKeys, sanitizeAggregatePortKey)
}

/** 校验并规整聚合输入端口的预览模拟源（仅类型匹配时保留，否则回退 `'default'`）。 */
export function normalizePreviewSource(raw: unknown, type: MathType): AggregatePreviewSource {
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
    ...(def.frames && def.frames.length > 0 ? { frames: def.frames.map(f => ({ ...f })) } : {}),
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
