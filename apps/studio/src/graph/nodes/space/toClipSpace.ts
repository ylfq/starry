/** 「坐标转裁剪空间（To Clip Space）」相机透视投影变换节点定义。 */

import { splitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'

/** 将本地/世界/观察空间三维坐标投影至齐次裁剪空间，同步输出 `vec4` 裁剪坐标、NDC 与屏幕 UV 的节点。 */
export const toClipSpaceNode: NodeDefinition = defineNode({
  kind: 'toClipSpace',
  label: '坐标转裁剪空间',
  en: 'Clip Space',
  color: '#68b89f',
  icon: 'clipSpace',
  description:
    '将本地、世界或观察空间三维坐标投影至相机齐次裁剪空间，同时输出 vec4 裁剪坐标（可直连顶点输出）、透视除法后的 NDC 坐标与归一化屏幕 UV。',
  inputs: [
    {
      key: 'coord',
      label: '空间坐标',
      type: 'color',
      description: '待投影的三维坐标；未连线时默认取本地或世界顶点位置',
    },
  ],
  outputs: [
    { key: 'clip', label: '裁剪坐标', type: 'vec4' },
    { key: 'ndc', label: 'NDC 坐标', type: 'color' },
    { key: 'screenUV', label: '屏幕 UV', type: 'uv' },
  ],
  params: [
    enumParam(
      'fromSpace',
      '来源空间',
      'local',
      [
        { value: 'local', label: '本地' },
        { value: 'world', label: '世界' },
        { value: 'view', label: '观察' },
      ],
      { control: 'segmented', inline: true },
    ),
  ],
  previewType: 'uv',
  spatial: connected => !connected.has('coord'),
  compile({ node, ops, inputs }) {
    const from = node.params.fromSpace
    const fallback =
      from === 'world'
        ? ops.builtin('positionWorld')
        : from === 'view'
          ? ops.zero('color')
          : ops.builtin('positionLocal')
    const p = ops.let(inputs.input('coord', fallback))
    const p4 = ops.vec('vec4', ops.comp(p, 'x'), ops.comp(p, 'y'), ops.comp(p, 'z'), ops.n(1))

    const view4 =
      from === 'view'
        ? p4
        : from === 'world'
          ? ops.mul(ops.uniform('builtin:uni:cameraViewMatrix', 'mat4'), p4)
          : ops.mul(ops.uniform('builtin:uni:modelViewMatrix', 'mat4'), p4)

    const projMat = ops.uniform('builtin:uni:cameraProjectionMatrix', 'mat4')
    const clip = ops.let(ops.mul(projMat, view4))
    const cx = ops.comp(clip, 'x')
    const cy = ops.comp(clip, 'y')
    const cz = ops.comp(clip, 'z')
    const cw = ops.comp(clip, 'w')
    const safeW = ops.let(ops.max(ops.abs(cw), 1e-6))
    const invW = ops.let(ops.div(cw, ops.mul(safeW, safeW)))
    const ndc = ops.let(ops.vec('color', ops.mul(cx, invW), ops.mul(cy, invW), ops.mul(cz, invW)))
    const screenUV = ops.let(
      ops.vec(
        'uv',
        ops.add(ops.mul(ops.comp(ndc, 'x'), 0.5), 0.5),
        ops.add(ops.mul(ops.comp(ndc, 'y'), 0.5), 0.5),
      ),
    )
    return splitOutput(screenUV, { clip, ndc, screenUV })
  },
})
