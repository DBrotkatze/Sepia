import assert from 'node:assert/strict'
import test from 'node:test'

import {
  latestSuccessfulRouteRequest,
  moveRouteCandidate,
  removeRouteCandidate,
  reorderRouteCandidates,
  routeDisplayCandidates,
} from './route-display.ts'

const routes = [
  { id: 1, name: 'Unused', slug: 'unused', active: true, primary: 'a', primaryModel: 'same-model', fallback: '', fallbackModel: '', candidates: [{ id: '1-a', provider: 'a', model: 'same-model', enabled: true, weight: 1 }] },
  { id: 2, name: 'Recent', slug: 'recent', active: true, primary: 'b', primaryModel: 'same-model', fallback: 'c', fallbackModel: 'same-model', candidates: [{ id: '2-b', provider: 'b', model: 'same-model', enabled: true, weight: 1 }, { id: '2-c', provider: 'c', model: 'same-model', enabled: true, weight: 1 }] },
  { id: 3, name: 'Paused', slug: 'paused', active: false, primary: 'd', primaryModel: 'other', fallback: '', fallbackModel: '', candidates: [{ id: '3-d', provider: 'd', model: 'other', enabled: true, weight: 1 }] },
]
const requests = [
  { id: 'r1', createdAt: '2026-11-13T10:00:00Z', route: 'paused', model: 'other', status: 'success' },
  { id: 'r2', createdAt: '2026-11-13T12:00:00Z', route: 'recent', model: 'same-model', status: 'success' },
  { id: 'r3', createdAt: '2026-11-13T11:00:00Z', route: 'unused', model: 'same-model', status: 'denied' },
]

test('only uses a successful request for the selected route', () => {
  assert.equal(latestSuccessfulRouteRequest(routes[0], requests), undefined)
  assert.equal(latestSuccessfulRouteRequest(routes[1], requests)?.model, 'same-model')
})

test('keeps same-model providers as separate ordered candidates', () => {
  assert.deepEqual(routeDisplayCandidates(routes[1]).map(({ provider, model }) => ({ provider, model })), [
    { provider: 'b', model: 'same-model' }, { provider: 'c', model: 'same-model' },
  ])
})

const list = [
  { id: 'a', provider: 'A', model: 'm', enabled: true, weight: 1 },
  { id: 'b', provider: 'B', model: 'm', enabled: true, weight: 2 },
  { id: 'c', provider: 'C', model: 'm', enabled: false, weight: 3 },
]
const ids = (arr) => arr.map((item) => item.id)

test('moveRouteCandidate shifts by identity and keeps weights attached', () => {
  assert.deepEqual(ids(moveRouteCandidate(list, 'b', -1)), ['b', 'a', 'c'])
  assert.deepEqual(ids(moveRouteCandidate(list, 'a', 1)), ['b', 'a', 'c'])
  assert.equal(moveRouteCandidate(list, 'b', -1)[0].weight, 2)
})

test('moveRouteCandidate is a no-op at the bounds or for an unknown id', () => {
  assert.equal(moveRouteCandidate(list, 'a', -1), null)
  assert.equal(moveRouteCandidate(list, 'c', 1), null)
  assert.equal(moveRouteCandidate(list, 'missing', 1), null)
})

test('reorderRouteCandidates splices source onto target by identity', () => {
  assert.deepEqual(ids(reorderRouteCandidates(list, 'c', 'a')), ['c', 'a', 'b'])
  assert.deepEqual(ids(reorderRouteCandidates(list, 'a', 'c')), ['b', 'c', 'a'])
})

test('reorderRouteCandidates ignores empty, self and unknown ids', () => {
  assert.equal(reorderRouteCandidates(list, '', 'a'), null)
  assert.equal(reorderRouteCandidates(list, 'a', 'a'), null)
  assert.equal(reorderRouteCandidates(list, 'missing', 'a'), null)
  assert.equal(reorderRouteCandidates(list, 'a', 'missing'), null)
})

test('removeRouteCandidate drops only the matching identity', () => {
  assert.deepEqual(ids(removeRouteCandidate(list, 'b')), ['a', 'c'])
  assert.deepEqual(ids(removeRouteCandidate(list, 'c')), ['a', 'b'])
  assert.equal(removeRouteCandidate(list, 'missing'), null)
  assert.deepEqual(ids(list), ['a', 'b', 'c'])
})
