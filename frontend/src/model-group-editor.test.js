import assert from 'node:assert/strict'
import test from 'node:test'
import { modelGroupEditorControls } from './model-group-editor.ts'

test('saving locks the draft and bulk actions even as the member filter changes', () => {
  for (const visible of [2, 0, 1]) {
    const controls = modelGroupEditorControls(true, visible)
    assert.equal(controls.draftDisabled, true)
    assert.equal(controls.bulkDisabled, true)
  }
})

test('after a failed save or reopening, only an empty result disables bulk actions', () => {
  assert.deepEqual(modelGroupEditorControls(false, 0), { draftDisabled: false, bulkDisabled: true })
  assert.deepEqual(modelGroupEditorControls(false, 2), { draftDisabled: false, bulkDisabled: false })
})
