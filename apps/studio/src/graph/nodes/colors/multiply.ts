/** 「正片叠底（Multiply）」颜色逐通道相乘节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 将两个 RGB 颜色输入逐通道相乘的节点。 */
export const multiplyNode: NodeDefinition = defineNode({
  kind: 'multiply',
  label: '正片叠底',
  en: 'Multiply',
  color: '#b398c4',
  description: '将两个颜色输入逐通道相乘。',
  types: ['(a: f32 | vec<3, f32>, b: f32 | vec<3, f32>, gain: f32): vec<3, f32>'],
  inputs: [
    { key: 'a', label: '颜色 A', type: 'color' },
    { key: 'b', label: '颜色 B', type: 'color' },
  ],
  output: 'color',
  outputLabel: '颜色',
  wrapOutput: true,
  params: [rangeParam('gain', '增益', 1, 0, 3, 0.01, { description: '逐通道相乘后的整体亮度缩放倍数' })],
  compile({ ops: { n, vec, mul, clamp }, inputs: { color, scalar } }) {
    const a = color('a', vec('color', n(1))),
      b = color('b', vec('color', n(1))),
      gain = scalar('gain')
    return clamp(mul(mul(a, b), gain), 0, 1)
  },
})
