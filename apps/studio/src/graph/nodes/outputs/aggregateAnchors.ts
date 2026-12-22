/**
 * 自定义聚合节点专属输入/输出锚点节点基础定义。
 * 运行时具体端口会随当前活动聚合节点定义的 `inputs` / `outputs` 接口自动动态反射。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { buildAggregateInputDefinition, buildAggregateOutputDefinition } from '../../aggregates'

/** 聚合节点专属输入节点默认基础定义（仅允许在聚合节点编辑模式中使用）。 */
export const aggregateInputNode: NodeDefinition = buildAggregateInputDefinition()

/** 聚合节点专属输出节点默认基础定义（仅允许在聚合节点编辑模式中使用）。 */
export const aggregateOutputNode: NodeDefinition = buildAggregateOutputDefinition()
