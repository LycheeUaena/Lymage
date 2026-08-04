import { startAlbumVaultServer, type RunningAlbumVaultServer } from './runtime.js';

const desktopMode = process.env.ALBUMVAULT_DESKTOP === '1';

async function main(): Promise<void> {
  let running: RunningAlbumVaultServer | null = null;
  let shutdownStarted = false;
  let shutdownRequested = false;
  const wasShutdownRequested = (): boolean => shutdownRequested;

  const shutdown = async (): Promise<void> => {
    shutdownRequested = true;
    if (!running || shutdownStarted) return;
    shutdownStarted = true;
    await running.close();
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  if (desktopMode) {
    process.stdin.setEncoding('utf8');
    let pending = '';
    process.stdin.on('data', (chunk: string) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      if (lines.some((line) => line.trim() === 'shutdown')) {
        void shutdown().then(() => {
          if (running) process.exit(0);
        });
      }
    });
    process.stdin.resume();
  }

  running = await startAlbumVaultServer({
    host: desktopMode ? '0.0.0.0' : undefined,
    port: desktopMode ? Number(process.env.PORT ?? 7362) : undefined,
    webRoot: process.env.ALBUMVAULT_WEB_ROOT,
    migrationsDir: process.env.ALBUMVAULT_MIGRATIONS_DIR,
    onUpdateApply: desktopMode
      ? ({ archivePath, version }) => {
          process.stdout.write(`ALBUMVAULT_UPDATE=${archivePath}\t${version}\n`);
        }
      : undefined,
  });
  if (wasShutdownRequested()) {
    await shutdown();
    if (desktopMode) process.exit(0);
    return;
  }

  if (desktopMode) {
    process.stdout.write('ALBUMVAULT_READY=' + running.url + '/browse\n');
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write('Failed to start server: ' + message + '\n');
  process.exitCode = 1;
});

export { startAlbumVaultServer } from './runtime.js';
