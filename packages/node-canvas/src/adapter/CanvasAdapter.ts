/**
 * 宿主编辑器向 `@starry/node-canvas` 注入的领域视觉与交互适配契约。
 * 画布组件与状态机完全通过此接口获取节点标题、宽度、端口样式、悬浮提示与拖放预览，
 * 不含任何具体领域（如 WGSL / WebGPU）的静态导入。
 */

import type { BaseGraphNode } from '../core/GraphModel'
import type { Point } from '../core/WirePath'

/** 端口与连线的视觉样式（建议宿主按 `typeId` 预分配冻结常量，实现零分配查询）。 */
export interface PortVisualStyle {
  readonly color: string
  readonly name: string
  readonly badge: string
  readonly codeLabel?: string
}

/** 节点单个输入端口渲染描述。 */
export interface RenderInputPort {
  readonly key: string
  readonly label: string
  readonly typeId: string
  /** 关于该输入端口或行内参数的功能提示说明。 */
  readonly description?: string | undefined
  /** 为真时该输入行通过 `#param-field` 插槽渲染内联参数控件。 */
  readonly hasParam?: boolean
  /** 为真时该行仅渲染行内参数控件，不生成左侧可连线输入圆点与端口命中目标。 */
  readonly portless?: boolean
}

/** 节点单个输出端口渲染描述。 */
export interface RenderOutputPort {
  readonly key?: string
  readonly label: string
  readonly typeId: string
  /** 关于该输出端口的功能提示说明。 */
  readonly description?: string | undefined
}

/** 单个节点在当前帧的渲染元数据。 */
export interface NodeRenderMeta {
  readonly title: string
  readonly subtitle?: string
  readonly accentColor: string
  readonly icon?: string
  /** 节点卡片世界宽度（px），由宿主按业务规则决定。 */
  readonly width: number
  readonly inputs: readonly RenderInputPort[]
  readonly outputs: readonly RenderOutputPort[]
  /** 节点上方预览区当前是否开启。 */
  readonly previewEnabled?: boolean
  /** 节点标题栏是否显示预览开关按钮（默认 `true`）。 */
  readonly showPreviewToggle?: boolean
}

/** 端口与属性悬停/聚焦浮层渲染数据（完全领域无关）。 */
export interface PortTipContent {
  readonly direction: string
  readonly label: string
  readonly typeId: string
  readonly typeName: string
  readonly codeLabel: string
  readonly color: string
  /** 关于该端口或属性的功能与用法提示说明。 */
  readonly description?: string | undefined
  /** 可选附加约束说明（例如泛型签名类型及变量域范围）。 */
  readonly hint?: string | undefined
}

/** 外部拖入画布时的幽灵卡片预览信息。 */
export interface DragGhostPreview {
  readonly kind: string | null
  readonly label: string
  readonly color: string
  readonly icon?: string | undefined
  readonly width: number
  readonly height: number
}

/** 外部节点库拖放到画布的载荷适配器。 */
export interface CanvasDragDropAdapter {
  hasPayload(event: DragEvent): boolean
  peekPreview(event: DragEvent): DragGhostPreview | null
  readDrop(event: DragEvent): { readonly kind: string; readonly meta?: unknown } | null
  clearDrag?(): void
}

/** 画布宿主必须实现的领域适配器接口。 */
export interface CanvasAdapter<TNode extends BaseGraphNode = BaseGraphNode> {
  /** 返回节点当前状态的渲染元数据。 */
  resolveNodeMeta(node: TNode): NodeRenderMeta
  /** 返回指定端口类型标识的视觉样式。 */
  resolvePortStyle(typeId: string): PortVisualStyle
  /** 可选：返回端口悬浮提示中的额外约束提示文本。 */
  resolvePortHint?(node: TNode, direction: 'in' | 'out', portKey?: string): string | null
  /** 可选：外部节点库拖放适配器。 */
  readonly dragDrop?: CanvasDragDropAdapter | undefined
}

/** 透出给 `#node-preview` 等外部扩展插槽的视口只读句柄。 */
export interface CanvasViewportHandle {
  readonly bounds: Readonly<{ width: number; height: number }>
  readonly offset: Readonly<Point>
  readonly zoom: number
  readonly isRectVisible: (rect: { x: number; y: number; width: number; height: number }, margin?: number) => boolean
}
