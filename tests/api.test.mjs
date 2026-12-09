import test from 'node:test'
import assert from 'node:assert/strict'
import { recomputeLayout } from '../src/lib/api.js'

test('recomputeLayout posts hidden categories to the filtered endpoint', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts })
    return { ok: true, json: async () => ({}) }
  }

  await recomputeLayout({
    hiddenCategories: ['cat:family', 'sub:family.immediate'],
    requireAllCategoriesVisible: true
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/layout?recompute=1')
  assert.equal(calls[0].opts.method, 'POST')
  assert.equal(calls[0].opts.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].opts.body), {
    hiddenCategories: ['cat:family', 'sub:family.immediate'],
    requireAllCategoriesVisible: true
  })
})
