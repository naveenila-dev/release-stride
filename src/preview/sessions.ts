import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';

type Reply = {
  id: number;
  status: number;
  headers: [string, string][];
  body: string;
};
type Pending = {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Session = {
  worker: Worker;
  expiresAt: number;
  mutations: number;
  pending: Map<number, Pending>;
};
export class PreviewError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export class PreviewSessions {
  private sessions = new Map<string, Session>();
  private sequence = 0;
  private sweepTimer: ReturnType<typeof setInterval>;
  readonly cookieName: string;
  constructor(
    private options: {
      origin: string;
      workerFile: URL;
      maxSessions?: number;
      ttlMs?: number;
      now?: () => number;
    },
  ) {
    this.cookieName = options.origin.startsWith('https:')
      ? '__Host-release-stride-preview'
      : 'release-stride-preview';
    this.sweepTimer = setInterval(() => this.expire(), 30_000);
    this.sweepTimer.unref();
  }
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private remove(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new PreviewError(409, 'Preview session ended. Reload to start again.'),
      );
    }
    session.pending.clear();
    void session.worker.terminate();
  }
  private expire() {
    for (const [id, session] of this.sessions)
      if (session.expiresAt <= this.now()) this.remove(id);
  }
  cookie(id: string) {
    const maxAge = Math.max(
      0,
      Math.floor(
        ((this.sessions.get(id)?.expiresAt ?? this.now()) - this.now()) / 1000,
      ),
    );
    return `${this.cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${this.options.origin.startsWith('https:') ? '; Secure' : ''}`;
  }
  async request(request: Request): Promise<Response> {
    const body = request.method === 'GET' ? undefined : await request.text();
    this.expire();
    const cookies =
      request.headers
        .get('cookie')
        ?.split(';')
        .map((part) => part.trim()) ?? [];
    let id =
      cookies
        .find((part) => part.startsWith(`${this.cookieName}=`))
        ?.slice(this.cookieName.length + 1) ?? '';
    let session = this.sessions.get(id);
    if (!session) {
      // Never execute a stale mutation against freshly reset fixtures.
      if (request.method !== 'GET')
        throw new PreviewError(
          409,
          'Preview session expired. Reload before making changes.',
        );
      if (this.sessions.size >= (this.options.maxSessions ?? 4))
        throw new PreviewError(
          503,
          'The preview is full. Try again in a few minutes.',
        );
      id = randomBytes(32).toString('hex');
      const worker = new Worker(this.options.workerFile, {
        execArgv: [],
        env: {
          DEMO_MODE: 'true',
          PREVIEW_MODE: 'true',
          APP_URL: this.options.origin,
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_CONFIG_FILE: '/dev/null',
          AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
        },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      });
      session = {
        worker,
        expiresAt: this.now() + (this.options.ttlMs ?? 30 * 60_000),
        mutations: 0,
        pending: new Map(),
      };
      this.sessions.set(id, session);
      const current = session;
      worker.on('message', (reply: Reply) => {
        const pending = current.pending.get(reply.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        current.pending.delete(reply.id);
        pending.resolve(reply);
      });
      worker.on('error', () => this.remove(id));
      worker.on('exit', () => this.remove(id));
    }
    if (session.pending.size >= 8)
      throw new PreviewError(429, 'Too many preview requests. Wait and retry.');
    if (request.method !== 'GET' && ++session.mutations > 200) {
      this.remove(id);
      throw new PreviewError(
        409,
        'Preview interaction limit reached. Reload to start again.',
      );
    }
    const url = new URL(request.url);
    if (url.pathname === '/api/preview/reset' && request.method === 'POST') {
      this.remove(id);
      const headers = new Headers();
      const secure = this.options.origin.startsWith('https:') ? '; Secure' : '';
      headers.append(
        'Set-Cookie',
        `${this.cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
      );
      headers.append(
        'Set-Cookie',
        `demo-role=admin; Path=/; HttpOnly; SameSite=Strict${secure}`,
      );
      return Response.json({ ok: true }, { headers });
    }
    const requestId = ++this.sequence;
    const reply = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => this.remove(id), 10_000);
      session.pending.set(requestId, { resolve, reject, timer });
      const headers: Record<string, string> = {};
      for (const name of ['origin', 'content-type']) {
        const value = request.headers.get(name);
        if (value) headers[name] = value;
      }
      // Other host cookies, including live sign-in cookies, never enter a worker.
      headers.cookie = cookies.includes('demo-role=developer')
        ? 'demo-role=developer'
        : 'demo-role=admin';
      session.worker.postMessage({
        id: requestId,
        path: url.pathname + url.search,
        method: request.method,
        headers,
        body,
      });
    });
    const headers = new Headers(reply.headers);
    if (headers.has('set-cookie'))
      headers.set(
        'set-cookie',
        headers.get('set-cookie')!.replace('SameSite=Lax', 'SameSite=Strict') +
          (this.options.origin.startsWith('https:') ? '; Secure' : ''),
      );
    headers.append('set-cookie', this.cookie(id));
    const output =
      url.pathname === '/api/me' && reply.status === 200
        ? JSON.stringify({
            ...JSON.parse(reply.body),
            preview: true,
            previewExpiresAt: new Date(session.expiresAt).toISOString(),
          })
        : reply.body;
    return new Response(output, { status: reply.status, headers });
  }
  async close() {
    clearInterval(this.sweepTimer);
    const workers = [...this.sessions.values()].map(
      (session) => session.worker,
    );
    for (const id of this.sessions.keys()) this.remove(id);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
