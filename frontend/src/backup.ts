import { ApiError } from './api.ts'
import type { TranslationKey } from './i18n'

// Backup and remote-replication state lives outside the workspace snapshot:
// the recovery phrase and every destination secret are never echoed by the
// gateway.

export type BackupIssue =
  | 'backupTimeInvalid'
  | 'backupRetentionInvalid'
  | 'backupCapInvalid'
  | 'backupRecoveryTooShort'
  | 'backupRecoveryMismatch'
  | 'backupRemoteNameInvalid'
  | 'backupRemoteInvalid'
  | 'backupRemoteWebdavInvalid'
  | 'backupRemoteSftpInvalid'
  | 'backupRemoteLocalInvalid'

export type BackupConfig = {
  enabled: boolean
  daily_time: string
  include_bodies: boolean
  keep_daily: number
  keep_weekly: number
  keep_monthly: number
  max_bytes: number
}

export type BackupRecord = {
  id: string
  created_at: string
  bytes: number
  sha256: string
  include_bodies: boolean
  verified: boolean
  /** One word for every destination: `uploaded` when all took the copy,
   *  `partial` when only some did, `failed` when none did. */
  remote: 'not_configured' | 'pending' | 'uploaded' | 'partial' | 'failed' | string
  /** What became of the copy on each destination that was enabled when the
   *  backup ran, in the gateway's file order. */
  remotes: RemoteResult[]
  error: string
  /** Why the remote-copy outcome shown is the gateway process's own and not
   *  the record on disk: the record could not be written (`undefined` when
   *  it could). After a restart the record shows the copies as interrupted. */
  unsaved?: string
  /** The newest archive check (verify or restore-check) the gateway process
   *  ran for this record, running or ended; `null` when it ran none. */
  check: BackupCheck | null
}

export type BackupCheck = {
  started_at: string
  kind: 'verify' | 'restore-check' | string
  /** `downloading`, `decrypting` and `checking` while it runs; `done`,
   *  `failed` or `cancelled` once it has ended. */
  phase: 'downloading' | 'decrypting' | 'checking' | 'done' | 'failed' | 'cancelled' | string
  /** Archive bytes decrypted so far and the archive's size; both `0`
   *  outside `decrypting`. */
  bytes_done: number
  bytes_total: number
  /** The updated record (`verify`) or the restore check's answer
   *  (`restore-check`), once the check ended well. */
  result: Record<string, unknown> | null
  /** Why the check ended without a result, the gateway's sentence. */
  error: string
}

/** A check the console started and has not yet seen end. */
export type WatchedCheck = { id: string; started_at: string }

/** A manual backup the gateway process ran, running or ended. Its local
 *  stage — database snapshot, encrypted archive and the record — runs off
 *  the create request; the console follows the job through the status
 *  listing. */
export type BackupCreation = {
  started_at: string
  /** `snapshotting` and `archiving` while it runs; `done` or `failed` once
   *  it has ended. */
  phase: 'snapshotting' | 'archiving' | 'done' | 'failed' | string
  /** The record the backup wrote, once it ended well. */
  record_id: string
  /** Why no archive exists, once it ended without one. */
  error: string
}

export type BackupSchedule = { last_success_date: string; last_attempt_date: string; attempts: number; last_error: string }
export type BackupRemoteKind = 's3' | 'webdav' | 'sftp' | 'local'
export type BackupRemoteTarget =
  | { kind: 's3'; endpoint: string; bucket: string; region: string; prefix: string }
  | { kind: 'webdav'; url: string }
  | { kind: 'sftp'; host: string; port: number; path: string; auth: 'password' | 'key'; hostKey: string }
  | { kind: 'local'; directory: string }
