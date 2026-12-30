import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILTIN_FUNCTIONAL_SUFFIXES,
  BUILTIN_ROUTER_PREFIXES,
  compileNormalizeRules,
  dotDashKey,
  explicitCanonical,
  normalizeModelName,
  validateNormalizeRules,
} from './model-normalize.ts'
import { groupFamilies } from './model-plaza.ts'

// --- builtin normalization (ported from octopus normalize.ts behavior) ---

test('strips router prefixes and path segments', () => {
  assert.equal(normalizeModelName('dmxapi-kimi-k2.5'), 'kimi-k2.5')
  assert.equal(normalizeModelName('@cf/moonshotai/kimi-k2.5'), 'kimi-k2.5')
  assert.equal(normalizeModelName('openai/gpt-4o'), 'gpt-4o')
  assert.equal(normalizeModelName('anthropic-claude-sonnet-4'), 'claude-sonnet-4')
})

test('strips functional suffixes case-insensitively and repeatedly', () => {
  assert.equal(normalizeModelName('Kimi-K2.5-CC'), 'kimi-k2.5')
  assert.equal(normalizeModelName('dmxapi-kimi-k2.5-cc'), 'kimi-k2.5')
  assert.equal(normalizeModelName('kimi-k2.5:free'), 'kimi-k2.5')
  assert.equal(normalizeModelName('kimi-k2.5(free)'), 'kimi-k2.5')
  assert.equal(normalizeModelName('gpt-4o-free-cc'), 'gpt-4o')
  assert.equal(normalizeModelName('model-latest-vip'), 'model')
})

test('keeps distinct model semantics intact', () => {
  assert.equal(normalizeModelName('gpt-4o-mini'), 'gpt-4o-mini')
  assert.equal(normalizeModelName('gemini-2.5-flash'), 'gemini-2.5-flash')
  assert.equal(normalizeModelName('deepseek-r1-32k'), 'deepseek-r1-32k')
  assert.equal(normalizeModelName('claude-opus-4.6'), 'claude-opus-4.6')
})

test('malformed or empty names never disappear', () => {
  assert.equal(normalizeModelName(''), '')
  assert.equal(normalizeModelName('dmxapi-'), 'dmxapi-')
  assert.equal(normalizeModelName('   '), '')
})

test('builtin defaults strip channel tags, official markers and dated snapshots', () => {
  assert.equal(normalizeModelName('[官B]claude-opus-4-6'), 'claude-opus-4-6')
  assert.equal(normalizeModelName('[满血A]-gpt-5'), 'gpt-5')
  assert.equal(normalizeModelName('DMXAPI-Kimi-K2.5-CC'), 'kimi-k2.5')
  assert.equal(normalizeModelName('deepseek-v4-pro-guan-cc'), 'deepseek-v4-pro')
  assert.equal(normalizeModelName('MiniMax-M3-guan'), 'minimax-m3')
  assert.equal(normalizeModelName('deepseek-r1-all'), 'deepseek-r1')
  assert.equal(normalizeModelName('gpt-4o:batch'), 'gpt-4o')
  assert.equal(normalizeModelName('claude-opus-4-6-50off'), 'claude-opus-4-6')
  assert.equal(normalizeModelName('gpt-4o-20240806'), 'gpt-4o')
  assert.equal(normalizeModelName('gpt-4o-2024-08-06'), 'gpt-4o')
  assert.equal(normalizeModelName('aihubmix-gemini-2.5-flash'), 'gemini-2.5-flash')
  assert.equal(normalizeModelName('zai-glm-5-turbo'), 'glm-5-turbo')
  // thinking modes and provider-specific markers stay distinct by default
  assert.equal(normalizeModelName('gemini-2.5-flash-nothink'), 'gemini-2.5-flash-nothink')
  assert.equal(normalizeModelName('glm-5-t'), 'glm-5-t')
})

