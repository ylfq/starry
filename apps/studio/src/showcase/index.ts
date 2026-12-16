/**
 * 内置着色器与三维 PBR 材质案例库目录与查询入口。
 * 作为独立顶层模块位于 `graph` 之上、`gpu` 与 `editor` 之下，彻底避免渲染层与编辑层循环依赖。
 */

import { defaultGraph, type Graph } from '../graph'
import { glacierGraph, indigoGraph, pulseGraph } from './ClassicCases'
import { auroraWarpGraph, iridescentSilkGraph, moltenCausticsGraph, oceanCausticsGraph } from './FluidCases'
import {
  celadonJadeGraph,
  damascusSteelGraph,
  iridescentCarbonGraph,
  moltenObsidianGraph,
  sapphireJadeDissolveGraph,
} from './MaterialCases'
import {
  chromaticVortexGraph,
  cyberKaleidoscopeGraph,
  plasmaReactorGraph,
  quantumRipplesGraph,
} from './OpticalCases'

/** 案例库筛选分类标识。 */
export type ShowcaseCategoryId = 'all' | 'pbr' | 'dynamic' | 'fluid' | 'optical' | 'classic'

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
  { id: 'dynamic', label: '动态特效', en: 'ANIMATED' },
  { id: 'fluid', label: '流体与噪声', en: 'FLUID & NOISE' },
  { id: 'optical', label: '极坐标与光影', en: 'POLAR & OPTICS' },
  { id: 'classic', label: '经典纹理', en: 'CLASSIC' },
] as const

/** 单个着色器案例的完整描述与节点图工厂。 */
export interface ShowcaseCase {
  readonly id: ShowcaseId
  readonly code: string
  readonly title: string
  readonly en: string
  readonly category: Exclude<ShowcaseCategoryId, 'all' | 'dynamic'>
  readonly animated: boolean
  readonly tint: string
  readonly description: string
  readonly tags: readonly string[]
  readonly build: () => Graph
}

