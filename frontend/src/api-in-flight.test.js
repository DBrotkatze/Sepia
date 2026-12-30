import assert from 'node:assert/strict'
import test from 'node:test'
import { apiClient } from './api.ts'

// JavaScript callers can still pass options that TypeScript rejects.
for (const pending of [false, true]) {
  for (const [name, init, fields = Object.keys(init)] of [
    ['method and body', { method: 'POST', body: '{"page":2}' }],
    ['headers', { headers: { Accept: 'text/plain' } }],
    ['Headers instance', { headers: new Headers({ Accept: 'text/plain' }) }],
    ['header pairs', { headers: [['Accept', 'text/plain']] }],
    ['signal', { signal: new AbortController().signal }],
    ['explicit GET', { method: 'GET' }],
    ['cache policy', { cache: 'no-store' }],
    ['Request', new Request('data:,', { method: 'POST', headers: { Accept: 'text/plain' } }), ['method', 'headers', 'body', 'signal']],
    ['inherited method', Object.create({ get method() { return 'POST' }, body: '{}' }), ['method', 'body']],
    ['hidden signal', Object.defineProperty({}, 'signal', { value: new AbortController().signal }), ['signal']],
  ]) {
    test(`${name} bypasses sharing with ${pending ? 'a pending GET' : 'an empty map'}`, async () => {
      const sent = []
      const request = apiClient(async (_url, options) => {
        sent.push(options)
        return new Response(null, { status: 204 })
      })
      const url = '/site'
      const inFlight = new Map()
      const original = pending ? request(url, { inFlight }) : undefined
      const mixed = request(url, Object.assign(init, { inFlight }))
      assert.equal(inFlight.get(url), original)
      const forwarded = sent.at(-1)
      const plain = request(url, { inFlight })
      assert.notEqual(mixed, plain)
      if (pending) assert.equal(plain, original)
      assert.equal(sent.length, 2)
      assert.equal('inFlight' in forwarded, false)
      for (const key of fields) {
        const value = init[key]
        if (key === 'headers') assert.deepEqual([...new Headers(forwarded.headers)], [...new Headers(value)])
        else assert.equal(forwarded[key], value)
      }
      await Promise.all([mixed, plain])
      assert.equal(inFlight.size, 0)
    })
  }
}
