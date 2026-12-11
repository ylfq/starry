/**
 * 原生 WGSL 数学与噪声函数编译器。
 * 将 `MathSpec` 与 `WgslHelper` 依赖图编译并 WeakMap 缓存为 Three.js `wgslFn` / `FunctionNode`。
 */

import { wgslFn } from 'three/tsl'
import { FunctionNode, VarNode, type Node } from 'three/webgpu'
import { typeName, type MathSpec, type WgslHelper } from '../math'

type NativeCall = (args: Record<string, Node>) => Node

const fnCache = new WeakMap<MathSpec, NativeCall>()
const helperCache = new WeakMap<WgslHelper, FunctionNode<Record<string, Node>>>()

/** 递归编译并缓存单个 WGSL 辅助函数及其上游 `includes` 依赖链。 */
function compileHelper(helper: WgslHelper): FunctionNode<Record<string, Node>> {
  const cached = helperCache.get(helper)
  if (cached) return cached
  const deps = helper.includes?.map(compileHelper) ?? []
  const node = new FunctionNode<Record<string, Node>>(helper.code, deps, 'wgsl')
  helperCache.set(helper, node)
  return node
}

/** 将 `MathSpec` 编译为匿名 `wgslFn`（由 Three.js NodeBuilder 自动分配每着色器唯一函数名）。 */
function compileOperation(spec: MathSpec): NativeCall {
  const cached = fnCache.get(spec)
  if (cached) return cached
  const includes = spec.wgslIncludes?.map(compileHelper) ?? []
  const params = spec.inputs.map(input => `${input.key}: ${typeName(input.type)}`).join(', ')
  const body = spec.wgslBody ? spec.wgsl : `return ${spec.wgsl};`
  const core = `fn (${params}) -> ${typeName(spec.output)} {\n${body}\n}`
  const fn = wgslFn<Record<string, Node>>(core, includes)
  fnCache.set(spec, fn)
  return fn
}

/** 按签名直接调用原生 WGSL 函数，并用 `VarNode` 缓存结果供下游多路复用。 */
export function gpuMath(spec: MathSpec, operands: Node[]): Node {
  const fn = compileOperation(spec)
  const args: Record<string, Node> = {}
  for (let i = 0; i < spec.inputs.length; i++) args[spec.inputs[i]!.key] = operands[i]!
  return new VarNode(fn(args), null, true)
}
