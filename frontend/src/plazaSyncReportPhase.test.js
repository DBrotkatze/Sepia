import assert from 'node:assert/strict'
import test from 'node:test'
import { plazaSyncReportPhase } from './plazaSyncReportPhase.ts'

test('plaza sync reports committed results even after cancellation', () => {
  assert.equal(plazaSyncReportPhase('cancelled', { count: 2, prices_filled: 1 }), 'done')
  assert.equal(plazaSyncReportPhase('cancelled', { count: 0, prices_filled: 0 }), 'done')
})

test('plaza sync reports cancellation when the result is null or absent', () => {
  assert.equal(plazaSyncReportPhase('cancelled', null), 'cancelled')
  assert.equal(plazaSyncReportPhase('cancelled', undefined), 'cancelled')
})

test('plaza sync preserves other phases even with a result', () => {
  const result = { count: 2, prices_filled: 1 }
  assert.equal(plazaSyncReportPhase('done', result), 'done')
  assert.equal(plazaSyncReportPhase('failed', result), 'failed')
})
