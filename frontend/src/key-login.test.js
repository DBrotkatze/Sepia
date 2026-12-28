import test from 'node:test'
import assert from 'node:assert/strict'
import { keyExpiry, keyPanelRequest, limitProgress, readStoredKey, storeKey, clearStoredKey } from './key-login.ts'

const DAY = 86_400_000

function fakeStorage() {
  const rows = new Map()
  return {
    getItem: (name) => rows.get(name) ?? null,
    setItem: (name, value) => { rows.set(name, String(value)) },
    removeItem: (name) => { rows.delete(name) },
  }
}

test('a tab keeps the key it signed in with until the tab closes', () => {
  assert.equal(readStoredKey(undefined), '')
  const storage = fakeStorage()
  storeKey('sk-tab-key', storage)
  assert.equal(readStoredKey(storage), 'sk-tab-key')
  clearStoredKey(storage)
  assert.equal(readStoredKey(storage), '')
  // Storage that cannot be read or written never breaks signing in.
  const broken = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') } }
  assert.equal(readStoredKey(broken), '')
  assert.doesNotThrow(() => storeKey('sk-key', broken))
  assert.doesNotThrow(() => clearStoredKey(broken))
})

test('the key panel request carries the key as its credential', () => {
  const request = keyPanelRequest('  sk-panel-key  ')
  assert.deepEqual(request.headers, { authorization: 'Bearer sk-panel-key' })
})

test('a key expiry counts whole days and knows when it has passed', () => {
  const now = Date.parse('2026-12-29T10:00:00Z')
  assert.deepEqual(keyExpiry(null, now), { at: null, daysLeft: null, expired: false })
  assert.deepEqual(keyExpiry('not a date', now), { at: null, daysLeft: null, expired: false })
  const soon = keyExpiry('2026-12-29T14:00:00Z', now)
  assert.equal(soon.expired, false)
  assert.equal(soon.daysLeft, 1)
  assert.equal(soon.at?.toISOString(), '2026-12-29T14:00:00.000Z')
  assert.equal(keyExpiry('2026-12-31T10:00:01Z', now).daysLeft, 3)
  const passed = keyExpiry('2026-12-28T10:00:00Z', now)
  assert.equal(passed.expired, true)
  assert.equal(passed.daysLeft, -1)
})

test('a limit shows how much of it is used and none of it while it is off', () => {
  assert.equal(limitProgress(50, 0), null)
  assert.equal(limitProgress(0, 200), 0)
  assert.equal(limitProgress(50, 200), 25)
  assert.equal(limitProgress(500, 200), 100)
  assert.equal(limitProgress(-5, 200), 0)
})
