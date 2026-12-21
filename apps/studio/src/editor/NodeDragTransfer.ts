/**
 * 节点库向画布拖拽投放的数据传输协议。
 * 结合响应式内存状态（供 `dragover` 实时显示幽灵预览尺寸与配色）和 HTML5 `DataTransfer` 载荷。
 */

import { ref } from 'vue'
import { hasSignature, isKind, type Kind } from '../graph'

/** 自定义拖拽 MIME 类型。 */
const DRAG_NODE_MIME = 'application/x-starry-node'
/** 回退纯文本前缀（兼容部分浏览器对自定义 MIME 的限制）。 */
const TEXT_PREFIX = 'starry-node:'

/** 拖拽中的节点类型与可选指定签名。 */
export interface DraggedNode {
  kind: Kind
  signature?: string
}

/** 记录当前正从节点库拖拽的节点信息，供画布实时渲染落点幽灵预览。 */
export const draggedNode = ref<DraggedNode | null>(null)

function encodeDrag(payload: DraggedNode): string {
  return payload.signature ? `${payload.kind}@${payload.signature}` : payload.kind
}

function decodeDrag(raw: string): DraggedNode | null {
  const sep = raw.indexOf('@')
  const kind = sep >= 0 ? raw.slice(0, sep) : raw
  const signature = sep >= 0 ? raw.slice(sep + 1) : undefined
  if (!isKind(kind)) return null
  if (signature !== undefined && !hasSignature(kind, signature)) return { kind }
  return signature ? { kind, signature } : { kind }
}

/** 在节点库列表项 `dragstart` 时写入拖拽载荷。 */
export function startNodeDrag(event: DragEvent, kind: Kind, signature?: string): void {
  const payload: DraggedNode = signature ? { kind, signature } : { kind }
  draggedNode.value = payload
  const dt = event.dataTransfer
  if (!dt) return
  const encoded = encodeDrag(payload)
  dt.effectAllowed = 'copy'
  dt.setData(DRAG_NODE_MIME, encoded)
  dt.setData('text/plain', TEXT_PREFIX + encoded)
}

/** 拖拽结束或取消时清空内存状态。 */
export function endNodeDrag(): void {
  draggedNode.value = null
}

/** 判断当前拖拽事件是否携带繁星（Starry）节点载荷。 */
export function hasDraggedNode(event: DragEvent): boolean {
  if (draggedNode.value) return true
  const types = event.dataTransfer?.types
  return types ? types.includes(DRAG_NODE_MIME) : false
}

/** 在画布 `drop` 时读取并校验投放的节点载荷。 */
export function readDraggedNode(event: DragEvent): DraggedNode | null {
  const dt = event.dataTransfer
  const custom = dt?.getData(DRAG_NODE_MIME)
  if (custom) {
    const parsed = decodeDrag(custom)
    if (parsed) return parsed
  }
  const plain = dt?.getData('text/plain')
  if (plain?.startsWith(TEXT_PREFIX)) {
    const parsed = decodeDrag(plain.slice(TEXT_PREFIX.length))
    if (parsed) return parsed
  }
  return draggedNode.value
}