export type BackupRemote = { id: string; name: string; enabled: boolean; target: BackupRemoteTarget }
export type RemoteResult = {
  id: string
  name: string
  remote: string
  attempts: number
  code: string
  error: string
  /** Bytes of the archive the gateway has read for this destination's
   *  current upload attempt; 0 when it is not uploading right now. */
  sent_bytes: number
}
export type BackupStatus = {
  configured: boolean
  config: BackupConfig
  schedule: BackupSchedule
  remotes: BackupRemote[]
  backups: BackupRecord[]
  /** The manual backups the gateway process ran, oldest first: the one
   *  running, if any, and the newest few that ended. */
  creations: BackupCreation[]
}

export type BackupScheduleDraft = {
  enabled: boolean
  dailyTime: string
  includeBodies: boolean
  keepDaily: string
  keepWeekly: string
  keepMonthly: string
  capGiB: string
  originalMaxBytes: number
  capEdited: boolean
}

/** A destination being edited. Credentials and usernames stay empty on an
 *  edit because the gateway never echoes them; an empty value keeps the stored
 *  one. */
export type RemoteDraft =
  | { kind: 's3'; name: string; enabled: boolean; endpoint: string; bucket: string; region: string; prefix: string; accessKey: string; secretKey: string }
  | { kind: 'webdav'; name: string; enabled: boolean; url: string; username: string; password: string }
  | { kind: 'sftp'; name: string; enabled: boolean; host: string; port: string; path: string; auth: 'password' | 'key'; username: string; password: string; privateKey: string; hostKey: string }
  | { kind: 'local'; name: string; enabled: boolean; directory: string }

export const backupPath = () => '/api/v1/backups'
export const backupDownloadPath = (id: string) => `${backupPath()}/${encodeURIComponent(id)}/download`
export const backupActionPath = (id: string, action: 'verify' | 'restore-check') => `${backupPath()}/${encodeURIComponent(id)}/${action}`
export const backupRemotePath = (id?: string) => `${backupPath()}/remotes${id ? `/${encodeURIComponent(id)}` : ''}`

const GIB = 1024 * 1024 * 1024

// Every wire field is read through one object guard: an unparseable or missing
// object yields the caller's default instead of a fabricated shape.
function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function record(value: unknown, key: string, fallback: number): number {
  const field = fields(value)[key]
  return typeof field === 'number' && Number.isFinite(field) ? field : fallback
}
function text(value: unknown, key: string): string {
  const field = fields(value)[key]
  return typeof field === 'string' ? field : ''
}
function flag(value: unknown, key: string, fallback = false): boolean {
  const field = fields(value)[key]
  return typeof field === 'boolean' ? field : fallback
}

export function parseBackupConfig(raw: unknown): BackupConfig {
  return {
    enabled: flag(raw, 'enabled'),
    daily_time: text(raw, 'daily_time') || '02:00',
    include_bodies: flag(raw, 'include_bodies', true),
    keep_daily: record(raw, 'keep_daily', 7),
    keep_weekly: record(raw, 'keep_weekly', 4),
    keep_monthly: record(raw, 'keep_monthly', 12),
    max_bytes: record(raw, 'max_bytes', 10 * GIB),
  }
}

export function parseBackupRecord(raw: unknown): BackupRecord | null {
  const id = text(raw, 'id')
  if (!id) return null
  return {
    id,
    created_at: text(raw, 'created_at'),
    bytes: record(raw, 'bytes', 0),
    sha256: text(raw, 'sha256'),
    include_bodies: flag(raw, 'include_bodies'),
    verified: flag(raw, 'verified'),
    remote: text(raw, 'remote') || 'not_configured',
    remotes: parseRemoteResults(fields(raw).remotes),
    error: text(raw, 'error'),
    unsaved: text(raw, 'unsaved') || undefined,
    check: parseBackupCheck(fields(raw).check),
  }
}

function parseBackupCreation(raw: unknown): BackupCreation | null {
  const started_at = text(raw, 'started_at')
  if (!started_at) return null
  return {
    started_at,
    phase: text(raw, 'phase'),
    record_id: text(raw, 'record_id'),
    error: text(raw, 'error'),
  }
}

