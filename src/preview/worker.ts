import { parentPort } from 'node:worker_threads';

if (
  !parentPort ||
  process.env.DEMO_MODE !== 'true' ||
  process.env.PREVIEW_MODE !== 'true' ||
  process.env.AWS_LAMBDA_FUNCTION_NAME
)
  throw new Error('Preview worker requires isolated simulation.');
// The parent supplies a fresh environment, without operator credentials or NODE_OPTIONS.
// Auth and webhook entry points are blocked in the parent, before reaching this API.
globalThis.fetch = async () => {
  throw new Error('Outbound fetch is unavailable in preview.');
};
async function start() {
  const { api } = await import('../server/api.js');
  parentPort!.on('message', async ({ id, path, method, headers, body }) => {
    try {
      const response = await api(
        new Request(new URL(path, process.env.APP_URL), {
          method,
          headers,
          ...(body ? { body } : {}),
        }),
      );
      parentPort!.postMessage({
        id,
        status: response.status,
        headers: [...response.headers],
        body: await response.text(),
      });
    } catch {
      parentPort!.postMessage({
        id,
        status: 500,
        headers: [],
        body: JSON.stringify({
          error: 'Preview request failed. Reload to start again.',
        }),
      });
    }
  });
}
void start();
