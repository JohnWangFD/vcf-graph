import test from 'node:test'
import assert from 'node:assert/strict'
import { applyToggle } from '../src/lib/categoryToggle.js'

const categories = [
  { id: 'cat:family', parent: null, fullPath: 'family' },
  { id: 'sub:family.immediate', parent: 'cat:family', fullPath: 'family.immediate' },
  { id: 'sub2:family.immediate.kids', parent: 'sub:family.immediate', fullPath: 'family.immediate.kids' },
  { id: 'sub:family.extended', parent: 'cat:family', fullPath: 'family.extended' },
  { id: 'cat:work', parent: null, fullPath: 'work' }
]
const byId = new Map(categories.map(c => [c.id, c]))
const allIds = categories.map(c => c.id)
const sorted = ids => [...ids].sort()

test('parent disable cascades to all descendants', () => {
  const result = applyToggle('cat:family', categories, byId, [])
  assert.deepEqual(sorted(result), sorted([
    'cat:family', 'sub:family.immediate', 'sub2:family.immediate.kids', 'sub:family.extended'
  ]))
})

test('parent enable restores descendants', () => {
  assert.deepEqual(applyToggle('cat:family', categories, byId, allIds), ['cat:work'])
})

test('subcategory enable repairs ancestors but not siblings', () => {
  const hidden = [
    'cat:family', 'sub:family.immediate', 'sub2:family.immediate.kids', 'sub:family.extended'
  ]
  const result = applyToggle('sub:family.immediate', categories, byId, hidden)
  assert.deepEqual(result, ['sub:family.extended'])
})

test('subcategory disable only hides its subtree', () => {
  const result = applyToggle('sub:family.immediate', categories, byId, [])
  assert.deepEqual(sorted(result), sorted([
    'sub:family.immediate', 'sub2:family.immediate.kids'
  ]))
})

test('child under hidden parent counts as disabled', () => {
  const result = applyToggle('sub:family.immediate', categories, byId, ['cat:family'])
  assert.deepEqual(result, [])
})

test('subsubcategory enable repairs both ancestors', () => {
  const hidden = ['cat:family', 'sub:family.immediate', 'sub2:family.immediate.kids']
  assert.deepEqual(applyToggle('sub2:family.immediate.kids', categories, byId, hidden), [])
})
