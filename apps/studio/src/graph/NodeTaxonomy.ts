/**
 * 繁星（Starry）全量节点统一分类体系与聚合节点纯运算白名单（单一事实源）。
 *
 * 将全部着色器与聚合节点划分为 6 大领域（`接口` / `空间` / `运算` / `纹理` / `材质` / `聚合`）与正交子分类，
 * 同步驱动左侧节点库侧边栏、右侧节点属性检查器分类标签与聚合模式节点过滤。
 */

import type { Kind } from './GraphTypes'

/** 顶层功能领域标识。 */
export type NodeDomainId = 'io' | 'space' | 'math' | 'surface' | 'shader' | 'aggregate'

/** 顶层着色器功能领域描述。 */
export interface NodeDomainSpec {
  readonly id: NodeDomainId
  /** 侧边栏紧凑导航短标签（2 字）。 */
  readonly shortLabel: string
  /** 领域完整中文说明。 */
  readonly label: string
  /** 领域标识强调色。 */
  readonly accent: string
  /** 左侧垂直领域导航轨使用的线性图标名。 */
  readonly icon: string
}

/** 节点子分类描述。 */
export interface NodeCategorySpec {
  readonly id: string
  readonly domain: NodeDomainId
  readonly name: string
  /** 领域内二级快捷筛选胶囊使用的紧凑短名称。 */
  readonly shortName: string
  /** 侧边栏排布形态：短名称运算符采用双列紧凑网格 `grid`，长名称节点采用单列 `list`。 */
  readonly layout: 'list' | 'grid'
  /** 在「全部」领域总览下是否默认折叠（低频底层位运算/三角双曲/打包节点默认折叠以保持首屏清爽）。 */
  readonly defaultFoldedInAll: boolean
  readonly kinds: readonly Kind[]
}

/** 六大顶层功能领域定义。 */
export const NODE_DOMAINS: readonly NodeDomainSpec[] = [
  { id: 'io', shortLabel: '接口', label: '数据输入与管线输出', accent: '#38e8ff', icon: 'io' },
  { id: 'space', shortLabel: '空间', label: '空间变换与向量代数', accent: '#818cf8', icon: 'position' },
  { id: 'math', shortLabel: '运算', label: '数学函数与位级逻辑', accent: '#a78bfa', icon: 'math' },
  { id: 'surface', shortLabel: '纹理', label: '噪声计算与色彩处理', accent: '#34d399', icon: 'perlinNoise' },
  { id: 'shader', shortLabel: '材质', label: '光照与表面着色模型', accent: '#f59e0b', icon: 'standardMaterial' },
  { id: 'aggregate', shortLabel: '自定义', label: '自定义纯运算节点', accent: '#38bdf8', icon: 'aggregate' },
] as const

export const NODE_DOMAIN_BY_ID: Readonly<Record<NodeDomainId, NodeDomainSpec>> = Object.freeze(
  Object.fromEntries(NODE_DOMAINS.map(d => [d.id, d])) as Record<NodeDomainId, NodeDomainSpec>,
)

