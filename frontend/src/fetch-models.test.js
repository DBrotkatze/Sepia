import assert from 'node:assert/strict'
import test from 'node:test'
import { addSelectedModels, filterModels, KEY_PROBE_CONCURRENCY, mergeDetectedModels, runWithConcurrency } from './fetch-models.ts'

test('merges per-key catalogs into a de-duplicated union, first-seen order', () => {
  const results = [
    { keyId: 1, models: ['gpt-a', 'gpt-b'], error: null },
    { keyId: 2, models: ['gpt-b', 'gpt-c'], error: null },
    { keyId: 3, models: null, error: 'upstream HTTP 401' },
  ]
  assert.deepEqual(mergeDetectedModels(results), ['gpt-a', 'gpt-b', 'gpt-c'])
  assert.deepEqual(mergeDetectedModels([{ keyId: 1, models: null, error: 'offline' }]), [])
  assert.deepEqual(mergeDetectedModels([]), [])
})

test('one search query filters both the union and per-key lists case-insensitively', () => {
  const models = ['gpt-4o', 'claude-sonnet', 'GPT-4o-mini', 'gemini-flash']
  assert.deepEqual(filterModels(models, 'gpt'), ['gpt-4o', 'GPT-4o-mini'])
  assert.deepEqual(filterModels(models, '  CLAUDE  '), ['claude-sonnet'])
  assert.deepEqual(filterModels(models, ''), models)
  assert.deepEqual(filterModels(models, '   '), models)
  assert.deepEqual(filterModels(models, 'no-match'), [])
})

test('adding a selection keeps configured order and never duplicates', () => {
  assert.deepEqual(addSelectedModels(['gpt-a'], ['gpt-a', 'gpt-b', 'gpt-b']), ['gpt-a', 'gpt-b'])
  assert.deepEqual(addSelectedModels([], ['x', 'y']), ['x', 'y'])
  assert.deepEqual(addSelectedModels(['x'], []), ['x'])
})

test('a bounded run keeps at most `limit` tasks in flight and reports each result as it lands', async () => {
  let inFlight = 0
  let peak = 0
  const pending = []
  const reported = []
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  const run = runWithConcurrency([1, 2, 3, 4, 5], 2, (item) => new Promise((resolve) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    pending.push(() => { inFlight -= 1; resolve(item * 10) })
  }), (result) => reported.push(result))
  assert.equal(pending.length, 2, 'only `limit` tasks start before any of them lands')
  assert.deepEqual(reported, [])
  // The second key answers first: its result is reported at once and the
  // third key starts in the freed slot.
  pending[1]()
  await tick()
  assert.deepEqual(reported, [20])
  assert.equal(pending.length, 3)
  while (pending.length) {
    pending.shift()()
    await tick()
  }
  assert.deepEqual(await run, [10, 20, 30, 40, 50])
  assert.deepEqual(reported, [20, 10, 30, 40, 50])
  assert.equal(peak, 2)
})

test('a bounded run with a limit at or above the item count behaves like Promise.all', async () => {
  const reported = []
  assert.deepEqual(await runWithConcurrency([], KEY_PROBE_CONCURRENCY, async () => 1, (result) => reported.push(result)), [])
  assert.deepEqual(reported, [])
  assert.deepEqual(await runWithConcurrency(['a', 'b'], 4, async (item) => item.toUpperCase(), (result) => reported.push(result)), ['A', 'B'])
  assert.deepEqual(reported, ['A', 'B'])
})

test('a rejected task rejects the bounded run', async () => {
  await assert.rejects(runWithConcurrency([1, 2, 3], 2, async (item) => { if (item === 2) throw new Error('offline'); return item }, () => {}), /offline/)
})