// Resolve the WhatsApp Web protocol version for Baileys (makeWASocket).
// WhatsApp retires older WA Web revisions and rejects stale bundled versions with 405 Connection Failure,
// so connect() resolves the live revision from web.whatsapp.com/sw.js (falling back to Baileys' repo,
// then the last known live revision, then the bundled default).
export function isValidVersion (v) {
  return Array.isArray(v) && v.length === 3 && v.every(n => Number.isInteger(n) && n >= 0)
}

export async function resolveWaVersion ({
  fetchWaWeb,
  fetchBaileys,
  lastKnown = null,
  fallback = null,
  timeoutMs = 10000
} = {}) {
  const opts = () => (typeof AbortSignal?.timeout === 'function' ? { signal: AbortSignal.timeout(timeoutMs) } : {})
  for (const [source, fn] of [['wa-web', fetchWaWeb], ['baileys', fetchBaileys]]) {
    if (!fn) continue
    try {
      const r = await fn(opts())
      if (r?.isLatest && isValidVersion(r.version)) return { version: r.version, source }
    } catch {}
  }
  if (isValidVersion(lastKnown)) return { version: lastKnown, source: 'cached' }
  if (isValidVersion(fallback)) return { version: fallback, source: 'default' }
  return { version: undefined, source: 'default' }
}

// Reconnect delay after a socket close.
// 515 (restartRequired) always reconnects immediately; the first 405 (client outdated) also reconnects
// immediately so connect() can fetch the new WA Web revision without stalling push; later retries back off
// exponentially up to 60 s.
export function reconnectDelayMs (code, retry, { restartRequired = 515, clientOutdated = 405 } = {}) {
  if (code === restartRequired) return 0
  if (code === clientOutdated && retry === 0) return 0
  return Math.min(60, 2 ** Math.max(0, retry)) * 1000
}
