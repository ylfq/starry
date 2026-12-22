/**
 * 内置着色器与自定义聚合节点案例库目录与查询入口。
 * 作为独立顶层模块位于 `graph` 之上、`gpu` 与 `editor` 之下，彻底避免渲染层与编辑层循环依赖。
 */

import type { Graph } from '../graph'
import { amberCase, glacierCase, indigoCase, pulseCase } from './ClassicCases'
import { auroraWarpCase, iridescentSilkCase, moltenCausticsCase, oceanCausticsCase } from './FluidCases'
import type { ShowcasePayload } from './GraphBuilder'
import {
  celadonJadeGraph,
  damascusSteelGraph,
  moltenObsidianGraph,
} from './MaterialCases'
import {
  chromaticVortexCase,
  cyberKaleidoscopeCase,
  plasmaReactorCase,
  quantumRipplesCase,
} from './OpticalCases'

export type { ShowcasePayload }

/** 案例库筛选分类标识。 */
export type ShowcaseCategoryId = 'all' | 'pbr' | 'dynamic' | 'fluid' | 'optical' | 'aggregate'

/** 案例封面可选渲染几何体模式（与 `PreviewMode` 严格对齐，保持顶层无循环依赖）。 */
export type ShowcaseCoverMode = 'plane' | 'sphere' | 'crystal' | 'box' | 'torus' | 'cloth'

/** 单个案例可选的默认封面 3D 视角覆盖参数。 */
export interface ShowcaseCoverPose {
  readonly yaw?: number
  readonly pitch?: number
  readonly zoom?: number
}

/** 案例分类页签元信息。 */
export interface ShowcaseCategory {
  id: ShowcaseCategoryId
  label: string
  en: string
}

/** 案例库顶部筛选栏分类定义列表。 */
export const showcaseCategories: readonly ShowcaseCategory[] = [
  { id: 'all', label: '全部案例', en: 'ALL' },
  { id: 'pbr', label: 'PBR 物理材质', en: 'PBR MATERIALS' },
  { id: 'aggregate', label: '自定义节点模板', en: 'CUSTOM NODES' },
  { id: 'dynamic', label: '动态特效', en: 'ANIMATED' },
  { id: 'fluid', label: '流体与噪声', en: 'FLUID & NOISE' },
  { id: 'optical', label: '极坐标与光影', en: 'POLAR & OPTICS' },
] as const

/** 单个着色器案例的完整描述与文档工厂。 */
export interface ShowcaseCase {
  readonly id: ShowcaseId
  readonly code: string
  readonly title: string
  readonly en: string
  readonly category: Exclude<ShowcaseCategoryId, 'all' | 'dynamic'>
  readonly animated: boolean
  /** 案例库卡片默认展示的封面渲染几何体（用户亦可在界面自由切换）。 */
  readonly coverMode: ShowcaseCoverMode
  /** 可选：自定义该案例默认封面 3D 镜头姿态（未指定时按 `coverMode` 选用预设英雄角度）。 */
  readonly coverPose?: ShowcaseCoverPose
  readonly tint: string
  readonly description: string
  readonly tags: readonly string[]
  readonly build: () => ShowcasePayload
}

const wrapGraph = (fn: () => Graph) => (): ShowcasePayload => ({ graph: fn() })

