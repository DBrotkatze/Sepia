import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { persistsAggregate, readCache } from './read-cache.ts'

export type LiveRead<Value> = {
  data: Value | undefined
  failed: boolean
  loading: boolean
  /** The data shown was served earlier and a fresh answer is still on its way. */
  stale: boolean
}

/**
 * Reads one URL and re-reads it whenever `revision` changes. The answer
 * served before (in this tab, or persisted for the aggregate reads) shows at
 * once as `stale` while the network answer is fetched and then replaces it.
 */
export function useLiveRead<Value>(url: string | null, revision: unknown, delay = 0): LiveRead<Value> {
  const [result, setResult] = useState<{ url: string; data?: Value; failed: boolean; stale: boolean }>()
  const [loading, setLoading] = useState(false)
  const schedule = useRef<() => void>(() => {})

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    const { signal } = controller
    const persist = persistsAggregate(url)
    let running = false
    let pending = false
    let timer: number | undefined
    const read = async () => {
      if (running) {
        pending = true
        return
      }
      running = true
      setLoading(true)
      do {
        pending = false
        const request = readCache.beginRequest(url)
        try {
          const data = await api<Value>(url, { signal })
          if (!signal.aborted) {
            request.remember(data, persist)
            setResult({ url, data, failed: false, stale: false })
          }
        } catch {
          if (!signal.aborted) setResult((last) => ({ url, data: last?.url === url ? last.data : undefined, failed: true, stale: false }))
        } finally {
          request.finish()
        }
      } while (pending && !signal.aborted)
      running = false
      if (!signal.aborted) setLoading(false)
    }
    setLoading(true)
    schedule.current = () => {}
    void readCache.get<Value>(url).then((cached) => {
      if (signal.aborted) return
      if (cached) setResult({ url, data: cached.value, failed: false, stale: true })
      timer = window.setTimeout(() => {
        schedule.current = read
        void read()
      }, delay)
    })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      schedule.current = () => {}
    }
  }, [url, delay])

  useEffect(() => { schedule.current() }, [revision])
  const current = result?.url === url
  return {
    data: current ? result.data : undefined,
    failed: !!url && current && result.failed,
    loading: !!url && (loading || !current),
    stale: !!url && current && result.stale,
  }
}