// An entry without a start is skipped rather than shown as something it is not.
function parseBackupCreations(raw: unknown): BackupCreation[] {
  const creations: BackupCreation[] = []
  if (!Array.isArray(raw)) return creations
  for (const item of raw) {
    const parsed = parseBackupCreation(item)
    if (parsed) creations.push(parsed)
  }
  return creations
}

function parseBackupCheck(raw: unknown): BackupCheck | null {
  const started_at = text(raw, 'started_at')
  if (!started_at) return null
  return {
    started_at,
    kind: text(raw, 'kind'),
    phase: text(raw, 'phase'),
    bytes_done: record(raw, 'bytes_done', 0),
    bytes_total: record(raw, 'bytes_total', 0),
    result: objectField(raw, 'result'),
    error: text(raw, 'error'),
  }
}

function objectField(value: unknown, key: string): Record<string, unknown> | null {
  const field = fields(value)[key]
  return field !== null && typeof field === 'object' && !Array.isArray(field) ? (field as Record<string, unknown>) : null
}

function parseRemoteResults(raw: unknown): RemoteResult[] {
  const results: RemoteResult[] = []
  if (!Array.isArray(raw)) return results
  for (const item of raw) {
    const id = text(item, 'id')
    if (!id) continue
    results.push({
      id,
      name: text(item, 'name'),
      remote: text(item, 'remote'),
      attempts: record(item, 'attempts', 0),
      code: text(item, 'code'),
      error: text(item, 'error'),
      sent_bytes: record(item, 'sent_bytes', 0),
    })
  }
  return results
}

// One destination as the gateway lists it. An entry of an unknown kind or
// without an identity is skipped rather than shown as something it is not.
function parseRemote(raw: unknown): BackupRemote | null {
  const id = text(raw, 'id')
  const name = text(raw, 'name')
  if (!id || !name) return null
  const target = fields(fields(raw).target)
  const enabled = flag(raw, 'enabled')
  switch (text(target, 'kind')) {
    case 's3':
      return { id, name, enabled, target: { kind: 's3', endpoint: text(target, 'endpoint'), bucket: text(target, 'bucket'), region: text(target, 'region'), prefix: text(target, 'prefix') } }
    case 'webdav':
      return { id, name, enabled, target: { kind: 'webdav', url: text(target, 'url') } }
    case 'sftp':
      return {
        id,
        name,
        enabled,
        target: {
          kind: 'sftp',
          host: text(target, 'host'),
          port: record(target, 'port', 22),
          path: text(target, 'path'),
          auth: text(target, 'auth') === 'key' ? 'key' : 'password',
          hostKey: text(target, 'host_key'),
        },
      }
    case 'local':
      return { id, name, enabled, target: { kind: 'local', directory: text(target, 'directory') } }
    default:
      return null
  }
}

export function parseBackupStatus(raw: unknown): BackupStatus {
  const schedule = fields(fields(raw).schedule)
  const listed = fields(raw).backups
  const backups: BackupRecord[] = []
  if (Array.isArray(listed)) {
    for (const item of listed) {
      const parsed = parseBackupRecord(item)
      if (parsed) backups.push(parsed)
    }
  }
  backups.sort((a, b) => b.created_at.localeCompare(a.created_at))
  const remotes: BackupRemote[] = []
  const destinations = fields(raw).remotes
  if (Array.isArray(destinations)) {
    for (const item of destinations) {
      const parsed = parseRemote(item)
      if (parsed) remotes.push(parsed)
    }
  }
  return {
    configured: flag(raw, 'configured'),
    config: parseBackupConfig(fields(raw).config),
    schedule: {
      last_success_date: text(schedule, 'last_success_date'),
      last_attempt_date: text(schedule, 'last_attempt_date'),
      attempts: record(schedule, 'attempts', 0),
      last_error: text(schedule, 'last_error'),
    },
    remotes,
    backups,
    creations: parseBackupCreations(fields(raw).creations),
  }
}

