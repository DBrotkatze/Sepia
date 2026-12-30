import assert from 'node:assert/strict'
import test from 'node:test'
import { apiClient, mapPlugin } from './api.ts'
import { isPluginInteger } from './plugin-config.ts'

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