/** 全部 15 个内置着色器与聚合节点案例元数据注册表。 */
const showcaseDefinitions = [
  {
    id: 'molten-obsidian',
    code: 'PBR—001',
    title: '熔脉黑曜玄武岩',
    en: 'Molten Obsidian Rock',
    category: 'pbr',
    animated: true,
    coverMode: 'sphere',
    tint: '#ff7a45',
    description: '标准 PBR 玄武岩材质与 Phong 高光熔晶材质经裂隙遮罩实时混合，输出至四路 MRT 并驱动三维顶点法线置换。',
    tags: ['双材质混合', 'MRT 四目标', '顶点置换'],
    build: wrapGraph(moltenObsidianGraph),
  },
  {
    id: 'damascus-steel',
    code: 'PBR—002',
    title: '锻造大马士革钢',
    en: 'Damascus Forged Steel',
    category: 'pbr',
    animated: false,
    coverMode: 'box',
    tint: '#94b8d7',
    description:
      '三维局部坐标驱动单纯形与柏林叠频折叠锻纹，各向异性亮钢（Physical）与酸洗暗铁（Standard）双材质节点按蚀刻遮罩混编，连入常规单目标「材质输出」。',
    tags: ['Physical+Standard', '三维折叠锻纹', '各向异性'],
    build: wrapGraph(damascusSteelGraph),
  },
  {
    id: 'celadon-jade',
    code: 'PBR—003',
    title: '冰翠羊脂清漆玉',
    en: 'Celadon Clearcoat Jade',
    category: 'pbr',
    animated: false,
    coverMode: 'crystal',
    tint: '#6ee7b7',
    description: '局部三维单纯形云絮调制玉色与透射深度，配合极低粗糙清漆釉面与球面菲涅尔温润边缘光，直出常规单目标「材质输出」。',
    tags: ['Physical 透射', '清漆釉面', '常规材质输出'],
    build: wrapGraph(celadonJadeGraph),
  },
  {
    id: 'aurora-warp',
    code: 'FX—001',
    title: '极光域扭曲',
    en: 'Aurora Domain Warp',
    category: 'fluid',
    animated: true,
    coverMode: 'plane',
    tint: '#6ef5d2',
    description: '将双层 3D 单纯形域扭曲与 3D 柏林极光场封装为纯运算自定义节点，由外层着色器传入 UV 与时间驱动。',
    tags: ['自定义节点', '域扭曲', '3D Simplex'],
    build: auroraWarpCase,
  },
  {
    id: 'chromatic-vortex',
    code: 'FX—002',
    title: '星云漩涡',
    en: 'Chromatic Vortex',
    category: 'optical',
    animated: true,
    coverMode: 'plane',
    tint: '#ffbe6b',
    description: '无缝极坐标对数旋臂与吸积盘纯运算封装为自定义节点，可复用至任意三维曲面着色器。',
    tags: ['自定义节点', '极坐标', '吸积盘'],
    build: chromaticVortexCase,
  },
  {
    id: 'molten-caustics',
    code: 'FX—003',
    title: '熔岩裂晶',
    en: 'Molten Magma Crystal',
    category: 'fluid',
    animated: true,
    coverMode: 'crystal',
    tint: '#ff6e3b',
    description:
      '纯三维局部坐标构建双尺度黑曜石解理裂隙与上升 3D 热对流熔浆，外层结合清漆物理材质、RNM 双层法线与菲涅尔内炽余辉。',
    tags: ['3D 坐标', '清漆物理', 'RNM 法线'],
    build: moltenCausticsCase,
  },
  {
    id: 'iridescent-silk',
    code: 'FX—004',
    title: '虹彩液态膜',
    en: 'Iridescent Liquid Silk',
    category: 'fluid',
    animated: true,
    coverMode: 'cloth',
    tint: '#c084fc',
    description: '三层 3D 噪声级联扭曲与解析余弦 RGB 薄膜干涉封装为自定义节点，输出液态珍珠虹彩光谱。',
    tags: ['自定义节点', '余弦光谱', '薄膜干涉'],
    build: iridescentSilkCase,
  },
  {
    id: 'cyber-kaleidoscope',
    code: 'FX—005',
    title: '霓虹万花筒',
    en: 'Neon Kaleidoscope',
    category: 'optical',
    animated: true,
    coverMode: 'plane',
    tint: '#f472b6',
    description: '八重无缝极坐标镜像折叠与径向谐波共振自定义节点，驱动基础着色器折射赛博激光曼陀罗。',
    tags: ['自定义节点', '八重对称', '激光共振'],
    build: cyberKaleidoscopeCase,
  },
  {
    id: 'quantum-ripples',
    code: 'FX—006',
    title: '量子干涉波',
    en: 'Quantum Wave Interference',
    category: 'optical',
    animated: true,
    coverMode: 'plane',
    tint: '#67e8f9',
    description: '双轨道相干波源干涉运算封装为可复用自定义节点，实时叠加高对比度干涉条纹与发光波核。',
    tags: ['自定义节点', '双波源干涉', '利萨如轨道'],
    build: quantumRipplesCase,
  },
  {
    id: 'ocean-caustics',
    code: 'FX—007',
    title: '深海焦散光网',
    en: 'Oceanic Caustics',
    category: 'fluid',
    animated: true,
    coverMode: 'cloth',
    tint: '#38bdf8',
    description: '双层反向漂移 3D Voronoi 焦散运算自定义节点，在交汇处触发水底折射聚焦耀斑。',
    tags: ['自定义节点', '双层焦散', '3D Voronoi'],
    build: oceanCausticsCase,
  },
  {
    id: 'plasma-reactor',
    code: 'FX—008',
    title: '等离子反应堆',
    en: 'Plasma Energy Core',
    category: 'optical',
    animated: true,
    coverMode: 'plane',
    tint: '#60a5fa',
    description: '三维电弧噪声约束环与心率脉动核封装为纯运算自定义节点，可随时双击进入编辑内部算法。',
    tags: ['自定义节点', '电弧日冕', '谐波冲击'],
    build: plasmaReactorCase,
  },
  {
    id: 'amber',
    code: 'NODE—001',
    title: '琥珀单纯形',
    en: 'Amber Simplex',
    category: 'aggregate',
    animated: false,
    coverMode: 'sphere',
    tint: '#d5a76b',
    description: '基础自定义节点模板：以三维几何坐标采样 3D 单纯形噪声与琥珀色带，双输出颜色与高度无缝驱动 3D PBR 材质。',
    tags: ['3D 坐标', '3D Simplex', '3D PBR'],
    build: amberCase,
  },
  {
    id: 'glacier',
    code: 'NODE—002',
    title: '冰川晶胞',
    en: 'Glacial Cells',
    category: 'aggregate',
    animated: false,
    coverMode: 'crystal',
    tint: '#9acbbb',
    description: '基于三维几何坐标与 3D Voronoi F1 封装冰晶自定义节点，无缝包裹晶体切面并输出冰川冷色与粗糙度高度场。',
    tags: ['3D 坐标', '3D Voronoi F1', '3D PBR'],
    build: glacierCase,
  },
  {
    id: 'indigo',
    code: 'NODE—003',
    title: '靛蓝晶脉',
    en: 'Indigo Veins',
    category: 'aggregate',
    animated: false,
    coverMode: 'plane',
    tint: '#a9a7d4',
    description: '提取 Voronoi F2 − F1 差值封装为晶格脉络自定义节点，在 2D UV 平面直出带法线浮雕的矿物切片质感。',
    tags: ['自定义节点', 'F2−F1 边缘', '2D UV'],
    build: indigoCase,
  },
  {
    id: 'pulse',
    code: 'NODE—004',
    title: '流光柏林',
    en: 'Neon Perlin',
    category: 'aggregate',
    animated: true,
    coverMode: 'torus',
    tint: '#f6919f',
    description: '动态自定义节点入门模板：外部时间与三维几何坐标驱动 3D 柏林噪声无缝流转于环结曲面。',
    tags: ['3D 坐标', '3D Perlin', '动态自定义节点'],
    build: pulseCase,
  },
] as const

/** 合法的内置案例唯一标识联合类型。 */
export type ShowcaseId = (typeof showcaseDefinitions)[number]['id']

/** 全部内置着色器案例的只读列表。 */
export const showcaseCases: readonly ShowcaseCase[] = showcaseDefinitions

/** 类型守卫：判断未知值是否为已注册的内置案例 ID。 */
export function isShowcaseId(value: unknown): value is ShowcaseId {
  return typeof value === 'string' && showcaseCases.some(c => c.id === value)
}

/** 按案例 ID 获取对应元数据；不存在时抛出异常。 */
export function showcaseInfo(id: ShowcaseId): ShowcaseCase {
  const item = showcaseCases.find(c => c.id === id)
  if (!item) throw new Error('未知的着色器案例')
  return item
}

/** 按案例 ID 构造一份完整的案例载荷（包含主着色器图与附带自定义聚合节点定义）。 */
export function showcaseDocument(id: ShowcaseId): ShowcasePayload {
  return showcaseInfo(id).build()
}

/** 按案例 ID 获取主着色器节点图实例（兼容仅需主图的轻量统计场景）。 */
export function showcaseGraph(id: ShowcaseId): Graph {
  return showcaseDocument(id).graph
}
