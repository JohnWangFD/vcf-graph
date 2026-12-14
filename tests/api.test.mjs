import test from 'node:test'
import assert from 'node:assert/strict'
import { appendReviews, recomputeLayout, saveLogYaml } from '../src/lib/api.js'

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

test('saveLogYaml sends mtime and surfaces 409 payload', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) })
    return { ok: false, status: 409, json: async () => ({ ok: false, error: 'file changed', mtime: 7 }) }
  }

  await assert.rejects(
    () => saveLogYaml('u1', 'reviews:\n', 3),
    err => err.status === 409 && err.payload.mtime === 7
  )
  assert.equal(calls[0].url, '/api/contacts/u1/log-yaml')
  assert.deepEqual(calls[0].body, { content: 'reviews:\n', mtime: 3 })
})

test('appendReviews posts entries without mtime', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) })
    return { ok: true, json: async () => ({ ok: true, added: 1, skipped: 0 }) }
  }

  await appendReviews('u1', [{ task: 'x', kind: 'note' }])
  assert.equal(calls[0].url, '/api/contacts/u1/reviews')
  assert.deepEqual(calls[0].body, { entries: [{ task: 'x', kind: 'note' }] })
})
