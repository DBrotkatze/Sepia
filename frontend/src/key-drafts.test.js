import assert from 'node:assert/strict'
import test from 'node:test'

import { mapProvider, providerInput } from './api.ts'
import { applyKeyScopeDetection, detectedKeyScope, invalidateEndpointKeys, planProviderKeySave, updateProviderKeyValue } from './key-drafts.ts'

const remoteProvider = {
  id: 7,
  name: 'Upstream',
  protocol: 'openai',
  endpoint: 'http://a.test/v1',
  models: ['m', 'm2'],
  key_count: 2,
  enabled: true,
  group_id: 'official',
  keys: [{ id: 11, models: ['m'], endpoint_id: 21 }, { id: 12, models: null, endpoint_id: 21 }],
  endpoints: [{ id: 21, endpoint: 'http://a.test/v1', keys: [{ id: 11, models: ['m'] }, { id: 12, models: null }] }],
}
const endpointDrafts = [{ id: 100, storedId: 21, endpoint: 'http://a.test/v1' }]
const endpointDraftsWithSecond = [
  ...endpointDrafts,
  { id: 200, storedId: 22, endpoint: 'http://b.test/v1' },
]
const storedKey = {
  id: 1,
  value: '',
  sourceRevision: 0,
  configured: true,
  models: ['m'],
  error: null,
  check: null,
  probe: null,
  endpointId: 100,
  storedId: 11,
}
const addedKey = {
  id: 2,
  value: 'added',
  sourceRevision: 0,
  configured: false,
  models: ['m2'],
  error: null,
  check: null,
  probe: null,
  endpointId: 100,
  storedId: null,
}

test('a limited scope starts from the provider models the key itself can see', () => {
  // Provider order is kept and models only the upstream carries stay out.
  assert.deepEqual(
    detectedKeyScope(['m', 'm2', 'm3'], ['m3', 'upstream-only', 'm']),
    ['m', 'm3'],
  )
  // Nothing in common leaves an empty scope for the operator to fill.
  assert.deepEqual(detectedKeyScope(['m'], ['other']), [])
})

test('late key detection cannot replace or drop a manual scope update on save', () => {
  const provider = mapProvider(remoteProvider)
  const edited = { ...storedKey, models: ['m2'] }
  for (const models of [['m', 'm2'], ['m']]) {
    const drafts = applyKeyScopeDetection([edited], storedKey, { models, error: null })
    const plan = planProviderKeySave(drafts, endpointDrafts, 'single', [], true)
    const wire = providerInput(provider, plan.wireKeys, plan.removed)
    assert.deepEqual(wire.key_updates, [{ id: 11, models: ['m2'] }])
  }
})

test('replacing a key during detection saves the replacement and the manual scope together', () => {
  const start = { ...storedKey, models: ['m', 'm2'] }
  const replaced = updateProviderKeyValue([start], start.id, 'replacement')
  const drafts = applyKeyScopeDetection(replaced, start, { models: ['m2'], error: null })
  const plan = planProviderKeySave(drafts, endpointDrafts, 'single', [], true)
  const wire = providerInput(mapProvider(remoteProvider), plan.wireKeys, plan.removed)
  assert.deepEqual(wire.key_replacements, [{ key_id: 11, secret: 'replacement' }])
  assert.deepEqual(wire.key_updates, [{ id: 11, models: ['m', 'm2'] }])
})

test('editing an address invalidates detection only for keys at that endpoint', () => {
  const start = { ...storedKey, models: ['m', 'm2'] }
  const other = { ...addedKey, endpointId: 200 }
  const edited = invalidateEndpointKeys([start, other], start.endpointId)
  const drafts = applyKeyScopeDetection(edited, start, { models: ['m2'], error: null })
  const endpoints = [{ ...endpointDrafts[0], endpoint: 'http://new.test/v1' }, endpointDraftsWithSecond[1]]
  const plan = planProviderKeySave(drafts, endpoints, 'unified', [], true)
  const wire = providerInput(mapProvider(remoteProvider), plan.wireKeys, plan.removed)
  assert.deepEqual(wire.key_updates, [{ id: 11, models: ['m', 'm2'] }])
  assert.deepEqual(applyKeyScopeDetection(drafts, other, { models: ['m'], error: null })[1].models, ['m'])
})

