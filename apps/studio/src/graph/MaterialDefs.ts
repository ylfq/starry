/**
 * 材质级（文档级）自定义 `Uniform` 与 `Attribute` 数据模型、Three.js 内置编译数据源注册表及类型转换辅助。
 * - 内置 Three.js / TSL 标准时间、视口、相机、模型 Uniform 与标准网格 BufferGeometry 顶点属性由对应具名纯输出节点直接提供；
 * - 内部保留 `BUILTIN_MATERIAL_UNIFORMS` 与 `BUILTIN_MATERIAL_ATTRIBUTES` 注册表，专供具名节点编译、重名冲突校验与旧存档迁移复用；
 * - 节点图中的 `uniform`（自定义输入）与 `attribute`（自定义几何属性）节点仅通过 `refId` 绑定用户在「材质定义」中声明的自定义条目。
 */

import {
  isScalarType,
  laneCount,
  laneType,
  matrixIdentity,
  matrixSize,
  normalizeLane,
  type MathType,
} from '../math'
import type { TextureColorSpace, TextureFilterMode, TextureWrapMode } from './compile/ShaderOperations'
import { isTexturePortType, TEXTURE_PORT_TYPES, type TexturePortType } from './GraphTypes'
import { sanitizeShaderIdent, uniqueIdentifier } from './ShaderIdent'

/** 材质级纹理 Uniform 类型标识（2D / 立方体 / 3D 体纹理 / 2D 纹理数组）。 */
export type UniformTextureType = TexturePortType

/** 全部材质级纹理 Uniform 类型有序列表。 */
export const UNIFORM_TEXTURE_TYPES: readonly UniformTextureType[] = TEXTURE_PORT_TYPES

/** 材质级 `Uniform` 支持的全部类型（19 种 WGSL 数学类型 + 4 种 WebGPU 纹理类型）。 */
export type MaterialUniformType = MathType | UniformTextureType

/** 各类纹理 Uniform 的默认内置程序化测试纹理 ID。 */
export const DEFAULT_TEXTURE_UNIFORM_ASSET = 'builtin:checker' as const
export const DEFAULT_CUBE_TEXTURE_ASSET = 'builtin:cube:studio' as const
export const DEFAULT_3D_TEXTURE_ASSET = 'builtin:3d:clouds' as const
export const DEFAULT_ARRAY_TEXTURE_ASSET = 'builtin:array:materials' as const
/** 贴图类 Uniform 的默认色彩空间。 */
export const DEFAULT_TEXTURE_COLOR_SPACE: TextureColorSpace = 'srgb'
/** 贴图类 Uniform 的默认边缘包裹模式。 */
export const DEFAULT_TEXTURE_WRAP: TextureWrapMode = 'repeat'
/** 贴图类 Uniform 的默认硬件过滤模式。 */
export const DEFAULT_TEXTURE_FILTER: TextureFilterMode = 'linear'

/** 按纹理类型返回对应的默认内置测试贴图 ID。 */
export function defaultTextureAssetFor(type: UniformTextureType): string {
  switch (type) {
    case 'textureCube':
      return DEFAULT_CUBE_TEXTURE_ASSET
    case 'texture3d':
      return DEFAULT_3D_TEXTURE_ASSET
    case 'texture2dArray':
      return DEFAULT_ARRAY_TEXTURE_ASSET
    default:
      return DEFAULT_TEXTURE_UNIFORM_ASSET
  }
}

/** 按纹理类型返回对应纹理 Uniform 的推荐默认色彩空间（3D 体数据默认 linear，其余默认 srgb）。 */
export function defaultTextureColorSpaceFor(type: UniformTextureType): TextureColorSpace {
  return type === 'texture3d' ? 'linear' : DEFAULT_TEXTURE_COLOR_SPACE
}

