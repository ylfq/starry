/**
 * 节点属性面板的签名选择器模型构建器。
 * 针对支持 `vecN<T>` / `T | vecN<T>` 聚合类型的多态节点，构造「维度 N × 元素类型 T」二维独立切换模型；
 * 对其余可切换签名节点（如二维/三维变换、噪声或方阵组合），构造下拉列表选项。
 */

import {
  definitionOf,
  isMathPortType,
  isMatrixTransformKind,
  isNoiseKind,
  portTypeName,
  signaturePivot,
  type GNode,
  type NodeSignature,
} from '../../graph'
import { scalarTypes, scalarWgsl, typeTraits, type ScalarType, type Width } from '../../math'

/** 「维度 N × 标量类型 T」独立药丸切换控件模型。 */
export interface VectorControlModel {
  widths: { value: 1 | Width; label: string; active: boolean; disabled: boolean }[]
  scalars: { value: ScalarType; label: string; active: boolean; disabled: boolean }[]
  /** 根据目标 `(维度, 标量类型)` 优先匹配精确兼容签名，必要时回退到同维度或同标量兼容签名。 */
  findSignature: (nextWidth: 1 | Width, nextScalar: ScalarType) => string | null
}

/** 常规下拉签名选项。 */
export interface SelectableSignatureOption {
  id: string
  label: string
  disabled: boolean
}

const widthOrder: readonly (1 | Width)[] = [1, 2, 3, 4]

/** 构建「维度 N / 类型 T」独立切换模型；若当前节点不适用则返回 `null`。 */
export function buildVectorControls(
  node: GNode | undefined,
  activeSig: NodeSignature | undefined,
  compatibleSignatures: ReadonlySet<string>,
): VectorControlModel | null {
  if (!node || !activeSig) return null
  const def = definitionOf(node.kind)
  if (!def.signatureSelectable || !def.isPolymorphic) return null
  if (isMatrixTransformKind(node.kind) || isNoiseKind(node.kind)) return null

  const sigs = def.selectableSignatures()
  if (sigs.length <= 1) return null

  const entries = sigs.map(sig => {
    const pivot = signaturePivot(sig)
    return pivot && isMathPortType(pivot) ? { sig, traits: typeTraits(pivot) } : null
  })
  if (entries.some(e => e === null || e.traits.shape === 'mat')) return null
  const typed = entries as { sig: NodeSignature; traits: ReturnType<typeof typeTraits> }[]
  if (!typed.some(e => e.traits.shape === 'vec')) return null

  const activePivot = signaturePivot(activeSig)
  if (!activePivot || !isMathPortType(activePivot)) return null
  const activeTraits = typeTraits(activePivot)

  const presentWidths = widthOrder.filter(w => typed.some(e => e.traits.width === w))
  const presentScalars = scalarTypes.filter(s => typed.some(e => e.traits.scalar === s))
  if (presentWidths.length <= 1 && presentScalars.length <= 1) return null

  const findSignature = (targetWidth: 1 | Width, targetScalar: ScalarType): string | null => {
    const exact = typed.find(
      e =>
        e.traits.width === targetWidth &&
        e.traits.scalar === targetScalar &&
        compatibleSignatures.has(e.sig.id),
    )
    if (exact) return exact.sig.id
    const byWidth = typed.find(e => e.traits.width === targetWidth && compatibleSignatures.has(e.sig.id))
    if (byWidth && targetWidth !== activeTraits.width) return byWidth.sig.id
    const byScalar = typed.find(e => e.traits.scalar === targetScalar && compatibleSignatures.has(e.sig.id))
    if (byScalar && targetScalar !== activeTraits.scalar) return byScalar.sig.id
    return null
  }

  return {
    widths:
      presentWidths.length > 1
        ? presentWidths.map(w => ({
            value: w,
            label: w === 1 ? '标量' : `vec${w}`,
            active: activeTraits.width === w,
            disabled: !typed.some(e => e.traits.width === w && compatibleSignatures.has(e.sig.id)),
          }))
        : [],
    scalars:
      presentScalars.length > 1
        ? presentScalars.map(s => ({
            value: s,
            label: scalarWgsl[s],
            active: activeTraits.scalar === s,
            disabled: !typed.some(e => e.traits.scalar === s && compatibleSignatures.has(e.sig.id)),
          }))
        : [],
    findSignature,
  }
}

/** 构建常规下拉签名列表（已由 `VectorControlModel` 接管的节点直接返回空数组）。 */
export function buildSelectableSignatures(
  node: GNode | undefined,
  hasVectorControls: boolean,
  compatibleSignatures: ReadonlySet<string>,
): SelectableSignatureOption[] {
  if (hasVectorControls || !node) return []
  const def = definitionOf(node.kind)
  if (!def.signatureSelectable || !def.isPolymorphic) return []
  const sigs = def.selectableSignatures()
  if (sigs.length <= 1) return []
  return sigs.map(sig => {
    const label = isMatrixTransformKind(node.kind)
      ? sig.id === 'mat3' || sig.id === 'uv'
        ? `二维空间 · ${portTypeName(sig.output ?? 'uv')}`
        : `三维空间 · ${portTypeName(sig.output ?? 'color')}`
      : isNoiseKind(node.kind)
        ? sig.id === 'uv'
          ? '二维 · vec2<f32>'
          : '三维 · vec3<f32>'
        : portTypeName(sig.output ?? sig.previewType ?? 'scalar')
    return {
      id: sig.id,
      label,
      disabled: !compatibleSignatures.has(sig.id),
    }
  })
}
