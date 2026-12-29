export function pluginConfigRequest(
  stored: Record<string, unknown>,
  properties: Record<string, { type?: string }>,
  draft: Record<string, string>,
): { request: Record<string, unknown> } | { issue: 'pluginConfigInvalid' } | null {
  const entries = Object.entries(properties)
  if (!entries.length) return null

  // The gateway replaces the whole config, including fields absent from this schema.
  const config = { ...stored }
  for (const [key, property] of entries) {
    const raw = (draft[key] || '').trim()
    if (!raw) {
      delete config[key]
      continue
    }
    if (property.type === 'number' || property.type === 'integer') {
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) return { issue: 'pluginConfigInvalid' }
      config[key] = property.type === 'integer' ? Math.round(parsed) : parsed
    } else if (property.type === 'boolean') {
      config[key] = raw === 'true'
    } else if (property.type === 'array' || property.type === 'object') {
      try {
        config[key] = JSON.parse(raw)
      } catch {
        return { issue: 'pluginConfigInvalid' }
      }
    } else {
      config[key] = raw
    }
  }
  return { request: config }
}
