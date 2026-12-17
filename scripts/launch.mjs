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

const script = mode === 'static' ? 'static_data.py' : 'prepare.py';
run(python, [...args, 'scripts/' + script, ...process.argv.slice(3)]);
