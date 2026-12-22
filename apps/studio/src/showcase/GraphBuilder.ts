/**
 * 着色器案例节点图网格构图器与聚合着色器组装工厂。
 * 统一采用宽松的列步距（310px）与泳道行步距（220px），保证案例画布与聚合子图整洁无重叠。
 */

import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  AGGREGATE_OUTPUT_NODE_ID,
  aggregateKindOf,
  makeNode,
  withScopedAggregates,
  type AggregateNodeDef,
  type AggregatePortDef,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
  type Params,
} from '../graph'
import type { MathType } from '../math'

/** 案例画布网格列间距（像素，扣除最大卡片宽度 212px 后仍保留约 98px 连线通道）。 */
export const COL_STEP = 310
/** 案例画布网格泳道行间距（像素）。 */
export const ROW_STEP = 220

/** 单个内置案例构造产物：包含主着色器图以及随案例附带的自定义聚合节点定义列表。 */
export interface ShowcasePayload {
  readonly graph: Graph
  readonly aggregates?: readonly AggregateNodeDef[]
}

/** 构图器添加单个节点时的可选覆写项。 */
export interface BuilderNodeOptions {
  signature?: string
  params?: Params
  id?: string
  preview?: boolean
  previewShape?: 'plane' | 'sphere'
  x?: number
  y?: number
}

/** 案例节点图构造器：提供稳定节点 ID、整洁网格坐标和类型安全参数覆盖。 */
export class GraphBuilder {
  private readonly nodes: GNode[] = []
  private readonly edges: Edge[] = []
  private readonly counts = new Map<string, number>()

  /** 在指定网格 `(col, row)`（或显式像素坐标 `x, y`）处追加一个节点并返回其唯一标识。 */
  node(kind: Kind, col: number, row: number, options?: BuilderNodeOptions): string {
    const seq = (this.counts.get(kind) ?? 0) + 1
    this.counts.set(kind, seq)
    const id = options?.id ?? `${kind}-${seq}`
    const x = Math.round(options?.x ?? col * COL_STEP)
    const y = Math.round(options?.y ?? row * ROW_STEP)
    const base = makeNode(kind, x, y, options?.signature)
    this.nodes.push({
      ...base,
      id,
      params: { ...base.params, ...options?.params },
      ...(options?.preview !== undefined ? { preview: options.preview } : {}),
      ...(options?.previewShape !== undefined ? { previewShape: options.previewShape } : {}),
    })
    return id
  }

  /** 在自定义节点子图中追加一个绑定指定输入端口键的「自定义输入」选择器节点并返回其唯一 ID。 */
  aggInput(
    portKey: string,
    type: MathType,
    col: number,
    row: number,
    coords?: { x?: number; y?: number },
  ): string {
    const seq = (this.counts.get(AGGREGATE_INPUT_KIND) ?? 0) + 1
    this.counts.set(AGGREGATE_INPUT_KIND, seq)
    const id = `${AGGREGATE_INPUT_KIND}-${seq}`
    const x = Math.round(coords?.x ?? col * COL_STEP)
    const y = Math.round(coords?.y ?? row * ROW_STEP)
    this.nodes.push({
      id,
      kind: AGGREGATE_INPUT_KIND,
      ...(type !== 'scalar' ? { signature: type } : {}),
      x,
      y,
      params: { portKey },
    })
    return id
  }

  /** 在聚合节点子图中追加唯一的「聚合输出」锚点节点并返回其固定 ID。 */
  aggOutput(col: number, row: number, coords?: { x?: number; y?: number }): string {
    const x = Math.round(coords?.x ?? col * COL_STEP)
    const y = Math.round(coords?.y ?? row * ROW_STEP)
    this.nodes.push({
      id: AGGREGATE_OUTPUT_NODE_ID,
      kind: AGGREGATE_OUTPUT_KIND,
      x,
      y,
      params: {},
    })
    return AGGREGATE_OUTPUT_NODE_ID
  }

  /** 建立从上游节点输出到下游节点输入的单向连线（多输出节点通过 `output` 指定端口键）。 */
  link(from: string, to: string, input: string, output?: string): void {
    this.edges.push(output !== undefined ? { from, output, to, input } : { from, to, input })
  }

