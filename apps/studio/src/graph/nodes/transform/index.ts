/** 「二维/三维齐次矩阵变换」分类内建节点汇总出口（矩阵变换与变换矩阵构造）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { transformNode } from './transform'
import { transformMatrixNode } from './transformMatrix'

/** 齐次矩阵变换类内建节点定义列表。 */
export const transformNodes: readonly NodeDefinition[] = [transformMatrixNode, transformNode]
