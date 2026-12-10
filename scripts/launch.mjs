import { spawn } from 'node:child_process';

const mode = process.argv[2];
const python = process.platform === 'win32' ? 'py' : 'python3';
const args = process.platform === 'win32' ? ['-3'] : [];
const children = [];

function run(executable, parameters) {
  const child = spawn(executable, parameters, { stdio: 'inherit' });
  children.push(child);
  child.on('error', error => stop(1, error.message));
  child.on('exit', code => stop(code ?? 0));
}

function stop(code, message) {
  if (message) console.error(message);
  for (const child of children) child.kill();
  process.exit(code);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

if (mode === 'prepare') {
  run(python, [...args, 'scripts/prepare.py', ...process.argv.slice(3)]);
} else if (mode === 'dev') {
  run(python, [...args, 'scripts/serve.py', '--port', '4174']);
  run(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1']);
} else {
  run(python, [...args, 'scripts/serve.py', ...process.argv.slice(3)]);
}