export function scheduleDraft(config: BackupConfig, current: BackupScheduleDraft | null = null): BackupScheduleDraft {
  return current ?? {
    enabled: config.enabled,
    dailyTime: config.daily_time,
    includeBodies: config.include_bodies,
    keepDaily: String(config.keep_daily),
    keepWeekly: String(config.keep_weekly),
    keepMonthly: String(config.keep_monthly),
    capGiB: String(Math.max(1, Math.round(config.max_bytes / GIB))),
    originalMaxBytes: config.max_bytes,
    capEdited: false,
  }
}

// `null` for anything but a whole number: a blank or negative field must be
// reported here, never sent as a value the gateway can only reject.
const wholeNumber = (value: string) => /^\d+$/.test(value.trim()) ? Number(value.trim()) : null

export function backupConfigRequest(
  draft: BackupScheduleDraft,
): { request: BackupConfig } | { issue: BackupIssue } {
  const time = draft.dailyTime.trim()
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { issue: 'backupTimeInvalid' }
  const keepDaily = wholeNumber(draft.keepDaily)
  const keepWeekly = wholeNumber(draft.keepWeekly)
  const keepMonthly = wholeNumber(draft.keepMonthly)
  if (
    keepDaily === null || keepDaily > 366 ||
    keepWeekly === null || keepWeekly > 104 ||
    keepMonthly === null || keepMonthly > 120
  ) {
    return { issue: 'backupRetentionInvalid' }
  }
  // The whole-GiB field can only approximate an existing byte limit.
  let maxBytes = draft.originalMaxBytes
  if (draft.capEdited) {
    const capGiB = wholeNumber(draft.capGiB)
    if (capGiB === null || capGiB < 1 || capGiB > 1024) return { issue: 'backupCapInvalid' }
    maxBytes = capGiB * GIB
  }
  return {
    request: {
      enabled: draft.enabled,
      daily_time: time,
      include_bodies: draft.includeBodies,
      keep_daily: keepDaily,
      keep_weekly: keepWeekly,
      keep_monthly: keepMonthly,
      max_bytes: maxBytes,
    },
  }
}

// The only hosts a plain-HTTP destination may point at.
const loopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

/** A fresh destination of `kind`, or the editable fields of `remote` when it
 *  is given; credentials and usernames are never echoed, so they start empty. */
export function remoteDraft(remote: BackupRemote | null, kind: BackupRemoteKind): RemoteDraft {
  const name = remote?.name ?? ''
  const enabled = remote?.enabled ?? true
  const target = remote?.target
  switch (kind) {
    case 's3':
      return {
        kind,
        name,
        enabled,
        endpoint: target?.kind === 's3' ? target.endpoint : '',
        bucket: target?.kind === 's3' ? target.bucket : '',
        region: target?.kind === 's3' ? target.region : '',
        prefix: target?.kind === 's3' ? target.prefix : '',
        accessKey: '',
        secretKey: '',
      }
    case 'webdav':
      return { kind, name, enabled, url: target?.kind === 'webdav' ? target.url : '', username: '', password: '' }
    case 'sftp':
      return {
        kind,
        name,
        enabled,
        host: target?.kind === 'sftp' ? target.host : '',
        port: target?.kind === 'sftp' ? String(target.port) : '22',
        path: target?.kind === 'sftp' ? target.path : '',
        auth: target?.kind === 'sftp' ? target.auth : 'password',
        username: '',
        password: '',
        privateKey: '',
        hostKey: target?.kind === 'sftp' ? target.hostKey : '',
      }
    case 'local':
      return { kind, name, enabled, directory: target?.kind === 'local' ? target.directory : '' }
  }
}

