/** 「基础材质（MeshBasicMaterial）」无光照与环境映射着色节点定义。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import { BASE_COLOR_PORT, makeBaseColorParam, makeEnvCombineParam, readEnvCombineMode } from './shared'

/** 1:1 对齐 Three.js `MeshBasicMaterial` 的基础无光照材质节点。 */
export const basicMaterialNode: NodeDefinition = defineNode({
  kind: 'basicMaterial',
  label: '基础材质',
  en: 'Basic Unlit',
  color: '#8ab8a8',
  description:
    '1:1 移植 Three.js MeshBasicMaterial（BasicLightingModel）：不受直接光源影响，支持环境遮蔽 AO 与 Multiply / Mix / Add 环境反射混合。',
  types: ['(baseColor: f32 | vec<3, f32>, ao: f32, reflectivity: f32): vec<3, f32>'],
  inputs: [
    BASE_COLOR_PORT,
    { key: 'ao', label: '环境遮蔽', type: 'scalar', section: '基础表面' },
    { key: 'reflectivity', label: '环境反射', type: 'scalar', section: '基础表面' },
  ],
  outputs: [{ label: '颜色', type: 'color' }],
  params: [
    makeBaseColorParam('#d6ded9', '无光照基础表面颜色（自动执行 sRGB → 线性空间转换）'),
    rangeParam('ao', '环境遮蔽', 1, 0, 1, 0.01, {
      section: '基础表面',
      description: '基础烘焙遮蔽调制系数（对应 Three.js aoMap）',
    }),
    rangeParam('reflectivity', '环境反射', 0, 0, 1, 0.01, {
      section: '基础表面',
      compileOnNonZero: true,
      description: '环境贴图反射强度（> 0 时按环境混合模式叠加环境反射）',
    }),
    makeEnvCombineParam('multiply'),
    rangeParam('envMapIntensity', '环境贴图强度', 1, 0, 5, 0.05, {
      section: '基础表面',
      port: false,
      softRange: true,
      description: '缩放环境贴图反射采样强度（配合「环境反射 > 0」生效）',
    }),
  ],
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const hasEnv = inputs.connected('reflectivity') || Number(node.params.reflectivity ?? 0) > 0
    return ops.shadeMaterial({
      model: 'basic',
      baseColor: inputs.swatch('baseColor'),
      ao: inputs.scalar('ao'),
      ...(hasEnv
        ? {
            reflectivity: inputs.scalar('reflectivity'),
            envCombine: readEnvCombineMode(node.params.envCombine, 'multiply'),
            envMapIntensity: inputs.scalar('envMapIntensity'),
          }
        : {}),
    })
  },
})
