/** 「贴图与法线工具」分类内建节点汇总出口（位图采样、高度转法线、RNM 法线混合、视差偏移与三平面投射）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { heightToNormalNode } from './heightToNormal'
import { imageTextureNode } from './imageTexture'
import { normalBlendNode } from './normalBlend'
import { parallaxUVNode } from './parallaxUV'
import { triplanarBlendNode, triplanarCoordNode } from './triplanar'

/** 贴图采样、法线混合与 UV 空间工具节点定义列表。 */
export const textureNodes: readonly NodeDefinition[] = [
  heightToNormalNode,
  normalBlendNode,
  parallaxUVNode,
  triplanarCoordNode,
  triplanarBlendNode,
  imageTextureNode,
]
