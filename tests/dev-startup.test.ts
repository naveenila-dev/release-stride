import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
type Exit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
};
type Development = {
  child: ChildProcess;
  exited: Promise<Exit>;
  output: () => string;
};

async function listen(host: string, port = 0) {
  const server = createServer((_request, response) =>
    response.end('test-owned listener'),
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return { server, port: (server.address() as { port: number }).port };
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

async function freePort(host: string, excluded?: number) {
  let port: number;
  do {
    const reserved = await listen(host);
    port = reserved.port;
    await close(reserved.server);
  } while (port === excluded);
  return port;
}

function start(apiPort: number, appUrl: string): Development {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DEMO_MODE: 'true',
    API_PORT: String(apiPort),
    APP_URL: appUrl,
  };
  delete env.AWS_LAMBDA_FUNCTION_NAME;
  const child = spawn(process.execPath, ['scripts/dev.mjs'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let output = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr!.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise<Exit>((resolve) => {
    child.once('error', (error) =>
      resolve({ code: null, signal: null, error }),
    );
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, exited, output: () => output };
}

async function waitForExit(run: Development, milliseconds = 12_000) {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const exit = await Promise.race([
      run.exited,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`Development launcher did not exit.\n${run.output()}`),
            ),
          milliseconds,
        );
      }),
    ]);
    if (exit.error) throw exit.error;
    return exit;
  } finally {
    clearTimeout(timer!);
  }
}

async function cleanup(run: Development) {
  if (run.child.exitCode === null && run.child.signalCode === null)
    run.child.kill('SIGTERM');
  try {
    await waitForExit(run, 5_000);
  } finally {
    // Only terminate descendants belonging to this test if startup/shutdown failed.
    // A detached group lets a failing regression test avoid leaving Vite behind.
    if (process.platform !== 'win32' && run.child.pid) {
      try {
        process.kill(-run.child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    } else if (run.child.exitCode === null && run.child.signalCode === null)
      run.child.kill('SIGKILL');
  }
}

async function waitForHealth(run: Development, origin: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (run.child.exitCode !== null || run.child.signalCode !== null) {
      throw new Error(
        `Development launcher exited before becoming ready.\n${run.output()}`,
      );
    }
    try {
      const response = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok && (await response.json()).status === 'ok') return;
    } catch {
      /* Wait for both the API and frontend startup. */
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Development server did not become ready at ${origin}.\n${run.output()}`,
  );
}

async function expectPortReleased(host: string, port: number) {
  const probe = await listen(host, port);
  await close(probe.server);
}

describe('local development startup', () => {
  it('rejects a random frontend port before starting either server', async () => {
    const apiPort = await freePort('127.0.0.1');
    const run = start(apiPort, 'http://localhost:0');
    try {
      expect((await waitForExit(run)).code).not.toBe(0);
      expect(run.output()).toMatch(/APP_URL.*port.*1.*65535/);
      await expectPortReleased('127.0.0.1', apiPort);
    } finally {
      await cleanup(run);
    }
  }, 15_000);

  it('reports an occupied API port without terminating the existing listener', async () => {
    const occupied = await listen('127.0.0.1');
    const frontendPort = await freePort('localhost', occupied.port);
    const run = start(occupied.port, `http://localhost:${frontendPort}`);
    try {
      expect((await waitForExit(run)).code).not.toBe(0);
      expect(run.output()).toMatch(/API port .*already in use/i);
      expect(run.output()).not.toMatch(
        /Unhandled 'error' event|node:events:\d+/,
      );
      const response = await fetch(`http://127.0.0.1:${occupied.port}`, {
        signal: AbortSignal.timeout(1_000),
      });
      expect(await response.text()).toBe('test-owned listener');
      await expectPortReleased('localhost', frontendPort);
    } finally {
      try {
        await cleanup(run);
      } finally {
        await close(occupied.server);
      }
    }
  }, 25_000);

  it('cleans up its API when the frontend port is occupied', async () => {
    const occupied = await listen('localhost');
    const apiPort = await freePort('127.0.0.1', occupied.port);
    const run = start(apiPort, `http://localhost:${occupied.port}`);
    try {
      expect((await waitForExit(run)).code).not.toBe(0);
      expect(run.output()).toMatch(/port.*already in use/i);
      await expectPortReleased('127.0.0.1', apiPort);
      const response = await fetch(`http://localhost:${occupied.port}`, {
        signal: AbortSignal.timeout(1_000),
      });
      expect(await response.text()).toBe('test-owned listener');
    } finally {
      try {
        await cleanup(run);
      } finally {
        await close(occupied.server);
      }
    }
  }, 25_000);

  it.each<NodeJS.Signals>(['SIGTERM', 'SIGINT'])(
    'uses custom ports consistently and releases both on %s',
    async (signal) => {
      const apiPort = await freePort('127.0.0.1');
      const frontendPort = await freePort('localhost', apiPort);
      const appUrl = `http://localhost:${frontendPort}`;
      const apiUrl = `http://127.0.0.1:${apiPort}`;
      const run = start(apiPort, appUrl);
      try {
        await Promise.all([
          waitForHealth(run, apiUrl),
          waitForHealth(run, appUrl),
        ]);
        const name = `Port isolation ${randomUUID()}`;
        const mutation = await fetch(`${apiUrl}/api/organization`, {
          method: 'POST',
          headers: { origin: appUrl, 'content-type': 'application/json' },
          body: JSON.stringify({ name, logoUrl: '', version: 0 }),
          signal: AbortSignal.timeout(2_000),
        });
        expect(mutation.status).toBe(200);
        const proxied = await fetch(`${appUrl}/api/organization`, {
          signal: AbortSignal.timeout(2_000),
        });
        expect(proxied.status).toBe(200);
        // This distinct value proves Vite reaches this API, not another instance on 3001.
        expect((await proxied.json()).name).toBe(name);
        const role = await fetch(`${appUrl}/api/demo-role`, {
          method: 'POST',
          headers: { origin: appUrl, 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'developer' }),
          signal: AbortSignal.timeout(2_000),
        });
        expect(role.status).toBe(200);
        expect(role.headers.get('set-cookie')).toContain('demo-role=developer');
        run.child.kill(signal);
        await waitForExit(run);
        await Promise.all([
          expectPortReleased('127.0.0.1', apiPort),
          expectPortReleased('localhost', frontendPort),
        ]);
      } finally {
        await cleanup(run);
      }
    },
    30_000,
  );
});
