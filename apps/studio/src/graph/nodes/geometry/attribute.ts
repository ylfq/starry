/**
 * 材质预定义网格顶点属性读取节点（`attribute`）。
 * 1:1 对应 Three.js TSL 原生 `attribute(name, type)`（`AttributeNode`）：
 * - 用户须先在「材质配置」中定义顶点属性 `Attribute` 的 `name` 与 `type`；
 * - 节点自身仅允许下拉选择已定义的 Attribute（不可自由填写名称或手动改类型），节点输出端口类型按所选定义自动推断；
 * - 在顶点阶段直接绑定网格 `BufferGeometry` 的 `@location` 顶点输入缓冲区，在片元阶段由 Three.js 自动生成 Varying 插值传递。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { stringParam } from '../../ParamSpecs'

/** 引用材质级内置或自定义顶点属性（`Attribute`）的动态类型节点。 */
export const attributeNode: NodeDefinition = defineNode({
  kind: 'attribute',
  label: 'Attribute',
  en: 'Attribute',
  color: '#6fa8d2',
  description:
    '引用在「材质配置」中预先定义的网格顶点属性（Three.js AttributeNode）。节点仅允许选择已声明项，输出类型由材质配置自动推断。',
  types: ['<N extends GenDim, T extends Num>(): gen<N, T>'],
  idStyle: 'pivot',
  preferredFirst: 'color',
  overloadable: false,
  signatureSelectable: false,
  spatial: true,
  wrapOutput: true,
  outputLabel: '属性值',
  monomorph({ outputs }) {
    const outType = outputs[0]?.type ?? 'color'
    return {
      output: outType,
      params: [
        stringParam('refId', '选择 Attribute', '', {
          compileTime: true,
          description: '绑定「材质配置」中预先定义的顶点属性条目 ID',
        }),
      ],
      compile({ node, ops }) {
        return ops.attribute(String(node.params.refId ?? ''), outType)
      },
    }
  },
  compile({ node, ops }) {
    return ops.attribute(String(node.params.refId ?? ''), 'color')
  },
})
