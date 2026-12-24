/** 星图屏幕空间注记布局。只使用视口与星体投影，不在平移时读取 DOM 布局。 */
import type { Point } from '@starry/node-canvas'
import { computeStarZoomScale, type GalaxyField, type GalaxyStar } from '../../gpu/galaxy/galaxyField'

interface Box extends Point {
  width: number
  height: number
}

interface View {
  bounds: { width: number; height: number }
  offset: Point
  zoom: number
  selected: string
  selectedIds: ReadonlySet<string>
}

interface StarLabel extends Box {
  star: GalaxyStar
  selected: boolean
}

function textWidth(text: string): number {
  return Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 8 : 13), 0)
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width + 4 && a.x + a.width + 4 > b.x &&
    a.y < b.y + b.height + 3 && a.y + a.height + 3 > b.y
  )
}

/** 线段与文字包围盒的分离轴检测，防止标注恰好落在两颗星之间的光轨上。 */
function crosses(box: Box, a: Point, b: Point): boolean {
  if (
    Math.max(a.x, b.x) < box.x || Math.min(a.x, b.x) > box.x + box.width ||
    Math.max(a.y, b.y) < box.y || Math.min(a.y, b.y) > box.y + box.height
  ) return false
  const dx = b.x - a.x
  const dy = b.y - a.y
  const cx = box.x + box.width / 2 - a.x
  const cy = box.y + box.height / 2 - a.y
  return Math.abs(cx * dy - cy * dx) * 2 <= Math.abs(dx) * box.height + Math.abs(dy) * box.width
}

/** 在悬停星点周围选择遮挡最少的空位，优先避开星点和与它相连的星轨。 */
function placeTooltip(
  field: GalaxyField,
  view: View,
  projected: readonly Point[],
  starBoxes: readonly Box[],
  labels: readonly StarLabel[],
  tools: Box,
  index: number,
): Box {
  const { width: w, height: h } = view.bounds
  const { x, y } = projected[index]!
  const star = field.stars[index]!
  const desiredWidth = Math.max(196, textWidth(star.title) + 106, textWidth(star.subtitle) + 40)
  const width = Math.min(desiredWidth, 312, Math.max(0, w - 24))
  const height = star.subtitle ? 58 : 42
  const gap = (star.clearance + 7) * computeStarZoomScale(view.zoom) + 9
  // 先尝试贴近星点的八个方位。密集连线中再向上、下各退两档。
  const directions = [
    [1, -1, 0], [-1, -1, 0], [1, 1, 0], [-1, 1, 0],
    [0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0],
    [0, -1, 38], [0, 1, 38], [0, -1, 76], [0, 1, 76],
  ] as const
  let best: Box | undefined
  let minScore = Infinity
  for (const [dx, dy, extra] of directions) {
    const space = dx && dy ? gap * Math.SQRT1_2 : gap
    const left = x + dx * (space + width / 2) - width / 2
    const top = y + dy * (space + extra + height / 2) - height / 2
    const box = {
      x: Math.round(Math.max(12, Math.min(w - width - 12, left))),
      y: Math.round(Math.max(12, Math.min(h - height - 12, top))),
      width, height,
    }
    let score = extra / 24
    if (overlaps(box, tools) || overlaps(box, starBoxes[index]!)) score += 1000
    for (const target of starBoxes) {
      if (overlaps(box, target)) score += 12
    }
    for (const label of labels) {
      if (label.star !== star && overlaps(box, label)) score += 2
    }
    for (const { fromIdx, toIdx } of field.lines) {
      if (!crosses(box, projected[fromIdx]!, projected[toIdx]!)) continue
      score += fromIdx === index || toIdx === index ? 4 : 1
    }
    if (score < minScore) {
      minScore = score
      best = box
      if (score === 0) break
    }
  }
  return best!
}

export function layoutStarLabels(
  field: GalaxyField,
  view: View,
  hoveredId: string | null,
): { labels: StarLabel[]; tooltip: Box | null } {
  const { width: w, height: h } = view.bounds
  const { zoom, offset, selectedIds } = view
  const scale = computeStarZoomScale(zoom)
  const labels: StarLabel[] = []
  const tools = { x: 8, y: h - 61, width: 246, height: 53 }
  const starBoxes: Box[] = []
  const projected = field.stars.map(star => {
    const x = star.worldX * zoom + offset.x
    const y = star.worldY * zoom + offset.y
    const selected = selectedIds.has(star.id)
    let priority = 4
    if (star.id === view.selected) priority = 0
    else if (star.role === 'output') priority = 1
    else if (selected) priority = 2
    else if (star.role === 'input' || star.flowStage === 0) priority = 3
    const r = (star.clearance + (selected ? 6 : 2)) * scale
    starBoxes.push({ x: x - r, y: y - r, width: r * 2, height: r * 2 })
    return { star, x, y, selected, priority }
  })
  const candidates = projected.filter(({ x, y, priority }) =>
    x >= 0 && x <= w && y >= 0 && y <= h &&
    (priority < 4 || zoom >= 0.22),
  )
  candidates.sort((a, b) => a.priority - b.priority || b.star.degree - a.star.degree)
  const limit = Math.max(4, Math.min(24, Math.floor(w * h / 42000)))
  const repeatGap = zoom < 0.22 ? 108 : 60
  for (const { star, x, y, selected, priority } of candidates) {
    if (labels.length >= limit) break
    // 远景常有成排的同名输入，只保留分布有间隔的路标。已选节点始终单独处理。
    if (priority >= 3 && labels.some(({ star: other }) =>
      other.title === star.title && Math.hypot(star.worldX - other.worldX, star.worldY - other.worldY) * zoom < repeatGap,
    )) continue
    // 字宽保守预留，长自定义名由 CSS 省略，悬停可查看详情。
    const width = Math.min(156, textWidth(star.title) + 6)
    const height = 18
    const gap = (star.clearance + (selected ? 9 : 6)) * scale + 5
    const side = star.labelSide
    const vertical = star.worldY < field.bounds.cy ? -1 : 1
    const horizontal = [[side, 0], [-side, 0]] as const
    const aboveBelow = [[0, vertical], [0, -vertical]] as const
    const directions = star.role === 'normal' && star.degree > 1
      ? [...aboveBelow, ...horizontal] : [...horizontal, ...aboveBelow]
    let fallback: Box | undefined
    for (const [dx, dy] of directions) {
      const box = {
        x: Math.round(x + dx * (gap + width / 2) - width / 2),
        y: Math.round(y + dy * (gap + height / 2) - height / 2),
        width, height,
      }
      if (box.x < 8 || box.x + width > w - 8 || box.y < 8 || box.y + height > h - 8) continue
      if (overlaps(box, tools) || starBoxes.some(s => overlaps(box, s)) || labels.some(l => overlaps(box, l))) continue
      if (field.lines.some(l => crosses(box, projected[l.fromIdx]!, projected[l.toIdx]!))) {
        if (priority < 4) fallback ??= box
        continue
      }
      fallback = box
      break
    }
    if (fallback) labels.push({ star, selected, ...fallback })
  }
  const index = hoveredId ? field.stars.findIndex(star => star.id === hoveredId) : -1
  if (index < 0) return { labels, tooltip: null }
  // 保留所有原始标签的布局，悬停时仅隐藏被卡片遮挡的名称，避免周围文字跳位。
  const tooltip = placeTooltip(field, view, projected, starBoxes, labels, tools, index)
  return { labels: labels.filter(l => l.star.id !== hoveredId && !overlaps(l, tooltip)), tooltip }
}
