/**
 * 原生 Three.js TSL 内联数学、位运算、打包与组合算子分派器。
 * 将无需自定义 WGSL 函数的多态数学与组合节点直接映射为内联 TSL 原语表达式（零 `wgslFn` 包装函数开销），
 * 同时由运行时 `ExpressionBuilder`（`Node`）与导出器 `TslCodeExporter`（`string`）共享唯一语义实现。
 */

import {
  components,
  laneCount,
  laneType,
  matrixSize,
  type MathType,
  type MatrixType,
  type ScalarType,
  type VectorType,
} from '../../math'
import type { ShaderOps } from './ShaderOperations'

/** `three/tsl` 中可直接按位置参数 1:1 调用的原语函数名联合类型。 */
export type TslIntrinsicFn =
  | 'abs'
  | 'acos'
  | 'acosh'
  | 'add'
  | 'all'
  | 'and'
  | 'any'
  | 'asin'
  | 'asinh'
  | 'atan'
  | 'atanh'
  | 'bitAnd'
  | 'bitNot'
  | 'bitOr'
  | 'bitXor'
  | 'ceil'
  | 'clamp'
  | 'cos'
  | 'cosh'
  | 'countLeadingZeros'
  | 'countOneBits'
  | 'countTrailingZeros'
  | 'cross'
  | 'degrees'
  | 'determinant'
  | 'distance'
  | 'div'
  | 'dot'
  | 'dot4I8Packed'
  | 'dot4U8Packed'
  | 'element'
  | 'equal'
  | 'exp'
  | 'exp2'
  | 'faceForward'
  | 'floor'
  | 'fract'
  | 'greaterThan'
  | 'greaterThanEqual'
  | 'inverseSqrt'
  | 'length'
  | 'lessThan'
  | 'lessThanEqual'
  | 'log'
  | 'log2'
  | 'max'
  | 'min'
  | 'mix'
  | 'mod'
  | 'mul'
  | 'negate'
  | 'normalize'
  | 'not'
  | 'notEqual'
  | 'or'
  | 'pack4xI8'
  | 'pack4xI8Clamp'
  | 'pack4xU8'
  | 'pack4xU8Clamp'
  | 'packHalf2x16'
  | 'packSnorm2x16'
  | 'packSnorm4x8'
  | 'packUnorm2x16'
  | 'packUnorm4x8'
  | 'pow'
  | 'radians'
  | 'reflect'
  | 'refract'
  | 'round'
  | 'saturate'
  | 'select'
  | 'shiftLeft'
  | 'shiftRight'
  | 'sign'
  | 'sin'
  | 'sinh'
  | 'smoothstep'
  | 'sqrt'
  | 'step'
  | 'sub'
  | 'tan'
  | 'tanh'
  | 'transpose'
  | 'trunc'
  | 'unpack4xI8'
  | 'unpack4xU8'
  | 'unpackHalf2x16'
  | 'unpackSnorm2x16'
  | 'unpackSnorm4x8'
  | 'unpackUnorm2x16'
  | 'unpackUnorm4x8'

/** `three/tsl` 数据类型字符串标识（供 `bitcast` 等节点使用）。 */
export type TslDataType =
  | 'float'
  | 'int'
  | 'uint'
  | 'bool'
  | 'vec2'
  | 'vec3'
  | 'vec4'
  | 'ivec2'
  | 'ivec3'
  | 'ivec4'
  | 'uvec2'
  | 'uvec3'
  | 'uvec4'
  | 'bvec2'
  | 'bvec3'
  | 'bvec4'
  | 'mat2'
  | 'mat3'
  | 'mat4'

/** 将内部 `MathType` 映射为 Three.js TSL 类型名。 */
export function tslTypeOf(type: MathType): TslDataType {
  if (type === 'scalar') return 'float'
  if (type === 'uv') return 'vec2'
  if (type === 'color') return 'vec3'
  return type
}

