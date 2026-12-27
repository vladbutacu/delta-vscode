# Delta Language Support for VS Code

Open a `.delta` file to highlight [Delta](https://github.com/vladbutacu/delta) code with your current theme. Type `dmain` and choose **Delta program** from completions to start a file. Save it to see compiler errors in **Problems**.

```delta
module Main

pub fn main() -> Duration {
  if true { 250ms } else { 1ms }
}
```

Try replacing `250ms` with `250`. Delta distinguishes a duration from an integer. Restore the suffix and save again to clear the error.

## Install

1. Download the VSIX from a passing [Actions run](https://github.com/vladbutacu/delta-vscode/actions). Extract the artifact ZIP if necessary.
2. In VS Code 1.90 or later, open the Command Palette, select **Extensions: Install from VSIX…** and select the file.
3. For diagnostics, install the [Delta CLI](https://github.com/vladbutacu/delta#try-it) with `delta check --json` support. If your terminal and editor have different paths, or you use Git Delta, set **Delta: Executable Path** in User Settings to the absolute path of the language CLI.

Highlighting, bracket pairing, line comments and snippets work without the CLI and in Restricted Mode. Use `dfn`, `drecord` and `dmatch` for a function, record and Result match.

## Check a file

In trusted workspaces the extension invokes `delta check --json` on opening and saving a file. It never runs the program. A sibling `delta.json` selects a package check so imports and pinned dependencies are verified together. Save pending changes first. Turn off `delta.checkOnSave` to use only **Delta: Check Current File**.

Delta reports the first error. Its current JSON protocol supplies positions in message text. The extension highlights the reported position where possible. If a package diagnostic cannot be mapped to an open module, look at the beginning of the initiating file and read the complete compiler message. Checks require a saved file and a CLI on the machine running the extension host.

## Develop

Use Node.js 24. Run `npm ci --ignore-scripts`, then `npm test` and `npm run package`. Set `DELTA_CLI` to an absolute executable path for the real compiler test. The build uses VS Code's packaging tool. The extension has no runtime npm dependencies.
