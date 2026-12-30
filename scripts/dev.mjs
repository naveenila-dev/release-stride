import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
if (existsSync('.env')) loadEnvFile('.env');
const children = new Set();
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}
process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));

function launch(args, env, name, ipc = false) {
  const child = spawn(process.execPath, args, {
    stdio: ipc ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    env,
  });
  children.add(child);
  child.on('error', (error) => {
    if (!stopping) console.error(`${name} could not start: ${error.message}`);
    stop(1);
  });
  child.on('exit', (code) => {
    children.delete(child);
    if (!stopping) {
      if (name === 'Vite')
        console.error(
          'Frontend stopped. If its port is occupied, choose another with APP_URL=http://localhost:5174 npm run dev.',
        );
      stop(code || 1);
    }
  });
  return child;
}

async function main() {
  const apiPort = Number(process.env.API_PORT || 3001);
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
    throw new Error('API_PORT must be an integer from 1 to 65535.');
  const appUrl = new URL(process.env.APP_URL || 'http://localhost:5173');
  if (
    appUrl.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname) ||
    appUrl.pathname !== '/' ||
    appUrl.search ||
    appUrl.hash ||
    appUrl.username ||
    appUrl.password
  ) {
    throw new Error(
      'For local development, APP_URL must be an HTTP loopback origin, for example http://localhost:5173.',
    );
  }
  const frontendPort = Number(appUrl.port || 80);
  if (
    !Number.isInteger(frontendPort) ||
    frontendPort < 1 ||
    frontendPort > 65535
  )
    throw new Error('APP_URL must use a port from 1 to 65535.');
  if (frontendPort === apiPort)
    throw new Error('APP_URL and API_PORT must use different ports.');
  const env = {
    ...process.env,
    DEMO_MODE: process.env.DEMO_MODE || 'true',
    API_PORT: String(apiPort),
    APP_URL: appUrl.origin,
  };
  const api = launch(
    ['--import', 'tsx', 'src/server/local.ts'],
    env,
    'API',
    true,
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error('Local API did not become ready within 15 seconds.')),
      15000,
    );
    const finish = (action) => {
      clearTimeout(timer);
      action();
    };
    api.on('message', (message) => {
      if (message?.type === 'api-ready') finish(resolve);
    });
    api.once('error', (error) => finish(() => reject(error)));
    api.once('exit', () =>
      finish(() => reject(new Error('Local API stopped before it was ready.'))),
    );
  });
  if (stopping) return;
  // Run Vite directly so stopping this launcher also stops the actual server,
  // rather than only terminating an npx wrapper and leaving its child behind.
  const viteCli = new URL(
    './bin/vite.js',
    import.meta.resolve('vite/package.json'),
  );
  launch(
    [
      fileURLToPath(viteCli),
      '--host',
      appUrl.hostname.replace(/^\[|\]$/g, ''),
      '--port',
      String(frontendPort),
      '--strictPort',
    ],
    env,
    'Vite',
  );
}

main().catch((error) => {
  if (!stopping)
    console.error(`Development server could not start: ${error.message}`);
  stop(1);
});