/** 材质级 `Uniform` 支持的全部 19 种 WGSL 标量、向量与方阵类型（按语义分组排列）。 */
export const UNIFORM_MATH_TYPES: readonly MathType[] = [
  'scalar',
  'uv',
  'color',
  'vec4',
  'int',
  'ivec2',
  'ivec3',
  'ivec4',
  'uint',
  'uvec2',
  'uvec3',
  'uvec4',
  'bool',
  'bvec2',
  'bvec3',
  'bvec4',
  'mat2',
  'mat3',
  'mat4',
] as const

/** 材质级 `Uniform` 支持的全部 23 种类型（19 种 WGSL 数学类型 + 4 种纹理类型）。 */
export const UNIFORM_VALUE_TYPES: readonly MaterialUniformType[] = [
  ...UNIFORM_MATH_TYPES,
  ...UNIFORM_TEXTURE_TYPES,
] as const

/** 材质级 `Attribute` 支持的全部 12 种 WGSL 数值标量与向量类型（WebGPU 顶点缓冲区合法类型）。 */
export const ATTRIBUTE_MATH_TYPES: readonly MathType[] = [
  'scalar',
  'uv',
  'color',
  'vec4',
  'int',
  'ivec2',
  'ivec3',
  'ivec4',
  'uint',
  'uvec2',
  'uvec3',
  'uvec4',
] as const

const UNIFORM_TYPE_SET = new Set<string>(UNIFORM_MATH_TYPES)
const ATTRIBUTE_TYPE_SET = new Set<string>(ATTRIBUTE_MATH_TYPES)

/** 判断字符串是否为合法的材质级 WGSL 数值/方阵 `Uniform` 类型。 */
export function isUniformMathType(raw: unknown): raw is MathType {
  return typeof raw === 'string' && UNIFORM_TYPE_SET.has(raw)
}

/** 判断字符串是否为受支持的纹理 `Uniform` 类型（`texture2d` / `textureCube` / `texture3d` / `texture2dArray`）。 */
export function isTextureUniformType(raw: unknown): raw is UniformTextureType {
  return isTexturePortType(raw)
}

/** 判断字符串是否为合法的材质级 `Uniform` 类型（含 19 种 WGSL 数学类型与 4 种纹理类型）。 */
export function isUniformValueType(raw: unknown): raw is MaterialUniformType {
  return isUniformMathType(raw) || isTextureUniformType(raw)
}

/** 判断字符串是否为合法的贴图色彩空间配置。 */
export function isTextureColorSpace(raw: unknown): raw is TextureColorSpace {
  return raw === 'srgb' || raw === 'linear'
}

/** 判断字符串是否为合法的贴图边缘包裹模式配置。 */
export function isTextureWrapMode(raw: unknown): raw is TextureWrapMode {
  return raw === 'repeat' || raw === 'clamp' || raw === 'mirror'
}

/** 判断字符串是否为合法的纹理采样器过滤模式配置。 */
export function isTextureFilterMode(raw: unknown): raw is TextureFilterMode {
  return raw === 'linear' || raw === 'nearest'
}

/** 判断字符串是否为合法的材质级 `Attribute` 顶点属性类型。 */
export function isAttributeMathType(raw: unknown): raw is MathType {
  return typeof raw === 'string' && ATTRIBUTE_TYPE_SET.has(raw)
}

/** 材质级数值/布尔/方阵 `Uniform` 值形态。 */
export type MaterialUniformMathValue = number | boolean | number[]

/** 材质级 `Uniform` 默认值形态：数值标量为 `number`/`boolean`，向量与方阵为 `number[]`，二维贴图为资产 ID `string`。 */
export type MaterialUniformValue = MaterialUniformMathValue | string

