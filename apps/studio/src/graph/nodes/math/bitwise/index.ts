import type { NodeDefinition } from '../../../GraphTypes'
import { bitAndNode } from './bitAnd'
import { bitOrNode } from './bitOr'
import { bitXorNode } from './bitXor'
import { bitNotNode } from './bitNot'
import { shiftLeftNode } from './shiftLeft'
import { shiftRightNode } from './shiftRight'
import { countLeadingZerosNode } from './countLeadingZeros'
import { countTrailingZerosNode } from './countTrailingZeros'
import { countOneBitsNode } from './countOneBits'
import { firstLeadingBitNode } from './firstLeadingBit'
import { firstTrailingBitNode } from './firstTrailingBit'
import { reverseBitsNode } from './reverseBits'
import { extractBitsNode } from './extractBits'
import { insertBitsNode } from './insertBits'
import { dot4U8PackedNode } from './dot4U8Packed'
import { dot4I8PackedNode } from './dot4I8Packed'

export {
  bitAndNode,
  bitOrNode,
  bitXorNode,
  bitNotNode,
  shiftLeftNode,
  shiftRightNode,
  countLeadingZerosNode,
  countTrailingZerosNode,
  countOneBitsNode,
  firstLeadingBitNode,
  firstTrailingBitNode,
  reverseBitsNode,
  extractBitsNode,
  insertBitsNode,
  dot4U8PackedNode,
  dot4I8PackedNode,
}

export const bitwiseNodes: readonly NodeDefinition[] = [
  bitAndNode,
  bitOrNode,
  bitXorNode,
  bitNotNode,
  shiftLeftNode,
  shiftRightNode,
  countLeadingZerosNode,
  countTrailingZerosNode,
  countOneBitsNode,
  firstLeadingBitNode,
  firstTrailingBitNode,
  reverseBitsNode,
  extractBitsNode,
  insertBitsNode,
  dot4U8PackedNode,
  dot4I8PackedNode,
]
