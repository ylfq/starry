/**
 * 通用类 TS 泛型签名 DSL 词法分析器。
 * 完全领域无关，仅负责将签名文本切分为标识符、数字、标点与展开符（`...`）记号流。
 */

/** 词法记号类别。 */
export type TokenKind = 'ident' | 'number' | 'punct' | 'ellipsis' | 'eof'

/** 单个词法记号（附带源码字符偏移量用于报错定位）。 */
export interface Token {
  readonly kind: TokenKind
  readonly value: string
  readonly pos: number
}

/** 将签名字符串扫描为以 `eof` 结尾的词法记号数组；遇到非法字符时抛出带位置信息的语法错误。 */
export function tokenizeSignature(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (source.startsWith('...', i)) {
      tokens.push({ kind: 'ellipsis', value: '...', pos: i })
      i += 3
      continue
    }
    if ('<>,:|()'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch, pos: i })
      i++
      continue
    }
    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < source.length && /[0-9]/.test(source[i]!)) i++
      tokens.push({ kind: 'number', value: source.slice(start, i), pos: start })
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) i++
      tokens.push({ kind: 'ident', value: source.slice(start, i), pos: start })
      continue
    }
    throw new Error(`类型签名语法错误（位置 ${i}）：未知字符 '${ch}' in "${source}"`)
  }
  tokens.push({ kind: 'eof', value: '', pos: source.length })
  return tokens
}
