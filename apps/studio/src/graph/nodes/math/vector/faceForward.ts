import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const faceForwardNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.faceForward',
  label: '调整法线朝向',
  en: 'faceForward(vec<N, f32>)',
  name: 'faceForward',
  group: vectorMathGroup,
  description: '依据参考法线定向调整法线朝向，连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'faceForward', '法线'],
  types: ['<N>(a: vec<N, f32>, b: vec<N, f32>, c: vec<N, f32>): vec<N, f32>'],
  params: {
    a: { default: 'unit' },
    b: { default: 'unit1' },
    c: { label: '参考法线', default: 'unit' },
  },
  wgsl: 'faceForward(a, b, c)',
})
