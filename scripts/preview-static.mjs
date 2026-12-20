import { spawn } from 'node:child_process';

const child = spawn('npx', ['vite', 'preview', '--config', 'client/vite.config.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    VITE_STATIC_MODE: 'true',
  },
});

child.on('exit', (code) => process.exit(code ?? 0));