/** 用户在材质上自定义的具名外部 `Uniform` 参数声明。 */
export interface MaterialUniformDef {
  id: string
  name: string
  type: MaterialUniformType
  value: MaterialUniformValue
  /** 仅纹理类 Uniform 有效：贴图源色彩空间（2D/Cube/Array 默认 `'srgb'`，3D 默认 `'linear'`）。 */
  colorSpace?: TextureColorSpace | undefined
  /** 仅 2D / 3D / 2D 数组纹理有效：纹理边缘包裹模式（默认 `'repeat'`）。 */
  wrap?: TextureWrapMode | undefined
  /** 仅纹理类 Uniform 有效：采样器过滤模式（`'linear'` 线性插值 / `'nearest'` 邻近像素风，默认 `'linear'`）。 */
  filter?: TextureFilterMode | undefined
  builtin?: false | undefined
}

/** 用户在材质上自定义的具名网格顶点属性 `Attribute` 声明。 */
export interface MaterialAttributeDef {
  id: string
  name: string
  type: MathType
  builtin?: false | undefined
}

/** Three.js / TSL 引擎内置默认提供的只读 `Uniform` 声明（由渲染器按帧/相机/模型自动注入）。 */
export interface BuiltinMaterialUniformDef {
  readonly id: string
  readonly name: string
  readonly type: MathType
  readonly group: string
  readonly description: string
  readonly animated?: boolean | undefined
  readonly builtin: true
}

/** Three.js `BufferGeometry` 引擎内置默认提供的只读顶点属性 `Attribute` 声明。 */
export interface BuiltinMaterialAttributeDef {
  readonly id: string
  readonly name: string
  readonly type: MathType
  readonly description: string
  readonly builtin: true
}

/** 自定义或内置材质级 `Uniform` 定义联合类型。 */
export type AnyMaterialUniformDef = MaterialUniformDef | BuiltinMaterialUniformDef
/** 自定义或内置材质级 `Attribute` 定义联合类型。 */
export type AnyMaterialAttributeDef = MaterialAttributeDef | BuiltinMaterialAttributeDef

/** 传给着色器编译后端、UniformStore 与 TSL 代码导出器的材质级自定义集合。 */
export interface MaterialDefinitions {
  readonly uniforms?: readonly MaterialUniformDef[] | undefined
  readonly attributes?: readonly MaterialAttributeDef[] | undefined
}