test('only real calendar dates are built-in snapshot suffixes', () => {
  for (const date of ['20249999', '20230229', '20240431', '2024-04-31', '1900-02-29', '0000-01-01', '２０２４０２２９']) {
    const model = 'gpt-4o-' + date
    assert.equal(normalizeModelName(model), model)
    assert.equal(normalizeModelName('openai-' + model + '-cc'), model)
  }
  for (const date of ['20240229', '2024-11-20', '2000-02-29', '00010101']) {
    assert.equal(normalizeModelName('gpt-4o-' + date), 'gpt-4o')
  }
  assert.equal(validateNormalizeRules({ explicitMappings: [
    { variant: 'x', canonical: 'gpt-4o-20240229' },
  ] }).key, 'normalizeErrMappingUnstable')

  const functionalSuffixes = ['-\\d{8}', '-\\d{4}-\\d{2}-\\d{2}']
  const custom = compileNormalizeRules({ functionalSuffixes })
  for (const canonical of ['gpt-4o-20249999', 'gpt-4o-2023-02-29']) {
    assert.equal(normalizeModelName(canonical, custom), 'gpt-4o')
    assert.equal(validateNormalizeRules({ functionalSuffixes, explicitMappings: [
      { variant: 'x', canonical },
    ] }).key, 'normalizeErrMappingUnstable')
  }
})

test('invalid dates remain distinct in mapping validation and lookup', () => {
  const dated = 'gpt-4o-20249999'
  const base = 'gpt-4o'
  for (const [pairs, expected] of [
    [[['x', dated]], [dated, dated, base]],
    [[[dated, 'x'], [base, 'y']], ['x', 'x', 'y']],
    [[[dated, 'x']], ['x', 'x', base]],
  ]) {
    const explicitMappings = pairs.map(([variant, canonical]) => ({ variant, canonical }))
    assert.equal(validateNormalizeRules({ explicitMappings }), null)
    const compiled = compileNormalizeRules({ explicitMappings })
    assert.deepEqual(['x', dated, base].map(name => normalizeModelName(name, compiled)), expected)
  }
})

test('builtin default lists pass validation', () => {
  assert.equal(validateNormalizeRules({ routerPrefixes: BUILTIN_ROUTER_PREFIXES, functionalSuffixes: BUILTIN_FUNCTIONAL_SUFFIXES, explicitMappings: [] }), null)
})

// --- rule customization ---

test('custom prefixes replace builtins; trailing-dash prefix matches bracket form', () => {
  const rules = compileNormalizeRules({ routerPrefixes: ['[官B]-'] })
  assert.equal(normalizeModelName('[官B]-claude-opus-4-6', rules), 'claude-opus-4-6')
  assert.equal(normalizeModelName('[官B]claude-opus-4-6', rules), 'claude-opus-4-6')
  // builtin prefixes are disabled once a custom list is provided
  assert.equal(normalizeModelName('dmxapi-kimi-k2.5', rules), 'dmxapi-kimi-k2.5')
})

test('custom regex suffixes strip dates, -@ variant and alternations', () => {
  const rules = compileNormalizeRules({ functionalSuffixes: ['-\\d{8}', '-@\\d{4}-\\d{2}-\\d{2}', '-beta|-rc'] })
  assert.equal(normalizeModelName('gpt-4o-20240806', rules), 'gpt-4o')
  assert.equal(normalizeModelName('claude-3-5-sonnet-@2024-10-22', rules), 'claude-3-5-sonnet')
  // '-@' prefix also matches the '@' form without the hyphen
  assert.equal(normalizeModelName('claude-3-5-sonnet@2024-10-22', rules), 'claude-3-5-sonnet')
  assert.equal(normalizeModelName('model-beta', rules), 'model')
  assert.equal(normalizeModelName('model-rc', rules), 'model')
})

test('nullable regex suffix cannot loop forever or eat the whole name', () => {
  const rules = compileNormalizeRules({ functionalSuffixes: ['-x*'] })
  assert.equal(normalizeModelName('model-x', rules), 'model')
  assert.equal(normalizeModelName('model-', rules), 'model')
  assert.equal(normalizeModelName('-', rules), '-')
})

