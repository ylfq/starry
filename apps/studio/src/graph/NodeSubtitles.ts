/**
 * 节点卡片副标题统一解析与数学运算公式映射表。
 *
 * 设计约束：
 * - 所有画布节点副标题保持极简（控制在 15 个 ASCII 字符以内），确保在 166px / 200px / 212px / 224px 卡片上均完整显示无省略号；
 * - 数学、向量、矩阵、逻辑、位运算、类型转换与打包拆分节点统一以简明计算公式作为副标题，取代冗余的英文长描述与输出行公式。
 */

import type { GNode } from './GraphTypes'

/** 副标题解析可接受的最小节点结构（支持完整 `GNode` 或仅含 `kind` 的轻量引用）。 */
export type NodeSubtitleTarget = Pick<GNode, 'kind'> & {
  readonly signature?: GNode['signature'] | undefined
  readonly params?: GNode['params'] | undefined
}

/**
 * 数学、向量矩阵及构造拆分节点的简明计算公式字典（单行无省略号，适配 200px 卡片标题栏宽度）。
 */
export const MATH_NODE_FORMULAS: Readonly<Record<string, string>> = Object.freeze({
  // ── 四则与代数 ──
  add: 'a + b',
  subtract: 'a − b',
  product: 'a × b',
  divide: 'a ÷ b',
  'wgsl.remainder': 'a % b',
  'wgsl.fma': 'a × b + c',
  'wgsl.negate': '−x',
  abs: '|x|',
  'wgsl.sign': 'sign(x)',

  // ── 范围与插值 ──
  mapRange: 'a..b → c..d',
  'wgsl.clamp': 'clamp(x, a, b)',
  'wgsl.saturate': 'clamp(x, 0, 1)',
  'wgsl.mix': 'mix(a, b, t)',
  'wgsl.step': 'step(e, x)',
  'wgsl.smoothstep': 'smooth(a, b, x)',
  min: 'min(a, b)',
  max: 'max(a, b)',

  // ── 指数与对数 ──
  'wgsl.pow': 'x^y',
  'wgsl.sqrt': '√x',
  'wgsl.inverseSqrt': '1 / √x',
  'wgsl.exp': 'e^x',
  'wgsl.exp2': '2^x',
  'wgsl.log': 'ln(x)',
  'wgsl.log2': 'log₂(x)',

  // ── 三角与双曲 ──
  sin: 'sin(x)',
  cos: 'cos(x)',
  'wgsl.tan': 'tan(x)',
  'wgsl.atan2': 'atan2(y, x)',
  'wgsl.asin': 'asin(x)',
  'wgsl.acos': 'acos(x)',
  'wgsl.atan': 'atan(x)',
  'wgsl.radians': 'x × π/180',
  'wgsl.degrees': 'x × 180/π',
  'wgsl.sinh': 'sinh(x)',
  'wgsl.cosh': 'cosh(x)',
  'wgsl.tanh': 'tanh(x)',
  'wgsl.asinh': 'asinh(x)',
  'wgsl.acosh': 'acosh(x)',
  'wgsl.atanh': 'atanh(x)',

  // ── 取整与分解 ──
  fract: 'x − ⌊x⌋',
  'wgsl.floor': '⌊x⌋',
  'wgsl.ceil': '⌈x⌉',
  'wgsl.round': 'round(x)',
  'wgsl.trunc': 'trunc(x)',
  'wgsl.modfWhole': 'modf(x).whole',
  'wgsl.modfFract': 'modf(x).fract',
  'wgsl.frexpFract': 'frexp(x).fract',
  'wgsl.frexpExp': 'frexp(x).exp',
  'wgsl.ldexp': 'x × 2^e',
  'wgsl.quantizeToF16': 'f16(x)',

  // ── 比较与逻辑 ──
  'wgsl.select': 'c ? b : a',
  'wgsl.eq': 'a == b',
  'wgsl.notEqual': 'a != b',
  'wgsl.lessThan': 'a < b',
  'wgsl.lessEqual': 'a <= b',
  'wgsl.greaterThan': 'a > b',
  'wgsl.greaterEqual': 'a >= b',
  'wgsl.logicalAnd': 'a && b',
  'wgsl.logicalOr': 'a || b',
  'wgsl.logicalNot': '!x',
  'wgsl.all': 'all(x)',
  'wgsl.any': 'any(x)',

  // ── 类型转换与常量 ──
  'wgsl.value': 'const(x)',
  'wgsl.castF32': 'f32(x)',
  'wgsl.castI32': 'i32(x)',
  'wgsl.castU32': 'u32(x)',
  'wgsl.castBool': 'bool(x)',
  'wgsl.bitcastF32': 'bitcast<f32>',
  'wgsl.bitcastI32': 'bitcast<i32>',
  'wgsl.bitcastU32': 'bitcast<u32>',

  // ── 整数位运算 ──
  'wgsl.bitAnd': 'a & b',
  'wgsl.bitOr': 'a | b',
  'wgsl.bitXor': 'a ^ b',
  'wgsl.bitNot': '~x',
  'wgsl.shiftLeft': 'a << b',
  'wgsl.shiftRight': 'a >> b',
  'wgsl.extractBits': 'bits(x, o, c)',
  'wgsl.insertBits': 'insBits(a, b)',
  'wgsl.reverseBits': 'revBits(x)',
  'wgsl.countOneBits': 'popcnt(x)',
  'wgsl.countLeadingZeros': 'clz(x)',
  'wgsl.countTrailingZeros': 'ctz(x)',
  'wgsl.firstLeadingBit': 'msb(x)',
  'wgsl.firstTrailingBit': 'lsb(x)',
  'wgsl.dot4I8Packed': 'dot4i8(a, b)',
  'wgsl.dot4U8Packed': 'dot4u8(a, b)',

  // ── 打包与解包 ──
  'wgsl.pack4x8unorm': '4×u8 → u32',
  'wgsl.pack4x8snorm': '4×i8n → u32',
  'wgsl.pack2x16unorm': '2×u16 → u32',
  'wgsl.pack2x16snorm': '2×i16n → u32',
  'wgsl.pack2x16float': '2×f16 → u32',
  'wgsl.pack4xI8': 'vec4i → u32',
  'wgsl.pack4xU8': 'vec4u → u32',
  'wgsl.pack4xI8Clamp': 'clamp4i → u32',
  'wgsl.pack4xU8Clamp': 'clamp4u → u32',
  'wgsl.unpack4x8unorm': 'u32 → 4×u8n',
  'wgsl.unpack4x8snorm': 'u32 → 4×i8n',
  'wgsl.unpack2x16unorm': 'u32 → 2×u16n',
  'wgsl.unpack2x16snorm': 'u32 → 2×i16n',
  'wgsl.unpack2x16float': 'u32 → 2×f16',
  'wgsl.unpack4xI8': 'u32 → vec4i',
  'wgsl.unpack4xU8': 'u32 → vec4u',

  // ── 向量与矩阵代数 ──
  'wgsl.dot': 'a · b',
  'wgsl.cross': 'a × b',
  'wgsl.normalize': 'v / |v|',
  'wgsl.length': '|v|',
  'wgsl.distance': '|a − b|',
  'wgsl.reflect': 'reflect(I, N)',
  'wgsl.refract': 'refract(I,N,η)',
  'wgsl.faceForward': 'faceFwd(N,I,R)',
  'wgsl.transpose': 'transpose(M)',
  'wgsl.determinant': 'det(M)',
  'wgsl.element': 'v[i]',
  'wgsl.column': 'M[c]',

  // ── 构造与拆分 ──
  combine: 'x, y → vecN',
  split: 'vecN → x, y',
  'wgsl.splat': 'x → vecN',
  combineMatrix: 'cols → matN',
  splitMatrix: 'matN → cols',
})

