import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
if (existsSync('.env')) loadEnvFile('.env');
const env = { ...process.env, DEMO_MODE: process.env.DEMO_MODE || 'true' };
const apiArgs = ['--import', 'tsx', 'src/server/local.ts'];
const children = [spawn(process.execPath, apiArgs, { stdio: 'inherit', env }), spawn('npx', ['vite'], { stdio: 'inherit', env })];
let stopping = false;
function stop(code = 0) { if (stopping) return; stopping = true; for (const child of children) child.kill('SIGTERM'); process.exitCode = code; }
process.on('SIGINT', () => stop()); process.on('SIGTERM', () => stop());
for (const child of children) child.on('exit', code => stop(code || 0));
