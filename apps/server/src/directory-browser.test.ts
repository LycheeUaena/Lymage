import { describe, expect, it } from 'vitest';
import { createDirectoryBrowser, parseWindowsRoots } from './directory-browser.js';

describe('DirectoryBrowser', () => {
  it('lists sorted roots and direct directories without files or symlinks', async () => {
    const browser = createDirectoryBrowser({
      listRoots: () =>
        Promise.resolve([
          { name: 'D:', path: 'D:/' },
          { name: 'C:', path: 'C:/' },
        ]),
      realpath: (path) => Promise.resolve(path),
      lstat: () =>
        Promise.resolve({
          isDirectory: () => true,
          isSymbolicLink: () => false,
        }),
      stat: () =>
        Promise.resolve({
          isDirectory: () => true,
        }),
      readdir: () =>
        Promise.resolve([
          fakeEntry('Zeta', 'directory'),
          fakeEntry('photo.jpg', 'file'),
          fakeEntry('Alpha', 'directory'),
          fakeEntry('linked', 'symlink'),
        ]),
    });

    await expect(browser.listRoots()).resolves.toEqual([
      { name: 'C:', path: 'C:/' },
      { name: 'D:', path: 'D:/' },
    ]);
    await expect(browser.listDirectories('C:/Photos')).resolves.toEqual({
      currentPath: 'C:/Photos',
      parentPath: 'C:/',
      items: [
        { name: 'Alpha', path: 'C:/Photos/Alpha' },
        { name: 'Zeta', path: 'C:/Photos/Zeta' },
      ],
    });
  });

  it('browses an explicitly selected mounted directory while still skipping child links', async () => {
    const browser = createDirectoryBrowser({
      listRoots: () => Promise.resolve([]),
      realpath: (path) => Promise.resolve(path === 'C:/CloudDrive/115' ? 'X:/resolved/115' : path),
      lstat: () =>
        Promise.resolve({
          isDirectory: () => true,
          isSymbolicLink: () => false,
        }),
      stat: (path) =>
        Promise.resolve({
          isDirectory: () => path === 'X:/resolved/115',
        }),
      readdir: () =>
        Promise.resolve([
          fakeEntry('Albums', 'directory'),
          fakeEntry('Linked elsewhere', 'symlink'),
        ]),
    });

    await expect(browser.listDirectories('C:/CloudDrive/115')).resolves.toEqual({
      currentPath: 'X:/resolved/115',
      parentPath: 'X:/resolved',
      items: [{ name: 'Albums', path: 'X:/resolved/115/Albums' }],
    });
  });

  it('rejects a directly requested symbolic-link directory before resolving it', async () => {
    const browser = createDirectoryBrowser({
      listRoots: () => Promise.resolve([]),
      lstat: () =>
        Promise.resolve({
          isDirectory: () => true,
          isSymbolicLink: () => true,
        }),
      realpath: () => Promise.resolve('X:/resolved/linked'),
      stat: () => Promise.resolve({ isDirectory: () => true }),
      readdir: () => Promise.resolve([fakeEntry('Must not appear', 'directory')]),
    });

    await expect(browser.listDirectories('C:/linked')).rejects.toMatchObject({
      code: 'SYMBOLIC_LINK_UNSUPPORTED',
      statusCode: 400,
    });
  });

  it('uses Windows join and parent semantics for normalized UNC paths', async () => {
    const browser = createDirectoryBrowser({
      listRoots: () => Promise.resolve([]),
      lstat: () =>
        Promise.resolve({
          isDirectory: () => true,
          isSymbolicLink: () => false,
        }),
      realpath: () => Promise.resolve('//Server/Share/Photos'),
      stat: () => Promise.resolve({ isDirectory: () => true }),
      readdir: () => Promise.resolve([fakeEntry('Set 01', 'directory')]),
    });

    await expect(browser.listDirectories('//Server/Share/Photos')).resolves.toEqual({
      currentPath: '//Server/Share/Photos',
      parentPath: '//Server/Share',
      items: [{ name: 'Set 01', path: '//Server/Share/Photos/Set 01' }],
    });
  });

  it.each([
    ['ENOENT', 'NOT_FOUND', 404],
    ['EACCES', 'DIRECTORY_NOT_ACCESSIBLE', 403],
    ['EIO', 'DIRECTORY_NOT_ACCESSIBLE', 403],
  ])(
    'maps a failed mounted directory resolution (%s) to a stable error',
    async (fsCode, code, statusCode) => {
      const error = Object.assign(new Error('mount offline'), { code: fsCode });
      const browser = createDirectoryBrowser({
        listRoots: () => Promise.resolve([]),
        lstat: () => Promise.resolve({ isDirectory: () => true, isSymbolicLink: () => false }),
        realpath: () => Promise.reject(error),
        stat: () => Promise.reject(new Error('must resolve first')),
        readdir: () => Promise.reject(new Error('must resolve first')),
      });

      await expect(browser.listDirectories('C:/CloudDrive/115')).rejects.toMatchObject({
        code,
        statusCode,
      });
    },
  );
});

describe('parseWindowsRoots', () => {
  it('keeps a singleton CloudDrive filesystem PSDrive root', () => {
    expect(parseWindowsRoots('{"Name":"X","Root":"X:\\\\"}')).toEqual([
      { name: 'X:', path: 'X:/' },
    ]);
  });

  it('keeps valid filesystem PSDrive roots from an array and ignores malformed rows', () => {
    expect(
      parseWindowsRoots('[{"Name":"CloudDrive","Root":"C:\\\\CloudMount"},{"Name":4,"Root":null}]'),
    ).toEqual([{ name: 'CloudDrive:', path: 'C:/CloudMount' }]);
  });
});

function fakeEntry(name: string, kind: 'directory' | 'file' | 'symlink') {
  return {
    name,
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => kind === 'symlink',
  };
}
