/** 「区间重映射（Map Range）」标量线性重映射与可选钳制节点定义。 */

import { makeMathType, type GenWidth } from '../../../math'
import { bindingDim } from '../../../adapters/wgslTypeDomain'
import { defineNode } from '../../NodeDefinitionFactory'
import { booleanParam, rangeParam } from '../../ParamSpecs'
import type { NodeCompiler, NodeDefinition } from '../../GraphTypes'

const mapRangeParams = [
  booleanParam('clamp', '钳制输出区间', true, {
    inline: true,
    description: '开启后将映射结果严格限制在目标最小值与最大值之间',
  }),
  rangeParam('fromMin', '源最小值', 0, -2, 2, 0.01, { softRange: true }),
  rangeParam('fromMax', '源最大值', 1, -2, 2, 0.01, { softRange: true }),
  rangeParam('toMin', '目标最小值', 0, 0, 1, 0.01, { softRange: true }),
  rangeParam('toMax', '目标最大值', 1, 0, 1, 0.01, { softRange: true }),
]

/** 将输入标量从 `[fromMin, fromMax]` 线性映射到 `[toMin, toMax]` 的节点。 */
export const mapRangeNode: NodeDefinition = defineNode({
  kind: 'mapRange',
  label: '区间重映射',
  en: 'Map Range',
  color: '#c99b6e',
  description: '将标量或向量从源数值区间线性重映射到目标区间（常用于将噪声精确映射到 PBR 粗糙度或金属度范围）。',
  types: ['<N extends GenDim>(value: gen<N, f32>, fromMin: f32, fromMax: f32, toMin: f32, toMax: f32): gen<N, f32>'],
  preferredFirst: 'scalar',
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  readout: true,
  wrapOutput: true,
  outputLabel: '映射值',
  monomorph({ clause, bindings }) {
    const dim = (bindingDim(bindings, clause, 'N') ?? 1) as GenWidth
    const type = makeMathType(dim === 1 ? 'scalar' : 'vec', dim, 'scalar')

    const compile: NodeCompiler = ({ node, ops, inputs }) => {
      const val = inputs.input('value', ops.zero(type))
      return ops.remap(
        val,
        inputs.scalar('fromMin'),
        inputs.scalar('fromMax'),
        inputs.scalar('toMin'),
        inputs.scalar('toMax'),
        node.params.clamp !== false,
      )
    }

    return {
      inputs: [{ key: 'value', label: '输入值', type }],
      output: type,
      params: mapRangeParams,
      compile,
    }
  },
  compile({ ops }) {
    return ops.zero('scalar')
  },
})
