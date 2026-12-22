/** 「颜色渐变（Color Ramp）」三段色带映射节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { colorParam, rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 将标量强度经对比度曲线映射到暗部/中间调/高光三色色带的节点。 */
export const rampNode: NodeDefinition = defineNode({
  kind: 'ramp',
  label: '颜色渐变',
  en: 'Color Ramp',
  color: '#ce916d',
  description: '将输入强度映射到自定义色带。',
  types: ['(factor: f32, shadow: f32 | vec<3, f32>, mid: f32 | vec<3, f32>, highlight: f32 | vec<3, f32>, contrast: f32): vec<3, f32>'],
  inputs: [{ key: 'factor', label: '系数', type: 'scalar' }],
  output: 'color',
  outputLabel: '颜色',
  spatial: connected => !connected.has('factor'),
  wrapOutput: true,
  params: [
    colorParam('shadow', '暗部', '#21130f', '输入系数接近 0 时映射的暗部颜色'),
    colorParam('mid', '中间色', '#a26337', '输入系数位于 0.5 附近时映射的中间过渡色'),
    colorParam('highlight', '高光', '#f3c47b', '输入系数接近 1 时映射的高光颜色'),
    rangeParam('contrast', '对比度', 1.08, 0.25, 2, 0.01, { description: '以 0.5 为中心拉伸或压缩输入系数的对比度' }),
  ],
  compile({ uv, pureContext, ops: { n, comp, let: v, add, sub, mul, clamp, mix }, inputs: { input, scalar, swatch } }) {
    const source = input('factor', pureContext ? n(0.5) : comp(uv, 'x')),
      low = swatch('shadow'),
      mid = swatch('mid'),
      high = swatch('highlight'),
      contrast = scalar('contrast')
    const f = v(clamp(add(0.5, mul(sub(source, 0.5), contrast)), 0, 1))
    const a = v(clamp(mul(2, f), 0, 1)),
      b = v(clamp(sub(mul(2, f), 1), 0, 1))
    return mix(mix(low, mid, a), high, b)
  },
})
