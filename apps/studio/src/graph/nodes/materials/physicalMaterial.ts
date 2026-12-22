/**
 * 1:1 移植 Three.js `0.187.0` `MeshPhysicalMaterial`（`PhysicalLightingModel`）的多层物理光学节点。
 * 完整包含：16×16 RG16F `DFG_LUT` 多重散射、EON 能量守恒粗糙漫反射（`diffuseRoughness`）、清漆涂层（Clearcoat）、
 * 体积透射与三波长色散（Transmission / Dispersion）、Estevez-Kulla Charlie 丝绒光泽（Sheen）、
 * Belcour 傅里叶空间 XYZ 薄膜干涉虹彩（Iridescence）、Filament 2D 各向异性（Anisotropy）与逆反射微表面（Retroreflectivity）。
 */

import type { GNode, InputPort, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { booleanParam, colorParam, rangeParam, type ParamSpec } from '../../ParamSpecs'
import {
  BASE_COLOR_PORT,
  LIT_COMMON_PARAMS,
  LIT_COMMON_PORTS,
  LIT_COMMON_TYPE_ARGS,
  makeBaseColorParam,
  readLitSurfaceCommon,
} from './shared'

const CORE_PHYSICAL_PORTS = ['baseColor', 'metallic', 'roughness', 'normal', 'height', 'emissive', 'ao'] as const
const CLEARCOAT_PORTS = ['clearcoat', 'clearcoatRoughness', 'clearcoatNormal'] as const
const TRANSMISSION_PORTS = [
  'transmission',
  'ior',
  'thickness',
  'attenuationColor',
  'attenuationDistance',
  'dispersion',
] as const
const SHEEN_PORTS = ['sheen', 'sheenColor', 'sheenRoughness', 'diffuseRoughness'] as const
const IRIDESCENCE_PORTS = ['iridescence', 'iridescenceIOR', 'iridescenceThickness'] as const
const ANISOTROPY_PORTS = [
  'anisotropy',
  'anisotropyRotation',
  'specularIntensity',
  'specularColor',
  'retroreflectivity',
] as const

/** 计算 `physicalMaterial` 节点在画布卡片上应展开显示的输入端口键集合（已连线端口始终保留）。 */
export function visiblePhysicalInputKeys(
  node: Pick<GNode, 'params'>,
  connectedInputs?: ReadonlySet<string>,
): Set<string> {
  const keys = new Set<string>(CORE_PHYSICAL_PORTS)
  if (Boolean(node.params.enableClearcoat)) for (const k of CLEARCOAT_PORTS) keys.add(k)
  if (Boolean(node.params.enableTransmission)) for (const k of TRANSMISSION_PORTS) keys.add(k)
  if (Boolean(node.params.enableSheen)) for (const k of SHEEN_PORTS) keys.add(k)
  if (Boolean(node.params.enableIridescence)) for (const k of IRIDESCENCE_PORTS) keys.add(k)
  if (Boolean(node.params.enableAnisotropy)) for (const k of ANISOTROPY_PORTS) keys.add(k)
  if (connectedInputs) {
    for (const k of connectedInputs) keys.add(k)
  }
  return keys
}

/** 计算 `physicalMaterial` 节点在属性检查器中应激活显示的参数分组集合。 */
export function visiblePhysicalSections(
  node: Pick<GNode, 'params'>,
  connectedInputs?: ReadonlySet<string>,
): Set<string> {
  const sections = new Set<string>(['基础表面', '法线与凹凸', '自发光与遮蔽', '物理层开关'])
  if (Boolean(node.params.enableClearcoat) || CLEARCOAT_PORTS.some(k => connectedInputs?.has(k))) {
    sections.add('清漆层')
  }
  if (Boolean(node.params.enableTransmission) || TRANSMISSION_PORTS.some(k => connectedInputs?.has(k))) {
    sections.add('透射与体积')
  }
  if (Boolean(node.params.enableSheen) || SHEEN_PORTS.some(k => connectedInputs?.has(k))) {
    sections.add('织物光泽与粗糙漫射')
  }
  if (Boolean(node.params.enableIridescence) || IRIDESCENCE_PORTS.some(k => connectedInputs?.has(k))) {
    sections.add('薄膜虹彩')
  }
  if (Boolean(node.params.enableAnisotropy) || ANISOTROPY_PORTS.some(k => connectedInputs?.has(k))) {
    sections.add('各向异性与高光')
  }
  return sections
}

const physicalInputs: InputPort[] = [
  BASE_COLOR_PORT,
  { key: 'metallic', label: '金属度', type: 'scalar', section: '基础表面' },
  { key: 'roughness', label: '粗糙度', type: 'scalar', section: '基础表面' },
  ...LIT_COMMON_PORTS,
  { key: 'clearcoat', label: '清漆强度', type: 'scalar', section: '清漆层' },
  { key: 'clearcoatRoughness', label: '清漆粗糙', type: 'scalar', section: '清漆层' },
  { key: 'clearcoatNormal', label: '清漆法线', type: 'color', section: '清漆层' },
  { key: 'transmission', label: '透射率', type: 'scalar', section: '透射与体积' },
  { key: 'ior', label: '折射率 IOR', type: 'scalar', section: '透射与体积' },
  { key: 'thickness', label: '体积厚度', type: 'scalar', section: '透射与体积' },
  { key: 'attenuationColor', label: '吸收颜色', type: 'color', section: '透射与体积' },
  { key: 'attenuationDistance', label: '吸收距离', type: 'scalar', section: '透射与体积' },
  { key: 'dispersion', label: '色散强度', type: 'scalar', section: '透射与体积' },
  { key: 'sheen', label: '光泽强度', type: 'scalar', section: '织物光泽与粗糙漫射' },
  { key: 'sheenColor', label: '光泽颜色', type: 'color', section: '织物光泽与粗糙漫射' },
  { key: 'sheenRoughness', label: '光泽粗糙', type: 'scalar', section: '织物光泽与粗糙漫射' },
  { key: 'diffuseRoughness', label: '漫射粗糙 EON', type: 'scalar', section: '织物光泽与粗糙漫射' },
  { key: 'iridescence', label: '虹彩强度', type: 'scalar', section: '薄膜虹彩' },
  { key: 'iridescenceIOR', label: '薄膜折射率', type: 'scalar', section: '薄膜虹彩' },
  { key: 'iridescenceThickness', label: '薄膜厚度', type: 'scalar', section: '薄膜虹彩' },
  { key: 'anisotropy', label: '各向异性', type: 'scalar', section: '各向异性与高光' },
  { key: 'anisotropyRotation', label: '各向异性角', type: 'scalar', section: '各向异性与高光' },
  { key: 'specularIntensity', label: '高光强度', type: 'scalar', section: '各向异性与高光' },
  { key: 'specularColor', label: '高光颜色', type: 'color', section: '各向异性与高光' },
  { key: 'retroreflectivity', label: '逆反射强度', type: 'scalar', section: '各向异性与高光' },
]

const physicalParams: ParamSpec[] = [
  makeBaseColorParam('#d6ded9'),
  rangeParam('metallic', '金属度', 0, 0, 1, 0.01, {
    section: '基础表面',
    description: '0 为非金属电介质，1 为纯导体金属反射',
  }),
  rangeParam('roughness', '粗糙度', 0.32, 0, 1, 0.01, {
    section: '基础表面',
    description: '微表面粗糙度（自动叠加 getGeometryRoughness 高光抗锯齿）',
  }),
  ...LIT_COMMON_PARAMS,

  booleanParam('enableClearcoat', '清漆涂层 (Clearcoat)', false, { section: '物理层开关' }),
  booleanParam('enableTransmission', '玻璃透射与色散 (Transmission)', false, { section: '物理层开关' }),
  booleanParam('enableSheen', '丝绒光泽与 EON 粗糙漫射', false, { section: '物理层开关' }),
  booleanParam('enableIridescence', '傅里叶薄膜干涉虹彩', false, { section: '物理层开关' }),
  booleanParam('enableAnisotropy', '各向异性 / 高光 / 逆反射', false, { section: '物理层开关' }),

  rangeParam('clearcoat', '清漆强度', 0, 0, 1, 0.01, { section: '清漆层' }),
  rangeParam('clearcoatRoughness', '清漆粗糙', 0.08, 0, 1, 0.01, { section: '清漆层' }),
  rangeParam('clearcoatNormalScale', '清漆法线强度', 1, 0, 3, 0.01, {
    section: '清漆层',
    port: false,
    softRange: true,
  }),

  rangeParam('transmission', '透射率', 0, 0, 1, 0.01, { section: '透射与体积' }),
  rangeParam('ior', '折射率 IOR', 1.5, 1, 2.5, 0.01, { section: '透射与体积', softRange: true }),
  rangeParam('thickness', '体积厚度', 0.6, 0, 5, 0.02, { section: '透射与体积', softRange: true }),
  colorParam('attenuationColor', '吸收颜色', '#ffffff', 'Beer-Lambert 定律体积吸收颜色', {
    section: '透射与体积',
  }),
  rangeParam('attenuationDistance', '吸收距离', 1.5, 0, 10, 0.05, { section: '透射与体积', softRange: true }),
  rangeParam('dispersion', '色散强度', 0, 0, 5, 0.02, {
    section: '透射与体积',
    softRange: true,
    compileOnNonZero: true,
    description: '对应 Three.js dispersion 三波长折射色散系数',
  }),

  rangeParam('sheen', '光泽强度', 0, 0, 1, 0.01, { section: '织物光泽与粗糙漫射', compileOnNonZero: true }),
  colorParam('sheenColor', '光泽颜色', '#ffffff', 'Charlie 微纤维丝绒光泽色调', {
    section: '织物光泽与粗糙漫射',
  }),
  rangeParam('sheenRoughness', '光泽粗糙', 0.5, 0.04, 1, 0.01, { section: '织物光泽与粗糙漫射' }),
  rangeParam('diffuseRoughness', '漫射粗糙 EON', 0, 0, 1, 0.01, {
    section: '织物光泽与粗糙漫射',
    compileOnNonZero: true,
    description: '对应 Three.js diffuseRoughness（Portsmouth 2025 EON 能量守恒粗糙漫反射，适合陶土/粉尘/织物）',
  }),

  rangeParam('iridescence', '虹彩强度', 0, 0, 1, 0.01, { section: '薄膜虹彩' }),
  rangeParam('iridescenceIOR', '薄膜折射率', 1.3, 1, 2.5, 0.01, { section: '薄膜虹彩' }),
  rangeParam('iridescenceThickness', '薄膜厚度 (nm)', 400, 0, 1200, 5, {
    section: '薄膜虹彩',
    softRange: true,
    description: 'Belcour 2017 傅里叶 XYZ 光谱干涉薄膜厚度（纳米）',
  }),

  rangeParam('anisotropy', '各向异性', 0, 0, 1, 0.01, { section: '各向异性与高光', compileOnNonZero: true }),
  rangeParam('anisotropyRotation', '各向异性角', 0, 0, 6.2832, 0.02, {
    section: '各向异性与高光',
    softRange: true,
    description: '切线空间拉丝方向旋转角（弧度，对应 Three.js anisotropyRotation）',
  }),
  rangeParam('specularIntensity', '高光强度', 1, 0, 2, 0.01, {
    section: '各向异性与高光',
    softRange: true,
  }),
  colorParam('specularColor', '高光颜色', '#ffffff', '电介质 F0 高光反射染色', {
    section: '各向异性与高光',
  }),
  rangeParam('retroreflectivity', '逆反射强度', 0, 0, 1, 0.01, {
    section: '各向异性与高光',
    compileOnNonZero: true,
    description: '对应 Three.js 0.187 retroreflectivity（反光涂料/微珠逆反射微表面模型）',
  }),
]

const PHYSICAL_TYPE_SCHEME = [
  '(' +
    [
      'baseColor: f32 | vec<3, f32>',
      'metallic: f32',
      'roughness: f32',
      ...LIT_COMMON_TYPE_ARGS,
      'clearcoat: f32',
      'clearcoatRoughness: f32',
      'clearcoatNormal: vec<3, f32>',
      'transmission: f32',
      'ior: f32',
      'thickness: f32',
      'attenuationColor: f32 | vec<3, f32>',
      'attenuationDistance: f32',
      'dispersion: f32',
      'sheen: f32',
      'sheenColor: f32 | vec<3, f32>',
      'sheenRoughness: f32',
      'diffuseRoughness: f32',
      'iridescence: f32',
      'iridescenceIOR: f32',
      'iridescenceThickness: f32',
      'anisotropy: f32',
      'anisotropyRotation: f32',
      'specularIntensity: f32',
      'specularColor: f32 | vec<3, f32>',
      'retroreflectivity: f32',
    ].join(', ') +
    '): vec<3, f32>',
] as const

/** 高级物理材质节点定义（完整覆盖 PBR 基础层与清漆、透射、色散、丝绒、虹彩、各向异性等扩展层）。 */
export const physicalMaterialNode: NodeDefinition = defineNode({
  kind: 'physicalMaterial',
  label: '物理材质',
  en: 'Physical PBR',
  color: '#5ec7b5',
  description:
    '1:1 移植 Three.js MeshPhysicalMaterial（完整 PhysicalLightingModel）：包含 DFG_LUT 多重散射、清漆、透射色散、Charlie 丝绒、Belcour 傅里叶薄膜虹彩、EON 粗糙漫射、各向异性与逆反射。',
  types: PHYSICAL_TYPE_SCHEME,
  inputs: physicalInputs,
  outputs: [{ label: '颜色', type: 'color' }],
  params: physicalParams,
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const useClearcoat =
      Boolean(node.params.enableClearcoat) || CLEARCOAT_PORTS.some(k => inputs.connected(k))
    const useTransmission =
      Boolean(node.params.enableTransmission) || TRANSMISSION_PORTS.some(k => inputs.connected(k))
    const useSheenGroup =
      Boolean(node.params.enableSheen) || SHEEN_PORTS.some(k => inputs.connected(k))
    const useIridescence =
      Boolean(node.params.enableIridescence) || IRIDESCENCE_PORTS.some(k => inputs.connected(k))
    const useAnisoGroup =
      Boolean(node.params.enableAnisotropy) || ANISOTROPY_PORTS.some(k => inputs.connected(k))

    const hasSheen =
      useSheenGroup &&
      (inputs.connected('sheen') ||
        inputs.connected('sheenColor') ||
        inputs.connected('sheenRoughness') ||
        Number(node.params.sheen ?? 0) > 0)
    const hasDiffuseRoughness =
      useSheenGroup &&
      (inputs.connected('diffuseRoughness') || Number(node.params.diffuseRoughness ?? 0) > 0)

    const hasAnisotropy =
      useAnisoGroup &&
      (inputs.connected('anisotropy') ||
        inputs.connected('anisotropyRotation') ||
        Number(node.params.anisotropy ?? 0) > 0)
    const hasRetro =
      useAnisoGroup &&
      (inputs.connected('retroreflectivity') || Number(node.params.retroreflectivity ?? 0) > 0)

    return ops.shadeMaterial({
      model: 'physical',
      ...readLitSurfaceCommon(node, inputs),
      metallic: inputs.scalar('metallic'),
      roughness: inputs.scalar('roughness'),
      ...(hasDiffuseRoughness ? { diffuseRoughness: inputs.scalar('diffuseRoughness') } : {}),
      ...(useClearcoat
        ? {
            clearcoat: inputs.scalar('clearcoat'),
            clearcoatRoughness: inputs.scalar('clearcoatRoughness'),
            ...(inputs.connected('clearcoatNormal')
              ? {
                  clearcoatNormal: inputs.swatch('clearcoatNormal'),
                  clearcoatNormalScale: inputs.scalar('clearcoatNormalScale'),
                }
              : {}),
          }
        : {}),
      ...(useTransmission
        ? {
            transmission: inputs.scalar('transmission'),
            ior: inputs.scalar('ior'),
            thickness: inputs.scalar('thickness'),
            attenuationColor: inputs.swatch('attenuationColor'),
            attenuationDistance: inputs.scalar('attenuationDistance'),
            ...(inputs.connected('dispersion') || Number(node.params.dispersion ?? 0) > 0
              ? { dispersion: inputs.scalar('dispersion') }
              : {}),
          }
        : {}),
      ...(hasSheen
        ? {
            sheen: inputs.scalar('sheen'),
            sheenColor: inputs.swatch('sheenColor'),
            sheenRoughness: inputs.scalar('sheenRoughness'),
          }
        : {}),
      ...(useIridescence
        ? {
            iridescence: inputs.scalar('iridescence'),
            iridescenceIOR: inputs.scalar('iridescenceIOR'),
            iridescenceThickness: inputs.scalar('iridescenceThickness'),
          }
        : {}),
      ...(useAnisoGroup
        ? {
            ...(hasAnisotropy
              ? {
                  anisotropy: inputs.scalar('anisotropy'),
                  anisotropyRotation: inputs.scalar('anisotropyRotation'),
                }
              : {}),
            specularIntensity: inputs.scalar('specularIntensity'),
            specularColor: inputs.swatch('specularColor'),
            ...(hasRetro ? { retroreflectivity: inputs.scalar('retroreflectivity') } : {}),
          }
        : {}),
    })
  },
})
