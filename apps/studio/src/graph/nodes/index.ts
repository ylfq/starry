/** 内建节点注册总汇：按分类聚合全部 168 个着色器与数学节点定义。 */

import type { NodeDefinition } from '../GraphTypes'
import { colorNodes } from './colors'
import { componentNodes } from './components'
import { geometryNodes } from './geometry'
import { inputNodes } from './inputs'
import {
  shaderMaterialNodes,
  visiblePhysicalInputKeys,
  visiblePhysicalSections,
} from './materials'
import { mathNodes } from './math'
import { noiseNodes } from './noise'
import { organizeNodes } from './organize'
import { outputNodes } from './outputs'
import { spaceNodes } from './space'
import { textureNodes } from './texture'
import { transformNodes } from './transform'

export { visiblePhysicalInputKeys, visiblePhysicalSections }

/** 全部内置节点按领域分组汇总的全局唯一注册清单（共 168 个节点）。 */
export const allNodes: readonly NodeDefinition[] = [
  ...inputNodes,
  ...organizeNodes,
  ...geometryNodes,
  ...spaceNodes,
  ...transformNodes,
  ...noiseNodes,
  ...colorNodes,
  ...textureNodes,
  ...shaderMaterialNodes,
  ...outputNodes,
  ...componentNodes,
  ...mathNodes,
]
