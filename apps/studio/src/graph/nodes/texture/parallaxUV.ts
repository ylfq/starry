/** 「视差偏移（Parallax UV）」高度场切线空间视线 UV 偏移节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 根据标量高度场与切线空间视线夹角偏移采样 UV 以产生纵深视差效果的节点。 */
export const parallaxUVNode: NodeDefinition = defineNode({
  kind: 'parallaxUV',
  label: '视差偏移',
  en: 'Parallax UV',
  color: '#8894c8',
  description: '根据高度场与切线空间视线夹角对采样 UV 做立体视差偏移，赋予平面材质纵深凹凸错觉。',
  spatial: true,
  wrapOutput: true,
  inputs: [
    { key: 'coord', label: '坐标', type: 'uv' },
    { key: 'height', label: '高度场', type: 'scalar' },
  ],
  output: 'uv',
  outputLabel: '偏移坐标',
  params: [
    rangeParam('depth', '视差深度', 0.05, -0.25, 0.25, 0.005, {
      softRange: true,
      description: '控制采样坐标随视线倾角偏移的视差深度比例',
    }),
  ],
  compile({ ops, inputs }) {
    const coord = inputs.input('coord', ops.attribute('builtin:attr:uv', 'uv'))
    const height = inputs.input('height', ops.n(0.5))
    return ops.parallaxUV(coord, height, inputs.scalar('depth'))
  },
})