/** 默认内置的 Three.js / TSL 渲染管线 Uniform 列表（无需手动创建即可在任意材质中选择）。 */
export const BUILTIN_MATERIAL_UNIFORMS: readonly BuiltinMaterialUniformDef[] = Object.freeze([
  // 时间与视口
  {
    id: 'builtin:uni:time',
    name: 'time',
    type: 'scalar',
    group: '内置 · 时间与视口',
    description: '全局运行时间（秒）',
    animated: true,
    builtin: true,
  },
  {
    id: 'builtin:uni:deltaTime',
    name: 'deltaTime',
    type: 'scalar',
    group: '内置 · 时间与视口',
    description: '帧间隔时间（秒）',
    animated: true,
    builtin: true,
  },
  {
    id: 'builtin:uni:frameId',
    name: 'frameId',
    type: 'uint',
    group: '内置 · 时间与视口',
    description: '当前渲染帧序号',
    animated: true,
    builtin: true,
  },
  {
    id: 'builtin:uni:screenSize',
    name: 'screenSize',
    type: 'uv',
    group: '内置 · 时间与视口',
    description: '渲染缓冲区像素尺寸',
    builtin: true,
  },
  {
    id: 'builtin:uni:screenDPR',
    name: 'screenDPR',
    type: 'scalar',
    group: '内置 · 时间与视口',
    description: '设备像素比 DPR',
    builtin: true,
  },
  {
    id: 'builtin:uni:viewport',
    name: 'viewport',
    type: 'vec4',
    group: '内置 · 时间与视口',
    description: '视口像素矩形 (x, y, w, h)',
    builtin: true,
  },
  // 相机参数
  {
    id: 'builtin:uni:cameraPosition',
    name: 'cameraPosition',
    type: 'color',
    group: '内置 · 相机参数',
    description: '相机世界空间坐标',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraViewMatrix',
    name: 'cameraViewMatrix',
    type: 'mat4',
    group: '内置 · 相机参数',
    description: '相机视图矩阵 (viewMatrix)',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraProjectionMatrix',
    name: 'cameraProjectionMatrix',
    type: 'mat4',
    group: '内置 · 相机参数',
    description: '相机投影矩阵 (projectionMatrix)',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraProjectionMatrixInverse',
    name: 'cameraProjectionMatrixInverse',
    type: 'mat4',
    group: '内置 · 相机参数',
    description: '相机逆投影矩阵',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraWorldMatrix',
    name: 'cameraWorldMatrix',
    type: 'mat4',
    group: '内置 · 相机参数',
    description: '相机世界变换矩阵',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraNormalMatrix',
    name: 'cameraNormalMatrix',
    type: 'mat3',
    group: '内置 · 相机参数',
    description: '相机法线变换矩阵',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraNear',
    name: 'cameraNear',
    type: 'scalar',
    group: '内置 · 相机参数',
    description: '相机近裁剪面距离',
    builtin: true,
  },
  {
    id: 'builtin:uni:cameraFar',
    name: 'cameraFar',
    type: 'scalar',
    group: '内置 · 相机参数',
    description: '相机远裁剪面距离',
    builtin: true,
  },
  // 模型变换
  {
    id: 'builtin:uni:modelWorldMatrix',
    name: 'modelWorldMatrix',
    type: 'mat4',
    group: '内置 · 模型变换',
    description: '模型世界矩阵 (modelMatrix)',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelViewMatrix',
    name: 'modelViewMatrix',
    type: 'mat4',
    group: '内置 · 模型变换',
    description: '模型视图矩阵',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelNormalMatrix',
    name: 'modelNormalMatrix',
    type: 'mat3',
    group: '内置 · 模型变换',
    description: '模型法线矩阵 (normalMatrix)',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelWorldMatrixInverse',
    name: 'modelWorldMatrixInverse',
    type: 'mat4',
    group: '内置 · 模型变换',
    description: '模型世界逆矩阵',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelPosition',
    name: 'modelPosition',
    type: 'color',
    group: '内置 · 模型变换',
    description: '模型世界空间中心位置',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelScale',
    name: 'modelScale',
    type: 'color',
    group: '内置 · 模型变换',
    description: '模型世界空间三轴缩放',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelDirection',
    name: 'modelDirection',
    type: 'color',
    group: '内置 · 模型变换',
    description: '模型世界空间朝向向量',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelViewPosition',
    name: 'modelViewPosition',
    type: 'color',
    group: '内置 · 模型变换',
    description: '模型观察空间位置',
    builtin: true,
  },
  {
    id: 'builtin:uni:modelRadius',
    name: 'modelRadius',
    type: 'scalar',
    group: '内置 · 模型变换',
    description: '模型包围球半径',
    builtin: true,
  },
])

/** 按分组归类的内置默认 Uniform 列表（供下拉 `<optgroup>` 与材质配置面板直接渲染）。 */
export const BUILTIN_UNIFORM_GROUPS: readonly {
  readonly label: string
  readonly items: readonly BuiltinMaterialUniformDef[]
}[] = (() => {
  const groups: { label: string; items: BuiltinMaterialUniformDef[] }[] = []
  const byLabel = new Map<string, BuiltinMaterialUniformDef[]>()
  for (const item of BUILTIN_MATERIAL_UNIFORMS) {
    let list = byLabel.get(item.group)
    if (!list) {
      list = []
      byLabel.set(item.group, list)
      groups.push({ label: item.group, items: list })
    }
    list.push(item)
  }
  return Object.freeze(groups)
})()

