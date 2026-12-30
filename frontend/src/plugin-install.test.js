import assert from 'node:assert/strict'
import test from 'node:test'
import { nextInstallPoll } from './plugin-install.ts'

const job = { startedAt: '2026-01-01T00:00:00Z', phase: 'validating', error: '' }

test('a replacement install stops tracking immediately regardless of its phase', () => {
  for (const phase of ['validating', 'done', 'failed']) {
    const other = { ...job, startedAt: '2026-01-01T00:00:01Z', phase }
    assert.equal(nextInstallPoll(job, other, 0), null)
  }
})

test('three consecutive empty polls stop tracking', () => {
  assert.deepEqual(nextInstallPoll(job, null, 0), { job, emptyPolls: 1 })
  assert.deepEqual(nextInstallPoll(job, null, 1), { job, emptyPolls: 2 })
  assert.equal(nextInstallPoll(job, null, 2), null)
})

test('a matching install after empty polls resets the count and keeps its result', () => {
  for (const phase of ['migrating', 'done', 'failed']) {
    const next = { ...job, phase, error: phase === 'failed' ? 'migration failed' : '' }
    assert.deepEqual(nextInstallPoll(job, next, 2), { job: next, emptyPolls: 0 })
  }
})
