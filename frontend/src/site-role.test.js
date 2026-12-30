import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { createPoll } from './polling.ts'

// Expose the actual handlers before rendering JSX so we can await the writes
// and run the component's effect cleanup without a browser.
const source = readFileSync(new URL('./components/SiteSection.tsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source.replace('  const link = state?.link ?? null', '  return { pair, promote }'), {
  fileName: 'SiteSection.tsx',
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
})

function mount() {
  const write = Promise.withResolvers()
  const calls = { checks: 0, reads: 0, notices: 0, updates: 0 }
  let unmount
  const checkGateway = async () => { calls.checks++ }
  const modules = {
    react: {
      useRef: current => ({ current }),
      useState: initial => [typeof initial === 'function' ? initial() : initial, () => { calls.updates++ }],
      useEffect: effect => { unmount = effect() },
    },
    '../workspace': {
      useWorkspace: () => ({ recheckSession: checkGateway, notify: () => { calls.notices++ } }),
      useTranslation: () => value => value,
      useLocale: () => 'en',
    },
    '../site': { normalizePrimaryUrl: () => true, normalizePairingToken: () => true },
    '../polling': { createPoll },
    '../api': {
      ApiError: Error,
      api: (_url, options) => {
        if (options.method) return write.promise
        calls.reads++
        return Promise.resolve({})
      },
    },
  }
  const exports = {}
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {}, window: { setInterval() {}, clearInterval() {} } })
  const actions = exports.SiteSection({ isAdmin: true })
  return { actions, calls, write, unmount }
}

for (const action of ['pair', 'promote']) {
  const outcomes = action === 'pair' ? ['paired', 'confirm', 'failed'] : ['promoted', 'failed']
  for (const outcome of outcomes) {
    test(`${action} resolving after leaving the site tab (${outcome})`, async () => {
      const { actions, calls, write, unmount } = mount()
      const done = actions[action](true)
      unmount()
      const before = { ...calls }
      if (outcome === 'failed') write.reject(new Error('write failed'))
      else write.resolve({ status: outcome })
      await done
      const checks = outcome === 'paired' || outcome === 'promoted' ? 1 : 0
      assert.deepEqual(before, { checks: 0, reads: 1, notices: 0, updates: 1 })
      assert.deepEqual(calls, { ...before, checks })
    })
  }
}
