/**
 * TSL 导出器材质与自定义聚合节点代码装配器：
 * 1. 独立纯运算自定义聚合节点导出（无外部场景依赖的可复用 TSL 函数模块）；
 * 2. 单材质原生 `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` 直出快路径；
 * 3. 可组合多材质混编与硬件 MRT 多目标路径。
 */

import {
  createCompileSession,
  sanitizeShaderIdent,
  uniformValueToLanes,
  wrapOpsForAggregate,
  type AggregateNodeDef,
  type GNode,
  type GraphIndex,
  type MaterialShadeSpec,
  type NodeInputs,
} from '../../../graph'
import { isScalarType, laneType, matrixSize, type VectorType } from '../../../math'
import {
  formatFloat,
  sanitizeCommentLine,
  SCALAR_CTOR_NAME,
  VEC_CTOR_NAME,
  type TslPrintContext,
} from './TslCodePrinter'
import { buildFineDerivHelperLines } from './TslShadeTemplates'

/** 导出独立纯运算自定义聚合节点为自包含的 Three.js TSL TypeScript 模块源码。 */
export function emitStandaloneAggregateModule(
  ctx: TslPrintContext,
  index: GraphIndex,
  target: GNode,
  activeAggregate: AggregateNodeDef,
): string {
  ctx.webgpuImports.add('type Node')
  const frag = ctx.createStagePrinter('fragment')
  const boundInputs = new Map<string, string>()
  const inputTypeFields: string[] = []

  for (const port of activeAggregate.inputs) {
    const safeKey = sanitizeShaderIdent(port.key, 'inPort')
    inputTypeFields.push(`${safeKey}?: Node`)
    const defaultLanes = uniformValueToLanes(port.defaultValue, port.type)
    const defExpr = (() => {
      const m = matrixSize(port.type)
      if (m) {
        ctx.tslImports.add(port.type)
        return `${port.type}(${defaultLanes.map(v => `float(${formatFloat(v)})`).join(', ')})`
      }
      const fam = laneType(port.type)
      const ctor = SCALAR_CTOR_NAME[fam]
      ctx.tslImports.add(ctor)
      const fmtLane = (v: number) =>
        fam === 'bool'
          ? `bool(${Boolean(v)})`
          : fam === 'int'
            ? `int(${Math.trunc(v)})`
            : fam === 'uint'
              ? `uint(${Math.max(0, Math.trunc(v))})`
              : `float(${formatFloat(v)})`
      if (isScalarType(port.type)) return fmtLane(defaultLanes[0] ?? 0)
      const vCtor = VEC_CTOR_NAME[port.type as VectorType]
      ctx.tslImports.add(vCtor)
      return `${vCtor}(${defaultLanes.map(fmtLane).join(', ')})`
    })()
    const varName = `in_${safeKey}`
    frag.statements.push(`  const ${varName} = (inputs.${safeKey} ?? ${defExpr}).toVar()`)
    boundInputs.set(port.key, varName)
  }

  const inlinedOps = wrapOpsForAggregate(frag.ops)
  const session = createCompileSession(index, inlinedOps, 'vec2(0.0, 0.0)', 'float(0.0)', {
    pureContext: true,
    aggregateInputs: boundInputs,
  })
  const outInputs = session.createNodeInputs(target.id)
  const outEntries: string[] = []
  for (const port of activeAggregate.outputs) {
    const safeKey = sanitizeShaderIdent(port.key, 'outPort')
    const expr = outInputs ? outInputs.input(port.key, inlinedOps.zero(port.type)) : inlinedOps.zero(port.type)
    outEntries.push(`    ${safeKey}: (${expr}).toVar(),`)
  }

  const derivLines = buildFineDerivHelperLines(ctx.flags, ctx.tslImports, ctx.webgpuImports)
  ctx.tslImports.delete('uv')
  ctx.tslImports.delete('uniform')
  const sortedTsl = [...ctx.tslImports].sort()
  const sortedWebgpu = [...ctx.webgpuImports].sort()
  const fnName = `create${sanitizeShaderIdent(activeAggregate.en || 'Custom', 'Custom')}Node`
  const lines: string[] = [
    `/**`,
    ` * 由繁星（Starry Studio）自动导出的纯运算自定义节点（Three.js TSL）`,
    ` * 自定义节点：${sanitizeCommentLine(activeAggregate.name)}`,
    ` */`,
    ``,
    `import { ${sortedTsl.join(', ')} } from 'three/tsl'`,
    `import { ${sortedWebgpu.join(', ')} } from 'three/webgpu'`,
    ``,
  ]
  if (ctx.helperDecls.length > 0) lines.push(...ctx.helperDecls, ``)
  if (ctx.opDecls.length > 0) lines.push(...ctx.opDecls, ``)
  if (derivLines.length > 0) lines.push(...derivLines, ``)
  const inputParam = inputTypeFields.length > 0 ? `inputs: { ${inputTypeFields.join('; ')} } = {}` : ''
  lines.push(`export function ${fnName}(${inputParam}) {`)
  lines.push(...frag.statements)
  lines.push(`  return {`)
  lines.push(...outEntries)
  lines.push(`  }`)
  lines.push(`}`)
  lines.push(``)
  return lines.join('\n')
}

