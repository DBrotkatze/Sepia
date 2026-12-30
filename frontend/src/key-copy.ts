type CopyAttempt = {
  signal: AbortSignal
  revealed: string | null
  request: () => Promise<string>
  writeItem?: (data: Blob | Promise<Blob>) => Promise<void>
  writeText?: (value: string) => Promise<void>
  onCopied: () => void
  onManual: (value: string) => void
  onReadError: (cause: unknown) => void
}

export function copyResponseValue(response: unknown): string {
  const value = response !== null && typeof response === 'object' && !Array.isArray(response) && 'secret' in response
    ? response.secret
    : undefined
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid copy response')
  return value
}

async function tryWrite(write: () => Promise<void>) {
  try {
    await write()
    return true
  } catch {
    return false
  }
}

const textBlob = (value: string) => new Blob([value], { type: 'text/plain' })

export async function copyKeyValue(attempt: CopyAttempt) {
  const { signal, revealed, request, writeItem, writeText } = attempt
  if (signal.aborted) return

  let writing: Promise<boolean> | undefined
  let value: string
  try {
    if (revealed !== null) {
      value = revealed
      if (writeItem) writing = tryWrite(() => writeItem(textBlob(revealed)))
    } else {
      const pending = request()
      if (writeItem) {
        // Start the write inside the submit gesture, before awaiting the read.
        const blob = pending.then((result) => {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
          return textBlob(result)
        })
        // The browser can reject the write without ever consuming this promise.
        void blob.catch(() => undefined)
        writing = tryWrite(() => writeItem(blob))
      }
      value = await pending
    }
  } catch (cause) {
    if (!signal.aborted) attempt.onReadError(cause)
    return
  }

  if (signal.aborted) return
  if (!writing && writeText) writing = tryWrite(() => writeText(value))
  const copied = await writing
  if (signal.aborted) return
  if (copied) attempt.onCopied()
  else attempt.onManual(value)
}
