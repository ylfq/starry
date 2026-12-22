/**
 * TSL 导出器顶点阶段代码生成器（支持独立 `vertexOutput` 裁剪变形与片元终点法线置换的变形法线同步）。
 */

import { createCompileSession, isOutputKind, type GNode, type GraphIndex } from '../../../graph'
import type { TslPrintContext } from './TslCodePrinter'

/** 向导出的材质函数体追加顶点阶段变换与切平面雅可比微差分法线重算代码。 */
export function appendVertexStageCode(
  ctx: TslPrintContext,
  index: GraphIndex,
  vertexTarget: GNode | undefined,
  fragTarget: GNode,
  materialAssignments: string[],
  assignLines: string[],
): void {
  const vIn = vertexTarget ? index.incoming.get(vertexTarget.id) : undefined
  const hasClipPort = Boolean(vertexTarget && vIn?.has('clipPosition'))
  const hasFragDisp =
    !hasClipPort &&
    isOutputKind(fragTarget.kind) &&
    Boolean(index.incoming.get(fragTarget.id)?.has('displacement'))
  if (!hasClipPort && !hasFragDisp) return

  const normalMode = String(vertexTarget?.params.normalMode ?? 'smooth')
  ctx.tslImports.add('positionGeometry')
  materialAssignments.push(`  const vv_p0 = positionGeometry.toVar()`)

  const emitTangentBasisSetup = (declareNormalLocal: boolean): void => {
    for (const sym of ['abs', 'faceDirection', 'length', 'max', 'select', 'transformNormalToView', 'varying']) {
      ctx.tslImports.add(sym)
    }
    ctx.webgpuImports.add('type Node')
    if (declareNormalLocal) {
      ctx.tslImports.add('normalLocal')
      materialAssignments.push(`  const vv_n0 = normalLocal.normalize().toVar()`)
    }
    materialAssignments.push(
      `  const vv_sel3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
      `  const vv_refUp = vv_sel3(abs(vv_n0.y).lessThan(0.92), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0))`,
      `  const vv_t0 = vv_refUp.cross(vv_n0).normalize().toVar()`,
      `  const vv_b0 = vv_n0.cross(vv_t0).normalize().toVar()`,
    )
  }

  if (hasClipPort && vertexTarget) {
    ctx.tslImports.add('vec4')
    const evalClipSample = (posSampleExpr: string, isProbe: boolean): string => {
      const vert = ctx.createStagePrinter('vertex', posSampleExpr, isProbe)
      const vertSession = createCompileSession(index, vert.ops, 'uv()', 'uniforms.seconds')
      const vInputs = vertSession.createNodeInputs(vertexTarget.id)!
      const clipPosExpr = vInputs.input('clipPosition', 'vec4(0.0, 0.0, 0.0, 1.0)')
      materialAssignments.push(...vert.statements)
      const cVar = ctx.nextVertVar()
      materialAssignments.push(`  const ${cVar} = (${clipPosExpr}).toVar()`)
      return cVar
    }

    const baseClipExpr = evalClipSample('vv_p0', false)
    assignLines.push(`  material.vertexNode = ${baseClipExpr}`)

    if (normalMode === 'keep') return
    if (normalMode === 'flat') {
      ctx.tslImports.add('normalFlat')
      assignLines.push(`  material.normalNode = normalFlat.normalize()`)
      return
    }

    ctx.tslImports.add('cameraProjectionMatrixInverse')
    emitTangentBasisSetup(true)
    const clipTExpr = evalClipSample('vv_p0.add(vv_t0.mul(0.0015))', true)
    const clipBExpr = evalClipSample('vv_p0.add(vv_b0.mul(0.0015))', true)
    materialAssignments.push(
      `  const vv_selF = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>`,
      `  const unprojView = (c4: Node) => {`,
      `    const v4 = cameraProjectionMatrixInverse.mul(c4).toVar()`,
      `    const safeW = vv_selF(abs(v4.w).lessThan(1e-6), vv_selF(v4.w.lessThan(0.0), float(-1e-6), float(1e-6)), v4.w)`,
      `    return v4.xyz.div(safeW)`,
      `  }`,
      `  const vv_v0 = unprojView(${baseClipExpr}).toVar()`,
      `  const vv_nCross = unprojView(${clipTExpr}).sub(vv_v0).cross(unprojView(${clipBExpr}).sub(vv_v0)).toVar()`,
      `  const vv_nLen = length(vv_nCross).toVar()`,
      `  const vv_viewNrm = vv_sel3(vv_nLen.greaterThan(1e-7), vv_nCross.div(max(vv_nLen, 1e-7)), transformNormalToView(vv_n0))`,
    )
    assignLines.push(
      `  material.normalNode = varying(vv_viewNrm, 'v_starryVertexNormal').normalize().mul(faceDirection)`,
    )
    return
  }

  ctx.tslImports.add('normalLocal')
  materialAssignments.push(`  const vv_n0 = normalLocal.normalize().toVar()`)

  const evalDispSample = (posSampleExpr: string, isProbe: boolean): string => {
    const vert = ctx.createStagePrinter('vertex', posSampleExpr, isProbe)
    const vertSession = createCompileSession(index, vert.ops, 'uv()', 'uniforms.seconds')
    const fVertInputs = vertSession.createNodeInputs(fragTarget.id)!
    const hExpr = fVertInputs.scalar('displacement')
    const midExpr = fVertInputs.scalar('displacementMidlevel')
    const scExpr = fVertInputs.scalar('displacementScale')
    const curPosExpr = `(${posSampleExpr}).add(vv_n0.mul((${hExpr}).sub(${midExpr}).mul(${scExpr})))`
    materialAssignments.push(...vert.statements)
    const pVar = ctx.nextVertVar()
    materialAssignments.push(`  const ${pVar} = (${curPosExpr}).toVar()`)
    return pVar
  }

  const basePosExpr = evalDispSample('vv_p0', false)
  assignLines.push(`  material.positionNode = ${basePosExpr}`)

  if (normalMode === 'keep') return
  if (normalMode === 'flat') {
    ctx.tslImports.add('normalFlat')
    assignLines.push(`  material.normalNode = normalFlat.normalize()`)
    return
  }

  emitTangentBasisSetup(false)
  const posTExpr = evalDispSample('vv_p0.add(vv_t0.mul(0.0015))', true)
  const posBExpr = evalDispSample('vv_p0.add(vv_b0.mul(0.0015))', true)
  materialAssignments.push(
    `  const vv_nCross = (${posTExpr}).sub(${basePosExpr}).cross((${posBExpr}).sub(${basePosExpr})).toVar()`,
    `  const vv_nLen = length(vv_nCross).toVar()`,
    `  const vv_localNrm = vv_sel3(vv_nLen.greaterThan(1e-7), vv_nCross.div(max(vv_nLen, 1e-7)), vv_n0)`,
  )
  assignLines.push(
    `  material.normalNode = varying(transformNormalToView(vv_localNrm), 'v_starryVertexNormal').normalize().mul(faceDirection)`,
  )
}