/** 全部 17 个内置着色器与三维物理材质案例元数据注册表。 */
const showcaseDefinitions = [
  {
    id: 'molten-obsidian',
    code: 'PBR—001',
    title: '熔脉黑曜玄武岩',
    en: 'Molten Obsidian Rock',
    category: 'pbr',
    animated: true,
    tint: '#ff7a45',
    description: '标准 PBR 玄武岩材质与 Phong 高光熔晶材质经裂隙遮罩实时混合，输出至四路 MRT 并驱动三维顶点法线置换。',
    tags: ['双材质混合', 'MRT 四目标', '顶点置换'],
    build: moltenObsidianGraph,
  },
  {
    id: 'damascus-steel',
    code: 'PBR—002',
    title: '锻造大马士革钢',
    en: 'Damascus Forged Steel',
    category: 'pbr',
    animated: false,
    tint: '#94b8d7',
    description: '各向异性抛光亮钢（Physical）与酸洗哑光暗铁（Standard）两个独立材质节点按折叠锻纹遮罩混编，连入常规单目标「材质输出」。',
    tags: ['Physical+Standard', '各向异性', '常规材质输出'],
    build: damascusSteelGraph,
  },
  {
    id: 'celadon-jade',
    code: 'PBR—003',
    title: '冰翠羊脂清漆玉',
    en: 'Celadon Clearcoat Jade',
    category: 'pbr',
    animated: false,
    tint: '#6ee7b7',
    description: '局部三维单纯形云絮调制玉色与透射深度，配合极低粗糙清漆釉面与球面菲涅尔温润边缘光，直出常规单目标「材质输出」。',
    tags: ['Physical 透射', '清漆釉面', '常规材质输出'],
    build: celadonJadeGraph,
  },
  {
    id: 'sapphire-jade-dissolve',
    code: 'PBR—005',
    title: '蓝宝冰翠晶化消融',
    en: 'Sapphire & Jade Dissolve',
    category: 'pbr',
    animated: true,
    tint: '#4fa8ff',
    description: '高折射色散的晶莹皇家刚玉蓝宝石（IOR 1.77 + 三波长火彩）与温润冰翠羊脂清漆玉，经三维域扭曲噪声与时间相变动画实时消融交替，并在交界前沿激发出冰晶辉光边。',
    tags: ['蓝宝石色散', '时间噪声消融', '双宝石相变'],
    build: sapphireJadeDissolveGraph,
  },
  {
    id: 'iridescent-carbon',
    code: 'PBR—004',
    title: '虹彩碳纤维编织',
    en: 'Iridescent Carbon Weave',
    category: 'pbr',
    animated: false,
    tint: '#a78bfa',
    description: '同一碳纤贴图同步驱动写实虹彩物理材质（Target 0）与卡通色阶材质（MRT 1），可在 MRT 2×2 四宫格同屏对比双着色流。',
    tags: ['写实+卡通双MRT', '薄膜虹彩', '高度转法线'],
    build: iridescentCarbonGraph,
  },
  {
    id: 'aurora-warp',
    code: 'FX—001',
    title: '极光域扭曲',
    en: 'Aurora Domain Warp',
    category: 'fluid',
    animated: true,
    tint: '#6ef5d2',
    description: '双层 3D 单纯形噪声实时扭曲三维柏林场，形成翡翠青与电光紫交织流动的脊状极光帷幕。',
    tags: ['3D Simplex', '域扭曲', '脊状极光'],
    build: auroraWarpGraph,
  },
  {
    id: 'chromatic-vortex',
    code: 'FX—002',
    title: '星云漩涡',
    en: 'Chromatic Vortex',
    category: 'optical',
    animated: true,
    tint: '#ffbe6b',
    description: '无缝极坐标对数旋臂与 3D 湍流云气绕事件视界旋转，中心环绕炽热吸积光环。',
    tags: ['极坐标', '吸积盘', '3D 湍流'],
    build: chromaticVortexGraph,
  },
  {
    id: 'molten-caustics',
    code: 'FX—003',
    title: '熔岩裂晶',
    en: 'Molten Magma Veins',
    category: 'fluid',
    animated: true,
    tint: '#ff6e3b',
    description: '3D 单纯形扰动三维 Voronoi 晶格，F2 − F1 裂隙随晶胞相位持续脉动出炽热熔浆。',
    tags: ['3D Voronoi', 'F2−F1 裂隙', '脉动热源'],
    build: moltenCausticsGraph,
  },
  {
    id: 'iridescent-silk',
    code: 'FX—004',
    title: '虹彩液态膜',
    en: 'Iridescent Liquid Silk',
    category: 'fluid',
    animated: true,
    tint: '#c084fc',
    description: '三层 3D 噪声级联扭曲光程差，配合解析余弦 RGB 薄膜干涉生成液态珍珠虹彩光泽。',
    tags: ['余弦光谱', '薄膜干涉', '液态金属'],
    build: iridescentSilkGraph,
  },
  {
    id: 'cyber-kaleidoscope',
    code: 'FX—005',
    title: '霓虹万花筒',
    en: 'Neon Kaleidoscope',
    category: 'optical',
    animated: true,
    tint: '#f472b6',
    description: '八重无缝极坐标镜像折叠与径向谐波共振，折射出锐利流动的赛博激光曼陀罗。',
    tags: ['八重对称', '激光共振', '全彩光谱'],
    build: cyberKaleidoscopeGraph,
  },
  {
    id: 'quantum-ripples',
    code: 'FX—006',
    title: '量子干涉波',
    en: 'Quantum Wave Interference',
    category: 'optical',
    animated: true,
    tint: '#67e8f9',
    description: '双轨道相干波源沿椭圆与利萨如轨迹环行，实时叠加出高对比度干涉条纹与发光波核。',
    tags: ['双波源干涉', '利萨如轨道', '莫尔条纹'],
    build: quantumRipplesGraph,
  },
  {
    id: 'ocean-caustics',
    code: 'FX—007',
    title: '深海焦散光网',
    en: 'Oceanic Caustics',
    category: 'fluid',
    animated: true,
    tint: '#38bdf8',
    description: '两层反向漂移的 3D Voronoi 焦散光丝在交汇处触发聚焦耀斑，还原日光穿透海面的水底光网。',
    tags: ['双层焦散', '3D Voronoi', '水下光学'],
    build: oceanCausticsGraph,
  },
  {
    id: 'plasma-reactor',
    code: 'FX—008',
    title: '等离子反应堆',
    en: 'Plasma Energy Core',
    category: 'optical',
    animated: true,
    tint: '#60a5fa',
    description: '三维电弧噪声扰动高能约束日冕环，搭配心率脉动反应核与向外扩散的谐波冲击场。',
    tags: ['电弧日冕', '脉冲核心', '谐波冲击'],
    build: plasmaReactorGraph,
  },
  {
    id: 'pulse',
    code: 'MAT—004',
    title: '流光柏林',
    en: 'Neon Perlin',
    category: 'classic',
    animated: true,
    tint: '#f6919f',
    description: '时间节点驱动变换矩阵平移采样柏林噪声，入门级连续流光纹理图结构。',
    tags: ['入门动态', '2D Perlin', 'TRS 变换'],
    build: pulseGraph,
  },
  {
    id: 'amber',
    code: 'MAT—001',
    title: '琥珀单纯形',
    en: 'Amber Simplex',
    category: 'classic',
    animated: false,
    tint: '#d5a76b',
    description: '经典的 UV 缩放变换与单纯形噪声组合，经暖金琥珀色带映射生成有机大理石质感。',
    tags: ['基础模板', '2D Simplex', '琥珀色带'],
    build: defaultGraph,
  },
  {
    id: 'glacier',
    code: 'MAT—002',
    title: '冰川晶胞',
    en: 'Glacial Cells',
    category: 'classic',
    animated: false,
    tint: '#9acbbb',
    description: '基于细胞噪声最近距离 F1 构建冰晶细胞质感，适合作为冰面或生物表皮基底。',
    tags: ['基础模板', 'Voronoi F1', '冰川冷色'],
    build: glacierGraph,
  },
  {
    id: 'indigo',
    code: 'MAT—003',
    title: '靛蓝晶脉',
    en: 'Indigo Veins',
    category: 'classic',
    animated: false,
    tint: '#a9a7d4',
    description: '提取细胞噪声 F2 与 F1 差值勾勒锐利晶格脉络，呈现矿物切片般的几何纹理。',
    tags: ['基础模板', 'F2−F1 边缘', '晶格脉络'],
    build: indigoGraph,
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

/** 按案例 ID 构造一份全新的节点图实例。 */
export function showcaseGraph(id: ShowcaseId): Graph {
  return showcaseInfo(id).build()
}
