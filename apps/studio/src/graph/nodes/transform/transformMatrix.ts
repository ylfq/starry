/** 「变换矩阵（Transform Matrix）」2D/3D 齐次 TRS 矩阵构造节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam, tupleParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 按 T × R × S 顺序构造二维 `mat3` 或三维 `mat4` 齐次变换矩阵的节点。 */
export const transformMatrixNode: NodeDefinition = defineNode({
  kind: 'transformMatrix',
  label: '变换矩阵',
  en: 'TRS Matrix',
  color: '#7ec4a8',
  icon: 'transformMatrix',
  description: '由位移、旋转角度与缩放按 T × R × S 顺序构造齐次变换矩阵（二维空间输出 mat3，三维空间输出 mat4）。',
  types: [
    '(translate: f32 | vec<2, f32>, rotation: f32, scale: f32 | vec<2, f32>): mat<3>',
    '(translate: f32 | vec<3, f32>, rotation: f32 | vec<3, f32>, scale: f32 | vec<3, f32>): mat<4>',
  ],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  wrapOutput: true,
  outputLabel: '变换矩阵',
  library: {
    name: 'TRS',
    group: '矩阵运算',
    search: ['变换矩阵', '矩阵构造', '位移', '平移', '旋转', '缩放', 'translate', 'rotate', 'scale', 'trs', 'mat3', 'mat4', '2d', '3d'],
  },
  monomorph({ bindings }) {
    if (bindings.clauseIndex === 0) {
      return {
        en: '2D TRS',
        output: 'mat3',
        params: [
          tupleParam('translate', '位移', 'uv', [0, 0], '沿 X / Y 坐标轴施加的平移偏移量'),
          rangeParam('rotation', '旋转角度', 0, -180, 180, 1, {
            softRange: true,
            description: '绕原点旋转的角度（单位：度）',
          }),
          tupleParam('scale', '缩放', 'uv', [1, 1], '沿 X / Y 坐标轴的缩放比例'),
        ],
        compile({ ops, inputs }) {
          const tr = ops.let(inputs.typed('translate', 'uv', [0, 0]))
          const sc = ops.let(inputs.typed('scale', 'uv', [1, 1]))
          const rad = ops.let(ops.radians(inputs.typed('rotation', 'scalar', [0])))
          const c = ops.let(ops.cos(rad))
          const s = ops.let(ops.sin(rad))
          const sx = ops.comp(sc, 'x')
          const sy = ops.comp(sc, 'y')
          return ops.mat(
            'mat3',
            ops.vec('color', ops.mul(c, sx), ops.mul(s, sx), ops.n(0)),
            ops.vec('color', ops.mul(ops.sub(0, s), sy), ops.mul(c, sy), ops.n(0)),
            ops.vec('color', ops.comp(tr, 'x'), ops.comp(tr, 'y'), ops.n(1)),
          )
        },
      }
    }
    return {
      en: '3D TRS',
      output: 'mat4',
      params: [
        tupleParam('translate', '位移', 'color', [0, 0, 0], '沿 X / Y / Z 坐标轴施加的平移偏移量'),
        tupleParam('rotation', '旋转角度', 'color', [0, 0, 0], '绕 X / Y / Z 轴的欧拉旋转角度（单位：度）'),
        tupleParam('scale', '缩放', 'color', [1, 1, 1], '沿 X / Y / Z 坐标轴的缩放比例'),
      ],
      compile({ ops, inputs }) {
        const tr = ops.let(inputs.typed('translate', 'color', [0, 0, 0]))
        const sc = ops.let(inputs.typed('scale', 'color', [1, 1, 1]))
        const r = ops.let(ops.radians(inputs.typed('rotation', 'color', [0, 0, 0])))
        const rx = ops.comp(r, 'x')
        const ry = ops.comp(r, 'y')
        const rz = ops.comp(r, 'z')
        const cx = ops.let(ops.cos(rx))
        const sx = ops.let(ops.sin(rx))
        const cy = ops.let(ops.cos(ry))
        const sy = ops.let(ops.sin(ry))
        const cz = ops.let(ops.cos(rz))
        const sz = ops.let(ops.sin(rz))
        const c0 = ops.mul(ops.vec('vec4', ops.mul(cz, cy), ops.mul(sz, cy), ops.sub(0, sy), ops.n(0)), ops.comp(sc, 'x'))
        const c1 = ops.mul(
          ops.vec(
            'vec4',
            ops.sub(ops.mul(ops.mul(cz, sy), sx), ops.mul(sz, cx)),
            ops.add(ops.mul(ops.mul(sz, sy), sx), ops.mul(cz, cx)),
            ops.mul(cy, sx),
            ops.n(0),
          ),
          ops.comp(sc, 'y'),
        )
        const c2 = ops.mul(
          ops.vec(
            'vec4',
            ops.add(ops.mul(ops.mul(cz, sy), cx), ops.mul(sz, sx)),
            ops.sub(ops.mul(ops.mul(sz, sy), cx), ops.mul(cz, sx)),
            ops.mul(cy, cx),
            ops.n(0),
          ),
          ops.comp(sc, 'z'),
        )
        const c3 = ops.vec('vec4', ops.comp(tr, 'x'), ops.comp(tr, 'y'), ops.comp(tr, 'z'), ops.n(1))
        return ops.mat('mat4', c0, c1, c2, c3)
      },
    }
  },
  compile({ ops }) {
    return ops.zero('mat3')
  },
})
