import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPreview } from './server.js';

// Standalone production-build runtime. No .env loader, Vite, AWS configuration or
// live integration credentials are passed into the simulation workers.
const port = Number(process.env.PREVIEW_PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('PREVIEW_PORT must be an integer from 1 to 65535.');
const origin = process.env.PREVIEW_ORIGIN || `http://localhost:${port}`;
const preview = createPreview({
  origin,
  webDirectory: join(__dirname, '..', 'web'),
  workerFile: pathToFileURL(join(__dirname, 'worker.cjs')),
});
const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of incoming) {
      bytes += chunk.length;
      if (bytes > 32_768) {
        outgoing.writeHead(413, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      chunks.push(chunk);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers))
      if (value)
        headers.set(name, Array.isArray(value) ? value.join('; ') : value);
    const response = await preview.handle(
      new Request(new URL(incoming.url!, origin), {
        method: incoming.method,
        headers,
        ...(bytes ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    outgoing.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (name !== 'set-cookie') outgoing.setHeader(name, value);
    });
    if (response.headers.getSetCookie().length)
      outgoing.setHeader('set-cookie', response.headers.getSetCookie());
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing
      .writeHead(500, { 'Cache-Control': 'no-store' })
      .end('Preview request failed.');
  }
});
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.on('error', () => {
  console.error(
    'Preview server could not listen. Check the configured host and port.',
  );
  void preview.close();
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
    void preview.close();
  });
server.listen(port, process.env.PREVIEW_HOST || '127.0.0.1', () =>
  console.log(
    `SIMULATED PREVIEW at ${origin}. Visitor state expires after 30 minutes. No live integrations.`,
  ),
);
