/**
 * WGSL 领域类型规则适配器。
 * 将 19 种 WGSL 具体数学类型、类 TS 泛型签名语法（vec/gen/mat/Num/Int/GenDim）、
 * 隐式转换矩阵、严格全标量输入守卫、三层词典序偏好评分与中文诊断规则注入通用 `@starry/type-solver`。
 */

import {
  cloneEnv,
  createTypeSolver,
  evalAxisMask,
  indexToBit,
  maskToIndices,
  singleBitIndex,
  type ConcreteBindings,
  type GenericClause,
  type TypeDomainSpec,
  type TypeExpr,
  type VarEnv,
} from '@starry/type-solver'
import {
  aggregateDistance,
  argumentKeys,
  components,
  isScalarType,
  makeMathType,
  scalarTypes,
  scalarWgsl,
  typeTraits,
  type GenWidth,
  type MathType,
  type ScalarType,
} from '../math'

/** 与 `graph/GraphTypes.TexturePortType` 结构等价的纹理句柄具体类型。 */
type WgslTextureType = 'texture2d' | 'textureCube' | 'texture3d' | 'texture2dArray'

/** 与 `graph/GraphTypes.PortType` 结构等价的端口具体类型（避免 `adapters -> graph` 反向依赖循环）。 */
type WgslPortType = MathType | WgslTextureType

/** 离散轴下标常量：维度轴（取值 `1 | 2 | 3 | 4`）。 */
export const WGSL_AXIS_DIM = 0
/** 离散轴下标常量：标量族轴（取值 `f32 | i32 | u32 | bool`）。 */
export const WGSL_AXIS_SCALAR = 1

/** 类型族常量：0 = 标量/向量值族，1 = 浮点方阵族，2..5 = 四种互不兼容的 WebGPU 纹理句柄族。 */
const FAMILY_VALUE = 0
const FAMILY_MAT = 1
const FAMILY_TEX_2D = 2
const FAMILY_TEX_CUBE = 3
const FAMILY_TEX_3D = 4
const FAMILY_TEX_2D_ARRAY = 5

const TEXTURE_TYPE_META: Readonly<
  Record<WgslTextureType, { readonly family: number; readonly wgsl: string; readonly weight: number }>
> = {
  texture2d: { family: FAMILY_TEX_2D, wgsl: 'texture_2d<f32>', weight: 8 },
  textureCube: { family: FAMILY_TEX_CUBE, wgsl: 'texture_cube<f32>', weight: 8.1 },
  texture3d: { family: FAMILY_TEX_3D, wgsl: 'texture_3d<f32>', weight: 8.2 },
  texture2dArray: { family: FAMILY_TEX_2D_ARRAY, wgsl: 'texture_2d_array<f32>', weight: 8.3 },
}

function isWgslTextureType(type: WgslPortType): type is WgslTextureType {
  return type === 'texture2d' || type === 'textureCube' || type === 'texture3d' || type === 'texture2dArray'
}

/** 维度位掩码（bit0=1 标量，bit1=2，bit2=3，bit3=4）。 */
const DIM_1 = 1
const DIM_2 = 2
const DIM_3 = 4
const DIM_4 = 8
const DIM_VEC = DIM_2 | DIM_3 | DIM_4
const DIM_GEN = DIM_1 | DIM_2 | DIM_3 | DIM_4

/** 标量类型位掩码（bit0=f32，bit1=i32，bit2=u32，bit3=bool）。 */
const SCALAR_F32 = 1
const SCALAR_I32 = 2
const SCALAR_U32 = 4
const SCALAR_BOOL = 8
const SCALAR_INT = SCALAR_I32 | SCALAR_U32
const SCALAR_SIGNED = SCALAR_F32 | SCALAR_I32
const SCALAR_NUM = SCALAR_F32 | SCALAR_I32 | SCALAR_U32
const SCALAR_ALL = SCALAR_F32 | SCALAR_I32 | SCALAR_U32 | SCALAR_BOOL

/** 解析期预标子句位标：含标量广播联合参数的 gen 子句（触发 WGSL 全标量输入守卫）。 */
const FLAG_GEN_BROADCAST = 1

const ALL_DIMS: readonly GenWidth[] = [1, 2, 3, 4]
const ALL_SCALARS: readonly ScalarType[] = scalarTypes

const SCALAR_TO_INDEX: Record<ScalarType, number> = {
  scalar: 0,
  int: 1,
  uint: 2,
  bool: 3,
}

