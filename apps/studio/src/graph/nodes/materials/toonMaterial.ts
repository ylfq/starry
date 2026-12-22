/** 「卡通材质（MeshToonMaterial）」阶梯色带非真实感着色节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { colorParam, rangeParam } from '../../ParamSpecs'
import {
  BASE_COLOR_PORT,
  LIT_COMMON_PARAMS,
  LIT_COMMON_PORTS,
  LIT_COMMON_TYPE_ARGS,
  makeBaseColorParam,
  readLitSurfaceCommon,
} from './shared'

/** 1:1 对齐 Three.js `MeshToonMaterial` 的多阶梯卡通材质节点。 */
export const toonMaterialNode: NodeDefinition = defineNode({
  kind: 'toonMaterial',
  label: '卡通材质',
  en: 'Toon',
  color: '#df9478',
  description:
    '1:1 移植 Three.js MeshToonMaterial（ToonLightingModel）：steps=2 时精确还原官方 0.7 阈值双阶 fwidth 抗锯齿着色，steps>2 时对应多阶 gradientMap 量化。',
  types: [
    `(baseColor: f32 | vec<3, f32>, shadowTint: f32 | vec<3, f32>, steps: f32, rimStrength: f32, ${LIT_COMMON_TYPE_ARGS.join(', ')}): vec<3, f32>`,
  ],
  inputs: [
    BASE_COLOR_PORT,
    { key: 'shadowTint', label: '暗部辐照', type: 'color', section: '基础表面' },
    { key: 'steps', label: '色阶层数', type: 'scalar', section: '基础表面' },
    { key: 'rimStrength', label: '边缘光强', type: 'scalar', section: '基础表面' },
    ...LIT_COMMON_PORTS,
  ],
  outputs: [{ label: '颜色', type: 'color' }],
  params: [
    makeBaseColorParam('#e07b5f'),
    colorParam('shadowTint', '暗部辐照', '#3d456b', '背光色阶辐照度系数（设为 #b3b3b3 且层数=2 即 Three.js 默认双阶 0.7）', {
      section: '基础表面',
    }),
    rangeParam('steps', '色阶层数', 3, 2, 8, 1, {
      section: '基础表面',
      description: '2 层对应 Three.js 默认无 gradientMap 卡通色阶；3~8 层对应多阶离散色带',
    }),
    rangeParam('rimStrength', '边缘光强', 0.35, 0, 2, 0.01, {
      section: '基础表面',
      softRange: true,
      description: '掠射角轮廓边缘补光强度（设为 0 为纯 Three.js 默认输出）',
    }),
    ...LIT_COMMON_PARAMS,
  ],
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    return ops.shadeMaterial({
      model: 'toon',
      ...readLitSurfaceCommon(node, inputs),
      shadowTint: inputs.swatch('shadowTint'),
      steps: inputs.scalar('steps'),
      rimStrength: inputs.scalar('rimStrength'),
    })
  },
})
