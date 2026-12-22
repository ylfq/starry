/** 「矩阵拆分（Split Matrix）」泛型方阵按列拆解节点定义。 */

import type { MatrixType, Width } from '../../../math'
import { splitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import { tupleParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'
import { matrixIdentity } from '../../../math'

/** 将 `mat2`/`mat3`/`mat4` 方阵按列拆分为 2~4 个列向量输出端口的多态节点。 */
export const splitMatrixNode: NodeDefinition = defineNode({
  kind: 'splitMatrix',
  label: '矩阵拆分',
  en: 'Split mat<N>',
  color: '#8bc8a5',
  icon: 'split',
  description: '按接入方阵阶数自动适配，将矩阵按列拆分为对应维度的向量（a: mat<N>: Tuple<N, vec<N, f32>>）。',
  types: ['<N>(a: mat<N>): Tuple<N, vec<N, f32>>'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  library: {
    name: 'SplitMat',
    group: '',
    search: [
      'mat2 mat3 mat4 matN mat<N> vec2 vec3 vec4 vecN',
      '矩阵 拆分 列向量 分离 拆开 拆解 分解 split matrix column decompose',
    ],
  },
  monomorph({ inputs, outputs }) {
    const matrix = inputs[0]!.type as MatrixType
    const size = outputs.length as Width
    const identity = matrixIdentity(size)
    return {
      inputs: [{ key: 'a', label: '矩阵', type: matrix }],
      outputs: outputs.map((o, i) => ({
        key: o.key ?? `c${i}`,
        label: `列 ${i + 1}`,
        type: o.type,
      })),
      params: [tupleParam('a', '矩阵', matrix, identity, '待按列向量拆分的源方阵')],
      previewType: matrix,
      compile({ ops, inputs: compiledInputs }) {
        const mat = ops.let(compiledInputs.typed('a', matrix, identity))
        const lanes = Object.fromEntries(Array.from({ length: size }, (_, i) => [`c${i}`, ops.col(mat, i)]))
        return splitOutput(mat, lanes)
      },
    }
  },
  compile({ ops }) {
    return ops.zero('mat2')
  },
})
