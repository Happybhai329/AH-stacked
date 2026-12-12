import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function runProcess(label, cmd, args, cwd) {
  const isWin = process.platform === 'win32';
  const child = spawn(isWin ? 'cmd.exe' : cmd, isWin ? ['/c', cmd, ...args] : args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env },
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[${label}] exited with code ${code}`);
    }
  });
  return child;
}

console.log('Starting Prime Academic Manager (Unified Express server + Next.js frontend)...');
const serverProc = runProcess('server', 'node', ['server/index.js'], ROOT);
const frontendProc = runProcess('frontend', 'npm', ['run', 'dev'], path.join(ROOT, 'apps', 'frontend'));

function shutdown() {
  serverProc.kill();
  frontendProc.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