function appendSideAndWireframe(ctx: TslPrintContext, assignLines: string[], side: string, wireframe: boolean): void {
  if (side === 'double') {
    ctx.webgpuImports.add('DoubleSide')
    assignLines.push(`  material.side = DoubleSide`)
  } else if (side === 'back') {
    ctx.webgpuImports.add('BackSide')
    assignLines.push(`  material.side = BackSide`)
  }
  if (wireframe) assignLines.push(`  material.wireframe = true`)
}

/** 发射原生 `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` 槽位绑定代码（快路径）。 */
export function emitNativePbrAssignments(
  ctx: TslPrintContext,
  spec: Extract<MaterialShadeSpec<string>, { model: 'standard' | 'physical' }>,
  directMatNode: GNode | undefined,
  inputs: NodeInputs<string>,
  opts: { side: string; wireframe: boolean; alphaMode: string; defaultEnvIntensity: number },
  assignLines: string[],
): void {
  const ctorName = spec.model === 'physical' ? 'MeshPhysicalNodeMaterial' : 'MeshStandardNodeMaterial'
  ctx.webgpuImports.add(ctorName)
  ctx.acceptsEnvMapOption = true
  ctx.tslImports.add('clamp')
  ctx.tslImports.add('max')
  ctx.tslImports.add('sRGBTransferEOTF')

  assignLines.push(`  const material = new ${ctorName}()`)
  appendSideAndWireframe(ctx, assignLines, opts.side, opts.wireframe)
  if (spec.flatShading) assignLines.push(`  material.flatShading = true`)

  const envIntensityNum = Number(directMatNode?.params.envMapIntensity ?? 1)
  const baseEnvIntensity = Number.isFinite(envIntensityNum) ? Math.max(0, envIntensityNum) : 1
  const defaultSceneEnv = Number.isFinite(opts.defaultEnvIntensity) ? Math.max(0, opts.defaultEnvIntensity) : 1
  assignLines.push(
    `  material.envMapIntensity = ${formatFloat(baseEnvIntensity)} * Math.max(0, options.envMapIntensity ?? ${formatFloat(defaultSceneEnv)})`,
  )
  assignLines.push(`  if (options.envMap) material.envMap = options.envMap`)

  assignLines.push(`  material.colorNode = sRGBTransferEOTF((${spec.baseColor}).max(0))`)
  assignLines.push(`  material.metalnessNode = clamp(float(${spec.metallic}), 0.0, 1.0)`)
  assignLines.push(`  material.roughnessNode = clamp(float(${spec.roughness}), 0.0, 1.0)`)
  assignLines.push(
    `  material.emissiveNode = sRGBTransferEOTF((${spec.emissive}).max(0)).mul(max(float(${spec.emissiveIntensity}), 0.0))`,
  )
  assignLines.push(`  material.aoNode = clamp(float(${spec.ao}), 0.0, 1.0)`)

  if (spec.normal || spec.height) {
    let nExpr: string
    if (spec.normal) {
      ctx.tslImports.add('normalMap')
      const sc = spec.normalScale ? `float(${spec.normalScale})` : 'float(1.0)'
      nExpr = `normalMap(${spec.normal}, vec2(${sc}, ${sc})).normalize()`
    } else {
      nExpr = spec.flatShading
        ? (ctx.tslImports.add('normalFlat'), 'normalFlat.normalize()')
        : (ctx.tslImports.add('normalView'), 'normalView.normalize()')
    }
    if (spec.height) {
      ctx.needsBumpHelperOnly = true
      ctx.flags.hasFineDerivFloat = true
      ctx.flags.hasFineDerivVec3 = true
      ctx.webgpuImports.add('type Node')
      for (const sym of ['faceDirection', 'positionView']) ctx.tslImports.add(sym)
      const bSc = spec.bumpScale ?? 'float(0.25)'
      nExpr = `perturbProceduralBump(${spec.height}, ${bSc}, ${nExpr})`
    }
    assignLines.push(`  material.normalNode = ${nExpr}`)
  }

  if (spec.model === 'physical') {
    if (spec.diffuseRoughness) {
      assignLines.push(`  material.diffuseRoughnessNode = clamp(float(${spec.diffuseRoughness}), 0.0, 1.0)`)
    }
    if (spec.clearcoat) {
      assignLines.push(`  material.clearcoatNode = clamp(float(${spec.clearcoat}), 0.0, 1.0)`)
      if (spec.clearcoatRoughness) {
        assignLines.push(`  material.clearcoatRoughnessNode = clamp(float(${spec.clearcoatRoughness}), 0.0, 1.0)`)
      }
      if (spec.clearcoatNormal) {
        ctx.tslImports.add('normalMap')
        const ccSc = spec.clearcoatNormalScale ? `float(${spec.clearcoatNormalScale})` : 'float(1.0)'
        assignLines.push(`  material.clearcoatNormalNode = normalMap(${spec.clearcoatNormal}, vec2(${ccSc}, ${ccSc})).normalize()`)
      }
    }
    if (spec.transmission) {
      assignLines.push(`  material.transmissionNode = clamp(float(${spec.transmission}), 0.0, 1.0)`)
      if (spec.ior) assignLines.push(`  material.iorNode = max(float(${spec.ior}), 1.0)`)
      if (spec.thickness) assignLines.push(`  material.thicknessNode = max(float(${spec.thickness}), 0.0)`)
      if (spec.attenuationColor) {
        assignLines.push(`  material.attenuationColorNode = sRGBTransferEOTF((${spec.attenuationColor}).max(0))`)
      }
      if (spec.attenuationDistance) {
        assignLines.push(`  material.attenuationDistanceNode = max(float(${spec.attenuationDistance}), 0.0)`)
      }
      if (spec.dispersion) assignLines.push(`  material.dispersionNode = max(float(${spec.dispersion}), 0.0)`)
    }
    if (spec.sheen) {
      const sTint = spec.sheenColor ? `sRGBTransferEOTF((${spec.sheenColor}).max(0))` : 'vec3(1.0)'
      assignLines.push(`  material.sheenNode = (${sTint}).mul(clamp(float(${spec.sheen}), 0.0, 1.0))`)
      if (spec.sheenRoughness) {
        assignLines.push(`  material.sheenRoughnessNode = clamp(float(${spec.sheenRoughness}), 0.04, 1.0)`)
      }
    }
    if (spec.iridescence) {
      assignLines.push(`  material.iridescenceNode = clamp(float(${spec.iridescence}), 0.0, 1.0)`)
      if (spec.iridescenceIOR) assignLines.push(`  material.iridescenceIORNode = max(float(${spec.iridescenceIOR}), 1.0)`)
      if (spec.iridescenceThickness) {
        assignLines.push(`  material.iridescenceThicknessNode = max(float(${spec.iridescenceThickness}), 0.0)`)
      }
    }
    if (spec.anisotropy) {
      ctx.tslImports.add('cos')
      ctx.tslImports.add('sin')
      const rot = spec.anisotropyRotation ? `float(${spec.anisotropyRotation})` : 'float(0.0)'
      assignLines.push(
        `  material.anisotropyNode = vec2(cos(${rot}), sin(${rot})).mul(clamp(float(${spec.anisotropy}), 0.0, 1.0))`,
      )
    }
    if (spec.specularIntensity) {
      assignLines.push(`  material.specularIntensityNode = max(float(${spec.specularIntensity}), 0.0)`)
    }
    if (spec.specularColor) {
      assignLines.push(`  material.specularColorNode = sRGBTransferEOTF((${spec.specularColor}).max(0))`)
    }
    if (spec.retroreflectivity) {
      assignLines.push(`  material.retroreflectivityNode = clamp(float(${spec.retroreflectivity}), 0.0, 1.0)`)
    }
  }

  if (opts.alphaMode === 'blend') {
    const opExpr = inputs.scalar('opacity')
    assignLines.push(`  material.transparent = true`)
    assignLines.push(`  material.depthWrite = false`)
    assignLines.push(`  material.opacityNode = (${opExpr}).clamp()`)
  } else if (opts.alphaMode === 'mask') {
    const opExpr = inputs.scalar('opacity')
    const cutExpr = inputs.scalar('alphaCutoff')
    assignLines.push(`  material.opacityNode = (${opExpr}).clamp()`)
    assignLines.push(`  material.alphaTestNode = (${cutExpr}).clamp()`)
  }
}

