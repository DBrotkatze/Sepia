import assert from 'node:assert/strict'
import test from 'node:test'
import { createPluginEditors } from './plugin-editor.ts'
import { completeWorkspaceMutation } from './workspace-data.ts'

for (const target of ['B', 'A']) {
  test(`a late save from A loses ownership when the user cancels and opens ${target}`, () => {
    const editors = createPluginEditors()
    const plugin = { id: 'A' }
    const first = editors.open(plugin)
    assert.equal(first.isCurrent(), true)
    editors.close()
    assert.equal(first.isCurrent(), false)

    const next = editors.open(target === 'A' ? plugin : { id: target })
    assert.ok(next.id > first.id)
    assert.equal(first.isCurrent(), false)
    assert.equal(next.isCurrent(), true)
  })
}

for (const validation of ['', 'B quantity is out of range']) {
  test(`a stale list failure ${validation ? 'preserves B validation' : 'does not notify B'}`, async () => {
    const editors = createPluginEditors()
    const first = editors.open({ id: 'A' })
    const write = Promise.withResolvers()
    const messages = []
    let reads = 0
    const save = completeWorkspaceMutation(
      () => write.promise,
      async () => {
        reads++
        throw new Error('plugins refresh unavailable')
      },
      (cause) => messages.push(cause.message),
      first.isCurrent,
    )

    editors.close()
    editors.open({ id: 'B' })
    if (validation) messages.push(validation)
    write.resolve('saved')
    assert.equal(await save, 'saved')
    assert.equal(reads, 1)
    assert.deepEqual(messages, validation ? [validation] : [])
  })
}
