import assert from 'node:assert/strict'
import { test } from 'node:test'

const { ApiError } = await import('./api.ts')
const {
  backupConfigRequest,
  canDeleteBackup,
  activeChecks,
  checkActive,
  checkPhaseKey,
  activeCreation,
  createActive,
  createPhaseKey,
  settledCreate,
  errorNotice,
  finishedChecks,
  finishedUploads,
  formatBackupSize,
  parseBackupStatus,
  parseBackupRecord,
  pendingBackups,
  recoveryPhraseIssue,
  uploadProgress,
  remoteDraft,
  remoteErrorKey,
  remoteRequest,
  remoteSaveErrorKey,
  remoteStateKeys,
  remoteSummaryKey,
  remoteTargetLabel,
  scheduleDraft,
  validateRemoteDraft,
} = await import('./backup.ts')

const draft = (overrides = {}) => ({
  enabled: true,
  dailyTime: '02:00',
  includeBodies: false,
  keepDaily: '7',
  keepWeekly: '4',
  keepMonthly: '12',
  capGiB: '10',
  originalMaxBytes: 10 * 1024 ** 3,
  capEdited: false,
  ...overrides,
})

const record = (overrides = {}) => ({
  id: '',
  created_at: '',
  bytes: 0,
  sha256: '',
  include_bodies: true,
  verified: true,
  remote: 'not_configured',
  remotes: [],
  error: '',
  ...overrides,
})

const fingerprint = `SHA256:${'A'.repeat(43)}`

const s3Remote = { id: 'a1', name: 'S3', enabled: true, target: { kind: 's3', endpoint: 'https://objects.example.com', bucket: 'sepia', region: 'us-east-1', prefix: 'backups' } }
const webdavRemote = { id: 'b2', name: 'NAS', enabled: false, target: { kind: 'webdav', url: 'https://cloud.example.com/dav/sepia' } }
const sftpRemote = { id: 'c3', name: 'Server', enabled: true, target: { kind: 'sftp', host: 'nas.example.com', port: 2222, path: '/srv/backups', auth: 'key', hostKey: fingerprint } }
const localRemote = { id: 'd4', name: 'USB', enabled: true, target: { kind: 'local', directory: '/mnt/usb/sepia' } }

const s3Draft = (overrides = {}) => ({ kind: 's3', name: 'S3', enabled: true, endpoint: 'https://objects.example.com', bucket: 'sepia', region: 'us-east-1', prefix: 'backups', accessKey: 'key', secretKey: 'secret', ...overrides })
const webdavDraft = (overrides = {}) => ({ kind: 'webdav', name: 'NAS', enabled: true, url: 'https://cloud.example.com/dav/sepia/', username: 'dav-user', password: 'dav-pass', ...overrides })
const sftpDraft = (overrides = {}) => ({ kind: 'sftp', name: 'Server', enabled: true, host: 'nas.example.com', port: '22', path: '/srv/backups', auth: 'password', username: 'backup', password: 'pw', privateKey: '', hostKey: fingerprint, ...overrides })
const localDraft = (overrides = {}) => ({ kind: 'local', name: 'USB', enabled: true, directory: '/mnt/usb/sepia', ...overrides })

test('schedule draft serializes to the gateway wire shape', () => {
  const parsed = parseBackupStatus({
    config: { enabled: true, daily_time: '03:30', include_bodies: true, keep_daily: 14, keep_weekly: 8, keep_monthly: 24, max_bytes: 5 * 1024 ** 3 },
  })
  assert.deepEqual(scheduleDraft(parsed.config), {
    enabled: true,
    dailyTime: '03:30',
    includeBodies: true,
    keepDaily: '14',
    keepWeekly: '8',
    keepMonthly: '24',
    capGiB: '5',
    originalMaxBytes: 5 * 1024 ** 3,
    capEdited: false,
  })
  assert.deepEqual(backupConfigRequest(draft({ dailyTime: ' 02:00 ' })), {
    request: { enabled: true, daily_time: '02:00', include_bodies: false, keep_daily: 7, keep_weekly: 4, keep_monthly: 12, max_bytes: 10 * 1024 ** 3 },
  })
})

