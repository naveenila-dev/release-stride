import { expect, it, vi } from 'vitest';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
vi.mock('../src/server/config.js', () => ({
  demo: false,
  config: async () => ({}),
}));
vi.mock('../src/server/auth.js', () => ({
  currentUser: async () => ({
    id: 'admin',
    email: 'admin@example.com',
    role: 'admin',
  }),
  authRoute: vi.fn(),
}));
import { api } from '../src/server/api.js';
import { resetDemo } from '../src/server/demo.js';
import { replaceDemoState } from '../src/server/store.js';
it('does not expose scenario reads or resets outside demo mode, even to an admin', async () => {
  const send = vi
    .spyOn(DynamoDBDocumentClient.prototype, 'send')
    .mockImplementation(() => {
      throw new Error('Unexpected AWS access');
    });
  try {
    for (const method of ['GET', 'POST']) {
      const response = await api(
        new Request('http://localhost:5173/api/demo-scenario', {
          method,
          headers: {
            origin: 'http://localhost:5173',
            'content-type': 'application/json',
          },
          ...(method === 'POST' ? { body: '{"scenario":"conflict"}' } : {}),
        }),
      );
      expect(response.status).toBe(404);
    }
    expect(() => resetDemo('conflict')).toThrow('Route not found');
    expect(() => replaceDemoState([], 0)).toThrow('Route not found');
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});