const SPACE_LABEL_EN: Readonly<Record<string, string>> = Object.freeze({
  local: 'Local',
  world: 'World',
  view: 'View',
})

const TANGENT_DIR_SUBTITLE: Readonly<Record<string, string>> = Object.freeze({
  tangentToWorld: 'Tan → World',
  tangentToLocal: 'Tan → Local',
  worldToTangent: 'World → Tan',
  localToTangent: 'Local → Tan',
})

/**
 * 解析节点卡片、检查器与星河视图统一展示的简明副标题：
 * - `uniform` / `attribute` 节点直接展示已绑定的自定义参数/属性名（未绑定时显示 `未绑定`）；
 * - `spaceTransform` / `toClipSpace` / `tangentTransform` 节点动态展示起止空间方向；
 * - `varying` 节点在指定自定义插值变量名时直接展示变量名，否则显示 `Vert → Frag`；
 * - 数学/向量/矩阵/构造拆分节点统一展示简明计算公式；
 * - 其余节点展示精简后的短英文标识。
 */
export function formatNodeSubtitle(
  node: NodeSubtitleTarget,
  fallbackEn: string,
  boundMaterialDefName?: string,
): string {
  if (node.kind === 'uniform' || node.kind === 'attribute' || node.kind === 'aggregateInput') {
    return boundMaterialDefName?.trim() || '未绑定'
  }
  if (node.kind === 'spaceTransform') {
    const from = SPACE_LABEL_EN[String(node.params?.fromSpace ?? 'local')] ?? 'Local'
    const to = SPACE_LABEL_EN[String(node.params?.toSpace ?? 'world')] ?? 'World'
    return `${from} → ${to}`
  }
  if (node.kind === 'toClipSpace') {
    const from = SPACE_LABEL_EN[String(node.params?.fromSpace ?? 'local')] ?? 'Local'
    return `${from} → Clip`
  }
  if (node.kind === 'tangentTransform') {
    return TANGENT_DIR_SUBTITLE[String(node.params?.direction ?? 'tangentToWorld')] ?? 'Tan → World'
  }
  if (node.kind === 'sampleTexture') {
    const texShort: Record<string, string> = {
      textureCube: 'Cube',
      texture3d: '3D',
      texture2dArray: '2D[]',
    }
    const modeShort: Record<string, string> = {
      sample: 'Sample',
      triplanar: 'Triplanar',
      level: 'LOD',
      bias: 'Bias',
      grad: 'Grad',
      load: 'Load',
      bicubic: 'Bicubic',
    }
    const texTag = texShort[String(node.signature ?? '')] ?? '2D'
    const modeKey = String(node.params?.mode ?? (node.params?.projection === 'triplanar' ? 'triplanar' : 'sample'))
    return `${texTag} · ${modeShort[modeKey] ?? 'Sample'}`
  }
  if (node.kind === 'textureSize') {
    const texShort: Record<string, string> = {
      textureCube: 'Cube Size',
      texture3d: '3D Size',
      texture2dArray: '2D[] Size',
    }
    return texShort[String(node.signature ?? '')] ?? '2D Size'
  }
  if (node.kind === 'varying') {
    const rawIdent = typeof node.params?.name === 'string' ? node.params.name.trim() : ''
    return rawIdent || 'Vert → Frag'
  }
  if (node.kind === 'aggregateOutput') {
    return fallbackEn
  }
  if (node.kind.startsWith('agg:')) {
    return fallbackEn || 'Custom Node'
  }
  const formula = MATH_NODE_FORMULAS[node.kind]
  if (formula) return formula
  return fallbackEn
}
