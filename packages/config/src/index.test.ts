import { describe, it, expect } from 'vitest';
import { loadConfig, VERSION } from './index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';

describe('config', () => {
  function testEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      ALBUMVAULT_DATA_DIR: mkdtempSync(join(tmpdir(), 'albumvault-config-')),
      ...overrides,
    };
  }

  it('should export a version string', () => {
    expect(typeof VERSION).toBe('string');
    expect(VERSION).toBe('1.0.0');
  });

  it('should return defaults when optional env vars are absent', () => {
    const config = loadConfig(testEnv());
    expect(config.port).toBe(3000);
    expect(config.host).toBe('0.0.0.0');
    expect(config.logLevel).toBe('info');
    expect(config.dataDir).toContain('albumvault-config-');
    expect(config.scanConcurrencyPerDisk).toBe(2);
  });

  it('should read port from env', () => {
    expect(loadConfig(testEnv({ PORT: '4000' })).port).toBe(4000);
  });

  it('should read logLevel from env', () => {
    expect(loadConfig(testEnv({ LOG_LEVEL: 'debug' })).logLevel).toBe('debug');
  });

  it('should read scan concurrency from env', () => {
    expect(loadConfig(testEnv({ SCAN_CONCURRENCY_PER_DISK: '4' })).scanConcurrencyPerDisk).toBe(4);
  });

  it('should read dataDir from env', () => {
    const testDir = join(tmpdir(), 'test-albumvault');
    const config = loadConfig({ ALBUMVAULT_DATA_DIR: testDir });
    expect(config.dataDir).toBe(testDir);
  });

  it.each(['abc', '0', '65536', '1.5'])('should reject invalid port %s', (port) => {
    expect(() => loadConfig(testEnv({ PORT: port }))).toThrow(
      'PORT must be an integer between 1 and 65535',
    );
  });

  it('should reject an invalid log level', () => {
    expect(() => loadConfig(testEnv({ LOG_LEVEL: 'verbose' }))).toThrow('LOG_LEVEL must be one of');
  });

  it.each(['0', '17', '1.5', 'many'])('should reject invalid scan concurrency %s', (value) => {
    expect(() => loadConfig(testEnv({ SCAN_CONCURRENCY_PER_DISK: value }))).toThrow(
      'SCAN_CONCURRENCY_PER_DISK must be an integer between 1 and 16',
    );
  });
});
