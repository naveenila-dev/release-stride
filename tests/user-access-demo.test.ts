import { expect, it } from 'vitest';
import { api } from '../src/server/api.js';

async function call(path: string, data?: unknown, developer = false) {
  return api(
    new Request(`http://localhost:5173/api${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        cookie: developer ? 'demo-role=developer' : 'demo-role=admin',
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
  );
}
it('demonstrates account disabling without pretending local role cookies are real OAuth sessions', async () => {
  await call('/me', undefined, true);
  const users = await (await call('/users')).json();
  const user = users.find(
    (entry: any) => entry.email === 'developer@example.com',
  );
  expect(
    users.find((entry: any) => entry.email === 'admin@example.com')
      .bootstrapAdmin,
  ).toBe(true);
  const disabled = await call('/users/access', {
    email: user.email,
    action: 'disable',
    version: user.version,
  });
  expect(await disabled.json()).toEqual({ ok: true, simulated: true });
  expect((await call('/me', undefined, true)).status).toBe(401);
  expect((await call('/me')).status).toBe(200);
  const updated = (await (await call('/users')).json()).find(
    (entry: any) => entry.email === user.email,
  );
  expect(
    (
      await call('/users/access', {
        email: user.email,
        action: 'enable',
        version: updated.version,
      })
    ).status,
  ).toBe(200);
  expect((await call('/me', undefined, true)).status).toBe(200);
});