const NUMERIC_RANK: Record<ScalarType, number> = {
  scalar: 2,
  int: 1,
  uint: 0,
  bool: -1,
}

/** 全部 23 种具体 WGSL 端口类型（19 种数学类型 + 4 种 WebGPU 纹理句柄，启动期编码为 TypeId 0..22）。 */
const WGSL_CONCRETE_TYPES: readonly WgslPortType[] = [
  'scalar',
  'int',
  'uint',
  'bool',
  'uv',
  'color',
  'vec4',
  'ivec2',
  'ivec3',
  'ivec4',
  'uvec2',
  'uvec3',
  'uvec4',
  'bvec2',
  'bvec3',
  'bvec4',
  'mat2',
  'mat3',
  'mat4',
  'texture2d',
  'textureCube',
  'texture3d',
  'texture2dArray',
]

/** 将维度位掩码展开为有序的维度值数组。 */
export function bitsToDims(mask: number): GenWidth[] {
  return maskToIndices(mask).map(i => ALL_DIMS[i]!)
}

/** 将标量位掩码展开为有序的标量类型数组。 */
export function bitsToScalars(mask: number): ScalarType[] {
  return maskToIndices(mask).map(i => ALL_SCALARS[i]!)
}

/** 从具体绑定中按参数名读取 WGSL 维度取值（未传名时取首个维度参数）。 */
export function bindingDim(bindings: ConcreteBindings, clause: GenericClause, name?: string): GenWidth | undefined {
  for (let i = 0; i < clause.typeParams.length; i++) {
    const tp = clause.typeParams[i]!
    if (tp.axis !== WGSL_AXIS_DIM) continue
    if (name !== undefined && tp.name !== name) continue
    return ALL_DIMS[bindings.values[i]!]
  }
  return undefined
}

/** 从具体绑定中按参数名读取 WGSL 标量取值（未传名时取首个标量参数）。 */
export function bindingScalar(
  bindings: ConcreteBindings,
  clause: GenericClause,
  name?: string,
): ScalarType | undefined {
  for (let i = 0; i < clause.typeParams.length; i++) {
    const tp = clause.typeParams[i]!
    if (tp.axis !== WGSL_AXIS_SCALAR) continue
    if (name !== undefined && tp.name !== name) continue
    return ALL_SCALARS[bindings.values[i]!]
  }
  return undefined
}

function formatWgslDimMask(mask: number): string {
  if (mask === DIM_VEC) return '2 | 3 | 4'
  if (mask === DIM_GEN) return '1 | 2 | 3 | 4'
  return bitsToDims(mask).join(' | ')
}

function formatWgslScalarMask(mask: number): string {
  if (mask === SCALAR_ALL) return 'Scalar'
  if (mask === SCALAR_NUM) return 'Num'
  if (mask === SCALAR_INT) return 'Int'
  if (mask === SCALAR_SIGNED) return 'f32 | i32'
  return bitsToScalars(mask)
    .map(s => scalarWgsl[s])
    .join(' | ')
}

function isStrictlyScalarInEnv(expr: TypeExpr, env: VarEnv): boolean {
  switch (expr.kind) {
    case 'product':
      if (expr.ctor === 'scalar') return true
      if (expr.ctor === 'gen') return evalAxisMask(expr.axes[WGSL_AXIS_DIM]!, env) === DIM_1
      return false
    case 'union':
      return expr.branches.every(b => isStrictlyScalarInEnv(b, env))
    default:
      return false
  }
}

function hasGenBroadcastUnion(clause: GenericClause): boolean {
  if (clause.outputs.length !== 1) return false
  const out = clause.outputs[0]!.type
  if (out.kind !== 'product' || out.ctor !== 'gen') return false
  return clause.inputs.some(
    p =>
      p.type.kind === 'union' &&
      p.type.branches.some(b => b.kind === 'product' && b.ctor === 'scalar') &&
      p.type.branches.some(b => b.kind === 'product' && b.ctor === 'gen'),
  )
}

