/**
 * 读数计算着色器的 `u32` 存储缓冲区位模式打包工具。
 * 将任意标量、向量与列主序方阵通过无损位转换写入连续 `u32` 数组，供 CPU 侧按类型视图解码。
 */

import { bitcast, element, float, floatBitsToUint, select, split, uint } from 'three/tsl'
import { VarNode, type Node, type StorageBufferNode } from 'three/webgpu'
import { components, laneCount, laneType, matrixSize, type MathType, type ScalarType } from '../math'

const matColumn = element as unknown as (matrix: Node, index: Node) => Node

/** 将单个标量表达式按位模式无损编码为 `uint` 节点。 */
export function encodeScalar(value: Node, type: ScalarType): Node {
  switch (type) {
    case 'scalar':
      return floatBitsToUint(float(value as Node<'float'>))
    case 'int':
      return bitcast(value, 'uint')
    case 'uint':
      return value
    case 'bool':
      return select(value as Node<'bool'>, uint(1), uint(0))
  }
}

/** 将任意原生数学类型表达式展开为连续的 `u32` 字并写入输出存储缓冲区。 */
export function encodeValue(out: StorageBufferNode<'uint'>, offset: number, value: Node, type: MathType): void {
  const mSize = matrixSize(type)
  if (mSize) {
    const m = new VarNode(value, null, true)
    for (let c = 0; c < mSize; c++) {
      const col = new VarNode(matColumn(m, uint(c)), null, true)
      for (let r = 0; r < mSize; r++) {
        out.element(offset + c * mSize + r).assign(encodeScalar(split(col, components[r]!), 'scalar'))
      }
    }
    return
  }
  const family = laneType(type)
  const count = laneCount(type)
  if (count === 1) {
    out.element(offset).assign(encodeScalar(value, family))
    return
  }
  const v = new VarNode(value, null, true)
  for (let k = 0; k < count; k++) {
    out.element(offset + k).assign(encodeScalar(split(v, components[k]!), family))
  }
}

/** 将所需字节数向上对齐到不小于 256 字节的 2 的幂次，减少回读缓冲区频繁重建。 */
export function alignCapacity(bytes: number): number {
  let cap = 256
  while (cap < bytes) cap *= 2
  return cap
}
