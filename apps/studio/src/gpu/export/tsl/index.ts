/**
 * 原生 Three.js WebGPU / TSL 材质与多渲染目标（MRT）代码生成器统一出口。
 * 支持单材质原生节点材质快路径、可组合多材质混编/MRT 路径与独立纯运算自定义节点模块导出。
 */

import {
  AGGREGATE_OUTPUT_KIND,
  ancestors,
  createCompileSession,
  indexResolvedGraph,
  isMaterialShaderKind,
  isOutputKind,
  withAggregateInterface,
  withScopedAggregates,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type MaterialDefinitions,
} from '../../../graph'
import { downloadTextFile, sanitizeFileStem } from '../../../utils/download'
import { DEFAULT_TONE_MAPPING, toneMappingLabel, type ToneMappingMode } from '../../types'
import { createTslPrintContext, formatFloat, sanitizeCommentLine } from './TslCodePrinter'
import {
  emitComposableMaterialAssignments,
  emitNativePbrAssignments,
  emitStandaloneAggregateModule,
} from './TslMaterialEmitters'
import {
  buildBumpHelperLines,
  buildExportedShadeHelperLines,
  buildFineDerivHelperLines,
} from './TslShadeTemplates'
import { appendVertexStageCode } from './TslVertexEmitter'

/** 将整张已求解节点图编译为自包含的 Three.js `three/tsl` + `three/webgpu` TypeScript 源码字符串。 */
export function generateTslModuleCode(
  resolvedGraph: Graph,
  targetId?: string,
  projectName = 'StarryMaterial',
  defaultEnvIntensity = 1,
  materialDefs?: MaterialDefinitions,
  aggregates?: readonly AggregateNodeDef[],
  activeAggregate?: AggregateNodeDef | null,
  previewToneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING,
): string {
  return withScopedAggregates(aggregates, () => {
    const run = () =>
      generateTslModuleCodeInner(
        resolvedGraph,
        targetId,
        projectName,
        defaultEnvIntensity,
        materialDefs,
        activeAggregate,
        previewToneMapping,
      )
    return activeAggregate ? withAggregateInterface(activeAggregate, run) : run()
  })
}

