import { laneCount } from '../../../../math'
import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode, type TypedWgslTemplate } from '../TypedMathNodeFactory'

// 分段计算 2 的幂，避免中间值过早溢出；标量与向量均直接走原生 WGSL。
const nativeLdexp: TypedWgslTemplate = ({ inWgsl, outWgsl, outputType }) => {
  if (laneCount(outputType) === 1) {
    return {
      wgsl: 'let e = clamp(b, -300, 128); let first = clamp(e, -126, 127); return (a * exp2(f32(first))) * exp2(f32(e - first));',
      wgslBody: true,
    }
  }
  const bWgsl = inWgsl[1]!
  return {
    wgsl: `let e = clamp(b, ${bWgsl}(-300), ${bWgsl}(128)); let first = clamp(e, ${bWgsl}(-126), ${bWgsl}(127)); return (a * exp2(${outWgsl}(first))) * exp2(${outWgsl}(e - first));`,
    wgslBody: true,
  }
}

export const ldexpNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.ldexp',
  label: '按二次幂缩放',
  name: 'ldexp',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: i32 | gen<N, i32>): gen<N, f32>'],
  params: {
    a: { label: '尾数', default: 0.75 },
    b: { label: '指数', default: 3 },
  },
  wgsl: nativeLdexp,
})
