import assert from 'node:assert/strict'
import test from 'node:test'
import { apiClient } from './api.ts'
import { createPoll } from './polling.ts'

function delayedClient() {
  const requests = []
  const client = apiClient((url) => {
    const request = Promise.withResolvers()
    requests.push({ url, ...request })
    return request.promise
  })
  return { client, requests }
}

test('slow ticks share one GET and deliver each success or failure once', async () => {
  const { client, requests } = delayedClient()
  const events = []
  const site = createPoll(
    (options) => client('/site', options),
    (value) => events.push(value),
    (error) => events.push(error.message),
  )
  const first = site.poll()
  void site.poll()
  void site.poll()
  assert.equal(requests.length, 1)
  requests[0].resolve(Response.json(1))
  await first
  const second = site.poll()
  void site.poll()
  assert.equal(requests.length, 2)
  requests[1].reject(new Error('offline'))
  await second
  const retry = site.poll()
  requests[2].resolve(Response.json(2))
  await retry
  assert.deepEqual(events, [1, 'offline', 2])
})

test('forced refresh retires the prior GET without letting its cleanup detach the new one', async () => {
  const { client, requests } = delayedClient()
  const events = []
  const site = createPoll((options) => client('/site', options), (v) => events.push(v), (e) => events.push(e))
  const old = site.poll()
  const fresh = site.refresh()
  assert.equal(requests.length, 2)
  requests[0].reject(new Error('obsolete'))
  await old
  void site.poll()
  assert.equal(requests.length, 2)
  requests[1].resolve(Response.json(2))
  await fresh
  const last = site.poll()
  site.invalidate()
  requests[2].resolve(Response.json(3))
  await last
  assert.deepEqual(events, [2])
})