/** 全量 167 节点在 20 个正交子分类中的权威归属表。 */
export const NODE_CATEGORIES: readonly NodeCategorySpec[] = [
  // ── 1. 接口（数据输入、几何流与管线终点，16 节点） ──
  {
    id: 'io-input',
    domain: 'io',
    name: '参数输入',
    shortName: '输入',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['uv', 'time', 'value', 'wgsl.value', 'uniform'],
  },
  {
    id: 'io-geometry',
    domain: 'io',
    name: '几何流与插值',
    shortName: '几何',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['position', 'normal', 'tangent', 'vertexColor', 'vertexIndex', 'attribute', 'varying'],
  },
  {
    id: 'io-output',
    domain: 'io',
    name: '管线输出',
    shortName: '输出',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['materialOutput', 'mrtOutput', 'vertexOutput'],
  },
  {
    id: 'io-aggregate',
    domain: 'io',
    name: '节点接口',
    shortName: '节点接口',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['aggregateInput', 'aggregateOutput'],
  },

  // ── 2. 空间（视角朝向、空间矩阵变换、向量线性代数与构造拆分，29 节点） ──
  {
    id: 'space-view',
    domain: 'space',
    name: '视角与表面',
    shortName: '视角',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['cameraInfo', 'frontFacing', 'fresnel'],
  },
  {
    id: 'space-transform',
    domain: 'space',
    name: '空间坐标变换',
    shortName: '变换',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: [
      'transform',
      'transformMatrix',
      'localToWorld',
      'worldToLocal',
      'localToView',
      'worldToView',
      'viewToWorld',
      'toClipSpace',
      'tangentTransform',
    ],
  },
  {
    id: 'space-vector',
    domain: 'space',
    name: '向量与矩阵',
    shortName: '向量矩阵',
    layout: 'grid',
    defaultFoldedInAll: false,
    kinds: [
      'wgsl.dot',
      'wgsl.cross',
      'wgsl.normalize',
      'wgsl.length',
      'wgsl.distance',
      'wgsl.reflect',
      'wgsl.refract',
      'wgsl.faceForward',
      'wgsl.transpose',
      'wgsl.determinant',
      'wgsl.element',
      'wgsl.column',
    ],
  },
  {
    id: 'space-construct',
    domain: 'space',
    name: '构造与拆分',
    shortName: '构造拆分',
    layout: 'grid',
    defaultFoldedInAll: false,
    kinds: ['combine', 'split', 'wgsl.splat', 'combineMatrix', 'splitMatrix'],
  },

  // ── 3. 运算（四则代数、范围插值、指数三角、取整逻辑、类型转换与位级打包，101 节点） ──
  {
    id: 'math-arithmetic',
    domain: 'math',
    name: '四则与代数',
    shortName: '四则',
    layout: 'grid',
    defaultFoldedInAll: false,
    kinds: ['add', 'subtract', 'product', 'divide', 'wgsl.remainder', 'wgsl.fma', 'wgsl.negate', 'abs', 'wgsl.sign'],
  },
  {
    id: 'math-interp',
    domain: 'math',
    name: '范围与插值',
    shortName: '插值',
    layout: 'grid',
    defaultFoldedInAll: false,
    kinds: ['mapRange', 'wgsl.clamp', 'wgsl.saturate', 'wgsl.mix', 'wgsl.step', 'wgsl.smoothstep', 'min', 'max'],
  },
  {
    id: 'math-exp',
    domain: 'math',
    name: '指数与对数',
    shortName: '指对数',
    layout: 'grid',
    defaultFoldedInAll: true,
    kinds: ['wgsl.pow', 'wgsl.sqrt', 'wgsl.inverseSqrt', 'wgsl.exp', 'wgsl.exp2', 'wgsl.log', 'wgsl.log2'],
  },
  {
    id: 'math-trig',
    domain: 'math',
    name: '三角与双曲',
    shortName: '三角',
    layout: 'grid',
    defaultFoldedInAll: true,
    kinds: [
      'sin',
      'cos',
      'wgsl.tan',
      'wgsl.atan2',
      'wgsl.asin',
      'wgsl.acos',
      'wgsl.atan',
      'wgsl.radians',
      'wgsl.degrees',
      'wgsl.sinh',
      'wgsl.cosh',
      'wgsl.tanh',
      'wgsl.asinh',
      'wgsl.acosh',
      'wgsl.atanh',
    ],
  },
  {
    id: 'math-round',
    domain: 'math',
    name: '取整与分解',
    shortName: '取整',
    layout: 'grid',
    defaultFoldedInAll: true,
    kinds: [
      'fract',
      'wgsl.floor',
      'wgsl.ceil',
      'wgsl.round',
      'wgsl.trunc',
      'wgsl.modfWhole',
      'wgsl.modfFract',
      'wgsl.frexpFract',
      'wgsl.frexpExp',
      'wgsl.ldexp',
      'wgsl.quantizeToF16',
    ],
  },
  {
    id: 'math-logic',
    domain: 'math',
    name: '比较与逻辑',
    shortName: '逻辑',
    layout: 'grid',
    defaultFoldedInAll: true,
    kinds: [
      'wgsl.select',
      'wgsl.eq',
      'wgsl.notEqual',
      'wgsl.lessThan',
      'wgsl.lessEqual',
      'wgsl.greaterThan',
      'wgsl.greaterEqual',
      'wgsl.logicalAnd',
      'wgsl.logicalOr',
      'wgsl.logicalNot',
      'wgsl.all',
      'wgsl.any',
    ],
  },
  {
    id: 'math-cast',
    domain: 'math',
    name: '类型转换',
    shortName: '转换',
    layout: 'list',
    defaultFoldedInAll: true,
    kinds: [
      'wgsl.castF32',
      'wgsl.castI32',
      'wgsl.castU32',
      'wgsl.castBool',
      'wgsl.bitcastF32',
      'wgsl.bitcastI32',
      'wgsl.bitcastU32',
    ],
  },
  {
    id: 'math-bitwise',
    domain: 'math',
    name: '整数位运算',
    shortName: '位运算',
    layout: 'grid',
    defaultFoldedInAll: true,
    kinds: [
      'wgsl.bitAnd',
      'wgsl.bitOr',
      'wgsl.bitXor',
      'wgsl.bitNot',
      'wgsl.shiftLeft',
      'wgsl.shiftRight',
      'wgsl.extractBits',
      'wgsl.insertBits',
      'wgsl.reverseBits',
      'wgsl.countOneBits',
      'wgsl.countLeadingZeros',
      'wgsl.countTrailingZeros',
      'wgsl.firstLeadingBit',
      'wgsl.firstTrailingBit',
      'wgsl.dot4I8Packed',
      'wgsl.dot4U8Packed',
    ],
  },
  {
    id: 'math-pack',
    domain: 'math',
    name: '打包与解包',
    shortName: '打包',
    layout: 'list',
    defaultFoldedInAll: true,
    kinds: [
      'wgsl.pack4x8unorm',
      'wgsl.pack4x8snorm',
      'wgsl.pack2x16unorm',
      'wgsl.pack2x16snorm',
      'wgsl.pack2x16float',
      'wgsl.pack4xI8',
      'wgsl.pack4xU8',
      'wgsl.pack4xI8Clamp',
      'wgsl.pack4xU8Clamp',
      'wgsl.unpack4x8unorm',
      'wgsl.unpack4x8snorm',
      'wgsl.unpack2x16unorm',
      'wgsl.unpack2x16snorm',
      'wgsl.unpack2x16float',
      'wgsl.unpack4xI8',
      'wgsl.unpack4xU8',
    ],
  },

  // ── 4. 纹理（程序噪声、贴图/法线采样与色彩处理，15 节点） ──
  {
    id: 'surface-noise',
    domain: 'surface',
    name: '程序噪声',
    shortName: '噪声',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['perlinNoise', 'simplexNoise', 'voronoiNoise', 'valueNoise', 'whiteNoise'],
  },
  {
    id: 'surface-texture',
    domain: 'surface',
    name: '纹理与法线',
    shortName: '纹理法线',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['imageTexture', 'parallaxUV', 'triplanarCoord', 'triplanarBlend', 'heightToNormal', 'normalBlend'],
  },
  {
    id: 'surface-color',
    domain: 'surface',
    name: '色彩处理',
    shortName: '色彩',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: ['ramp', 'hsv', 'mix', 'multiply'],
  },

  // ── 5. 材质（光照与表面着色模型，6 节点） ──
  {
    id: 'shader-material',
    domain: 'shader',
    name: '材质着色器',
    shortName: '材质',
    layout: 'list',
    defaultFoldedInAll: false,
    kinds: [
      'standardMaterial',
      'physicalMaterial',
      'toonMaterial',
      'phongMaterial',
      'lambertMaterial',
      'basicMaterial',
    ],
  },
] as const

