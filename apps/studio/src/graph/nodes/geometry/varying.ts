/**
 * 顶点阶段计算与跨阶段插值节点（`varying`）。
 * 1:1 对应 Three.js TSL 原生 `varying(node, name)`（`VaryingNode` / `vertexStage`）：
 * 强制在顶点着色器阶段求值上游表达式，并经光栅化硬件插值（透视/线性/平坦）传递至片元着色器。
 */

import { isScalarType, laneCount, type MathType, type VectorType } from '../../../math'
import type { VaryingInterpolation, VaryingSampling } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam, rangeParam, stringParam, tupleParam, type ParamSpec } from '../../ParamSpecs'

function makeVaryingInputParam(type: MathType): ParamSpec {
  const desc = '将在顶点着色器阶段求值并插值传递至片元阶段的输入表达式'
  const defaults = Array<number>(laneCount(type)).fill(0)
  if (!isScalarType(type)) return tupleParam('value', '顶点值', type as VectorType, defaults, desc)
  return rangeParam(
    'value',
    '顶点值',
    0,
    type === 'uint' ? 0 : -10,
    10,
    type === 'scalar' ? 0.01 : 1,
    {
      valueType: type,
      softRange: true,
      description: desc,
    },
  )
}

function readInterpolation(raw: unknown): VaryingInterpolation {
  return raw === 'linear' || raw === 'flat' ? raw : 'perspective'
}

function readSampling(raw: unknown): VaryingSampling {
  return raw === 'center' || raw === 'centroid' || raw === 'sample' || raw === 'first' || raw === 'either'
    ? raw
    : 'auto'
}

/** 将上游子图显式绑定至顶点阶段计算并按指定插值修饰符传递给片元阶段的 Varying 桥接节点。 */
export const varyingBridgeNode: NodeDefinition = defineNode({
  kind: 'varying',
  label: '顶点插值 Varying',
  en: 'Vert → Frag',
  color: '#889ee0',
  description:
    '对应 Three.js TSL 原生 varying(node, name) / vertexStage(node)：将上游子图置于顶点着色器阶段求值，并经光栅化插值传入片元着色器（支持透视、线性与平坦插值）。',
  types: ['<N extends GenDim, T extends Num>(value: gen<N, T>): gen<N, T>'],
  idStyle: 'pivot',
  preferredFirst: 'color',
  overloadable: true,
  signatureSelectable: true,
  spatial: true,
  wrapOutput: true,
  outputLabel: '片元值',
  monomorph({ outputs }) {
    const outType = (outputs[0]?.type ?? 'color') as MathType
    const defaults = Array<number>(laneCount(outType)).fill(0)
    return {
      inputs: [{ key: 'value', label: '顶点值', type: outType }],
      output: outType,
      params: [
        stringParam('name', 'Varying 名称', '', {
          identifier: true,
          placeholder: '留空自动分配，或填 vWave',
          description: '生成的 WGSL Varying 字段名（留空由 TSL 自动哈希去重）',
        }),
        enumParam(
          'interpolation',
          '插值模式',
          'perspective',
          [
            { value: 'perspective', label: '透视' },
            { value: 'linear', label: '线性' },
            { value: 'flat', label: '平坦' },
          ],
          {
            control: 'segmented',
            inline: true,
            description: 'WGSL @interpolate 插值模式（i32 / u32 整数类型按规范自动使用平坦 Flat 插值）',
          },
        ),
        enumParam(
          'sampling',
          '采样修饰',
          'auto',
          [
            { value: 'auto', label: '默认 Auto' },
            { value: 'center', label: '像素中心 Center' },
            { value: 'centroid', label: '质心 Centroid' },
            { value: 'sample', label: '逐样本 Sample' },
            { value: 'first', label: '首顶点 First' },
            { value: 'either', label: '任意顶点 Either' },
          ],
          { description: 'WGSL @interpolate 子像素或激发顶点采样位置修饰符' },
        ),
        makeVaryingInputParam(outType),
      ],
      compile({ node, ops, inputs }) {
        const expr = inputs.typed('value', outType, defaults)
        return ops.varying(
          expr,
          outType,
          String(node.params.name ?? ''),
          readInterpolation(node.params.interpolation),
          readSampling(node.params.sampling),
        )
      },
    }
  },
  compile({ node, ops, inputs }) {
    const expr = inputs.typed('value', 'color', [0, 0, 0])
    return ops.varying(
      expr,
      'color',
      String(node.params.name ?? ''),
      readInterpolation(node.params.interpolation),
      readSampling(node.params.sampling),
    )
  },
})
