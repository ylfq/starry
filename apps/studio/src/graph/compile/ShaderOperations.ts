/**
 * 节点编译层面向着色器后端的抽象原语接口与拆分多通道输出标记。
 * 除向量/矩阵拆分节点外，所有节点沿整条编译链路直接传递强类型原生值 `T`。
 */

import type { components, MathSpec, MathType, MatrixType, ScalarType, VectorType } from '../../math'

/** 向量分量名称键（`x` / `y` / `z` / `w`）。 */
export type ComponentKey = (typeof components)[number]
/** 二元算术原语函数签名。 */
export type Binary<T> = (a: T | number, b: T | number) => T
/** 一元数学原语函数签名。 */
export type Unary<T> = (a: T | number) => T

/** 仅保留非 Uniform / 非原始 Attribute 的阶段派生量与 WGSL `@builtin` 硬件内建量（矩阵与相机/模型参数统一归口 `ops.uniform`，顶点属性统一归口 `ops.attribute`）。 */
export type ShaderBuiltin =
  | 'positionLocal'
  | 'positionWorld'
  | 'normalLocal'
  | 'normalWorld'
  | 'tangentLocal'
  | 'bitangentLocal'
  | 'viewDirectionView'
  | 'pointUV'
  | 'vertexIndex'
  | 'instanceIndex'
  | 'vertexColor'
  | 'vertexAlpha'
  | 'frontFacing'

/** WGSL / Three.js TSL 跨阶段 Varying 插值模式。 */
export type VaryingInterpolation = 'perspective' | 'linear' | 'flat'
/** WGSL / Three.js TSL 跨阶段 Varying 子像素或顶点采样修饰符。 */
export type VaryingSampling = 'auto' | 'center' | 'centroid' | 'sample' | 'first' | 'either'

/** WGSL §5.1 与 JS/TS 保留关键字及原型危险键黑名单（禁止直接用作着色器/导出标识符）。 */
const RESERVED_SHADER_IDENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'alias',
  'break',
  'case',
  'class',
  'const',
  'const_assert',
  'continue',
  'continuing',
  'default',
  'diagnostic',
  'discard',
  'do',
  'else',
  'enable',
  'export',
  'extends',
  'false',
  'fn',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'loop',
  'new',
  'null',
  'override',
  'requires',
  'return',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'uniform',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

/**
 * 将任意用户输入的字符串安全规整为合法的 WGSL / TSL / TypeScript 变量标识符：
 * - 拒绝单下划线 `_` 与 `__` 双下划线前缀（WGSL §5.1 禁止）；
 * - 数字开头自动加安全前缀 `v_`；
 * - 规避 WGSL/JS 保留关键字与 `__proto__` 等原型污染键。
 */
export function sanitizeShaderIdent(raw: unknown, fallback: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return fallback
  let cleaned = trimmed.replace(/[^a-zA-Z0-9_]/g, '_')
  if (!cleaned || /^_+$/.test(cleaned)) return fallback
  // WGSL §5.1 禁止双下划线开头及单下划线 `_`
  cleaned = cleaned.replace(/^_{2,}/, 'v_')
  if (/^[0-9]/.test(cleaned)) cleaned = `v_${cleaned}`
  if (RESERVED_SHADER_IDENTS.has(cleaned)) cleaned = `v_${cleaned}`
  return cleaned || fallback
}

/** 位图纹理寻址包裹模式。 */
export type TextureWrapMode = 'repeat' | 'clamp' | 'mirror'
/** 位图纹理源色彩空间。 */
export type TextureColorSpace = 'srgb' | 'linear'

/** 位图纹理采样选项。 */
export interface TextureSampleOptions {
  colorSpace: TextureColorSpace
  wrap: TextureWrapMode
  triplanar?: boolean
}

/** 位图纹理采样返回值（RGB 颜色与 Alpha 标量通道）。 */
export interface TextureSampleResult<T> {
  color: T
  alpha: T
}

/** Three.js `BasicLightingModel` 环境反射混合模式（对应 `MultiplyOperation` / `MixOperation` / `AddOperation`）。 */
export type EnvCombineMode = 'multiply' | 'mix' | 'add'

