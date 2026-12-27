'use strict';

const path = require('node:path');
const {check, position, rangeFor, spanRange, targetFor} = require('./lib/check');

function activate(context) {
  register(context, require('vscode'), check);
}

function register(context, vscode, run) {
  const {workspace, window, languages, commands} = vscode;
  const diagnostics = languages.createDiagnosticCollection('delta');
  // One owner per package or standalone file, including its last result.
  const jobs = new Map();
  let lastWarning;
  const isDelta = doc => doc?.languageId === 'delta' && doc.uri.scheme === 'file';
  const config = doc => workspace.getConfiguration('delta', doc.uri);
  const members = folder => workspace.textDocuments.filter(doc =>
    doc.uri.scheme === 'file' && path.dirname(doc.uri.fsPath) === folder &&
    (isDelta(doc) || path.basename(doc.uri.fsPath) === 'delta.json'));

  function clear(target) {
    const job = jobs.get(target);
    if (!job) return;
    jobs.delete(target);
    job.controller.abort();
    if (job.report) diagnostics.delete(job.report);
  }

  function invalidate(doc) {
    if (doc.uri.scheme !== 'file') return;
    const file = doc.uri.fsPath;
    clear(file);
    if (isDelta(doc) || path.basename(file) === 'delta.json') clear(path.dirname(file));
  }

  async function inspect(doc, manual = false) {
    const notice = message => {
      if (manual) window.showInformationMessage(message);
    };
    if (!workspace.isTrusted) return notice('Trust this workspace before running Delta check.');
    if (!isDelta(doc)) return notice('Open a saved Delta file first.');
    const settings = config(doc);
    if (!manual && !settings.get('checkOnSave', true)) return;
    const file = doc.uri.fsPath;
    const target = targetFor(file);
    const packaged = file !== target;
    const documents = packaged ? members(target) : [doc];
    for (const member of documents) invalidate(member);
    if (documents.some(member => member.isDirty)) return notice('Save your Delta changes before checking.');
    const job = {controller: new AbortController()};
    jobs.set(target, job);
    try {
      const problem = await run(settings.get('executablePath', ''), target, job.controller.signal);
      if (jobs.get(target) !== job || doc.isClosed || doc.isDirty) return;
      lastWarning = undefined;
      if (!problem) return notice('Delta check passed.');
      let owner, coords;
      if (problem.span) {
        // Never open paths supplied by a compiler or map a dependency to the caller.
        owner = documents.find(item => isDelta(item) && item.uri.fsPath === problem.span.path);
        if (owner) coords = spanRange(owner, problem.span);
      } else {
        const site = position(problem.message);
        owner = packaged ? site?.module && documents.find(item => isDelta(item) &&
          /^\s*module\s+([\w.]+)/m.exec(item.getText())?.[1] === site.module) : doc;
        if (owner) {
          const [line, start, end] = rangeFor(owner, site);
          coords = [line, start, line, end];
        }
      }
      owner ||= doc;
      coords ||= [0, 0, 0, 0];
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(...coords), problem.message, vscode.DiagnosticSeverity.Error
      );
      diagnostic.source = packaged ? 'Delta package' : 'Delta';
      diagnostic.code = problem.code;
      job.report = owner.uri;
      diagnostics.set(owner.uri, [diagnostic]);
    } catch (error) {
      if (jobs.get(target) !== job) return;
      if (manual || lastWarning !== error.message) window.showWarningMessage(error.message);
      lastWarning = error.message;
    }
  }

  function refresh() {
    for (const target of jobs.keys()) clear(target);
    lastWarning = undefined;
    const seen = new Set();
    for (const doc of workspace.textDocuments.filter(isDelta)) {
      if (!workspace.isTrusted || !config(doc).get('checkOnSave', true)) continue;
      const target = targetFor(doc.uri.fsPath);
      if (!seen.has(target)) inspect(doc);
      seen.add(target);
    }
  }

  context.subscriptions.push(
    diagnostics,
    commands.registerCommand('delta.check', () => inspect(window.activeTextEditor?.document, true)),
    workspace.onDidOpenTextDocument(doc => inspect(doc)),
    workspace.onDidChangeTextDocument(event => {
      // Saving can also emit an empty event when only the dirty flag changes.
      if (event.contentChanges.length) invalidate(event.document);
    }),
    workspace.onDidCloseTextDocument(invalidate),
    workspace.onDidSaveTextDocument(doc => {
      if (doc.uri.scheme === 'file' && path.basename(doc.uri.fsPath) === 'delta.json') {
        return inspect(members(path.dirname(doc.uri.fsPath)).find(isDelta));
      }
      return inspect(doc);
    }),
    workspace.onDidGrantWorkspaceTrust(refresh),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('delta')) refresh();
    }),
    {dispose() { for (const job of jobs.values()) job.controller.abort(); jobs.clear(); }}
  );
  refresh();
}

module.exports = {activate, register};
