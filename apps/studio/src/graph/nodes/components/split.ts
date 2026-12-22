/** 「向量拆分（Split）」泛型向量多端口拆解节点定义。 */

import { components, type VectorType } from '../../../math'
import { splitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import { tupleParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 按泛型 `vec<N, T>` 将任意 2~4 维向量拆分为独立标量分量端口的多态节点。 */
export const splitNode: NodeDefinition = defineNode({
  kind: 'split',
  label: '向量拆分',
  en: 'Split vec<N, T>',
  color: '#aa9fd1',
  icon: 'split',
  description: '基于泛型 vec<N, T> 自动推断维度 N 与元素类型 T，将向量拆分为对应标量分量（X / Y / Z / W）。',
  types: ['<N, T>(a: vec<N, T>): Tuple<N, T>'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  library: {
    name: 'Split',
    group: '',
    search: [
      'vecN vec<N, T> vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 f32 i32 u32 bool',
      '向量 拆分 分离 拆开 拆解 分解 通道 separate decompose break',
    ],
  },
  monomorph({ inputs, outputs }) {
    const vecType = inputs[0]!.type as VectorType
    const size = outputs.length
    const laneKeys = components.slice(0, size)
    return {
      inputs: [{ key: 'a', label: '向量', type: vecType }],
      outputs: outputs.map((o, i) => ({
        key: o.key ?? laneKeys[i]!,
        label: (o.key ?? laneKeys[i]!).toUpperCase(),
        type: o.type,
      })),
      params: [tupleParam('a', '向量', vecType, Array<number>(size).fill(0), '待按分量拆分的源向量')],
      previewType: vecType,
      compile({ ops, inputs: compiledInputs }) {
        const vector = ops.let(compiledInputs.typed('a', vecType, Array<number>(size).fill(0)))
        const lanes = Object.fromEntries(laneKeys.map(key => [key, ops.comp(vector, key)]))
        return splitOutput(vector, lanes)
      },
    }
  },
  compile({ ops }) {
    return ops.zero('uv')
  },
})
