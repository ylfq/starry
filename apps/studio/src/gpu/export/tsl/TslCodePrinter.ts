/**
 * TSL 源码打印上下文与 `ShaderOps<string>` 代码生成后端。
 * 负责收集 `three/tsl` / `three/webgpu` 导入、Uniform 声明、WGSL 辅助函数、细粒度偏导包装、
 * 贴图采样参数及材质着色特性标志。
 */

import {
  compileNativeIntrinsic,
  findBuiltinUniformDef,
  isTexturePortType,
  isTextureUniformType,
  normalizeVaryingOptions,
  resolveAttributeDef,
  sanitizeShaderIdent,
  tslTypeOf,
  uniformValueToLanes,
  type LitSurfaceCommon,
  type MaterialDefinitions,
  type MaterialShadeSpec,
  type PortType,
  type ShaderBuiltin,
  type ShaderOps,
  type ShaderTextureType,
  type TextureSampleRequest,
  type TextureSampleResult,
  type TextureSizeResult,
  type VaryingInterpolation,
  type VaryingSampling,
} from '../../../graph'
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
} from '../../../math'

/** 内部向量 `VectorType` 到 `three/tsl` 构造器函数名的映射表。 */
export const VEC_CTOR_NAME: Record<VectorType, string> = {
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

/** 内部标量 `ScalarType` 到 `three/tsl` 构造器函数名的映射表。 */
export const SCALAR_CTOR_NAME: Record<ScalarType, string> = {
  scalar: 'float',
  int: 'int',
  uint: 'uint',
  bool: 'bool',
}

/** 将浮点数值格式化为 7 位有效数字的紧凑 TSL 字面量文本（非有限值安全回退为 `'0'`）。 */
export function formatFloat(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return Number(n.toPrecision(7)).toString()
}

/** 将任意用户输入清洗为合法的导出 TypeScript/TSL 标识符。 */
export function sanitizeIdent(raw: string): string {
  return sanitizeShaderIdent(raw, 'v_ident')
}

/** 清洗将插入 JSDoc 块注释中的用户文本，剥离注释闭合序列与换行符防止代码注入。 */
export function sanitizeCommentLine(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\*\//g, '* /')
    .replace(/\/\*/g, '/ *')
    .trim()
}

function escapeTemplateLiteral(code: string): string {
  return code.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
}

/** 导出模块中单个可调 `Uniform` 对象的属性名与 `uniform(...)` 构造表达式。 */
export interface UniformDecl {
  propName: string
  ctorCall: string
}

/** 按图内实际用到的光学特性按需内联辅助函数，避免未开启层产生冗余代码。 */
export interface ShadeFeatureFlags {
  used: boolean
  hasFineDerivFloat: boolean
  hasFineDerivVec3: boolean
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

/** 单次 TSL 模块导出的全过程收集上下文（汇总导入、辅助函数、Uniform/贴图参数与各阶段语句打印器）。 */
export interface TslPrintContext {
  readonly tslImports: Set<string>
  readonly webgpuImports: Set<string>
  readonly helperDecls: string[]
  readonly opDecls: string[]
  readonly uniformMap: Map<string, UniformDecl>
  readonly textureParams: Map<string, ShaderTextureType>
  readonly flags: ShadeFeatureFlags
  readonly useNativePbrFastPath: boolean
  readonly nativeCapture: { spec: Extract<MaterialShadeSpec<string>, { model: 'standard' | 'physical' }> | null }
  needsBumpHelperOnly: boolean
  acceptsEnvMapOption: boolean
  nextVertVar(): string
  createStagePrinter(
    stage: 'fragment' | 'vertex',
    posOverrideExpr?: string,
    isDerivativeProbe?: boolean,
  ): { ops: ShaderOps<string>; statements: string[] }
}

/** 构造一次 TSL 源码导出的可变打印上下文。 */
export function createTslPrintContext(
  materialDefs: MaterialDefinitions | undefined,
  useNativePbrFastPath: boolean,
): TslPrintContext {
  const tslImports = new Set<string>(['float', 'uniform', 'uv', 'vec2', 'vec3'])
  const webgpuImports = new Set<string>()
  const helperIds = new Map<WgslHelper, string>()
  const helperDecls: string[] = []
  const opIds = new Map<MathSpec, string>()
  const opDecls: string[] = []
  const uniformMap = new Map<string, UniformDecl>()
  const usedPropNames = new Set<string>(['seconds', 'envMapIntensity'])
  const textureParams = new Map<string, ShaderTextureType>()

  const flags: ShadeFeatureFlags = {
    used: false,
    hasFineDerivFloat: false,
    hasFineDerivVec3: false,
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

  const nativeCapture: TslPrintContext['nativeCapture'] = { spec: null }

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
      const base = sanitizeIdent(`${nodeId}_${key}${laneSuffix}`)
      let propName = base
      let seq = 2
      while (usedPropNames.has(propName)) {
        propName = `${base}_${seq++}`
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

  const ctx: TslPrintContext = {
    tslImports,
    webgpuImports,
    helperDecls,
    opDecls,
    uniformMap,
    textureParams,
    flags,
    useNativePbrFastPath,
    nativeCapture,
    needsBumpHelperOnly: false,
    acceptsEnvMapOption: false,
    nextVertVar: () => `vv_${++vertVarSeq}`,
    createStagePrinter(stage, posOverrideExpr, isDerivativeProbe = false) {
      const statements: string[] = []
      const textureHandleExprs = new Set<string>()

      const emitVar = (expr: string): string => {
        if (!expr || textureHandleExprs.has(expr)) return expr
        const name = stage === 'vertex' ? `vv_${++vertVarSeq}` : `v_${++fragVarSeq}`
        statements.push(`  const ${name} = (${expr}).toVar()`)
        return name
      }

      const asExpr = (v: string | number): string => (typeof v === 'number' ? `float(${formatFloat(v)})` : v)

      const zeroScalar = (family: ScalarType): string => {
        tslImports.add(SCALAR_CTOR_NAME[family])
        return family === 'bool' ? 'bool(false)' : `${SCALAR_CTOR_NAME[family]}(0)`
      }

      const zeroValue = (type: PortType): string => {
        if (isTexturePortType(type)) return ''
        const m = matrixSize(type)
        if (m) {
          const mName = `mat${m}`
          tslImports.add(mName)
          return `${mName}(${Array<string>(m * m).fill('float(0)').join(', ')})`
        }
        if (laneCount(type) === 1) return zeroScalar(laneType(type))
        const ctor = VEC_CTOR_NAME[type as VectorType]
        tslImports.add(ctor)
        return `${ctor}(${zeroScalar(laneType(type))})`
      }

      const castValue = (value: string, from: PortType, to: PortType): string => {
        if (from === to || isTexturePortType(from) || isTexturePortType(to)) return value
        const fw = laneCount(from)
        const tw = laneCount(to)
        const fs = laneType(from)
        const ts = laneType(to)
        if (fw === 1 && tw === 1) {
          tslImports.add(SCALAR_CTOR_NAME[ts])
          return `${SCALAR_CTOR_NAME[ts]}(${value})`
        }
        if (fw === 1 && tw >= 2) {
          const sExpr = fs === ts ? value : (tslImports.add(SCALAR_CTOR_NAME[ts]), `${SCALAR_CTOR_NAME[ts]}(${value})`)
          const vCtor = VEC_CTOR_NAME[to as VectorType]
          tslImports.add(vCtor)
          return `${vCtor}(${sExpr})`
        }
        if (fw === tw && tw >= 2 && !matrixSize(from) && !matrixSize(to)) {
          const vCtor = VEC_CTOR_NAME[to as VectorType]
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

      const sampleTexExprCode = (req: TextureSampleRequest<string>): TextureSampleResult<string> => {
        const texExpr = req.texture
        if (!texExpr) {
          tslImports.add('vec3')
          tslImports.add('float')
          return { color: 'vec3(0.5, 0.5, 0.5)', alpha: 'float(1.0)' }
        }
        tslImports.add('split')
        tslImports.add('vec4')
        const finish = (expr: string): TextureSampleResult<string> => {
          const v = emitVar(`${texExpr} ? ${expr} : vec4(0.5, 0.5, 0.5, 1.0)`)
          return { color: `split(${v}, 'xyz')`, alpha: `split(${v}, 'w')` }
        }

        const { textureType, mode } = req

        if (textureType === 'textureCube') {
          tslImports.add('cubeTexture')
          let dirExpr = req.coord
          if (!dirExpr) {
            tslImports.add('reflect')
            tslImports.add('positionWorld')
            tslImports.add('cameraPosition')
            tslImports.add('normalWorld')
            dirExpr = 'reflect(positionWorld.sub(cameraPosition).normalize(), normalWorld.normalize())'
          }
          if (mode === 'level') {
            tslImports.add('max')
            return finish(`cubeTexture(${texExpr}, ${dirExpr}, max(float(0), ${req.lod ?? 'float(0)'}))`)
          }
          if (mode === 'bias') {
            if (stage !== 'fragment') return finish(`cubeTexture(${texExpr}, ${dirExpr}, float(0))`)
            return finish(`cubeTexture(${texExpr}, ${dirExpr}).bias(${req.bias ?? 'float(0)'})`)
          }
          return finish(`cubeTexture(${texExpr}, ${dirExpr})`)
        }

        if (textureType === 'texture3d') {
          let uvwExpr = req.coord
          if (!uvwExpr) {
            tslImports.add('positionLocal')
            uvwExpr = 'positionLocal.mul(0.5).add(0.5)'
          }
          if (mode === 'level') {
            tslImports.add('texture3DLevel')
            tslImports.add('max')
            return finish(`texture3DLevel(${texExpr}, ${uvwExpr}, max(float(0), ${req.lod ?? 'float(0)'}))`)
          }
          if (mode === 'bias') {
            if (stage !== 'fragment') {
              tslImports.add('texture3DLevel')
              return finish(`texture3DLevel(${texExpr}, ${uvwExpr}, float(0))`)
            }
            tslImports.add('texture3D')
            return finish(`texture3D(${texExpr}, ${uvwExpr}).bias(${req.bias ?? 'float(0)'})`)
          }
          if (mode === 'load') {
            tslImports.add('texture3DLoad')
            tslImports.add('int')
            tslImports.add('max')
            tslImports.add('floor')
            const lodInt = `int(max(float(0), floor(${req.lod ?? 'float(0)'})))`
            let texelExpr = req.texel
            if (!texelExpr) {
              tslImports.add('ivec3')
              tslImports.add('vec3')
              texelExpr = `ivec3(floor((${uvwExpr}).mul(vec3(32, 32, 32))))`
            }
            return finish(`texture3DLoad(${texExpr}, ${texelExpr}, ${lodInt})`)
          }
          tslImports.add('texture3D')
          return finish(`texture3D(${texExpr}, ${uvwExpr})`)
        }

        const isArray = textureType === 'texture2dArray'
        const layerSuffix = isArray ? `.depth(int(${req.layer ?? '0'}))` : ''
        if (isArray) tslImports.add('int')
        const uvExpr = req.coord ?? 'uv()'

        if (mode === 'triplanar') {
          tslImports.add('texture')
          tslImports.add('positionWorld')
          tslImports.add('normalWorld')
          tslImports.add('abs')
          tslImports.add('pow')
          const wVar = emitVar('pow(abs(normalWorld).max(0.0001), vec3(4.0))')
          const sumVar = emitVar(`${wVar}.x.add(${wVar}.y).add(${wVar}.z).max(0.0001)`)
          return finish(
            `texture(${texExpr}, positionWorld.zy.mul(0.5).add(0.5))${layerSuffix}.mul(${wVar}.x.div(${sumVar})).add(texture(${texExpr}, positionWorld.xz.mul(0.5).add(0.5))${layerSuffix}.mul(${wVar}.y.div(${sumVar}))).add(texture(${texExpr}, positionWorld.xy.mul(0.5).add(0.5))${layerSuffix}.mul(${wVar}.z.div(${sumVar})))`,
          )
        }

        if (mode === 'level') {
          tslImports.add('max')
          const lodExpr = `max(float(0), ${req.lod ?? 'float(0)'})`
          if (isArray) {
            tslImports.add('texture')
            return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}.level(${lodExpr})`)
          }
          tslImports.add('textureLevel')
          return finish(`textureLevel(${texExpr}, ${uvExpr}, ${lodExpr})`)
        }

        if (mode === 'bias') {
          tslImports.add('texture')
          if (stage !== 'fragment') {
            return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}.level(float(0))`)
          }
          return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}.bias(${req.bias ?? 'float(0)'})`)
        }

        if (mode === 'grad') {
          tslImports.add('texture')
          if (stage !== 'fragment') {
            return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}.level(float(0))`)
          }
          let ddxExpr = req.ddx
          let ddyExpr = req.ddy
          if (!ddxExpr || !ddyExpr) {
            flags.hasFineDerivFloat = true
            tslImports.add('vec2')
            ddxExpr ??= `vec2(dpdxFineFloat(split(${uvExpr}, 'x')), dpdxFineFloat(split(${uvExpr}, 'y')))`
            ddyExpr ??= `vec2(dpdyFineFloat(split(${uvExpr}, 'x')), dpdyFineFloat(split(${uvExpr}, 'y')))`
          }
          return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}.grad(${ddxExpr}, ${ddyExpr})`)
        }

        if (mode === 'load') {
          tslImports.add('textureLoad')
          tslImports.add('int')
          tslImports.add('max')
          tslImports.add('floor')
          const lodInt = `int(max(float(0), floor(${req.lod ?? 'float(0)'})))`
          let texelExpr = req.texel
          if (!texelExpr) {
            tslImports.add('texture')
            tslImports.add('textureSize')
            tslImports.add('ivec2')
            tslImports.add('vec2')
            tslImports.add('clamp')
            const dimVar = emitVar(`vec2(textureSize(texture(${texExpr}), ${lodInt}))`)
            texelExpr = `ivec2(clamp(floor((${uvExpr}).mul(${dimVar})), vec2(0), ${dimVar}.sub(vec2(1))))`
          }
          return finish(`textureLoad(${texExpr}, ${texelExpr}, ${lodInt})${layerSuffix}`)
        }

        if (mode === 'bicubic' && !isArray) {
          tslImports.add('texture')
          tslImports.add('textureBicubicLevel')
          tslImports.add('max')
          return finish(`textureBicubicLevel(texture(${texExpr}, ${uvExpr}), max(float(0), ${req.lod ?? 'float(0)'}))`)
        }

        tslImports.add('texture')
        return finish(`texture(${texExpr}, ${uvExpr})${layerSuffix}`)
      }

      const textureSizeExprCode = (
        texExpr: string,
        textureType: ShaderTextureType,
        lodExpr: string,
      ): TextureSizeResult<string> => {
        if (!texExpr) {
          tslImports.add('uint')
          if (textureType === 'texture3d') {
            tslImports.add('uvec3')
            return { size: 'uvec3(1, 1, 1)', width: 'uint(1)', height: 'uint(1)', depth: 'uint(1)' }
          }
          tslImports.add('uvec2')
          if (textureType === 'texture2dArray') {
            return { size: 'uvec2(1, 1)', width: 'uint(1)', height: 'uint(1)', layers: 'uint(1)' }
          }
          return { size: 'uvec2(1, 1)', width: 'uint(1)', height: 'uint(1)' }
        }

        if (textureType === 'texture3d') {
          tslImports.add('uvec3')
          tslImports.add('split')
          const v = emitVar(
            `${texExpr} ? uvec3(${texExpr}.image?.width ?? 1, ${texExpr}.image?.height ?? 1, ${texExpr}.image?.depth ?? 1) : uvec3(1, 1, 1)`,
          )
          return {
            size: v,
            width: `split(${v}, 'x')`,
            height: `split(${v}, 'y')`,
            depth: `split(${v}, 'z')`,
          }
        }

        tslImports.add('textureSize')
        tslImports.add('int')
        tslImports.add('uvec2')
        tslImports.add('split')
        const baseCtor = textureType === 'textureCube' ? 'cubeTexture' : 'texture'
        tslImports.add(baseCtor)
        const v = emitVar(`${texExpr} ? textureSize(${baseCtor}(${texExpr}), int(${lodExpr})) : uvec2(1, 1)`)
        if (textureType === 'texture2dArray') {
          tslImports.add('uint')
          return {
            size: v,
            width: `split(${v}, 'x')`,
            height: `split(${v}, 'y')`,
            layers: `uint(${texExpr}?.image?.depth ?? 1)`,
          }
        }
        return { size: v, width: `split(${v}, 'x')`, height: `split(${v}, 'y')` }
      }

      const shadeMaterialCode = (spec: MaterialShadeSpec<string>): string => {
        if (stage !== 'fragment') return 'vec3(0.0)'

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
        ctx.acceptsEnvMapOption = true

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
        const ctor = SCALAR_CTOR_NAME[family]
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
          const c = VEC_CTOR_NAME[type]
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
          if (!def || isTextureUniformType(def.type) || def.type !== type) return zeroValue(type)
          return acquireMaterialUniform(def.id, def.name, type, uniformValueToLanes(def.value, type))
        },
        varying: (value, type, rawName, interpolation: VaryingInterpolation, sampling: VaryingSampling) => {
          if (isDerivativeProbe) return value
          tslImports.add('varying')
          const trimmed = rawName.trim()
          const safeName = trimmed ? sanitizeShaderIdent(trimmed, 'v_custom') : ''
          const base = safeName ? `varying(${value}, '${safeName}')` : `varying(${value})`
          const norm = normalizeVaryingOptions(type, interpolation, sampling)
          if (norm.isDefault) return base
          const sArg = norm.sampling ? `, '${norm.sampling}'` : ''
          return `${base}.setInterpolation('${norm.type}'${sArg})`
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
          }),
        builtin: resolveBuiltinCode,
        dpdx: v => {
          if (stage !== 'fragment') return `(${asExpr(v)}).mul(0)`
          flags.hasFineDerivFloat = true
          return `dpdxFineFloat(${asExpr(v)})`
        },
        dpdy: v => {
          if (stage !== 'fragment') return `(${asExpr(v)}).mul(0)`
          flags.hasFineDerivFloat = true
          return `dpdyFineFloat(${asExpr(v)})`
        },
        textureUniform: (refId, type) => {
          const def = materialDefs?.uniforms?.find(u => u.id === refId && u.type === type)
          if (!def) return ''
          const texKey = sanitizeIdent((def.name || refId || 'uTexture').replace(':', '_'))
          textureParams.set(texKey, type)
          const expr = `textures.${texKey}`
          textureHandleExprs.add(expr)
          return expr
        },
        sampleTexture: sampleTexExprCode,
        textureSize: textureSizeExprCode,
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
        abs: una('abs'),
        sin: una('sin'),
        cos: una('cos'),
        radians: una('radians'),
      }

      return { ops, statements }
    },
  }

  return ctx
}