test('invalid regex suffix is ignored, literal forms still apply', () => {
  // '-(' is literal (no regex metacharacters), so it strips like '-cc'.
  const literal = compileNormalizeRules({ functionalSuffixes: ['-('] })
  assert.equal(normalizeModelName('model-(', literal), 'model')
  // '-(x*' has '*' → regex candidate, but '(?:-(x*)$' is invalid (unclosed
  // group). The literal form does not match this input, so nothing strips.
  const invalid = compileNormalizeRules({ functionalSuffixes: ['-(x*'] })
  assert.equal(normalizeModelName('model-(x', invalid), 'model-(x')
})

test('explicit mappings win over stripping and match dot-dash equivalently', () => {
  const rules = compileNormalizeRules({ explicitMappings: [{ variant: 'claude-opus-4-6', canonical: 'claude-opus-4.6' }] })
  assert.equal(normalizeModelName('claude-opus-4.6', rules), 'claude-opus-4.6')
  assert.equal(normalizeModelName('Claude-Opus-4-6', rules), 'claude-opus-4.6')
  // base-key match: functional suffix stripped from the variant before lookup
  assert.equal(normalizeModelName('claude-opus-4-6-cc', rules), 'claude-opus-4.6')
  assert.equal(dotDashKey('Claude-Opus-4-6'), 'claude.opus.4.6')
})

test('explicit mapping base keys generalize across hyphen-led suffixes', () => {
  const rules = compileNormalizeRules({ explicitMappings: [{ variant: 'gpt-x-cc', canonical: 'gpt-x-plus' }] })
  assert.equal(normalizeModelName('gpt-x-cc', rules), 'gpt-x-plus')
  assert.equal(normalizeModelName('gpt-x-free', rules), 'gpt-x-plus')
  assert.equal(normalizeModelName('dmxapi-gpt-x-latest', rules), 'gpt-x-plus')
})

test('empty rule lists fall back to builtins', () => {
  const rules = compileNormalizeRules({ routerPrefixes: [], functionalSuffixes: [], explicitMappings: [] })
  assert.deepEqual(rules.routerPrefixes, BUILTIN_ROUTER_PREFIXES)
  assert.deepEqual(rules.functionalSuffixes, BUILTIN_FUNCTIONAL_SUFFIXES)
  assert.equal(normalizeModelName('dmxapi-kimi-k2.5-cc', rules), 'kimi-k2.5')
})

// --- validation (mirrors octopus modelnormalize.ValidateRules) ---

test('validation accepts builtin-shaped rules', () => {
  assert.equal(validateNormalizeRules({ routerPrefixes: ['dmxapi-', '[官B]-'], functionalSuffixes: ['-cc', '-\\d{8}'], explicitMappings: [{ variant: 'Kimi-K2.5-CC', canonical: 'kimi-k2.5' }] }), null)
  assert.equal(validateNormalizeRules({}), null)
})

test('validation rejects unsafe prefixes', () => {
  assert.equal(validateNormalizeRules({ routerPrefixes: [''] }).key, 'normalizeErrPrefixEmpty')
  assert.equal(validateNormalizeRules({ routerPrefixes: ['a/b-'] }).key, 'normalizeErrPrefixPath')
  assert.equal(validateNormalizeRules({ routerPrefixes: ['gpt'] }).key, 'normalizeErrPrefixBoundary')
  assert.equal(validateNormalizeRules({ routerPrefixes: ['dmxapi-', 'DMXAPI-'] }).key, 'normalizeErrPrefixDuplicate')
  assert.equal(validateNormalizeRules({ routerPrefixes: ['\\[[^\\]]+\\]-?'] }), null)
  assert.equal(validateNormalizeRules({ routerPrefixes: ['-(x*'] }).key, 'normalizeErrPrefixRegex')
})

