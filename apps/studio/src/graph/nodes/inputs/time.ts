/** 「时间（Time）」全局播放时间输入节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { scalarParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 输出受速度倍率与时间偏移调制的播放时间标量节点（复用内置 Uniform `time`）。 */
export const timeNode: NodeDefinition = defineNode({
  kind: 'time',
  label: '时间',
  en: 'Time',
  color: '#76b3c6',
  description: '输出播放时间（秒）× 速度 + 偏移（底层直接复用内置 Uniform time 数据源）。',
  formula: 't × speed + offset',
  output: 'scalar',
  outputLabel: '时间',
  animated: true,
  readout: true,
  wrapOutput: true,
  params: [
    scalarParam('speed', '播放速率', 1, -10, 10, '播放时间推进的倍率，负值表示倒放'),
    scalarParam('offset', '时间偏移', 0, -60, 60, '叠加到播放时间上的固定偏移（秒）'),
  ],
  compile({ ops, inputs: { scalar } }) {
    const baseTime = ops.uniform('builtin:uni:time', 'scalar')
    return ops.add(ops.mul(baseTime, scalar('speed')), scalar('offset'))
  },
})
