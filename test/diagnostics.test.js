'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setImmediate: tick} = require('node:timers/promises');
const {register} = require('../extension');
const {check, position, rangeFor, targetFor} = require('../lib/check');

function temp(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'Delta checks & spaces '));
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
  return folder;
}

function source(file, text = 'module Main\npub fn main() -> U32 { true }') {
  return {
    uri: {scheme: 'file', fsPath: file}, languageId: 'delta',
    lineCount: text.split('\n').length, lineAt: n => ({text: text.split('\n')[n]}),
    getText: () => text
  };
}

function editor(t, docs, run, trusted = true) {
  const events = {};
  const hook = name => callback => { events[name] = callback; return {dispose() {}}; };
  const notices = [], warnings = [];
  const problems = new Map();
  const settings = {checkOnSave: false};
  const workspace = {
    textDocuments: docs, isTrusted: trusted,
    getConfiguration: () => ({get: (key, fallback) => settings[key] ?? fallback}),
    onDidOpenTextDocument: hook('open'), onDidSaveTextDocument: hook('save'),
    onDidChangeTextDocument: hook('edit'), onDidCloseTextDocument: hook('close'),
    onDidChangeConfiguration: hook('config'), onDidGrantWorkspaceTrust: hook('trust')
  };
  const subscriptions = [];
  register({subscriptions}, {
    commands: {registerCommand: (key, callback) => hook(key)(callback)},
    languages: {createDiagnosticCollection: () => problems},
    window: {activeTextEditor: {document: docs[0]},
      showInformationMessage: m => notices.push(m), showWarningMessage: m => warnings.push(m)},
    workspace, DiagnosticSeverity: {Error: 0},
    Diagnostic: class { constructor(range, message) { Object.assign(this, {range, message}); } },
    Range: class { constructor(...coords) { this.coords = coords; } }
  }, run);
  t.after(() => subscriptions.forEach(d => d.dispose?.()));
  return {events, settings, workspace, problems, warnings, notices, manual: events['delta.check']};
}

test('Delta scalar columns become UTF-16 ranges, unknown sites stay at the start', () => {
  const doc = source('a.delta', 'module A\n😀 fn bad');
  assert.deepEqual(rangeFor(doc, position('A 2:3 bad — expected Text')), [1, 3, 5]);
  assert.deepEqual(rangeFor(doc, position('file 2 — 2:1 — invalid')), [1, 0, 2]);
  assert.deepEqual(rangeFor(doc, position('1:1 — syntax')), [0, 0, 6]);
  assert.deepEqual(rangeFor(doc, position('unknown 500:1 — input')), [0, 0, 0]);
  assert.deepEqual(rangeFor(doc, position('package issue')), [0, 0, 0]);
});

test('manual checks respect trust and dirty buffers; saves clear stale diagnostics', async t => {
  const doc = source(path.join(temp(t), 'a.delta'));
  const calls = [];
  const {events, settings, workspace, manual, problems} = editor(t, [doc], async (bin, target) => {
    calls.push([bin, target]);
    return calls.length === 1 ? {code: 'type', message: '2:1 main — expected U32'} : null;
  }, false);
  await manual();
  workspace.isTrusted = true;
  await events.open(doc);
  await events.save(doc);
  doc.isDirty = true;
  await manual();
  assert.equal(calls.length, 0);
  doc.isDirty = false;
  settings.executablePath = '/tools/delta';
  await manual();
  assert.deepEqual(calls, [['/tools/delta', doc.uri.fsPath]]);
  assert.equal(problems.get(doc.uri)[0].code, 'type');
  assert.deepEqual(problems.get(doc.uri)[0].range.coords, [1, 0, 1, 3]);
  settings.checkOnSave = true;
  await events.save(doc);
  assert.equal(calls.length, 2);
  assert.equal(problems.size, 0);
});

