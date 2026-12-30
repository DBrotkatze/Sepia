import { useEffect, useRef, useState } from 'react'
import { Check, LoaderCircle, RotateCcw, Upload } from 'lucide-react'
import { api, ApiError } from '../api'
import {
  IMPORT_POLL_MS,
  RESTORE_TIMEOUT_MS,
  importPercent,
  importPhaseKey,
  importStatusPath,
  parseImportJob,
  parseRestoreState,
  restorePhaseKey,
  restorePollDelay,
  restoreStartPath,
  restoreStatusPath,
  uploadArchive,
  withBootstrapToken,
} from '../backup-restore'
import { useTranslation } from '../workspace'
import { Field, Modal } from './UI'

type Mode = 'import' | 'existing' | 'recovery'
type Step = 'form' | 'uploading' | 'restoring' | 'waiting' | 'failed'

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/**
 * Restores a backup and follows the gateway through its restart.
 *
 * `import` uploads an archive from another gateway first; `existing` restores
 * one already listed; `recovery` is the same upload on a gateway that has no
 * administrator yet, authorized by the bootstrap token instead of a session.
 */
export function BackupRestoreDialog({
  open,
  mode,
  backupId,
  token,
  onClose,
}: {
  open: boolean
  mode: Mode
  backupId?: string
  token?: string
  onClose: () => void
}) {
  const t = useTranslation()
  const [file, setFile] = useState<File | null>(null)
  const [phrase, setPhrase] = useState('')
  const [bootstrapToken, setBootstrapToken] = useState(token ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [step, setStep] = useState<Step>('form')
  // The form is kept across a failure so a wrong token or phrase can be fixed.
  const [progress, setProgress] = useState<[number, number]>([0, 1])
  const [statusMessage, setStatusMessage] = useState('')
  // The import job's decrypt progress: `undefined` while no import job is
  // followed, `null` while the archive's size is unknown.
  const [importProgress, setImportProgress] = useState<number | null | undefined>(undefined)
  const [failure, setFailure] = useState('')
  const controller = useRef<AbortController | null>(null)
  // A restore outlives the dialog's patience: the gateway keeps running it,
  // so the record stays reachable from the timeout message.
  const [restoreId, setRestoreId] = useState('')
  const [timedOut, setTimedOut] = useState(false)

  // A dialog instance is reused across opens; reset only when it opens.
  useEffect(() => {
    if (!open) return
    const current = new AbortController()
    controller.current = current
    setRestoreId('')
    setTimedOut(false)
    setFile(null)
    setPhrase('')
    setBootstrapToken(token ?? '')
    setConfirmed(false)
    setStep('form')
    setProgress([0, 1])
    setStatusMessage('')
    setImportProgress(undefined)
    setFailure('')
    // A reopened dialog must never revive a pending import from the previous open.
    return () => current.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const follow = async (id: string) => {
    const signal = controller.current?.signal
    if (!signal || signal.aborted) return
    const deadline = Date.now() + RESTORE_TIMEOUT_MS
    let phase = 'decrypting'
    while (Date.now() < deadline) {
      // The project targets ES2020's library, which has no `withResolvers`.
      await new Promise<void>((resume) => setTimeout(resume, restorePollDelay(phase)))
      if (signal.aborted) return
      let state
      try {
        state = parseRestoreState(await api<unknown>(restoreStatusPath(id), { cache: 'no-store', signal }))
      } catch {
        if (signal.aborted) return
        // The gateway is between processes while it restarts.
        continue
      }
      if (signal.aborted) return
      if (!state) continue
      phase = state.phase
      if (phase === 'failed') {
        setStep('failed')
        setFailure(state.message)
        return
      }
      if (phase === 'complete') {
        // The restarted gateway wrote this after loading the restored data.
        window.location.reload()
        return
      }
      if (phase === 'starting') {
        setStep('waiting')
      } else {
        setStatusMessage(
          phase === 'importing' && state.tables_total > 0
            ? t('backupRestoreImporting', { done: state.tables_done, total: state.tables_total })
            : t(restorePhaseKey(phase)),
        )
      }
    }
    setTimedOut(true)
    setStep('failed')
    setFailure(t('backupRestoreTimeout'))
  }

  const start = async () => {
    const signal = controller.current?.signal
    if (!signal || signal.aborted) return
    setFailure('')
    setTimedOut(false)
    if (mode !== 'existing') {
      if (!file) {
        setFailure(t('backupRestoreFileRequired'))
        return
      }
    }
    if (!confirmed) {
      setFailure(t('backupRestoreConfirmRequired'))
      return
    }
    if (!phrase.trim()) {
      setFailure(t('backupRestorePhraseRequired'))
      return
    }
    try {
      let id = ''
      if (mode === 'existing') {
        if (!backupId) return
        setStep('restoring')
        const started = await api<{ restore_id: string }>(restoreStartPath(backupId), {
          method: 'POST',
          body: JSON.stringify({ recovery_password: phrase, confirm: true }),
        })
        id = started.restore_id
      } else {
        const source = file as File
        setStep('uploading')
        setProgress([0, source.size])
        const uploadId = await uploadArchive(
          source,
          // Every import request names its caller. On a gateway without an
          // administrator that is the bootstrap token: a field of the JSON
          // requests, a header of the raw chunk bodies. With an administrator
          // the session cookie already does.
          (path, init) => {
            const token = bootstrapToken.trim()
            return api(path, mode === 'recovery' && token ? withBootstrapToken(init, token) : init)
          },
          (done, total) => setProgress([done, total]),
          signal,
        )
        if (signal.aborted) return
        setStep('restoring')
        const finished = await api<unknown>('/api/v1/backups/import/finish', {
          method: 'POST',
          body: JSON.stringify({ upload_id: uploadId, recovery_password: phrase, ...(mode === 'recovery' ? { token: bootstrapToken.trim() } : {}) }),
        })
        if (signal.aborted) return
        const first = parseImportJob(finished)
        if (first) {
          // The gateway decrypts and validates the archive as a job. It is
          // followed until the recovery restore started (its record takes
          // over) or the archive is registered for the import mode's restore.
          let job = first
          while (!job.restore_id && job.phase !== 'done' && job.phase !== 'failed') {
            const percent = importPercent(job)
            setImportProgress(percent)
            setStatusMessage(t(importPhaseKey(job), { percent: percent ?? 0 }))
            await new Promise((resume) => setTimeout(resume, IMPORT_POLL_MS))
            if (signal.aborted) return
            const next = parseImportJob(await api<unknown>(importStatusPath(job.import_id), { cache: 'no-store', signal }))
            if (signal.aborted) return
            if (next) job = next
          }
          if (job.phase === 'failed') throw new Error(job.error || t('backupRestoreFailedPhase'))
          if (mode === 'recovery') {
            id = job.restore_id ?? ''
          } else {
            const started = await api<{ restore_id: string }>(restoreStartPath(job.backup?.id ?? ''), {
              method: 'POST',
              body: JSON.stringify({ recovery_password: phrase, confirm: true }),
            })
            id = started.restore_id
          }
        } else {
          // An older gateway finished the import itself and, in recovery
          // mode, already started the restore.
          const answer = finished as { backup?: { id: string }; restore_id?: string }
          if (mode === 'recovery') {
            id = answer.restore_id ?? ''
          } else {
            const started = await api<{ restore_id: string }>(restoreStartPath(answer.backup?.id ?? ''), {
              method: 'POST',
              body: JSON.stringify({ recovery_password: phrase, confirm: true }),
            })
            id = started.restore_id
          }
        }
      }
      if (signal.aborted) return
      if (!id) throw new ApiError('gateway did not start the restore', 500)
      // From here on the restore record carries the progress.
      setImportProgress(undefined)
      setRestoreId(id)
      await follow(id)
    } catch (cause) {
      if (signal.aborted) return
      setStep('failed')
      setFailure(errorText(cause))
    }
  }

  const keepWaiting = async () => {
    setTimedOut(false)
    setFailure('')
    setStep('restoring')
    await follow(restoreId)
  }

  const busy = step !== 'form' && step !== 'failed'
  const title = mode === 'existing' ? t('backupRestoreTitle') : t('backupImportTitle')

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose()
      }}
      title={title}
      description={mode === 'recovery' ? t('backupRecoverIntro') : t('backupRestoreDescription')}
    >
      {step === 'form' && (
        <div className="backup-restore-form">
          {mode !== 'existing' && (
            <label className="backup-restore-file">
              <Upload size={16} />
              <span>{file ? file.name : t('backupRestoreFile')}</span>
              <input
                type="file"
                accept=".sepia"
                aria-label={t('backupRestoreFile')}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </label>
          )}
          {mode === 'recovery' && (
            <Field
              label={t('backupRestoreToken')}
              value={bootstrapToken}
              autoComplete="off"
              onChange={setBootstrapToken}
            />
          )}
          <Field
            label={t('backupRestorePhraseLabel')}
            value={phrase}
            type="password"
            autoComplete="off"
            onChange={setPhrase}
          />
          <label className="backup-restore-confirm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>{t('backupRestoreConfirmLabel')}</span>
          </label>
          {failure && <p className="setting-note database-error" role="alert">{failure}</p>}
          <div className="dialog-actions">
            <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
              {t('cancel')}
            </button>
            <button type="button" className="button danger-solid" onClick={() => void start()} disabled={busy}>
              <RotateCcw size={15} />
              {mode === 'existing' ? t('backupRestoreStart') : t('backupImportStart')}
            </button>
          </div>
        </div>
      )}
      {(step === 'uploading' || step === 'restoring' || step === 'waiting') && (
        <div className="backup-restore-progress" role="status" aria-live="polite">
          <LoaderCircle className="spin" size={22} />
          {step === 'uploading' && (
            <>
              <p>{t('backupRestoreUploading', { done: progress[0], total: progress[1] })}</p>
              <progress max={progress[1]} value={progress[0]} />
            </>
          )}
          {step === 'restoring' && (
            <>
              <p>{statusMessage || t('backupRestoreDecrypting')}</p>
              {importProgress !== undefined && <progress max={100} value={importProgress ?? undefined} />}
            </>
          )}
          {step === 'waiting' && (
            <>
              <Check size={22} />
              <p>{t('backupRestoreStarting')}</p>
              <p className="setting-note">{t('backupRestoreWaiting')}</p>
            </>
          )}
        </div>
      )}
      {step === 'failed' && (
        <div className="backup-restore-progress" role="alert">
          <p className="database-error">{t('backupRestoreFailed', { message: failure })}</p>
          <div className="dialog-actions">
            {timedOut && restoreId && (
              <button type="button" className="button primary" onClick={() => void keepWaiting()} disabled={busy}>
                {t('backupRestoreKeepWaiting')}
              </button>
            )}
            <button type="button" className="button secondary" onClick={() => setStep('form')} disabled={busy}>
              {t('backupRestoreBack')}
            </button>
            <button type="button" className="button primary" onClick={onClose}>
              {t('backupRestoreClose')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
