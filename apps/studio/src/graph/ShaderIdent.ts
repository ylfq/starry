/**
 * WGSL / TSL / TypeScript 合法着色器标识符规整与去重命名工具。
 * 供材质级 Uniform/Attribute、自定义聚合节点端口与着色器代码导出器共享。
 */

/** WGSL §5.1 与 JS/TS 保留关键字及原型危险键黑名单（禁止直接用作着色器/导出标识符）。 */
const RESERVED_SHADER_IDENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'alias',
  'break',
  'case',
  'class',
  'const',
  'const_assert',
  'continue',
  'continuing',
  'default',
  'diagnostic',
  'discard',
  'do',
  'else',
  'enable',
  'export',
  'extends',
  'false',
  'fn',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'loop',
  'new',
  'null',
  'override',
  'requires',
  'return',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'uniform',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

/**
 * 将任意用户输入的字符串安全规整为合法的 WGSL / TSL / TypeScript 变量标识符：
 * - 拒绝单下划线 `_` 与 `__` 双下划线前缀（WGSL §5.1 禁止）；
 * - 数字开头自动加安全前缀 `v_`；
 * - 规避 WGSL/JS 保留关键字与 `__proto__` 等原型污染键。
 */
export function sanitizeShaderIdent(raw: unknown, fallback: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return fallback
  let cleaned = trimmed.replace(/[^a-zA-Z0-9_]/g, '_')
  if (!cleaned || /^_+$/.test(cleaned)) return fallback
  cleaned = cleaned.replace(/^_{2,}/, 'v_')
  if (/^[0-9]/.test(cleaned)) cleaned = `v_${cleaned}`
  if (RESERVED_SHADER_IDENTS.has(cleaned)) cleaned = `v_${cleaned}`
  return cleaned || fallback
}

/** 生成不与已有集合冲突的合法唯一标识符（自动按 `_2`、`_3` 递增去重）。 */
export function uniqueIdentifier(
  desired: string,
  fallbackPrefix: string,
  existing: Iterable<string>,
  sanitize: (raw: string, fallback: string) => string = sanitizeShaderIdent,
): string {
  const taken = new Set(existing)
  const base = sanitize(desired, fallbackPrefix)
  if (!taken.has(base)) return base
  const stem = base.replace(/_\d+$/, '') || fallbackPrefix
  let index = 2
  while (taken.has(`${stem}_${index}`)) index++
  return `${stem}_${index}`
}
