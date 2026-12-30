import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatParamValue,
  isReservedHeader,
  mergeRewrite,
  parseParamValue,
  rewriteCount,
  rewriteOf,
  testRegex,
  validateRewrite,
} from './rewrite.ts'

test('rewriteOf normalizes missing and partial sources', () => {
  assert.deepEqual(rewriteOf(undefined), { headers: [], paramReplace: [], promptReplace: [], paramDefaults: [] })
  assert.deepEqual(rewriteOf(null), { headers: [], paramReplace: [], promptReplace: [], paramDefaults: [] })
  assert.deepEqual(rewriteOf({ promptReplace: [{ pattern: 'a', replacement: 'b' }] }), {
    headers: [],
    paramReplace: [],
    promptReplace: [{ pattern: 'a', replacement: 'b' }],
    paramDefaults: [],
  })
  const source = { headers: [{ name: 'X-A', value: '1' }], paramReplace: [], promptReplace: [], paramDefaults: [] }
  const copy = rewriteOf(source)
  copy.headers[0].value = '2'
  assert.equal(source.headers[0].value, '1')
})

test('rewriteCount counts every rule across the four groups', () => {
  assert.equal(rewriteCount(undefined), 0)
  assert.equal(
    rewriteCount({
      headers: [{ name: 'x-a', value: '1' }, { name: 'x-b', value: '2' }],
      paramReplace: [{ field: 'model', pattern: 'a', replacement: 'b' }],
      promptReplace: [{ pattern: 'c', replacement: 'd' }],
      paramDefaults: [{ field: 'temperature', value: 0.2 }],
    }),
    5,
  )
})

test('mergeRewrite lets the route layer win per key without concatenating', () => {
  const provider = {
    headers: [
      { name: 'User-Agent', value: 'provider-agent' },
      { name: 'X-Provider', value: '1' },
    ],
    paramReplace: [
      { field: 'model', pattern: 'provider', replacement: 'p' },
      { field: 'top_p', pattern: '1', replacement: '1' },
    ],
    promptReplace: [{ pattern: 'provider', replacement: 'p' }],
    paramDefaults: [
      { field: 'temperature', value: 0.2 },
      { field: 'top_k', value: 10 },
    ],
  }
  const route = {
    headers: [{ name: 'user-agent', value: 'route-agent' }],
    paramReplace: [{ field: ' model ', pattern: 'route', replacement: 'r' }],
    promptReplace: [
      { pattern: 'provider', replacement: 'r' },
      { pattern: 'route-only', replacement: 'x' },
    ],
    paramDefaults: [{ field: 'temperature', value: 0.9 }],
  }
  const merged = mergeRewrite(provider, route)
  assert.deepEqual(merged.headers, [
    { name: 'user-agent', value: 'route-agent' },
    { name: 'X-Provider', value: '1' },
  ])
  assert.deepEqual(merged.paramReplace, [
    { field: ' model ', pattern: 'route', replacement: 'r' },
    { field: 'top_p', pattern: '1', replacement: '1' },
  ])
  assert.deepEqual(merged.promptReplace, [
    { pattern: 'provider', replacement: 'r' },
    { pattern: 'route-only', replacement: 'x' },
  ])
  assert.deepEqual(merged.paramDefaults, [
    { field: 'temperature', value: 0.9 },
    { field: 'top_k', value: 10 },
  ])
})

test('mergeRewrite with an empty route keeps provider rules and vice versa', () => {
  const provider = { paramDefaults: [{ field: 'max_tokens', value: 4096 }] }
  assert.deepEqual(mergeRewrite(provider, undefined).paramDefaults, [{ field: 'max_tokens', value: 4096 }])
  assert.deepEqual(mergeRewrite(undefined, provider).paramDefaults, [{ field: 'max_tokens', value: 4096 }])
  assert.deepEqual(mergeRewrite(undefined, undefined), { headers: [], paramReplace: [], promptReplace: [], paramDefaults: [] })
})

test('isReservedHeader ignores case and surrounding blanks', () => {
  assert.equal(isReservedHeader('Authorization'), true)
  assert.equal(isReservedHeader('  X-API-KEY '), true)
  assert.equal(isReservedHeader('Cookie'), true)
  assert.equal(isReservedHeader('Anthropic-Version'), true)
  assert.equal(isReservedHeader('user-agent'), false)
  assert.equal(isReservedHeader('x-custom-header'), false)
  assert.equal(isReservedHeader(''), false)
})

