import assert from 'node:assert/strict'
import test from 'node:test'
import { apiClient, mapPlugin } from './api.ts'
import { isPluginInteger, pluginConfigRequest } from './plugin-config.ts'

test('plugin integers accept only signed decimal digits in the safe range', () => {
  for (const raw of ['0', '+12', '003', '9007199254740991', '-9007199254740991']) {
    assert.equal(isPluginInteger(raw), true, raw)
  }
  for (const raw of ['1.5', '1e3', '0x10', 'NaN', '9007199254740992', '-9007199254740992', '9007199254740993', '-9007199254740993']) {
    assert.equal(isPluginInteger(raw), false, raw)
  }
})

test('only declared plugin integers retain unsafe source digits for the editor', async () => {
  const text = `[{
    "config": {"upper":9007199254740993,"lower":-9007199254740993,"safe":9007199254740991,
      "ratio":1.5,"other":9007199254740993,"label":"9007199254740993","nested":[9007199254740993]},
    "config_schema":{"properties":{"upper":{"type":"integer"},"lower":{"type":"integer"},
      "safe":{"type":"integer"},"ratio":{"type":"number"},"other":{"type":"number"}}}
  }]`
  const client = apiClient(async () => new Response(text))
  const [plugin] = await client('/api/v1/plugins')
  assert.deepEqual(mapPlugin(plugin).config, {
    ...JSON.parse(text)[0].config,
    upper: '9007199254740993', lower: '-9007199254740993',
  })
  assert.deepEqual(await client('/api/v1/other'), JSON.parse(text))
})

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

test('plugin config parses typed fields and rejects unsafe integers, invalid numbers and JSON', () => {
  const properties = { count: { type: 'integer' }, ratio: { type: 'number' }, items: { type: 'array' } }
  assert.deepEqual(pluginConfigRequest({}, properties, { count: '9007199254740991', ratio: '1.5', items: '[1]' }), {
    request: { count: 9007199254740991, ratio: 1.5, items: [1] },
  })
  // A decimal integer would be rounded silently before the PUT; so would a
  // value beyond the safe range, with or without the original digits at hand.
  for (const count of ['1.6', '1e3', '9007199254740992', '9007199254740993']) {
    assert.deepEqual(pluginConfigRequest({}, properties, { count, items: '[]' }), { issue: 'pluginConfigIntegerInvalid', field: 'count' })
  }
  for (const draft of [{ count: '1', ratio: 'NaN', items: '[]' }, { count: '1', items: '[' }]) {
    assert.deepEqual(pluginConfigRequest({}, properties, draft), { issue: 'pluginConfigInvalid' })
  }
})
