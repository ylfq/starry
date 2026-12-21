/**
 * 数学节点运行时求值器：
 * 1. `gpuIntrinsic`：将 104 个标准数学、位运算、浮点/整数打包与组合节点直接映射为原生 `three/tsl` 内联节点；
 * 2. `gpuMath`：将程序化噪声及 12 个 Three.js 未内置的底层 WGSL 函数编译并 WeakMap 缓存为 `wgslFn`。
 */

import {
  abs,
  acos,
  acosh,
  add,
  all,
  and,
  any,
  asin,
  asinh,
  atan,
  atanh,
  bitAnd,
  bitcast,
  bitNot,
  bitOr,
  bitXor,
  bool,
  ceil,
  clamp,
  cos,
  cosh,
  countLeadingZeros,
  countOneBits,
  countTrailingZeros,
  cross,
  degrees,
  determinant,
  distance,
  div,
  dot,
  dot4I8Packed,
  dot4U8Packed,
  element,
  equal,
  exp,
  exp2,
  faceForward,
  float,
  floor,
  fract,
  greaterThan,
  greaterThanEqual,
  int,
  inverseSqrt,
  length,
  lessThan,
  lessThanEqual,
  log,
  log2,
  max,
  min,
  mix,
  mod,
  mul,
  negate,
  normalize,
  not,
  notEqual,
  or,
  pack4xI8,
  pack4xI8Clamp,
  pack4xU8,
  pack4xU8Clamp,
  packHalf2x16,
  packSnorm2x16,
  packSnorm4x8,
  packUnorm2x16,
  packUnorm4x8,
  pow,
  radians,
  reflect,
  refract,
  round,
  saturate,
  select,
  shiftLeft,
  shiftRight,
  sign,
  sin,
  sinh,
  smoothstep,
  sqrt,
  step,
  sub,
  tan,
  tanh,
  transpose,
  trunc,
  uint,
  unpack4xI8,
  unpack4xU8,
  unpackHalf2x16,
  unpackSnorm2x16,
  unpackSnorm4x8,
  unpackUnorm2x16,
  unpackUnorm4x8,
  wgslFn,
} from 'three/tsl'
import { FunctionNode, VarNode, type Node } from 'three/webgpu'
import {
  compileNativeIntrinsic,
  type NativeTslBackend,
  type ShaderOps,
  type TslIntrinsicFn,
} from '../graph'
import { typeName, type MathSpec, type MathType, type ScalarType, type WgslHelper } from '../math'

type AnyTslFn = (...args: Node[]) => Node
type NativeCall = (args: Record<string, Node>) => Node

/** 经由 TypeScript 穷尽校验的 `three/tsl` 原生函数表。 */
const TSL_INTRINSIC_TABLE: Record<TslIntrinsicFn, AnyTslFn> = {
  abs: abs as unknown as AnyTslFn,
  acos: acos as unknown as AnyTslFn,
  acosh: acosh as unknown as AnyTslFn,
  add: add as unknown as AnyTslFn,
  all: all as unknown as AnyTslFn,
  and: and as unknown as AnyTslFn,
  any: any as unknown as AnyTslFn,
  asin: asin as unknown as AnyTslFn,
  asinh: asinh as unknown as AnyTslFn,
  atan: atan as unknown as AnyTslFn,
  atanh: atanh as unknown as AnyTslFn,
  bitAnd: bitAnd as unknown as AnyTslFn,
  bitNot: bitNot as unknown as AnyTslFn,
  bitOr: bitOr as unknown as AnyTslFn,
  bitXor: bitXor as unknown as AnyTslFn,
  ceil: ceil as unknown as AnyTslFn,
  clamp: clamp as unknown as AnyTslFn,
  cos: cos as unknown as AnyTslFn,
  cosh: cosh as unknown as AnyTslFn,
  countLeadingZeros: countLeadingZeros as unknown as AnyTslFn,
  countOneBits: countOneBits as unknown as AnyTslFn,
  countTrailingZeros: countTrailingZeros as unknown as AnyTslFn,
  cross: cross as unknown as AnyTslFn,
  degrees: degrees as unknown as AnyTslFn,
  determinant: determinant as unknown as AnyTslFn,
  distance: distance as unknown as AnyTslFn,
  div: div as unknown as AnyTslFn,
  dot: dot as unknown as AnyTslFn,
  dot4I8Packed: dot4I8Packed as unknown as AnyTslFn,
  dot4U8Packed: dot4U8Packed as unknown as AnyTslFn,
  element: element as unknown as AnyTslFn,
  equal: equal as unknown as AnyTslFn,
  exp: exp as unknown as AnyTslFn,
  exp2: exp2 as unknown as AnyTslFn,
  faceForward: faceForward as unknown as AnyTslFn,
  floor: floor as unknown as AnyTslFn,
  fract: fract as unknown as AnyTslFn,
  greaterThan: greaterThan as unknown as AnyTslFn,
  greaterThanEqual: greaterThanEqual as unknown as AnyTslFn,
  inverseSqrt: inverseSqrt as unknown as AnyTslFn,
  length: length as unknown as AnyTslFn,
  lessThan: lessThan as unknown as AnyTslFn,
  lessThanEqual: lessThanEqual as unknown as AnyTslFn,
  log: log as unknown as AnyTslFn,
  log2: log2 as unknown as AnyTslFn,
  max: max as unknown as AnyTslFn,
  min: min as unknown as AnyTslFn,
  mix: mix as unknown as AnyTslFn,
  mod: mod as unknown as AnyTslFn,
  mul: mul as unknown as AnyTslFn,
  negate: negate as unknown as AnyTslFn,
  normalize: normalize as unknown as AnyTslFn,
  not: not as unknown as AnyTslFn,
  notEqual: notEqual as unknown as AnyTslFn,
  or: or as unknown as AnyTslFn,
  pack4xI8: pack4xI8 as unknown as AnyTslFn,
  pack4xI8Clamp: pack4xI8Clamp as unknown as AnyTslFn,
  pack4xU8: pack4xU8 as unknown as AnyTslFn,
  pack4xU8Clamp: pack4xU8Clamp as unknown as AnyTslFn,
  packHalf2x16: packHalf2x16 as unknown as AnyTslFn,
  packSnorm2x16: packSnorm2x16 as unknown as AnyTslFn,
  packSnorm4x8: packSnorm4x8 as unknown as AnyTslFn,
  packUnorm2x16: packUnorm2x16 as unknown as AnyTslFn,
  packUnorm4x8: packUnorm4x8 as unknown as AnyTslFn,
  pow: pow as unknown as AnyTslFn,
  radians: radians as unknown as AnyTslFn,
  reflect: reflect as unknown as AnyTslFn,
  refract: refract as unknown as AnyTslFn,
  round: round as unknown as AnyTslFn,
  saturate: saturate as unknown as AnyTslFn,
  select: select as unknown as AnyTslFn,
  shiftLeft: shiftLeft as unknown as AnyTslFn,
  shiftRight: shiftRight as unknown as AnyTslFn,
  sign: sign as unknown as AnyTslFn,
  sin: sin as unknown as AnyTslFn,
  sinh: sinh as unknown as AnyTslFn,
  smoothstep: smoothstep as unknown as AnyTslFn,
  sqrt: sqrt as unknown as AnyTslFn,
  step: step as unknown as AnyTslFn,
  sub: sub as unknown as AnyTslFn,
  tan: tan as unknown as AnyTslFn,
  tanh: tanh as unknown as AnyTslFn,
  transpose: transpose as unknown as AnyTslFn,
  trunc: trunc as unknown as AnyTslFn,
  unpack4xI8: unpack4xI8 as unknown as AnyTslFn,
  unpack4xU8: unpack4xU8 as unknown as AnyTslFn,
  unpackHalf2x16: unpackHalf2x16 as unknown as AnyTslFn,
  unpackSnorm2x16: unpackSnorm2x16 as unknown as AnyTslFn,
  unpackSnorm4x8: unpackSnorm4x8 as unknown as AnyTslFn,
  unpackUnorm2x16: unpackUnorm2x16 as unknown as AnyTslFn,
  unpackUnorm4x8: unpackUnorm4x8 as unknown as AnyTslFn,
}