// The gateway never echoes credentials or usernames. On edit, only an empty
// password keeps the stored value. Whitespace is part of the password.
export function validateRemoteDraft(draft: RemoteDraft, stored: BackupRemote | null): BackupIssue | null {
  const name = draft.name.trim()
  if (!name || [...name].length > 64) return 'backupRemoteNameInvalid'
  const required = stored === null
  switch (draft.kind) {
    case 's3': {
      let origin: URL | null = null
      try {
        origin = draft.endpoint.trim() ? new URL(draft.endpoint.trim()) : null
      } catch {
        origin = null
      }
      if (
        !origin ||
        !(origin.protocol === 'https:' || (origin.protocol === 'http:' && loopback(origin.hostname))) ||
        !(origin.pathname === '/' || origin.pathname === '') ||
        origin.username ||
        origin.password ||
        origin.search ||
        origin.hash
      ) {
        return 'backupRemoteInvalid'
      }
      if (
        !draft.bucket.trim() ||
        !draft.region.trim() ||
        (!draft.accessKey.trim() && required) ||
        (!draft.secretKey.trim() && required) ||
        draft.prefix.split('/').some((part) => part === '..' || part === '.')
      ) {
        return 'backupRemoteInvalid'
      }
      return null
    }
    case 'webdav': {
      let directory: URL | null = null
      try {
        directory = draft.url.trim() ? new URL(draft.url.trim()) : null
      } catch {
        directory = null
      }
      if (
        !directory ||
        !(directory.protocol === 'https:' || (directory.protocol === 'http:' && loopback(directory.hostname))) ||
        directory.username ||
        directory.password ||
        directory.search ||
        directory.hash ||
        draft.url.trim().length > 2048
      ) {
        return 'backupRemoteWebdavInvalid'
      }
      if ((required && !draft.username.trim()) || (required && !draft.password)) return 'backupRemoteWebdavInvalid'
      return null
    }
    case 'sftp': {
      const previous = stored?.target.kind === 'sftp' ? stored.target : null
      const credentialRequired = required || (previous !== null && previous.auth !== draft.auth)
      const port = draft.port.trim()
      const path = draft.path.trim().replace(/\/+$/, '')
      const parts = path.split('/')
      const invalid =
        !draft.host.trim() ||
        /[\s/\\@#?]/.test(draft.host.trim()) ||
        (port !== '' && !/^\d+$/.test(port)) ||
        (port !== '' && (Number(port) < 1 || Number(port) > 65535)) ||
        !path ||
        parts.some((part, index) => (part === '' ? !(index === 0 && path.startsWith('/')) : part === '.' || part === '..')) ||
        !/^SHA256:[A-Za-z0-9+/]{43}$/.test(draft.hostKey.trim()) ||
        (required && !draft.username.trim()) ||
        (credentialRequired && draft.auth === 'password' && !draft.password) ||
        (credentialRequired && draft.auth === 'key' && !draft.privateKey.trim())
      return invalid ? 'backupRemoteSftpInvalid' : null
    }
    case 'local':
      return draft.directory.trim() ? null : 'backupRemoteLocalInvalid'
  }
}

export function remoteRequest(draft: RemoteDraft) {
  const name = draft.name.trim()
  const enabled = draft.enabled
  switch (draft.kind) {
    case 's3':
      return {
        name,
        enabled,
        target: {
          kind: 's3',
          endpoint: draft.endpoint.trim(),
          bucket: draft.bucket.trim(),
          region: draft.region.trim(),
          access_key: draft.accessKey.trim(),
          // The gateway treats an empty credential as "keep the stored one".
          secret_key: draft.secretKey.trim(),
          prefix: draft.prefix.trim(),
        },
      }
    case 'webdav':
      return {
        name,
        enabled,
        target: { kind: 'webdav', url: draft.url.trim(), username: draft.username.trim(), password: draft.password },
      }
    case 'sftp': {
      const port = draft.port.trim()
      return {
        name,
        enabled,
        target: {
          kind: 'sftp',
          host: draft.host.trim(),
          // An empty port field leaves the gateway's default (22).
          ...(port ? { port: Number(port) } : {}),
          path: draft.path.trim(),
          auth: draft.auth,
          host_key: draft.hostKey.trim(),
          username: draft.username.trim(),
          password: draft.auth === 'password' ? draft.password : '',
          private_key: draft.auth === 'key' ? draft.privateKey.trim() : '',
        },
      }
    }
    case 'local':
      return { name, enabled, target: { kind: 'local', directory: draft.directory.trim() } }
  }
}

export const remoteStateKeys: Record<string, TranslationKey> = {
  not_configured: 'backupRemoteLocal',
  pending: 'backupRemotePending',
  uploaded: 'backupRemoteUploaded',
  partial: 'backupRemotePartial',
  failed: 'backupRemoteFailed',
}

/** One word for a record across all of its destinations. */
export function remoteSummaryKey(record: BackupRecord): TranslationKey {
  return remoteStateKeys[record.remote] ?? 'backupRemoteLocal'
}

/** The console's wording for one destination failure; `''` when the code is
 *  not one the console knows, in which case the gateway's sentence is shown. */
export function remoteErrorKey(code: string): TranslationKey | '' {
  switch (code) {
    case 'host_key_mismatch': return 'backupRemoteErrorHostKeyMismatch'
    case 'auth_failed': return 'backupRemoteErrorAuthFailed'
    case 'forbidden': return 'backupRemoteErrorForbidden'
    case 'not_found': return 'backupRemoteErrorNotFound'
    case 'http_status': return 'backupRemoteErrorHttpStatus'
    case 'unreachable': return 'backupRemoteErrorUnreachable'
    case 'timeout': return 'backupRemoteErrorTimeout'
    case 'remote_error': return 'backupRemoteErrorRemoteError'
    case 'local_unavailable': return 'backupRemoteErrorLocalUnavailable'
    case 'interrupted': return 'backupRemoteErrorInterrupted'
    default: return ''
  }
}

/** Where a destination copies to, in one line. */
export function remoteTargetLabel(remote: BackupRemote): string {
  switch (remote.target.kind) {
    case 's3': return `${remote.target.bucket} · ${remote.target.endpoint}`
    case 'webdav': return remote.target.url
    case 'sftp': return `${remote.target.host}:${remote.target.port}${remote.target.path}`
    case 'local': return remote.target.directory
  }
}

/** The console's wording for a destination change the gateway refused; `null`
 *  when the reason is not one the console knows. */
export function remoteSaveErrorKey(code: string): TranslationKey | null {
  switch (code) {
    case 'name_invalid': return 'backupRemoteNameInvalid'
    case 's3_invalid': return 'backupRemoteInvalid'
    case 'webdav_invalid': return 'backupRemoteWebdavInvalid'
    case 'sftp_invalid': return 'backupRemoteSftpInvalid'
    case 'sftp_key_invalid': return 'backupRemotePrivateKeyInvalid'
    case 'sftp_auth_changed': return 'backupRemoteAuthChanged'
    case 'local_invalid': return 'backupRemoteLocalInvalid'
    case 'local_missing': return 'backupRemoteLocalMissing'
    case 'local_unwritable': return 'backupRemoteLocalUnwritable'
    case 'local_inside_backups': return 'backupRemoteLocalInsideBackups'
    case 'not_found': return 'backupRemoteGone'
    case 'host_key_unreadable': return 'backupRemoteHostKeyUnreadable'
    default: return null
  }
}

/** A failure notice in the operator's language when the gateway named a
 *  reason the console knows, otherwise the gateway's own sentence. */
export function errorNotice(
  cause: unknown,
  keyOf: (code: string) => TranslationKey | null,
  translate: (key: TranslationKey) => string,
): string {
  if (cause instanceof ApiError && cause.code && keyOf(cause.code)) return translate(keyOf(cause.code) as TranslationKey)
  return cause instanceof Error ? cause.message : String(cause)
}

/** The records whose remote copies are still running. */
export function pendingBackups(records: BackupRecord[]): BackupRecord[] {
  return records.filter((record) => record.remote === 'pending')
}

/** The records among `watched` that have left `pending` for a final state,
 *  whichever way that went. A watched record the list no longer carries is
 *  not reported. */
export function finishedUploads(watched: string[], records: BackupRecord[]): BackupRecord[] {
  const pending = new Set(pendingBackups(records).map((record) => record.id))
  return records.filter((record) => watched.includes(record.id) && !pending.has(record.id))
}

/** How far an upload has got, as a whole percent of the archive; 0 while
 *  the size or the count is unknown. */
export function uploadProgress(sent: number, bytes: number): number {
  if (!(bytes > 0) || !(sent > 0)) return 0
  return Math.min(100, Math.floor((sent / bytes) * 100))
}

/** Whether a record's check is still running. */
export function checkActive(check: BackupCheck | null): check is BackupCheck {
  return !!check && !['done', 'failed', 'cancelled'].includes(check.phase)
}

/** The records whose check is still running: their progress is what keeps
 *  the status polling alive. */
export function activeChecks(records: BackupRecord[]): BackupRecord[] {
  return records.filter((record) => checkActive(record.check))
}

/** The console's wording for one phase of a check. */
export function checkPhaseKey(phase: string): TranslationKey {
  switch (phase) {
    case 'decrypting': return 'backupCheckDecrypting'
    case 'checking': return 'backupCheckChecking'
    default: return 'backupCheckDownloading'
  }
}

/** Whether a creation is still in its local stage. */
export const createActive = (creating: BackupCreation | null) => !!creating && !['done', 'failed'].includes(creating.phase)

/** The creation still running, if any: at most one backup runs at a time. */
export function activeCreation(creations: BackupCreation[]): BackupCreation | null {
  return creations.find((creating) => createActive(creating)) ?? null
}

/** The console's wording for one phase of a backup being created. */
export function createPhaseKey(phase: string): TranslationKey {
  return phase === 'archiving' ? 'backupCreatingArchiving' : 'backupCreatingSnapshotting'
}

/** How the creation the console started (`startedAt`) stands in the listing:
 *  still running, no longer listed (the gateway restarted), ended without
 *  an archive, or ended with the record it wrote — `null` when the listing
 *  does not carry that record. A later creation, or one started elsewhere,
 *  is never taken for it. */
export function settledCreate(
  startedAt: string,
  status: BackupStatus,
): { state: 'running' } | { state: 'interrupted' } | { state: 'failed'; error: string } | { state: 'created'; record: BackupRecord | null } {
  const creating = status.creations.find((item) => item.started_at === startedAt)
  if (!creating) return { state: 'interrupted' }
  if (createActive(creating)) return { state: 'running' }
  if (creating.phase === 'failed' || !creating.record_id) return { state: 'failed', error: creating.error }
  return { state: 'created', record: status.backups.find((record) => record.id === creating.record_id) ?? null }
}

/** Among the checks the console started (`watched`), the ones the listing
 *  shows as ended, with the check that ended. A check is recognised by the
 *  `started_at` the gateway answered with, so an earlier check of the same
 *  record, or a later one started elsewhere, is never taken for it. A
 *  watched check whose record is gone from the listing is not reported. */
export function finishedChecks(
  watched: WatchedCheck[],
  records: BackupRecord[],
): { record: BackupRecord; check: BackupCheck }[] {
  const ended: { record: BackupRecord; check: BackupCheck }[] = []
  for (const { id, started_at } of watched) {
    const record = records.find((item) => item.id === id)
    const check = record?.check
    if (check && check.started_at === started_at && !checkActive(check)) ended.push({ record, check })
  }
  return ended
}

export function canDeleteBackup(record: BackupRecord, records: BackupRecord[]): boolean {
  const verified = records.filter((item) => item.verified)
  return !(record.verified && verified.length <= 2)
}

export function formatBackupSize(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** index
  return `${value.toLocaleString(locale, { maximumFractionDigits: index === 0 ? 0 : 1 })} ${units[index]}`
}

export function recoveryPhraseIssue(phrase: string, confirmation: string): BackupIssue | null {
  if (phrase.length < 12) return 'backupRecoveryTooShort'
  if (phrase !== confirmation) return 'backupRecoveryMismatch'
  return null
}
