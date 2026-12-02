// Unit tests for WhatsApp Web version resolution and reconnect backoff (pure JS, no DB or network).
//     node --test test/version.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isValidVersion, resolveWaVersion, reconnectDelayMs } from '../version.js'

test('resolveWaVersion prefers live WA Web version', async () => {
  let baileysCalled = false
  const r = await resolveWaVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1056795695], isLatest: true }),
    fetchBaileys: async () => { baileysCalled = true; return { version: [2, 3000, 1056491763], isLatest: true } },
    lastKnown: [2, 3000, 1050000000],
    fallback: [2, 3000, 1043857760]
  })
  assert.deepEqual(r, { version: [2, 3000, 1056795695], source: 'wa-web' })
  assert.equal(baileysCalled, false)
})

test('resolveWaVersion falls back to Baileys repo when WA Web fetch fails or is not latest', async () => {
  const r1 = await resolveWaVersion({
    fetchWaWeb: async () => { throw new Error('network error') },
    fetchBaileys: async () => ({ version: [2, 3000, 1056491763], isLatest: true }),
    lastKnown: [2, 3000, 1050000000]
  })
  assert.deepEqual(r1, { version: [2, 3000, 1056491763], source: 'baileys' })

  const r2 = await resolveWaVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1043857760], isLatest: false }),
    fetchBaileys: async () => ({ version: [2, 3000, 1056491763], isLatest: true })
  })
  assert.deepEqual(r2, { version: [2, 3000, 1056491763], source: 'baileys' })
})

test('resolveWaVersion keeps last known live version instead of regressing to stale fallback', async () => {
  const r = await resolveWaVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 1043857760], isLatest: false }),
    fetchBaileys: async () => { throw new Error('github 503') },
    lastKnown: [2, 3000, 1056795695],
    fallback: [2, 3000, 1043857760]
  })
  assert.deepEqual(r, { version: [2, 3000, 1056795695], source: 'cached' })
})

test('resolveWaVersion uses fallback only when no live version is available and rejects invalid tuples', async () => {
  assert.equal(isValidVersion([2, 3000, 1056795695]), true)
  assert.equal(isValidVersion([2, 3000]), false)
  assert.equal(isValidVersion([2, '3000', 1]), false)
  assert.equal(isValidVersion([2, -1, 1]), false)

  const r = await resolveWaVersion({
    fetchWaWeb: async () => ({ version: [2, 3000, 'bad'], isLatest: true }),
    fetchBaileys: async () => ({ version: null, isLatest: true }),
    fallback: [2, 3000, 1056491763]
  })
  assert.deepEqual(r, { version: [2, 3000, 1056491763], source: 'default' })
})

test('reconnectDelayMs reconnects immediately on 515 and first 405, backs off otherwise', () => {
  assert.equal(reconnectDelayMs(515, 0), 0)
  assert.equal(reconnectDelayMs(515, 5), 0)
  assert.equal(reconnectDelayMs(405, 0), 0)
  assert.equal(reconnectDelayMs(405, 1), 2000)
  assert.equal(reconnectDelayMs(405, 6), 60000)
  assert.equal(reconnectDelayMs(503, 0), 1000)
  assert.equal(reconnectDelayMs(503, 3), 8000)
  assert.equal(reconnectDelayMs(503, 10), 60000)
})
