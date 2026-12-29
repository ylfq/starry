/**
 * 统一的多态节点定义工厂。
 * 接收类 TS 泛型签名方案 `types`，委托 `@starry/type-solver` 的按需单态化双索引缓存执行懒实例化。
 */

import type { ConcreteBindings, GenericClause, TypeScheme } from '@starry/type-solver'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import type {
  InputPort,
  Kind,
  NodeCompiler,
  NodeDefinition,
  NodeLibraryMeta,
  NodeSignature,
  OutputPort,
  PortType,
} from './GraphTypes'
import { canonicalNodeGroup } from './NodeTaxonomy'
import type { ParamSpec } from './ParamSpecs'
import { buildNodeSignature, synthesizeConcreteScheme, wrapOutputCompiler, type MonomorphSpec } from './SignatureBuilder'

/** 节点定义声明对象（单态节点与多态泛型节点共用此接口）。 */
export interface NodeSpec {
  kind: Kind
  label: string
  en: string
  /** 节点分类名；省略时直接从 `NodeTaxonomy` 权威分类表派生。 */
  group?: string | undefined
  color: string
  description?: string | undefined
  icon?: string | undefined
  /** 类 TS 泛型签名列表或已解析的 `TypeScheme`；省略时由静态 `inputs`/`outputs` 自动合成。 */
  types?: readonly string[] | TypeScheme<PortType> | undefined
  /** 多态节点签名 ID 风格：`'pivot'` 以主类型作为 ID，`'default'` 为单签名节点，`'uniform'` 为兼容别名。 */
  idStyle?: 'pivot' | 'default' | 'uniform' | undefined
  /** 可选默认首态主类型（例如 `wgsl.value` 优先 `scalar`、`sampleTexture` 优先 `texture2d`）。 */
  preferredFirst?: PortType | undefined
  /** 按具体绑定按需构建该实例的端口、参数与编译实现（多态节点提供）。 */
  monomorph?: (info: {
    clause: GenericClause
    bindings: ConcreteBindings
    inputs: readonly { key: string; type: PortType; laneIndex?: number | undefined }[]
    outputs: readonly { key?: string | undefined; type: PortType; laneIndex?: number | undefined }[]
    id: string
    pivot: PortType | undefined
  }) => MonomorphSpec
  /** 单态具体节点可直接声明输入、输出与本地参数。 */
  inputs?: InputPort[] | undefined
  output?: PortType | null | undefined
  outputLabel?: string | undefined
  outputs?: OutputPort[] | undefined
  params?: ParamSpec[] | undefined
  overloadable?: boolean | undefined
  signatureSelectable?: boolean | undefined
  defaultPreview?: boolean | undefined
  formula?: string | undefined
  spatial?: boolean | ((connectedInputs: ReadonlySet<string>) => boolean) | undefined
  animated?: boolean | undefined
  readout?: boolean | undefined
  previewType?: PortType | undefined
  library?: NodeLibraryMeta | undefined
  /** 是否在编译后用 `ops.let` 绑定中间变量供多路下游共享求值结果。 */
  wrapOutput?: boolean | undefined
  compile: NodeCompiler
}

/**
 * 统一的节点定义入口。
 * 直接接收类 TS 泛型签名方案 `types`，按需单态化并缓存，不在启动期预展开所有具体重载。
 */
export function defineNode(spec: NodeSpec): NodeDefinition {
  const scheme: TypeScheme<PortType> = !spec.types
    ? synthesizeConcreteScheme(spec)
    : Array.isArray(spec.types)
      ? wgslSolver.parseScheme(spec.types, spec.preferredFirst)
      : (spec.types as TypeScheme<PortType>)

  const polyCache = wgslSolver.createPolymorphicCache<NodeSignature>(
    scheme,
    ({ clause, bindings, inputs, outputs, id, pivot }) => {
      if (spec.monomorph) {
        const m = spec.monomorph({ clause, bindings, inputs, outputs, id, pivot })
        const merged = m.outputLabel === undefined && spec.outputLabel !== undefined ? { ...m, outputLabel: spec.outputLabel } : m
        return buildNodeSignature(id, bindings, pivot, merged, spec.wrapOutput)
      }
      return buildNodeSignature(
        id,
        bindings,
        pivot,
        {
          inputs: spec.inputs,
          output: spec.output,
          outputLabel: spec.outputLabel,
          outputs: spec.outputs,
          params: spec.params,
          previewType: spec.previewType,
        },
        spec.wrapOutput,
      )
    },
    spec.idStyle,
  )

  const { isPolymorphic, defaultSignature } = polyCache
  const compile: NodeCompiler = spec.wrapOutput ? wrapOutputCompiler(spec.compile) : spec.compile
  const canonicalGroup = canonicalNodeGroup(spec.kind, spec.group ?? '运算')

  return {
    kind: spec.kind,
    label: spec.label,
    en: spec.en,
    group: canonicalGroup,
    color: spec.color,
    ...(spec.description !== undefined ? { description: spec.description } : {}),
    ...(spec.icon !== undefined ? { icon: spec.icon } : {}),
    scheme,
    defaultSignature,
    inputs: defaultSignature.inputs,
    outputs: defaultSignature.outputs,
    output: defaultSignature.output,
    params: defaultSignature.params,
    defaults: defaultSignature.defaults,
    isPolymorphic,
    overloadable: spec.overloadable ?? isPolymorphic,
    ...(spec.signatureSelectable !== undefined ? { signatureSelectable: spec.signatureSelectable } : {}),
    ...(spec.defaultPreview ? { defaultPreview: true } : {}),
    ...(spec.formula !== undefined ? { formula: spec.formula } : {}),
    ...(spec.spatial !== undefined ? { spatial: spec.spatial } : {}),
    ...(spec.animated ? { animated: true } : {}),
    ...(spec.readout ? { readout: true } : {}),
    ...(spec.previewType !== undefined ? { previewType: spec.previewType } : {}),
    ...(spec.library !== undefined
      ? {
          library: {
            ...spec.library,
            group: canonicalGroup,
            ...(spec.library.search
              ? { search: [...new Set([...spec.library.search, canonicalGroup])] }
              : {}),
          },
        }
      : {}),
    instantiate: polyCache.instantiate,
    resolveSignature: polyCache.resolveById,
    selectableSignatures: polyCache.selectable,
    compile,
  }
}
