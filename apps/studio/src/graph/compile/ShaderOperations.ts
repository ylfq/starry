/**
 * 节点编译层面向着色器后端的抽象原语接口与拆分多通道输出标记。
 * 除向量/矩阵拆分节点外，所有节点沿整条编译链路直接传递强类型原生值 `T`。
 */

import type { components, MathSpec, MathType, MatrixType, ScalarType, VectorType } from '../../math'

/** 编译层可传输的纹理句柄类型（与 `GraphTypes.TexturePortType` 结构等价，避免循环导入）。 */
export type ShaderTextureType = 'texture2d' | 'textureCube' | 'texture3d' | 'texture2dArray'

/** 编译层可传输的端口类型（与 `GraphTypes.PortType` 结构等价，避免循环导入）。 */
export type ShaderPortType = MathType | ShaderTextureType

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

/** 注入给各节点 `compile` 函数的强类型输入读取器。 */
export interface NodeInputs<T> {
  connected: (key: string) => boolean
  sourceType: (key: string) => ShaderPortType | undefined
  /** 读取连线值（若存在合法隐式转换则自动转换为端口期望类型）；未连接时返回 `fallback`。 */
  input: (key: string, fallback: T) => T
  /** 读取 RGB 颜色连线输入（自动处理 `gen<1>` 扩展与数值互转）；未连接时返回 `fallback`。 */
  color: (key: string, fallback: T) => T
  /** 读取标量端口：已连线时自动转换到 `f32`，未连线返回共享标量 uniform。 */
  scalar: (key: string) => T
  /** 读取 RGB 颜色端口：已连线时自动转换到 `vec3<f32>`，未连线返回由 3 通道 uniform 打包的 `vec3`。 */
  swatch: (key: string) => T
  /** 读取强类型数学端口：已连线时按隐式转换规则转换到目标类型；未连接时按类型打包共享 uniform。 */
  typed: (key: string, type: MathType, fallback: number[]) => T
}

/** 位图纹理寻址包裹模式。 */
export type TextureWrapMode = 'repeat' | 'clamp' | 'mirror'
/** 位图纹理源色彩空间。 */
export type TextureColorSpace = 'srgb' | 'linear'
/** 纹理采样器硬件过滤模式（线性平滑插值或邻近像素风采样）。 */
export type TextureFilterMode = 'linear' | 'nearest'

/** 纹理采样节点支持的全部采样方式。 */
export type TextureSampleMode = 'sample' | 'triplanar' | 'level' | 'bias' | 'grad' | 'load' | 'bicubic'

/** 统一纹理采样请求参数（兼容 2D / 立方体 / 3D / 2D 数组及 7 种采样方式）。 */
export interface TextureSampleRequest<T> {
  readonly texture: T
  readonly textureType: ShaderTextureType
  readonly mode: TextureSampleMode
  readonly coord?: T | undefined
  readonly layer?: T | undefined
  readonly lod?: T | undefined
  readonly bias?: T | undefined
  readonly ddx?: T | undefined
  readonly ddy?: T | undefined
  readonly texel?: T | undefined
}

/** 纹理采样返回值（RGB 颜色与 Alpha 标量通道）。 */
export interface TextureSampleResult<T> {
  color: T
  alpha: T
}

/** 纹理尺寸查询返回值（完整尺寸向量及各轴无符号整数分量）。 */
export interface TextureSizeResult<T> {
  size: T
  width: T
  height: T
  depth?: T | undefined
  layers?: T | undefined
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
  readonly value?: T | undefined
  readonly lanes?: Readonly<Record<string, T>> | undefined
  readonly resolve?: ((key?: string) => T | undefined) | undefined
}

/** 单个节点编译函数的返回值联合类型。 */
export type NodeOutput<T> = T | SplitOutput<T>

/** 构造带内部符号标记的多通道拆分输出对象（立即求值全部通道）。 */
export function splitOutput<T>(value: T, lanes: Readonly<Record<string, T>>): SplitOutput<T> {
  return { [SPLIT_OUTPUT]: true, value, lanes }
}

/**
 * 构造按需惰性求值的多通道输出对象：
 * - 仅在下游实际引用某一端口（或主预览端口）时才触发该通道的着色器表达式构造并缓存结果；
 * - 避免聚合纯输出节点（如 `geometry` / `modelInfo` / `cameraInfo` / `time` / `viewportInfo` / `uv`）在导出 TSL 时引入未使用的变量或导入符号。
 */
export function lazySplitOutput<T>(
  primaryKey: string,
  factories: Readonly<Record<string, () => T>>,
): SplitOutput<T> {
  const cache = new Map<string, T>()
  const resolve = (key?: string): T | undefined => {
    const target = key ?? primaryKey
    const hit = cache.get(target)
    if (hit !== undefined) return hit
    const fn = factories[target]
    if (!fn) return undefined
    const val = fn()
    cache.set(target, val)
    return val
  }
  return { [SPLIT_OUTPUT]: true, resolve }
}

/** 从立即或惰性 `SplitOutput` 中读取指定端口（缺省读取主预览通道）。 */
export function readSplitLane<T>(output: SplitOutput<T>, key: string | undefined): T | undefined {
  if (output.resolve) return output.resolve(key)
  return key === undefined ? output.value : output.lanes?.[key]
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
  zero: (type: ShaderPortType) => T
  let: (value: T) => T
  /** 按合法隐式转换规则转换值类型（`gen<1> -> gen<N>` 及 `f32 / i32 / u32` 互转；`texture2d` 仅允许同类型直通）。 */
  cast: (value: T, from: ShaderPortType, to: ShaderPortType) => T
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
  /** 输出材质级自定义的纹理句柄（`texture2d` / `textureCube` / `texture3d` / `texture2dArray`），供下游采样与尺寸节点复用。 */
  textureUniform: (refId: string, type: ShaderTextureType) => T
  /** 对传入的纹理句柄按指定采样方式执行采样，返回线性 RGB 颜色与 Alpha 通道。 */
  sampleTexture: (request: TextureSampleRequest<T>) => TextureSampleResult<T>
  /** 查询传入纹理句柄在指定 Mip 层级的纹素维度（及数组层数）。 */
  textureSize: (texture: T, textureType: ShaderTextureType, lod: T) => TextureSizeResult<T>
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
  abs: Unary<T>
  sin: Unary<T>
  cos: Unary<T>
  radians: Unary<T>
  step: Binary<T>
  mix: (a: T | number, b: T | number, t: T | number) => T
  clamp: (value: T | number, low: T | number, high: T | number) => T
  dot: (a: T, b: T) => T
  normalize: (vector: T) => T
  packNormal: (normal: T) => T
  unpackNormal: (rgb: T) => T
  remap: (value: T, inLow: T, inHigh: T, outLow: T, outHigh: T, clamped: boolean) => T
}