function makeScalarConst(family: ScalarType, value: number): Node {
  switch (family) {
    case 'int':
      return int(Math.trunc(value))
    case 'uint':
      return uint(Math.max(0, Math.trunc(value)))
    case 'bool':
      return bool(Boolean(value))
    default:
      return float(value)
  }
}

/** 优先将数学/打包/组合节点直接映射为原生 `three/tsl` 内联表达式节点。 */
export function gpuIntrinsic(
  kind: string,
  args: readonly Node[],
  inputTypes: readonly MathType[],
  outputType: MathType,
  ops: NativeTslBackend<Node>['ops'],
): Node | null {
  return compileNativeIntrinsic(kind, args, inputTypes, outputType, {
    ops,
    call: (fn, ...fnArgs) => TSL_INTRINSIC_TABLE[fn](...fnArgs),
    bitcast: (v, targetType) => bitcast(v, targetType),
    scalarConst: makeScalarConst,
  })
}

const fnCache = new WeakMap<MathSpec, NativeCall>()
const helperCache = new WeakMap<WgslHelper, FunctionNode<Record<string, Node>>>()

/** 递归编译并缓存单个 WGSL 辅助函数及其上游 `includes` 依赖链。 */
function compileHelper(helper: WgslHelper): FunctionNode<Record<string, Node>> {
  const cached = helperCache.get(helper)
  if (cached) return cached
  const deps = helper.includes?.map(compileHelper) ?? []
  const node = new FunctionNode<Record<string, Node>>(helper.code, deps, 'wgsl')
  helperCache.set(helper, node)
  return node
}

/** 将 `MathSpec` 编译为匿名 `wgslFn`（由 Three.js NodeBuilder 自动分配每着色器唯一函数名）。 */
function compileOperation(spec: MathSpec): NativeCall {
  const cached = fnCache.get(spec)
  if (cached) return cached
  const includes = spec.wgslIncludes?.map(compileHelper) ?? []
  const params = spec.inputs.map(input => `${input.key}: ${typeName(input.type)}`).join(', ')
  const body = spec.wgslBody ? spec.wgsl : `return ${spec.wgsl};`
  const core = `fn (${params}) -> ${typeName(spec.output)} {\n${body}\n}`
  const fn = wgslFn<Record<string, Node>>(core, includes)
  fnCache.set(spec, fn)
  return fn
}

/** 按签名调用自定义 WGSL 函数（用于程序化噪声与 12 个底层 WGSL 专属内建函数），并用 `VarNode` 缓存结果。 */
export function gpuMath(spec: MathSpec, operands: Node[]): Node {
  const fn = compileOperation(spec)
  const args: Record<string, Node> = {}
  for (let i = 0; i < spec.inputs.length; i++) args[spec.inputs[i]!.key] = operands[i]!
  return new VarNode(fn(args), null, true)
}

export type { ShaderOps }
