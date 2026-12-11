import { arg, op } from '../../../math'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam, tupleParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

const trs2DSpec = op(
  'transformMatrix:mat3',
  '变换矩阵',
  'TRS',
  '变换',
  [arg('translate', 'uv', [0, 0], '位移'), arg('rotation', 'scalar', 0, '旋转角度'), arg('scale', 'uv', [1, 1], '缩放')],
  'mat3',
  `let rad = radians(rotation);
let c = cos(rad);
let s = sin(rad);
return mat3x3<f32>(
  vec3<f32>(c * scale.x, s * scale.x, 0.0),
  vec3<f32>(-s * scale.y, c * scale.y, 0.0),
  vec3<f32>(translate.x, translate.y, 1.0)
);`,
  { wgslBody: true },
)

const trs3DSpec = op(
  'transformMatrix:mat4',
  '变换矩阵',
  'TRS',
  '变换',
  [
    arg('translate', 'color', [0, 0, 0], '位移'),
    arg('rotation', 'color', [0, 0, 0], '旋转角度'),
    arg('scale', 'color', [1, 1, 1], '缩放'),
  ],
  'mat4',
  `let r = radians(rotation);
let cx = cos(r.x);
let sx = sin(r.x);
let cy = cos(r.y);
let sy = sin(r.y);
let cz = cos(r.z);
let sz = sin(r.z);
return mat4x4<f32>(
  vec4<f32>(cz * cy, sz * cy, -sy, 0.0) * scale.x,
  vec4<f32>(cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx, 0.0) * scale.y,
  vec4<f32>(cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx, 0.0) * scale.z,
  vec4<f32>(translate.x, translate.y, translate.z, 1.0)
);`,
  { wgslBody: true },
)

export const transformMatrixNode: NodeDefinition = defineNode({
  kind: 'transformMatrix',
  label: '变换矩阵',
  en: 'Transform Matrix',
  group: '变换',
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
  library: {
    name: 'TRS',
    group: '矩阵运算',
    search: ['变换矩阵', '矩阵构造', '位移', '平移', '旋转', '缩放', 'translate', 'rotate', 'scale', 'trs', 'mat3', 'mat4', '2d', '3d'],
  },
  monomorph({ bindings }) {
    if (bindings.clauseIndex === 0) {
      return {
        en: '2D TRS · mat3',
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
          return ops.math(trs2DSpec, [
            inputs.typed('translate', 'uv', [0, 0]),
            inputs.typed('rotation', 'scalar', [0]),
            inputs.typed('scale', 'uv', [1, 1]),
          ])
        },
      }
    }
    return {
      en: '3D TRS · mat4',
      output: 'mat4',
      params: [
        tupleParam('translate', '位移', 'color', [0, 0, 0], '沿 X / Y / Z 坐标轴施加的平移偏移量'),
        tupleParam('rotation', '旋转角度', 'color', [0, 0, 0], '绕 X / Y / Z 轴的欧拉旋转角度（单位：度）'),
        tupleParam('scale', '缩放', 'color', [1, 1, 1], '沿 X / Y / Z 坐标轴的缩放比例'),
      ],
      compile({ ops, inputs }) {
        return ops.math(trs3DSpec, [
          inputs.typed('translate', 'color', [0, 0, 0]),
          inputs.typed('rotation', 'color', [0, 0, 0]),
          inputs.typed('scale', 'color', [1, 1, 1]),
        ])
      },
    }
  },
  compile({ ops }) {
    return ops.zero('mat3')
  },
})
