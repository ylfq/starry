import { components } from '../../../math'
import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNode } from '../math/TypedMathNodeFactory'

export const combineNode: NodeDefinition = defineTypedMathNode({
  kind: 'combine',
  label: '向量组合',
  en: 'Combine vec<N, T>',
  name: 'Combine',
  group: '组合与拆分',
  icon: 'combine',
  types: ['<N, T>(...lanes: Tuple<N, T>): vec<N, T>'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  component: true,
  libraryName: 'Combine',
  libraryGroup: '组合与拆分',
  quickSearch: false,
  description: '基于泛型 vec<N, T> 自动推断维度 N 与元素类型 T，将标量分量（X / Y / Z / W）组合为向量。',
  search: [
    'vecN vec<N, T> vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 f32 i32 u32 bool',
    '向量 组合 构造 合并 拼接 compose merge join construct',
  ],
  portMeta: ({ laneIndex = 0 }) => {
    const lane = components[laneIndex]!.toUpperCase()
    return {
      label: lane,
      description: `输出向量的 ${lane} 分量`,
      default: Number(laneIndex === 0),
    }
  },
  wgsl: ({ outWgsl, inputs }) => `${outWgsl}(${inputs.map(p => p.key).join(', ')})`,
})
