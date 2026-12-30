import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { PreviewError, PreviewSessions } from './sessions.js';

const mime: Record<string, string> = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
  yml: 'text/yaml',
};
const error = (status: number, message: string) =>
  Response.json({ error: message }, { status });
export function createPreview(options: {
  origin: string;
  webDirectory: string;
  workerFile: URL;
  maxSessions?: number;
  ttlMs?: number;
  now?: () => number;
}) {
  const origin = new URL(options.origin);
  if (
    origin.origin !== options.origin ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
    )
  )
    throw new Error(
      'Preview origin must be an HTTPS origin or HTTP loopback origin.',
    );
  const sessions = new PreviewSessions(options);
  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== options.origin)
      return error(403, 'Request origin is not allowed.');
    if (!['GET', 'HEAD', 'POST'].includes(request.method))
      return error(405, 'Method is not supported in preview.');
    if (
      request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') &&
        request.headers.get('origin') !== options.origin)
    )
      return error(403, 'Request origin is not allowed.');
    if (url.pathname === '/api/health' && request.method === 'GET')
      return Response.json({ status: 'ok', simulated: true, preview: true });
    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'HEAD') return error(405, 'Use GET in preview.');
      if (
        url.pathname.startsWith('/api/auth/') ||
        url.pathname.startsWith('/api/webhooks/')
      )
        return error(404, 'Live integrations are unavailable in preview.');
      if (request.method === 'POST') {
        if (request.headers.get('origin') !== options.origin)
          return error(403, 'Request origin is not allowed.');
        if (
          !request.headers.get('content-type')?.startsWith('application/json')
        )
          return error(415, 'Use application/json.');
        if ((await request.clone().arrayBuffer()).byteLength > 32_768)
          return error(413, 'Request too large.');
      }
      return sessions.request(request);
    }
    if (request.method === 'POST')
      return error(405, 'Method is not supported in preview.');
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!(
      file === 'index.html' ||
      /^assets\/[A-Za-z0-9_-]+\.(js|css)$/.test(file) ||
      /^branding\/release-stride(-logo)?\.svg$/.test(file) ||
      file === 'examples/first-release-ci.yml'
    ))
      return error(404, 'File not found.');
    try {
      const root = await realpath(options.webDirectory);
      const path = await realpath(resolve(root, file));
      if (!path.startsWith(root + sep) || (await stat(path)).size > 2_000_000)
        return error(404, 'File not found.');
      return new Response(
        request.method === 'HEAD' ? null : await readFile(path),
        {
          headers: {
            'Content-Type':
              mime[file.split('.').pop()!] ?? 'application/octet-stream',
          },
        },
      );
    } catch {
      return error(404, 'File not found.');
    }
  }
  return {
    async handle(request: Request) {
      let response: Response;
      try {
        response = await route(request);
      } catch (cause) {
        response =
          cause instanceof PreviewError
            ? error(cause.status, cause.message)
            : error(500, 'Preview is unavailable. Reload and retry.');
      }
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('X-Content-Type-Options', 'nosniff');
      response.headers.set('Referrer-Policy', 'no-referrer');
      response.headers.set('X-Frame-Options', 'DENY');
      response.headers.set('X-Robots-Tag', 'noindex, nofollow');
      response.headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      );
      if (response.status === 503 || response.status === 429)
        response.headers.set('Retry-After', '60');
      return response;
    },
    close: () => sessions.close(),
  };
}
