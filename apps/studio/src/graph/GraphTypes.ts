/**
 * 节点图核心数据结构与编译器契约定义。
 * 供图定义、类型推断、拓扑分析、着色器编译及编辑器画布共享。
 */

import type { MathType, MatrixType, ScalarType, VectorType } from '../math'
import type { ConcreteBindings, TypeScheme } from '@starry/type-solver'
import type { NodeInputs, NodeOutput, ShaderOps } from './compile/ShaderOperations'

/** 全局唯一的节点类型标识（每个概念节点对应唯一的 `kind`）。 */
export type Kind = string

/** 全部受支持的 WebGPU 纹理句柄端口类型（2D / 立方体 / 3D 体纹理 / 2D 纹理数组）。 */
export type TexturePortType = 'texture2d' | 'textureCube' | 'texture3d' | 'texture2dArray'

/** 全部纹理句柄端口类型的有序清单。 */
export const TEXTURE_PORT_TYPES: readonly TexturePortType[] = [
  'texture2d',
  'textureCube',
  'texture3d',
  'texture2dArray',
] as const

/** 判断端口类型是否为受支持的纹理句柄类型之一。 */
export function isTexturePortType(type: unknown): type is TexturePortType {
  return type === 'texture2d' || type === 'textureCube' || type === 'texture3d' || type === 'texture2dArray'
}

/** 端口数据类型（19 种 WGSL 数学类型 + 4 种 WebGPU 纹理句柄类型）。 */
export type PortType = MathType | TexturePortType

/** 判断端口类型是否为 19 种 WGSL 数学类型之一（非纹理句柄）。 */
export function isMathPortType(type: PortType): type is MathType {
  return !isTexturePortType(type)
}
/** 节点本地可编辑参数值类型：标量数字、十六进制颜色/枚举字符串、布尔开关或向量/矩阵分量数组。 */
export type ParamValue = number | string | number[] | boolean
/** 节点参数键值对映射表。 */
export type Params = Record<string, ParamValue>

/** 节点实例模型：文档保存节点坐标、本地参数与默认签名；推断产生的视图与原节点共用 `id`。 */
export interface GNode {
  id: string
  kind: Kind
  x: number
  y: number
  params: Params
  /** 是否在节点卡片上方显示独立 WebGPU 缩略图预览。 */
  preview?: boolean
  /** 节点卡片缩略图几何映射模式覆写；省略时自动区分（材质节点及下游混合默认球面，其余常规节点默认平面）。 */
  previewShape?: 'plane' | 'sphere'
  /** 多态节点的签名标识；省略时使用该节点的默认签名。 */
  signature?: string
  /** 仅保存用户在其他签名上编辑过的参数快照，切换回该签名时恢复。 */
  overloadParams?: Partial<Record<string, Params>>
}

/** 节点间单向数据连线：从上游输出端口指向下游唯一输入端口。 */
export interface Edge {
  from: string
  to: string
  input: string
  /** 单输出节点省略此字段；多输出节点用端口键（如 `x`/`y`/`z`/`w`、`f1`/`f2`/`cell`）指定来源通道。 */
  output?: string
}

/** 完整节点图文档模型。 */
export interface Graph {
  nodes: GNode[]
  edges: Edge[]
}

/** 端口与参数共用的基础字段元信息。 */
interface Field {
  key: string
  label: string
  description?: string | undefined
  /** 属性面板分组名称（供复杂材质节点按物理层归组折叠展示）。 */
  section?: string | undefined
  /** 是否同时生成左侧可连线输入端口（数值/颜色/元组默认 `true`；枚举/布尔/资产默认 `false`）。 */
  port?: boolean | undefined
  /** 为真时该非连线配置参数（如离散枚举、布尔开关）也会以紧凑行内控件直接展示并编辑于画布节点卡片上。 */
  inline?: boolean | undefined
  /** 是否属于影响着色器结构或管线状态的编译期配置（纳入 `subgraphKey` 触发后台重编译）。 */
  compileTime?: boolean | undefined
}

