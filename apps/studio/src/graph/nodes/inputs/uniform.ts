/**
 * 材质预定义外部 `Uniform` 引用节点（`uniform`）。
 * 1:1 对应 Three.js TSL 原生 `uniform(...)`（`UniformNode`）：
 * - 用户须先在「材质配置」中定义 Uniform 的 `name`、`type` 与默认值；
 * - 节点自身仅允许下拉选择已定义的 Uniform（不可自由填写名称或手动改类型），节点输出端口类型按所选定义自动推断；
 * - 多个引用同一预定义 Uniform 的节点共享同一个底层 `UniformNode` 与导出 `uniforms.<name>` 句柄。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { stringParam } from '../../ParamSpecs'

/** 引用材质级内置或自定义外部参数（`Uniform`）的动态类型节点。 */
export const uniformInputNode: NodeDefinition = defineNode({
  kind: 'uniform',
  label: 'Uniform',
  en: 'Uniform',
  color: '#7fc29b',
  description:
    '引用在「材质配置」中预先定义的具名 Uniform 参数（Three.js UniformNode）。节点仅允许选择已声明项，输出类型由材质配置自动推断。',
  types: ['<N extends GenDim, T>(): gen<N, T>', '<N>(): mat<N>'],
  idStyle: 'pivot',
  preferredFirst: 'scalar',
  overloadable: false,
  signatureSelectable: false,
  readout: true,
  wrapOutput: true,
  outputLabel: '参数值',
  monomorph({ outputs }) {
    const outType = outputs[0]?.type ?? 'scalar'
    return {
      output: outType,
      params: [
        stringParam('refId', '选择 Uniform', '', {
          compileTime: true,
          description: '绑定「材质配置」中预先定义的 Uniform 条目 ID',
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
