/** 「矩阵变换（Transform）」2D/3D 坐标位移旋转缩放节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { tupleParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'
import { matrixIdentity } from '../../../math'

const id3 = matrixIdentity(3)
const id4 = matrixIdentity(4)

/** 按二维（`mat3`）或三维（`mat4`）齐次矩阵对输入坐标施加位移、旋转与缩放的节点。 */
export const transformNode: NodeDefinition = defineNode({
  kind: 'transform',
  label: '矩阵变换',
  en: 'Transform',
  color: '#7ec4a8',
  icon: 'transform',
  description: '使用齐次变换矩阵对二维（mat3）或三维（mat4）坐标施加位移、旋转与缩放。',
  spatial: connected => !connected.has('coord'),
  types: [
    '(coord: vec<2, f32>, matrix: mat<3>): vec<2, f32>',
    '(coord: vec<3, f32>, matrix: mat<4>): vec<3, f32>',
  ],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  wrapOutput: true,
  outputLabel: '变换坐标',
  library: {
    name: 'Transform',
    group: '矩阵运算',
    search: ['坐标变换', '仿射变换', '变换', 'transform', 'apply', 'uv', 'mat3', 'mat4', '2d', '3d'],
  },
  monomorph({ bindings }) {
    if (bindings.clauseIndex === 0) {
      return {
        en: 'Transform 2D',
        inputs: [{ key: 'coord', label: '坐标', type: 'uv' }],
        output: 'uv',
        params: [tupleParam('matrix', '变换矩阵', 'mat3', id3, '应用于二维坐标的齐次变换矩阵')],
        compile({ ops, inputs, pureContext }) {
          const fallbackUv = pureContext ? ops.zero('uv') : ops.attribute('builtin:attr:uv', 'uv')
          const c = ops.let(inputs.input('coord', fallbackUv))
          const homog = ops.vec('color', ops.comp(c, 'x'), ops.comp(c, 'y'), ops.n(1))
          const res = ops.let(ops.mul(inputs.typed('matrix', 'mat3', id3), homog))
          return ops.vec('uv', ops.comp(res, 'x'), ops.comp(res, 'y'))
        },
      }
    }
    return {
      en: 'Transform 3D',
      inputs: [{ key: 'coord', label: '坐标', type: 'color' }],
      output: 'color',
      params: [tupleParam('matrix', '变换矩阵', 'mat4', id4, '应用于三维坐标的齐次变换矩阵')],
      compile({ ops, inputs, pureContext }) {
        const fallback = pureContext
          ? ops.zero('color')
          : (() => {
              const fallbackUv = ops.let(ops.attribute('builtin:attr:uv', 'uv'))
              return ops.vec('color', ops.comp(fallbackUv, 'x'), ops.comp(fallbackUv, 'y'), ops.n(0))
            })()
        const c = ops.let(inputs.input('coord', fallback))
        const homog = ops.vec('vec4', ops.comp(c, 'x'), ops.comp(c, 'y'), ops.comp(c, 'z'), ops.n(1))
        const res = ops.let(ops.mul(inputs.typed('matrix', 'mat4', id4), homog))
        return ops.vec('color', ops.comp(res, 'x'), ops.comp(res, 'y'), ops.comp(res, 'z'))
      },
    }
  },
  compile({ ops }) {
    return ops.attribute('builtin:attr:uv', 'uv')
  },
})