/** 默认内置的 Three.js 标准网格顶点属性 `Attribute` 列表（严格对应 `BufferGeometry.attributes`）。 */
export const BUILTIN_MATERIAL_ATTRIBUTES: readonly BuiltinMaterialAttributeDef[] = Object.freeze([
  { id: 'builtin:attr:position', name: 'position', type: 'color', description: '顶点局部坐标', builtin: true },
  { id: 'builtin:attr:normal', name: 'normal', type: 'color', description: '顶点几何法线', builtin: true },
  { id: 'builtin:attr:uv', name: 'uv', type: 'uv', description: '主纹理坐标 UV0', builtin: true },
  { id: 'builtin:attr:uv1', name: 'uv1', type: 'uv', description: '第二套纹理坐标 UV1', builtin: true },
  { id: 'builtin:attr:uv2', name: 'uv2', type: 'uv', description: '第三套纹理坐标 UV2', builtin: true },
  { id: 'builtin:attr:uv3', name: 'uv3', type: 'uv', description: '第四套纹理坐标 UV3', builtin: true },
  { id: 'builtin:attr:tangent', name: 'tangent', type: 'vec4', description: '顶点切线与手性', builtin: true },
  { id: 'builtin:attr:color', name: 'color', type: 'color', description: '顶点颜色 RGB', builtin: true },
  { id: 'builtin:attr:skinIndex', name: 'skinIndex', type: 'uvec4', description: '骨骼蒙皮索引', builtin: true },
  { id: 'builtin:attr:skinWeight', name: 'skinWeight', type: 'vec4', description: '骨骼蒙皮权重', builtin: true },
])

const BUILTIN_UNIFORMS_BY_ID = new Map<string, BuiltinMaterialUniformDef>(
  BUILTIN_MATERIAL_UNIFORMS.map(item => [item.id, item]),
)
const BUILTIN_ATTRIBUTES_BY_ID = new Map<string, BuiltinMaterialAttributeDef>(
  BUILTIN_MATERIAL_ATTRIBUTES.map(item => [item.id, item]),
)

/** 内置 `Uniform` 保留名称集合（用于在用户新建自定义 Uniform 时防重名冲突）。 */
export const BUILTIN_UNIFORM_NAMES: ReadonlySet<string> = new Set(
  BUILTIN_MATERIAL_UNIFORMS.map(item => item.name),
)
/** 内置 `Attribute` 保留名称集合（用于在用户新建自定义 Attribute 时防重名冲突）。 */
export const BUILTIN_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set(
  BUILTIN_MATERIAL_ATTRIBUTES.map(item => item.name),
)

/** 按 `id` 查询内置 `Uniform` 定义（O(1)）。 */
export function findBuiltinUniformDef(id: string): BuiltinMaterialUniformDef | undefined {
  return BUILTIN_UNIFORMS_BY_ID.get(id)
}

/** 按 `id` 查询内置 `Attribute` 定义（O(1)）。 */
export function findBuiltinAttributeDef(id: string): BuiltinMaterialAttributeDef | undefined {
  return BUILTIN_ATTRIBUTES_BY_ID.get(id)
}

/** 判断所选 `Uniform` 引用 ID 是否属于随时间动态变化的内置时钟/帧计数 Uniform。 */
export function isAnimatedBuiltinUniformId(id: string): boolean {
  return Boolean(BUILTIN_UNIFORMS_BY_ID.get(id)?.animated)
}

/** 在内置默认 `Uniform` 与文档自定义 `Uniform` 中统一按 `id` 查找定义。 */
export function resolveUniformDef(
  id: string,
  custom?: readonly MaterialUniformDef[] | undefined,
): AnyMaterialUniformDef | undefined {
  if (!id) return undefined
  return BUILTIN_UNIFORMS_BY_ID.get(id) ?? custom?.find(item => item.id === id)
}

/** 在内置默认 `Attribute` 与文档自定义 `Attribute` 中统一按 `id` 查找定义。 */
export function resolveAttributeDef(
  id: string,
  custom?: readonly MaterialAttributeDef[] | undefined,
): AnyMaterialAttributeDef | undefined {
  if (!id) return undefined
  return BUILTIN_ATTRIBUTES_BY_ID.get(id) ?? custom?.find(item => item.id === id)
}