  /** 导出组装完成的节点图对象。 */
  build(): Graph {
    return { nodes: this.nodes, edges: this.edges }
  }
}

/** 构造「自定义聚合节点 + 3D 着色器」案例所需配置。 */
export interface AggregateShaderCaseOptions {
  /** 自定义聚合节点稳定 ID。 */
  id: string
  /** 自定义聚合节点中文名称。 */
  name: string
  /** 自定义聚合节点英文标识。 */
  en: string
  /** 聚合节点主题色。 */
  color: string
  /** 聚合节点功能简介。 */
  description: string
  /** 内部纯运算子图（须包含唯一 `aggregate-input` 与 `aggregate-output` 节点）。 */
  innerGraph: Graph
  /** 主坐标输入类型：`'uv'` 注入二维 UV 坐标，`'position'` 注入三维局部坐标（无缝包裹任意 3D 模型）。 */
  coordKind?: 'uv' | 'position'
  /** 是否接收时间相位输入 `time`；提供数值时同步设为外层 `time` 节点的 `speed` 参数。 */
  timeSpeed?: number
  /** 是否额外暴露标量 `height` 输出以驱动 PBR 粗糙度调制。 */
  hasHeightOutput?: boolean
  /** 外层着色材质模型：`'basic'` 用于自发光/特效着色器（关闭色调映射），`'standard'` 用于 3D PBR 材质。 */
  material?: 'basic' | 'standard'
  /** 当 `material === 'standard'` 时可选的 PBR 表面映射参数（粗糙度、金属度、微表面法线、自发光与顶点置换）。 */
  roughnessMap?: {
    scale: number
    offset: number
    metallic?: number
    normalStrength?: number
    normalScale?: number
    /** 可选：在 3D 坐标模式下额外叠加一层高频 3D 岩粒微观法线，经 `normalBlend`（RNM）与主法线混合。 */
    detailNormal?: { scale: number; seed: number; strength: number; weight: number }
    emissiveIntensity?: number
    displacementScale?: number
    displacementMidlevel?: number
    doubleSide?: boolean
  }
}