function generateTslModuleCodeInner(
  resolvedGraph: Graph,
  targetId?: string,
  projectName = 'StarryMaterial',
  defaultEnvIntensity = 1,
  materialDefs?: MaterialDefinitions,
  activeAggregate?: AggregateNodeDef | null,
  previewToneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING,
): string {
  const index = indexResolvedGraph(resolvedGraph)
  const requestedTarget = targetId ? index.nodes.get(targetId) : undefined
  const target: GNode | undefined =
    activeAggregate
      ? resolvedGraph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND)
      : ((requestedTarget && isOutputKind(requestedTarget.kind) ? requestedTarget : undefined) ??
          resolvedGraph.nodes.find(n => n.kind === 'mrtOutput') ??
          resolvedGraph.nodes.find(n => n.kind === 'materialOutput') ??
          resolvedGraph.nodes.find(n => isOutputKind(n.kind)))
  const vertexTarget = activeAggregate ? undefined : resolvedGraph.nodes.find(n => n.kind === 'vertexOutput')

  if (!target) {
    throw new Error('节点图缺少有效的输出节点')
  }

  // 检测是否满足「单材质直出原生 MeshStandardNodeMaterial / MeshPhysicalNodeMaterial」快路径
  const colorEdge = index.incoming.get(target.id)?.get('color')
  const directMatNode = colorEdge ? index.nodes.get(colorEdge.from) : undefined
  const matAncestors = ancestors(index, target.id).filter(id => isMaterialShaderKind(index.nodes.get(id)?.kind))
  const vIncoming = vertexTarget ? index.incoming.get(vertexTarget.id) : undefined
  const vNormalMode = String(vertexTarget?.params.normalMode ?? 'smooth')
  const hasClipForGate = Boolean(vIncoming?.has('clipPosition'))
  const hasFragDispForGate =
    !hasClipForGate &&
    isOutputKind(target.kind) &&
    Boolean(index.incoming.get(target.id)?.has('displacement'))
  const hasVertexNormalOverride = Boolean((hasClipForGate || hasFragDispForGate) && vNormalMode !== 'keep')
  const directMatHasFragNormal = Boolean(
    directMatNode &&
      (index.incoming.get(directMatNode.id)?.has('normal') || index.incoming.get(directMatNode.id)?.has('height')),
  )
  const useNativePbrFastPath =
    target.kind === 'materialOutput' &&
    target.params.toneMapped !== false &&
    directMatNode !== undefined &&
    (directMatNode.kind === 'standardMaterial' || directMatNode.kind === 'physicalMaterial') &&
    matAncestors.length === 1 &&
    matAncestors[0] === directMatNode.id &&
    !(hasVertexNormalOverride && directMatHasFragNormal)

  const ctx = createTslPrintContext(materialDefs, useNativePbrFastPath)

  if (activeAggregate && target.kind === AGGREGATE_OUTPUT_KIND) {
    return emitStandaloneAggregateModule(ctx, index, target, activeAggregate)
  }

  const materialAssignments: string[] = []
  if (isOutputKind(target.kind)) {
    const isMrt = target.kind === 'mrtOutput'
    const alphaMode = String(target.params.alphaMode ?? 'opaque')
    const side = String(target.params.side ?? 'front')
    const toneMapped = target.params.toneMapped !== false
    const wireframe = Boolean(target.params.wireframe)

    const frag = ctx.createStagePrinter('fragment')
    const fragSession = createCompileSession(index, frag.ops, 'uv()', 'uniforms.seconds')
    const inputs = fragSession.createNodeInputs(target.id)!

    const hasColor = inputs.connected('color')
    const rawColorExpr = hasColor ? inputs.color('color', 'vec3(0.0)') : 'vec3(0.0)'
    const assignLines: string[] = []

    if (useNativePbrFastPath && ctx.nativeCapture.spec !== null) {
      emitNativePbrAssignments(
        ctx,
        ctx.nativeCapture.spec,
        directMatNode,
        inputs,
        { side, wireframe, alphaMode, defaultEnvIntensity },
        assignLines,
      )
    } else {
      emitComposableMaterialAssignments(
        ctx,
        inputs,
        { isMrt, side, wireframe, toneMapped, alphaMode },
        hasColor,
        rawColorExpr,
        assignLines,
      )
    }

    materialAssignments.push(...frag.statements)
    appendVertexStageCode(ctx, index, vertexTarget, target, materialAssignments, assignLines)
    materialAssignments.push(...assignLines)
  }

  let shadeHelperLines: string[] = []
  if (ctx.flags.used) {
    shadeHelperLines = buildExportedShadeHelperLines(ctx.flags, ctx.tslImports, ctx.webgpuImports)
  } else {
    const derivLines = buildFineDerivHelperLines(ctx.flags, ctx.tslImports, ctx.webgpuImports)
    if (ctx.needsBumpHelperOnly) {
      shadeHelperLines = [...derivLines, ...buildBumpHelperLines()]
    } else if (derivLines.length > 0) {
      shadeHelperLines = derivLines
    }
  }

  const tsTextureType = (kind: string): string => {
    switch (kind) {
      case 'textureCube':
        ctx.webgpuImports.add('type CubeTexture')
        return 'CubeTexture'
      case 'texture3d':
        ctx.webgpuImports.add('type Data3DTexture')
        return 'Data3DTexture'
      case 'texture2dArray':
        ctx.webgpuImports.add('type DataArrayTexture')
        return 'DataArrayTexture'
      default:
        ctx.webgpuImports.add('type Texture')
        return 'Texture'
    }
  }

  for (const kind of ctx.textureParams.values()) {
    tsTextureType(kind)
  }
  if (ctx.acceptsEnvMapOption) {
    ctx.webgpuImports.add('type Texture')
  }

  const sortedTsl = [...ctx.tslImports].sort()
  const sortedWebgpu = [...ctx.webgpuImports].sort()
  const lines: string[] = [
    `/**`,
    ` * 由繁星（Starry Studio）自动导出的原生 Three.js WebGPU TSL / MRT 材质模块`,
    ` * 项目名称：${sanitizeCommentLine(projectName)}`,
    ` * 预览时使用的色调映射为 ${toneMappingLabel(previewToneMapping)}（色调映射由外部渲染器控制，本模块不包含它）`,
    ` */`,
    ``,
    `import { ${sortedTsl.join(', ')} } from 'three/tsl'`,
    `import { ${sortedWebgpu.join(', ')} } from 'three/webgpu'`,
    ``,
  ]

  if (ctx.helperDecls.length > 0) lines.push(...ctx.helperDecls, ``)
  if (ctx.opDecls.length > 0) lines.push(...ctx.opDecls, ``)
  if (shadeHelperLines.length > 0) lines.push(...shadeHelperLines, ``)

  const optionFields: string[] = []
  if (ctx.textureParams.size > 0) {
    const texFields = [...ctx.textureParams.entries()]
      .map(([k, kind]) => `${k}?: ${tsTextureType(kind)}`)
      .join('; ')
    optionFields.push(`textures?: { ${texFields} }`)
  }
  if (ctx.acceptsEnvMapOption) {
    optionFields.push(`envMap?: Texture`, `envMapIntensity?: number`)
  }
  const paramSig = optionFields.length > 0 ? `options: { ${optionFields.join('; ')} } = {}` : ''

  lines.push(`/** 创建材质实例及其关联的可实时更新 Uniform 句柄。 */`)
  lines.push(`export function createStarryMaterial(${paramSig}) {`)
  if (ctx.textureParams.size > 0) {
    lines.push(`  const textures = options.textures ?? {}`)
  }
  lines.push(`  const uniforms = {`)
  lines.push(`    seconds: uniform(0),`)
  if (ctx.flags.used) {
    const defaultSceneEnv = Number.isFinite(defaultEnvIntensity) ? Math.max(0, defaultEnvIntensity) : 1
    lines.push(
      `    envMapIntensity: uniform(Math.max(0, options.envMapIntensity ?? ${formatFloat(defaultSceneEnv)})),`,
    )
  }
  for (const decl of ctx.uniformMap.values()) {
    lines.push(`    ${decl.propName}: ${decl.ctorCall},`)
  }
  lines.push(`  }`)
  lines.push(``)
  lines.push(...materialAssignments)
  lines.push(`  return { material, uniforms }`)
  lines.push(`}`)
  lines.push(``)

  return lines.join('\n')
}

/** 生成当前节点图的原生 Three.js TSL 代码文件并触发浏览器下载（着色器为 `.material.ts`，自定义节点为 `.custom-node.ts`）。 */
export function downloadTslModuleFile(
  resolvedGraph: Graph,
  targetId: string | undefined,
  projectName: string,
  defaultEnvIntensity = 1,
  materialDefs?: MaterialDefinitions,
  aggregates?: readonly AggregateNodeDef[],
  activeAggregate?: AggregateNodeDef | null,
  previewToneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING,
): void {
  const code = generateTslModuleCode(
    resolvedGraph,
    targetId,
    projectName,
    defaultEnvIntensity,
    materialDefs,
    aggregates,
    activeAggregate,
    previewToneMapping,
  )
  const stem = sanitizeFileStem(projectName)
  const filename = activeAggregate ? `${stem}.custom-node.ts` : `${stem}.material.ts`
  downloadTextFile(code, filename, 'text/typescript;charset=utf-8')
}
