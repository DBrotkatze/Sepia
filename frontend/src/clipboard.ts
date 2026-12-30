// Plain-HTTP LAN origins expose no `navigator.clipboard` (a secure-context
// API), so a copy falls back to a hidden textarea and the legacy copy command.
// Resolves to whether the text reached the clipboard.
export async function copyText(value: string): Promise<boolean> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(value)
      return true
    } catch {
      // A refused permission falls through to the selection-based copy.
    }
  }
  if (typeof document.execCommand !== 'function') return false
  const input = document.createElement('textarea')
  input.value = value
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  try {
    document.body.appendChild(input)
    input.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    input.remove()
  }
}
