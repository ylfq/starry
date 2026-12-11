/**
 * 节点编译期输入解析器。
 * 遵循「连线优先」原则：已连接端口自动应用隐式类型转换，未连接端口自动分配共享 GPU uniform。
 */

import { isScalarType, matrixSize, type MathType, type MatrixType, type VectorType } from '../../math'
import type { GNode, NodeSignature, PortType } from '../GraphTypes'
import type { ShaderOps } from './ShaderOperations'

/** 单条入边在编译期求值后的源表达式及其具体输出类型。 */
export interface InputSource<T> {
  value: T
  type: PortType
}

/** 注入给各节点 `compile` 函数的强类型输入读取器。 */
export interface NodeInputs<T> {
  connected: (key: string) => boolean
  sourceType: (key: string) => PortType | undefined
  /** 读取连线值（若存在合法隐式转换则自动转换为端口期望类型）；未连接时返回 `fallback`。 */
  input: (key: string, fallback: T) => T
  /** 读取 RGB 颜色连线输入（自动处理 `gen<1>` 扩展与数值互转）；未连接时返回 `fallback`。 */
  color: (key: string, fallback: T) => T
  /** 读取标量端口：已连线时自动转换到 `f32`，未连线返回共享标量 uniform。 */
  scalar: (key: string) => T
  /** 读取 RGB 颜色端口：已连线时自动转换到 `vec3<f32>`，未连线返回由 3 通道 uniform 打包的 `vec3`。 */
  swatch: (key: string) => T
  /** 读取强类型数学端口：已连线时按隐式转换规则转换到目标类型；未连线按类型打包共享 uniform。 */
  typed: (key: string, type: MathType, fallback: number[]) => T
}

/** 为指定节点与具体签名构造输入读取器。 */
export function createInputs<T>(
  node: GNode,
  signature: Pick<NodeSignature, 'inputs' | 'defaults'>,
  ops: ShaderOps<T>,
  sources: Map<string, InputSource<T>>,
): NodeInputs<T> {
  const { id } = node
  const { defaults } = signature
  const expectedTypes = new Map(signature.inputs.map(p => [p.key, p.type]))

  const connected = (key: string): boolean => sources.has(key)
  const sourceType = (key: string): PortType | undefined => sources.get(key)?.type

  const input = (key: string, fallback: T): T => {
    const source = sources.get(key)
    if (!source) return fallback
    const target = expectedTypes.get(key)
    return target && source.type !== target ? ops.cast(source.value, source.type, target) : source.value
  }

  const color = (key: string, fallback: T): T => {
    const source = sources.get(key)
    if (!source) return fallback
    return source.type === 'color' ? source.value : ops.cast(source.value, source.type, 'color')
  }

  const scalar = (key: string): T => {
    const source = sources.get(key)
    if (source) return source.type === 'scalar' ? source.value : ops.cast(source.value, source.type, 'scalar')
    const value = Number(node.params[key] ?? defaults[key])
    return ops.param(id, key, value)
  }

  // 将 `#rgb` / `#rrggbb` 十六进制色值拆解为三个归一化 [0, 1] uniform 通道并拼装为 vec3
  const swatch = (key: string): T => {
    const source = sources.get(key)
    if (source) return source.type === 'color' ? source.value : ops.cast(source.value, source.type, 'color')
    const hex = String(node.params[key] ?? defaults[key]).replace('#', '')
    const channels = parseInt(hex.length === 3 ? [...hex].map(c => c + c).join('') : hex, 16)
    const channel = (i: 0 | 1 | 2) => {
      const value = ((channels >> ((2 - i) * 8)) & 255) / 255
      return ops.param(id, key, value, i)
    }
    return ops.vec('color', channel(0), channel(1), channel(2))
  }

  // 未连线时兼容标量/数组本地参数，按目标类型的通道数分配 uniform 并构造标量/向量/方阵
  const typed = (key: string, type: MathType, fallback: number[]): T => {
    const source = sources.get(key)
    if (source) {
      return source.type === type ? source.value : ops.cast(source.value, source.type, type)
    }
    const original = node.params[key]
    const local = Array.isArray(original) ? original : typeof original === 'number' ? [original] : fallback
    if (isScalarType(type)) {
      return ops.param(id, key, local[0] ?? fallback[0]!, undefined, type)
    }
    const channels = fallback.map((value, i) => ops.param(id, key, local[i] ?? value, i, type))
    if (matrixSize(type)) return ops.mat(type as MatrixType, ...channels)
    return ops.vec(type as VectorType, ...channels)
  }

  return { connected, sourceType, input, color, scalar, swatch, typed }
}
