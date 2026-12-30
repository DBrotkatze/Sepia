import type { ApiProxyEntry, ApiProxyHealth, ApiProxyPool, ApiProxyRefreshJob, ApiProxySubscription } from './api'
import type { TranslationKey } from './i18n'

export type ProxyPool = {
  id: number
  name: string
  enabled: boolean
  strategy: string
  failThreshold: number
  cooldownSeconds: number
  entryCount: number
}

export type ProxyEntry = {
  id: number
  poolId: number
  scheme: string
  host: string
  port: number
  username: string
  hasSecret: boolean
  enabled: boolean
  source: string
  subscriptionId: number | null
  position: number
  isTunnel: boolean
  localPort: number | null
}

export type ProxyHealth = {
  consecutiveFailures: number
  cooldownUntil: string | null
  lastError: string
  lastLatencyMs: number | null
}

export type ProxySubscription = {
  id: number
  poolId: number
  urlMasked: string
  format: string
  refreshSeconds: number
  enabled: boolean
  lastRefreshedAt: string | null
  lastError: string
  lastImported: number
  lastSkipped: number
}

export type ProxyPoolDraft = {
  name: string
  failThreshold: string
  cooldownSeconds: string
}

export type ProxyEntryDraft = {
  scheme: string
  host: string
  port: string
  username: string
  secret: string
  enabled: boolean
}

export type ProxySubscriptionDraft = {
  url: string
  format: string
  refreshSeconds: string
  enabled: boolean
}

export const proxySchemes = ['http', 'https', 'socks5', 'socks5h'] as const
export type ProxyScheme = typeof proxySchemes[number]

export const emptyProxyPoolDraft: ProxyPoolDraft = { name: '', failThreshold: '3', cooldownSeconds: '60' }
export const emptyProxyEntryDraft: ProxyEntryDraft = { scheme: 'http', host: '', port: '', username: '', secret: '', enabled: true }
export const emptyProxySubscriptionDraft: ProxySubscriptionDraft = { url: '', format: 'auto', refreshSeconds: '3600', enabled: true }

// Pasted share links are parsed server-side exactly like a subscription feed;
// the only client-side rule is a non-empty body.
export function validateProxyImportBody(body: string): ProxyDraftError | null {
  if (!body.trim()) return { key: 'proxyImportBodyRequired' }
  return null
}

export type ProxyDraftError = { key: string; params?: Record<string, string> }

// Mirrors backend proxy::validate_pool_policy: name required, fail_threshold
// 1..=100, cooldown_seconds 1..=3600.
export function validateProxyPoolDraft(draft: ProxyPoolDraft): ProxyDraftError | null {
  if (!draft.name.trim()) return { key: 'proxyPoolNameRequired' }
  const threshold = Number(draft.failThreshold)
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) return { key: 'proxyPoolThresholdInvalid' }
  const cooldown = Number(draft.cooldownSeconds)
  if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 3600) return { key: 'proxyPoolCooldownInvalid' }
  return null
}

