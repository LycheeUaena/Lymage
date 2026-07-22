import { describe, expect, it } from 'vitest';
import { isPathUnderRoot, normalizePath, validateRootPath, type PathFs } from './path.js';

function fakeFs(kind: 'directory' | 'file', accessError?: NodeJS.ErrnoException): PathFs {
  return {
    realpath(path: string) {
      return Promise.resolve(path);
    },
    stat() {
      return Promise.resolve({
        isDirectory: () => kind !== 'file',
      });
    },
    access() {
      return accessError ? Promise.reject(accessError) : Promise.resolve();
    },
  };
}

describe('normalizePath', () => {
  it('preserves a Windows drive root and normalizes case and separators', () => {
    expect(normalizePath('C:\\')).toBe('c:/');
    expect(normalizePath('C:\\Photos\\Set 01\\')).toBe('c:/photos/set 01');
  });

  it('collapses dot segments without turning a relative path absolute', () => {
    expect(normalizePath('C:/Photos/../Media/./Set')).toBe('c:/media/set');
    expect(normalizePath('photos/../media')).toBe('media');
  });

  it('normalizes Unicode to NFC', () => {
    expect(normalizePath('/photos/Cafe\u0301')).toBe('/photos/Caf\u00e9');
  });

  it('normalizes both UNC separator forms without losing the share root', () => {
    expect(normalizePath('\\\\Server\\Share\\Albums\\')).toBe('//server/share/albums');
    expect(normalizePath('//Server/Share/Albums/')).toBe('//server/share/albums');
    expect(normalizePath('//Server/Share/')).toBe('//server/share');
  });
});

describe('validateRootPath', () => {
  it('accepts an absolute readable directory', async () => {
    await expect(validateRootPath('C:/Media', fakeFs('directory'))).resolves.toEqual({
      valid: true,
      normalizedPath: 'c:/media',
    });
  });

  it('accepts a forward-slash UNC share as an absolute root without changing its identity', async () => {
    const fs = fakeFs('directory');

    await expect(validateRootPath('//Server/Share/Albums', fs)).resolves.toEqual({
      valid: true,
      normalizedPath: '//server/share/albums',
    });
  });

  it('rejects files, missing paths, and unreadable paths', async () => {
    await expect(validateRootPath('C:/file.jpg', fakeFs('file'))).resolves.toMatchObject({
      valid: false,
      code: 'PATH_NOT_DIRECTORY',
      error: 'Path is not a directory',
    });
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const missingFs = fakeFs('directory');
    missingFs.realpath = () => Promise.reject(missing);
    await expect(validateRootPath('C:/missing', missingFs)).resolves.toMatchObject({
      valid: false,
      code: 'DIRECTORY_NOT_ACCESSIBLE',
      error: 'Path does not exist',
    });

    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    await expect(
      validateRootPath('C:/private', fakeFs('directory', denied)),
    ).resolves.toMatchObject({
      valid: false,
      code: 'DIRECTORY_NOT_ACCESSIBLE',
      error: 'Path is not readable',
    });
  });

  it('classifies relative paths as validation errors', async () => {
    await expect(validateRootPath('relative/media', fakeFs('directory'))).resolves.toEqual({
      valid: false,
      code: 'VALIDATION_ERROR',
      error: 'Path must be absolute',
    });
  });

  it('accepts an explicitly selected mount alias and returns its canonical resolved directory', async () => {
    const fs = fakeFs('directory');
    fs.realpath = () => Promise.resolve('X:/CloudDrive/115 Albums');
    fs.stat = () => Promise.resolve({ isDirectory: () => true });

    await expect(validateRootPath('C:/Mounted/115', fs)).resolves.toEqual({
      valid: true,
      normalizedPath: 'x:/clouddrive/115 albums',
    });
  });

  it.each([
    ['ENOENT', 'Path does not exist'],
    ['EACCES', 'Permission denied'],
    ['EIO', 'Cannot access path: mount offline'],
  ])(
    'returns a stable validation result when mount resolution fails with %s',
    async (code, error) => {
      const fs = fakeFs('directory');
      fs.realpath = () => Promise.reject(Object.assign(new Error('mount offline'), { code }));

      await expect(validateRootPath('C:/Mounted/115', fs)).resolves.toEqual({
        valid: false,
        code: 'DIRECTORY_NOT_ACCESSIBLE',
        error,
      });
    },
  );
});

describe('isPathUnderRoot', () => {
  it('handles exact roots, descendants, case, and prefix collisions', () => {
    expect(isPathUnderRoot('C:/Media', 'c:/media')).toBe(true);
    expect(isPathUnderRoot('C:/MEDIA/Album/image.jpg', 'c:/media')).toBe(true);
    expect(isPathUnderRoot('C:/MediaBackup', 'c:/media')).toBe(false);
  });

  it('handles normalized and backslash UNC roots without prefix collisions', () => {
    expect(isPathUnderRoot('//Server/Share', '\\\\server\\share')).toBe(true);
    expect(isPathUnderRoot('//SERVER/SHARE/Album/image.jpg', '//server/share')).toBe(true);
    expect(isPathUnderRoot('//server/share-backup', '//server/share')).toBe(false);
  });
});
