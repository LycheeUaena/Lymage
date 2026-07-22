import type { FastifyInstance } from 'fastify';

export async function loginRemoteTestClient(
  server: FastifyInstance,
  remoteAddress = '192.168.1.20',
): Promise<string> {
  const username = 'test-owner';
  const password = 'test-password-123';
  const configured = await server.inject({
    method: 'PUT',
    url: '/api/v1/auth/credentials',
    payload: { username, password },
  });
  if (configured.statusCode !== 200) throw new Error('Unable to configure test credentials');
  const login = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress,
    payload: { username, password },
  });
  const setCookie = login.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(';')[0];
  if (login.statusCode !== 200 || !cookie) throw new Error('Unable to create test session');
  return cookie;
}