test('testRegex applies global replacement and capture groups', () => {
  assert.equal(testRegex('qwen', 'gpt', 'qwen-max qwen-plus'), 'gpt-max gpt-plus')
  assert.equal(testRegex('^(.*)-preview$', '$1', 'gpt-4o-preview'), 'gpt-4o')
  assert.equal(testRegex('(?<model>\\w+)$', '${model}-v2', 'gpt-4o'), 'gpt-4o-v2')
  assert.throws(() => testRegex('(', '', 'x'), SyntaxError)
})

test('testRegex matches all 16 Rust regex 1.13.2 replacement examples', () => {
  const examples = [
    ['${1}0', 'A0'],
    ['$10', ''],
    ['${1}', 'A'],
    ['$$', '$'],
    ['${99}', ''],
    ['$<name>', '$<name>'],
    ['$name', 'A'],
    ['$0', 'A'],
    ['${0}', 'A'],
    ['$$1', '$1'],
    ['$1a', ''],
    ['${no-such}', ''],
    ['${name}', 'A'],
    ['$&', '$&'],
  ]
  for (const [template, expected] of examples) {
    assert.equal(testRegex('(?<name>A)', template, 'A'), expected, template)
  }
  const ten = '(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)'
  assert.equal(testRegex(ten, '$10', 'abcdefghij'), 'j')
  assert.equal(testRegex(ten, '${1}0', 'abcdefghij'), 'a0')
})

test('testRegex consumes escapes and the longest ASCII reference once per match', () => {
  assert.equal(testRegex('(?<a_1>A)(B)?', '$$1|$$$1|$a_1|$a_1x|$a_1中|$2|$0', 'A AB'),
    '$1|$A|A||A中||A $1|$A|A||A中|B|AB')
  assert.equal(testRegex('(.+)', '${1}-$0', '$1'), '$1-$1')
  assert.equal(testRegex('(A)', '$01/$2/$3/$unknown', 'A'), 'A///')
  assert.equal(testRegex('A', '$! $中 $<x> ${unclosed $', 'A'), '$! $中 $<x> ${unclosed $')
  assert.equal(testRegex('(?<x>A)', '${}${missing}$constructor$__proto__', 'A'), '')
})

test('param default values round-trip through JSON text', () => {
  assert.equal(parseParamValue(''), undefined)
  assert.equal(parseParamValue('   '), undefined)
  assert.equal(parseParamValue('16'), 16)
  assert.equal(parseParamValue('true'), true)
  assert.deepEqual(parseParamValue('{"a":1}'), { a: 1 })
  assert.equal(parseParamValue('not json'), undefined)
  assert.equal(formatParamValue(undefined), '')
  assert.equal(formatParamValue(16), '16')
  assert.equal(formatParamValue({ a: 1 }), '{"a":1}')
  assert.deepEqual(parseParamValue(formatParamValue({ a: [1, 2] })), { a: [1, 2] })
})

test('validateRewrite accepts an empty or fully valid config', () => {
  assert.deepEqual(validateRewrite(undefined), [])
  assert.deepEqual(
    validateRewrite({
      headers: [{ name: 'User-Agent', value: 'x' }],
      paramReplace: [{ field: 'model', pattern: '^qwen', replacement: 'gpt' }],
      promptReplace: [{ pattern: 'foo', replacement: 'bar' }],
      paramDefaults: [
        { field: 'temperature', value: 0.2 },
        { field: 'max_tokens', value: 4096 },
      ],
    }),
    [],
  )
})

test('validateRewrite rejects reserved headers and blank names', () => {
  const issues = validateRewrite({
    headers: [
      { name: 'Cookie', value: 'a=1' },
      { name: '   ', value: 'x' },
    ],
  })
  assert.deepEqual(issues, [
    { key: 'rewriteHeaderReserved', values: { name: 'Cookie' } },
    { key: 'rewriteHeaderNameRequired' },
  ])
})

