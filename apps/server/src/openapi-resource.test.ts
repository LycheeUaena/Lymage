import { describe, expect, it, vi } from 'vitest';
import { withOpenApiResources } from './openapi-resource.js';

describe('OpenAPI resource lifecycle', () => {
  it.each(['ready', 'swagger'] as const)(
    'closes every acquired resource when %s throws',
    async (failureStage) => {
      const events: string[] = [];
      const connection = { close: vi.fn(() => events.push('connection')) };
      const server = {
        close: vi.fn(() => Promise.resolve(events.push('server'))),
        ready: vi.fn(() =>
          failureStage === 'ready' ? Promise.reject(new Error('ready failed')) : Promise.resolve(),
        ),
        swagger: vi.fn(() => {
          if (failureStage === 'swagger') throw new Error('swagger failed');
          return {};
        }),
      };
      const removeDataDir = vi.fn(() => Promise.resolve(events.push('remove')));

      await expect(
        withOpenApiResources(
          'C:/temp/openapi',
          () => connection,
          () => server,
          async (openApiServer) => {
            await openApiServer.ready();
            return openApiServer.swagger();
          },
          removeDataDir,
        ),
      ).rejects.toThrow(`${failureStage} failed`);

      expect(server.close).toHaveBeenCalledOnce();
      expect(connection.close).toHaveBeenCalledOnce();
      expect(removeDataDir).toHaveBeenCalledWith('C:/temp/openapi');
      expect(events).toEqual(['server', 'connection', 'remove']);
    },
  );

  it('removes the data directory when connection creation throws', async () => {
    const removeDataDir = vi.fn(() => Promise.resolve());

    await expect(
      withOpenApiResources(
        'C:/temp/openapi',
        () => {
          throw new Error('connection failed');
        },
        () => ({ close: vi.fn() }),
        () => 'unreachable',
        removeDataDir,
      ),
    ).rejects.toThrow('connection failed');

    expect(removeDataDir).toHaveBeenCalledWith('C:/temp/openapi');
  });
});