<<<<<<< HEAD
for (const gib of [1.25, 0.5]) {
  test(`changing only the backup time preserves the exact ${gib} GiB cap`, () => {
    const { config } = parseBackupStatus({ config: { max_bytes: gib * 1024 ** 3 } })
    const schedule = scheduleDraft(config)
    assert.equal(schedule.capGiB, '1')
    assert.deepEqual(backupConfigRequest({ ...schedule, dailyTime: '03:15' }), {
      request: { ...config, daily_time: '03:15' },
    })
  })
}

test('editing the backup cap replaces the original bytes even when re-entering the displayed value', () => {
  const { config } = parseBackupStatus({ config: { max_bytes: 1.25 * 1024 ** 3 } })
  const schedule = scheduleDraft(config)
  for (const capGiB of ['2', '1']) {
    assert.deepEqual(backupConfigRequest({ ...schedule, capGiB, capEdited: true }), {
      request: { ...config, max_bytes: Number(capGiB) * 1024 ** 3 },
    })
  }
})

test('only the first successful backup status initializes the schedule draft', () => {
  const { config } = parseBackupStatus({ config: { daily_time: '03:30', keep_daily: 14 } })
  const initial = scheduleDraft(config, null)
  assert.equal(initial.dailyTime, '03:30')
  assert.equal(initial.keepDaily, '14')

  const edited = { ...initial, dailyTime: '04:15', keepDaily: '' }
  const refreshed = parseBackupStatus({ config: { daily_time: '02:00', keep_daily: 7 } })
  assert.equal(scheduleDraft(refreshed.config, edited), edited)
>>>>>>> pr/230
})

test('schedule draft rejects impossible time, retention and capacity', () => {
  assert.deepEqual(backupConfigRequest(draft({ dailyTime: '24:00' })), { issue: 'backupTimeInvalid' })
  assert.deepEqual(backupConfigRequest(draft({ dailyTime: '2:00' })), { issue: 'backupTimeInvalid' })
  assert.deepEqual(backupConfigRequest(draft({ keepDaily: '367' })), { issue: 'backupRetentionInvalid' })
  assert.deepEqual(backupConfigRequest(draft({ keepWeekly: '105' })), { issue: 'backupRetentionInvalid' })
  assert.deepEqual(backupConfigRequest(draft({ keepMonthly: '121' })), { issue: 'backupRetentionInvalid' })
  for (const capGiB of ['0', '1.5', '']) {
    assert.deepEqual(backupConfigRequest(draft({ capGiB, capEdited: true })), { issue: 'backupCapInvalid' })
  }
  // A blank, negative or non-numeric count is reported here, never sent as
  // a value the gateway can only reject.
  for (const field of ['keepDaily', 'keepWeekly', 'keepMonthly']) {
    for (const value of ['', ' ', '-1', 'abc']) {
      assert.deepEqual(
        backupConfigRequest(draft({ [field]: value })),
        { issue: 'backupRetentionInvalid' },
        `${field} = ${JSON.stringify(value)}`,
      )
    }
  }
})

