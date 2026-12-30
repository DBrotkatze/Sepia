import assert from 'node:assert/strict'
import test from 'node:test'
import { keyActions } from './key-actions.ts'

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
