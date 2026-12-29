/**
 * 类 TS 泛型数学节点统一定义工厂。
 * 支持按需单态化、原生向量-标量 WGSL 代码优化与编译期 `MathSpec` 缓存复用。
 */

import {
  arg,
  laneCount,
  laneType,
  op,
  typeName,
  typeTraits,
  type GenWidth,
  type MathInput,
  type MathSpec,
  type MathType,
  type ScalarType,
} from '../../../math'
import { bindingDim, bindingScalar } from '../../../adapters/wgslTypeDomain'
import { isMathPortType, type NodeCompiler, type NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { MATH_NODE_FORMULAS } from '../../NodeSubtitles'
import { canonicalNodeGroup } from '../../NodeTaxonomy'
import {
  mathParamSpec,
  resolveMathInputLabel,
  resolveMathOutputLabel,
  resolveTypedDefault,
  type TypedMathParamInfo,
  type TypedMathParamSpec,
} from './MathNodeMetadata'

/** 快捷数学节点标题栏默认强调色。 */
export const SHORTCUT_MATH_COLOR = '#a9a0c9'

/** 动态 WGSL 模板函数接收的具体类型上下文。 */
export interface TypedWgslContext {
  clauseIndex: number
  width: GenWidth
  scalar: ScalarType
  inputTypes: readonly MathType[]
  outputType: MathType
  inWgsl: readonly string[]
  outWgsl: string
  inputs: readonly { key: string; type: MathType; laneIndex?: number | undefined }[]
}

/** WGSL 代码模板：可为静态表达式字符串，或按具体类型动态生成的回调。 */
export type TypedWgslTemplate =
  | string
  | ((ctx: TypedWgslContext) => string | { wgsl: string; wgslBody?: boolean })

/** 泛型数学节点的完整声明规格。 */
export interface TypedMathNodeSpec {
  kind: string
  label: string
  en?: string
  name: string
  /** 可选分类兜底名（正常节点均由 `NodeTaxonomy` 权威分类表自动归类）。 */
  group?: string
  color?: string
  icon?: string
  description?: string
  libraryName?: string
  search?: string[]
  /** 类 TS 泛型签名子句列表（严格冒号语法），由类型系统按需单态化。 */
  types: readonly string[]
  idStyle?: 'pivot' | 'default'
  /** 可选默认首态主类型（如 `wgsl.value` 优先 `int`）。 */
  preferredFirst?: MathType
  overloadable?: boolean
  signatureSelectable?: boolean
  /**
   * WGSL 原生支持向量与标量直接运算的输入端口（用于生成更简洁的 WGSL 形参）：
   * - `'binary'`：二元算术运算，一侧为向量且另一侧为同族标量时保留标量形参；
   * - `readonly number[]`：指定端口下标保留原生标量形参（如 `mix` / `select` 的 `[2]`）。
   */
  nativeScalarInputs?: 'binary' | readonly number[]
  /** 按端口键覆写标签、描述与默认值。 */
  params?: Record<string, TypedMathParamSpec>
  /** 按具体端口动态生成标签、描述与默认值（适用于 `combine` / `combineMatrix` 等变长端口）。 */
  portMeta?: (
    info: TypedMathParamInfo,
  ) => { label?: string; description?: string; default?: number | number[] } | undefined
  /** 可选显式输出端口名称（缺省由 `resolveMathOutputLabel` 按运算语义推导）。 */
  outputLabel?: string
  /** 仅 Three.js TSL 未原生内置的底层 WGSL 函数需提供自定义 WGSL 代码模板（当前共 12 个节点）。 */
  wgsl?: TypedWgslTemplate | undefined
  wgslBody?: boolean | undefined
}

/** 单态化后缓存的轻量数学签名快照，供编译期构建实际 `MathSpec` 使用。 */
interface LazyMathSig {
  clauseIndex: number
  width: GenWidth
  scalar: ScalarType
  inputs: MathInput[]
  rawInputs: readonly { key: string; type: MathType; laneIndex?: number | undefined }[]
  output: MathType
}

/** 缓存按实际接入参数类型构造的 `MathSpec`，保证下游 GPU `WeakMap` 复用同一 `wgslFn`。 */
const compiledSpecCache = new Map<string, MathSpec>()

/** 按具体签名与实际有效输入类型解析或缓存对应的 `MathSpec`。 */
function resolveMathSpec(
  nodeSpec: TypedMathNodeSpec,
  sigId: string,
  mathSig: LazyMathSig,
  effectiveInputs: MathInput[],
): MathSpec {
  const inputTypes = effectiveInputs.map(p => p.type)
  const key = `${nodeSpec.kind}|${sigId}|${inputTypes.join(',')}`
  let cached = compiledSpecCache.get(key)
  if (!cached) {
    if (nodeSpec.wgsl === undefined) {
      throw new Error(`节点 ${nodeSpec.kind} 未提供原生 TSL 内联映射或自定义 WGSL 模板`)
    }
    const emitted =
      typeof nodeSpec.wgsl === 'function'
        ? nodeSpec.wgsl({
            clauseIndex: mathSig.clauseIndex,
            width: mathSig.width,
            scalar: mathSig.scalar,
            inputTypes,
            outputType: mathSig.output,
            inWgsl: inputTypes.map(typeName),
            outWgsl: typeName(mathSig.output),
            inputs: mathSig.rawInputs,
          })
        : nodeSpec.wgsl
    const wgslCode = typeof emitted === 'string' ? emitted : emitted.wgsl
    const wgslBody = typeof emitted === 'string' ? nodeSpec.wgslBody : (emitted.wgslBody ?? nodeSpec.wgslBody)
    const canonicalGroup = canonicalNodeGroup(nodeSpec.kind, nodeSpec.group ?? '运算')
    cached = op(key, nodeSpec.label, nodeSpec.name, canonicalGroup, effectiveInputs, mathSig.output, wgslCode, {
      wgslBody,
    })
    compiledSpecCache.set(key, cached)
  }
  return cached
}

/**
 * 定义多态 WGSL 数学节点。
 * 声明 1~N 条类 TS 冒号签名后，由类型求解器按需单态化并动态构造端口、默认值与 WGSL 编译实现。
 */
export function defineTypedMathNode(spec: TypedMathNodeSpec): NodeDefinition {
  const libraryName = spec.libraryName ?? spec.name
  const sigMap = new Map<string, LazyMathSig>()

  const compile: NodeCompiler = ({ signature, ops, inputs }) => {
    const mathSig = sigMap.get(signature.id)!
    const effectiveInputs: MathInput[] = mathSig.inputs.map((param, idx) => {
      const incoming = inputs.sourceType(param.key)
      if (!incoming || !isMathPortType(incoming) || incoming === param.type) return param
      if (laneCount(incoming) !== 1 || laneCount(param.type) <= 1 || laneType(incoming) !== laneType(param.type)) {
        return param
      }
      // 若 WGSL 原生支持向量-标量直算则保留标量形参，否则由 `inputs.typed` 自动广播为同维向量
      let useNativeScalar = false
      if (spec.nativeScalarInputs === 'binary') {
        useNativeScalar = mathSig.inputs.some((other, j) => {
          if (j === idx) return false
          const t = inputs.sourceType(other.key) ?? other.type
          return isMathPortType(t) && laneCount(t) > 1
        })
      } else if (Array.isArray(spec.nativeScalarInputs)) {
        useNativeScalar = spec.nativeScalarInputs.includes(idx)
      }
      return useNativeScalar ? { ...param, type: incoming, defaults: [param.defaults[0] ?? 0] } : param
    })

    const inputTypes = effectiveInputs.map(p => p.type)
    const args = effectiveInputs.map(p => inputs.typed(p.key, p.type, p.defaults))
    const nativeOut = ops.intrinsic(spec.kind, args, inputTypes, mathSig.output)
    if (nativeOut !== null) return nativeOut

    const runtimeSpec = resolveMathSpec(spec, signature.id, mathSig, effectiveInputs)
    return ops.math(runtimeSpec, args)
  }

  return defineNode({
    kind: spec.kind,
    label: spec.label,
    en: spec.en ?? spec.name,
    group: spec.group,
    color: spec.color ?? '#aa9fd1',
    icon: spec.icon ?? 'math',
    description: spec.description,
    formula: MATH_NODE_FORMULAS[spec.kind],
    types: spec.types,
    idStyle: spec.idStyle,
    preferredFirst: spec.preferredFirst,
    overloadable: spec.overloadable,
    signatureSelectable: spec.signatureSelectable,
    readout: true,
    library: {
      name: libraryName,
      group: '',
      search: [...(spec.search ?? []), spec.name],
    },
    monomorph({ clause, bindings, inputs, outputs, id, pivot }) {
      const outputType = (outputs[0]?.type ?? 'scalar') as MathType
      const fallbackTraits = typeTraits((pivot ?? outputType) as MathType)
      const width: GenWidth = bindingDim(bindings, clause) ?? fallbackTraits.width
      const scalar: ScalarType = bindingScalar(bindings, clause) ?? fallbackTraits.scalar

      const mathInputs: MathInput[] = inputs.map(inp => {
        const inpType = inp.type as MathType
        const info: TypedMathParamInfo = {
          key: inp.key,
          type: inpType,
          width,
          scalar: laneType(inpType),
          clauseIndex: bindings.clauseIndex,
          ...(inp.laneIndex !== undefined ? { laneIndex: inp.laneIndex } : {}),
        }
        const meta = spec.portMeta?.(info)
        const paramCfg = spec.params?.[inp.key]
        const label =
          meta?.label ?? paramCfg?.label ?? resolveMathInputLabel(spec.kind, inp.key, inputs.length)
        const description = meta?.description ?? paramCfg?.description
        const defaultVal = meta?.default !== undefined ? meta.default : resolveTypedDefault(paramCfg, info)
        return arg(inp.key, inpType, defaultVal, label, description)
      })

      sigMap.set(id, {
        clauseIndex: bindings.clauseIndex,
        width,
        scalar,
        inputs: mathInputs,
        rawInputs: inputs.map(i => ({ ...i, type: i.type as MathType })),
        output: outputType,
      })

      const outputLabel = spec.outputLabel ?? resolveMathOutputLabel(spec.kind)
      return {
        inputs: mathInputs.map(({ key, label, type }) => ({ key, label, type })),
        output: outputType,
        outputLabel,
        params: mathInputs.map(input => mathParamSpec(spec.kind, input, mathInputs.length)),
      }
    },
    compile,
  })
}

/** 批量声明一组同子类的泛型数学节点。 */
export function defineTypedMathNodes(specs: readonly TypedMathNodeSpec[]): readonly NodeDefinition[] {
  return specs.map(defineTypedMathNode)
}
