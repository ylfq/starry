import type { NodeDefinition } from '../../../GraphTypes'
import { pack2x16unormNode } from './pack2x16unorm'
import { unpack2x16unormNode } from './unpack2x16unorm'
import { pack2x16snormNode } from './pack2x16snorm'
import { unpack2x16snormNode } from './unpack2x16snorm'
import { pack4x8unormNode } from './pack4x8unorm'
import { unpack4x8unormNode } from './unpack4x8unorm'
import { pack4x8snormNode } from './pack4x8snorm'
import { unpack4x8snormNode } from './unpack4x8snorm'
import { pack4xU8Node } from './pack4xU8'
import { pack4xU8ClampNode } from './pack4xU8Clamp'
import { unpack4xU8Node } from './unpack4xU8'
import { pack4xI8Node } from './pack4xI8'
import { pack4xI8ClampNode } from './pack4xI8Clamp'
import { unpack4xI8Node } from './unpack4xI8'
import { pack2x16floatNode } from './pack2x16float'
import { unpack2x16floatNode } from './unpack2x16float'

export {
  pack2x16unormNode,
  unpack2x16unormNode,
  pack2x16snormNode,
  unpack2x16snormNode,
  pack4x8unormNode,
  unpack4x8unormNode,
  pack4x8snormNode,
  unpack4x8snormNode,
  pack4xU8Node,
  pack4xU8ClampNode,
  unpack4xU8Node,
  pack4xI8Node,
  pack4xI8ClampNode,
  unpack4xI8Node,
  pack2x16floatNode,
  unpack2x16floatNode,
}

export const packingNodes: readonly NodeDefinition[] = [
  pack2x16unormNode,
  unpack2x16unormNode,
  pack2x16snormNode,
  unpack2x16snormNode,
  pack4x8unormNode,
  unpack4x8unormNode,
  pack4x8snormNode,
  unpack4x8snormNode,
  pack4xU8Node,
  pack4xU8ClampNode,
  unpack4xU8Node,
  pack4xI8Node,
  pack4xI8ClampNode,
  unpack4xI8Node,
  pack2x16floatNode,
  unpack2x16floatNode,
]
