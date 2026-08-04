import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createUpdateService, type ReleaseManifest } from './update.js';

const directories: string[] = [];

function releaseFixture(): { manifest: ReleaseManifest; publicKey: string } {
  const keys = generateKeyPairSync('ed25519');
  const manifest: Omit<ReleaseManifest, 'signature'> = {
    schemaVersion: 1,
    channel: 'stable',
    version: '1.1.0',
    publishedAt: '2026-07-22T00:00:00.000Z',
    notes: 'Improves Windows updates.',
    asset: {
      url: 'https://gitee.com/lycheeuaena/album-vault/releases/download/v1.1.0/Lymage-Portable-1.1.0-win-x64.zip',
      size: 1024,
      sha256: 'a'.repeat(64),
    },
  };
  const canonical = JSON.stringify({
    asset: {
      sha256: manifest.asset.sha256,
      size: manifest.asset.size,
      url: manifest.asset.url,
    },
    channel: manifest.channel,
    notes: manifest.notes,
    publishedAt: manifest.publishedAt,
    schemaVersion: manifest.schemaVersion,
    version: manifest.version,
  });
  return {
    manifest: {
      ...manifest,
      signature: sign(null, Buffer.from(canonical), keys.privateKey).toString('base64'),
    },
    publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function createDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'lymage-update-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('update manifest validation', () => {
  it('accepts a newer manifest only when its Ed25519 signature is valid', async () => {
    const fixture = releaseFixture();
    const service = createUpdateService({
      dataDir: createDirectory(),
      currentVersion: '1.0.0',
      feedUrl: 'https://updates.example.test/stable.json',
      publicKey: fixture.publicKey,
      fetch: async () => new Response(JSON.stringify(fixture.manifest)),
    });

    await expect(service.check()).resolves.toMatchObject({
      state: 'available',
      latestVersion: '1.1.0',
      notes: 'Improves Windows updates.',
    });
  });

  it('rejects a manifest whose signature does not match the release metadata', async () => {
    const fixture = releaseFixture();
    fixture.manifest.notes = 'Tampered update notes.';
    const service = createUpdateService({
      dataDir: createDirectory(),
      currentVersion: '1.0.0',
      feedUrl: 'https://updates.example.test/stable.json',
      publicKey: fixture.publicKey,
      fetch: async () => new Response(JSON.stringify(fixture.manifest)),
    });

    await expect(service.check()).resolves.toMatchObject({
      state: 'error',
      error: 'Update manifest signature is invalid',
    });
  });

  it('does not offer an already installed version as an update', async () => {
    const fixture = releaseFixture();
    fixture.manifest.version = '1.0.0';
    const unsigned = { ...fixture.manifest };
    delete (unsigned as Partial<ReleaseManifest>).signature;
    const canonical = JSON.stringify({
      asset: {
        sha256: unsigned.asset.sha256,
        size: unsigned.asset.size,
        url: unsigned.asset.url,
      },
      channel: unsigned.channel,
      notes: unsigned.notes,
      publishedAt: unsigned.publishedAt,
      schemaVersion: unsigned.schemaVersion,
      version: unsigned.version,
    });
    const keys = generateKeyPairSync('ed25519');
    const manifest = { ...unsigned, signature: sign(null, Buffer.from(canonical), keys.privateKey).toString('base64') };
    const service = createUpdateService({
      dataDir: createDirectory(),
      currentVersion: '1.0.0',
      feedUrl: 'https://updates.example.test/stable.json',
      publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      fetch: async () => new Response(JSON.stringify(manifest)),
    });

    await expect(service.check()).resolves.toMatchObject({ state: 'idle', latestVersion: '1.0.0' });
  });

  it('reports builds without a configured update key as unsupported', () => {
    const service = createUpdateService({ dataDir: createDirectory(), currentVersion: '1.0.0' });
    expect(service.getStatus()).toMatchObject({ state: 'unsupported' });
  });
});
