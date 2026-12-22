'use strict';
const {spawnSync} = require('node:child_process');
const {existsSync, readdirSync} = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const python = process.env.AGENT_TEST_PYTHON || path.join(root, '.venv/bin/python');
function run(command, args) {
  const result = spawnSync(command, args, {cwd: root, stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Always exercise the tests shipped with the source checkout.
run(python, ['-m', 'unittest', 'discover', '-s', 'scripts', '-p', 'verify_*.py']);
const shipped = readdirSync(path.join(root, 'scripts'))
  .filter(name => /^test_.*\.cjs$/.test(name)).sort().map(name => path.join('scripts', name));
run(process.execPath, ['--test', ...shipped]);

// Some development environments also provide the untracked JavaScript suite.
const directory = path.join(root, 'tests');
const files = existsSync(directory) ? readdirSync(directory)
  .filter(name => /^test_.*\.js$/.test(name)).sort().map(name => path.join(directory, name)) : [];
const args = process.argv.slice(2);
if (files.length || args.length) run(process.execPath, ['--test', ...args, ...files]);
