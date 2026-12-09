import test from 'node:test'
import assert from 'node:assert/strict'
import { placeHoverCard } from '../src/lib/hoverPlacement.js'

const base = {
  radius: 20,
  width: 180,
  height: 240,
  paneWidth: 900,
  paneHeight: 700,
  gap: 25,
  pad: 8
}

test('east chosen when node is near left edge', () => {
  assert.deepEqual(
    placeHoverCard({ ...base, x: 60, y: 200 }),
    { x: 105, y: 80 }
  )
})

test('west chosen when node is near right edge', () => {
  assert.deepEqual(
    placeHoverCard({ ...base, x: 820, y: 200 }),
    { x: 595, y: 80 }
  )
})

test('south chosen when node is near top edge', () => {
  assert.deepEqual(
    placeHoverCard({ ...base, x: 200, y: 60 }),
    { x: 110, y: 105 }
  )
})

test('north chosen when node is near bottom edge', () => {
  assert.deepEqual(
    placeHoverCard({ ...base, x: 200, y: 650 }),
    { x: 110, y: 365 }
  )
})

test('tiny pane clamps into bounds', () => {
  assert.deepEqual(
    placeHoverCard({ ...base, paneWidth: 200, paneHeight: 200, x: 100, y: 100 }),
    { x: 12, y: 8 }
  )
})

test('card never overlaps node on chosen side', () => {
  const result = placeHoverCard({ ...base, x: 60, y: 200 })
  assert.ok(result.x >= 60 + base.radius + base.gap)
})

test('overlap guard skips a side whose clamped card would cover the node', () => {
  const result = placeHoverCard({
    x: 259, y: 148, radius: 20, width: 200, height: 300,
    paneWidth: 600, paneHeight: 500, gap: 25, pad: 8
  })
  assert.deepEqual(result, { x: 304, y: 8 })
  const overlapsNode =
    result.x < 259 + 20 + 25 && result.x + 200 > 259 - 20 - 25 &&
    result.y < 148 + 20 + 25 && result.y + 300 > 148 - 20 - 25
  assert.equal(overlapsNode, false)
})
