/** 「纹理与法线」分类内建节点汇总出口（纹理采样、纹理尺寸、高度转法线、RNM 法线混合、视差偏移与三平面投射）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { heightToNormalNode } from './heightToNormal'
import { normalBlendNode } from './normalBlend'
import { parallaxUVNode } from './parallaxUV'
import {
  resolveSampleTextureMode,
  sampleModeOptionsFor,
  sampleTextureNode,
  visibleSampleTextureInputKeys,
  visibleSampleTextureParamKeys,
} from './sampleTexture'
import { textureSizeNode } from './textureSize'
import { triplanarBlendNode, triplanarCoordNode } from './triplanar'

export {
  resolveSampleTextureMode,
  sampleModeOptionsFor,
  visibleSampleTextureInputKeys,
  visibleSampleTextureParamKeys,
}

/** 纹理采样、尺寸查询、法线混合与 UV 空间工具节点定义列表。 */
export const textureNodes: readonly NodeDefinition[] = [
  sampleTextureNode,
  textureSizeNode,
  heightToNormalNode,
  normalBlendNode,
  parallaxUVNode,
  triplanarCoordNode,
  triplanarBlendNode,
]