// Mirrors backend proxy::validate_scheme/host/port. The password is optional;
// a blank password on edit keeps the stored credential.
export function validateProxyEntryDraft(draft: ProxyEntryDraft): ProxyDraftError | null {
  if (!proxySchemes.includes(draft.scheme as ProxyScheme)) return { key: 'proxyEntrySchemeInvalid' }
  const host = draft.host.trim()
  if (!host || /[\s/@]/.test(host)) return { key: 'proxyEntryHostInvalid' }
  const port = Number(draft.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { key: 'proxyEntryPortInvalid' }
  return null
}

export const proxySubscriptionFormats = ['auto', 'raw', 'v2ray', 'clash', 'sip008'] as const

// Mirrors backend proxy::validate_subscription_url / validate_refresh_seconds.
// A blank URL on edit keeps the stored subscription URL (the wire never returns
// it — only the masked host — so the form cannot pre-fill it).
export function validateProxySubscriptionDraft(draft: ProxySubscriptionDraft, editing: boolean): ProxyDraftError | null {
  const url = draft.url.trim()
  if (!editing && !url) return { key: 'proxySubscriptionUrlRequired' }
  if (url && !/^https?:\/\/[^\s/?#]+[^\s]*$/i.test(url)) return { key: 'proxySubscriptionUrlInvalid' }
  if (!proxySubscriptionFormats.includes(draft.format as typeof proxySubscriptionFormats[number])) return { key: 'proxySubscriptionFormatInvalid' }
  const seconds = Number(draft.refreshSeconds)
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86400) return { key: 'proxySubscriptionRefreshInvalid' }
  return null
}

export function proxyPoolInput(draft: ProxyPoolDraft) {
  return {
    name: draft.name.trim(),
    fail_threshold: Number(draft.failThreshold),
    cooldown_seconds: Number(draft.cooldownSeconds),
  }
}

// A non-empty password is sent (create: new credential; edit: replace); a
// blank field omits `secret` entirely, which the backend treats as keep-stored
// on edit and no-credential on create. An empty string would clear it, so the
// blank case must never serialize `secret: ''`.
export function proxyEntryInput(draft: ProxyEntryDraft) {
  const base = {
    scheme: draft.scheme,
    host: draft.host.trim(),
    port: Number(draft.port),
    username: draft.username.trim(),
    enabled: draft.enabled,
  }
  const secret = draft.secret.trim()
  if (!secret) return base
  return { ...base, secret }
}

// A non-empty URL is sent (create: required; edit: replace); a blank field
// omits `url` entirely, which the backend treats as keep-stored on edit.
export function proxySubscriptionInput(draft: ProxySubscriptionDraft) {
  const base = { format: draft.format, refresh_seconds: Number(draft.refreshSeconds), enabled: draft.enabled }
  const url = draft.url.trim()
  return url ? { ...base, url } : base
}

export function mapProxyPool(pool: ApiProxyPool): ProxyPool {
  return { id: pool.id, name: pool.name, enabled: pool.enabled, strategy: pool.strategy, failThreshold: pool.fail_threshold, cooldownSeconds: pool.cooldown_seconds, entryCount: pool.entry_count }
}

export function mapProxyEntry(entry: ApiProxyEntry): ProxyEntry {
  return { id: entry.id, poolId: entry.pool_id, scheme: entry.scheme, host: entry.host, port: entry.port, username: entry.username, hasSecret: entry.has_secret, enabled: entry.enabled, source: entry.source, subscriptionId: entry.subscription_id ?? null, position: entry.position, isTunnel: entry.is_tunnel ?? false, localPort: entry.local_port ?? null }
}

export function mapProxyHealth(health: ApiProxyHealth): ProxyHealth {
  return { consecutiveFailures: health.consecutive_failures, cooldownUntil: health.cooldown_until, lastError: health.last_error, lastLatencyMs: health.last_latency_ms }
}

export function mapProxySubscription(subscription: ApiProxySubscription): ProxySubscription {
  return { id: subscription.id, poolId: subscription.pool_id, urlMasked: subscription.url_masked, format: subscription.format, refreshSeconds: subscription.refresh_seconds, enabled: subscription.enabled, lastRefreshedAt: subscription.last_refreshed_at, lastError: subscription.last_error, lastImported: subscription.last_imported, lastSkipped: subscription.last_skipped }
}

export type ProxySubscriptionRefresh = {
  subscriptionId: number
  poolId: number
  startedAt: string | null
  phase: ApiProxyRefreshJob['phase']
  bytesDone: number
  bytesTotal: number
  result: ApiProxySubscription | null
  error: string
}

export function mapProxySubscriptionRefresh(raw: ApiProxyRefreshJob): ProxySubscriptionRefresh {
  return { subscriptionId: raw.subscription_id, poolId: raw.pool_id, startedAt: raw.started_at, phase: raw.phase, bytesDone: raw.bytes_done, bytesTotal: raw.bytes_total, result: raw.result ?? null, error: raw.error ?? '' }
}

// A gateway older than the refresh job answers the refresh request with the
// refreshed subscription itself; it is reported as a job that already ended.
export function mapProxySubscriptionRefreshAnswer(raw: ApiProxyRefreshJob | ApiProxySubscription): ProxySubscriptionRefresh {
  if ('phase' in raw) return mapProxySubscriptionRefresh(raw)
  return { subscriptionId: raw.id, poolId: raw.pool_id, startedAt: null, phase: 'done', bytesDone: 0, bytesTotal: 0, result: raw, error: '' }
}

// A refresh is still running until its nodes were merged, a failure was recorded, or it was cancelled.
export const proxySubscriptionRefreshRunning = (job: ProxySubscriptionRefresh) => job.phase === 'downloading' || job.phase === 'parsing' || job.phase === 'merging'

export function createProxySubscriptionLoader(
  read: (path: string) => Promise<ApiProxySubscription[]>,
  apply: (poolId: number, rows: ProxySubscription[]) => void,
) {
  // Full pool reads and failed-job snapshots compete for the same rows.
  const latest = new Map<number, number>()
  const load = async (poolId: number) => {
    const sequence = (latest.get(poolId) ?? 0) + 1
    latest.set(poolId, sequence)
    try {
      const rows = await read(`/api/v1/proxy-pools/${poolId}/subscriptions`)
      if (latest.get(poolId) === sequence) apply(poolId, rows.map(mapProxySubscription))
    } catch (cause) {
      if (latest.get(poolId) === sequence) throw cause
    }
  }
  return {
    load,
    reportFailure(job: ProxySubscriptionRefresh, report: (error: string) => void) {
      // The gateway updated the row. Never delay retry or replace the job error
      // with an error from this best-effort read.
      if (job.phase === 'failed') void load(job.poolId).catch(() => {})
      report(job.error)
    },
  }
}

// What the subscription row shows while a refresh runs: the phase, with the
// download percentage once the feed announced its size.
export function proxySubscriptionRefreshProgress(job: ProxySubscriptionRefresh): { key: TranslationKey; percent?: number } {
  if (job.phase === 'downloading') {
    const percent = job.bytesTotal > 0 ? Math.floor((job.bytesDone / job.bytesTotal) * 100) : null
    return percent === null ? { key: 'proxySubscriptionDownloading' } : { key: 'proxySubscriptionDownloadingPercent', percent }
  }
  if (job.phase === 'parsing') return { key: 'proxySubscriptionParsing' }
  return { key: 'proxySubscriptionMerging' }
}

export function proxyPoolDraftFrom(pool: ProxyPool): ProxyPoolDraft {
  return { name: pool.name, failThreshold: String(pool.failThreshold), cooldownSeconds: String(pool.cooldownSeconds) }
}

export function proxyEntryDraftFrom(entry: ProxyEntry): ProxyEntryDraft {
  return { scheme: entry.scheme, host: entry.host, port: String(entry.port), username: entry.username, secret: '', enabled: entry.enabled }
}

export function proxySubscriptionDraftFrom(subscription: ProxySubscription): ProxySubscriptionDraft {
  return { url: '', format: subscription.format, refreshSeconds: String(subscription.refreshSeconds), enabled: subscription.enabled }
}

// The proxy address shown in the UI never includes the password. Tunnel
// entries route through their local sing-box SOCKS inlet, so that is the
// address that actually carries traffic.
export function proxyAddress(entry: Pick<ProxyEntry, 'scheme' | 'host' | 'port' | 'username' | 'isTunnel' | 'localPort'>): string {
  if (entry.isTunnel && entry.localPort) return `socks5h://127.0.0.1:${entry.localPort}`
  const auth = entry.username ? `${entry.username}@` : ''
  return `${entry.scheme}://${auth}${entry.host}:${entry.port}`
}

// A pool entry is cooling down when its cooldown_until is in the future.
export function proxyCoolingDown(health: ProxyHealth | undefined, now: number): boolean {
  if (!health?.cooldownUntil) return false
  const until = Date.parse(health.cooldownUntil)
  return Number.isFinite(until) && until > now
}