/** 节点 `kind` 到 `three/tsl` 原生函数的直接 1:1 映射表（共 76 项）。 */
export const DIRECT_TSL_INTRINSICS: Readonly<Record<string, TslIntrinsicFn>> = {
  // 算术
  abs: 'abs',
  add: 'add',
  subtract: 'sub',
  product: 'mul',
  'wgsl.negate': 'negate',
  'wgsl.sign': 'sign',

  // 三角与双曲
  sin: 'sin',
  cos: 'cos',
  'wgsl.tan': 'tan',
  'wgsl.asin': 'asin',
  'wgsl.acos': 'acos',
  'wgsl.atan': 'atan',
  'wgsl.atan2': 'atan',
  'wgsl.sinh': 'sinh',
  'wgsl.cosh': 'cosh',
  'wgsl.tanh': 'tanh',
  'wgsl.asinh': 'asinh',
  'wgsl.acosh': 'acosh',
  'wgsl.atanh': 'atanh',
  'wgsl.degrees': 'degrees',
  'wgsl.radians': 'radians',

  // 指数与对数
  'wgsl.exp': 'exp',
  'wgsl.exp2': 'exp2',
  'wgsl.log': 'log',
  'wgsl.log2': 'log2',
  'wgsl.pow': 'pow',
  'wgsl.sqrt': 'sqrt',
  'wgsl.inverseSqrt': 'inverseSqrt',

  // 插值与钳制
  min: 'min',
  max: 'max',
  'wgsl.clamp': 'clamp',
  'wgsl.mix': 'mix',
  'wgsl.saturate': 'saturate',
  'wgsl.step': 'step',
  'wgsl.smoothstep': 'smoothstep',

  // 舍入
  'wgsl.floor': 'floor',
  'wgsl.ceil': 'ceil',
  'wgsl.trunc': 'trunc',
  'wgsl.round': 'round',
  fract: 'fract',

  // 比较与逻辑
  'wgsl.eq': 'equal',
  'wgsl.notEqual': 'notEqual',
  'wgsl.lessThan': 'lessThan',
  'wgsl.lessEqual': 'lessThanEqual',
  'wgsl.greaterThan': 'greaterThan',
  'wgsl.greaterEqual': 'greaterThanEqual',
  'wgsl.logicalNot': 'not',
  'wgsl.logicalAnd': 'and',
  'wgsl.logicalOr': 'or',

  // 位运算与位计数
  'wgsl.bitAnd': 'bitAnd',
  'wgsl.bitOr': 'bitOr',
  'wgsl.bitXor': 'bitXor',
  'wgsl.bitNot': 'bitNot',
  'wgsl.countLeadingZeros': 'countLeadingZeros',
  'wgsl.countTrailingZeros': 'countTrailingZeros',
  'wgsl.countOneBits': 'countOneBits',
  'wgsl.dot4I8Packed': 'dot4I8Packed',
  'wgsl.dot4U8Packed': 'dot4U8Packed',

  // 向量与矩阵
  'wgsl.cross': 'cross',
  'wgsl.distance': 'distance',
  'wgsl.length': 'length',
  'wgsl.reflect': 'reflect',
  'wgsl.refract': 'refract',
  'wgsl.faceForward': 'faceForward',
  'wgsl.transpose': 'transpose',
  'wgsl.determinant': 'determinant',

  // 浮点与 4×8 整数打包/解包
  'wgsl.pack2x16unorm': 'packUnorm2x16',
  'wgsl.unpack2x16unorm': 'unpackUnorm2x16',
  'wgsl.pack2x16snorm': 'packSnorm2x16',
  'wgsl.unpack2x16snorm': 'unpackSnorm2x16',
  'wgsl.pack4x8unorm': 'packUnorm4x8',
  'wgsl.unpack4x8unorm': 'unpackUnorm4x8',
  'wgsl.pack4x8snorm': 'packSnorm4x8',
  'wgsl.unpack4x8snorm': 'unpackSnorm4x8',
  'wgsl.pack2x16float': 'packHalf2x16',
  'wgsl.unpack2x16float': 'unpackHalf2x16',
  'wgsl.pack4xU8': 'pack4xU8',
  'wgsl.pack4xU8Clamp': 'pack4xU8Clamp',
  'wgsl.unpack4xU8': 'unpack4xU8',
  'wgsl.pack4xI8': 'pack4xI8',
  'wgsl.pack4xI8Clamp': 'pack4xI8Clamp',
  'wgsl.unpack4xI8': 'unpack4xI8',
}

/** 原生 TSL 后端桥接回调。 */
export interface NativeTslBackend<T> {
  readonly ops: Pick<ShaderOps<T>, 'zero' | 'let' | 'cast' | 'vec' | 'mat' | 'comp' | 'add' | 'sub' | 'mul' | 'div'>
  readonly call: (fn: TslIntrinsicFn, ...args: T[]) => T
  readonly bitcast: (value: T, targetType: TslDataType) => T
  readonly scalarConst: (family: ScalarType, value: number) => T
}

/**
 * 尝试将指定节点 `kind` 直接编译为原生 TSL 内联表达式（并用 `ops.let` 绑定中间变量以防多路下游重复求值）。
 * 若该节点属于 Three.js 尚未内置的纯 WGSL 底层函数，则返回 `null` 交由 `wgslFn` 兜底。
 */
