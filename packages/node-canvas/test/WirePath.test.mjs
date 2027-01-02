import assert from 'node:assert/strict'
import test from 'node:test'
import { wirePath } from '../src/core/WirePath.ts'

function xControls(output, input) {
  const path = wirePath(output, input)
  assert.deepEqual(path.match(/[A-Za-z]/g), ['M', 'C'])
  const coords = path.match(/-?[\d.]+/g).map(Number)
  assert.equal(coords.length, 8)
  const [x0, y0, x1, y1, x2, y2, x3, y3] = coords
  assert.deepEqual([x0, x3], [output.x, input.x])
  assert.deepEqual([y0, y1, y2, y3], [output.y, output.y, input.y, input.y])
  return [x0, x1, x2, x3]
}

test('同一输出连接上下两个略微错列的输入时，下方支线不穿过上方支线', () => {
  const output = { x: 311, y: 352 }
  const upper = xControls(output, { x: 426, y: 541 })
  const lower = xControls(output, { x: 424, y: 906 })
  // 两条曲线都向右前进，且同一参数下较长的下方支线始终靠左。
  for (const xs of [upper, lower]) {
    assert.ok(xs[0] < xs[1] && xs[1] <= xs[2] && xs[2] < xs[3])
  }
  assert.ok(lower.every((x, i) => x <= upper[i]))
})

test('同列正向连线的水平进度与高度无关，保持两端的上下顺序', () => {
  for (const dx of [1, 94, 300, 800]) {
    const start = { x: -40, y: 10 }
    const x = start.x + dx
    const xs = xControls(start, { x, y: 10 })
    assert.deepEqual(xControls(start, { x, y: -600 }), xs)
    assert.deepEqual(xControls({ x: start.x, y: 900 }, { x, y: 40 }), xs)
  }
})
