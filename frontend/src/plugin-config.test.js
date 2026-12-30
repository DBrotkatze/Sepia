import assert from 'node:assert/strict'
import test from 'node:test'
import { pluginConfigRequest } from './plugin-config.ts'

test('plugin config keeps unlisted fields on both edited and unchanged saves', () => {
  const stored = Object.freeze({ flag: true, other: 17 })
  const properties = { flag: { type: 'boolean' } }
  assert.deepEqual(pluginConfigRequest(stored, properties, { flag: 'false' }), {
    request: { flag: false, other: 17 },
  })
  assert.deepEqual(pluginConfigRequest(stored, properties, { flag: 'true' }), { request: stored })
})

test('clearing a plugin field removes only that field, even when it is the last one', () => {
  const properties = { name: { type: 'string' } }
  const stored = Object.freeze({ name: 'old', other: { enabled: false } })
  assert.deepEqual(pluginConfigRequest(stored, properties, { name: '  ' }), {
    request: { other: { enabled: false } },
  })
  assert.deepEqual(pluginConfigRequest({ name: 'old' }, properties, { name: '' }), { request: {} })
})

test('plugin config without editable properties produces no request', () => {
  assert.equal(pluginConfigRequest({ other: 17 }, {}, {}), null)
  assert.equal(pluginConfigRequest({}, {}, {}), null)
})

test('plugin config still parses typed fields and rejects invalid numbers and JSON', () => {
  const properties = { count: { type: 'integer' }, items: { type: 'array' } }
  assert.deepEqual(pluginConfigRequest({}, properties, { count: '1.6', items: '[1]' }), {
    request: { count: 2, items: [1] },
  })
  for (const draft of [{ count: 'NaN', items: '[]' }, { count: '1', items: '[' }]) {
    assert.deepEqual(pluginConfigRequest({}, properties, draft), { issue: 'pluginConfigInvalid' })
  }
})