test('validation rejects suffixes that would merge distinct models', () => {
  assert.equal(validateNormalizeRules({ functionalSuffixes: [''] }).key, 'normalizeErrSuffixEmpty')
  assert.equal(validateNormalizeRules({ functionalSuffixes: ['-mini'] }).key, 'normalizeErrSuffixProtected')
  assert.equal(validateNormalizeRules({ functionalSuffixes: ['-pro'] }).key, 'normalizeErrSuffixProtected')
  assert.equal(validateNormalizeRules({ functionalSuffixes: ['-\\d+k'] }).key, 'normalizeErrSuffixContext')
  assert.equal(validateNormalizeRules({ functionalSuffixes: ['-(x*'] }).key, 'normalizeErrSuffixRegex')
  // literal '(free)' is not treated as a regex group
  assert.equal(validateNormalizeRules({ functionalSuffixes: ['-(free)'] }), null)
})

test('validation rejects malformed or conflicting mappings', () => {
  assert.equal(validateNormalizeRules({ explicitMappings: [{ variant: '', canonical: 'x' }] }).key, 'normalizeErrMappingEmpty')
  assert.equal(validateNormalizeRules({ explicitMappings: [{ variant: 'a', canonical: 'Bad Name' }] }).key, 'normalizeErrMappingCanonical')
  assert.equal(validateNormalizeRules({ explicitMappings: [{ variant: 'a', canonical: 'model-cc' }] }).key, 'normalizeErrMappingUnstable')
  const conflict = validateNormalizeRules({ explicitMappings: [{ variant: 'claude-opus-4-6', canonical: 'claude-opus-4.6' }, { variant: 'claude-opus-4.6', canonical: 'claude-opus-4-6' }] })
  assert.equal(conflict.key, 'normalizeErrMappingConflict')
  // A conflict takes precedence even when the first edge is a self-loop.
  assert.equal(validateNormalizeRules({ explicitMappings: [
    { variant: 'a', canonical: 'a' }, { variant: 'A', canonical: 'b' },
  ] }).key, 'normalizeErrMappingConflict')
  // Dot and dash lookup keys can still share a target.
  assert.equal(validateNormalizeRules({ explicitMappings: [
    { variant: 'claude-opus-4-6', canonical: 'opus' }, { variant: 'claude-opus-4.6', canonical: 'opus' },
  ] }), null)
})

test('explicit cycles use case-folded names and report the edge closing the path', () => {
  for (const names of [
    ['a', 'a'], ['A', 'a'], ['a', 'b', 'a'], ['A', 'b', 'a'],
    ['a', 'b', 'c', 'a'], ['a', 'B', 'c', 'A'], ['start', 'a', 'b', 'A'],
  ]) {
    const explicitMappings = names.slice(1).map((canonical, i) => ({ variant: names[i].toLowerCase(), canonical }))
    explicitMappings[0].variant = ' ' + names[0] + ' '
    assert.deepEqual(validateNormalizeRules({ explicitMappings }), {
      key: 'normalizeErrMappingUnstable',
      params: { index: explicitMappings.length, value: 'a' },
    })
  }
})

test('explicit cycles through aliases are rejected in either mapping order', () => {
  for (const pairs of [
    [['a-cc', 'b'], ['b', 'a']],
    [['a-b', 'c'], ['c', 'a.b']],
    [['org/openai-a-cc', 'b'], ['b', 'c'], ['c', 'a']],
  ]) {
    const mappings = pairs.map(([variant, canonical]) => ({ variant, canonical }))
    for (const explicitMappings of [mappings, [...mappings].reverse()]) {
      assert.equal(validateNormalizeRules({ explicitMappings })?.key, 'normalizeErrMappingUnstable')
    }
  }
})

