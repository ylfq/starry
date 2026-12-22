/** 「数值（Value）」可编辑标量浮点常数节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { scalarParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 输出单个可实时编辑的 `f32` 标量常数的节点。 */
export const valueNode: NodeDefinition = defineNode({
  kind: 'value',
  label: '数值',
  en: 'Float',
  color: '#8db5a6',
  description: '输出一个可编辑的标量常数。',
  formula: 'float',
  output: 'scalar',
  outputLabel: '数值',
  readout: true,
  wrapOutput: true,
  params: [scalarParam('value', '数值', 0.5, -10, 10, '输出的标量常数值')],
  compile({ inputs: { scalar } }) {
    return scalar('value')
  },
})
