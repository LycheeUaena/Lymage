import { createHash, verify } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VERSION } from '@albumvault/config';
import type { UpdateStatus } from '@albumvault/contracts';

const MANIFEST_SCHEMA_VERSION = 1;
const MAX_MANIFEST_BYTES = 128 * 1024;

export interface ReleaseManifest {
  schemaVersion: number;
  channel: 'stable';
  version: string;
  publishedAt: string;
  notes: string;
  asset: {
    url: string;
    size: number;
    sha256: string;
  };
  signature: string;
}

export interface UpdateServiceOptions {
  dataDir: string;
  feedUrl?: string;
  publicKey?: string;
  currentVersion?: string;
  fetch?: typeof globalThis.fetch;
  onApply?: (update: { archivePath: string; version: string }) => void;
}

interface RuntimeUpdateConfig {
  feedUrl?: string;
  publicKey?: string;
}

export function loadRuntimeUpdateConfig(configPath = process.env.ALBUMVAULT_UPDATE_CONFIG): RuntimeUpdateConfig {
  if (!configPath) {
    return {
      feedUrl: process.env.ALBUMVAULT_UPDATE_FEED_URL,
      publicKey: process.env.ALBUMVAULT_UPDATE_PUBLIC_KEY,
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as RuntimeUpdateConfig;
    return { feedUrl: parsed.feedUrl, publicKey: parsed.publicKey };
  } catch {
    return {};
  }
}
export interface UpdateService {
  getStatus(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  download(): Promise<UpdateStatus>;
  apply(): Promise<UpdateStatus>;
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
    if (!match) throw new Error('Release version must use major.minor.patch format');
    return match.slice(1).map(Number);
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  for (let index = 0; index < leftParts.length; index++) {
    const difference = leftParts[index]! - rightParts[index]!;
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function canonicalManifest(manifest: Omit<ReleaseManifest, 'signature'>): string {
  return JSON.stringify({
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
}

function parseManifest(value: unknown): ReleaseManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Update manifest is invalid');
  const manifest = value as Partial<ReleaseManifest>;
  if (
    manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    manifest.channel !== 'stable' ||
    typeof manifest.version !== 'string' ||
    typeof manifest.publishedAt !== 'string' ||
    typeof manifest.notes !== 'string' ||
    typeof manifest.signature !== 'string' ||
    !manifest.asset ||
    typeof manifest.asset !== 'object' ||
    typeof manifest.asset.url !== 'string' ||
    typeof manifest.asset.size !== 'number' ||
    typeof manifest.asset.sha256 !== 'string'
  ) {
    throw new Error('Update manifest is incomplete');
  }
  compareVersions(manifest.version, manifest.version);
  if (!Number.isSafeInteger(manifest.asset.size) || manifest.asset.size < 1) {
    throw new Error('Update manifest contains an invalid asset size');
  }
  if (!/^[a-f0-9]{64}$/i.test(manifest.asset.sha256)) {
    throw new Error('Update manifest contains an invalid SHA-256');
  }
  if (Number.isNaN(new Date(manifest.publishedAt).valueOf())) {
    throw new Error('Update manifest contains an invalid publication date');
  }
  if (new URL(manifest.asset.url).protocol !== 'https:') {
    throw new Error('Update downloads must use HTTPS');
  }
  return manifest as ReleaseManifest;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function archivePath(dataDir: string, version: string): string {
  return join(dataDir, 'updates', `Lymage-Update-${version}-win-x64.zip`);
}

export function createUpdateService(options: UpdateServiceOptions): UpdateService {
  const currentVersion = options.currentVersion ?? VERSION;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const feedUrl = options.feedUrl?.trim();
  const configuredKey = options.publicKey?.trim();
  const publicKey = configuredKey?.startsWith('REPLACE_WITH_') ? undefined : configuredKey;
  let manifest: ReleaseManifest | null = null;
  let status: UpdateStatus = {
    currentVersion,
    state: feedUrl && publicKey ? 'idle' : 'unsupported',
    latestVersion: null,
    notes: null,
    publishedAt: null,
    downloadSize: null,
    error: feedUrl && publicKey ? null : 'Update feed is not configured for this build',
  };

  const setStatus = (next: Partial<UpdateStatus>): UpdateStatus => {
    status = { ...status, ...next };
    return status;
  };

  const assertConfigured = (): void => {
    if (!feedUrl || !publicKey) throw new Error('Update feed is not configured for this build');
  };

  const verifyManifest = (candidate: ReleaseManifest): void => {
    const { signature, ...signed } = candidate;
    const signatureBuffer = Buffer.from(signature, 'base64');
    if (
      signatureBuffer.length === 0 ||
      !verify(null, Buffer.from(canonicalManifest(signed)), publicKey!, signatureBuffer)
    ) {
      throw new Error('Update manifest signature is invalid');
    }
  };

  const verifyArchive = async (path: string, release: ReleaseManifest): Promise<void> => {
    const metadata = await stat(path);
    if (metadata.size !== release.asset.size) throw new Error('Downloaded update has an unexpected size');
    const hash = await sha256File(path);
    if (hash.toLowerCase() !== release.asset.sha256.toLowerCase()) {
      throw new Error('Downloaded update failed SHA-256 verification');
    }
  };

  const check = async (): Promise<UpdateStatus> => {
    try {
      assertConfigured();
      setStatus({ state: 'checking', error: null });
      const response = await fetchImpl(feedUrl!, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Update feed returned HTTP ${String(response.status)}`);
      const declaredLength = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > MAX_MANIFEST_BYTES) {
        throw new Error('Update manifest is too large');
      }
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) throw new Error('Update manifest is too large');
      const candidate = parseManifest(JSON.parse(text) as unknown);
      verifyManifest(candidate);
      manifest = candidate;
      const hasNewerVersion = compareVersions(candidate.version, currentVersion) > 0;
      return setStatus({
        state: hasNewerVersion ? 'available' : 'idle',
        latestVersion: candidate.version,
        notes: candidate.notes,
        publishedAt: candidate.publishedAt,
        downloadSize: candidate.asset.size,
        error: null,
      });
    } catch (error) {
      manifest = null;
      return setStatus({
        state: feedUrl && publicKey ? 'error' : 'unsupported',
        latestVersion: null,
        notes: null,
        publishedAt: null,
        downloadSize: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    getStatus: () => status,
    check,
    async download(): Promise<UpdateStatus> {
      try {
        assertConfigured();
        if (!manifest || compareVersions(manifest.version, currentVersion) <= 0) await check();
        if (!manifest || compareVersions(manifest.version, currentVersion) <= 0) {
          throw new Error('No newer update is available');
        }
        setStatus({ state: 'downloading', error: null });
        const target = archivePath(options.dataDir, manifest.version);
        mkdirSync(join(options.dataDir, 'updates'), { recursive: true });
        try {
          await verifyArchive(target, manifest);
        } catch {
          await rm(target, { force: true });
          const response = await fetchImpl(manifest.asset.url);
          if (!response.ok || !response.body) {
            throw new Error(`Update download returned HTTP ${String(response.status)}`);
          }
          const temporary = target + '.part';
          await rm(temporary, { force: true });
          try {
            await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }));
            await verifyArchive(temporary, manifest);
            await rename(temporary, target);
          } finally {
            await rm(temporary, { force: true });
          }
        }
        return setStatus({ state: 'ready', error: null });
      } catch (error) {
        return setStatus({ state: 'error', error: error instanceof Error ? error.message : String(error) });
      }
    },
    async apply(): Promise<UpdateStatus> {
      if (!manifest || status.state !== 'ready') throw new Error('A verified update must be downloaded first');
      const path = archivePath(options.dataDir, manifest.version);
      await verifyArchive(path, manifest);
      setStatus({ state: 'applying', error: null });
      const update = { archivePath: path, version: manifest.version };
      setImmediate(() => options.onApply?.(update));
      return status;
    },
  };
}
