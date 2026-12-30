import assert from 'node:assert/strict'
import test from 'node:test'
import { keyEditDraft, keyInput } from './api.ts'
import { keyActions } from './key-actions.ts'
import { setVisibleKeyModels } from './key-models.ts'
import { parseKeyPolicy } from './key-policy.ts'

const primary = { role: 'admin', can_edit: true, site_role: 'primary' }
const keys = [{ id: 1, copyable: true }, { id: 2, copyable: false }, { id: 3 }]

test('only editable administrators can copy, and only on primary can they manage keys', () => {
  for (const [session, copy, manage] of [
    [primary, true, true],
    [{ ...primary, site_role: 'replica' }, true, false],
    [{ ...primary, site_role: undefined }, true, false],
    [{ ...primary, site_role: 'unknown' }, true, false],
    [{ ...primary, can_edit: false }, false, false],
    [{ ...primary, role: 'editor' }, false, false],
    [{ ...primary, role: 'viewer', can_edit: false }, false, false],
    [null, false, false],
  ]) {
    const actions = keyActions(session, keys)
    assert.equal(actions.canCopy, copy)
    assert.equal(actions.canManage, manage)
    assert.equal(actions.copyTarget(1), copy ? keys[0] : undefined)
    assert.equal(actions.managedKey(2), manage ? keys[1] : undefined)
    for (const id of [2, 3, 4, null]) assert.equal(actions.copyTarget(id), undefined)
    for (const id of [4, null]) assert.equal(actions.managedKey(id), undefined)
  }
})

test('changes in role, site, copyability and membership revoke stale targets', () => {
  const original = keyActions(primary, keys)
  const id = original.managedKey(1).id
  assert.equal(keyActions({ ...primary, site_role: 'replica' }, keys).managedKey(id), undefined)
  assert.equal(keyActions({ ...primary, role: 'editor' }, keys).copyTarget(id), undefined)
  assert.equal(keyActions(primary, [{ id, copyable: false }]).copyTarget(id), undefined)
  const removed = keyActions(primary, keys.slice(1))
  assert.equal(removed.managedKey(id), undefined)
  assert.equal(removed.copyTarget(id), undefined)
})

const stored = {
  name: 'policy',
  models: ['route', 'paused', 'direct', 'hidden', 'both'],
  model_groups: [7],
  excluded_providers: [9],
  model_quotas: { direct: { rpm: 2, tpm: 8 } },
  rpm: 12,
  tpm: 40,
  enabled: true,
  expires_at: null,
}
const locked = new Map([['both', 'group'], ['inherited', 'group']])
const save = (draft) => keyInput(parseKeyPolicy(draft), stored, [{ id: 9 }])

test('bulk edits round-trip hidden and locked grants while preserving policy fields', () => {
  const draft = keyEditDraft(stored, ['route'])
  const original = save(draft)
  const visible = ['direct', 'new', 'both', 'inherited']
  for (const selected of [true, false]) {
    const edit = (current) => setVisibleKeyModels(current, 'providerModels', visible, locked, selected)
    const next = edit(draft)
    assert.deepEqual(save(next), {
      ...original,
      models: selected ? [...stored.models, 'new'] : ['route', 'paused', 'hidden', 'both'],
    })
    assert.deepEqual(edit(next), next)
    assert.equal(next.routeModels, draft.routeModels)
    assert.equal(next.modelGroups, draft.modelGroups)
    assert.equal(next.excludedProviders, draft.excludedProviders)
    assert.equal(next.modelQuotas, draft.modelQuotas)
  }
  assert.deepEqual(save(draft), original)
})

test('route bulk edits respect a shrinking catalog, locked rows and overlapping tabs', () => {
  const draft = keyEditDraft(stored, ['route', 'paused', 'both'])
  const visible = ['route', 'inherited', 'both', 'direct']
  const clear = setVisibleKeyModels(draft, 'routeModels', visible, locked, false)
  assert.deepEqual(clear.routeModels, ['paused', 'both'])
  assert.equal(clear.providerModels, draft.providerModels)
  const all = setVisibleKeyModels(clear, 'routeModels', visible, locked, true)
  assert.deepEqual(save(all).models, ['paused', 'both', 'route', 'direct', 'hidden'])
  for (const field of ['routeModels', 'providerModels']) {
    for (const selected of [true, false]) {
      assert.deepEqual(setVisibleKeyModels(draft, field, [], locked, selected), draft)
    }
  }
})
