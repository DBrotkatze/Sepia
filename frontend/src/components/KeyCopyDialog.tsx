import { useLayoutEffect, useRef, useState } from 'react'
import { copyKeyValue, copyResponseValue } from '../key-copy'
import { api, ApiError } from '../api'
import { useWorkspace, useTranslation } from '../workspace'
import { DialogActions, Modal } from './UI'

// The TOTP code is verified server-side (replay-safe, rate limited). The
// revealed secret stays only in this dialog so a user can copy it manually
// when the browser cannot write to the clipboard, and is cleared on close.
export default function KeyCopyDialog({
  keyId,
  keyName,
  onClose,
  onCopied,
}: {
  keyId: number
  keyName: string
  onClose: () => void
  onCopied: () => void
}) {
  const t = useTranslation()
  const { settings } = useWorkspace()
  const requiresTotp = settings.requireTotpForKeyCopy
  const [code, setCode] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const active = useRef<AbortController | null>(null)

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])

  const finish = (done: () => void) => {
    active.current?.abort()
    active.current = null
    setSecret(null)
    setCode('')
    setError('')
    setBusy(false)
    done()
  }
  const close = () => finish(onClose)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (active.current) return
    const trimmed = code.trim()
    if (secret === null && requiresTotp && !/^\d{6}$/.test(trimmed)) {
      setError(t('totpCodeInvalid'))
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    try {
      const clipboard = navigator.clipboard
      await copyKeyValue({
        signal: controller.signal,
        revealed: secret,
        request: async () => {
          const result = await api<unknown>(`/api/v1/keys/${keyId}/copy`, {
            method: 'POST',
            body: JSON.stringify(requiresTotp ? { code: trimmed } : {}),
            cache: 'no-store',
            signal: controller.signal,
          })
          return copyResponseValue(result)
        },
        writeItem: typeof ClipboardItem === 'function' && typeof clipboard?.write === 'function'
          ? (data) => clipboard.write([new ClipboardItem({ 'text/plain': data })])
          : undefined,
        writeText: typeof clipboard?.writeText === 'function' ? (value) => clipboard.writeText(value) : undefined,
        onCopied: () => finish(onCopied),
        onManual: (value) => {
          setSecret(value)
          setCode('')
          setError(t('copyKeyClipboardUnavailable'))
        },
        onReadError: (cause) => setError(
          cause instanceof ApiError && cause.status >= 400 ? cause.message : t('copyKeyReadFailed'),
        ),
      })
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return (
    <Modal
      open
      onClose={close}
      title={t('copyKeyTitle')}
      description={t(requiresTotp ? 'copyKeyDescription' : 'copyKeyNoTotpDescription', { name: keyName })}
    >
      <form onSubmit={submit}>
        {secret !== null ? (
          <label className="key-policy-field">
            <span>{t('copyKeySecretLabel')}</span>
            <input
              className="field key-copy-secret"
              value={secret}
              readOnly
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
              aria-label={t('copyKeySecretLabel')}
            />
            <small>{t('copyKeyManualHint')}</small>
          </label>
        ) : requiresTotp ? (
          <label className="key-policy-field">
            <span>{t('totpCode')}</span>
            <input
              className="field"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={t('totpCodePlaceholder')}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
            />
            <small>{t('copyKeyNote')}</small>
          </label>
        ) : (
          <p className="setting-note">{t('copyKeyNoTotpNote')}</p>
        )}
        {error && <p className="key-policy-error" role="alert">{error}</p>}
        <DialogActions
          onClose={close}
          label={busy ? t('copyKeyBusy') : secret !== null ? t('copyKeyRetry') : t('copyKeyConfirm')}
          disabled={busy}
        />
      </form>
    </Modal>
  )
}