/** 所有受光材质节点共享的基础法线、折面着色、凹凸、自发光与环境遮蔽输入。 */
export interface LitSurfaceCommon<T> {
  baseColor: T
  flatShading?: boolean | undefined
  normal?: T | undefined
  normalScale?: T | undefined
  height?: T | undefined
  bumpScale?: T | undefined
  emissive: T
  emissiveIntensity: T
  ao: T
  envMapIntensity?: T | undefined
}

/** 六种与 Three.js `0.187.0` 原生材质光学模型 1:1 对应的独立可组合材质求值规格。 */
export type MaterialShadeSpec<T> =
  | {
      readonly model: 'basic'
      readonly baseColor: T
      readonly ao?: T | undefined
      readonly reflectivity?: T | undefined
      readonly envCombine?: EnvCombineMode | undefined
      readonly envMapIntensity?: T | undefined
    }
  | ({
      readonly model: 'lambert'
      readonly reflectivity?: T | undefined
      readonly envCombine?: EnvCombineMode | undefined
    } & LitSurfaceCommon<T>)
  | ({
      readonly model: 'phong'
      readonly specular: T
      readonly shininess: T
      readonly specularStrength?: T | undefined
      readonly reflectivity: T
      readonly envCombine?: EnvCombineMode | undefined
    } & LitSurfaceCommon<T>)
  | ({
      readonly model: 'toon'
      readonly shadowTint: T
      readonly steps: T
      readonly rimStrength: T
    } & LitSurfaceCommon<T>)
  | ({
      readonly model: 'standard'
      readonly metallic: T
      readonly roughness: T
    } & LitSurfaceCommon<T>)
  | ({
      readonly model: 'physical'
      readonly metallic: T
      readonly roughness: T
      readonly diffuseRoughness?: T | undefined
      readonly clearcoat?: T | undefined
      readonly clearcoatRoughness?: T | undefined
      readonly clearcoatNormal?: T | undefined
      readonly clearcoatNormalScale?: T | undefined
      readonly transmission?: T | undefined
      readonly ior?: T | undefined
      readonly thickness?: T | undefined
      readonly attenuationColor?: T | undefined
      readonly attenuationDistance?: T | undefined
      readonly dispersion?: T | undefined
      readonly sheen?: T | undefined
      readonly sheenColor?: T | undefined
      readonly sheenRoughness?: T | undefined
      readonly iridescence?: T | undefined
      readonly iridescenceIOR?: T | undefined
      readonly iridescenceThickness?: T | undefined
      readonly anisotropy?: T | undefined
      readonly anisotropyRotation?: T | undefined
      readonly specularIntensity?: T | undefined
      readonly specularColor?: T | undefined
      readonly retroreflectivity?: T | undefined
    } & LitSurfaceCommon<T>)

/** 内部唯一符号，用于区分多通道拆分输出与普通着色器节点对象。 */
const SPLIT_OUTPUT = Symbol('splitOutput')

/**
 * 拆分节点（向量拆分 / 矩阵拆分 / 多输出噪声 / 多通道贴图）返回的多通道输出包装：
 * - `value` 为完整原生值，供节点缩略图预览与未指定通道的默认连接使用；
 * - `lanes` 按输出端口键索引（如 `x`/`y`/`z`/`w`、`c0`..`c3`、`f1`/`f2`/`cell`、`color`/`alpha`）。
 */
export interface SplitOutput<T> {
  readonly [SPLIT_OUTPUT]: true
  readonly value: T
  readonly lanes: Readonly<Record<string, T>>
}

/** 单个节点编译函数的返回值联合类型。 */
export type NodeOutput<T> = T | SplitOutput<T>

/** 构造带内部符号标记的多通道拆分输出对象。 */
export function splitOutput<T>(value: T, lanes: Readonly<Record<string, T>>): SplitOutput<T> {
  return { [SPLIT_OUTPUT]: true, value, lanes }
}

