'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const onig = require('vscode-oniguruma');
const tm = require('vscode-textmate');
const manifest = require('../package.json');

test('Delta files and syntax assets use the same language', () => {
  const {languages, grammars, snippets} = manifest.contributes;
  assert.deepEqual(languages[0].extensions, ['.delta']);
  for (const asset of [...grammars, ...snippets]) {
    assert.equal(asset.language, languages[0].id);
    assert.ok(require('../' + asset.path));
  }
  assert.equal(require('../' + languages[0].configuration).comments.lineComment, '//');
});

test('TextMate assigns theme scopes and recovers after an unfinished string', async () => {
  const bytes = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await onig.loadWASM(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const registry = new tm.Registry({
    onigLib: Promise.resolve(onig),
    loadGrammar: async () => require('../syntaxes/delta.tmLanguage.json')
  });
  const grammar = await registry.loadGrammar('source.delta');
  let stack = tm.INITIAL;
  function expect(line, samples) {
    const {tokens, ruleStack} = grammar.tokenizeLine(line, stack);
    stack = ruleStack;
    for (const [part, scope] of Object.entries(samples)) {
      const i = line.indexOf(part);
      const token = tokens.find(t => t.startIndex <= i && i < t.endIndex);
      assert.ok(token?.scopes.includes(scope + '.delta'), JSON.stringify({line, part, token}));
    }
  }
  expect('module Shop.Stock', {Shop:'entity.name.namespace'});
  expect('/// fn hidden()', {hidden:'comment.line.documentation'});
  expect('@id("00000000000000000000000000000000")', {'@id':'storage.modifier.annotation'});
  expect('pub fn cap<T: Ord>(x: T) -> Duration {', {cap:'entity.name.function',Duration:'support.type', '->':'keyword.operator'});
  expect('  let wait = 500ms; // 7', {let:'storage.modifier',wait:'variable.other.readwrite',500:'constant.numeric.duration',7:'comment.line.double-slash'});
  expect('  if true { Ok(3) } else { Err("x // y") }', {if:'keyword.control',true:'constant.language.boolean',Ok:'constant.language',3:'constant.numeric.integer', '//':'string.quoted.double'});
  expect('  "escaped \\n', {'\\n':'constant.character.escape'});
  expect('record Price { cost: U32 }', {Price:'entity.name.type',cost:'variable.other.property'});
  registry.dispose();
});
