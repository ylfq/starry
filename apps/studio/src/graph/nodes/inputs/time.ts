/** 「时间（Time）」全局时钟纯输出节点定义（聚合时间、帧间隔与帧序号）。 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 聚合输出全局播放时间、帧间隔时间与当前渲染帧序号的纯输出时钟节点。 */
export const timeNode: NodeDefinition = defineNode({
  kind: 'time',
  label: '时间',
  en: 'Time',
  color: '#76b3c6',
  description:
    '纯输出全局时钟信息：当前运行时间（秒）、单帧时间间隔 deltaTime 与当前渲染帧序号 frameId（如需变速或偏移，请连接乘法/乘加节点）。',
  outputs: [
    { key: 'time', label: '时间', type: 'scalar' },
    { key: 'deltaTime', label: '帧间隔', type: 'scalar' },
    { key: 'frameId', label: '帧序号', type: 'uint' },
  ],
  previewType: 'scalar',
  animated: true,
  compile({ ops }) {
    return lazySplitOutput('time', {
      time: () => ops.let(ops.uniform('builtin:uni:time', 'scalar')),
      deltaTime: () => ops.let(ops.uniform('builtin:uni:deltaTime', 'scalar')),
      frameId: () => ops.let(ops.uniform('builtin:uni:frameId', 'uint')),
    })
  },
})