/** 生成指定 WGSL 类型的合理初始分量数组（矩阵为单位阵，颜色向量为柔和蓝青色，标量为 0.5 / 1 / 0）。 */
export function defaultUniformLanesFor(type: MathType): number[] {
  const mSize = matrixSize(type)
  if (mSize) return matrixIdentity(mSize)
  const width = laneCount(type)
  const family = laneType(type)
  if (family === 'bool') return Array<number>(width).fill(0)
  if (family === 'int' || family === 'uint') {
    return Array.from({ length: width }, (_, i) => (i === 0 ? 1 : 0))
  }
  if (width === 1) return [0.5]
  if (width === 3) return [0.45, 0.72, 0.95]
  if (width === 4) return [0.45, 0.72, 0.95, 1]
  return [0.5, 0.5]
}

/** 生成指定类型的材质级 `Uniform` 默认值（各类纹理默认使用各自对应的内置程序化测试纹理）。 */
export function defaultUniformValueForType(type: MaterialUniformType): MaterialUniformValue {
  if (isTextureUniformType(type)) return defaultTextureAssetFor(type)
  if (type === 'bool') return false
  const lanes = defaultUniformLanesFor(type)
  if (isScalarType(type)) return lanes[0] ?? 0
  return lanes
}

/** 将材质级 `Uniform` 的持久化值规整为与 `type` 通道宽度严格一致的数值分量数组。 */
export function uniformValueToLanes(value: MaterialUniformValue | undefined, type: MathType): number[] {
  const defaults = defaultUniformLanesFor(type)
  if (typeof value === 'boolean') {
    const bit = value ? 1 : 0
    return defaults.map((_, i) => (i === 0 ? normalizeLane(bit, type) : defaults[i]!))
  }
  if (typeof value === 'number') {
    return defaults.map((def, i) => (i === 0 ? normalizeLane(value, type) : def))
  }
  if (Array.isArray(value)) {
    return defaults.map((def, i) =>
      typeof value[i] === 'number' && Number.isFinite(value[i]) ? normalizeLane(value[i]!, type) : def,
    )
  }
  return defaults
}

/** 在用户修改已定义 `Uniform` 的 `type` 时平滑迁移其当前默认值（方阵间切换保留左上角子块，向量间切换保留已有分量）。 */
export function adaptUniformValueForType(
  prevValue: MaterialUniformValue | undefined,
  nextType: MaterialUniformType,
  prevType?: MaterialUniformType,
): MaterialUniformValue {
  if (isTextureUniformType(nextType)) {
    const raw = typeof prevValue === 'string' ? prevValue.trim() : ''
    if (raw.startsWith('asset:')) return raw
    if (raw && prevType === nextType) return raw
    if (raw && prevType === undefined) return raw
    return defaultTextureAssetFor(nextType)
  }
  if ((prevType && isTextureUniformType(prevType)) || typeof prevValue === 'string') {
    return defaultUniformValueForType(nextType)
  }

  if (nextType === 'bool') {
    if (typeof prevValue === 'boolean') return prevValue
    const first = Array.isArray(prevValue) ? prevValue[0] : prevValue
    return Boolean(first)
  }

  const nextDefaults = defaultUniformLanesFor(nextType)
  if (isScalarType(nextType)) {
    const raw =
      typeof prevValue === 'boolean'
        ? prevValue
          ? 1
          : 0
        : Array.isArray(prevValue)
          ? prevValue[0]
          : prevValue
    return typeof raw === 'number' && Number.isFinite(raw)
      ? normalizeLane(raw, nextType)
      : (nextDefaults[0] ?? 0)
  }

  const nextMat = matrixSize(nextType)
  const prevMat = prevType ? matrixSize(prevType) : null
  if (nextMat) {
    if (prevMat && Array.isArray(prevValue) && prevValue.length === prevMat * prevMat) {
      const out = matrixIdentity(nextMat)
      const shared = Math.min(prevMat, nextMat)
      for (let col = 0; col < shared; col++) {
        for (let row = 0; row < shared; row++) {
          const cell = prevValue[col * prevMat + row]
          if (typeof cell === 'number' && Number.isFinite(cell)) {
            out[col * nextMat + row] = normalizeLane(cell, nextType)
          }
        }
      }
      return out
    }
    if (Array.isArray(prevValue) && prevValue.length === nextMat * nextMat) {
      return nextDefaults.map((def, i) =>
        typeof prevValue[i] === 'number' && Number.isFinite(prevValue[i])
          ? normalizeLane(prevValue[i]!, nextType)
          : def,
      )
    }
    return nextDefaults
  }

  if (prevMat) return nextDefaults

  if (typeof prevValue === 'boolean') {
    const bit = normalizeLane(prevValue ? 1 : 0, nextType)
    return nextDefaults.map(() => bit)
  }
  if (typeof prevValue === 'number' && Number.isFinite(prevValue)) {
    const v = normalizeLane(prevValue, nextType)
    return nextDefaults.map(() => v)
  }
  if (Array.isArray(prevValue)) {
    return nextDefaults.map((def, i) =>
      typeof prevValue[i] === 'number' && Number.isFinite(prevValue[i])
        ? normalizeLane(prevValue[i]!, nextType)
        : def,
    )
  }
  return nextDefaults
}

