import { splitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

export const vertexColorNode: NodeDefinition = defineNode({
  kind: 'vertexColor',
  label: '顶点颜色',
  en: 'Vertex Color',
  group: '几何与视角',
  color: '#6fa8d2',
  description: '读取三维网格顶点携带的 RGBA 颜色属性（网格未携带顶点色时回退为纯白）。',
  outputs: [
    { key: 'color', label: '颜色', type: 'color' },
    { key: 'alpha', label: 'Alpha', type: 'scalar' },
  ],
  previewType: 'color',
  spatial: true,
  compile({ ops }) {
    const color = ops.let(ops.builtin('vertexColor'))
    const alpha = ops.let(ops.builtin('vertexAlpha'))
    return splitOutput(color, { color, alpha })
  },
})
