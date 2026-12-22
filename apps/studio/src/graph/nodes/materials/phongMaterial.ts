/** 「高光材质（MeshPhongMaterial）」Blinn-Phong 高光着色节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { colorParam, rangeParam } from '../../ParamSpecs'
import {
  BASE_COLOR_PORT,
  LIT_COMMON_PARAMS,
  LIT_COMMON_PORTS,
  LIT_COMMON_TYPE_ARGS,
  makeBaseColorParam,
  makeEnvCombineParam,
  readEnvCombineMode,
  readLitSurfaceCommon,
} from './shared'

/** 1:1 对齐 Three.js `MeshPhongMaterial` 的 Blinn-Phong 高光材质节点。 */
export const phongMaterialNode: NodeDefinition = defineNode({
  kind: 'phongMaterial',
  label: '高光材质',
  en: 'Phong',
  color: '#72b4ad',
  description:
    '1:1 移植 Three.js MeshPhongMaterial（PhongLightingModel）：Epic F_Schlick + 隐式几何项 G=0.25 + 归一化 Blinn-Phong 高光与环境反射混合。',
  types: [
    `(baseColor: f32 | vec<3, f32>, specular: f32 | vec<3, f32>, shininess: f32, specularStrength: f32, reflectivity: f32, ${LIT_COMMON_TYPE_ARGS.join(', ')}): vec<3, f32>`,
  ],
  inputs: [
    BASE_COLOR_PORT,
    { key: 'specular', label: '高光颜色', type: 'color', section: '基础表面' },
    { key: 'shininess', label: '高光锐度', type: 'scalar', section: '基础表面' },
    { key: 'specularStrength', label: '高光遮罩', type: 'scalar', section: '基础表面' },
    { key: 'reflectivity', label: '环境反射', type: 'scalar', section: '基础表面' },
    ...LIT_COMMON_PORTS,
  ],
  outputs: [{ label: '颜色', type: 'color' }],
  params: [
    makeBaseColorParam('#4b6c82'),
    colorParam('specular', '高光颜色', '#e6f0fa', '对应 Three.js MeshPhongMaterial.specular 镜面高光颜色', {
      section: '基础表面',
    }),
    rangeParam('shininess', '高光锐度', 48, 0, 256, 1, {
      section: '基础表面',
      softRange: true,
      description: '对应 Three.js MeshPhongMaterial.shininess 指数',
    }),
    rangeParam('specularStrength', '高光遮罩', 1, 0, 1, 0.01, {
      section: '基础表面',
      description: '对应 Three.js specularMap 高光强度权重',
    }),
    rangeParam('reflectivity', '环境反射', 0.25, 0, 1, 0.01, {
      section: '基础表面',
      description: '对应 Three.js reflectivity 环境贴图反射系数',
    }),
    makeEnvCombineParam('mix'),
    ...LIT_COMMON_PARAMS,
  ],
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    return ops.shadeMaterial({
      model: 'phong',
      ...readLitSurfaceCommon(node, inputs),
      specular: inputs.swatch('specular'),
      shininess: inputs.scalar('shininess'),
      specularStrength: inputs.scalar('specularStrength'),
      reflectivity: inputs.scalar('reflectivity'),
      envCombine: readEnvCombineMode(node.params.envCombine, 'mix'),
    })
  },
})
