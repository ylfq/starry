import type { NodeDefinition } from '../../GraphTypes'
import { heightToNormalNode } from './heightToNormal'
import { hsvNode } from './hsv'
import { imageTextureNode } from './imageTexture'
import { mapRangeNode } from './mapRange'
import { normalBlendNode } from './normalBlend'
import { parallaxUVNode } from './parallaxUV'
import { triplanarBlendNode, triplanarCoordNode } from './triplanar'

export {
  heightToNormalNode,
  hsvNode,
  imageTextureNode,
  mapRangeNode,
  normalBlendNode,
  parallaxUVNode,
  triplanarBlendNode,
  triplanarCoordNode,
}

export const materialNodes: readonly NodeDefinition[] = [
  mapRangeNode,
  hsvNode,
  heightToNormalNode,
  normalBlendNode,
  parallaxUVNode,
  triplanarCoordNode,
  triplanarBlendNode,
  imageTextureNode,
]
