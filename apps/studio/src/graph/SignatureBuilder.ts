/**
 * 单态节点签名构建器与隐式具体类型方案合成器。
 * 负责将 `MonomorphSpec` 规范化为 `NodeSignature`（含参数补全端口与 `ops.let` 公共子表达式包装），
 * 以及为未显式书写泛型签名的单态节点自动合成等价的 `TypeScheme`。
 */

import { typeName } from '../math'
import type { ConcreteBindings, TypeScheme } from '@starry/type-solver'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import { isSplitOutput } from './compile/ShaderOperations'
import {
  isTexturePortType,
  type InputPort,
  type NodeCompiler,
  type NodeSignature,
  type OutputPort,
  type Param,
  type Params,
  type PortType,
} from './GraphTypes'
import { isPortParam, paramInputType, type ParamSpec } from './ParamSpecs'

/** 单次单态化回调返回的具体端口、参数与编译覆写规格。 */
export interface MonomorphSpec {
  label?: string | undefined
  en?: string | undefined
  inputs?: InputPort[] | undefined
  output?: PortType | null | undefined
  outputLabel?: string | undefined
  outputs?: OutputPort[] | undefined
  params?: ParamSpec[] | undefined
  previewType?: PortType | undefined
  compile?: NodeCompiler | undefined
}

/** 包装编译函数：对非拆分输出自动插入 `ops.let` 绑定中间变量，供多路下游复用求值结果。 */
export function wrapOutputCompiler(raw: NodeCompiler): NodeCompiler {
  return ctx => {
    const out = raw(ctx)
    return isSplitOutput(out) ? out : ctx.ops.let(out)
  }
}

/** 从参数列表派生未在 `baseInputs` 中显式声明的隐式可连线输入端口。 */
function collectImplicitParamInputs(baseInputs: readonly InputPort[], params: readonly Param[]): InputPort[] {
  const existing = new Set(baseInputs.map(port => port.key))
  return params
    .filter(isPortParam)
    .filter(p => !existing.has(p.key))
    .map(p => ({
      key: p.key,
      label: p.label,
      type: paramInputType(p),
      ...(p.description !== undefined ? { description: p.description } : {}),
    }))
}

/** 由单态规格构建完整的 `NodeSignature`（拆分参数默认值、自动补齐参数对应的输入端口）。 */
export function buildNodeSignature(
  id: string,
  bindings: ConcreteBindings,
  pivot: PortType | undefined,
  spec: MonomorphSpec,
  wrapOutput?: boolean,
): NodeSignature {
  const params: Param[] = []
  const defaults: Params = {}
  for (const field of spec.params ?? []) {
    const { default: initial, ...param } = field
    params.push(param)
    defaults[param.key] = Array.isArray(initial) ? initial.slice() : initial
  }

  const baseInputs = spec.inputs ?? []
  const inputs = [...baseInputs, ...collectImplicitParamInputs(baseInputs, params)]

  let outputs: OutputPort[]
  let output: PortType | null
  if (spec.outputs) {
    outputs = spec.outputs
    output = spec.outputs.length === 1 && spec.outputs[0]!.key === undefined ? spec.outputs[0]!.type : null
  } else if (spec.output) {
    outputs = [{ label: spec.outputLabel ?? '输出值', type: spec.output }]
    output = spec.output
  } else {
    outputs = []
    output = null
  }

  const compile = spec.compile && wrapOutput ? wrapOutputCompiler(spec.compile) : spec.compile

  return {
    id,
    ...(spec.label !== undefined ? { label: spec.label } : {}),
    ...(spec.en !== undefined ? { en: spec.en } : {}),
    inputs,
    outputs,
    output,
    params,
    defaults,
    ...(spec.previewType !== undefined ? { previewType: spec.previewType } : {}),
    ...(pivot !== undefined ? { pivot } : {}),
    bindings,
    ...(compile !== undefined ? { compile } : {}),
  }
}

/** 将具体 `PortType` 转换为签名解析器可识别的 DSL 写法（如 `vec<3, f32>`、`mat<3>`、`texture2d`、`textureCube`）。 */
function portTypeToDsl(type: PortType): string {
  if (isTexturePortType(type)) return type
  const raw = typeName(type)
  const vec = raw.match(/^vec([234])<(.+)>$/)
  if (vec) return `vec<${vec[1]}, ${vec[2]}>`
  const mat = raw.match(/^mat([234])x[234]<f32>$/)
  if (mat) return `mat<${mat[1]}>`
  return raw
}

/** 为未显式提供泛型 `types` 的单态节点，依据静态 `inputs`/`params`/`output` 合成单条具体 `TypeScheme`。 */
export function synthesizeConcreteScheme(spec: Pick<MonomorphSpec, 'inputs' | 'outputs' | 'output' | 'params'>): TypeScheme<PortType> {
  const baseInputs = spec.inputs ?? []
  const allInputs = [...baseInputs, ...collectImplicitParamInputs(baseInputs, spec.params ?? [])]

  const inText = allInputs.map(p => `${p.key}: ${portTypeToDsl(p.type)}`).join(', ')
  let outText = 'void'
  if (spec.outputs && (spec.outputs.length > 1 || (spec.outputs.length === 1 && spec.outputs[0]!.key !== undefined))) {
    outText = '(' + spec.outputs.map(p => (p.key ? `${p.key}: ` : '') + portTypeToDsl(p.type)).join(', ') + ')'
  } else if (spec.outputs && spec.outputs.length === 1) {
    outText = portTypeToDsl(spec.outputs[0]!.type)
  } else if (spec.output) {
    outText = portTypeToDsl(spec.output)
  }
  return wgslSolver.parseScheme([`(${inText}): ${outText}`])
}
