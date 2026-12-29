/** 「视口信息（Viewport）」渲染缓冲区尺寸、像素比与视口矩形纯输出节点定义。 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 聚合输出渲染缓冲区像素尺寸、设备像素比 DPR 与视口矩形（`screenSize` / `screenDPR` / `viewport`）的纯输出节点。 */
export const viewportInfoNode: NodeDefinition = defineNode({
  kind: 'viewportInfo',
  label: '视口信息',
  en: 'Viewport',
  color: '#76b3c6',
  description:
    '纯输出当前渲染目标的视口信息：屏幕像素尺寸 screenSize、设备像素比 screenDPR 与视口像素矩形 viewport (x, y, w, h)。',
  outputs: [
    { key: 'size', label: '屏幕尺寸', type: 'uv' },
    { key: 'dpr', label: '像素比 DPR', type: 'scalar' },
    { key: 'rect', label: '视口矩形', type: 'vec4' },
  ],
  previewType: 'uv',
  compile({ ops }) {
    return lazySplitOutput('size', {
      size: () => ops.let(ops.uniform('builtin:uni:screenSize', 'uv')),
      dpr: () => ops.let(ops.uniform('builtin:uni:screenDPR', 'scalar')),
      rect: () => ops.let(ops.uniform('builtin:uni:viewport', 'vec4')),
    })
  },
})