/** 标量滑块/拖拽数值参数描述。 */
export interface RangeParam extends Field {
  type: 'range'
  valueType?: ScalarType
  min: number
  max: number
  step: number
  /** 软范围仅限制拖拽进度条区间，允许手动输入范围外的合法数值。 */
  softRange?: boolean
  /** 为真时将「参数值是否大于 0」纳入结构缓存键；保持 0 时裁剪高开销分支，大于 0 后走 Uniform 平滑更新。 */
  compileOnNonZero?: boolean | undefined
}

/** RGB 十六进制颜色选择器参数描述。 */
export interface ColorParam extends Field {
  type: 'color'
}

/** 向量或方阵分量弹窗参数描述。 */
export interface TupleParam extends Field {
  type: 'tuple'
  valueType: VectorType | MatrixType
}

/** 离散枚举选项条目。 */
export interface EnumOption {
  readonly value: string
  readonly label: string
}

/** 离散枚举选择器的展示形态：`'select'` 为下拉选择，`'segmented'` 为横向排列菜单选择。 */
export type EnumControlStyle = 'select' | 'segmented'

/** 离散枚举选择器参数描述（默认不暴露连线端口，改动触发编译期结构键刷新）。 */
export interface EnumParam extends Field {
  type: 'enum'
  options: readonly EnumOption[]
  /**
   * 选择器展示形态：`'select'` 为下拉选择，`'segmented'` 为横向排列菜单选择。
   * 同时作用于属性面板与开启 `inline: true` 的画布节点卡片；若需在画布单独指定形态，可用 `inlineStyle` 覆写。
   */
  control?: EnumControlStyle | undefined
  /** 画布节点卡片内联展示形态覆写（缺省继承 `control` / `segmented`）。 */
  inlineStyle?: EnumControlStyle | undefined
  /** 等价于 `control: 'segmented'` 的简写兼容字段。 */
  segmented?: boolean | undefined
}

/** 布尔开关参数描述（默认不暴露连线端口，改动触发编译期结构键刷新）。 */
export interface BooleanParam extends Field {
  type: 'boolean'
}

/** 位图贴图资产引用参数描述（默认不暴露连线端口，改动触发编译期结构键刷新）。 */
export interface AssetParam extends Field {
  type: 'asset'
}

/** 文本或着色器标识符名称参数描述（默认不暴露连线端口，改动触发编译期结构键刷新）。 */
export interface StringParam extends Field {
  type: 'string'
  placeholder?: string | undefined
  maxLength?: number | undefined
  /** 为真时按 WGSL / TSL 变量标识符规范（字母/下划线开头，含字母数字下划线）规整输入。 */
  identifier?: boolean | undefined
}

/** 节点本地可编辑参数联合类型。 */
export type Param = RangeParam | ColorParam | TupleParam | EnumParam | BooleanParam | AssetParam | StringParam

/** 节点输入端口描述符。 */
export interface InputPort extends Field {
  type: PortType
}

/** 节点输出端口描述符。 */
export interface OutputPort {
  key?: string
  label: string
  type: PortType
  description?: string | undefined
}

/** 运算库与左侧节点检索元数据。 */
export interface NodeLibraryMeta {
  /** 运算库中的展示名称（如 `'+'`、`'clamp'`、`'Split'`、`'Combine'`）。 */
  name: string
  /** 运算库权威分类名称（由 `NodeTaxonomy` 派生）。 */
  group: string
  /** 附加搜索别名词条。 */
  search?: string[]
}

/** 单态化后的具体端口签名（按需实例化并缓存，避免启动期预展开组合爆炸）。 */
export interface NodeSignature {
  id: string
  label?: string
  en?: string
  inputs: InputPort[]
  outputs: OutputPort[]
  output: PortType | null
  params: Param[]
  defaults: Readonly<Params>
  previewType?: PortType
  pivot?: PortType
  /** 对应的类 TS 泛型子句与具体类型参数绑定。 */
  bindings: ConcreteBindings
  compile?: NodeCompiler
}

