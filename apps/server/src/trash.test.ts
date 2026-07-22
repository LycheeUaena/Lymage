import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@albumvault/contracts';
import {
  createTrashService,
  isCloudDrivePath,
  probeTrashCapability,
  type TrashProbeFs,
} from './trash.js';

function fakeProbeFs(): TrashProbeFs {
  return {
    mkdir: () => Promise.resolve(),
    writeFile: () => Promise.resolve(),
    rm: () => Promise.resolve(),
  };
}

describe('TrashService', () => {
  it('recognizes only explicit CloudDrive mount paths for direct deletion', () => {
    expect(isCloudDrivePath('//CloudDrive/115/photos')).toBe(true);
    expect(isCloudDrivePath('C:\\CloudDrive\\115\\photos')).toBe(true);
    expect(isCloudDrivePath('CloudDrive:/115/photos')).toBe(true);
    expect(isCloudDrivePath('C:\\CloudPhotos\\photos')).toBe(false);
    expect(isCloudDrivePath('\\\\server\\share\\photos')).toBe(false);
  });

  it('maps an unavailable system trash to TRASH_UNAVAILABLE and preserves the source', async () => {
    const move = createTrashService(() => {
      throw new Error('system trash unavailable');
    });

    await expect(move.moveToTrash('C:\\media\\photo.jpg')).rejects.toMatchObject({
      code: ERROR_CODES.TRASH_UNAVAILABLE,
    });
  });

  it('reports the capability and preserves the unavailable reason', async () => {
    const available = await probeTrashCapability(
      createTrashService(() => Promise.resolve()),
      'C:/media',
      fakeProbeFs(),
    );
    expect(available).toEqual({ capability: 'available', reason: null });

    const unavailable = await probeTrashCapability(
      createTrashService(() => Promise.reject(new Error('desktop trash integration is disabled'))),
      'C:/media',
      fakeProbeFs(),
    );
    expect(unavailable).toEqual({
      capability: 'unavailable',
      reason: 'desktop trash integration is disabled',
    });
  });

  it.each([
    ['EBUSY', ERROR_CODES.SOURCE_BUSY, 409],
    ['ETXTBSY', ERROR_CODES.SOURCE_BUSY, 409],
    ['EACCES', ERROR_CODES.PERMISSION_DENIED, 403],
    ['EPERM', ERROR_CODES.PERMISSION_DENIED, 403],
  ])('maps %s to a stable deletion error', async (platformCode, code, statusCode) => {
    const cause = Object.assign(new Error(platformCode), { code: platformCode });
    const service = createTrashService(() => Promise.reject(cause));
    await expect(service.moveToTrash('/media/photo.jpg')).rejects.toMatchObject({
      code,
      statusCode,
    });
  });

  it('rejects network paths before invoking the platform adapter', async () => {
    let called = false;
    const service = createTrashService(() => {
      called = true;
      return Promise.resolve();
    });
    await expect(service.moveToTrash('\\\\server\\share\\photo.jpg')).rejects.toMatchObject({
      code: ERROR_CODES.TRASH_UNAVAILABLE,
    });
    expect(called).toBe(false);
  });
});