const CATEGORY_BY_KIND = new Map<string, NodeCategorySpec>()
for (const cat of NODE_CATEGORIES) {
  for (const k of cat.kinds) {
    CATEGORY_BY_KIND.set(k, cat)
  }
}

const INPUT_ANCHOR_KINDS: ReadonlySet<string> = new Set(['uv', 'time', 'value', 'uniform', 'aggregateInput'])
const OUTPUT_ANCHOR_KINDS: ReadonlySet<string> = new Set([
  'materialOutput',
  'mrtOutput',
  'vertexOutput',
  'aggregateOutput',
])
const NOISE_KINDS: ReadonlySet<string> = new Set([
  'perlinNoise',
  'simplexNoise',
  'voronoiNoise',
  'valueNoise',
  'whiteNoise',
])
const MATRIX_TRANSFORM_KINDS: ReadonlySet<string> = new Set(['transform', 'transformMatrix'])
const WIDE_CARD_CATEGORIES: ReadonlySet<string> = new Set(['space-transform', 'surface-noise', 'surface-texture'])
const WIDE_CARD_EXTRA_KINDS: ReadonlySet<string> = new Set(['mapRange', 'hsv', 'ramp'])

/** 聚合节点内部严格允许使用的纯计算内建节点分类集合（全类别均无外部着色器依赖）。 */
const PURE_AGGREGATE_CATEGORIES: ReadonlySet<string> = new Set([
  'space-vector',
  'space-construct',
  'math-arithmetic',
  'math-interp',
  'math-exp',
  'math-trig',
  'math-round',
  'math-logic',
  'math-cast',
  'math-bitwise',
  'math-pack',
  'surface-noise',
  'surface-color',
])