/** 类型守卫：判断节点编译输出是否为 `SplitOutput`。 */
export function isSplitOutput<T>(output: NodeOutput<T>): output is SplitOutput<T> {
  return typeof output === 'object' && output !== null && SPLIT_OUTPUT in output
}

/** 着色器表达式后端必须实现的强类型原语集合（由 `gpu/ExpressionBuilder` 适配到 Three.js TSL，或由导出器打印代码）。 */
export interface ShaderOps<T> {
  n: (value: number) => T
  /** 构造强类型标量字面常量（`f32` / `i32` / `u32` / `bool`，供固化后的自定义节点内联参数使用）。 */
  scalar: (family: ScalarType, value: number) => T
  zero: (type: MathType) => T
  let: (value: T) => T
  /** 按合法隐式转换规则转换值类型（`gen<1> -> gen<N>` 及 `f32 / i32 / u32` 互转）。 */
  cast: (value: T, from: MathType, to: MathType) => T
  vec: (type: VectorType, ...components: T[]) => T
  mat: (type: MatrixType, ...elements: T[]) => T
  comp: (vector: T, key: ComponentKey) => T
  col: (matrix: T, index: number) => T
  param: (nodeId: string, key: string, value: number, channel?: number, valueType?: MathType) => T
  /** 引用材质级预先定义的具名外部 Uniform（对应 Three.js `uniform(...)`，导出时生成共享 `uniforms.<name>`）。 */
  uniform: (refId: string, type: MathType) => T
  /** 在顶点阶段求值表达式并通过 Three.js 原生 `varying(node, name)` 插值传递至片元阶段。 */
  varying: (
    value: T,
    type: MathType,
    name: string,
    interpolation: VaryingInterpolation,
    sampling: VaryingSampling,
  ) => T
  /** 引用材质级预先定义的网格几何体顶点属性缓冲区（对应 Three.js 原生 `attribute(name, type)`）。 */
  attribute: (refId: string, type: MathType) => T
  /** 调用原生 WGSL 函数（仅用于程序化噪声与 Three.js 未内置的少量底层 WGSL 函数）。 */
  math: (operation: MathSpec, args: T[]) => T
  /** 优先使用原生 TSL 内联表达式编译多态数学/打包/组合节点；未覆盖的底层函数返回 `null` 交由 `math` 兜底。 */
  intrinsic: (kind: string, args: readonly T[], inputTypes: readonly MathType[], outputType: MathType) => T | null
  /** 读取三维几何、视角或顶点内建访问器。 */
  builtin: (kind: ShaderBuiltin) => T
  /** 片元屏幕空间偏导（在非片元阶段自动安全降级为零值）。 */
  dpdx: Unary<T>
  dpdy: Unary<T>
  /** 采样二维位图贴图资产（支持可选三平面无接缝投射）。 */
  sampleTexture: (assetId: string, coord: T, options: TextureSampleOptions) => TextureSampleResult<T>
  /** 基于切线空间视线方向执行视差 UV 偏移。 */
  parallaxUV: (coord: T, height: T, depth: T) => T
  /** 对单个独立材质节点执行物理/风格化光照求值并返回线性空间 RGB 颜色（支持多材质任意混合与 MRT 路由）。 */
  shadeMaterial: (spec: MaterialShadeSpec<T>) => T
  add: Binary<T>
  sub: Binary<T>
  mul: Binary<T>
  div: Binary<T>
  min: Binary<T>
  max: Binary<T>
  pow: Binary<T>
  fract: Unary<T>
  floor: Unary<T>
  abs: Unary<T>
  sin: Unary<T>
  cos: Unary<T>
  radians: Unary<T>
  sqrt: Unary<T>
  step: Binary<T>
  mix: (a: T | number, b: T | number, t: T | number) => T
  clamp: (value: T | number, low: T | number, high: T | number) => T
  dot: (a: T, b: T) => T
  normalize: (vector: T) => T
  packNormal: (normal: T) => T
  unpackNormal: (rgb: T) => T
  remap: (value: T, inLow: T, inHigh: T, outLow: T, outHigh: T, clamped: boolean) => T
}
