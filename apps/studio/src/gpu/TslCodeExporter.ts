/**
 * 原生 Three.js WebGPU / TSL 材质与多渲染目标（MRT）代码生成器（`ShaderOps<string>` 代码打印后端）。
 * 支持双模式零损编译：
 * 1. 原生节点材质直出快路径：当常规 `materialOutput` 直连单个 `standardMaterial` / `physicalMaterial` 时，
 *    直接导出原生 `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` 槽位绑定，无缝接入外部场景动态灯光、阴影与透射背景；
 * 2. 可组合多材质混编与 MRT 路径：按图内实际激活的光学模块按需内联与 `ThreeBsdfPort.ts` / `MaterialLighting.ts`
 *    1:1 一致的 DFG_LUT、EON、各向异性、Belcour 虹彩、Charlie 丝绒与色散透射公式，确保导出结果与视窗像素级一致。
 */

import {
  AGGREGATE_OUTPUT_KIND,
  ancestors,
  compileNativeIntrinsic,
  createCompileSession,
  findBuiltinUniformDef,
  indexResolvedGraph,
  isMaterialOutputKind,
  isMaterialShaderKind,
  isOutputKind,
  resolveAttributeDef,
  sanitizeShaderIdent,
  tslTypeOf,
  uniformValueToLanes,
  withAggregateInterface,
  withScopedAggregates,
  wrapOpsForAggregate,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type LitSurfaceCommon,
  type MaterialDefinitions,
  type MaterialShadeSpec,
  type ShaderBuiltin,
  type ShaderOps,
  type TextureSampleOptions,
  type TextureSampleResult,
  type VaryingInterpolation,
  type VaryingSampling,
} from '../graph'
import {
  isScalarType,
  laneCount,
  laneType,
  matrixSize,
  typeName,
  type MathSpec,
  type MathType,
  type MatrixType,
  type ScalarType,
  type VectorType,
  type WgslHelper,
} from '../math'

const vecCtorName: Record<VectorType, string> = {
  uv: 'vec2',
  color: 'vec3',
  vec4: 'vec4',
  ivec2: 'ivec2',
  ivec3: 'ivec3',
  ivec4: 'ivec4',
  uvec2: 'uvec2',
  uvec3: 'uvec3',
  uvec4: 'uvec4',
  bvec2: 'bvec2',
  bvec3: 'bvec3',
  bvec4: 'bvec4',
}

const scalarCtorName: Record<ScalarType, string> = {
  scalar: 'float',
  int: 'int',
  uint: 'uint',
  bool: 'bool',
}

function formatFloat(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return Number(n.toPrecision(7)).toString()
}

function sanitizeIdent(raw: string): string {
  return sanitizeShaderIdent(raw, 'v_ident')
}

/** 清洗将插入 JSDoc 块注释中的用户文本，剥离注释闭合序列与换行符防止代码注入。 */
function sanitizeCommentLine(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\*\//g, '* /')
    .replace(/\/\*/g, '/ *')
    .trim()
}

/** 安全转义嵌入 TS 模板字面量中的 WGSL 源码（转义反斜杠、反引号与插值起始符）。 */
function escapeTemplateLiteral(code: string): string {
  return code.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
}

interface UniformDecl {
  propName: string
  ctorCall: string
}

/** 按图内实际用到的光学特性按需内联辅助函数，避免未开启层产生冗余代码。 */
interface ShadeFeatureFlags {
  used: boolean
  hasHeightBump: boolean
  hasEnvCombine: boolean
  hasPhong: boolean
  hasToon: boolean
  hasPbr: boolean
  hasEon: boolean
  hasAnisotropy: boolean
  hasIridescence: boolean
  hasClearcoat: boolean
  hasSheen: boolean
  hasTransmission: boolean
  hasDispersion: boolean
  hasRetro: boolean
}

