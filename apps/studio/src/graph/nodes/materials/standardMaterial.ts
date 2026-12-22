/** 「标准材质（MeshStandardMaterial）」金属度-粗糙度 PBR 着色节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import {
  BASE_COLOR_PORT,
  LIT_COMMON_PARAMS,
  LIT_COMMON_PORTS,
  LIT_COMMON_TYPE_ARGS,
  makeBaseColorParam,
  readLitSurfaceCommon,
} from './shared'

/** 1:1 对齐 Three.js `MeshStandardMaterial` 的标准 PBR 物理材质节点。 */
export const standardMaterialNode: NodeDefinition = defineNode({
  kind: 'standardMaterial',
  label: '标准材质',
  en: 'Standard PBR',
  color: '#6fbda0',
  description:
    '1:1 移植 Three.js MeshStandardMaterial（PhysicalLightingModel + 16×16 RG16F DFG_LUT）：含几何法线粗糙度抗锯齿、Turquin/Fdez-Agüera 多重散射能量守恒与镜面 AO。',
  types: [
    `(baseColor: f32 | vec<3, f32>, metallic: f32, roughness: f32, ${LIT_COMMON_TYPE_ARGS.join(', ')}): vec<3, f32>`,
  ],
  inputs: [
    BASE_COLOR_PORT,
    { key: 'metallic', label: '金属度', type: 'scalar', section: '基础表面' },
    { key: 'roughness', label: '粗糙度', type: 'scalar', section: '基础表面' },
    ...LIT_COMMON_PORTS,
  ],
  outputs: [{ label: '颜色', type: 'color' }],
  params: [
    makeBaseColorParam('#d6ded9'),
    rangeParam('metallic', '金属度', 0, 0, 1, 0.01, {
      section: '基础表面',
      description: '对应 Three.js metalness（0 为电介质 F0=0.04，1 为导体金属反射）',
    }),
    rangeParam('roughness', '粗糙度', 0.42, 0, 1, 0.01, {
      section: '基础表面',
      description: '对应 Three.js roughness（自动叠加 getGeometryRoughness 几何高光抗锯齿）',
    }),
    ...LIT_COMMON_PARAMS,
  ],
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    return ops.shadeMaterial({
      model: 'standard',
      ...readLitSurfaceCommon(node, inputs),
      metallic: inputs.scalar('metallic'),
      roughness: inputs.scalar('roughness'),
    })
  },
})