test('explicit chains, shared targets and normalized aliases are acyclic', () => {
  for (const pairs of [
    [['a', 'b'], ['b', 'c']],
    [['b', 'c'], ['a', 'b']],
    [['a', 'b'], ['c', 'b']],
    [['a-cc', 'a']],
    [['a-b', 'a.b']],
    [['kimi-k2.5-cc', 'kimi-k2.5']],
    [['claude-opus-4-6', 'claude-opus-4.6']],
  ]) {
    const explicitMappings = pairs.map(([variant, canonical]) => ({ variant, canonical }))
    assert.equal(validateNormalizeRules({ explicitMappings }), null)
    assert.equal(normalizeModelName(pairs[0][0], compileNormalizeRules({ explicitMappings })), pairs[0][1])
  }
})

for (const [kind, variantOf] of [
  ['original', name => name],
  ['suffix', name => name + '-cc'],
  ['prefix', name => 'openai-' + name],
  ['path', name => 'org/' + name],
  ['dot-dash', name => name.replace('.', '-')],
]) {
  test(`all 625 four-vertex graphs with ${kind} sources agree with explicit lookup`, () => {
    const names = kind === 'original' ? ['a', 'b', 'c', 'd'] : ['a.1', 'b.1', 'c.1', 'd.1']
    let cyclic = 0
    for (let code = 0; code < 625; code++) {
      // Each base-5 digit is a destination index, with 4 meaning no edge.
      const next = names.map((_, i) => Math.floor(code / 5 ** i) % 5)
      const explicitMappings = names.flatMap((name, i) =>
        next[i] === 4 ? [] : [{ variant: variantOf(name), canonical: names[next[i]] }])
      const compiled = compileNormalizeRules({ explicitMappings })
      for (const [i, name] of names.entries()) {
        assert.equal(explicitCanonical(name, compiled), names[next[i]] ?? null)
      }
      const hasCycle = next.some((_, start) => {
        const path = []
        for (let i = start; i !== 4; i = next[i]) {
          // An alias resolving to its own canonical name is a stable endpoint.
          if (next[i] === i) return kind === 'original'
          if (path.includes(i)) return true
          path.push(i)
        }
        return false
      })
      if (hasCycle) cyclic++
      const error = validateNormalizeRules({ explicitMappings })
      assert.equal(error?.key ?? null, hasCycle ? 'normalizeErrMappingUnstable' : null, JSON.stringify(next))
    }
    assert.equal(cyclic, kind === 'original' ? 500 : 193)
  })
}

// --- plaza integration ---

const channel = { providerId: 1, provider: 'Demo', groupId: 'official', protocol: 'openai', enabled: true, keyCount: 1, inputPriceMicros: null, outputPriceMicros: null, routes: [] }
const variant = (model, baseModel) => ({ model, baseModel, metadata: null, channels: [channel] })

test('groupFamilies merges router-prefixed and suffixed variants into one family', () => {
  const families = groupFamilies([
    variant('kimi-k2.5', 'kimi-k2.5'),
    variant('dmxapi-kimi-k2.5', 'dmxapi-kimi-k2.5'),
    variant('kimi-k2.5-cc', 'kimi-k2.5'),
    variant('gpt-4o-mini', 'gpt-4o-mini'),
  ])
  assert.equal(families.length, 2)
  const kimi = families.find((family) => family.base === 'kimi-k2.5')
  assert.equal(kimi.variants.length, 3)
  assert.equal(kimi.channels.length, 3)
})

test('groupFamilies applies explicit mappings from settings rules', () => {
  const families = groupFamilies([
    variant('claude-opus-4-6', 'claude-opus-4-6'),
    variant('claude-opus-4.6', 'claude-opus-4.6'),
  ], { explicitMappings: [{ variant: 'claude-opus-4-6', canonical: 'claude-opus-4.6' }] })
  assert.equal(families.length, 1)
  assert.equal(families[0].base, 'claude-opus-4.6')
})

test('groupFamilies default rules keep backend base ids unchanged for ordinary models', () => {
  const families = groupFamilies([variant('gpt-x-2024-08-06', 'gpt-x'), variant('gpt-x', 'gpt-x')])
  assert.equal(families.length, 1)
  assert.equal(families[0].base, 'gpt-x')
})