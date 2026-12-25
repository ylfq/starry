/**
 * 画布框架注释（Frame Comment）编辑命令切片。
 * 框架独立存储在 `DocumentState.frames`（根图）与 `AggregateNodeDef.frames`（聚合子图）中，
 * 不进入计算图，所有增删改移动缩放操作均纳入统一撤销事务栈。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  FRAME_COLOR_PRESETS,
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  FRAME_TEXT_MAX_LEN,
  FRAME_TITLE_MAX_LEN,
  cardHeightFromCounts,
  KNOT_DIAMETER,
  type CanvasFrame,
  type Point,
} from '@starry/node-canvas'
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { wgslNodeWidth } from '../../adapters/wgslCanvasAdapter'
import { inputsOf, outputsOf, type AggregateNodeDef, type Graph } from '../../graph'
import type { DocumentState } from '../document/DocumentCodec'
import { makeShortUid } from './helpers'

export interface FrameCommandsDeps {
  readonly doc: Ref<DocumentState>
  readonly graph: ComputedRef<Graph>
  readonly activeAggregate: ComputedRef<AggregateNodeDef | null>
  readonly remember: (key?: string) => void
  readonly endTransaction: () => void
  readonly clearNodeSelection: () => void
}

/** 封装框架注释的增删改、框住选中节点（Ctrl+G）、移动联动与缩放事务。 */
export function useFrameCommands({
  doc,
  graph,
  activeAggregate,
  remember,
  endTransaction,
  clearNodeSelection,
}: FrameCommandsDeps) {
  const selectedFrameId = ref('')

  /** 当前活动画布（根图或聚合子图）的只读框架列表视图。 */
  const frames = computed<readonly CanvasFrame[]>(() => {
    const agg = activeAggregate.value
    return agg ? (agg.frames ?? []) : (doc.value.frames ?? [])
  })

  const selectedFrame = computed<CanvasFrame | null>(
    () => frames.value.find(f => f.id === selectedFrameId.value) ?? null,
  )

  /** 获取当前活动画布的可写框架数组（按需初始化）。 */
  function ensureMutableFrames(): CanvasFrame[] {
    const agg = activeAggregate.value
    if (agg) {
      agg.frames ??= []
      return agg.frames
    }
    doc.value.frames ??= []
    return doc.value.frames
  }

  function cleanupEmptyFramesArray(): void {
    const agg = activeAggregate.value
    if (agg) {
      if (agg.frames && agg.frames.length === 0) delete agg.frames
    } else if (doc.value.frames && doc.value.frames.length === 0) {
      delete doc.value.frames
    }
  }

  watch(
    frames,
    list => {
      if (selectedFrameId.value && !list.some(f => f.id === selectedFrameId.value)) {
        selectedFrameId.value = ''
      }
    },
    { flush: 'sync' },
  )

  function selectFrame(id: string): void {
    if (id && !frames.value.some(f => f.id === id)) return
    selectedFrameId.value = id
    if (id) clearNodeSelection()
    endTransaction()
  }

  function clearFrameSelection(): void {
    selectedFrameId.value = ''
  }

  /** 在画布指定中心点创建一个空白便签框架。 */
  function createEmptyFrame(center: Point): CanvasFrame {
    remember()
    const list = ensureMutableFrames()
    const width = 260
    const height = 148
    const frame: CanvasFrame = {
      id: makeShortUid('frame'),
      x: Math.round(center.x - width * 0.5),
      y: Math.round(center.y - height * 0.5),
      width,
      height,
      title: '注释',
      text: '',
      color: FRAME_COLOR_PRESETS[1]!.hex,
    }
    list.push(frame)
    selectedFrameId.value = frame.id
    clearNodeSelection()
    return frame
  }

  /** 用一个带自动边距的框架包住当前选中的全部节点（`Ctrl + G`）；无选中节点时在视口中心建便签。 */
  function createFrameAroundSelection(selectedIds: ReadonlySet<string>, fallbackCenter: Point): CanvasFrame {
    const picked = graph.value.nodes.filter(n => selectedIds.has(n.id))
    if (picked.length === 0) {
      return createEmptyFrame(fallbackCenter)
    }

    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    for (const node of picked) {
      const w = wgslNodeWidth(node.kind)
      const h =
        node.kind === 'reroute'
          ? KNOT_DIAMETER
          : cardHeightFromCounts(outputsOf(node).length, inputsOf(node).length, DEFAULT_LAYOUT_METRICS)
      if (node.x < minX) minX = node.x
      if (node.y < minY) minY = node.y
      if (node.x + w > maxX) maxX = node.x + w
      if (node.y + h > maxY) maxY = node.y + h
    }

    const padX = 36
    const padTop = 58
    const padBottom = 34
    const width = Math.max(FRAME_MIN_WIDTH, Math.round(maxX - minX + padX * 2))
    const height = Math.max(FRAME_MIN_HEIGHT, Math.round(maxY - minY + padTop + padBottom))

    remember()
    const list = ensureMutableFrames()
    const frame: CanvasFrame = {
      id: makeShortUid('frame'),
      x: Math.round(minX - padX),
      y: Math.round(minY - padTop),
      width,
      height,
      title: '分组注释',
      text: '',
      color: FRAME_COLOR_PRESETS[1]!.hex,
    }
    list.push(frame)
    selectedFrameId.value = frame.id
    clearNodeSelection()
    return frame
  }

  /** 更新框架注释的标题、正文或颜色（连续输入通过 `transactionKey` 合并撤销记录）。 */
  function updateFrameMeta(
    id: string,
    patch: Partial<Pick<CanvasFrame, 'title' | 'text' | 'color'>>,
    transactionKey?: string,
  ): void {
    const list = ensureMutableFrames()
    const target = list.find(f => f.id === id)
    if (!target) return
    const nextTitle =
      patch.title !== undefined ? patch.title.slice(0, FRAME_TITLE_MAX_LEN) : target.title
    const nextText =
      patch.text !== undefined ? patch.text.slice(0, FRAME_TEXT_MAX_LEN) : target.text
    const nextColor =
      patch.color !== undefined && /^#[0-9a-f]{6}$/i.test(patch.color) ? patch.color : target.color
    if (nextTitle === target.title && nextText === target.text && nextColor === target.color) return
    remember(transactionKey)
    target.title = nextTitle
    target.text = nextText
    target.color = nextColor
  }

  /** 一次性提交框架及其内部联动子框架与节点的位置变更（合并为单条撤销记录）。 */
  function moveFramesAndNodes(
    frameUpdates: readonly { id: string; x: number; y: number }[],
    nodeUpdates: readonly { id: string; x: number; y: number }[],
  ): void {
    const list = ensureMutableFrames()
    const frameChanges: { frame: CanvasFrame; x: number; y: number }[] = []
    for (const u of frameUpdates) {
      const f = list.find(item => item.id === u.id)
      if (f && (f.x !== u.x || f.y !== u.y)) frameChanges.push({ frame: f, x: u.x, y: u.y })
    }
    const nodeChanges: { node: Graph['nodes'][number]; x: number; y: number }[] = []
    for (const u of nodeUpdates) {
      const n = graph.value.nodes.find(item => item.id === u.id)
      if (n && (n.x !== u.x || n.y !== u.y)) nodeChanges.push({ node: n, x: u.x, y: u.y })
    }
    if (frameChanges.length === 0 && nodeChanges.length === 0) return
    remember()
    for (const { frame, x, y } of frameChanges) {
      frame.x = x
      frame.y = y
    }
    for (const { node, x, y } of nodeChanges) {
      node.x = x
      node.y = y
    }
  }

  /** 提交单次框架缩放（单条撤销记录，自动兜底最小宽高 120 × 60）。 */
  function resizeFrame(update: { id: string; x: number; y: number; width: number; height: number }): void {
    const list = ensureMutableFrames()
    const target = list.find(f => f.id === update.id)
    if (!target) return
    const nextW = Math.max(FRAME_MIN_WIDTH, update.width)
    const nextH = Math.max(FRAME_MIN_HEIGHT, update.height)
    if (
      target.x === update.x &&
      target.y === update.y &&
      target.width === nextW &&
      target.height === nextH
    ) {
      return
    }
    remember()
    target.x = update.x
    target.y = update.y
    target.width = nextW
    target.height = nextH
  }

  /** 删除指定框架注释（仅删框架本身，框内所有节点原样保留）。 */
  function removeFrame(id?: string): boolean {
    const targetId = id ?? selectedFrameId.value
    if (!targetId) return false
    const list = ensureMutableFrames()
    const idx = list.findIndex(f => f.id === targetId)
    if (idx < 0) return false
    remember()
    list.splice(idx, 1)
    cleanupEmptyFramesArray()
    if (selectedFrameId.value === targetId) selectedFrameId.value = ''
    return true
  }

  return {
    frames,
    selectedFrameId,
    selectedFrame,
    selectFrame,
    clearFrameSelection,
    createEmptyFrame,
    createFrameAroundSelection,
    updateFrameMeta,
    moveFramesAndNodes,
    resizeFrame,
    removeFrame,
  }
}
