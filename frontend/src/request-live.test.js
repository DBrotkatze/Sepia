import test from 'node:test'
import assert from 'node:assert/strict'
import {
  elapsedSeconds,
  formatElapsedSeconds,
  hasActiveRequests,
  liveCharsPerSecond,
  liveProgressMap,
  mapLiveRequest,
  reconcileTargets,
  WAITING_RECONCILE_TICKS,
} from './request-live.ts'

test('only pending and routing rows count as in-flight', () => {
  assert.equal(hasActiveRequests([{ status: 'success' }, { status: 'routing' }]), true)
  assert.equal(hasActiveRequests([{ status: 'pending' }]), true)
  assert.equal(hasActiveRequests([{ status: 'success' }, { status: 'failed' }, { status: 'cancelled' }]), false)
  assert.equal(hasActiveRequests([]), false)
})

test('elapsed seconds floor at zero and reject unparseable timestamps', () => {
  const started = Date.parse('2026-12-05T10:00:00+00:00')
  assert.equal(elapsedSeconds('2026-12-05T10:00:00+00:00', started + 4999), 4)
  assert.equal(elapsedSeconds('2026-12-05T10:00:00+00:00', started), 0)
  // Browser clock behind the gateway never renders a negative duration.
  assert.equal(elapsedSeconds('2026-12-05T10:00:00+00:00', started - 5000), 0)
  assert.equal(elapsedSeconds('', started), null)
  assert.equal(elapsedSeconds('not-a-date', started), null)
})

test('elapsed formatting switches to minutes past 60 s', () => {
  assert.equal(formatElapsedSeconds(0), '0s')
  assert.equal(formatElapsedSeconds(59), '59s')
  assert.equal(formatElapsedSeconds(60), '1m00s')
  assert.equal(formatElapsedSeconds(125), '2m05s')
})

test('live wire entries map to camelCase progress keyed by request id', () => {
  const map = liveProgressMap([
    { request_id: 'r1', input_tokens: 10, output_tokens: 0, cached_tokens: 4, cache_write_tokens: 2, reasoning_tokens: 0, output_chars: 42 },
    { request_id: 'r2', output_chars: 7 },
  ])
  assert.deepEqual(map.get('r1'), {
    requestId: 'r1',
    inputTokens: 10,
    outputTokens: 0,
    cachedTokens: 4,
    cacheWriteTokens: 2,
    reasoningTokens: 0,
    outputChars: 42,
  })
  // Missing usage fields default to zero, never NaN.
  assert.deepEqual(mapLiveRequest({ request_id: 'r2', output_chars: 7 }), {
    requestId: 'r2',
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    outputChars: 7,
  })
  assert.equal(liveProgressMap([]).size, 0)
})

// A request row stays `pending`/`routing` while it waits (`isActiveStatus`);
// `streaming` is only an attempt status, so every case below drives rows with
// those two statuses.
test('a row whose live progress vanished reconciles on the very next tick', () => {
  const rows = [{ id: 'r1', status: 'routing' }]
  const streaming = reconcileTargets(rows, liveProgressMap([{ request_id: 'r1', output_chars: 12 }]))
  assert.deepEqual(streaming.targets, [])
  assert.equal(streaming.absentTicks.size, 0)
  // The stream ended between polls and the terminal push was missed.
  const vanished = reconcileTargets(rows, new Map(), streaming.absentTicks)
  assert.deepEqual(vanished.targets, ['r1'])
  // Still active after the re-read (no snapshot again): back to the slow schedule.
  const held = reconcileTargets(rows, new Map(), vanished.absentTicks)
  assert.deepEqual(held.targets, [])
})

test('a waiting row reconciles on its first tick, then only every WAITING_RECONCILE_TICKS', () => {
  assert.equal(WAITING_RECONCILE_TICKS, 10)
  const rows = [{ id: 'r1', status: 'pending' }, { id: 'r2', status: 'routing' }]
  const reconciled = []
  let state
  for (let tick = 1; tick <= 2 * WAITING_RECONCILE_TICKS; tick++) {
    const result = reconcileTargets(rows, new Map(), state?.absentTicks)
    state = result
    if (result.targets.length > 0) reconciled.push(tick)
    // Both rows wait on the same schedule, and one poll never asks twice.
    assert.equal(result.targets.length, result.targets.length > 0 ? 2 : 0)
  }
  assert.deepEqual(reconciled, [1, 10, 20])
})

test('a row that appears later starts its own schedule without waking the others', () => {
  const waiting = [{ id: 'r1', status: 'routing' }]
  let state
  for (let tick = 1; tick < 6; tick++) state = reconcileTargets(waiting, new Map(), state?.absentTicks)
  // r1 has waited 5 ticks; r2 just arrived.
  const joined = reconcileTargets([...waiting, { id: 'r2', status: 'pending' }], new Map(), state.absentTicks)
  assert.deepEqual(joined.targets, ['r2'])
  assert.deepEqual(joined.absentTicks, new Map([['r1', 6], ['r2', 1]]))
  // r1 keeps its own cadence: next re-read on its 10th absent tick, not r2's.
  const later = reconcileTargets(
    [...waiting, { id: 'r2', status: 'pending' }],
    new Map(),
    joined.absentTicks,
  )
  assert.deepEqual(later.targets, [])
})

test('a row with an open stream but no snapshot yet is not held back by the slow schedule', () => {
  const rows = [{ id: 'r1', status: 'routing' }]
  const first = reconcileTargets(rows, new Map())
  assert.deepEqual(first.targets, ['r1'])
  // Its first upstream chunk arrives: live progress, nothing to reconcile.
  const progress = reconcileTargets(rows, liveProgressMap([{ request_id: 'r1', output_chars: 1 }]), first.absentTicks)
  assert.deepEqual(progress.targets, [])
  assert.equal(progress.absentTicks.has('r1'), false)
  // A vanished stream is the self-heal case, whatever the row waited before.
  const ended = reconcileTargets(rows, new Map(), progress.absentTicks)
  assert.deepEqual(ended.targets, ['r1'])
})

test('nothing active means nothing to reconcile', () => {
  const rows = [{ id: 'r1', status: 'success' }, { id: 'r2', status: 'failed' }, { id: 'r3', status: 'cancelled' }]
  const result = reconcileTargets(rows, new Map(), new Map([['r1', 3]]))
  assert.deepEqual(result.targets, [])
  assert.equal(result.absentTicks.size, 0)
  assert.deepEqual(reconcileTargets([], new Map()).targets, [])
})

test('live char speed measures generation time after the first byte only', () => {
  const progress = mapLiveRequest({ request_id: 'r1', output_chars: 100 })
  // 100 chars over (3000 − 500) ms of generation = 40 c/s.
  assert.equal(liveCharsPerSecond(progress, 3000, 500), 40)
  // Nothing generated yet, or the first byte has not arrived: no fabricated rate.
  assert.equal(liveCharsPerSecond(mapLiveRequest({ request_id: 'r1', output_chars: 0 }), 3000, 500), null)
  assert.equal(liveCharsPerSecond(progress, 3000, null), null)
  assert.equal(liveCharsPerSecond(progress, 400, 500), null)
  // An unparseable start timestamp yields null, like elapsedSeconds — never NaN.
  assert.equal(liveCharsPerSecond(progress, Number.NaN, 500), null)
})