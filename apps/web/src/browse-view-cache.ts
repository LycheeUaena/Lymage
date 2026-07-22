export interface BrowseViewCache<T> {
  read(key: string): T | undefined;
  write(key: string, value: T): void;
  clear(): void;
}

export function createBrowseViewCache<T>(): BrowseViewCache<T> {
  const snapshots = new Map<string, T>();

  function copy(value: T): T {
    // Vue refs expose Proxy values; JSON DTOs are the intended cache boundary.
    return JSON.parse(JSON.stringify(value)) as T;
  }

  return {
    read(key) {
      const snapshot = snapshots.get(key);
      return snapshot === undefined ? undefined : copy(snapshot);
    },
    write(key, value) {
      try {
        snapshots.set(key, copy(value));
      } catch {
        snapshots.delete(key);
      }
    },
    clear() {
      snapshots.clear();
    },
  };
}
