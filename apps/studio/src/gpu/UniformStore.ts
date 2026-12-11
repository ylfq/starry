/**
 * 引用计数的共享 GPU Uniform 仓库。
 * 主预览、节点缩略图与数值读数计算着色器共用同一组 uniform 节点，修改参数无需重编译管线。
 */

import { uint, uniform } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'
import type { GNode, Graph, ParamValue } from '../graph'
import { laneType, type MathType } from '../math'

/** 支持的 TSL 标量表达式节点联合类型。 */
export type ScalarNode = Node<'float'> | Node<'int'> | Node<'uint'> | Node<'bool'>

/** 单条共享 uniform 的引用计数与值写入句柄。 */
interface UniformEntry {
  nodeId: string
  paramKey: string
  channel: number | undefined
  expr: ScalarNode
  current: number
  refs: number
  write: (value: number) => void
}

/** 从节点参数（数字、分量数组或十六进制色串）中提取指定通道的标量数值。 */
function extractChannel(raw: ParamValue | undefined, channel: number | undefined): number | undefined {
  if (typeof raw === 'number') return raw
  if (Array.isArray(raw)) {
    const lane = raw[channel ?? 0]
    return typeof lane === 'number' ? lane : undefined
  }
  if (typeof raw === 'string' && channel !== undefined) {
    const hex = raw.replace('#', '')
    const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex
    const byte = parseInt(full.slice(channel * 2, channel * 2 + 2), 16)
    return Number.isNaN(byte) ? undefined : byte / 255
  }
  return undefined
}

/** 共享 Uniform 存储管理器（含全局动画时钟 `seconds`）。 */
export class UniformStore {
  /** 共享动画时间 uniform（单位：秒）。 */
  readonly seconds: UniformNode<'float', number> = uniform(0)
  private readonly entries = new Map<string, UniformEntry>()

  /**
   * 获取或创建指定节点参数通道对应的 TSL 标量 uniform 节点，并登记到 `tracker` 做引用计数。
   * 注意：WGSL 不支持原生 `bool` uniform，布尔参数内部以 `u32` 编码并经 `!= 0u` 还原。
   */
  acquire(
    nodeId: string,
    paramKey: string,
    initial: number,
    channel?: number,
    valueType: MathType = 'scalar',
    tracker?: Set<string>,
  ): ScalarNode {
    const key = `${nodeId}|${paramKey}|${channel ?? '-'}|${valueType}`
    let entry = this.entries.get(key)
    if (!entry) {
      const primitive = laneType(valueType)
      if (primitive === 'bool') {
        const encoded = initial ? 1 : 0
        const node = uniform(encoded, 'uint')
        entry = {
          nodeId,
          paramKey,
          channel,
          expr: node.notEqual(uint(0)),
          current: encoded,
          refs: 0,
          write: v => {
            const next = v ? 1 : 0
            if (entry!.current !== next) {
              entry!.current = next
              node.value = next
            }
          },
        }
      } else {
        const node =
          primitive === 'int'
            ? uniform(initial, 'int')
            : primitive === 'uint'
              ? uniform(initial, 'uint')
              : uniform(initial)
        entry = {
          nodeId,
          paramKey,
          channel,
          expr: node,
          current: initial,
          refs: 0,
          write: v => {
            if (!Object.is(entry!.current, v)) {
              entry!.current = v
              node.value = v
            }
          },
        }
      }
      this.entries.set(key, entry)
    }
    if (tracker && !tracker.has(key)) {
      tracker.add(key)
      entry.refs++
    }
    return entry.expr
  }

  /** 递减指定 uniform 键集合的引用计数，归零后从仓库移除以防泄漏。 */
  release(keys: Iterable<string>): void {
    for (const key of keys) {
      const entry = this.entries.get(key)
      if (!entry) continue
      entry.refs--
      if (entry.refs <= 0) this.entries.delete(key)
    }
  }

  /** 遍历当前存活的 uniform，将节点图中变化后的参数值同步写入，并返回发生变动的节点 ID 集合。 */
  sync(graph: Graph, nodesById?: ReadonlyMap<string, GNode>): Set<string> {
    const map = nodesById ?? new Map(graph.nodes.map(n => [n.id, n]))
    const changedNodes = new Set<string>()
    for (const entry of this.entries.values()) {
      const node = map.get(entry.nodeId)
      if (!node) continue
      const next = extractChannel(node.params[entry.paramKey], entry.channel)
      if (next === undefined) continue
      const before = entry.current
      entry.write(next)
      if (!Object.is(before, entry.current)) changedNodes.add(entry.nodeId)
    }
    return changedNodes
  }

  /** 清空全部已注册 uniform 条目（设备重建或销毁时调用）。 */
  clear(): void {
    this.entries.clear()
  }
}