/** 发射可组合多材质混编或 MRT 多目标材质赋值代码。 */
export function emitComposableMaterialAssignments(
  ctx: TslPrintContext,
  inputs: NodeInputs<string>,
  opts: { isMrt: boolean; side: string; wireframe: boolean; toneMapped: boolean; alphaMode: string },
  hasColor: boolean,
  rawColorExpr: string,
  assignLines: string[],
): void {
  ctx.webgpuImports.add('MeshBasicNodeMaterial')
  assignLines.push(`  const material = new MeshBasicNodeMaterial()`)
  appendSideAndWireframe(ctx, assignLines, opts.side, opts.wireframe)

  if (!hasColor) {
    assignLines.push(`  material.colorNode = vec3(0.0)`)
    assignLines.push(`  material.toneMapped = false`)
  } else if (opts.toneMapped) {
    assignLines.push(`  material.colorNode = (${rawColorExpr}).max(0)`)
    assignLines.push(`  material.toneMapped = true`)
  } else {
    ctx.tslImports.add('sRGBTransferEOTF')
    assignLines.push(`  material.colorNode = sRGBTransferEOTF((${rawColorExpr}).clamp(0, 1))`)
    assignLines.push(`  material.toneMapped = false`)
  }

  let alphaExpr = 'float(1)'
  if (hasColor && opts.alphaMode === 'blend') {
    alphaExpr = `(${inputs.scalar('opacity')}).clamp()`
    assignLines.push(`  material.transparent = true`)
    assignLines.push(`  material.depthWrite = false`)
    assignLines.push(`  material.opacityNode = ${alphaExpr}`)
  } else if (hasColor && opts.alphaMode === 'mask') {
    alphaExpr = `(${inputs.scalar('opacity')}).clamp()`
    const cutExpr = inputs.scalar('alphaCutoff')
    assignLines.push(`  material.opacityNode = ${alphaExpr}`)
    assignLines.push(`  material.alphaTestNode = (${cutExpr}).clamp()`)
  } else if (inputs.connected('opacity')) {
    alphaExpr = `(${inputs.scalar('opacity')}).clamp()`
  }

  if (opts.isMrt) {
    const mrtEntries: string[] = []
    if (hasColor) {
      mrtEntries.push(`    output: vec4((${rawColorExpr}).max(0), ${alphaExpr})`)
    }
    for (const key of ['mrt1', 'mrt2', 'mrt3'] as const) {
      if (inputs.connected(key)) {
        const expr = inputs.color(key, 'vec3(0.0)')
        mrtEntries.push(`    ${key}: vec4(${expr}, float(1))`)
      }
    }
    if (mrtEntries.length > 0) {
      ctx.tslImports.add('mrt')
      ctx.tslImports.add('vec4')
      assignLines.push(
        `  // 绑定至多附件 RenderTarget（textures 依次命名为 'output' / 'mrt1' / 'mrt2' / 'mrt3'）时单遍写出全部通道`,
      )
      assignLines.push(`  material.mrtNode = mrt({`)
      assignLines.push(mrtEntries.join(',\n'))
      assignLines.push(`  })`)
    }
  }
}