/** 构造源类型在前向合一阶段的隐式可达类型表达式（纹理与方阵禁转、向量禁缩维、标量可向任意维扩展、bool 禁转数值）。 */
function wgslImplicitExpr(type: WgslPortType): TypeExpr {
  if (isWgslTextureType(type)) {
    return {
      kind: 'product',
      ctor: type,
      family: TEXTURE_TYPE_META[type].family,
      axes: [
        { kind: 'axisConst', axis: WGSL_AXIS_DIM, valueIndex: 0, bit: DIM_1 },
        { kind: 'axisConst', axis: WGSL_AXIS_SCALAR, valueIndex: 0, bit: SCALAR_F32 },
      ],
      guards: [DIM_1, SCALAR_F32],
    }
  }
  const { shape, width: dim, scalar } = typeTraits(type)
  if (shape === 'mat') {
    const dimIdx = dim - 1
    return {
      kind: 'product',
      ctor: 'mat',
      family: FAMILY_MAT,
      axes: [
        { kind: 'axisConst', axis: WGSL_AXIS_DIM, valueIndex: dimIdx, bit: indexToBit(dimIdx) },
        { kind: 'axisConst', axis: WGSL_AXIS_SCALAR, valueIndex: 0, bit: SCALAR_F32 },
      ],
      guards: [DIM_VEC, SCALAR_F32],
    }
  }
  const scalarMask = scalar === 'bool' ? SCALAR_BOOL : SCALAR_NUM
  if (shape === 'vec') {
    const dimIdx = dim - 1
    return {
      kind: 'product',
      ctor: 'vec',
      family: FAMILY_VALUE,
      axes: [
        { kind: 'axisConst', axis: WGSL_AXIS_DIM, valueIndex: dimIdx, bit: indexToBit(dimIdx) },
        { kind: 'axisMask', axis: WGSL_AXIS_SCALAR, mask: scalarMask },
      ],
      guards: [DIM_VEC, SCALAR_ALL],
    }
  }
  return {
    kind: 'product',
    ctor: 'gen',
    family: FAMILY_VALUE,
    axes: [
      { kind: 'axisMask', axis: WGSL_AXIS_DIM, mask: DIM_GEN },
      { kind: 'axisMask', axis: WGSL_AXIS_SCALAR, mask: scalarMask },
    ],
    guards: [DIM_GEN, SCALAR_ALL],
  }
}

