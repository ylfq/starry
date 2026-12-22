/** 「材质着色模型」分类内建节点汇总出口（Basic / Lambert / Phong / Toon / Standard / Physical）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { basicMaterialNode } from './basicMaterial'
import { lambertMaterialNode } from './lambertMaterial'
import { phongMaterialNode } from './phongMaterial'
import { physicalMaterialNode, visiblePhysicalInputKeys, visiblePhysicalSections } from './physicalMaterial'
import { standardMaterialNode } from './standardMaterial'
import { toonMaterialNode } from './toonMaterial'

export { visiblePhysicalInputKeys, visiblePhysicalSections }

/** 六大受光与基础材质着色模型节点定义列表。 */
export const shaderMaterialNodes: readonly NodeDefinition[] = [
  basicMaterialNode,
  lambertMaterialNode,
  phongMaterialNode,
  toonMaterialNode,
  standardMaterialNode,
  physicalMaterialNode,
]