/** 将整张已求解节点图编译为自包含的 Three.js `three/tsl` + `three/webgpu` TypeScript 源码字符串（支持三维材质着色器与独立纯运算聚合节点）。 */
export function generateTslModuleCode(
  resolvedGraph: Graph,
  targetId?: string,
  projectName = 'StarryMaterial',
  defaultEnvIntensity = 1,
  materialDefs?: MaterialDefinitions,
  aggregates?: readonly AggregateNodeDef[],
  activeAggregate?: AggregateNodeDef | null,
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

  const tslImports = new Set<string>(['float', 'uniform', 'uv', 'vec2', 'vec3'])
  const webgpuImports = new Set<string>()

  const helperIds = new Map<WgslHelper, string>()
  const helperDecls: string[] = []
  const opIds = new Map<MathSpec, string>()
  const opDecls: string[] = []
  const uniformMap = new Map<string, UniformDecl>()
  const usedPropNames = new Set<string>(['seconds', 'envMapIntensity'])
  const textureParams = new Set<string>()

  const flags: ShadeFeatureFlags = {
    used: false,
    hasHeightBump: false,
    hasEnvCombine: false,
    hasPhong: false,
    hasToon: false,
    hasPbr: false,
    hasEon: false,
    hasAnisotropy: false,
    hasIridescence: false,
    hasClearcoat: false,
    hasSheen: false,
    hasTransmission: false,
    hasDispersion: false,
    hasRetro: false,
  }
  let needsBumpHelperOnly = false
  let acceptsEnvMapOption = false

  // 检测是否满足「单材质直出原生 MeshStandardNodeMaterial / MeshPhysicalNodeMaterial」快路径：
  // 终点为常规单目标 `materialOutput`（开启 HDR 色调映射），`color` 端口直连唯一一个 `standardMaterial` 或 `physicalMaterial`。
  const colorEdge = index.incoming.get(target.id)?.get('color')
  const directMatNode = colorEdge ? index.nodes.get(colorEdge.from) : undefined
  const matAncestors = ancestors(index, target.id).filter(id => isMaterialShaderKind(index.nodes.get(id)?.kind))
  const vIncoming = vertexTarget ? index.incoming.get(vertexTarget.id) : undefined
  const vNormalMode = String(vertexTarget?.params.normalMode ?? 'smooth')
  const hasClipForGate = Boolean(vIncoming?.has('clipPosition'))
  const hasFragDispForGate =
    !hasClipForGate &&
    isMaterialOutputKind(target.kind) &&
    Boolean(index.incoming.get(target.id)?.has('displacement'))
  const hasAnyVertDeformForGate = hasClipForGate || hasFragDispForGate
  const hasVertexNormalOverride = Boolean(hasAnyVertDeformForGate && vNormalMode !== 'keep')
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

  const nativeCapture: {
    spec: Extract<MaterialShadeSpec<string>, { model: 'standard' | 'physical' }> | null
  } = { spec: null }

  function ensureHelper(helper: WgslHelper): string {
    const hit = helperIds.get(helper)
    if (hit) return hit
    webgpuImports.add('FunctionNode')
    const deps = (helper.includes ?? []).map(ensureHelper)
    const id = `wgslHelper_${helperIds.size + 1}`
    helperIds.set(helper, id)
    const depsCode = deps.length > 0 ? `[${deps.join(', ')}]` : '[]'
    helperDecls.push(`const ${id} = new FunctionNode(\`${escapeTemplateLiteral(helper.code)}\`, ${depsCode}, 'wgsl')`)
    return id
  }

  function ensureMathOp(spec: MathSpec): string {
    const hit = opIds.get(spec)
    if (hit) return hit
    tslImports.add('wgslFn')
    const includes = (spec.wgslIncludes ?? []).map(ensureHelper)
    const id = `wgslOp_${opIds.size + 1}`
    opIds.set(spec, id)
    const params = spec.inputs.map(inp => `${inp.key}: ${typeName(inp.type)}`).join(', ')
    const body = spec.wgslBody ? spec.wgsl : `return ${spec.wgsl};`
    const incCode = includes.length > 0 ? `, [${includes.join(', ')}]` : ''
    const wgslSrc = escapeTemplateLiteral(`fn (${params}) -> ${typeName(spec.output)} {\n${body}\n}`)
    opDecls.push(`const ${id} = wgslFn(\`${wgslSrc}\`${incCode})`)
    return id
  }

  function acquireUniform(
    nodeId: string,
    key: string,
    initial: number,
    channel?: number,
    valueType: MathType = 'scalar',
  ): string {
    const fullKey = channel === undefined ? `${nodeId}:${key}` : `${nodeId}:${key}:${channel}`
    let decl = uniformMap.get(fullKey)
    if (!decl) {
      const laneSuffix = channel === undefined ? '' : `_${channel}`
      let propName = sanitizeIdent(`${nodeId}_${key}${laneSuffix}`)
      let seq = 2
      while (usedPropNames.has(propName)) {
        propName = `${sanitizeIdent(`${nodeId}_${key}${laneSuffix}`)}_${seq++}`
      }
      usedPropNames.add(propName)
      const family = laneType(valueType)
      let ctorCall: string
      if (family === 'bool') {
        tslImports.add('uint')
        ctorCall = `uniform(${initial ? 1 : 0}, 'uint')`
      } else if (family === 'int') {
        ctorCall = `uniform(${Math.trunc(initial)}, 'int')`
      } else if (family === 'uint') {
        ctorCall = `uniform(${Math.max(0, Math.trunc(initial))}, 'uint')`
      } else {
        ctorCall = `uniform(${formatFloat(initial)})`
      }
      decl = { propName, ctorCall }
      uniformMap.set(fullKey, decl)
    }
    const ref = `uniforms.${decl.propName}`
    return laneType(valueType) === 'bool' ? `${ref}.notEqual(uint(0))` : ref
  }

  function acquireMaterialUniform(
    defId: string,
    rawName: string,
    type: MathType,
    defaultValues: readonly number[],
  ): string {
    const fullKey = `mat_u:${defId}:${type}`
    let decl = uniformMap.get(fullKey)
    if (!decl) {
      const baseName = sanitizeShaderIdent(rawName, sanitizeIdent(`${defId}_u`))
      let propName = baseName
      let seq = 2
      while (usedPropNames.has(propName)) {
        propName = `${baseName}_${seq++}`
      }
      usedPropNames.add(propName)

      const family = laneType(type)
      const mSize = matrixSize(type)
      let ctorCall: string

      if (mSize) {
        const mClass = `Matrix${mSize}`
        webgpuImports.add(mClass)
        const elems = Array.from({ length: mSize * mSize }, (_, i) => formatFloat(defaultValues[i] ?? 0))
        ctorCall = `uniform(new ${mClass}().fromArray([${elems.join(', ')}])).setName('${propName}')`
      } else if (isScalarType(type)) {
        const v0 = defaultValues[0] ?? 0
        if (family === 'bool') {
          tslImports.add('uint')
          ctorCall = `uniform(${v0 ? 1 : 0}, 'uint').setName('${propName}')`
        } else if (family === 'int') {
          ctorCall = `uniform(${Math.trunc(v0)}, 'int').setName('${propName}')`
        } else if (family === 'uint') {
          ctorCall = `uniform(${Math.max(0, Math.trunc(v0))}, 'uint').setName('${propName}')`
        } else {
          ctorCall = `uniform(${formatFloat(v0)}).setName('${propName}')`
        }
      } else {
        const width = laneCount(type)
        const vClass = `Vector${width}`
        webgpuImports.add(vClass)
        const args = Array.from({ length: width }, (_, i) => {
          const raw = defaultValues[i] ?? 0
          if (family === 'bool') return raw ? '1' : '0'
          if (family === 'int') return String(Math.trunc(raw))
          if (family === 'uint') return String(Math.max(0, Math.trunc(raw)))
          return formatFloat(raw)
        }).join(', ')
        if (family === 'scalar') {
          ctorCall = `uniform(new ${vClass}(${args})).setName('${propName}')`
        } else if (family === 'bool') {
          const uType = `uvec${width}`
          tslImports.add(uType)
          ctorCall = `uniform(new ${vClass}(${args}), '${uType}').setName('${propName}')`
        } else {
          ctorCall = `uniform(new ${vClass}(${args}), '${tslTypeOf(type)}').setName('${propName}')`
        }
      }

      decl = { propName, ctorCall }
      uniformMap.set(fullKey, decl)
    }

    const ref = `uniforms.${decl.propName}`
    if (laneType(type) === 'bool') {
      if (isScalarType(type)) {
        tslImports.add('uint')
        return `${ref}.notEqual(uint(0))`
      }
      const uVec = `uvec${laneCount(type)}`
      tslImports.add(uVec)
      return `${ref}.notEqual(${uVec}(0))`
    }
    return ref
  }

  function formatCommonProps(spec: LitSurfaceCommon<string>): string[] {
    const props: string[] = [`baseColor: ${spec.baseColor}`]
    if (spec.flatShading) props.push(`flatShading: true`)
    if (spec.normal) props.push(`normal: ${spec.normal}`)
    if (spec.normalScale) props.push(`normalScale: ${spec.normalScale}`)
    if (spec.height) {
      flags.hasHeightBump = true
      props.push(`height: ${spec.height}`)
    }
    if (spec.bumpScale) props.push(`bumpScale: ${spec.bumpScale}`)
    props.push(`emissive: ${spec.emissive}`)
    props.push(`emissiveIntensity: ${spec.emissiveIntensity}`)
    props.push(`ao: ${spec.ao}`)
    if (spec.envMapIntensity) props.push(`envMapIntensity: ${spec.envMapIntensity}`)
    return props
  }

  let vertVarSeq = 0
  let fragVarSeq = 0

  function createStagePrinter(
    stage: 'fragment' | 'vertex',
    posOverrideExpr?: string,
    isDerivativeProbe = false,
  ) {
    const statements: string[] = []

    const emitVar = (expr: string): string => {
      const name = stage === 'vertex' ? `vv_${++vertVarSeq}` : `v_${++fragVarSeq}`
      statements.push(`  const ${name} = (${expr}).toVar()`)
      return name
    }

    const asExpr = (v: string | number): string => (typeof v === 'number' ? `float(${formatFloat(v)})` : v)

    const zeroScalar = (family: ScalarType): string => {
      tslImports.add(scalarCtorName[family])
      return family === 'bool' ? 'bool(false)' : `${scalarCtorName[family]}(0)`
    }

    const zeroValue = (type: MathType): string => {
      const m = matrixSize(type)
      if (m) {
        const mName = `mat${m}`
        tslImports.add(mName)
        return `${mName}(${Array<string>(m * m).fill('float(0)').join(', ')})`
      }
      if (laneCount(type) === 1) return zeroScalar(laneType(type))
      const ctor = vecCtorName[type as VectorType]
      tslImports.add(ctor)
      return `${ctor}(${zeroScalar(laneType(type))})`
    }

    const castValue = (value: string, from: MathType, to: MathType): string => {
      if (from === to) return value
      const fw = laneCount(from)
      const tw = laneCount(to)
      const fs = laneType(from)
      const ts = laneType(to)
      if (fw === 1 && tw === 1) {
        tslImports.add(scalarCtorName[ts])
        return `${scalarCtorName[ts]}(${value})`
      }
      if (fw === 1 && tw >= 2) {
        const sExpr = fs === ts ? value : (tslImports.add(scalarCtorName[ts]), `${scalarCtorName[ts]}(${value})`)
        const vCtor = vecCtorName[to as VectorType]
        tslImports.add(vCtor)
        return `${vCtor}(${sExpr})`
      }
      if (fw === tw && tw >= 2 && !matrixSize(from) && !matrixSize(to)) {
        const vCtor = vecCtorName[to as VectorType]
        tslImports.add(vCtor)
        return `${vCtor}(${value})`
      }
      return value
    }

    const resolveBuiltinCode = (kind: ShaderBuiltin): string => {
      switch (kind) {
        case 'positionLocal':
          if (posOverrideExpr) return posOverrideExpr
          if (stage === 'vertex') {
            tslImports.add('positionGeometry')
            return 'positionGeometry'
          }
          tslImports.add('positionLocal')
          return 'positionLocal'
        case 'positionWorld':
          if (posOverrideExpr) {
            tslImports.add('modelWorldMatrix')
            tslImports.add('vec4')
            return `modelWorldMatrix.mul(vec4(${posOverrideExpr}, 1.0)).xyz`
          }
          if (stage === 'vertex') {
            tslImports.add('modelWorldMatrix')
            tslImports.add('positionGeometry')
            tslImports.add('vec4')
            return 'modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz'
          }
          tslImports.add('positionWorld')
          return 'positionWorld'
        case 'vertexIndex':
        case 'instanceIndex':
          tslImports.add(kind)
          return kind
        case 'normalLocal':
        case 'normalWorld':
        case 'tangentLocal':
        case 'bitangentLocal':
          tslImports.add(kind)
          return `${kind}.normalize()`
        case 'pointUV':
          if (stage !== 'fragment') {
            tslImports.add('uv')
            return 'uv()'
          }
          tslImports.add('pointUV')
          return 'pointUV'
        case 'viewDirectionView':
          tslImports.add('positionViewDirection')
          return 'positionViewDirection.normalize()'
        case 'vertexColor':
          tslImports.add('vertexColor')
          return 'vertexColor().rgb'
        case 'vertexAlpha':
          tslImports.add('vertexColor')
          return 'vertexColor().a'
        case 'frontFacing':
          if (stage !== 'fragment') {
            tslImports.add('bool')
            return 'bool(true)'
          }
          tslImports.add('frontFacing')
          return 'frontFacing'
      }
    }

    const sampleTexCode = (
      assetId: string,
      uvExpr: string,
      options: TextureSampleOptions,
    ): TextureSampleResult<string> => {
      tslImports.add('texture')
      tslImports.add('split')
      const texKey = sanitizeIdent(assetId.replace(':', '_'))
      textureParams.add(texKey)
      if (!options.triplanar) {
        const v = emitVar(`textures.${texKey} ? texture(textures.${texKey}, ${uvExpr}) : vec4(0.5, 0.5, 0.5, 1.0)`)
        tslImports.add('vec4')
        return { color: `split(${v}, 'xyz')`, alpha: `split(${v}, 'w')` }
      }
      tslImports.add('positionWorld')
      tslImports.add('normalWorld')
      tslImports.add('abs')
      tslImports.add('pow')
      tslImports.add('vec4')
      const wVar = emitVar('pow(abs(normalWorld).max(0.0001), vec3(4.0))')
      const sumVar = emitVar(`${wVar}.x.add(${wVar}.y).add(${wVar}.z).max(0.0001)`)
      const triExpr = `textures.${texKey} ? texture(textures.${texKey}, positionWorld.zy.mul(0.5).add(0.5)).mul(${wVar}.x.div(${sumVar})).add(texture(textures.${texKey}, positionWorld.xz.mul(0.5).add(0.5)).mul(${wVar}.y.div(${sumVar}))).add(texture(textures.${texKey}, positionWorld.xy.mul(0.5).add(0.5)).mul(${wVar}.z.div(${sumVar}))) : vec4(0.5, 0.5, 0.5, 1.0)`
      const v = emitVar(triExpr)
      return { color: `split(${v}, 'xyz')`, alpha: `split(${v}, 'w')` }
    }

    const shadeMaterialCode = (spec: MaterialShadeSpec<string>): string => {
      if (stage !== 'fragment') return 'vec3(0.0)'

      // 单材质原生节点材质快路径：捕获已编译的槽位表达式供外层直接写入 MeshStandardNodeMaterial / MeshPhysicalNodeMaterial
      if (useNativePbrFastPath && (spec.model === 'standard' || spec.model === 'physical')) {
        nativeCapture.spec = spec
        return 'vec3(0.0)'
      }

      tslImports.add('sRGBTransferEOTF')
      if (spec.model === 'basic' && !spec.reflectivity) {
        const baseLinear = `sRGBTransferEOTF((${spec.baseColor}).max(0))`
        return emitVar(spec.ao ? `(${baseLinear}).mul((${spec.ao}).clamp(0, 1))` : baseLinear)
      }

      flags.used = true
      acceptsEnvMapOption = true

      if (spec.model === 'basic') {
        flags.hasEnvCombine = true
        const bProps = [`model: 'basic'`, `baseColor: ${spec.baseColor}`]
        if (spec.ao) bProps.push(`ao: ${spec.ao}`)
        if (spec.reflectivity) bProps.push(`reflectivity: ${spec.reflectivity}`)
        if (spec.envCombine) bProps.push(`envCombine: '${spec.envCombine}'`)
        if (spec.envMapIntensity) bProps.push(`envMapIntensity: ${spec.envMapIntensity}`)
        return emitVar(`shadeStarryMaterial({ ${bProps.join(', ')} }, options.envMap, uniforms.envMapIntensity)`)
      }

      const props: string[] = [`model: '${spec.model}'`, ...formatCommonProps(spec)]
      if (spec.model === 'lambert') {
        if (spec.reflectivity) {
          flags.hasEnvCombine = true
          props.push(`reflectivity: ${spec.reflectivity}`)
        }
        if (spec.envCombine) props.push(`envCombine: '${spec.envCombine}'`)
      } else if (spec.model === 'phong') {
        flags.hasPhong = true
        flags.hasEnvCombine = true
        props.push(`specular: ${spec.specular}`, `shininess: ${spec.shininess}`, `reflectivity: ${spec.reflectivity}`)
        if (spec.specularStrength) props.push(`specularStrength: ${spec.specularStrength}`)
        if (spec.envCombine) props.push(`envCombine: '${spec.envCombine}'`)
      } else if (spec.model === 'toon') {
        flags.hasToon = true
        props.push(`shadowTint: ${spec.shadowTint}`, `steps: ${spec.steps}`, `rimStrength: ${spec.rimStrength}`)
      } else if (spec.model === 'standard') {
        flags.hasPbr = true
        props.push(`metallic: ${spec.metallic}`, `roughness: ${spec.roughness}`)
      } else if (spec.model === 'physical') {
        flags.hasPbr = true
        if (spec.diffuseRoughness) flags.hasEon = true
        if (spec.anisotropy) flags.hasAnisotropy = true
        if (spec.iridescence) flags.hasIridescence = true
        if (spec.clearcoat) flags.hasClearcoat = true
        if (spec.sheen) flags.hasSheen = true
        if (spec.transmission) flags.hasTransmission = true
        if (spec.dispersion) flags.hasDispersion = true
        if (spec.retroreflectivity) flags.hasRetro = true

        props.push(`metallic: ${spec.metallic}`, `roughness: ${spec.roughness}`)
        const optKeys = [
          'diffuseRoughness',
          'clearcoat',
          'clearcoatRoughness',
          'clearcoatNormal',
          'clearcoatNormalScale',
          'transmission',
          'ior',
          'thickness',
          'attenuationColor',
          'attenuationDistance',
          'dispersion',
          'sheen',
          'sheenColor',
          'sheenRoughness',
          'iridescence',
          'iridescenceIOR',
          'iridescenceThickness',
          'anisotropy',
          'anisotropyRotation',
          'specularIntensity',
          'specularColor',
          'retroreflectivity',
        ] as const
        for (const k of optKeys) {
          const val = spec[k]
          if (val !== undefined) props.push(`${k}: ${val}`)
        }
      }
      return emitVar(`shadeStarryMaterial({ ${props.join(', ')} }, options.envMap, uniforms.envMapIntensity)`)
    }

    const bin = (fn: string) => (a: string | number, b: string | number) => {
      tslImports.add(fn)
      return `${fn}(${asExpr(a)}, ${asExpr(b)})`
    }
    const una = (fn: string) => (a: string | number) => {
      tslImports.add(fn)
      return `${fn}(${asExpr(a)})`
    }

    const scalarConstExpr = (family: ScalarType, val: number): string => {
      const ctor = scalarCtorName[family]
      tslImports.add(ctor)
      if (family === 'bool') return `bool(${Boolean(val)})`
      if (family === 'int') return `int(${Math.trunc(val)})`
      if (family === 'uint') return `uint(${Math.max(0, Math.trunc(val))})`
      return `float(${formatFloat(val)})`
    }

    const ops: ShaderOps<string> = {
      n: v => `float(${formatFloat(v)})`,
      scalar: scalarConstExpr,
      zero: zeroValue,
      let: emitVar,
      cast: castValue,
      vec: (type, ...args) => {
        const c = vecCtorName[type]
        tslImports.add(c)
        return `${c}(${args.join(', ')})`
      },
      mat: (type: MatrixType, ...args) => {
        tslImports.add(type)
        return `${type}(${args.join(', ')})`
      },
      comp: (vecExpr, key) => {
        tslImports.add('split')
        return `split(${vecExpr}, '${key}')`
      },
      col: (matExpr, colIdx) => {
        tslImports.add('element')
        tslImports.add('uint')
        return `element(${matExpr}, uint(${colIdx}))`
      },
      param: acquireUniform,
      uniform: (refId, type) => {
        if (!refId) return zeroValue(type)
        const builtin = findBuiltinUniformDef(refId)
        if (builtin) {
          if (builtin.type !== type) return zeroValue(type)
          if (builtin.name === 'time') return 'uniforms.seconds'
          tslImports.add(builtin.name)
          return builtin.name
        }
        const def = materialDefs?.uniforms?.find(u => u.id === refId)
        if (!def || def.type !== type) return zeroValue(type)
        return acquireMaterialUniform(def.id, def.name, type, uniformValueToLanes(def.value, type))
      },
      varying: (value, type, rawName, interpolation: VaryingInterpolation, sampling: VaryingSampling) => {
        if (isDerivativeProbe) return value
        tslImports.add('varying')
        const trimmed = rawName.trim()
        const safeName = trimmed ? sanitizeShaderIdent(trimmed, 'v_custom') : ''
        const base = safeName ? `varying(${value}, '${safeName}')` : `varying(${value})`
        const family = laneType(type)
        if (family === 'int' || family === 'uint') {
          return sampling === 'first' ? `${base}.setInterpolation('flat', 'first')` : base
        }
        if (interpolation === 'flat') {
          const sArg = sampling === 'first' || sampling === 'either' ? `, '${sampling}'` : ''
          return `${base}.setInterpolation('flat'${sArg})`
        }
        const sArg =
          sampling === 'center' || sampling === 'centroid' || sampling === 'sample' ? `, '${sampling}'` : ''
        if (interpolation === 'perspective' && !sArg) return base
        return `${base}.setInterpolation('${interpolation}'${sArg})`
      },
      attribute: (refId, type) => {
        if (!refId) return zeroValue(type)
        const def = resolveAttributeDef(refId, materialDefs?.attributes)
        if (!def || def.type !== type) return zeroValue(type)
        const safeName = sanitizeShaderIdent(def.name, '')
        if (!safeName) return zeroValue(type)
        if (posOverrideExpr && safeName === 'position' && type === 'color') {
          return posOverrideExpr
        }
        tslImports.add('attribute')
        return `attribute('${safeName}', '${tslTypeOf(type)}')`
      },
      math: (spec, args) => {
        const fnId = ensureMathOp(spec)
        const pairs = spec.inputs.map((inp, idx) => `${inp.key}: ${args[idx]!}`).join(', ')
        return emitVar(`${fnId}({ ${pairs} })`)
      },
      intrinsic: (kind, args, inputTypes, outputType) =>
        compileNativeIntrinsic(kind, args, inputTypes, outputType, {
          ops,
          call: (fn, ...fnArgs) => {
            tslImports.add(fn)
            return `${fn}(${fnArgs.join(', ')})`
          },
          bitcast: (val, targetType) => {
            tslImports.add('bitcast')
            return `bitcast(${val}, '${targetType}')`
          },
          scalarConst: scalarConstExpr,
        }),
      builtin: resolveBuiltinCode,
      dpdx: v => (stage === 'fragment' ? (tslImports.add('dFdx'), `dFdx(${asExpr(v)})`) : `(${asExpr(v)}).mul(0)`),
      dpdy: v => (stage === 'fragment' ? (tslImports.add('dFdy'), `dFdy(${asExpr(v)})`) : `(${asExpr(v)}).mul(0)`),
      sampleTexture: sampleTexCode,
      parallaxUV: (uvExpr, hExpr, dExpr) => {
        if (stage !== 'fragment') return uvExpr
        tslImports.add('parallaxDirection')
        return `(${uvExpr}).sub(parallaxDirection.xy.mul((${hExpr}).sub(0.5).mul(${dExpr})))`
      },
      shadeMaterial: shadeMaterialCode,
      add: bin('add'),
      sub: bin('sub'),
      mul: bin('mul'),
      div: bin('div'),
      min: bin('min'),
      max: bin('max'),
      pow: bin('pow'),
      step: bin('step'),
      mix: (a, b, t) => {
        tslImports.add('mix')
        return `mix(${asExpr(a)}, ${asExpr(b)}, ${asExpr(t)})`
      },
      clamp: (v, lo, hi) => {
        tslImports.add('clamp')
        return `clamp(${asExpr(v)}, ${asExpr(lo)}, ${asExpr(hi)})`
      },
      dot: (a, b) => {
        tslImports.add('dot')
        return `dot(${a}, ${b})`
      },
      normalize: v => {
        tslImports.add('normalize')
        return `normalize(${v})`
      },
      packNormal: nrm => {
        tslImports.add('packNormalToRGB')
        return `packNormalToRGB(${nrm})`
      },
      unpackNormal: rgb => {
        tslImports.add('unpackRGBToNormal')
        return `unpackRGBToNormal(${rgb})`
      },
      remap: (val, inLow, inHigh, outLow, outHigh, clamped) => {
        for (const sym of ['abs', 'add', 'sub', 'select']) tslImports.add(sym)
        const fn = clamped ? 'remapClamp' : 'remap'
        tslImports.add(fn)
        const safeHigh = emitVar(
          `select(abs(sub(${inHigh}, ${inLow})).lessThan(1e-5), add(${inLow}, 1e-5), ${inHigh})`,
        )
        return `${fn}(${val}, ${inLow}, ${safeHigh}, ${outLow}, ${outHigh})`
      },
      fract: una('fract'),
      floor: una('floor'),
      abs: una('abs'),
      sin: una('sin'),
      cos: una('cos'),
      radians: una('radians'),
      sqrt: una('sqrt'),
    }

    return { ops, statements }
  }

  function appendVertexStageCode(fragTarget: GNode, assignLines: string[]): void {
    const vIn = vertexTarget ? index.incoming.get(vertexTarget.id) : undefined
    const hasClipPort = Boolean(vertexTarget && vIn?.has('clipPosition'))
    const hasFragDisp =
      !hasClipPort &&
      isMaterialOutputKind(fragTarget.kind) &&
      Boolean(index.incoming.get(fragTarget.id)?.has('displacement'))
    if (!hasClipPort && !hasFragDisp) return

    const normalMode = String(vertexTarget?.params.normalMode ?? 'smooth')

    tslImports.add('positionGeometry')
    materialAssignments.push(`  const vv_p0 = positionGeometry.toVar()`)

    if (hasClipPort && vertexTarget) {
      tslImports.add('vec4')
      const evalClipSample = (posSampleExpr: string, isProbe: boolean): string => {
        const vert = createStagePrinter('vertex', posSampleExpr, isProbe)
        const vertSession = createCompileSession(index, vert.ops, 'uv()', 'uniforms.seconds')
        const vInputs = vertSession.createNodeInputs(vertexTarget.id)!
        const clipPosExpr = vInputs.input('clipPosition', 'vec4(0.0, 0.0, 0.0, 1.0)')
        materialAssignments.push(...vert.statements)
        const cVar = `vv_${++vertVarSeq}`
        materialAssignments.push(`  const ${cVar} = (${clipPosExpr}).toVar()`)
        return cVar
      }

      const baseClipExpr = evalClipSample('vv_p0', false)
      assignLines.push(`  material.vertexNode = ${baseClipExpr}`)

      if (normalMode === 'keep') return
      if (normalMode === 'flat') {
        tslImports.add('normalFlat')
        assignLines.push(`  material.normalNode = normalFlat.normalize()`)
        return
      }

      for (const sym of [
        'abs',
        'cameraProjectionMatrixInverse',
        'faceDirection',
        'length',
        'max',
        'normalLocal',
        'select',
        'transformNormalToView',
        'varying',
      ]) {
        tslImports.add(sym)
      }
      webgpuImports.add('type Node')
      materialAssignments.push(
        `  const vv_n0 = normalLocal.normalize().toVar()`,
        `  const vv_sel3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const vv_refUp = vv_sel3(abs(vv_n0.y).lessThan(0.92), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0))`,
        `  const vv_t0 = vv_refUp.cross(vv_n0).normalize().toVar()`,
        `  const vv_b0 = vv_n0.cross(vv_t0).normalize().toVar()`,
      )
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

    tslImports.add('normalLocal')
    materialAssignments.push(`  const vv_n0 = normalLocal.normalize().toVar()`)

    const evalDispSample = (posSampleExpr: string, isProbe: boolean): string => {
      const vert = createStagePrinter('vertex', posSampleExpr, isProbe)
      const vertSession = createCompileSession(index, vert.ops, 'uv()', 'uniforms.seconds')
      const fVertInputs = vertSession.createNodeInputs(fragTarget.id)!
      const hExpr = fVertInputs.scalar('displacement')
      const midExpr = fVertInputs.scalar('displacementMidlevel')
      const scExpr = fVertInputs.scalar('displacementScale')
      const curPosExpr = `(${posSampleExpr}).add(vv_n0.mul((${hExpr}).sub(${midExpr}).mul(${scExpr})))`
      materialAssignments.push(...vert.statements)
      const pVar = `vv_${++vertVarSeq}`
      materialAssignments.push(`  const ${pVar} = (${curPosExpr}).toVar()`)
      return pVar
    }

    const basePosExpr = evalDispSample('vv_p0', false)
    assignLines.push(`  material.positionNode = ${basePosExpr}`)

    if (normalMode === 'keep') return
    if (normalMode === 'flat') {
      tslImports.add('normalFlat')
      assignLines.push(`  material.normalNode = normalFlat.normalize()`)
      return
    }

    for (const sym of ['abs', 'faceDirection', 'length', 'max', 'select', 'transformNormalToView', 'varying']) {
      tslImports.add(sym)
    }
    webgpuImports.add('type Node')
    materialAssignments.push(
      `  const vv_sel3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
      `  const vv_refUp = vv_sel3(abs(vv_n0.y).lessThan(0.92), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0))`,
      `  const vv_t0 = vv_refUp.cross(vv_n0).normalize().toVar()`,
      `  const vv_b0 = vv_n0.cross(vv_t0).normalize().toVar()`,
    )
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

  const materialAssignments: string[] = []

  if (activeAggregate && target.kind === AGGREGATE_OUTPUT_KIND) {
    // ── 独立纯运算自定义聚合节点导出：生成无外部着色器依赖的可复用 TSL 函数模块 ──
    webgpuImports.add('type Node')
    const frag = createStagePrinter('fragment')
    const boundInputs = new Map<string, string>()
    const inputTypeFields: string[] = []
    for (const port of activeAggregate.inputs) {
      const safeKey = sanitizeShaderIdent(port.key, 'inPort')
      inputTypeFields.push(`${safeKey}?: Node`)
      const defaultLanes = uniformValueToLanes(port.defaultValue, port.type)
      const defExpr = (() => {
        const m = matrixSize(port.type)
        if (m) {
          tslImports.add(port.type)
          return `${port.type}(${defaultLanes.map(v => `float(${formatFloat(v)})`).join(', ')})`
        }
        const fam = laneType(port.type)
        const ctor = scalarCtorName[fam]
        tslImports.add(ctor)
        const fmtLane = (v: number) =>
          fam === 'bool'
            ? `bool(${Boolean(v)})`
            : fam === 'int'
              ? `int(${Math.trunc(v)})`
              : fam === 'uint'
                ? `uint(${Math.max(0, Math.trunc(v))})`
                : `float(${formatFloat(v)})`
        if (isScalarType(port.type)) return fmtLane(defaultLanes[0] ?? 0)
        const vCtor = vecCtorName[port.type as VectorType]
        tslImports.add(vCtor)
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

    tslImports.delete('uv')
    tslImports.delete('uniform')
    const sortedTsl = [...tslImports].sort()
    const sortedWebgpu = [...webgpuImports].sort()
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
    if (helperDecls.length > 0) lines.push(...helperDecls, ``)
    if (opDecls.length > 0) lines.push(...opDecls, ``)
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

  if (isMaterialOutputKind(target.kind)) {
    const isMrt = target.kind === 'mrtOutput'
    const alphaMode = String(target.params.alphaMode ?? 'opaque')
    const side = String(target.params.side ?? 'front')
    const toneMapped = target.params.toneMapped !== false
    const wireframe = Boolean(target.params.wireframe)

    const frag = createStagePrinter('fragment')
    const fragSession = createCompileSession(index, frag.ops, 'uv()', 'uniforms.seconds')
    const inputs = fragSession.createNodeInputs(target.id)!

    const hasColor = inputs.connected('color')
    const rawColorExpr = hasColor ? inputs.color('color', 'vec3(0.0)') : 'vec3(0.0)'

    const assignLines: string[] = []

    if (useNativePbrFastPath && nativeCapture.spec !== null) {
      // ── 快路径：导出原生 MeshStandardNodeMaterial / MeshPhysicalNodeMaterial ──
      const spec = nativeCapture.spec
      const ctorName = spec.model === 'physical' ? 'MeshPhysicalNodeMaterial' : 'MeshStandardNodeMaterial'
      webgpuImports.add(ctorName)
      acceptsEnvMapOption = true
      tslImports.add('clamp')
      tslImports.add('max')
      tslImports.add('sRGBTransferEOTF')

      assignLines.push(`  const material = new ${ctorName}()`)
      if (side === 'double') {
        webgpuImports.add('DoubleSide')
        assignLines.push(`  material.side = DoubleSide`)
      } else if (side === 'back') {
        webgpuImports.add('BackSide')
        assignLines.push(`  material.side = BackSide`)
      }
      if (wireframe) assignLines.push(`  material.wireframe = true`)
      if (spec.flatShading) assignLines.push(`  material.flatShading = true`)

      const envIntensityNum = Number(directMatNode?.params.envMapIntensity ?? 1)
      const baseEnvIntensity = Number.isFinite(envIntensityNum) ? Math.max(0, envIntensityNum) : 1
      const defaultSceneEnv = Number.isFinite(defaultEnvIntensity) ? Math.max(0, defaultEnvIntensity) : 1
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
          tslImports.add('normalMap')
          const sc = spec.normalScale ? `float(${spec.normalScale})` : 'float(1.0)'
          nExpr = `normalMap(${spec.normal}, vec2(${sc}, ${sc})).normalize()`
        } else {
          const baseN = spec.flatShading
            ? (tslImports.add('normalFlat'), 'normalFlat.normalize()')
            : (tslImports.add('normalView'), 'normalView.normalize()')
          nExpr = baseN
        }
        if (spec.height) {
          needsBumpHelperOnly = true
          webgpuImports.add('type Node')
          for (const sym of ['dFdx', 'dFdy', 'faceDirection', 'positionView']) tslImports.add(sym)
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
            tslImports.add('normalMap')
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
          if (spec.dispersion) {
            assignLines.push(`  material.dispersionNode = max(float(${spec.dispersion}), 0.0)`)
          }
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
          if (spec.iridescenceIOR) {
            assignLines.push(`  material.iridescenceIORNode = max(float(${spec.iridescenceIOR}), 1.0)`)
          }
          if (spec.iridescenceThickness) {
            assignLines.push(`  material.iridescenceThicknessNode = max(float(${spec.iridescenceThickness}), 0.0)`)
          }
        }
        if (spec.anisotropy) {
          tslImports.add('cos')
          tslImports.add('sin')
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

      if (alphaMode === 'blend') {
        const opExpr = inputs.scalar('opacity')
        assignLines.push(`  material.transparent = true`)
        assignLines.push(`  material.depthWrite = false`)
        assignLines.push(`  material.opacityNode = (${opExpr}).clamp()`)
      } else if (alphaMode === 'mask') {
        const opExpr = inputs.scalar('opacity')
        const cutExpr = inputs.scalar('alphaCutoff')
        assignLines.push(`  material.opacityNode = (${opExpr}).clamp()`)
        assignLines.push(`  material.alphaTestNode = (${cutExpr}).clamp()`)
      }
    } else {
      // ── 可组合多材质混编或 MRT 多目标路径 ──
      webgpuImports.add('MeshBasicNodeMaterial')
      assignLines.push(`  const material = new MeshBasicNodeMaterial()`)

      if (side === 'double') {
        webgpuImports.add('DoubleSide')
        assignLines.push(`  material.side = DoubleSide`)
      } else if (side === 'back') {
        webgpuImports.add('BackSide')
        assignLines.push(`  material.side = BackSide`)
      }
      if (wireframe) {
        assignLines.push(`  material.wireframe = true`)
      }

      if (!hasColor) {
        assignLines.push(`  material.colorNode = vec3(0.0)`)
        assignLines.push(`  material.toneMapped = false`)
      } else if (toneMapped) {
        assignLines.push(`  material.colorNode = (${rawColorExpr}).max(0)`)
        assignLines.push(`  material.toneMapped = true`)
      } else {
        tslImports.add('sRGBTransferEOTF')
        assignLines.push(`  material.colorNode = sRGBTransferEOTF((${rawColorExpr}).clamp(0, 1))`)
        assignLines.push(`  material.toneMapped = false`)
      }

      let alphaExpr = 'float(1)'
      if (hasColor && alphaMode === 'blend') {
        const opExpr = inputs.scalar('opacity')
        alphaExpr = `(${opExpr}).clamp()`
        assignLines.push(`  material.transparent = true`)
        assignLines.push(`  material.depthWrite = false`)
        assignLines.push(`  material.opacityNode = ${alphaExpr}`)
      } else if (hasColor && alphaMode === 'mask') {
        const opExpr = inputs.scalar('opacity')
        const cutExpr = inputs.scalar('alphaCutoff')
        alphaExpr = `(${opExpr}).clamp()`
        assignLines.push(`  material.opacityNode = ${alphaExpr}`)
        assignLines.push(`  material.alphaTestNode = (${cutExpr}).clamp()`)
      } else if (inputs.connected('opacity')) {
        alphaExpr = `(${inputs.scalar('opacity')}).clamp()`
      }

      if (isMrt) {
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
          tslImports.add('mrt')
          tslImports.add('vec4')
          assignLines.push(
            `  // 绑定至多附件 RenderTarget（textures 依次命名为 'output' / 'mrt1' / 'mrt2' / 'mrt3'）时单遍写出全部通道`,
          )
          assignLines.push(`  material.mrtNode = mrt({`)
          assignLines.push(mrtEntries.join(',\n'))
          assignLines.push(`  })`)
        }
      }
    }

    materialAssignments.push(...frag.statements)
    appendVertexStageCode(target, assignLines)
    materialAssignments.push(...assignLines)
  }

  let shadeHelperLines: string[] = []
  if (flags.used) {
    shadeHelperLines = buildExportedShadeHelperLines(flags, tslImports, webgpuImports)
  } else if (needsBumpHelperOnly) {
    shadeHelperLines = buildBumpHelperLines()
  }

  if (textureParams.size > 0 || acceptsEnvMapOption) {
    webgpuImports.add('type Texture')
  }

  const sortedTsl = [...tslImports].sort()
  const sortedWebgpu = [...webgpuImports].sort()
  const lines: string[] = [
    `/**`,
    ` * 由繁星（Starry Studio）自动导出的原生 Three.js WebGPU TSL / MRT 材质模块`,
    ` * 项目名称：${sanitizeCommentLine(projectName)}`,
    ` */`,
    ``,
    `import { ${sortedTsl.join(', ')} } from 'three/tsl'`,
    `import { ${sortedWebgpu.join(', ')} } from 'three/webgpu'`,
    ``,
  ]

  if (helperDecls.length > 0) {
    lines.push(...helperDecls, ``)
  }
  if (opDecls.length > 0) {
    lines.push(...opDecls, ``)
  }
  if (shadeHelperLines.length > 0) {
    lines.push(...shadeHelperLines, ``)
  }

  const optionFields: string[] = []
  if (textureParams.size > 0) {
    optionFields.push(
      `textures?: Partial<Record<${[...textureParams].map(k => `'${k}'`).join(' | ')}, Texture>>`,
    )
  }
  if (acceptsEnvMapOption) {
    optionFields.push(`envMap?: Texture`, `envMapIntensity?: number`)
  }
  const paramSig = optionFields.length > 0 ? `options: { ${optionFields.join('; ')} } = {}` : ''

  lines.push(`/** 创建材质实例及其关联的可实时更新 Uniform 句柄。 */`)
  lines.push(`export function createStarryMaterial(${paramSig}) {`)
  if (textureParams.size > 0) {
    lines.push(`  const textures = options.textures ?? {}`)
  }
  lines.push(`  const uniforms = {`)
  lines.push(`    seconds: uniform(0),`)
  if (flags.used) {
    const defaultSceneEnv = Number.isFinite(defaultEnvIntensity) ? Math.max(0, defaultEnvIntensity) : 1
    lines.push(
      `    envMapIntensity: uniform(Math.max(0, options.envMapIntensity ?? ${formatFloat(defaultSceneEnv)})),`,
    )
  }
  for (const decl of uniformMap.values()) {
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

function buildBumpHelperLines(): string[] {
  return [
    `function perturbProceduralBump(heightNode: Node, bumpScaleNode: Node, baseNormal: Node<'vec3'>): Node<'vec3'> {`,
    `  const dHx = dFdx(float(heightNode)).mul(float(bumpScaleNode))`,
    `  const dHy = dFdy(float(heightNode)).mul(float(bumpScaleNode))`,
    `  const vSigmaX = dFdx(positionView)`,
    `  const vSigmaY = dFdy(positionView)`,
    `  const vN = baseNormal.normalize()`,
    `  const r1 = vSigmaY.cross(vN)`,
    `  const r2 = vN.cross(vSigmaX)`,
    `  const fDet = vSigmaX.dot(r1).mul(faceDirection)`,
    `  const vGrad = fDet.sign().mul(dHx.mul(r1).add(dHy.mul(r2)))`,
    `  return fDet.abs().max(1e-7).mul(vN).sub(vGrad).normalize()`,
    `}`,
  ]
}

/**
 * 按需拼装与 `ThreeBsdfPort.ts` / `MaterialLighting.ts` 1:1 对齐的可组合 TSL 物理光学辅助代码。
 * 仅内联当前图中实际用到的光学子模块，兼顾视窗像素级一致性与导出源码紧凑可读。
 */
function buildExportedShadeHelperLines(
  flags: ShadeFeatureFlags,
  tslImports: Set<string>,
  webgpuImports: Set<string>,
): string[] {
  webgpuImports.add('type Node')
  webgpuImports.add('type Texture')
  for (const sym of [
    'abs',
    'bitangentView',
    'BRDF_Lambert',
    'cameraViewMatrix',
    'cameraWorldMatrix',
    'clamp',
    'float',
    'length',
    'max',
    'mix',
    'normalFlat',
    'normalView',
    'pmremTexture',
    'positionView',
    'reflect',
    'select',
    'smoothstep',
    'sRGBTransferEOTF',
    'tangentView',
    'unpackRGBToNormal',
    'vec2',
    'vec3',
  ]) {
    tslImports.add(sym)
  }

  const out: string[] = [
    `const STARRY_PI = Math.PI`,
    `const STARRY_INV_PI = 1 / Math.PI`,
    `const STARRY_EPS = 1e-6`,
    ``,
    `function buildOrthoTangentFrameView(baseN: Node<'vec3'>): { t: Node<'vec3'>; b: Node<'vec3'> } {`,
    `  const selF = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>`,
    `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
    `  const rawT = tangentView as unknown as Node<'vec3'>`,
    `  const rawB = bitangentView as unknown as Node<'vec3'>`,
    `  const projT = rawT.sub(baseN.mul(baseN.dot(rawT)))`,
    `  const projLen = length(projT)`,
    `  const refUp = selV3(abs(baseN.y).lessThan(0.92), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0))`,
    `  const t = selV3(projLen.greaterThan(1e-4), projT.div(max(projLen, 1e-4)), refUp.cross(baseN).normalize())`,
    `  const sign = selF(baseN.cross(rawT).dot(rawB).lessThan(0.0), float(-1.0), float(1.0))`,
    `  const b = baseN.cross(t).mul(sign).normalize()`,
    `  return { t, b }`,
    `}`,
    `function applyOrthoTangentNormal(rawNormal: Node, scale: Node<'float'>, baseN: Node<'vec3'>): Node<'vec3'> {`,
    `  const mapN = unpackRGBToNormal(rawNormal as Node<'vec3'>)`,
    `  const { t, b } = buildOrthoTangentFrameView(baseN)`,
    `  return t.mul(mapN.x.mul(scale)).add(b.mul(mapN.y.mul(scale))).add(baseN.mul(mapN.z)).normalize()`,
    `}`,
  ]

  if (flags.hasPbr || flags.hasPhong || flags.hasClearcoat || flags.hasIridescence) {
    tslImports.add('F_Schlick')
    out.push(
      ``,
      `const fSchlickVec3 = (f0: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>) => F_Schlick({ f0, f90, dotVH }) as unknown as Node<'vec3'>`,
    )
  }
  if (flags.hasClearcoat || flags.hasIridescence) {
    tslImports.add('F_Schlick')
    out.push(
      `const fSchlickFloat = (f0: Node<'float'>, f90: Node<'float'>, dotVH: Node<'float'>) => F_Schlick({ f0, f90, dotVH }) as unknown as Node<'float'>`,
    )
  }

  if (flags.hasHeightBump) {
    for (const sym of ['dFdx', 'dFdy', 'faceDirection', 'positionView']) tslImports.add(sym)
    out.push(``, ...buildBumpHelperLines())
  }

  if (flags.hasEnvCombine) {
    out.push(
      ``,
      `function applyBasicEnvCombine(outgoing: Node<'vec3'>, envColor: Node<'vec3'>, weight: Node<'float'>, mode: 'multiply' | 'mix' | 'add' = 'multiply'): Node<'vec3'> {`,
      `  const w = clamp(weight, 0.0, 1.0)`,
      `  if (mode === 'add') return outgoing.add(envColor.mul(w))`,
      `  if (mode === 'mix') return mix(outgoing, envColor, w)`,
      `  return mix(outgoing, outgoing.mul(envColor), w)`,
      `}`,
    )
  }

  if (flags.hasPhong) {
    tslImports.add('pow')
    out.push(
      ``,
      `function brdfBlinnPhong(lDir: Node<'vec3'>, nV: Node<'vec3'>, vV: Node<'vec3'>, specColor: Node<'vec3'>, shininess: Node<'float'>): Node<'vec3'> {`,
      `  const h = lDir.add(vV).normalize()`,
      `  const dotNH = nV.dot(h).clamp()`,
      `  const dotVH = vV.dot(h).clamp()`,
      `  return fSchlickVec3(specColor, float(1.0), dotVH).mul(0.25).mul(shininess.mul(0.5).add(1.0).mul(STARRY_INV_PI).mul(pow(dotNH, shininess)))`,
      `}`,
    )
  }

  if (flags.hasToon) {
    tslImports.add('fwidth')
    tslImports.add('select')
    out.push(
      ``,
      `function getToonGradientIrradiance(nV: Node<'vec3'>, lDir: Node<'vec3'>, steps: Node<'float'>, shadowTint: Node<'vec3'>): Node<'vec3'> {`,
      `  const coord = nV.dot(lDir).mul(0.5).add(0.5)`,
      `  const fw = fwidth(coord).mul(0.5).clamp(0.001, 0.2)`,
      `  const twoStep = smoothstep(float(0.7).sub(fw), float(0.7).add(fw), coord)`,
      `  const nSteps = max(steps, 2.0)`,
      `  const scaled = coord.mul(nSteps)`,
      `  const idx = scaled.floor()`,
      `  const aa = fwidth(scaled).mul(0.5).clamp(0.002, 0.25)`,
      `  const multiStep = idx.add(smoothstep(float(0.5).sub(aa), float(0.5).add(aa), scaled.sub(idx))).div(max(nSteps.sub(1.0), 1.0)).clamp(0.0, 1.0)`,
      `  const t = (select as unknown as (c: Node, a: Node, b: Node) => Node<'float'>)(steps.lessThanEqual(2.01), twoStep, multiStep)`,
      `  return mix(shadowTint, vec3(1.0), t)`,
      `}`,
    )
  }

  if (flags.hasPbr) {
    for (const sym of [
      'abs',
      'D_GGX',
      'dFdx',
      'dFdy',
      'DFGLUT',
      'EnvironmentBRDF',
      'exp2',
      'min',
      'normalViewGeometry',
      'pow',
      'pow2',
      'pow4',
      'V_GGX_SmithCorrelated',
    ]) {
      tslImports.add(sym)
    }

    out.push(
      ``,
      `const sampleDfgLut = (roughness: Node<'float'>, dotNV: Node<'float'>) => DFGLUT({ roughness, dotNV }) as unknown as Node<'vec2'>`,
      `function environmentBrdf(dotNV: Node<'float'>, specColor: Node<'vec3'>, specF90: Node<'float'>, roughness: Node<'float'>, preDfg?: Node<'vec2'>): Node<'vec3'> {`,
      `  if (!preDfg) return EnvironmentBRDF({ dotNV, specularColor: specColor, specularF90: specF90, roughness }) as unknown as Node<'vec3'>`,
      `  return specColor.mul(preDfg.x).add(vec3(specF90).mul(preDfg.y))`,
      `}`,
      `function getThreeRoughness(roughnessInput: Node<'float'>, geomNormalView?: Node<'vec3'>): Node<'float'> {`,
      `  const refN = geomNormalView ?? normalViewGeometry`,
      `  const dxy = max(abs(dFdx(refN)), abs(dFdy(refN)))`,
      `  const geoRough = max(max(dxy.x, dxy.y), dxy.z)`,
      `  return min(roughnessInput.max(0.045).add(geoRough), 1.0)`,
      `}`,
      `function computeMultiscattering(dfg: Node<'vec2'>, specF90: Node<'float'>, f0: Node<'vec3'>, iridW?: Node<'float'>, iridF0?: Node<'vec3'>) {`,
      `  const Fr = iridW && iridF0 ? mix(f0, iridF0, iridW) : f0`,
      `  const FssEss = Fr.mul(dfg.x).add(vec3(specF90).mul(dfg.y))`,
      `  const Ess = dfg.x.add(dfg.y)`,
      `  const Ems = Ess.oneMinus()`,
      `  const Favg = Fr.add(Fr.oneMinus().mul(0.047619))`,
      `  const Fms = FssEss.mul(Favg).div(max(Ems.mul(Favg).oneMinus(), STARRY_EPS))`,
      `  return { singleScatter: FssEss, multiScatter: Fms.mul(Ems) }`,
      `}`,
    )

    if (flags.hasAnisotropy) {
      for (const sym of [
        'bitangentView',
        'cos',
        'D_GGX_Anisotropic',
        'length',
        'select',
        'sin',
        'tangentView',
        'V_GGX_SmithCorrelated_Anisotropic',
      ]) {
        tslImports.add(sym)
      }
      out.push(
        `interface AnisotropyFrame { strength: Node<'float'>; alphaT: Node<'float'>; tView: Node<'vec3'>; bView: Node<'vec3'>; bentNormalView: Node<'vec3'> }`,
        `function buildAnisotropyFrame(anisoStrength: Node<'float'>, anisoRot: Node<'float'>, roughness: Node<'float'>, nView: Node<'vec3'>, vView: Node<'vec3'>): AnisotropyFrame {`,
        `  const selVec2 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec2'>`,
        `  const selVec3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const { t: tBase, b: bBase } = buildOrthoTangentFrameView(nView)`,
        `  const rawVec = vec2(cos(anisoRot), sin(anisoRot)).mul(anisoStrength)`,
        `  const len = length(rawVec)`,
        `  const dir = selVec2(len.equal(0.0), vec2(1.0, 0.0), rawVec.div(max(len, STARRY_EPS)))`,
        `  const strength = len.saturate()`,
        `  const alphaT = mix(pow2(roughness), float(1.0), pow2(strength))`,
        `  const tView = tBase.mul(dir.x).add(bBase.mul(dir.y)).normalize()`,
        `  const bView = bBase.mul(dir.x).sub(tBase.mul(dir.y)).normalize()`,
        `  const bentRaw = bView.cross(vView).cross(bView)`,
        `  const bentLen = length(bentRaw)`,
        `  let bent = selVec3(bentLen.greaterThan(STARRY_EPS), bentRaw.div(max(bentLen, STARRY_EPS)), nView)`,
        `  const weight = pow2(pow2(strength.mul(roughness.oneMinus()).oneMinus()))`,
        `  bent = mix(bent, nView, weight).normalize()`,
        `  return { strength, alphaT, tView, bView, bentNormalView: bent }`,
        `}`,
      )
    }

    out.push(
      `function brdfGgx(lDir: Node<'vec3'>, nView: Node<'vec3'>, vView: Node<'vec3'>, f0: Node<'vec3'>, f90: Node<'float'>, roughness: Node<'float'>, iridW?: Node<'float'>, iridF?: Node<'vec3'>${flags.hasAnisotropy ? ', aniso?: AnisotropyFrame' : ''}): Node<'vec3'> {`,
      `  const alpha = pow2(roughness.max(0.045))`,
      `  const h = lDir.add(vView).normalize()`,
      `  const dotNL = nView.dot(lDir).clamp()`,
      `  const dotNV = nView.dot(vView).clamp()`,
      `  const dotNH = nView.dot(h).clamp()`,
      `  const dotVH = vView.dot(h).clamp()`,
      `  let F = fSchlickVec3(f0, f90, dotVH)`,
      `  if (iridW && iridF) F = mix(F, iridF, iridW)`,
      ...(flags.hasAnisotropy
        ? [
            `  if (aniso) {`,
            `    const aT = max(aniso.alphaT, alpha)`,
            `    const dotTL = aniso.tView.dot(lDir), dotTV = aniso.tView.dot(vView), dotTH = aniso.tView.dot(h)`,
            `    const dotBL = aniso.bView.dot(lDir), dotBV = aniso.bView.dot(vView), dotBH = aniso.bView.dot(h)`,
            `    const V = V_GGX_SmithCorrelated_Anisotropic({ alphaT: aT, alphaB: alpha, dotTV, dotBV, dotTL, dotBL, dotNV, dotNL }) as unknown as Node<'float'>`,
            `    const D = D_GGX_Anisotropic({ alphaT: aT, alphaB: alpha, dotNH, dotTH, dotBH }) as unknown as Node<'float'>`,
            `    return F.mul(V).mul(D)`,
            `  }`,
          ]
        : []),
      `  const V = V_GGX_SmithCorrelated({ alpha, dotNL, dotNV }) as unknown as Node<'float'>`,
      `  const D = D_GGX({ alpha, dotNH }) as unknown as Node<'float'>`,
      `  return F.mul(V).mul(D)`,
      `}`,
    )

    if (flags.hasEon) {
      tslImports.add('BRDF_EON')
      tslImports.add('EON_DirectionalAlbedo')
    }

    if (flags.hasIridescence) {
      for (const sym of ['cos', 'exp', 'mat3', 'pow2', 'Schlick_to_F0', 'select', 'smoothstep', 'sqrt']) {
        tslImports.add(sym)
      }
      out.push(
        `const XYZ_TO_REC709 = mat3(3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252)`,
        `const schlickToF0 = (f: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>) => (Schlick_to_F0 as unknown as (a: { f: Node; f90: Node; dotVH: Node }) => Node<'vec3'>)({ f, f90, dotVH })`,
        `function evalSensitivity(opd: Node<'float'>, shift: Node<'vec3'>): Node<'vec3'> {`,
        `  const phase = opd.mul(2.0 * STARRY_PI * 1.0e-9)`,
        `  const val = vec3(5.4856e-13, 4.4201e-13, 5.2481e-13), pos = vec3(1.681e6, 1.7953e6, 2.2084e6), variance = vec3(4.3278e9, 9.3046e9, 6.6121e9)`,
        `  const xLobe = float(${9.747e-14 * Math.sqrt(2.0 * Math.PI * 4.5282e9)}).mul(cos(phase.mul(2.2399e6).add(shift.x))).mul(exp(pow2(phase).mul(-4.5282e9)))`,
        `  let xyz = val.mul(sqrt(variance.mul(2.0 * STARRY_PI))).mul(cos(pos.mul(phase).add(shift))).mul(exp(pow2(phase).negate().mul(variance)))`,
        `  xyz = vec3(xyz.x.add(xLobe), xyz.y, xyz.z).div(1.0685e-7)`,
        `  return XYZ_TO_REC709.mul(xyz) as unknown as Node<'vec3'>`,
        `}`,
        `function evalThreeIridescence(outsideIOR: Node<'float'>, eta2: Node<'float'>, cosTheta1: Node<'float'>, thinFilmThickness: Node<'float'>, baseF0: Node<'vec3'>): Node<'vec3'> {`,
        `  const selF = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>`,
        `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const iridIOR = mix(outsideIOR, eta2, smoothstep(0.0, 0.03, thinFilmThickness))`,
        `  const sinTheta2Sq = pow2(outsideIOR.div(max(iridIOR, 1e-4))).mul(pow2(cosTheta1).oneMinus())`,
        `  const cosTheta2Sq = sinTheta2Sq.oneMinus(), cosTheta2 = sqrt(max(cosTheta2Sq, 0.0))`,
        `  const R0 = pow2(iridIOR.sub(outsideIOR).div(iridIOR.add(outsideIOR)))`,
        `  const R12 = fSchlickFloat(R0, float(1.0), cosTheta1), T121 = R12.oneMinus()`,
        `  const phi12 = selF(iridIOR.lessThan(outsideIOR), float(STARRY_PI), float(0.0)), phi21 = float(STARRY_PI).sub(phi12)`,
        `  const sqrtF0 = sqrt(clamp(baseF0, 0.0, 0.9999))`,
        `  const baseIOR = vec3(1.0).add(sqrtF0).div(max(vec3(1.0).sub(sqrtF0), vec3(1e-4)))`,
        `  const inc = vec3(iridIOR), R1 = pow2(baseIOR.sub(inc).div(baseIOR.add(inc)))`,
        `  const R23 = fSchlickVec3(R1, float(1.0), cosTheta2)`,
        `  const phi23 = vec3(selF(baseIOR.x.lessThan(iridIOR), float(STARRY_PI), float(0.0)), selF(baseIOR.y.lessThan(iridIOR), float(STARRY_PI), float(0.0)), selF(baseIOR.z.lessThan(iridIOR), float(STARRY_PI), float(0.0)))`,
        `  const opd = iridIOR.mul(thinFilmThickness).mul(cosTheta2).mul(2.0), phi = vec3(phi21).add(phi23)`,
        `  const R123 = clamp(R23.mul(R12), 1e-5, 0.9999), r123 = sqrt(R123), Rs = R23.mul(pow2(T121)).div(vec3(1.0).sub(R123))`,
        `  const C0 = Rs.add(R12), CmBase = Rs.sub(T121), Cm1 = CmBase.mul(r123), Cm2 = Cm1.mul(r123)`,
        `  const I = C0.add(Cm1.mul(evalSensitivity(opd, phi).mul(2.0))).add(Cm2.mul(evalSensitivity(opd.mul(2.0), phi.mul(2.0)).mul(2.0))).max(vec3(0.0))`,
        `  return selV3(cosTheta2Sq.lessThan(0.0), vec3(1.0), I)`,
        `}`,
      )
    }

    if (flags.hasSheen) {
      for (const sym of ['exp', 'pow', 'pow2']) tslImports.add(sym)
      out.push(
        `function brdfSheen(lDir: Node<'vec3'>, nV: Node<'vec3'>, vV: Node<'vec3'>, sColor: Node<'vec3'>, sRough: Node<'float'>): Node<'vec3'> {`,
        `  const h = lDir.add(vV).normalize(), dotNL = nV.dot(lDir).clamp(), dotNV = nV.dot(vV).clamp(), dotNH = nV.dot(h).clamp()`,
        `  const alpha = pow2(clamp(sRough, 0.04, 1.0)), invA = float(1.0).div(alpha)`,
        `  const D = float(2.0).add(invA).mul(pow(max(pow2(dotNH).oneMinus(), 0.0078125), invA.mul(0.5))).div(2.0 * STARRY_PI)`,
        `  const V = clamp(float(1.0).div(max(float(4.0).mul(dotNL.add(dotNV).sub(dotNL.mul(dotNV))), STARRY_EPS)), 0.0, 1.0)`,
        `  return sColor.mul(D.mul(V))`,
        `}`,
        `function iblSheenBrdf(nV: Node<'vec3'>, dirV: Node<'vec3'>, sRough: Node<'float'>): Node<'float'> {`,
        `  const dotNV = nV.dot(dirV).saturate(), r = clamp(sRough, 0.04, 1.0), r2 = r.mul(r), rInv = r.add(0.1).reciprocal()`,
        `  const a = float(-1.9362).add(r.mul(1.0678)).add(r2.mul(0.4573)).sub(rInv.mul(0.8469))`,
        `  const b = float(-0.6014).add(r.mul(0.5538)).sub(r2.mul(0.467)).sub(rInv.mul(0.1255))`,
        `  return exp(a.mul(dotNV).add(b)).saturate()`,
        `}`,
      )
    }

    if (flags.hasTransmission) {
      for (const sym of ['element', 'exp', 'length', 'log', 'modelWorldMatrix', 'refract', 'select', 'uint']) {
        tslImports.add(sym)
      }
      out.push(
        `function applyIorToRoughness(r: Node<'float'>, ior: Node<'float'>): Node<'float'> {`,
        `  return r.mul(clamp(ior.mul(2.0).sub(2.0), 0.0, 1.0))`,
        `}`,
        `function volumeAttenuation(dist: Node<'float'>, attColor: Node<'vec3'>, attDist: Node<'float'>): Node<'vec3'> {`,
        `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const coeff = log(max(attColor, vec3(1e-4))).negate().div(max(attDist, 1e-4))`,
        `  return selV3(attDist.greaterThan(0.0), exp(coeff.negate().mul(dist)), vec3(1.0))`,
        `}`,
        `function getVolumeTransmissionRay(nW: Node<'vec3'>, vW: Node<'vec3'>, thick: Node<'float'>, ior: Node<'float'>): Node<'vec3'> {`,
        `  const matCol = element as unknown as (m: Node, idx: Node) => Node<'vec4'>`,
        `  const refr = refract(vW.negate(), nW.normalize(), float(1.0).div(max(ior, 1.0001)))`,
        `  const scale = vec3(length(matCol(modelWorldMatrix, uint(0)).xyz), length(matCol(modelWorldMatrix, uint(1)).xyz), length(matCol(modelWorldMatrix, uint(2)).xyz))`,
        `  return refr.normalize().mul(thick.mul(scale))`,
        `}`,
      )
    }
  }

  out.push(
    ``,
    `interface StarryShadeSpec {`,
    `  model: 'basic' | 'lambert' | 'phong' | 'toon' | 'standard' | 'physical'`,
    `  baseColor: Node`,
    `  flatShading?: boolean`,
    `  normal?: Node`,
    `  normalScale?: Node`,
    `  height?: Node`,
    `  bumpScale?: Node`,
    `  emissive?: Node`,
    `  emissiveIntensity?: Node`,
    `  ao?: Node`,
    `  envMapIntensity?: Node`,
    `  envCombine?: 'multiply' | 'mix' | 'add'`,
    `  specular?: Node`,
    `  shininess?: Node`,
    `  specularStrength?: Node`,
    `  reflectivity?: Node`,
    `  shadowTint?: Node`,
    `  steps?: Node`,
    `  rimStrength?: Node`,
    `  metallic?: Node`,
    `  roughness?: Node`,
    `  diffuseRoughness?: Node`,
    `  clearcoat?: Node`,
    `  clearcoatRoughness?: Node`,
    `  clearcoatNormal?: Node`,
    `  clearcoatNormalScale?: Node`,
    `  transmission?: Node`,
    `  ior?: Node`,
    `  thickness?: Node`,
    `  attenuationColor?: Node`,
    `  attenuationDistance?: Node`,
    `  dispersion?: Node`,
    `  sheen?: Node`,
    `  sheenColor?: Node`,
    `  sheenRoughness?: Node`,
    `  iridescence?: Node`,
    `  iridescenceIOR?: Node`,
    `  iridescenceThickness?: Node`,
    `  anisotropy?: Node`,
    `  anisotropyRotation?: Node`,
    `  specularIntensity?: Node`,
    `  specularColor?: Node`,
    `  retroreflectivity?: Node`,
    `}`,
    ``,
    `/** 与 Three.js 0.187.0 原生光学管线 1:1 对齐的可组合材质节点着色求值器。 */`,
    `function shadeStarryMaterial(spec: StarryShadeSpec, envMap?: Texture, sceneEnvIntensity: Node<'float'> = float(1.0)): Node<'vec3'> {`,
    `  const toLinear = (n: Node) => sRGBTransferEOTF((n as Node<'vec3'>).max(0)) as Node<'vec3'>`,
    `  const toViewDir = (wx: number, wy: number, wz: number) => vec3(wx, wy, wz).transformDirection(cameraViewMatrix).normalize()`,
    `  const toWorldDir = (vd: Node<'vec3'>) => vd.transformDirection(cameraWorldMatrix).normalize()`,
    `  const envScale = max(sceneEnvIntensity, 0.0)`,
    `  const sampleEnv = (wd: Node<'vec3'>, r: Node<'float'>): Node<'vec3'> => {`,
    `    if (envMap) return (pmremTexture(envMap, wd, r) as unknown as Node<'vec3'>).mul(envScale)`,
    `    const d = wd.normalize()`,
    `    const sky = mix(vec3(0.08, 0.09, 0.1), vec3(0.55, 0.62, 0.72), d.y.mul(0.5).add(0.5))`,
    `    const keyBox = smoothstep(float(0.62), float(0.95), d.dot(vec3(-0.4903, 0.6345, 0.6056))).mul(vec3(3.4, 3.3, 3.1))`,
    `    const rimBox = smoothstep(float(0.68), float(0.96), d.dot(vec3(0.6691, 0.3874, -0.6339))).mul(vec3(1.6, 1.9, 2.3))`,
    `    return mix(sky.add(keyBox).add(rimBox), sky.mul(1.25), clamp(r, 0.0, 1.0)).mul(envScale)`,
    `  }`,
    `  if (spec.model === 'basic') {`,
    `    const aoB = spec.ao ? clamp(float(spec.ao), 0.0, 1.0) : float(1.0)`,
    `    const baseOut = toLinear(spec.baseColor).mul(aoB)`,
    ...(flags.hasEnvCombine
      ? [
          `    if (!spec.reflectivity) return baseOut`,
          `    const nVB = normalView.normalize(), vVB = positionView.negate().normalize()`,
          `    const bEnvInt = spec.envMapIntensity ? max(float(spec.envMapIntensity), 0.0) : float(1.0)`,
          `    const envC = sampleEnv(toWorldDir(reflect(vVB.negate(), nVB)), float(0.045)).mul(bEnvInt)`,
          `    return applyBasicEnvCombine(baseOut, envC, float(spec.reflectivity), spec.envCombine ?? 'multiply')`,
        ]
      : [`    return baseOut`]),
    `  }`,
    `  const geomNormalView: Node<'vec3'> = (spec.flatShading ? normalFlat.normalize() : normalView.normalize()).toVar()`,
    `  let nView: Node<'vec3'> = geomNormalView`,
    `  const nScale = spec.normalScale ? float(spec.normalScale) : float(1.0)`,
    `  if (spec.normal) nView = applyOrthoTangentNormal(spec.normal, nScale, geomNormalView)`,
    ...(flags.hasHeightBump
      ? [`  if (spec.height) nView = perturbProceduralBump(spec.height, spec.bumpScale ?? float(0.25), nView)`]
      : []),
    `  const vView = positionView.negate().normalize()`,
    `  const dotNV = clamp(nView.dot(vView), 0.0, 1.0)`,
    `  const nWorld = toWorldDir(nView)`,
    `  const diffuseColor = toLinear(spec.baseColor)`,
    `  const emissive = spec.emissive ? toLinear(spec.emissive).mul(max(float(spec.emissiveIntensity ?? float(1.0)), 0.0)) : vec3(0.0)`,
    `  const ambientOcclusion = spec.ao ? clamp(float(spec.ao), 0.0, 1.0) : float(1.0)`,
    `  const envIntensity = spec.envMapIntensity ? max(float(spec.envMapIntensity), 0.0) : float(1.0)`,
    `  const lights = [`,
    `    { dir: toViewDir(-0.4902903, 0.6344933, 0.6056527), color: vec3(2.1, 2.00809, 1.86485) },`,
    `    { dir: toViewDir(0.6691496, 0.3874024, -0.6339312), color: vec3(0.50821, 0.64622, 0.85) },`,
    `  ] as const`,
    `  const iblIrradiance = sampleEnv(nWorld, float(1.0)).mul(STARRY_PI).mul(envIntensity)`,
    `  if (spec.model === 'lambert') {`,
    `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
    `    let outL = lights[0].color.mul(clamp(nView.dot(lights[0].dir), 0.0, 1.0)).add(lights[1].color.mul(clamp(nView.dot(lights[1].dir), 0.0, 1.0))).mul(lambertTerm).add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion))`,
    ...(flags.hasEnvCombine
      ? [
          `    if (spec.reflectivity) {`,
          `      outL = applyBasicEnvCombine(outL, sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity), float(spec.reflectivity), spec.envCombine ?? 'multiply')`,
          `    }`,
        ]
      : []),
    `    return outL.add(emissive)`,
    `  }`,
  )

  if (flags.hasPhong) {
    out.push(
      `  if (spec.model === 'phong') {`,
      `    const specC = toLinear(spec.specular ?? vec3(1.0)), shin = max(float(spec.shininess ?? float(48.0)), 1e-4)`,
      `    const specStr = spec.specularStrength ? clamp(float(spec.specularStrength), 0.0, 1.0) : float(1.0)`,
      `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
      `    let dDiff: Node<'vec3'> = vec3(0.0), dSpec: Node<'vec3'> = vec3(0.0)`,
      `    for (const light of lights) {`,
      `      const irr = light.color.mul(clamp(nView.dot(light.dir), 0.0, 1.0))`,
      `      dDiff = dDiff.add(irr.mul(lambertTerm))`,
      `      dSpec = dSpec.add(irr.mul(brdfBlinnPhong(light.dir, nView, vView, specC, shin)).mul(specStr))`,
      `    }`,
      `    let outP = dDiff.add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)).add(dSpec)`,
      `    const envC = sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity)`,
      `    outP = applyBasicEnvCombine(outP, envC, specStr.mul(float(spec.reflectivity ?? float(0.25))), spec.envCombine ?? 'mix')`,
      `    return outP.add(emissive)`,
      `  }`,
    )
  }

  if (flags.hasToon) {
    out.push(
      `  if (spec.model === 'toon') {`,
      `    const sTint = toLinear(spec.shadowTint ?? vec3(0.24, 0.27, 0.42)), steps = float(spec.steps ?? float(3.0)), rimS = max(float(spec.rimStrength ?? float(0.35)), 0.0)`,
      `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
      `    let dDiff: Node<'vec3'> = vec3(0.0)`,
      `    for (const light of lights) dDiff = dDiff.add(getToonGradientIrradiance(nView, light.dir, steps, sTint).mul(light.color).mul(lambertTerm))`,
      `    const rimFill = smoothstep(float(0.62), float(0.92), dotNV.oneMinus()).mul(nView.dot(lights[1].dir).mul(0.5).add(0.5)).mul(rimS).mul(lights[1].color)`,
      `    return dDiff.add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)).add(rimFill).add(emissive)`,
      `  }`,
    )
  }

  if (flags.hasPbr) {
    out.push(
      `  const samplePbrEnv = (radN: Node<'vec3'>, r: Node<'float'>, retroW?: Node<'float'>): Node<'vec3'> => {`,
      `    const rVec = mix(reflect(vView.negate(), radN), radN, pow4(r)).normalize()`,
      `    let rad = sampleEnv(toWorldDir(rVec), r).mul(envIntensity)`,
      ...(flags.hasRetro
        ? [
            `    if (retroW) {`,
            `      const retroVec = mix(vView, radN, pow4(r)).normalize()`,
            `      rad = mix(rad, sampleEnv(toWorldDir(retroVec), r).mul(envIntensity), clamp(retroW, 0.0, 1.0))`,
            `    }`,
          ]
        : []),
      `    return rad`,
      `  }`,
      `  const isPhys = spec.model === 'physical'`,
      `  const metalness = clamp(float(spec.metallic ?? float(0.0)), 0.0, 1.0)`,
      `  const roughness = getThreeRoughness(clamp(float(spec.roughness ?? float(0.4)), 0.0, 1.0), geomNormalView)`,
      `  const diffuseContribution = diffuseColor.mul(metalness.oneMinus())`,
      `  let specularColor: Node<'vec3'> = vec3(0.04), specularF90: Node<'float'> = float(1.0), iorVal: Node<'float'> = float(1.5)`,
      `  if (isPhys) {`,
      `    iorVal = spec.ior ? max(float(spec.ior), 1.0) : float(1.5)`,
      `    const sTint = spec.specularColor ? toLinear(spec.specularColor) : vec3(1.0)`,
      `    const sInt = spec.specularIntensity ? max(float(spec.specularIntensity), 0.0) : float(1.0)`,
      `    specularColor = min(sTint.mul(pow2(iorVal.sub(1.0).div(iorVal.add(1.0)))), vec3(1.0)).mul(sInt)`,
      `    specularF90 = mix(sInt, float(1.0), metalness)`,
      `  }`,
      `  const specularColorBlended = mix(specularColor, diffuseColor, metalness)`,
      ...(flags.hasEon
        ? [`  const diffRoughNode = isPhys && spec.diffuseRoughness ? clamp(float(spec.diffuseRoughness), 0.0, 1.0) : null`]
        : []),
      ...(flags.hasRetro
        ? [`  const retroNode = isPhys && spec.retroreflectivity ? clamp(float(spec.retroreflectivity), 0.0, 1.0) : undefined`]
        : []),
      ...(flags.hasIridescence
        ? [
            `  let iridW: Node<'float'> | undefined, iridF: Node<'vec3'> | undefined, iridF0D: Node<'vec3'> | undefined, iridF0M: Node<'vec3'> | undefined`,
            `  if (isPhys && spec.iridescence) {`,
            `    iridW = clamp(float(spec.iridescence), 0.0, 1.0)`,
            `    const iIor = spec.iridescenceIOR ? max(float(spec.iridescenceIOR), 1.0) : float(1.3)`,
            `    const iThk = spec.iridescenceThickness ? max(float(spec.iridescenceThickness), 0.0) : float(400.0)`,
            `    const fD = evalThreeIridescence(float(1.0), iIor, dotNV, iThk, specularColor)`,
            `    const fM = evalThreeIridescence(float(1.0), iIor, dotNV, iThk, diffuseColor)`,
            `    iridF = mix(fD, fM, metalness)`,
            `    iridF0D = schlickToF0(fD, float(1.0), dotNV)`,
            `    iridF0M = schlickToF0(fM, float(1.0), dotNV)`,
            `  }`,
          ]
        : [
            `  const iridW: Node<'float'> | undefined = undefined, iridF: Node<'vec3'> | undefined = undefined, iridF0D: Node<'vec3'> | undefined = undefined, iridF0M: Node<'vec3'> | undefined = undefined`,
          ]),
      ...(flags.hasAnisotropy
        ? [
            `  const anisoFrame = isPhys && spec.anisotropy ? buildAnisotropyFrame(clamp(float(spec.anisotropy), 0.0, 1.0), spec.anisotropyRotation ? float(spec.anisotropyRotation) : float(0.0), roughness, nView, vView) : undefined`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `  let ccWeight: Node<'float'> | null = null, ccRough: Node<'float'> = float(0.045), ccNormal: Node<'vec3'> = nView`,
            `  if (isPhys && spec.clearcoat) {`,
            `    ccWeight = clamp(float(spec.clearcoat), 0.0, 1.0)`,
            `    ccRough = getThreeRoughness(spec.clearcoatRoughness ? clamp(float(spec.clearcoatRoughness), 0.0, 1.0) : float(0.0), geomNormalView)`,
            `    if (spec.clearcoatNormal) {`,
            `      const cSc = spec.clearcoatNormalScale ? float(spec.clearcoatNormalScale) : float(1.0)`,
            `      ccNormal = applyOrthoTangentNormal(spec.clearcoatNormal, cSc, geomNormalView)`,
            `    }`,
            `  }`,
          ]
        : []),
      ...(flags.hasSheen
        ? [
            `  let sheenWeighted: Node<'vec3'> | null = null, sheenRough: Node<'float'> = float(0.5)`,
            `  if (isPhys && spec.sheen) {`,
            `    sheenWeighted = (spec.sheenColor ? toLinear(spec.sheenColor) : vec3(1.0)).mul(clamp(float(spec.sheen), 0.0, 1.0))`,
            `    sheenRough = spec.sheenRoughness ? clamp(float(spec.sheenRoughness), 0.04, 1.0) : float(0.5)`,
            `  }`,
          ]
        : []),
      `  const dfg = sampleDfgLut(roughness, dotNV)`,
      `  const msComp = specularColorBlended.mul(max(dfg.x.add(dfg.y), 1e-4).reciprocal().sub(1.0)).add(1.0)`,
      `  const dielSc = computeMultiscattering(dfg, specularF90, specularColor, iridW, iridF0D)`,
      `  const metalSc = computeMultiscattering(dfg, specularF90, diffuseColor, iridW, iridF0M)`,
      `  const singleScatter = mix(dielSc.singleScatter, metalSc.singleScatter, metalness)`,
      `  const multiScatter = mix(dielSc.multiScatter, metalSc.multiScatter, metalness)`,
      `  let dDiff: Node<'vec3'> = vec3(0.0), dSpec: Node<'vec3'> = vec3(0.0)`,
      ...(flags.hasClearcoat ? [`  let ccDirect: Node<'vec3'> = vec3(0.0)`] : []),
      ...(flags.hasSheen ? [`  let shDirect: Node<'vec3'> = vec3(0.0)`] : []),
      `  for (const light of lights) {`,
      `    let irr = light.color.mul(clamp(nView.dot(light.dir), 0.0, 1.0))`,
      ...(flags.hasSheen
        ? [
            `    if (sheenWeighted) {`,
            `      shDirect = shDirect.add(irr.mul(brdfSheen(light.dir, nView, vView, sheenWeighted, sheenRough)))`,
            `      const maxS = max(max(sheenWeighted.x, sheenWeighted.y), sheenWeighted.z)`,
            `      irr = irr.mul(maxS.mul(max(iblSheenBrdf(nView, vView, sheenRough), iblSheenBrdf(nView, light.dir, sheenRough))).oneMinus())`,
            `    }`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `    if (ccWeight) {`,
            `      const ccIrr = light.color.mul(clamp(ccNormal.dot(light.dir), 0.0, 1.0))`,
            `      ccDirect = ccDirect.add(ccIrr.mul(brdfGgx(light.dir, ccNormal, vView, vec3(0.04), float(1.0), ccRough)))`,
            `    }`,
          ]
        : []),
      `    const halfDir = light.dir.add(vView).normalize()`,
      `    let F = fSchlickVec3(specularColor, specularF90, clamp(vView.dot(halfDir), 0.0, 1.0))`,
      `    let specBrdf = brdfGgx(light.dir, nView, vView, specularColorBlended, specularF90, roughness, iridW, iridF${flags.hasAnisotropy ? ', anisoFrame' : ''})`,
      ...(flags.hasRetro
        ? [
            `    if (retroNode) {`,
            `      const rV = reflect(vView.negate(), nView), rH = light.dir.add(rV).normalize()`,
            `      F = mix(F, fSchlickVec3(specularColor, specularF90, clamp(rV.dot(rH), 0.0, 1.0)), retroNode)`,
            `      specBrdf = mix(specBrdf, brdfGgx(light.dir, nView, rV, specularColorBlended, specularF90, roughness, iridW, iridF${flags.hasAnisotropy ? ', anisoFrame' : ''}), retroNode)`,
            `    }`,
          ]
        : []),
      ...(flags.hasEon
        ? [
            `    const diffBrdf = diffRoughNode ? BRDF_EON({ lightDirection: light.dir, diffuseColor, roughness: diffRoughNode, normalView: nView, viewDirection: vView }).mul(metalness.oneMinus()) : (BRDF_Lambert({ diffuseColor: diffuseContribution }) as unknown as Node<'vec3'>)`,
          ]
        : [`    const diffBrdf = BRDF_Lambert({ diffuseColor: diffuseContribution }) as unknown as Node<'vec3'>`]),
      `    dDiff = dDiff.add(irr.mul(diffBrdf).mul(F.oneMinus()))`,
      `    dSpec = dSpec.add(irr.mul(specBrdf).mul(msComp))`,
      `  }`,
      `  const radNormal = ${flags.hasAnisotropy ? 'anisoFrame ? anisoFrame.bentNormalView : nView' : 'nView'}`,
      `  const radiance = samplePbrEnv(radNormal, roughness${flags.hasRetro ? ', retroNode' : ''})`,
      `  const totalDiel = dielSc.singleScatter.add(dielSc.multiScatter)`,
      ...(flags.hasEon
        ? [
            `  const diffAlb = diffRoughNode ? EON_DirectionalAlbedo({ diffuseColor, roughness: diffRoughNode, dotNV }).mul(metalness.oneMinus()) : diffuseContribution`,
          ]
        : [`  const diffAlb = diffuseContribution`]),
      `  const cosIrr = iblIrradiance.mul(STARRY_INV_PI)`,
      `  let iSpec = radiance.mul(singleScatter).add(multiScatter.mul(cosIrr))`,
      `  let iDiff = diffAlb.mul(totalDiel.oneMinus()).mul(cosIrr)`,
      ...(flags.hasClearcoat ? [`  let ccIndirect: Node<'vec3'> = vec3(0.0)`] : []),
      ...(flags.hasSheen
        ? [
            `  let shIndirect: Node<'vec3'> = vec3(0.0)`,
            `  if (sheenWeighted) {`,
            `    const sAlb = iblSheenBrdf(nView, vView, sheenRough)`,
            `    shIndirect = iblIrradiance.mul(sheenWeighted).mul(sAlb).mul(STARRY_INV_PI)`,
            `    const sComp = max(max(sheenWeighted.x, sheenWeighted.y), sheenWeighted.z).mul(sAlb).oneMinus()`,
            `    iSpec = iSpec.mul(sComp)`,
            `    iDiff = iDiff.mul(sComp)`,
            `  }`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `  if (ccWeight) {`,
            `    const dotNVcc = clamp(ccNormal.dot(vView), 0.0, 1.0)`,
            `    ccIndirect = samplePbrEnv(ccNormal, ccRough).mul(environmentBrdf(dotNVcc, vec3(0.04), float(1.0), ccRough))`,
            `  }`,
          ]
        : []),
      `  const aoExp = exp2(roughness.mul(-16.0).oneMinus().negate())`,
      `  const aoSpec = clamp(ambientOcclusion.sub(pow(dotNV.add(ambientOcclusion), aoExp).oneMinus()), 0.0, 1.0)`,
      `  iDiff = iDiff.mul(ambientOcclusion)`,
      `  iSpec = iSpec.mul(aoSpec)`,
      ...(flags.hasClearcoat ? [`  ccIndirect = ccIndirect.mul(ambientOcclusion)`] : []),
      ...(flags.hasSheen ? [`  shIndirect = shIndirect.mul(ambientOcclusion)`] : []),
      `  let totalDiff = dDiff.add(iDiff)`,
      ...(flags.hasTransmission
        ? [
            `  if (isPhys && spec.transmission) {`,
            `    const trW = clamp(float(spec.transmission), 0.0, 1.0)`,
            `    const thick = spec.thickness ? max(float(spec.thickness), 0.0) : float(0.0)`,
            `    const attC = spec.attenuationColor ? toLinear(spec.attenuationColor) : vec3(1.0)`,
            `    const attD = spec.attenuationDistance ? max(float(spec.attenuationDistance), 0.0) : float(0.0)`,
            `    const vW = toWorldDir(vView)`,
            ...(flags.hasDispersion
              ? [
                  `    let attCol: Node<'vec3'>`,
                  `    if (spec.dispersion) {`,
                  `      const spread = iorVal.sub(1.0).mul(max(float(spec.dispersion), 0.0).mul(0.025))`,
                  `      const iR = max(iorVal.sub(spread), 1.0001), iG = max(iorVal, 1.0001), iB = max(iorVal.add(spread), 1.0001)`,
                  `      const rR = getVolumeTransmissionRay(nWorld, vW, thick, iR), rG = getVolumeTransmissionRay(nWorld, vW, thick, iG), rB = getVolumeTransmissionRay(nWorld, vW, thick, iB)`,
                  `      const sR = sampleEnv(rR.normalize(), applyIorToRoughness(roughness, iR)).mul(envIntensity).x.mul(diffuseContribution.x).mul(volumeAttenuation(length(rR), attC, attD).x)`,
                  `      const sG = sampleEnv(rG.normalize(), applyIorToRoughness(roughness, iG)).mul(envIntensity).y.mul(diffuseContribution.y).mul(volumeAttenuation(length(rG), attC, attD).y)`,
                  `      const sB = sampleEnv(rB.normalize(), applyIorToRoughness(roughness, iB)).mul(envIntensity).z.mul(diffuseContribution.z).mul(volumeAttenuation(length(rB), attC, attD).z)`,
                  `      attCol = vec3(sR, sG, sB)`,
                  `    } else {`,
                  `      const ray = getVolumeTransmissionRay(nWorld, vW, thick, iorVal)`,
                  `      attCol = diffuseContribution.mul(volumeAttenuation(length(ray), attC, attD)).mul(sampleEnv(ray.normalize(), applyIorToRoughness(roughness, iorVal)).mul(envIntensity))`,
                  `    }`,
                ]
              : [
                  `    const ray = getVolumeTransmissionRay(nWorld, vW, thick, iorVal)`,
                  `    const attCol = diffuseContribution.mul(volumeAttenuation(length(ray), attC, attD)).mul(sampleEnv(ray.normalize(), applyIorToRoughness(roughness, iorVal)).mul(envIntensity))`,
                ]),
            `    const Fenv = environmentBrdf(dotNV, specularColorBlended, specularF90, roughness, dfg)`,
            `    totalDiff = mix(totalDiff, Fenv.oneMinus().mul(attCol), trW)`,
            `  }`,
          ]
        : []),
      `  let total = totalDiff.add(dSpec.add(iSpec))`,
      ...(flags.hasClearcoat
        ? [
            `  if (ccWeight) {`,
            `    const fcc = fSchlickFloat(float(0.04), float(1.0), clamp(ccNormal.dot(vView), 0.0, 1.0))`,
            `    total = total.mul(ccWeight.mul(fcc).oneMinus()).add(ccDirect.add(ccIndirect).mul(ccWeight))`,
            `  }`,
          ]
        : []),
      ...(flags.hasSheen ? [`  if (sheenWeighted) total = total.add(shDirect).add(shIndirect)`] : []),
      `  return total.add(emissive)`,
    )
  } else {
    out.push(`  return diffuseColor`)
  }

  out.push(`}`)
  return out
}

/** 生成当前节点图的原生 Three.js TSL 代码文件并触发浏览器下载（着色器为 `.material.ts`，聚合节点为 `.aggregate.ts`）。 */
export function downloadTslModuleFile(
  resolvedGraph: Graph,
  targetId: string | undefined,
  projectName: string,
  defaultEnvIntensity = 1,
  materialDefs?: MaterialDefinitions,
  aggregates?: readonly AggregateNodeDef[],
  activeAggregate?: AggregateNodeDef | null,
): void {
  const code = generateTslModuleCode(
    resolvedGraph,
    targetId,
    projectName,
    defaultEnvIntensity,
    materialDefs,
    aggregates,
    activeAggregate,
  )
  const stem = projectName.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_') || 'starry_material'
  const blob = new Blob([code], { type: 'text/typescript;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = activeAggregate ? `${stem}.custom-node.ts` : `${stem}.material.ts`
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1800)
}