test('status parsing tolerates missing fields and sorts newest first', () => {
  const empty = parseBackupStatus({})
  assert.equal(empty.configured, false)
  assert.equal(empty.config.daily_time, '02:00')
  assert.equal(empty.config.include_bodies, true)
  assert.deepEqual(empty.backups, [])
  assert.deepEqual(empty.remotes, [])
  assert.deepEqual(empty.schedule, { last_success_date: '', last_attempt_date: '', attempts: 0, last_error: '' })

  const parsed = parseBackupStatus({
    configured: true,
    config: 'not-an-object',
    schedule: { last_success_date: '2026-12-22', attempts: 3 },
    remotes: [
      { id: 'a1', name: 'S3', enabled: true, target: { kind: 's3', endpoint: 'https://objects.example.com', bucket: 'sepia', region: 'us-east-1', prefix: '' } },
      // A kind this console does not know is skipped, never guessed at.
      { id: 'z9', name: 'Future', enabled: true, target: { kind: 'tape', url: 'x' } },
      { name: 'no id', enabled: true, target: { kind: 'local', directory: '/tmp' } },
      'not a destination',
      { id: 'c3', name: 'Server', enabled: false, target: { kind: 'sftp', host: 'nas', path: '/srv', auth: 'key', host_key: fingerprint } },
      { id: 'd4', name: 'USB', enabled: true, target: { kind: 'local', directory: '/mnt/usb' } },
      { id: 'b2', name: 'NAS', enabled: true, target: { kind: 'webdav', url: 'https://cloud.example.com/dav' } },
    ],
    backups: [
      { id: 'older', created_at: '2026-12-21T02:00:00+00:00', bytes: 1, remote: 'uploaded', remotes: [{ name: 'no id' }, { id: 'r1', name: 'S3', remote: 'failed', attempts: 3, code: 'http_status', error: 'S3 returned HTTP 500' }] },
      { id: 'newer', created_at: '2026-12-22T02:00:00+00:00', bytes: 2, include_bodies: true, verified: true, remote: 'partial' },
      { created_at: 'no id' },
    ],
  })
  assert.deepEqual(parsed.backups.map((item) => item.id), ['newer', 'older'])
  assert.equal(parsed.backups[1].include_bodies, false)
  // An entry the gateway lists without a byte count is not uploading.
  assert.deepEqual(parsed.backups[1].remotes, [{ id: 'r1', name: 'S3', remote: 'failed', attempts: 3, code: 'http_status', error: 'S3 returned HTTP 500', sent_bytes: 0 }])
  assert.deepEqual(parsed.backups[0].remotes, [])
  assert.equal(parsed.schedule.last_success_date, '2026-12-22')
  assert.deepEqual(
    parsed.remotes.map((item) => item.id),
    ['a1', 'c3', 'd4', 'b2'],
  )
  assert.deepEqual(parsed.remotes[0].target, { kind: 's3', endpoint: 'https://objects.example.com', bucket: 'sepia', region: 'us-east-1', prefix: '' })
  // An SFTP destination without a port reads as the default one, and its
  // fingerprint is the saved host key.
  assert.deepEqual(parsed.remotes[1], { id: 'c3', name: 'Server', enabled: false, target: { kind: 'sftp', host: 'nas', port: 22, path: '/srv', auth: 'key', hostKey: fingerprint } })
  assert.deepEqual(parsed.remotes[2].target, { kind: 'local', directory: '/mnt/usb' })
  assert.deepEqual(parsed.remotes[3].target, { kind: 'webdav', url: 'https://cloud.example.com/dav' })
})

test('a record carries the gateway check as it ran, or none', () => {
  const check = {
    started_at: '2026-12-30T00:00:00+00:00',
    kind: 'restore-check',
    phase: 'decrypting',
    bytes_done: 1000,
    bytes_total: 4000,
    result: null,
    error: '',
  }
  const parsed = parseBackupRecord({ id: 'b1', check })
  assert.deepEqual(parsed.check, check)
  // A failed check keeps its reason and has no result.
  const failed = parseBackupRecord({ id: 'b1', check: { ...check, phase: 'failed', error: 'wrong recovery password', result: 'not an object' } })
  assert.equal(failed.check.error, 'wrong recovery password')
  assert.equal(failed.check.result, null)
  const done = parseBackupRecord({ id: 'b1', check: { ...check, phase: 'done', bytes_done: 0, bytes_total: 0, result: { verified: true } } })
  assert.deepEqual(done.check.result, { verified: true })
  // No check this process ran, or one without a start time, reads as none.
  assert.equal(parseBackupRecord({ id: 'b1' }).check, null)
  assert.equal(parseBackupRecord({ id: 'b1', check: { kind: 'verify', phase: 'done' } }).check, null)
})

