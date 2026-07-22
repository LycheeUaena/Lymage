import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '@albumvault/config';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { buildServer } from './app.js';

const config: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 1,
};
const remoteAddress = '192.168.1.25';

describe('LAN authentication', () => {
  let directory: string;
  let connection: DbConnection;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'albumvault-auth-'));
    connection = createConnection(directory);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(async () => {
    connection.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('lets the server machine configure credentials without requiring login', async () => {
    const server = buildServer(config, connection);
    const initial = await server.inject({ method: 'GET', url: '/api/v1/auth/status' });
    expect(initial.json()).toMatchObject({
      localAccess: true,
      requiresLogin: false,
      authenticated: true,
      configured: false,
    });

    const configured = await server.inject({
      method: 'PUT',
      url: '/api/v1/auth/credentials',
      payload: { username: 'owner', password: 'correct horse battery staple' },
    });
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toMatchObject({ configured: true, username: 'owner' });
    await server.close();
  });

  it('denies unconfigured and unauthenticated LAN access by default', async () => {
    const server = buildServer(config, connection);
    const status = await server.inject({
      method: 'GET',
      url: '/api/v1/auth/status',
      remoteAddress,
    });
    expect(status.json()).toMatchObject({
      localAccess: false,
      requiresLogin: true,
      authenticated: false,
      configured: false,
      username: null,
    });

    const protectedResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/system/capabilities',
      remoteAddress,
    });
    expect(protectedResponse.statusCode).toBe(401);
    expect(protectedResponse.json()).toMatchObject({ code: 'AUTH_REQUIRED' });

    const login = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      payload: { username: 'owner', password: 'anything' },
    });
    expect(login.statusCode).toBe(503);
    expect(login.json()).toMatchObject({ code: 'AUTH_NOT_CONFIGURED' });
    await server.close();
  });

  it('creates a cookie session and invalidates it when credentials change', async () => {
    const server = buildServer(config, connection);
    await server.inject({
      method: 'PUT',
      url: '/api/v1/auth/credentials',
      payload: { username: 'owner', password: 'correct horse battery staple' },
    });

    const badLogin = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      payload: { username: 'owner', password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);
    expect(badLogin.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const login = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      payload: { username: 'owner', password: 'correct horse battery staple' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ authenticated: true, username: 'owner' });
    const setCookie = login.headers['set-cookie'];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(';')[0];
    expect(cookie).toMatch(/^albumvault_session=/);

    const authenticated = await server.inject({
      method: 'GET',
      url: '/api/v1/system/capabilities',
      remoteAddress,
      headers: { cookie: cookie! },
    });
    expect(authenticated.statusCode).toBe(200);

    const remoteCredentialChange = await server.inject({
      method: 'PUT',
      url: '/api/v1/auth/credentials',
      remoteAddress,
      headers: { cookie: cookie! },
      payload: { username: 'intruder', password: 'another secure password' },
    });
    expect(remoteCredentialChange.statusCode).toBe(403);

    await server.inject({
      method: 'PUT',
      url: '/api/v1/auth/credentials',
      payload: { username: 'owner2', password: 'another secure password' },
    });
    const invalidated = await server.inject({
      method: 'GET',
      url: '/api/v1/system/capabilities',
      remoteAddress,
      headers: { cookie: cookie! },
    });
    expect(invalidated.statusCode).toBe(401);
    await server.close();
  });
});