test('edits, later checks and close invalidate even late replies', async t => {
  const doc = source(path.join(temp(t), 'a.delta'));
  const pending = [];
  const {manual, events, problems} = editor(t, [doc], (_, __, signal) =>
    new Promise(resolve => pending.push({signal, resolve})));
  const old = manual();
  const current = manual();
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve({code: 'type', message: 'new'});
  await current;
  pending[0].resolve({code: 'type', message: 'old'});
  await old;
  assert.equal(problems.get(doc.uri)[0].message, 'new');
  events.edit({document: doc, contentChanges: []});
  assert.equal(problems.size, 1);
  events.edit({document: doc, contentChanges: [{}]});
  assert.equal(problems.size, 0);
  const closed = manual();
  events.close(doc);
  pending[2].resolve({code: 'type', message: 'closed'});
  await closed;
  assert.equal(problems.size, 0);
});

test('package is checked together and reports a named error on the open module', async t => {
  const folder = temp(t);
  const main = source(path.join(folder, 'main.delta'));
  const dep = source(path.join(folder, 'lib.delta'), 'module Std.Lib\nfn bad() {}');
  fs.writeFileSync(path.join(folder, 'delta.json'), '{}');
  const calls = [];
  const {manual, events, problems} = editor(t, [main, dep], async (_, target) => {
    calls.push(target);
    return {code: 'type', message: 'Std.Lib 2:1 bad — mismatch'};
  });
  await manual();
  assert.deepEqual(calls, [folder]);
  assert.deepEqual(problems.get(dep.uri)[0].range.coords, [1, 0, 1, 2]);
  events.edit({document: dep, contentChanges: [{}]});
  dep.isDirty = true;
  await manual();
  assert.equal(calls.length, 1);
  assert.equal(problems.size, 0);
});

test('missing tool gives one automatic warning and stays quiet in Problems', async t => {
  const doc = source(path.join(temp(t), 'a.delta'));
  const {settings, events, warnings, problems} = editor(t, [doc], async () => { throw Error('missing'); });
  settings.checkOnSave = true;
  events.trust();
  await tick();
  await events.save(doc);
  assert.deepEqual(warnings, ['missing']);
  assert.equal(problems.size, 0);
  await assert.rejects(check('./delta', doc.uri.fsPath), /absolute/);
  await assert.rejects(check(path.join(temp(t), 'missing'), doc.uri.fsPath), /Cannot start/);
});

if (process.env.DELTA_CLI) test('installed Delta checks files and packages without executing main', async t => {
  const dir = temp(t);
  const file = path.join(dir, 'main.delta');
  const run = () => check(process.env.DELTA_CLI, targetFor(file));
  fs.writeFileSync(file, 'module Main pub fn main() -> U32 { 4 / 0 }');
  assert.equal(await run(), null);
  fs.writeFileSync(file, 'module Main\npub fn main() -> U32 { true }');
  const issue = await run();
  assert.equal(issue.code, 'type');
  assert.equal(position(issue.message).line, 2);
  fs.writeFileSync(path.join(dir, 'delta.json'), '{}');
  assert.equal((await run()).code, 'package');
});

test('structured spans select the exact open file, including UTF-16 and EOF', async t => {
  const folder = temp(t);
  const main = source(path.join(folder, 'main.delta'));
  const dep = source(path.join(folder, 'lib.delta'), '😀 abc\n😀');
  fs.writeFileSync(path.join(folder, 'delta.json'), '{}');
  const span = {path: dep.uri.fsPath, start: {line: 1, column: 3}, end: {line: 2, column: 2}};
  const {manual, problems} = editor(t, [main, dep], async () =>
    ({code: 'parse', message: 'Main 1:1 old wording', span}));
  await manual();
  assert.deepEqual(problems.get(dep.uri)[0].range.coords, [0, 3, 1, 2]);
  span.start = span.end;
  await manual();
  assert.deepEqual(problems.get(dep.uri)[0].range.coords, [1, 2, 1, 2]);
  span.end = {line: 0, column: 0};
  await manual();
  assert.deepEqual(problems.get(dep.uri)[0].range.coords, [0, 0, 0, 0]);
  span.path = path.join(folder, 'other', 'lib.delta');
  await manual();
  assert.equal(problems.has(dep.uri), false);
  assert.deepEqual(problems.get(main.uri)[0].range.coords, [0, 0, 0, 0]);
});