test('validateRewrite rejects padded header names and line-broken values', () => {
  const issues = validateRewrite({
    headers: [
      { name: ' X-Spaced ', value: 'ok' },
      { name: 'X-Broken', value: 'a\r\nb' },
      { name: 'X-Lf', value: 'a\nb' },
    ],
  })
  assert.deepEqual(issues, [
    { key: 'rewriteHeaderNameSpaces', values: { name: ' X-Spaced ' } },
    { key: 'rewriteHeaderValueLine', values: { name: 'X-Broken' } },
    { key: 'rewriteHeaderValueLine', values: { name: 'X-Lf' } },
  ])
})

test('validateRewrite reports empty and invalid patterns', () => {
  const issues = validateRewrite({
    paramReplace: [
      { field: 'model', pattern: '', replacement: 'x' },
      { field: 'model', pattern: '([a-z', replacement: 'x' },
    ],
    promptReplace: [{ pattern: ' ', replacement: 'x' }],
  })
  assert.deepEqual(issues, [
    { key: 'rewritePatternRequired' },
    { key: 'rewriteInvalidPattern', values: { pattern: '([a-z' } },
    { key: 'rewritePatternRequired' },
  ])
})

test('validateRewrite requires default fields and JSON values', () => {
  const issues = validateRewrite({
    paramDefaults: [
      { field: ' ', value: 1 },
      { field: 'temperature', value: undefined },
    ],
  })
  assert.deepEqual(issues, [
    { key: 'rewriteFieldRequired' },
    { key: 'rewriteDefaultInvalid', values: { field: 'temperature' } },
  ])
})

test('param defaults reject unsafe integers, overflow and nonzero underflow at any depth', () => {
  for (const text of [
    '{"seed":9007199254740993}', '-9007199254740992', '9.007199254740992e15',
    '{"limit":[1e400]}', '[{"nested":[-1E+400]}]', '{"scale":1e-400}', '-0.01E-400',
  ]) {
    assert.equal(parseParamValue(text), undefined, text)
    const rule = { field: 'options', text, value: JSON.parse(text) }
    assert.deepEqual(validateRewrite({ paramDefaults: [rule] }), [
      { key: 'rewriteDefaultInvalid', values: { field: 'options' } },
    ], text)
  }
  for (const value of [{ seed: 9007199254740992 }, [Infinity], NaN]) {
    assert.equal(validateRewrite({ paramDefaults: [{ field: 'options', value }] })[0]?.key, 'rewriteDefaultInvalid')
  }
})

for (const text of [
  '1.0000000000000000000001', '{"seed":[1.0000000000000000000001]}',
  '0.1234567890123456789012345', '9007199254740991.1',
]) {
  test(`param defaults reject rounded decimals in ${text}`, () => {
    assert.equal(parseParamValue(text), undefined)
    const rule = { field: 'options', text, value: JSON.parse(text) }
    assert.deepEqual(validateRewrite({ paramDefaults: [rule] }), [
      { key: 'rewriteDefaultInvalid', values: { field: 'options' } },
    ])
  })
}

for (const [leaf, valid] of [['1', true], ['9007199254740993', false]]) {
  test(`param defaults validate ${leaf} inside 5000 arrays without recursion`, () => {
    const text = '['.repeat(5000) + leaf + ']'.repeat(5000)
    const value = JSON.parse(text)
    const issues = validateRewrite({ paramDefaults: [{ field: 'options', value }] })
    assert.deepEqual(issues.map(issue => issue.key), valid ? [] : ['rewriteDefaultInvalid'])
    assert.equal(parseParamValue(text) !== undefined, valid)
  })
}

test('param defaults preserve safe numbers, literal zero and number-like JSON strings', () => {
  for (const text of [
    '0.1', '1.0', '0', '-0', '0.0', '0e5', '0.01000E+1', '-5000e-327',
    '{"seed":9007199254740991}', '-9007199254740991', '{"limit":[null]}', 'null',
    '{"scale":1e-300}', '[0,-0.00e-400,0e999,5e-324,0.125,-3.14E+1]',
    '{"1e400":"escaped \\"9007199254740993\\"","value":["1e-400",true]}',
  ]) {
    const value = parseParamValue(text)
    assert.deepEqual(value, JSON.parse(text), text)
    assert.deepEqual(validateRewrite({ paramDefaults: [{ field: 'options', text, value }] }), [])
  }
})