/** WGSL 完整类型领域规则规格。 */
const wgslTypeDomainSpec: TypeDomainSpec<WgslPortType> = {
  id: 'wgsl',
  defaultFallbackAxis: WGSL_AXIS_SCALAR,
  bareValueAxis: WGSL_AXIS_SCALAR,
  bareValueCtor: 'scalar',

  axes: [
    {
      name: 'dim',
      values: ['1', '2', '3', '4'],
      aliases: { Dim: DIM_VEC, GenDim: DIM_GEN },
      defaultParamNames: ['N', 'D'],
      defaultMask: DIM_VEC,
      parseNumericValue: n => (n >= 1 && n <= 4 ? n - 1 : null),
      classifyMismatch: (maskA, maskB) => {
        const aScalarOnly = maskA === DIM_1
        const bScalarOnly = maskB === DIM_1
        return aScalarOnly !== bScalarOnly ? 'SHAPE_MISMATCH' : 'DIM_MISMATCH'
      },
      formatMask: formatWgslDimMask,
      formatValue: idx => String(idx + 1),
      describeMask: mask => bitsToDims(mask).join(', '),
    },
    {
      name: 'scalar',
      values: ALL_SCALARS,
      labels: ['f32', 'i32', 'u32', 'bool'],
      keywords: { f32: SCALAR_F32, i32: SCALAR_I32, u32: SCALAR_U32, bool: SCALAR_BOOL },
      aliases: { Int: SCALAR_INT, Signed: SCALAR_SIGNED, Num: SCALAR_NUM, Scalar: SCALAR_ALL },
      defaultMask: SCALAR_ALL,
      classifyMismatch: () => 'SCALAR_MISMATCH',
      formatMask: formatWgslScalarMask,
      formatValue: idx => scalarWgsl[ALL_SCALARS[idx]!],
      describeMask: mask =>
        bitsToScalars(mask)
          .map(s => scalarWgsl[s])
          .join(' / '),
    },
  ],

  constructors: [
    {
      name: 'scalar',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_1, SCALAR_ALL],
      fixedAxisValues: [0, -1],
      syntax: 'bare',
      unionPriority: 0,
    },
    {
      name: 'gen',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_GEN, SCALAR_ALL],
      fixedAxisValues: [-1, -1],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_DIM, WGSL_AXIS_SCALAR],
      unionPriority: 1,
    },
    {
      name: 'vec',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_VEC, SCALAR_ALL],
      fixedAxisValues: [-1, -1],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_DIM, WGSL_AXIS_SCALAR],
      unionPriority: 2,
    },
    {
      name: 'vec2',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_2, SCALAR_ALL],
      fixedAxisValues: [1, -1],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_SCALAR],
      unionPriority: 2,
    },
    {
      name: 'vec3',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_3, SCALAR_ALL],
      fixedAxisValues: [2, -1],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_SCALAR],
      unionPriority: 2,
    },
    {
      name: 'vec4',
      family: FAMILY_VALUE,
      fixedGuards: [DIM_4, SCALAR_ALL],
      fixedAxisValues: [3, -1],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_SCALAR],
      unionPriority: 2,
    },
    {
      name: 'mat',
      family: FAMILY_MAT,
      fixedGuards: [DIM_VEC, SCALAR_F32],
      fixedAxisValues: [-1, 0],
      syntax: 'generic',
      argAxes: [WGSL_AXIS_DIM],
      optionalTrailingConstAxis: {
        axis: WGSL_AXIS_SCALAR,
        allowedMask: SCALAR_F32,
        errorMessage: '当前方阵仅支持 f32 元素',
      },
      unionPriority: 3,
    },
    {
      name: 'mat2',
      family: FAMILY_MAT,
      fixedGuards: [DIM_2, SCALAR_F32],
      fixedAxisValues: [1, 0],
      syntax: 'shorthand',
      unionPriority: 3,
    },
    {
      name: 'mat3',
      family: FAMILY_MAT,
      fixedGuards: [DIM_3, SCALAR_F32],
      fixedAxisValues: [2, 0],
      syntax: 'shorthand',
      unionPriority: 3,
    },
    {
      name: 'mat4',
      family: FAMILY_MAT,
      fixedGuards: [DIM_4, SCALAR_F32],
      fixedAxisValues: [3, 0],
      syntax: 'shorthand',
      unionPriority: 3,
    },
    {
      name: 'texture2d',
      family: FAMILY_TEX_2D,
      fixedGuards: [DIM_1, SCALAR_F32],
      fixedAxisValues: [0, 0],
      syntax: 'shorthand',
      unionPriority: 4,
    },
    {
      name: 'textureCube',
      family: FAMILY_TEX_CUBE,
      fixedGuards: [DIM_1, SCALAR_F32],
      fixedAxisValues: [0, 0],
      syntax: 'shorthand',
      unionPriority: 4,
    },
    {
      name: 'texture3d',
      family: FAMILY_TEX_3D,
      fixedGuards: [DIM_1, SCALAR_F32],
      fixedAxisValues: [0, 0],
      syntax: 'shorthand',
      unionPriority: 4,
    },
    {
      name: 'texture2dArray',
      family: FAMILY_TEX_2D_ARRAY,
      fixedGuards: [DIM_1, SCALAR_F32],
      fixedAxisValues: [0, 0],
      syntax: 'shorthand',
      unionPriority: 4,
    },
  ],

  concreteTypes: WGSL_CONCRETE_TYPES,

  encodeConcrete: type => {
    if (isWgslTextureType(type)) {
      return { family: TEXTURE_TYPE_META[type].family, axisValues: [0, 0] }
    }
    const { shape, width: dim, scalar } = typeTraits(type)
    return {
      family: shape === 'mat' ? FAMILY_MAT : FAMILY_VALUE,
      axisValues: [dim - 1, SCALAR_TO_INDEX[scalar]],
    }
  },

  decodeConcrete: (family, axisValues) => {
    if (family === FAMILY_TEX_2D) return 'texture2d'
    if (family === FAMILY_TEX_CUBE) return 'textureCube'
    if (family === FAMILY_TEX_3D) return 'texture3d'
    if (family === FAMILY_TEX_2D_ARRAY) return 'texture2dArray'
    const dim = ALL_DIMS[axisValues[WGSL_AXIS_DIM]!]!
    const scalar = ALL_SCALARS[axisValues[WGSL_AXIS_SCALAR]!]!
    if (family === FAMILY_MAT) return makeMathType('mat', dim, 'scalar')
    return makeMathType(dim === 1 ? 'scalar' : 'vec', dim, scalar)
  },

  /** 隐式转换代价评估：精确匹配 0，标量扩展 +100，数值族转换 +10000，窄化转换额外 +100000；纹理与方阵严格禁止隐式转换。 */
  evaluateConversion: (from, to) => {
    if (from === to) return { ok: true, exact: true, penalty: 0 }
    if (isWgslTextureType(from) || isWgslTextureType(to)) {
      return { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY }
    }
    const f = typeTraits(from)
    const t = typeTraits(to)

    if (f.shape === 'mat' || t.shape === 'mat') {
      return { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY }
    }

    const sameDim = f.width === t.width
    const splat = f.width === 1 && t.width >= 2
    if (!sameDim && !splat) {
      return { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY }
    }

    const sameScalar = f.scalar === t.scalar
    const bothNumeric = f.scalar !== 'bool' && t.scalar !== 'bool'
    if (!sameScalar && !bothNumeric) {
      return { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY }
    }

    const numericCast = !sameScalar
    const narrowing = numericCast && NUMERIC_RANK[t.scalar] < NUMERIC_RANK[f.scalar]
    const penalty = (narrowing ? 100000 : 0) + (numericCast ? 10000 : 0) + (splat ? 100 : 0)
    return { ok: true, exact: false, penalty }
  },

  buildImplicitExpr: wgslImplicitExpr,

  preferenceDistance: (candidate, preferred) => {
    if (candidate === preferred) return 0
    if (isWgslTextureType(candidate) && isWgslTextureType(preferred)) return 2
    if (isWgslTextureType(candidate) || isWgslTextureType(preferred)) return 6
    return aggregateDistance(candidate, preferred)
  },

  tieBreakWeight: type => {
    if (isWgslTextureType(type)) return TEXTURE_TYPE_META[type].weight
    const traits = typeTraits(type)
    const shapeRank = traits.shape === 'scalar' ? 0 : traits.shape === 'vec' ? 1 : 2
    const scalarRank = SCALAR_TO_INDEX[traits.scalar]
    return shapeRank * 2 + traits.width * 0.1 + scalarRank * 0.01
  },

  /** 变长元组端口映射：输入用 `a..d`，向量输出用 `x..w`，矩阵列输出用 `c0..c3`。 */
  variadic: {
    dimAxis: WGSL_AXIS_DIM,
    validDimMask: DIM_VEC,
    axisIndexToCount: idx => idx + 1,
    minCountMask: minDim => {
      let mask = 0
      if (minDim <= 1) mask |= DIM_1
      if (minDim <= 2) mask |= DIM_2
      if (minDim <= 3) mask |= DIM_3
      if (minDim <= 4) mask |= DIM_4
      return mask
    },
    keyToIndex: (key, direction, elem) => {
      if (direction === 'in') return (argumentKeys as readonly string[]).indexOf(key)
      if (elem.kind === 'product' && (elem.ctor === 'vec' || elem.ctor.startsWith('vec'))) {
        const m = key.match(/^c([0-3])$/)
        return m ? Number(m[1]) : -1
      }
      return (components as readonly string[]).indexOf(key)
    },
    indexToKey: (index, direction, elem) => {
      if (direction === 'in') return argumentKeys[index]!
      if (elem.kind === 'product' && (elem.ctor === 'vec' || elem.ctor.startsWith('vec'))) {
        return `c${index}`
      }
      return components[index]!
    },
  },

  classifyClauseFlags: clause => (hasGenBroadcastUnion(clause) ? FLAG_GEN_BROADCAST : 0),

  /** WGSL 全标量输入守卫：当所有可接受向量的端口均连入标量时，强制将 `gen<N, T>` 输出维度收敛为标量。 */
  postUnifyGuard: {
    triggerFlags: FLAG_GEN_BROADCAST,
    apply: ({ clause, env, concreteInputs }) => {
      if (clause.inputs.length === 0) return { action: 'keep' }
      const vectorCapablePorts = clause.inputs.filter(p => !isStrictlyScalarInEnv(p.type, env))
      const allWiredStrictlyScalar =
        vectorCapablePorts.length > 0 &&
        vectorCapablePorts.every(p => {
          if (p.key === undefined) return false
          const actual = concreteInputs.get(p.key)
          return actual !== undefined && !isWgslTextureType(actual) && isScalarType(actual)
        })
      if (!allWiredStrictlyScalar) return { action: 'keep' }
      const out = clause.outputs[0]!.type
      if (out.kind === 'product' && out.ctor === 'gen') {
        const dimExpr = out.axes[WGSL_AXIS_DIM]!
        if (dimExpr.kind === 'axisVar') {
          const nextMask = (env[dimExpr.slot] ?? 0) & DIM_1
          if (nextMask === 0) {
            return {
              action: 'reject',
              code: 'DIM_MISMATCH',
              message: '维度不兼容：所有输入均为标量时运算结果为标量，不能直接输出向量类型',
            }
          }
          const nextEnv = cloneEnv(env)
          nextEnv[dimExpr.slot] = nextMask
          return { action: 'narrow', env: nextEnv }
        }
      }
      return { action: 'keep' }
    },
  },

  formatConcrete: type => {
    if (isWgslTextureType(type)) return TEXTURE_TYPE_META[type].wgsl
    const { shape, width: dim, scalar } = typeTraits(type)
    if (shape === 'mat') return `mat<${dim}>`
    if (shape === 'vec') return `vec<${dim}, ${scalarWgsl[scalar]}>`
    return scalarWgsl[scalar]
  },

  formatProductExpr: (expr, env, helpers) => {
    if (
      expr.ctor === 'texture2d' ||
      expr.ctor === 'textureCube' ||
      expr.ctor === 'texture3d' ||
      expr.ctor === 'texture2dArray'
    ) {
      return TEXTURE_TYPE_META[expr.ctor].wgsl
    }
    const dimExpr = expr.axes[WGSL_AXIS_DIM]!
    const scalarExpr = expr.axes[WGSL_AXIS_SCALAR]!
    const dimText = helpers.formatAxis(dimExpr, env)
    const scalarText = helpers.formatAxis(scalarExpr, env)

    if (expr.ctor === 'scalar') return scalarText
    if (expr.ctor === 'mat' || expr.ctor.startsWith('mat')) return `mat<${dimText}>`
    if (expr.ctor === 'gen') {
      if (env) {
        const dimMask = evalAxisMask(dimExpr, env)
        if (dimMask === DIM_1) return scalarText
        if ((dimMask & DIM_1) === 0 && dimMask !== 0) {
          const single = singleBitIndex(dimMask)
          const dLabel = single >= 0 ? String(single + 1) : helpers.formatMask(WGSL_AXIS_DIM, dimMask)
          return `vec<${dLabel}, ${scalarText}>`
        }
      }
      return `gen<${dimText}, ${scalarText}>`
    }
    return `vec<${dimText}, ${scalarText}>`
  },

  /** 主类型（pivot）选取策略：纹理操作节点以首个纹理输入为主类型，拆分看输入、合并看输出、向量规约标量看首个向量/矩阵输入。 */
  computePivot: (clause, bindings, inputs, outputs, evaluateExpr) => {
    if (clause.variadicOutputs && clause.inputs[0]) {
      return evaluateExpr(clause.inputs[0].type, bindings)
    }
    if (clause.variadicInputs && outputs[0]) {
      return outputs[0].type
    }
    const textureInput = inputs.find(p => isWgslTextureType(p.type))
    if (textureInput) return textureInput.type
    const hasVecOrMatInput = inputs.find(p => !isWgslTextureType(p.type) && typeTraits(p.type).shape !== 'scalar')
    if (
      outputs.length > 0 &&
      outputs.every(o => !isWgslTextureType(o.type) && typeTraits(o.type).shape === 'scalar') &&
      hasVecOrMatInput
    ) {
      return hasVecOrMatInput.type
    }
    return outputs[0]?.type ?? inputs[0]?.type
  },

  /** 构造稳定签名 ID（`pivot` 风格覆盖含 `texture2d` 在内的全量单输出/直通签名）。 */
  canonicalSignatureId: ({ clause, totalClauses, inputs, outputs, pivot, style }) => {
    if (style === 'uniform') {
      return pivot ?? 'scalar'
    }
    if (style === 'default' || (totalClauses === 1 && clause.typeParams.length === 0)) {
      return 'default'
    }
    if (style === 'pivot' && pivot !== undefined) return pivot
    if (clause.variadicInputs || clause.variadicOutputs) {
      return pivot ?? outputs[0]?.type ?? inputs[0]?.type ?? 'default'
    }
    const out = outputs[0]?.type
    if (out !== undefined && inputs.length > 0 && inputs.every(p => p.type === out)) {
      return out
    }
    if (outputs.length > 1 && pivot !== undefined) return pivot
    return `${inputs.map(p => p.type).join(',')}->${out ?? 'void'}`
  },
}

/** 预编译并挂载 WGSL 规则的全局求解器实例（启动期仅编译一次 19×19 查找表）。 */
export const wgslSolver = createTypeSolver(wgslTypeDomainSpec)
