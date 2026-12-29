/** 「坐标切线空间转换（Tangent Transform）」MikkTSpace TBN 标架互转节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import { cross3, transformDirection4 } from './helpers'

/** 基于正交 MikkTSpace TBN 切线标架，在切线空间与本地/世界空间之间互转法线或方向向量的节点。 */
export const tangentTransformNode: NodeDefinition = defineNode({
  kind: 'tangentTransform',
  label: '坐标切线空间转换',
  en: 'Tangent Space',
  color: '#68b89f',
  icon: 'tangentSpace',
  description:
    '构建正交 MikkTSpace TBN 切线标架，在切线空间与本地/世界空间之间互转法线或方向向量（例如将法线贴图转换至世界法线，或将视线投影至切线空间）。',
  inputs: [
    { key: 'vector', label: '源向量', type: 'color', description: '待转换的三维法线或方向向量' },
    { key: 'normal', label: '基准法线', type: 'color', description: '可选覆盖 TBN 的法线 N；未连线时取几何法线' },
    { key: 'tangent', label: '基准切线', type: 'color', description: '可选覆盖 TBN 的切线 T；未连线时取几何切线' },
    { key: 'sign', label: '手性 W', type: 'scalar', description: '可选覆盖副切线手性符号；未连线时取 Attribute tangent.w' },
  ],
  output: 'color',
  outputLabel: '转换向量',
  params: [
    enumParam(
      'direction',
      '转换方向',
      'tangentToWorld',
      [
        { value: 'tangentToWorld', label: '切线 → 世界' },
        { value: 'tangentToLocal', label: '切线 → 本地' },
        { value: 'worldToTangent', label: '世界 → 切线' },
        { value: 'localToTangent', label: '本地 → 切线' },
      ],
      { control: 'select', inline: true, description: '选择 TBN 正交变换与逆（转置）投影方向' },
    ),
  ],
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const dir = String(node.params.direction ?? 'tangentToWorld')
    const useWorld = dir === 'tangentToWorld' || dir === 'worldToTangent'
    const fromTangent = dir === 'tangentToWorld' || dir === 'tangentToLocal'

    const defaultN = useWorld ? ops.builtin('normalWorld') : ops.builtin('normalLocal')
    const defaultT = useWorld
      ? ops.normalize(
          transformDirection4(ops, ops.uniform('builtin:uni:modelWorldMatrix', 'mat4'), ops.builtin('tangentLocal')),
        )
      : ops.builtin('tangentLocal')
    const defaultSign = ops.comp(ops.attribute('builtin:attr:tangent', 'vec4'), 'w')

    const N = ops.let(ops.normalize(inputs.input('normal', defaultN)))
    const rawT = inputs.input('tangent', defaultT)
    // Gram-Schmidt 正交化，保证 T 严格垂直于 N
    const orthoT = ops.sub(rawT, ops.mul(N, ops.dot(N, rawT)))
    const T = ops.let(ops.normalize(orthoT))
    const s = inputs.input('sign', defaultSign)
    const B = ops.let(ops.mul(cross3(ops, N, T), s))

    const vFallback = ops.vec('color', ops.n(0), ops.n(0), ops.n(1))
    const v = ops.let(inputs.input('vector', vFallback))

    if (fromTangent) {
      const vx = ops.comp(v, 'x')
      const vy = ops.comp(v, 'y')
      const vz = ops.comp(v, 'z')
      return ops.add(ops.add(ops.mul(T, vx), ops.mul(B, vy)), ops.mul(N, vz))
    }
    return ops.vec('color', ops.dot(v, T), ops.dot(v, B), ops.dot(v, N))
  },
})