/** 节点着色器编译上下文，屏蔽具体后端（TSL/WebGPU 或纯求值器）实现细节。 */
export interface NodeCompileContext<T> {
  node: GNode
  signature: NodeSignature
  uv: T
  time: T
  ops: ShaderOps<T>
  inputs: NodeInputs<T>
  /** 为真时处于纯运算聚合节点内部上下文：禁用未连线时对着色器 UV/属性的隐式回退。 */
  pureContext?: boolean | undefined
  /** 当前聚合上下文向专属 `aggregateInput` 节点注入的实参表达式映射表（端口键 -> 表达式）。 */
  aggregateInputs?: ReadonlyMap<string, T> | undefined
  /** 递归嵌套聚合编译时的循环防护集合（保存调用栈中的聚合定义 ID）。 */
  activeAggregates?: ReadonlySet<string> | undefined
  /** 递归编译嵌套自定义聚合子图（由 `compile/index.ts` 编译会话直接注入，避免模块加载副作用）。 */
  compileAggregate?: (aggregateId: string, boundInputs: ReadonlyMap<string, T>) => NodeOutput<T>
}

/** 节点编译函数签名：返回单个原生强类型表达式或拆分多通道输出。 */
export type NodeCompiler = <T>(ctx: NodeCompileContext<T>) => NodeOutput<T>

/**
 * 统一的多态节点定义契约。
 * 节点直接声明类 TS 泛型类型方案 `scheme`，由类型推断引擎执行双向位掩码合一并按需单态化。
 */
export interface NodeDefinition {
  kind: Kind
  label: string
  en: string
  group: string
  color: string
  description?: string
  /** 图标名称；省略时默认回退到 `kind`。 */
  icon?: string
  /** 节点声明的类 TS 泛型类型方案（唯一类型真相源）。 */
  scheme: TypeScheme<PortType>
  /** 默认具体签名（首态视图）。 */
  defaultSignature: NodeSignature
  /** 默认签名的便捷输入端口视图。 */
  inputs: InputPort[]
  /** 默认签名的便捷输出端口视图。 */
  outputs: OutputPort[]
  /** 默认签名的单输出类型（多输出或无输出节点为 `null`）。 */
  output: PortType | null
  /** 默认签名的便捷参数列表。 */
  params: Param[]
  /** 默认签名的参数默认值表。 */
  defaults: Readonly<Params>
  /** 是否包含多态泛型参数或多条重载子句。 */
  isPolymorphic: boolean
  /** 连线时是否允许按 `scheme` 自动推断并切换具体签名。 */
  overloadable: boolean
  /** 是否在右侧属性面板提供未连线时的默认维度/类型切换入口。 */
  signatureSelectable?: boolean
  /** 节点上方缩略图默认是否开启。 */
  defaultPreview?: boolean
  /** 卡片输出行显示的简短数学公式。 */
  formula?: string
  /** 是否依赖采样坐标（可按已连接的输入动态判断）。 */
  spatial?: boolean | ((connectedInputs: ReadonlySet<string>) => boolean)
  /** 是否直接依赖动画时钟。 */
  animated?: boolean
  /** 在无空间依赖且单标量输出时是否启用实时标量读数。 */
  readout?: boolean
  /** 默认预览值类型覆写（多输出拆分节点用于决定 RGB 预览映射方式）。 */
  previewType?: PortType
  /** 运算库索引元数据；省略表示不在运算库弹窗中展示。 */
  library?: NodeLibraryMeta
  /** 按具体绑定按需实例化并缓存 `NodeSignature`。 */
  instantiate: (bindings: ConcreteBindings) => NodeSignature
  /** 按持久化 `signatureId` 按需查找或实例化 `NodeSignature`。 */
  resolveSignature: (signatureId?: string) => NodeSignature | null
  /** 返回可供属性面板手选切换的全部候选具体签名。 */
  selectableSignatures: () => readonly NodeSignature[]
  /** 节点级默认编译实现（具体签名未覆写时使用）。 */
  compile: NodeCompiler
}
