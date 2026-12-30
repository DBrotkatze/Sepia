import assert from 'node:assert/strict'
import test from 'node:test'
import { logPageAfterRead } from './log-page.ts'

const empty = { page: 2, total: null, has_more: false, items: [] }
const success = { data: empty, failed: false, loading: false, stale: false }

test('a fresh empty page steps back, but its cached copy lets a retry show new rows', () => {
  assert.equal(logPageAfterRead(2, null, success), 1)
  assert.equal(logPageAfterRead(2, null, { ...success, loading: true, stale: true }), 2)
  const fresh = { ...empty, items: [{ id: 'new' }] }
  assert.equal(logPageAfterRead(2, null, { ...success, data: fresh }), 2)
})

test('only a completed, successful read of the current page can move it back', () => {
  for (const state of [{ loading: true }, { failed: true }, { stale: true }, { data: undefined }]) {
    assert.equal(logPageAfterRead(2, null, { ...success, ...state }), 2)
  }
  assert.equal(logPageAfterRead(3, null, success), 3)
  assert.equal(logPageAfterRead(1, null, { ...success, data: { ...empty, page: 1 } }), 1)
})

test('an exact page count only clamps the page after a fresh read', () => {
  const read = { ...success, data: { ...empty, page: 4, total: 12 } }
  assert.equal(logPageAfterRead(4, 2, { ...read, stale: true }), 4)
  assert.equal(logPageAfterRead(4, 2, read), 2)
})
