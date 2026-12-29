/**
 * 材质自定义网格顶点属性读取节点（`attribute`）。
 * 1:1 对应 Three.js TSL 原生 `attribute(name, type)`（`AttributeNode`）：
 * - 用户须先在「材质定义」中创建自定义几何属性的 `name` 与 `type`；
 * - 节点自身仅显示并允许下拉选择用户在当前材质中声明的自定义几何属性（内置位置/法线/切线/UV/顶点色/骨骼属性统一由「网格几何」与「UV 坐标」节点提供）；
 * - 在顶点阶段直接绑定网格 `BufferGeometry` 的 `@location` 顶点输入缓冲区，在片元阶段由 Three.js 自动生成 Varying 插值传递。
 */

import type { MathType } from '../../../math'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { stringParam } from '../../ParamSpecs'

/** 引用材质级用户自定义顶点属性（`Attribute`）的动态类型节点。 */
export const attributeNode: NodeDefinition = defineNode({
  kind: 'attribute',
  label: '自定义几何属性',
  en: 'Custom Attribute',
  color: '#6fa8d2',
  description:
    '引用在「材质定义」中用户自定义的网格顶点属性（Three.js AttributeNode）。内置位置、法线、切线、UV、顶点色与骨骼蒙皮属性请直接使用「网格几何」或「UV 坐标」节点。',
  types: ['<N extends GenDim, T extends Num>(): gen<N, T>'],
  idStyle: 'pivot',
  preferredFirst: 'color',
  overloadable: false,
  signatureSelectable: false,
  spatial: true,
  wrapOutput: true,
  outputLabel: '属性值',
  monomorph({ outputs }) {
    const outType = (outputs[0]?.type ?? 'color') as MathType
    return {
      output: outType,
      params: [
        stringParam('refId', '选择自定义几何属性', '', {
          compileTime: true,
          description: '绑定「材质定义」中自定义的网格几何属性条目 ID',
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
