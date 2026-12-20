import fs from 'node:fs';
import path from 'node:path';

const workerSrc = path.resolve('server/sandbox/sqlWorker.mjs');
const workerDest = path.resolve('dist/server/server/sandbox/sqlWorker.mjs');
fs.mkdirSync(path.dirname(workerDest), { recursive: true });
fs.copyFileSync(workerSrc, workerDest);
console.log('Copied sqlWorker.mjs to dist/server/server/sandbox/sqlWorker.mjs');
