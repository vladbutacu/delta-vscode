'use strict';

const {execFile} = require('node:child_process');
const fs = require('node:fs');
const {homedir} = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');

const execute = promisify(execFile);

// A broken or inaccessible manifest must never silently turn a package
// into an unrelated single-file check. Leave validation to the compiler.
function targetFor(file) {
  const folder = path.dirname(file);
  try {
    fs.lstatSync(path.join(folder, 'delta.json'));
    return folder;
  } catch (error) {
    return error.code === 'ENOENT' ? file : folder;
  }
}

async function check(executable, target, signal) {
  if (executable && !path.isAbsolute(executable)) {
    throw new Error('Set delta.executablePath to an absolute path or leave it empty.');
  }
  let output;
  let ok = true;
  try {
    output = await execute(executable || 'delta', ['check', '--json', target], {
      signal, cwd: homedir(), windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024
    });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') {
      throw new Error('Cannot start Delta. Install the Delta language CLI or set delta.executablePath.');
    }
    if (error.killed) throw new Error('Delta check timed out or was interrupted.');
    if (error.code !== 1) throw new Error('Delta check failed. Verify that delta.executablePath points to the Delta language CLI with --json support.');
    output = error;
    ok = false;
  }
  let result;
  try {
    result = JSON.parse(ok ? output.stdout : output.stderr);
  } catch {
    // Older versions and unrelated tools named delta may emit plain text.
  }
  if (result?.schema !== 'delta.cli/1' || result.command !== 'check' ||
      result.path !== target || result.ok !== ok ||
      (ok ? output.stderr.trim() : output.stdout.trim()) ||
      (!ok && (typeof result.diagnostic?.code !== 'string' ||
               typeof result.diagnostic.message !== 'string'))) {
    throw new Error('Unexpected Delta response. Set delta.executablePath to the Delta language CLI with delta.cli/1 support.');
  }
  return ok ? null : result.diagnostic;
}

// Older compilers only supply a location in the message.
function position(message) {
  const match = /^(?:file (\d+) — |([\w.]+) )?(\d+):(\d+)(?: |$)/u.exec(message);
  if (!match) return null;
  return {file: Number(match[1]), module: match[2], line: Number(match[3]), column: Number(match[4])};
}

function rangeFor(document, site) {
  const line = site?.line - 1;
  if (!(line >= 0 && line < document.lineCount && site.column >= 1)) return [0, 0, 0];
  const text = document.lineAt(line).text;
  // Delta columns count Unicode scalars. VS Code offsets count UTF-16 units.
  const chars = Array.from(text);
  const start = chars.slice(0, site.column - 1).join('').length;
  const length = /^\w+/u.exec(text.slice(start))?.[0].length || chars[site.column - 1]?.length || 0;
  return [line, start, start + length];
}

function spanRange(document, span) {
  function offset(point) {
    if (!Number.isSafeInteger(point?.line) || !Number.isSafeInteger(point.column) ||
        point.line < 1 || point.line > document.lineCount || point.column < 1) return null;
    const chars = Array.from(document.lineAt(point.line - 1).text);
    if (point.column > chars.length + 1) return null;
    return [point.line - 1, chars.slice(0, point.column - 1).join('').length];
  }
  const start = offset(span.start);
  const end = offset(span.end);
  if (!start || !end || start[0] > end[0] ||
      (start[0] === end[0] && start[1] > end[1])) return [0, 0, 0, 0];
  return [...start, ...end];
}

module.exports = {check, spanRange, position, rangeFor, targetFor};
