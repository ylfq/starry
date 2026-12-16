import type { NodeDefinition } from '../../GraphTypes'
import { basicMaterialNode } from './basicMaterial'
import { lambertMaterialNode } from './lambertMaterial'
import { phongMaterialNode } from './phongMaterial'
import { physicalMaterialNode, visiblePhysicalInputKeys, visiblePhysicalSections } from './physicalMaterial'
import { standardMaterialNode } from './standardMaterial'
import { toonMaterialNode } from './toonMaterial'

export {
  basicMaterialNode,
  lambertMaterialNode,
  phongMaterialNode,
  physicalMaterialNode,
  standardMaterialNode,
  toonMaterialNode,
  visiblePhysicalInputKeys,
  visiblePhysicalSections,
}

export const shaderMaterialNodes: readonly NodeDefinition[] = [
  basicMaterialNode,
  lambertMaterialNode,
  phongMaterialNode,
  toonMaterialNode,
  standardMaterialNode,
  physicalMaterialNode,
]
