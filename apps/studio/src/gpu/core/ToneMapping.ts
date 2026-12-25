/**
 * Three.js r187 原生色调映射常量与 TSL 节点映射工具。
 * 统一服务于实时渲染器管线、离屏 PNG/MRT 烘焙与 MCP 截图后处理，确保 7 种算法完全复用 Three.js 原生实现。
 */

import { toneMapping, toneMappingExposure } from 'three/tsl'
import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  CineonToneMapping,
  LinearToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  ReinhardToneMapping,
  type Node,
  type ToneMapping,
} from 'three/webgpu'
import { clampExposure, DEFAULT_TONE_MAPPING, type ToneMappingMode } from '../types'

/** 将应用层色调映射标识映射为 Three.js 渲染器常量。 */
export function toThreeToneMapping(mode: ToneMappingMode = DEFAULT_TONE_MAPPING): ToneMapping {
  switch (mode) {
    case 'none':
      return NoToneMapping
    case 'linear':
      return LinearToneMapping
    case 'reinhard':
      return ReinhardToneMapping
    case 'cineon':
      return CineonToneMapping
    case 'aces':
      return ACESFilmicToneMapping
    case 'agx':
      return AgXToneMapping
    case 'neutral':
      return NeutralToneMapping
  }
}

/**
 * 对线性 RGB 表达式施加 Three.js 原生 TSL `toneMapping()` 变换（`none` 时原样透传非负线性值）。
 * 当 `exposure` 省略时绑定渲染器动态 `toneMappingExposure` 节点，调节曝光无需重编译着色器。
 */
export function applyToneMappingTsl(
  raw: Node<'vec3'>,
  mode: ToneMappingMode = DEFAULT_TONE_MAPPING,
  exposure?: number,
): Node<'vec3'> {
  const pos = raw.max(0)
  if (mode === 'none') return pos
  const exposureArg = exposure === undefined ? toneMappingExposure : clampExposure(exposure)
  return toneMapping(toThreeToneMapping(mode), exposureArg, pos) as Node<'vec3'>
}