/** 将纯运算子图封装为可复用自定义聚合节点，并在外层构造整洁的着色器调用图。 */
export function buildAggregateShaderPayload(options: AggregateShaderCaseOptions): ShowcasePayload {
  const is3DCoord = options.coordKind === 'position'
  const inputs: AggregatePortDef[] = [
    is3DCoord
      ? {
          key: 'coord',
          label: '三维坐标',
          type: 'color',
          defaultValue: [0, 0, 0],
          previewSource: 'position',
          description: '输入三维局部空间采样坐标（默认接收模型顶点/片元位置，无缝包裹任意 3D 几何体）',
        }
      : {
          key: 'coord',
          label: '坐标',
          type: 'uv',
          defaultValue: [0.5, 0.5],
          previewSource: 'uv',
          description: '输入二维采样坐标（默认接收网格 UV 0，也可连入自定义变换后的坐标）',
        },
  ]
  if (options.timeSpeed !== undefined) {
    inputs.push({
      key: 'time',
      label: '时间',
      type: 'scalar',
      defaultValue: 0,
      previewSource: 'time',
      description: '驱动图案持续演化与动态流动的时间相位标量',
    })
  }

  const outputs: AggregatePortDef[] = [
    {
      key: 'color',
      label: '颜色',
      type: 'color',
      description: '自定义节点纯运算输出的线性 RGB 颜色结果',
    },
  ]
  if (options.hasHeightOutput) {
    outputs.push({
      key: 'height',
      label: '高度',
      type: 'scalar',
      description: '与表面图案对应的归一化标量高度场，可用于调制粗糙度或凹凸细节',
    })
  }

  const aggregate: AggregateNodeDef = {
    id: options.id,
    name: options.name,
    en: options.en,
    color: options.color,
    description: options.description,
    inputs,
    outputs,
    graph: options.innerGraph,
  }

  const outerGraph = withScopedAggregates([aggregate], () => {
    const outer = new GraphBuilder()
    const coordNode = is3DCoord ? outer.node('position', 0, 0) : outer.node('uv', 0, 0)
    const clock =
      options.timeSpeed !== undefined
        ? outer.node('time', 0, 1, { params: { speed: options.timeSpeed } })
        : null
    const aggNode = outer.node(aggregateKindOf(aggregate.id), 1.05, 0.15, {
      id: `${aggregate.id}-1`,
      preview: true,
    })

    if (is3DCoord) {
      outer.link(coordNode, aggNode, 'coord')
    } else {
      outer.link(coordNode, aggNode, 'coord', 'uv0')
    }
    if (clock) outer.link(clock, aggNode, 'time')

    if (options.material === 'standard') {
      const cfg = options.roughnessMap
      const rScale = cfg?.scale ?? -0.32
      const rOffset = cfg?.offset ?? 0.58
      const metallic = cfg?.metallic ?? 0.06
      const normalStrength = cfg?.normalStrength ?? 0
      const normalScale = cfg?.normalScale ?? 1
      const detailCfg = is3DCoord ? cfg?.detailNormal : undefined
      const emissiveIntensity = cfg?.emissiveIntensity ?? 0
      const displacementScale = cfg?.displacementScale ?? 0
      const displacementMidlevel = cfg?.displacementMidlevel ?? 0.5

      const roughNode = options.hasHeightOutput
        ? outer.node('wgsl.fma', 2.05, 0.85, { params: { b: rScale, c: rOffset } })
        : null
      const macroNormalNode =
        options.hasHeightOutput && normalStrength > 0
          ? outer.node('heightToNormal', 2.05, 1.75, { params: { strength: normalStrength } })
          : null

      let finalNormalNode = macroNormalNode
      if (macroNormalNode && detailCfg) {
        const detailScale = outer.node('product', 0.9, 2.55, {
          signature: 'color',
          params: { b: [detailCfg.scale, detailCfg.scale, detailCfg.scale] },
        })
        const detailNoise = outer.node('simplexNoise', 1.85, 2.55, {
          signature: 'color',
          params: { seed: detailCfg.seed },
        })
        const detailNormal = outer.node('heightToNormal', 2.75, 2.55, {
          params: { strength: detailCfg.strength },
        })
        const blendedNormal = outer.node('normalBlend', 3.45, 1.85, {
          params: { weight: detailCfg.weight },
        })
        outer.link(coordNode, detailScale, 'a')
        outer.link(detailScale, detailNoise, 'coord')
        outer.link(detailNoise, detailNormal, 'height')
        outer.link(macroNormalNode, blendedNormal, 'base')
        outer.link(detailNormal, blendedNormal, 'detail')
        finalNormalNode = blendedNormal
      }

      const stdCol = detailCfg ? 4.35 : 3.15
      const outCol = detailCfg ? 5.45 : 4.25
      const std = outer.node('standardMaterial', stdCol, 0.15, {
        params: {
          metallic,
          roughness: 0.36,
          ...(normalScale !== 1 ? { normalScale } : {}),
          ...(emissiveIntensity > 0 ? { emissiveIntensity } : {}),
        },
      })
      const matOut = outer.node('materialOutput', outCol, 0.15, {
        params: {
          ...(cfg?.doubleSide ? { side: 'double' } : {}),
          ...(displacementScale !== 0 ? { displacementScale, displacementMidlevel } : {}),
        },
      })
      outer.link(aggNode, std, 'baseColor', 'color')
      if (emissiveIntensity > 0) {
        outer.link(aggNode, std, 'emissive', 'color')
      }
      if (roughNode) {
        outer.link(aggNode, roughNode, 'a', 'height')
        outer.link(roughNode, std, 'roughness')
      }
      if (macroNormalNode && finalNormalNode) {
        outer.link(aggNode, macroNormalNode, 'height', 'height')
        outer.link(finalNormalNode, std, 'normal')
      }
      outer.link(std, matOut, 'color')
      if (options.hasHeightOutput && displacementScale !== 0) {
        outer.link(aggNode, matOut, 'displacement', 'height')
      }
    } else {
      const basic = outer.node('basicMaterial', 2.15, 0.15)
      const matOut = outer.node('materialOutput', 3.2, 0.15, {
        params: { toneMapped: false },
      })
      outer.link(aggNode, basic, 'baseColor', 'color')
      outer.link(basic, matOut, 'color')
    }

    return outer.build()
  })

  return { graph: outerGraph, aggregates: [aggregate] }
}
