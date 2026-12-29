/**
 * 材质自定义外部输入纯输出节点（`uniform`）。
 * 1:1 对应 Three.js TSL 原生 `uniform(...)`（`UniformNode`）以及四类 WebGPU 纹理句柄传递：
 * - 用户须先在「材质定义」中创建自定义输入的 `name`、`type` 与默认值（19 种 WGSL 数值/方阵或 `texture2d` / `textureCube` / `texture3d` / `texture2dArray`）；
 * - 节点严格作为纯输出源，不允许任何连线输入；绑定纹理类型时原样输出对应纹理句柄，需连接「纹理采样」或「纹理尺寸」节点使用；
 * - 多个引用同一自定义输入的节点共享同一个底层 `UniformNode` / 贴图资产与导出句柄。
 */

import { isTexturePortType, type NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { stringParam } from '../../ParamSpecs'

/** 纯输出材质级用户自定义外部输入（19 种 WGSL 数值/方阵及 4 种 WebGPU 纹理句柄）的动态类型节点。 */
export const uniformInputNode: NodeDefinition = defineNode({
  kind: 'uniform',
  label: '自定义输入',
  en: 'Custom Input',
  color: '#7fc29b',
  description:
    '纯输出在「材质定义」中用户自定义的外部输入（支持 19 种 WGSL 数值/方阵与 2D / 立方体 / 3D / 2D 数组纹理句柄）。不允许连线输入；纹理句柄请接入「纹理采样」或「纹理尺寸」节点。',
  types: [
    '<N extends GenDim, T>(): gen<N, T>',
    '<N>(): mat<N>',
    '(): texture2d',
    '(): textureCube',
    '(): texture3d',
    '(): texture2dArray',
  ],
  idStyle: 'pivot',
  preferredFirst: 'scalar',
  overloadable: false,
  signatureSelectable: false,
  readout: true,
  wrapOutput: true,
  outputLabel: '参数值',
  monomorph({ outputs }) {
    const outType = outputs[0]?.type ?? 'scalar'
    if (isTexturePortType(outType)) {
      return {
        output: outType,
        outputLabel: '纹理',
        previewType: outType,
        params: [
          stringParam('refId', '选择自定义输入', '', {
            compileTime: true,
            description: '绑定「材质定义」中自定义的纹理条目 ID',
          }),
        ],
        compile({ node, ops }) {
          return ops.textureUniform(String(node.params.refId ?? ''), outType)
        },
      }
    }

    return {
      output: outType,
      outputLabel: '参数值',
      params: [
        stringParam('refId', '选择自定义输入', '', {
          compileTime: true,
          description: '绑定「材质定义」中自定义的外部输入条目 ID',
        }),
      ],
      compile({ node, ops }) {
        return ops.uniform(String(node.params.refId ?? ''), outType)
      },
    }
  },
  compile({ node, ops }) {
    return ops.uniform(String(node.params.refId ?? ''), 'scalar')
  },
})
