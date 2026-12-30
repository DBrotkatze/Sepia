import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as api from './api.ts'
import { completeWorkspaceMutation } from './workspace-data.ts'

// Shallow-render the two TSX functions in the Node suite. Keep React elements
// (including keys) and event handlers, without a browser or a live workspace.
const require = createRequire(import.meta.url)
function component(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  return compileFunction(outputText, ['exports', 'require', 'document', 'window'])
}
const view = component('./views/KeysView.tsx')
const dialog = component('./components/KeyPolicyDialog.tsx')

function mount(load, workspace) {
  const state = []
  let index
  const hooks = {
    useState(initial) {
      const slot = index++
      if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial
      return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next }]
    },
    useRef: (current) => hooks.useState({ current })[0],
    useMemo: (compute) => compute(),
    useCallback: (callback) => callback,
    useEffect: (effect) => effect(),
  }
  const ui = { Modal: 'Modal', DialogActions: 'DialogActions', InfoTip: 'InfoTip', Toggle: 'Toggle', SectionHeading: 'SectionHeading', StatusText: 'StatusText' }
  const modules = {
    react: hooks,
    '../workspace': { useWorkspace: () => workspace, useTranslation: () => (id, args) => args?.name ?? id, useLocale: () => 'en' },
    '../api': { ...api, api: (...args) => workspace.save(...args) },
    '../components/UI': ui, './UI': ui,
    '../components/KeyPolicyDialog': { default: 'KeyPolicyDialog' },
    '../components/KeyCopyDialog': { default: 'KeyCopyDialog' },
  }
  const exports = {}
  load(exports, (id) => modules[id] ?? require(id.startsWith('../') ? id.slice(1) + '.ts' : id),
    { hidden: true, addEventListener() {} }, { setInterval() {} })
  return (props) => {
    index = 0
    return (exports.KeysView ?? exports.default)(props)
  }
}

function findAll(node, type) {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, type))
  if (!node?.props) return []
  return [...((node.type === type || node.type.name === type) ? [node] : []), ...findAll(node.props.children, type)]
}
const first = (node, type) => findAll(node, type)[0]
const submit = (form) => first(form, 'form').props.onSubmit({ preventDefault() {} })
const nameField = (form) => first(form, 'KeyField').props
const bulk = (form, label) => findAll(form, 'button').filter((button) => button.props.children === label)
const primary = { role: 'admin', can_edit: true, site_role: 'primary' }

function fixture() {
  const requests = []
  const workspace = {
    session: primary, providers: [], routes: [], channelGroups: [], modelGroups: [],
    clientKeys: ['A', 'B'].map((name, id) => ({ id, name, models: ['hidden'], enabled: true, rpm: 0, tpm: 0 })),
    notify() {},
    save: async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }) },
    run: (operation) => completeWorkspaceMutation(operation, async () => {}, assert.fail),
  }
  const render = mount(view, workspace)
  const editor = () => first(render(), 'KeyPolicyDialog')
  const create = () => first(render(), 'SectionHeading').props.action.props.onClick()
  const edit = (name) => findAll(render(), 'button').find((button) => button.props['aria-label'] === name).props.onClick()
  const form = () => {
    const renderDialog = mount(dialog, workspace)
    return () => renderDialog(editor().props)
  }
  return { workspace, requests, editor, create, edit, form }
}

test('create seeds both catalogs on open after shrink or growth and retains in-progress edits', async () => {
  for (const action of ['clear', 'selectAll', 'default']) {
    const { workspace, requests, editor, create, form } = fixture()
    const catalog = (values) => {
      workspace.routes = values.map((slug, id) => ({ id, slug, active: true }))
      workspace.providers = [{ id: 1, modelsList: values.map((value) => 'p-' + value) }]
    }
    catalog(action === 'default' ? ['a'] : ['a', 'old'])
    assert.equal(editor(), undefined)
    catalog(action === 'default' ? ['a', 'b'] : ['a'])
    create()
    const render = form()
    nameField(render()).onChange('◇')
    if (action !== 'default') {
      const buttons = bulk(render(), action)
      assert.equal(buttons.length, 2)
      for (const button of buttons) button.props.onClick()
    }
    catalog(['later'])
    await submit(render())
    assert.equal(editor(), undefined)
    assert.equal(requests[0].body.name, '◇')
    assert.deepEqual(requests[0].body.models, {
      clear: [], selectAll: ['a', 'p-a'], default: ['a', 'b', 'p-a', 'p-b'],
    }[action])
  }
})

test('refreshing an edit preserves the draft and grants outside both catalogs', async () => {
  const { workspace, requests, editor, edit, form } = fixture()
  edit('A')
  const render = form()
  nameField(render()).onChange('◇')
  workspace.routes = [{ id: 1, slug: 'added', active: true }]
  workspace.clientKeys = workspace.clientKeys.map((key) => ({ ...key, name: 'updated' }))
  for (const button of bulk(render(), 'clear')) button.props.onClick()
  await submit(render())
  assert.equal(editor(), undefined)
  assert.equal(requests[0].body.name, '◇')
  assert.deepEqual(requests[0].body.models, ['hidden'])
})

for (const phase of ['save', 'refresh', 'failed save']) {
  test(`a delayed ${phase} only affects the submitting instance`, async () => {
    for (const scenario of ['switch', 'same', 'create', 'replica', 'demotion', 'removal', 'create replica', 'create demotion']) {
      const { workspace, requests, editor, create, edit, form } = fixture()
      const gate = Promise.withResolvers()
      const refreshing = Promise.withResolvers()
      let refreshes = 0
      workspace.run = (operation, domains) => {
        assert.deepEqual(domains, ['keys'])
        return completeWorkspaceMutation(async () => {
          await operation()
          if (phase !== 'refresh') await gate.promise
        }, async () => {
          refreshes++
          refreshing.resolve()
          if (phase === 'refresh') await gate.promise
        }, assert.fail)
      }

      const creating = scenario.startsWith('create')
      if (creating) create()
      else edit('A')
      const previous = editor().key
      const oldForm = form()
      nameField(oldForm()).onChange('◇')
      const saving = submit(oldForm())
      if (phase === 'refresh') await refreshing.promise
      assert.equal(first(oldForm(), 'DialogActions').props.disabled, true)

      const keys = workspace.clientKeys
      if (scenario.endsWith('replica')) workspace.session = { ...primary, site_role: 'replica' }
      else if (scenario.endsWith('demotion')) workspace.session = { ...primary, can_edit: false }
      else if (scenario === 'removal') workspace.clientKeys = keys.slice(1)
      else first(oldForm(), 'DialogActions').props.onClose()
      assert.equal(editor(), undefined, scenario)
      workspace.session = primary
      workspace.clientKeys = keys
      assert.equal(editor(), undefined, scenario)

      if (creating) create()
      else edit(scenario === 'same' ? 'A' : 'B')
      const current = editor().key
      assert.notEqual(current, previous, scenario)
      const newForm = form()
      assert.equal(first(newForm(), 'DialogActions').props.disabled, false)
      nameField(newForm()).onChange('△')
      if (phase === 'failed save') gate.reject(new Error('◇'))
      else gate.resolve()
      await saving

      assert.equal(editor()?.key, current, scenario)
      assert.equal(nameField(newForm()).value, '△')
      assert.equal(findAll(newForm(), 'p').some(({ props }) => props.role === 'alert'), false)
      assert.deepEqual(requests.map(({ url }) => url), [creating ? '/api/v1/keys' : '/api/v1/keys/0'])
      assert.equal(refreshes, phase === 'failed save' ? 0 : 1)
    }
  })
}
