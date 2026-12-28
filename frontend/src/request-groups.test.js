import test from 'node:test'
import assert from 'node:assert/strict'
import { groupUnsuccessfulRequests, requestEntries } from './request-groups.ts'

const row = (id, status) => ({ id, status })

test('requests that do not repeat stay separate rows', () => {
  assert.deepEqual(
    groupUnsuccessfulRequests([row('a', 'failed'), row('b', 'success'), row('c', 'cancelled')]),
    [
      { kind: 'row', row: row('a', 'failed') },
      { kind: 'row', row: row('b', 'success') },
      { kind: 'row', row: row('c', 'cancelled') },
    ],
  )
  assert.deepEqual(groupUnsuccessfulRequests([]), [])
})

test('consecutive unsuccessful requests of any status collapse into one run', () => {
  const rows = [row('n4', 'failed'), row('n3', 'cancelled'), row('n2', 'quota_denied'), row('n1', 'failed')]
  assert.deepEqual(groupUnsuccessfulRequests(rows), [
    { kind: 'run', rows, latest: rows[0], key: 'n1' },
  ])
})

test('a successful or in-flight request ends a run and the next one collapses separately', () => {
  const rows = [
    row('n6', 'failed'),
    row('n5', 'success'),
    row('n4', 'failed'),
    row('n3', 'pending'),
    row('n2', 'no_route'),
    row('n1', 'invalid'),
  ]
  const groups = groupUnsuccessfulRequests(rows)
  assert.deepEqual(
    groups.map((group) => (group.kind === 'row' ? group.row.id : group.rows.map((item) => item.id))),
    // n6 and n4 stand alone, so they stay plain rows.
    ['n6', 'n5', 'n4', 'n3', ['n2', 'n1']],
  )
})

test('an open run lists its older requests below the newest one', () => {
  const rows = [row('n3', 'failed'), row('n2', 'success'), row('n1', 'cancelled')]
  const groups = groupUnsuccessfulRequests(rows)
  // A lone unsuccessful request carries no count.
  assert.deepEqual(requestEntries(groups, new Set()), [{ row: rows[0] }, { row: rows[1] }, { row: rows[2] }])
  const runs = groupUnsuccessfulRequests([row('n3', 'failed'), row('n2', 'cancelled')])
  const open = requestEntries(runs, new Set(['n2']))
  assert.deepEqual(open.map((entry) => [entry.row.id, entry.run?.count ?? null, entry.nested ?? false]), [
    ['n3', 2, false],
    ['n2', null, true],
  ])
  assert.equal(requestEntries(runs, new Set()).length, 1, 'a closed run shows only its newest request')
})
