import { createServer } from 'node:http';
import { api } from './api.js';
process.env.APP_URL ||= 'http://localhost:5173';
const port = Number(process.env.API_PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('API_PORT must be an integer from 1 to 65535.');
  process.exit(1);
}
const server = createServer(async (req, res) => {
  try {
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of req) {
      bytes += part.length;
      if (bytes > (req.url === '/api/webhooks/github' ? 5_000_000 : 32_768)) {
        res.writeHead(413).end();
        return;
      }
      parts.push(part);
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (value)
        headers.set(key, Array.isArray(value) ? value.join('; ') : value);
    const response = await api(
      new Request(new URL(req.url!, process.env.APP_URL), {
        method: req.method,
        headers,
        ...(parts.length ? { body: Buffer.concat(parts) } : {}),
      }),
    );
    res.statusCode = response.status;
    response.headers.forEach((v, k) => {
      if (k !== 'set-cookie') res.setHeader(k, v);
    });
    if (response.headers.getSetCookie().length)
      res.setHeader('set-cookie', response.headers.getSetCookie());
    res.end(await response.text());
  } catch {
    res.writeHead(500).end('Local server error');
  }
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    const alternative = port < 65535 ? port + 1 : 3001;
    console.error(
      `API port ${port} is already in use. Stop the existing dev process or choose a free port with API_PORT=${alternative} npm run dev.`,
    );
  } else console.error(`Local API could not start: ${error.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`API ready at http://127.0.0.1:${port}`);
  process.send?.({ type: 'api-ready' });
});
