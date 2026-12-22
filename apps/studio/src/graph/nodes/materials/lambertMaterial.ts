/** 「漫反射材质（MeshLambertMaterial）」兰伯特受光着色节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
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

/** 1:1 对齐 Three.js `MeshLambertMaterial` 的漫反射受光材质节点。 */
export const lambertMaterialNode: NodeDefinition = defineNode({
  kind: 'lambertMaterial',
  label: '漫反射材质',
  en: 'Lambert',
  color: '#7db59a',
  description:
    '1:1 移植 Three.js MeshLambertMaterial（PhongLightingModel(false) + BasicLightingModel）：BRDF_Lambert 漫反射、环境辐照度与可选环境反射混合。',
  types: [`(baseColor: f32 | vec<3, f32>, reflectivity: f32, ${LIT_COMMON_TYPE_ARGS.join(', ')}): vec<3, f32>`],
  inputs: [
    BASE_COLOR_PORT,
    { key: 'reflectivity', label: '环境反射', type: 'scalar', section: '基础表面' },
    ...LIT_COMMON_PORTS,
  ],
  outputs: [{ label: '颜色', type: 'color' }],
  params: [
    makeBaseColorParam('#c8d4cd'),
    rangeParam('reflectivity', '环境反射', 0, 0, 1, 0.01, {
      section: '基础表面',
      compileOnNonZero: true,
      description: '对应 Three.js MeshLambertMaterial.reflectivity 环境反射混合权重',
    }),
    makeEnvCombineParam('multiply'),
    ...LIT_COMMON_PARAMS,
  ],
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const hasEnv = inputs.connected('reflectivity') || Number(node.params.reflectivity ?? 0) > 0
    return ops.shadeMaterial({
      model: 'lambert',
      ...readLitSurfaceCommon(node, inputs),
      ...(hasEnv
        ? {
            reflectivity: inputs.scalar('reflectivity'),
            envCombine: readEnvCombineMode(node.params.envCombine, 'multiply'),
          }
        : {}),
    })
  },
})
