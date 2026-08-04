import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { accessSync, constants, mkdirSync } from 'node:fs';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  logLevel: string;
  scanConcurrencyPerDisk: number;
}

const DEFAULT_DATA_DIR = resolve(join(homedir(), '.albumvault'));
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];

function ensureDataDir(dir: string): string {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.R_OK | constants.W_OK);
  } catch (error) {
    throw new Error('Data directory is not readable and writable: ' + dir, { cause: error });
  }
  return dir;
}

function parsePort(value: string | undefined): number {
  const port = Number(value ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function parseHost(value: string | undefined): string {
  const host = value?.trim();
  if (!host) {
    return '0.0.0.0';
  }
  if (host.length > 255) {
    throw new Error('HOST must not exceed 255 characters');
  }
  return host;
}

function parseLogLevel(value: string | undefined): LogLevel {
  const level = value ?? 'info';
  if (!LOG_LEVELS.includes(level as LogLevel)) {
    throw new Error('LOG_LEVEL must be one of: ' + LOG_LEVELS.join(', '));
  }
  return level as LogLevel;
}

function parseScanConcurrency(value: string | undefined): number {
  const concurrency = Number(value ?? 2);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('SCAN_CONCURRENCY_PER_DISK must be an integer between 1 and 16');
  }
  return concurrency;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = env.ALBUMVAULT_DATA_DIR ? resolve(env.ALBUMVAULT_DATA_DIR) : DEFAULT_DATA_DIR;

  return {
    port: parsePort(env.PORT),
    host: parseHost(env.HOST),
    dataDir: ensureDataDir(dataDir),
    logLevel: parseLogLevel(env.LOG_LEVEL),
    scanConcurrencyPerDisk: parseScanConcurrency(env.SCAN_CONCURRENCY_PER_DISK),
  };
}

export const VERSION = '1.0.1';