test('a check is active until it ends, and only the one the console started is reported as finished', () => {
  const running = (id, started_at, phase) => record({ id, check: { started_at, kind: 'verify', phase, bytes_done: 0, bytes_total: 0, result: null, error: '' } })
  const b1 = running('b1', 't1', 'decrypting')
  const b2 = running('b2', 't2', 'checking')
  assert.equal(checkActive(b1.check), true)
  assert.equal(checkActive(null), false)
  for (const phase of ['downloading', 'decrypting', 'checking']) assert.equal(checkActive(running('b1', 't1', phase).check), true, phase)
  for (const phase of ['done', 'failed', 'cancelled']) assert.equal(checkActive(running('b1', 't1', phase).check), false, phase)

  const ended = record({ id: 'b1', check: { started_at: 't1', kind: 'verify', phase: 'done', bytes_done: 0, bytes_total: 0, result: { verified: true }, error: '' } })
  const records = [ended, b2, record({ id: 'b3' })]
  assert.deepEqual(activeChecks([b1, ...records]).map((item) => item.id), ['b1', 'b2'])
  assert.deepEqual(activeChecks(records).map((item) => item.id), ['b2'])

  const watched = [{ id: 'b1', started_at: 't1' }, { id: 'b2', started_at: 't2' }, { id: 'b3', started_at: 't3' }, { id: 'gone', started_at: 't4' }]
  const finished = finishedChecks(watched, records)
  // The record's check is the one started at t1; the t1 watch ended, the
  // b2 watch is still running, b3 and the missing record have no check.
  assert.deepEqual(finished.map(({ record, check }) => [record.id, check.phase, check.result]), [['b1', 'done', { verified: true }]])
  // A record whose newest check is a later one than the watch never settles it.
  assert.deepEqual(finishedChecks([{ id: 'b1', started_at: 't0' }], records), [])
  // A cancelled check is a finished one.
  const cancelled = [{ ...b1, check: { ...b1.check, phase: 'cancelled', error: 'backup check cancelled' } }]
  assert.deepEqual(finishedChecks(watched, cancelled).map(({ check }) => [check.phase, check.error]), [['cancelled', 'backup check cancelled']])
  assert.equal(checkPhaseKey('downloading'), 'backupCheckDownloading')
  assert.equal(checkPhaseKey('decrypting'), 'backupCheckDecrypting')
  assert.equal(checkPhaseKey('checking'), 'backupCheckChecking')
})

test('a destination draft starts empty for a new destination and prefills a saved one without its secrets', () => {
  assert.deepEqual(remoteDraft(null, 's3'), { kind: 's3', name: '', enabled: true, endpoint: '', bucket: '', region: '', prefix: '', accessKey: '', secretKey: '' })
  assert.deepEqual(remoteDraft(null, 'sftp'), { kind: 'sftp', name: '', enabled: true, host: '', port: '22', path: '', auth: 'password', username: '', password: '', privateKey: '', hostKey: '' })
  // The gateway never echoes credentials or usernames: an edit shows every
  // other field, and blank ones keep the stored values.
  assert.deepEqual(remoteDraft(webdavRemote, 'webdav'), { kind: 'webdav', name: 'NAS', enabled: false, url: 'https://cloud.example.com/dav/sepia', username: '', password: '' })
  assert.deepEqual(remoteDraft(sftpRemote, 'sftp'), {
    kind: 'sftp', name: 'Server', enabled: true, host: 'nas.example.com', port: '2222', path: '/srv/backups', auth: 'key', username: '', password: '', privateKey: '', hostKey: fingerprint,
  })
  assert.equal(remoteDraft(localRemote, 'local').directory, '/mnt/usb/sepia')
  assert.equal(remoteDraft(s3Remote, 's3').secretKey, '')
})

test('an S3 destination requires an HTTPS origin and complete credentials', () => {
  assert.equal(validateRemoteDraft(s3Draft(), null), null)
  // A saved destination keeps a stored credential when its field is blank; a
  // new one needs both.
  assert.equal(validateRemoteDraft(s3Draft({ secretKey: '' }), s3Remote), null)
  assert.equal(validateRemoteDraft(s3Draft({ accessKey: '' }), s3Remote), null)
  assert.equal(validateRemoteDraft(s3Draft({ secretKey: '' }), null), 'backupRemoteInvalid')
  assert.equal(validateRemoteDraft(s3Draft({ accessKey: '' }), null), 'backupRemoteInvalid')
  // Loopback HTTP is the only plain-HTTP exception.
  assert.equal(validateRemoteDraft(s3Draft({ endpoint: 'http://127.0.0.1:9000' }), null), null)
  assert.equal(validateRemoteDraft(s3Draft({ endpoint: 'http://objects.example.com' }), null), 'backupRemoteInvalid')
  assert.equal(validateRemoteDraft(s3Draft({ endpoint: 'https://user:pw@objects.example.com' }), null), 'backupRemoteInvalid')
  assert.equal(validateRemoteDraft(s3Draft({ endpoint: 'https://objects.example.com/path' }), null), 'backupRemoteInvalid')
  assert.equal(validateRemoteDraft(s3Draft({ endpoint: 'not a url' }), null), 'backupRemoteInvalid')
  assert.equal(validateRemoteDraft(s3Draft({ prefix: 'a/../b' }), null), 'backupRemoteInvalid')
})