test('changing a key or its address clears old errors and ignores late failures', () => {
  const start = { ...storedKey, error: 'previous error' }
  const replaced = updateProviderKeyValue([start], start.id, 'replacement')
  const restored = updateProviderKeyValue(replaced, start.id, '')
  const moved = invalidateEndpointKeys([start], start.endpointId)
  for (const drafts of [replaced, restored, moved]) {
    assert.equal(drafts[0].error, null)
    assert.equal(applyKeyScopeDetection(drafts, start, { error: 'late failure' })[0], drafts[0])
  }
})

test('clearing, unchecking all or reselecting the same models invalidates pending detection', () => {
  for (const models of [null, [], ['m']]) {
    const edited = { ...storedKey, models }
    assert.equal(applyKeyScopeDetection([edited], storedKey, { models: ['m2'], error: null })[0], edited)
    assert.equal(applyKeyScopeDetection([edited], storedKey, { error: 'boom' })[0], edited)
  }
})

test('detection fills only the unchanged limited row and keeps its scope on failure', () => {
  const limited = { ...storedKey, models: [] }
  const other = { ...addedKey, models: limited.models }
  const detected = applyKeyScopeDetection([limited, other], limited, { models: ['m2'], error: null })
  assert.deepEqual(detected[0].models, ['m2'])
  assert.equal(detected[1], other)
  const failed = applyKeyScopeDetection(detected, detected[0], { error: 'boom' })
  assert.deepEqual(failed[0].models, ['m2'])
  assert.equal(failed[0].error, 'boom')
})

test('editing a stored key value preserves its model scope and clears feedback', () => {
  const withFeedback = {
    ...storedKey,
    error: 'boom',
    check: { ok: true, models: ['m'], latency_ms: 10, error: null },
    probe: { ok: true, model: 'm', latency_ms: 10, endpoint: '', error: null },
  }
  const typed = updateProviderKeyValue([withFeedback], 1, 'replacement')
  assert.equal(typed[0].value, 'replacement')
  assert.deepEqual(typed[0].models, ['m'])
  assert.equal(typed[0].error, null)
  assert.equal(typed[0].check, null)
  assert.equal(typed[0].probe, null)
  const cleared = updateProviderKeyValue(typed, 1, '')
  assert.equal(cleared[0].value, '')
  assert.deepEqual(cleared[0].models, ['m'])
  assert.equal(cleared[0].configured, true)
  assert.equal(cleared[0].storedId, 11)
})

test('a stored key value replacement travels by id only, keeping scope and never removal', () => {
  const provider = mapProvider(remoteProvider)
  const draft = updateProviderKeyValue([storedKey], 1, 'replacement')[0]
  const plan = planProviderKeySave([draft], endpointDrafts, 'single', [], true)
  assert.deepEqual(plan.removed, [])
  assert.deepEqual(plan.wireKeys, [
    { value: 'replacement', models: ['m'], storedId: 11, endpointId: 21 },
  ])
  const wire = providerInput(provider, plan.wireKeys, plan.removed)
  assert.deepEqual(wire.key_replacements, [{ key_id: 11, secret: 'replacement' }])
  assert.deepEqual(wire.key_updates, [])
  assert.deepEqual(wire.removed_key_ids, [])
  assert.equal(wire.secret, '')
  assert.deepEqual(wire.secrets, [])
  assert.deepEqual(wire.key_models, [])

  // An explicit scope edit alongside replacement uses key_updates for that row.
  const rescoped = { ...draft, models: ['m2'] }
  const rescopedWire = providerInput(
    provider,
    planProviderKeySave([rescoped], endpointDrafts, 'single', [], true).wireKeys,
    [],
  )
  assert.deepEqual(rescopedWire.key_replacements, [{ key_id: 11, secret: 'replacement' }])
  assert.deepEqual(rescopedWire.key_updates, [{ id: 11, models: ['m2'] }])
  assert.deepEqual(rescopedWire.secrets, [])
})