export function compileNativeIntrinsic<T>(
  kind: string,
  args: readonly T[],
  inputTypes: readonly MathType[],
  outputType: MathType,
  backend: NativeTslBackend<T>,
): T | null {
  const { ops, call, bitcast, scalarConst } = backend

  const typedConst = (type: MathType, value: number): T => {
    const s = scalarConst(laneType(type), value)
    return laneCount(type) === 1 ? s : ops.vec(type as VectorType, s)
  }

  switch (kind) {
    case 'wgsl.value':
      return args[0]!

    case 'combine':
      return ops.let(ops.vec(outputType as VectorType, ...args))

    case 'combineMatrix':
      return ops.let(ops.mat(outputType as MatrixType, ...args))

    case 'wgsl.splat':
      return ops.let(ops.vec(outputType as VectorType, args[0]!))

    case 'wgsl.castF32':
    case 'wgsl.castI32':
    case 'wgsl.castU32':
    case 'wgsl.castBool':
      return ops.let(ops.cast(args[0]!, inputTypes[0]!, outputType))

    case 'wgsl.bitcastF32':
    case 'wgsl.bitcastI32':
    case 'wgsl.bitcastU32':
      return ops.let(bitcast(args[0]!, tslTypeOf(outputType)))

    case 'wgsl.select':
      // WGSL `select(falseVal, trueVal, cond)` -> TSL `select(cond, trueVal, falseVal)`
      return ops.let(call('select', args[2]!, args[1]!, args[0]!))

    case 'wgsl.all':
    case 'wgsl.any': {
      if (laneCount(inputTypes[0]!) === 1) return args[0]!
      return ops.let(call(kind === 'wgsl.all' ? 'all' : 'any', args[0]!))
    }

    case 'divide': {
      const a = args[0]!
      const b = args[1]!
      if (laneType(outputType) !== 'scalar') {
        return ops.let(ops.div(a, b))
      }
      const bType = inputTypes[1]!
      const isZero = ops.let(call('equal', b, ops.zero(bType)))
      const safeB = call('select', isZero, typedConst(bType, 1), b)
      return ops.let(call('select', isZero, ops.zero(outputType), ops.div(a, safeB)))
    }

    case 'wgsl.remainder': {
      const a = args[0]!
      const b = args[1]!
      if (laneType(outputType) !== 'scalar') {
        return ops.let(call('mod', a, b))
      }
      // 保持与 WGSL 原生浮点取余 `a - b * trunc(a / b)` 一致（避免 TSL `mod` 使用 `floor`）并保护零除数
      const bType = inputTypes[1]!
      const isZero = ops.let(call('equal', b, ops.zero(bType)))
      const safeB = call('select', isZero, typedConst(bType, 1), b)
      const quot = call('trunc', ops.div(a, safeB))
      return ops.let(call('select', isZero, ops.zero(outputType), ops.sub(a, ops.mul(b, quot))))
    }

    case 'wgsl.normalize': {
      const a = args[0]!
      const isZero = call('all', call('equal', a, ops.zero(outputType)))
      return ops.let(call('select', isZero, a, call('normalize', a)))
    }

    case 'wgsl.shiftLeft':
    case 'wgsl.shiftRight': {
      const fn: TslIntrinsicFn = kind === 'wgsl.shiftLeft' ? 'shiftLeft' : 'shiftRight'
      const mask = typedConst(inputTypes[1]!, 31)
      return ops.let(call(fn, args[0]!, call('bitAnd', args[1]!, mask)))
    }

    case 'wgsl.element':
    case 'wgsl.column': {
      const maxIdx =
        (kind === 'wgsl.column' ? (matrixSize(inputTypes[0]!) ?? 2) : laneCount(inputTypes[0]!)) - 1
      const safeIdx = call('clamp', args[1]!, scalarConst('int', 0), scalarConst('int', maxIdx))
      return ops.let(call('element', args[0]!, safeIdx))
    }

    case 'wgsl.dot': {
      const a = args[0]!
      const b = args[1]!
      if (laneType(outputType) === 'scalar') {
        return ops.let(call('dot', a, b))
      }
      // Three.js `MathNode.DOT` 会强制提升为 `float`，整型向量改用逐分量乘加保持精确 `i32`/`u32` 类型
      const prod = ops.let(ops.mul(a, b))
      const width = laneCount(inputTypes[0]!)
      let sum = ops.comp(prod, 'x')
      for (let i = 1; i < width; i++) {
        sum = ops.add(sum, ops.comp(prod, components[i]!))
      }
      return ops.let(sum)
    }
  }

  const directFn = DIRECT_TSL_INTRINSICS[kind]
  if (directFn !== undefined) {
    return ops.let(call(directFn, ...args))
  }

  return null
}