test('every destination needs a name of at most 64 characters', () => {
  assert.equal(validateRemoteDraft(s3Draft({ name: '  ' }), null), 'backupRemoteNameInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ name: 'x'.repeat(65) }), null), 'backupRemoteNameInvalid')
  // The name is counted in characters, not in UTF-16 units.
  assert.equal(validateRemoteDraft(localDraft({ name: '备'.repeat(64) }), null), null)
  assert.equal(validateRemoteDraft(localDraft({ name: ' 备份 ' }), null), null)
})

test('a WebDAV destination requires an HTTPS directory URL and credentials', () => {
  assert.equal(validateRemoteDraft(webdavDraft(), null), null)
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'http://localhost:8080/dav' }), null), null)
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'http://cloud.example.com/dav' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'https://user:pw@cloud.example.com/dav' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'https://cloud.example.com/dav?x=1' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'not a url' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ url: 'https://cloud.example.com/' + 'a'.repeat(2048) }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ username: '' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ password: '' }), null), 'backupRemoteWebdavInvalid')
  assert.equal(validateRemoteDraft(webdavDraft({ username: '', password: '' }), webdavRemote), null)
})

test('an SFTP destination requires a host, a clean path, the host key and a way to authenticate', () => {
  assert.equal(validateRemoteDraft(sftpDraft(), null), null)
  assert.equal(validateRemoteDraft(sftpDraft({ port: '' }), null), null)
  assert.equal(validateRemoteDraft(sftpDraft({ path: 'srv/backups/', auth: 'key', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----' }), null), null)
  for (const bad of [
    { host: '' }, { host: 'a b' }, { host: 'user@nas' }, { host: 'nas/path' },
    { port: '0' }, { port: '70000' }, { port: 'abc' },
    { path: '' }, { path: '/srv/../etc' }, { path: '/srv/./x' }, { path: 'a//b' },
    { hostKey: '' }, { hostKey: 'MD5:abc' }, { hostKey: `${fingerprint}=` },
    { username: '' }, { password: '' },
  ]) {
    assert.equal(validateRemoteDraft(sftpDraft(bad), null), 'backupRemoteSftpInvalid', JSON.stringify(bad))
  }
  // A saved destination keeps its stored username and secret when blank…
  assert.equal(validateRemoteDraft(sftpDraft({ username: '', password: '' }), { ...sftpRemote, target: { ...sftpRemote.target, auth: 'password' } }), null)
  assert.equal(validateRemoteDraft(sftpDraft({ auth: 'key', privateKey: '' }), { ...sftpRemote, target: { ...sftpRemote.target, auth: 'key' } }), null)
  // …but switching the authentication method needs the new method's secret.
  assert.equal(validateRemoteDraft(sftpDraft({ username: '', password: '' }), sftpRemote), 'backupRemoteSftpInvalid')
  assert.equal(validateRemoteDraft(sftpDraft({ auth: 'key', privateKey: '' }), { ...sftpRemote, target: { ...sftpRemote.target, auth: 'password' } }), 'backupRemoteSftpInvalid')
  // Switching the method with the new secret entered is fine.
  assert.equal(validateRemoteDraft(sftpDraft({ username: '', auth: 'key', privateKey: 'KEY' }), { ...sftpRemote, target: { ...sftpRemote.target, auth: 'password' } }), null)
})

test('WebDAV and SFTP keep password whitespace on create and edit, reserving only the empty string for reuse', () => {
  const storedSftp = { ...sftpRemote, target: { ...sftpRemote.target, auth: 'password' } }
  for (const [makeDraft, stored] of [[webdavDraft, webdavRemote], [sftpDraft, storedSftp]]) {
    for (const password of [' padded ', 'part two', '   ']) {
      const draft = makeDraft({ password })
      assert.equal(validateRemoteDraft(draft, null), null)
      assert.equal(validateRemoteDraft(draft, stored), null)
      assert.ok(remoteRequest(draft).target.password === password)
    }
    const empty = makeDraft({ password: '' })
    assert.equal(validateRemoteDraft(empty, stored), null)
    assert.equal(remoteRequest(empty).target.password, '')
  }
})

test('switching SFTP from key to password accepts spaces but requires a nonempty value', () => {
  const draft = sftpDraft({ username: '', password: '   ' })
  assert.equal(validateRemoteDraft(draft, sftpRemote), null)
  assert.equal(remoteRequest(draft).target.password, draft.password)
  assert.equal(validateRemoteDraft({ ...draft, password: '' }, sftpRemote), 'backupRemoteSftpInvalid')
})

test('a local destination only needs a folder path; the gateway judges the folder itself', () => {
  assert.equal(validateRemoteDraft(localDraft(), null), null)
  assert.equal(validateRemoteDraft(localDraft({ directory: 'relative/path' }), null), null)
  assert.equal(validateRemoteDraft(localDraft({ directory: '  ' }), null), 'backupRemoteLocalInvalid')
})

test('a destination draft serializes to the gateway wire shape', () => {
  assert.deepEqual(remoteRequest(s3Draft({ accessKey: ' ', secretKey: '', name: ' S3 ' })), {
    name: 'S3',
    enabled: true,
    target: { kind: 's3', endpoint: 'https://objects.example.com', bucket: 'sepia', region: 'us-east-1', access_key: '', secret_key: '', prefix: 'backups' },
  })
  assert.deepEqual(remoteRequest(webdavDraft()), {
    name: 'NAS',
    enabled: true,
    target: { kind: 'webdav', url: 'https://cloud.example.com/dav/sepia/', username: 'dav-user', password: 'dav-pass' },
  })
  assert.deepEqual(remoteRequest(sftpDraft({ port: '' })), {
    name: 'Server',
    enabled: true,
    target: { kind: 'sftp', host: 'nas.example.com', path: '/srv/backups', auth: 'password', host_key: fingerprint, username: 'backup', password: 'pw', private_key: '' },
  })
  assert.deepEqual(remoteRequest(sftpDraft({ port: '2222', auth: 'key', privateKey: ' KEY ' })), {
    name: 'Server',
    enabled: true,
    target: { kind: 'sftp', host: 'nas.example.com', port: 2222, path: '/srv/backups', auth: 'key', host_key: fingerprint, username: 'backup', password: '', private_key: 'KEY' },
  })
  assert.deepEqual(remoteRequest(localDraft({ name: ' USB ', enabled: false })), {
    name: 'USB',
    enabled: false,
    target: { kind: 'local', directory: '/mnt/usb/sepia' },
  })
})

test('recovery phrase must be long enough and confirmed', () => {
  assert.equal(recoveryPhraseIssue('a-long-phrase', 'a-long-phrase'), null)
  assert.equal(recoveryPhraseIssue('short', 'short'), 'backupRecoveryTooShort')
  assert.equal(recoveryPhraseIssue('a-long-phrase', 'a-long-phrase2'), 'backupRecoveryMismatch')
})

test('deletion stops once only two verified backups remain', () => {
  const verified = (id) => record({ id })
  const records = [verified('a'), verified('b'), { ...verified('c'), verified: false }]
  assert.equal(canDeleteBackup(records[0], records), false)
  assert.equal(canDeleteBackup(records[1], records), false)
  assert.equal(canDeleteBackup(records[2], records), true)
  assert.equal(canDeleteBackup(verified('a'), [verified('a'), verified('b'), verified('c')]), true)
})

test('remote state and size labels follow the gateway record', () => {
  assert.equal(remoteSummaryKey(record({ remote: 'not_configured' })), 'backupRemoteLocal')
  assert.equal(remoteSummaryKey(record({ remote: 'pending' })), 'backupRemotePending')
  assert.equal(remoteSummaryKey(record({ remote: 'uploaded' })), 'backupRemoteUploaded')
  assert.equal(remoteSummaryKey(record({ remote: 'partial' })), 'backupRemotePartial')
  assert.equal(remoteSummaryKey(record({ remote: 'failed' })), 'backupRemoteFailed')
  assert.equal(remoteSummaryKey(record({ remote: 'something-else' })), 'backupRemoteLocal')
  // One destination of a record is described by the same words, and a
  // failure by a translatable code.
  assert.equal(remoteStateKeys.uploaded, 'backupRemoteUploaded')
  assert.equal(remoteErrorKey('host_key_mismatch'), 'backupRemoteErrorHostKeyMismatch')
  assert.equal(remoteErrorKey('auth_failed'), 'backupRemoteErrorAuthFailed')
  assert.equal(remoteErrorKey('forbidden'), 'backupRemoteErrorForbidden')
  assert.equal(remoteErrorKey('not_found'), 'backupRemoteErrorNotFound')
  assert.equal(remoteErrorKey('http_status'), 'backupRemoteErrorHttpStatus')
  assert.equal(remoteErrorKey('unreachable'), 'backupRemoteErrorUnreachable')
  assert.equal(remoteErrorKey('timeout'), 'backupRemoteErrorTimeout')
  assert.equal(remoteErrorKey('remote_error'), 'backupRemoteErrorRemoteError')
  assert.equal(remoteErrorKey('local_unavailable'), 'backupRemoteErrorLocalUnavailable')
  assert.equal(remoteErrorKey('interrupted'), 'backupRemoteErrorInterrupted')
  assert.equal(remoteErrorKey('something_else'), '')
  assert.equal(remoteTargetLabel(s3Remote), 'sepia · https://objects.example.com')
  assert.equal(remoteTargetLabel(webdavRemote), 'https://cloud.example.com/dav/sepia')
  assert.equal(remoteTargetLabel(sftpRemote), 'nas.example.com:2222/srv/backups')
  assert.equal(remoteTargetLabel(localRemote), '/mnt/usb/sepia')
  assert.equal(remoteSaveErrorKey('sftp_key_invalid'), 'backupRemotePrivateKeyInvalid')
  assert.equal(remoteSaveErrorKey('local_inside_backups'), 'backupRemoteLocalInsideBackups')
  assert.equal(remoteSaveErrorKey('not_found'), 'backupRemoteGone')
  assert.equal(remoteSaveErrorKey('host_key_unreadable'), 'backupRemoteHostKeyUnreadable')
  assert.equal(remoteSaveErrorKey('type_changed'), null)
  assert.equal(remoteSaveErrorKey(''), null)
  assert.equal(formatBackupSize(0, 'en-US'), '0 B')
  assert.equal(formatBackupSize(1024, 'en-US'), '1 KB')
  assert.equal(formatBackupSize(1536, 'en-US'), '1.5 KB')
  assert.equal(formatBackupSize(10 * 1024 ** 3 + 512 * 1024 ** 2, 'en-US'), '10.5 GB')
})

test('pending records and the ones that just finished are told apart', () => {
  const entry = (id, remote, sent_bytes = 0) => ({ id, name: id, remote, attempts: 1, code: '', error: '', sent_bytes })
  const uploading = record({ id: 'a', remote: 'pending', remotes: [entry('nas', 'uploaded'), entry('cloud', 'pending', 512)] })
  const partial = record({ id: 'b', remote: 'partial', remotes: [entry('nas', 'failed')] })
  const failed = record({ id: 'c', remote: 'failed' })
  const local = record({ id: 'd', remote: 'not_configured' })
  const records = [uploading, partial, failed, local]
  assert.deepEqual(pendingBackups(records).map((item) => item.id), ['a'])
  // Only watched records that left `pending` are reported, once each.
  assert.deepEqual(finishedUploads(['a', 'b', 'gone'], records).map((item) => item.id), ['b'])
  assert.deepEqual(finishedUploads(['a'], records), [])
  assert.deepEqual(finishedUploads(['b', 'c'], records).map((item) => item.id), ['b', 'c'])
  assert.deepEqual(finishedUploads([], records), [])
  // The gateway's live count is read off the listing, and absent counts
  // are zero rather than a missing field.
  const parsed = parseBackupStatus({
    backups: [
      { id: 'a', remote: 'pending', bytes: 1024, remotes: [{ id: 'nas', remote: 'pending', sent_bytes: 512 }, { id: 'cloud', remote: 'uploaded' }] },
    ],
  })
  assert.equal(parsed.backups[0].remotes[0].sent_bytes, 512)
  assert.equal(parsed.backups[0].remotes[1].sent_bytes, 0)
  assert.equal(uploadProgress(512, 1024), 50)
  assert.equal(uploadProgress(2048, 1024), 100)
  assert.equal(uploadProgress(0, 1024), 0)
  assert.equal(uploadProgress(512, 0), 0)
})

test('the listing carries the backups being created, their phases and their outcomes', () => {
  // No creation of this gateway process: nothing is being created.
  assert.deepEqual(parseBackupStatus({}).creations, [])
  assert.deepEqual(parseBackupStatus({ creations: null }).creations, [])
  assert.deepEqual(parseBackupStatus({ creations: [{ phase: 'done' }, null] }).creations, [])
  assert.equal(createActive(null), false)
  const running = { started_at: '2026-12-30T06:00:00Z', phase: 'snapshotting', record_id: null, error: null }
  const parsed = parseBackupStatus({ creations: [running] })
  assert.deepEqual(parsed.creations, [{ started_at: '2026-12-30T06:00:00Z', phase: 'snapshotting', record_id: '', error: '' }])
  assert.equal(createActive(parsed.creations[0]), true)
  assert.equal(createActive({ started_at: 'x', phase: 'archiving', record_id: '', error: '' }), true)
  assert.equal(createActive({ started_at: 'x', phase: 'done', record_id: 'a', error: '' }), false)
  assert.equal(createActive({ started_at: 'x', phase: 'failed', record_id: '', error: 'why' }), false)
  // At most one backup runs at a time: the running one is found among the ended ones.
  const ended = { started_at: '2026-12-30T05:00:00Z', phase: 'done', record_id: 'backup-0', error: null }
  assert.equal(activeCreation([ended, parsed.creations[0]]), parsed.creations[0])
  assert.equal(activeCreation([ended]), null)
  assert.equal(activeCreation([]), null)
  assert.equal(createPhaseKey('archiving'), 'backupCreatingArchiving')
  assert.equal(createPhaseKey('snapshotting'), 'backupCreatingSnapshotting')

  const record = { id: 'backup-1', created_at: '2026-12-30T06:00:01Z', remote: 'pending', remotes: [], error: '' }
  const listed = (creations, backups = [record]) => parseBackupStatus({ creations, backups })
  // The creation the console started is recognised by the start the gateway
  // answered with, among the other ones it listed; one the listing does not
  // carry (the gateway restarted) is never taken for it.
  const same = { started_at: '2026-12-30T06:00:00Z', phase: 'done', record_id: 'backup-1', error: null }
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([ended, same])), { state: 'created', record: parseBackupRecord(record) })
  assert.deepEqual(settledCreate('2026-12-30T05:59:00Z', listed([ended, same])), { state: 'interrupted' })
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([])), { state: 'interrupted' })
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([running])), { state: 'running' })
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([{ started_at: '2026-12-30T06:00:00Z', phase: 'failed', record_id: null, error: 'backup directory unavailable' }])), { state: 'failed', error: 'backup directory unavailable' })
  // A job that ended without naming a record is a failure as well.
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([{ started_at: '2026-12-30T06:00:00Z', phase: 'done', record_id: null, error: null }])), { state: 'failed', error: '' })
  // A record the listing no longer carries still counts as created.
  assert.deepEqual(settledCreate('2026-12-30T06:00:00Z', listed([same], [])), { state: 'created', record: null })
})

test('a failure notice is translated when the gateway named a known reason', () => {
  const translate = (key) => `t:${key}`
  assert.equal(errorNotice(new ApiError('local copy directory does not exist', 400, 'local_missing'), remoteSaveErrorKey, translate), 't:backupRemoteLocalMissing')
  assert.equal(errorNotice(new ApiError('remote copy destination not found', 400, 'not_found'), remoteSaveErrorKey, translate), 't:backupRemoteGone')
  // A reason the console does not know, an error without one and a plain
  // failure all keep the gateway's own sentence.
  assert.equal(errorNotice(new ApiError('something new', 400, 'brand_new_code'), remoteSaveErrorKey, translate), 'something new')
  assert.equal(errorNotice(new ApiError('remote copy settings too large', 400), remoteSaveErrorKey, translate), 'remote copy settings too large')
  assert.equal(errorNotice(new Error('network down'), remoteSaveErrorKey, translate), 'network down')
  assert.equal(errorNotice('a string', remoteSaveErrorKey, translate), 'a string')
})