test('blank stored key keeps its row and scope while Add key sends only the new key', () => {
  const provider = mapProvider(remoteProvider)
  const blankPlan = planProviderKeySave([storedKey], endpointDrafts, 'single', [], true)
  assert.deepEqual(blankPlan.removed, [])
  assert.deepEqual(blankPlan.wireKeys, [
    { value: '', models: ['m'], storedId: 11, endpointId: 21 },
  ])
  const blankWire = providerInput(provider, blankPlan.wireKeys, blankPlan.removed)
  assert.equal('key_replacements' in blankWire, false)
  assert.deepEqual(blankWire.secrets, [])
  assert.deepEqual(blankWire.key_models, [])
  assert.deepEqual(blankWire.removed_key_ids, [])
  assert.deepEqual(blankWire.key_updates, [])

  const addPlan = planProviderKeySave([storedKey, addedKey], endpointDrafts, 'single', [], true)
  assert.deepEqual(addPlan.removed, [])
  assert.deepEqual(addPlan.wireKeys, [
    { value: '', models: ['m'], storedId: 11, endpointId: 21 },
    { value: 'added', models: ['m2'], storedId: null, endpointId: 21 },
  ])
  const addWire = providerInput(provider, addPlan.wireKeys, addPlan.removed)
  assert.equal('key_replacements' in addWire, false)
  assert.equal(addWire.secret, 'added')
  assert.deepEqual(addWire.secrets, ['added'])
  assert.deepEqual(addWire.key_models, [{ secret: 'added', models: ['m2'] }])
  assert.deepEqual(addWire.removed_key_ids, [])
})

test('replacement and Add key can be saved together without mixing their payloads', () => {
  const provider = mapProvider(remoteProvider)
  const replaced = { ...storedKey, value: 'replacement' }
  const plan = planProviderKeySave([replaced, addedKey], endpointDrafts, 'single', [], true)
  assert.deepEqual(plan.removed, [])
  const wire = providerInput(provider, plan.wireKeys, plan.removed)
  assert.deepEqual(wire.key_replacements, [{ key_id: 11, secret: 'replacement' }])
  assert.equal(wire.secret, 'added')
  assert.deepEqual(wire.secrets, ['added'])
  assert.deepEqual(wire.key_models, [{ secret: 'added', models: ['m2'] }])
  assert.deepEqual(wire.removed_key_ids, [])
})

for (const [kind, secondValue] of [['matching', 'added'], ['different', 'other']]) {
  test(`unified edits keep new key scopes on their own addresses for ${kind} values`, () => {
    const provider = mapProvider({
      ...remoteProvider,
      mode: 'unified',
      keys: [{ id: 11, models: ['m'], endpoint_id: 21 }, { id: 12, models: null, endpoint_id: 22 }],
      endpoints: endpointDraftsWithSecond.map(({ storedId, endpoint }) => ({ id: storedId, endpoint })),
    })
    const drafts = [
      storedKey,
      { ...addedKey, models: ['m'] },
      { ...storedKey, id: 3, models: null, endpointId: 200, storedId: 12 },
      { ...addedKey, id: 4, value: secondValue, endpointId: 200 },
    ]
    const plan = planProviderKeySave(drafts, endpointDraftsWithSecond, 'unified', [], true)
    const wire = providerInput(provider, plan.wireKeys, plan.removed)
    assert.deepEqual(wire.endpoints, [
      { id: 21, endpoint: 'http://a.test/v1', secrets: ['added'], key_models: [{ secret: 'added', models: ['m'] }] },
      { id: 22, endpoint: 'http://b.test/v1', secrets: [secondValue], key_models: [{ secret: secondValue, models: ['m2'] }] },
    ])
    assert.deepEqual(wire.key_updates, [])
    assert.deepEqual(wire.key_models, [])
  })
}

test('creating a unified channel keeps the first address scope at the top level', () => {
  const provider = mapProvider({
    ...remoteProvider,
    mode: 'unified',
    endpoints: endpointDraftsWithSecond.map(({ id, endpoint }) => ({ id: -id, endpoint })),
  })
  const wire = providerInput(provider, [
    { ...addedKey, endpointId: -100 },
    { ...addedKey, value: 'other', models: ['m'], endpointId: -200 },
  ])
  assert.deepEqual(wire.key_models, [{ secret: 'added', models: ['m2'] }])
})

test('dropping an endpoint in single mode removes its stored keys once', () => {
  const secondKey = { ...storedKey, id: 3, models: null, endpointId: 200, storedId: 12 }
  const plan = planProviderKeySave([storedKey, secondKey], endpointDraftsWithSecond, 'single', [], true)
  assert.deepEqual(plan.activeDrafts.map((entry) => entry.id), [100])
  assert.deepEqual(plan.submitKeys.map((key) => key.id), [1])
  assert.deepEqual(plan.removed, [12])
  const explicit = planProviderKeySave([storedKey, secondKey], endpointDraftsWithSecond, 'single', [12], true)
  assert.deepEqual(explicit.removed, [12])
})
