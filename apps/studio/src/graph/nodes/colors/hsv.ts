/** 「色相饱和度（HSV）」颜色调节节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { colorParam, rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** HSV 色彩空间色相旋转、饱和度缩放与明度增益节点。 */
export const hsvNode: NodeDefinition = defineNode({
  kind: 'hsv',
  label: '色相饱和度',
  en: 'HSV Adjust',
  color: '#ce916d',
  description: '在 HSV 色彩空间中对输入 RGB 颜色执行色相旋转、饱和度缩放与明度增益。',
  types: ['(color: f32 | vec<3, f32>, hue: f32, saturation: f32, value: f32): vec<3, f32>'],
  output: 'color',
  outputLabel: '颜色',
  wrapOutput: true,
  params: [
    colorParam('color', '源颜色', '#c78c5e'),
    rangeParam('hue', '色相偏移', 0, -0.5, 0.5, 0.01, { description: '色相环旋转偏移（±0.5 对应 ±180°）' }),
    rangeParam('saturation', '饱和度', 1, 0, 2, 0.01, { softRange: true }),
    rangeParam('value', '明度', 1, 0, 2, 0.01, { softRange: true }),
  ],
  compile({ ops, inputs }) {
    const c = ops.let(inputs.swatch('color'))
    const cr = ops.comp(c, 'x')
    const cg = ops.comp(c, 'y')
    const cb = ops.comp(c, 'z')
    const p = ops.let(
      ops.mix(
        ops.vec('vec4', cb, cg, ops.n(-1), ops.n(2 / 3)),
        ops.vec('vec4', cg, cb, ops.n(0), ops.n(-1 / 3)),
        ops.step(cb, cg),
      ),
    )
    const px = ops.comp(p, 'x')
    const py = ops.comp(p, 'y')
    const pz = ops.comp(p, 'z')
    const pw = ops.comp(p, 'w')
    const q = ops.let(
      ops.mix(ops.vec('vec4', px, py, pw, cr), ops.vec('vec4', cr, py, pz, px), ops.step(px, cr)),
    )
    const qx = ops.comp(q, 'x')
    const qy = ops.comp(q, 'y')
    const qz = ops.comp(q, 'z')
    const qw = ops.comp(q, 'w')
    const d = ops.let(ops.sub(qx, ops.min(qw, qy)))
    const e = 1e-7
    const h = ops.let(
      ops.fract(ops.add(ops.abs(ops.add(qz, ops.div(ops.sub(qw, qy), ops.add(ops.mul(6, d), e)))), inputs.scalar('hue'))),
    )
    const s = ops.let(ops.clamp(ops.mul(ops.div(d, ops.add(qx, e)), inputs.scalar('saturation')), 0, 1))
    const v = ops.let(ops.max(0, ops.mul(qx, inputs.scalar('value'))))
    const k2 = ops.vec('color', ops.n(1), ops.n(2 / 3), ops.n(1 / 3))
    const one3 = ops.vec('color', ops.n(1))
    const p2 = ops.abs(ops.sub(ops.mul(ops.fract(ops.add(ops.vec('color', h), k2)), 6), ops.vec('color', ops.n(3))))
    return ops.mul(v, ops.mix(one3, ops.clamp(ops.sub(p2, one3), 0, 1), s))
  },
})
