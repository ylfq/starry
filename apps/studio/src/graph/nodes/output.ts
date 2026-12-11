import { defineNode } from '../NodeDefinitionFactory'
import type { NodeDefinition } from '../GraphTypes'

export const outputNode: NodeDefinition = defineNode({
  kind: 'output',
  label: '纹理输出',
  en: 'Texture Output',
  group: '输出',
  color: '#91ad82',
  description: '将连接的纹理呈现到预览窗口。',
  types: ['(surface: f32 | vec<3, f32>): void'],
  inputs: [{ key: 'surface', label: '颜色', type: 'color' }],
  output: null,
  wrapOutput: true,
  compile({ ops, inputs: { color } }) {
    return color('surface', ops.zero('color'))
  },
})