/** 聚合节点内部严格允许使用的零散纯计算内建节点白名单（常量、仿射变换矩阵、纯数学法线/三平面混合）。 */
const PURE_AGGREGATE_EXTRA_KINDS: ReadonlySet<string> = new Set([
  'value',
  'wgsl.value',
  'transform',
  'transformMatrix',
  'normalBlend',
  'triplanarBlend',
])

/** 全量预计算的聚合节点允许内建节点集合（严禁 UV/时间/Uniform/几何/Attribute/Varying/相机/空间矩阵/贴图/偏导/视差/材质/着色器输出）。 */
export const ALLOWED_AGGREGATE_BUILTIN_KINDS: ReadonlySet<Kind> = (() => {
  const set = new Set<Kind>(PURE_AGGREGATE_EXTRA_KINDS)
  for (const cat of NODE_CATEGORIES) {
    if (PURE_AGGREGATE_CATEGORIES.has(cat.id)) {
      for (const k of cat.kinds) set.add(k)
    }
  }
  return set
})()

/** 判断给定内建节点 `kind` 是否属于无外部着色器依赖的纯运算节点，可安全放入聚合节点子图。 */
export function isBuiltinAllowedInAggregate(kind: Kind): boolean {
  return ALLOWED_AGGREGATE_BUILTIN_KINDS.has(kind)
}

/** 查询节点所属权威子分类名称（未命中时回退至原始 `fallback`）。 */
export function canonicalNodeGroup(kind: string, fallback: string): string {
  return CATEGORY_BY_KIND.get(kind)?.name ?? fallback
}

/** 查询节点所属子分类规格。 */
export function nodeCategoryOf(kind: string): NodeCategorySpec | undefined {
  return CATEGORY_BY_KIND.get(kind)
}

/** 查询节点所属顶层功能领域标识。 */
export function nodeDomainOf(kind: string): NodeDomainId {
  return CATEGORY_BY_KIND.get(kind)?.domain ?? 'math'
}

/** 判断节点是否为星河宏观视图中的输入源锚点星（UV / 时间 / 数值 / Uniform）。 */
export function isInputAnchorKind(kind: string): boolean {
  return INPUT_ANCHOR_KINDS.has(kind)
}

/** 判断节点是否为管线输出终点锚点星。 */
export function isOutputAnchorKind(kind: string): boolean {
  return OUTPUT_ANCHOR_KINDS.has(kind)
}

/** 判断节点是否为 2D/3D 程序噪声生成节点。 */
export function isNoiseKind(kind: string): boolean {
  return NOISE_KINDS.has(kind)
}

/** 判断节点是否为支持二维/三维空间下拉切换的矩阵变换节点（`transform` / `transformMatrix`）。 */
export function isMatrixTransformKind(kind: string): boolean {
  return MATRIX_TRANSFORM_KINDS.has(kind)
}

/** 判断节点是否需要更宽的 `212px` 画布卡片宽度以容纳较长参数标签。 */
export function isWideCardKind(kind: string): boolean {
  if (WIDE_CARD_EXTRA_KINDS.has(kind)) return true
  const cat = CATEGORY_BY_KIND.get(kind)
  return cat ? WIDE_CARD_CATEGORIES.has(cat.id) : false
}