/** 深拷贝单条材质级 `Uniform` 定义。 */
export function cloneMaterialUniformDef(def: MaterialUniformDef): MaterialUniformDef {
  return {
    id: def.id,
    name: def.name,
    type: def.type,
    value: Array.isArray(def.value) ? [...def.value] : def.value,
    ...(isTextureUniformType(def.type)
      ? {
          colorSpace: isTextureColorSpace(def.colorSpace) ? def.colorSpace : defaultTextureColorSpaceFor(def.type),
          wrap: isTextureWrapMode(def.wrap) ? def.wrap : DEFAULT_TEXTURE_WRAP,
          filter: isTextureFilterMode(def.filter) ? def.filter : DEFAULT_TEXTURE_FILTER,
        }
      : {}),
  }
}

/** 深拷贝单条材质级 `Attribute` 定义。 */
export function cloneMaterialAttributeDef(def: MaterialAttributeDef): MaterialAttributeDef {
  return {
    id: def.id,
    name: def.name,
    type: def.type,
  }
}

/** 生成不与现有名称集合冲突的合法 WGSL / TSL 标识符名称。 */
export function uniqueMaterialDefName(
  desired: string,
  fallbackPrefix: string,
  existingNames: Iterable<string>,
): string {
  return uniqueIdentifier(desired, fallbackPrefix, existingNames, sanitizeShaderIdent)
}

/**
 * 计算材质级定义的编译期结构指纹：
 * - 数值/布尔/方阵 `Uniform.value` 走共享 `UniformStore` 零重编译实时热更新，不纳入指纹；
 * - 各类纹理 Uniform 的绑定资产 ID、色彩空间、边缘包裹与过滤模式纳入指纹，切换贴图或采样配置时驱动后台无闪烁重建。
 */
export function materialDefsStructuralStamp(defs: MaterialDefinitions | undefined): string {
  if (!defs) return ''
  const uPart = (defs.uniforms ?? [])
    .map(u =>
      isTextureUniformType(u.type)
        ? `${u.id}:${u.type}:${String(u.value)}:${u.colorSpace ?? defaultTextureColorSpaceFor(u.type)}:${u.wrap ?? DEFAULT_TEXTURE_WRAP}:${u.filter ?? DEFAULT_TEXTURE_FILTER}`
        : `${u.id}:${u.type}`,
    )
    .join(',')
  const aPart = (defs.attributes ?? []).map(a => `${a.id}:${a.name}:${a.type}`).join(',')
  if (!uPart && !aPart) return ''
  return `U[${uPart}]A[${aPart}]`
}
