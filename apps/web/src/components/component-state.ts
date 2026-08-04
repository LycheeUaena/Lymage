export interface PageToken {
  generation: number;
  cursorKey: string;
}

export type BrowserMode = 'landing' | 'library' | 'folder';

export function browserMode(params: {
  libraryId?: string | string[];
  folderId?: string | string[];
}): BrowserMode {
  if (params.folderId) return 'folder';
  return params.libraryId ? 'library' : 'landing';
}

export function shouldShowSidebar(input: {
  directMediaCount: number;
  siblingCount: number;
}): boolean {
  return input.directMediaCount > 0 || input.siblingCount > 1;
}

export function legacyRootTarget(libraryId: string | string[] | undefined): string {
  const id = Array.isArray(libraryId) ? libraryId[0] : libraryId;
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) ? `/browse/${id}` : '/browse';
}

export function routeLoadIsCurrent(generation: number, currentGeneration: number): boolean {
  return generation === currentGeneration;
}

export function singleChildFolderTarget(
  children: { id: number }[],
  currentDirectMediaCount: number | null,
): number | null {
  const child = children.length === 1 ? children[0] : undefined;
  if (!child || (currentDirectMediaCount !== null && currentDirectMediaCount > 0)) return null;
  return child.id;
}

export function folderReloadIsCurrent(input: {
  startedGeneration: number;
  currentGeneration: number;
  requestedFolderId: number;
  routeFolderId: number;
  currentFolderId: number | null;
}): boolean {
  return (
    input.startedGeneration === input.currentGeneration &&
    input.requestedFolderId === input.routeFolderId &&
    input.requestedFolderId === input.currentFolderId
  );
}

export function folderMediaSummary(counts: {
  mediaCount: number;
  imageCount: number;
  videoCount: number;
}): string {
  return `共 ${String(counts.mediaCount)} 个媒体（${String(counts.imageCount)} 张图片 · ${String(
    counts.videoCount,
  )} 个视频）`;
}

export function adjacentIndex(
  current: number,
  length: number,
  direction: 'previous' | 'next',
): number | null {
  const candidate = direction === 'next' ? current + 1 : current - 1;
  return candidate >= 0 && candidate < length ? candidate : null;
}

export function indexAfterRemoval(removed: number, previousLength: number): number | null {
  const nextLength = previousLength - 1;
  if (nextLength <= 0) return null;
  return Math.min(removed, nextLength - 1);
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return '视频';
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const clock = [minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${clock}` : clock;
}

export function mediaSurfaceVisible(): true {
  return true;
}

export function mediaCleanupMode(
  action: 'adjacent' | 'delete' | 'close' | 'unmount',
): 'pause' | 'release' {
  return action === 'close' || action === 'unmount' ? 'release' : 'pause';
}

export function singleFlight<T>(operation: () => Promise<T>): () => Promise<T> {
  let active: Promise<T> | null = null;
  return () => {
    if (active) return active;
    const current = operation();
    active = current;
    void current.then(
      () => {
        if (active === current) active = null;
      },
      () => {
        if (active === current) active = null;
      },
    );
    return current;
  };
}

export interface PaginationState<T> {
  items: T[];
  nextCursor: string | null;
  requested: Set<string>;
  generation: number;
  loading: boolean;
  itemKey?: (item: T) => unknown;
}

export function createPaginationState<T>(itemKey?: (item: T) => unknown): PaginationState<T> {
  return {
    items: [],
    nextCursor: null,
    requested: new Set(),
    generation: 0,
    loading: false,
    itemKey,
  };
}

export function resetPagination<T>(state: PaginationState<T>): void {
  state.items = [];
  state.nextCursor = null;
  state.requested.clear();
  state.generation++;
  state.loading = false;
}

export function beginPage<T>(state: PaginationState<T>, cursor: string | null): PageToken | null {
  const cursorKey = cursor ?? '__first__';
  if (state.loading || state.requested.has(cursorKey)) return null;
  state.requested.add(cursorKey);
  state.loading = true;
  return { generation: state.generation, cursorKey };
}

export function appendPage<T>(
  state: PaginationState<T>,
  token: PageToken,
  items: T[],
  nextCursor: string | null,
): boolean {
  if (token.generation !== state.generation) return false;
  if (state.itemKey) {
    const existing = new Set(state.items.map(state.itemKey));
    state.items.push(...items.filter((item) => !existing.has(state.itemKey?.(item))));
  } else {
    state.items.push(...items);
  }
  state.nextCursor = nextCursor;
  state.loading = false;
  return true;
}

export interface ViewerNavigationContext {
  folderId: number;
  selectedMediaId: number | null;
  generation: number;
}

export function viewerNavigationIsCurrent(
  captured: ViewerNavigationContext,
  current: ViewerNavigationContext,
): boolean {
  return (
    captured.folderId === current.folderId &&
    captured.selectedMediaId !== null &&
    captured.selectedMediaId === current.selectedMediaId &&
    captured.generation === current.generation
  );
}

export interface RetryCoordinator<K, C, T> {
  run(
    key: K,
    context: C,
    operation: () => Promise<T>,
    isCurrent: (context: C) => boolean,
    onSuccess: (value: T) => void,
  ): void;
  cancelAll(): void;
  dispose(): void;
}

export function createRetryCoordinator<K, C, T>(options: {
  maxAttempts: number;
  retryDelayMs: number;
}): RetryCoordinator<K, C, T> {
  interface ActiveRetry {
    timer: ReturnType<typeof setTimeout> | null;
  }
  const active = new Map<K, ActiveRetry>();
  let disposed = false;

  function cancelAll(): void {
    for (const retry of active.values()) {
      if (retry.timer !== null) clearTimeout(retry.timer);
    }
    active.clear();
  }

  return {
    run(key, context, operation, isCurrent, onSuccess) {
      if (disposed || active.has(key) || options.maxAttempts < 1) return;
      const retry: ActiveRetry = { timer: null };
      active.set(key, retry);

      const attempt = async (attemptNumber: number): Promise<void> => {
        const current = (): boolean => !disposed && active.get(key) === retry && isCurrent(context);
        if (!current()) {
          if (active.get(key) === retry) active.delete(key);
          return;
        }
        try {
          const value = await operation();
          if (current()) onSuccess(value);
          if (active.get(key) === retry) active.delete(key);
        } catch {
          if (!current() || attemptNumber >= options.maxAttempts) {
            if (active.get(key) === retry) active.delete(key);
            return;
          }
          retry.timer = setTimeout(() => {
            retry.timer = null;
            void attempt(attemptNumber + 1);
          }, options.retryDelayMs * attemptNumber);
        }
      };

      void attempt(1);
    },
    cancelAll,
    dispose() {
      disposed = true;
      cancelAll();
    },
  };
}

export type PollingOutcome = 'completed' | 'stopped' | 'exhausted';

export interface PollingCoordinator {
  poll<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    isDone: (value: T) => boolean,
    onValue: (value: T) => void,
  ): Promise<PollingOutcome>;
  dispose(): void;
}

export function createPollingCoordinator(options: {
  intervalMs: number;
  maxPolls: number;
  maxConsecutiveErrors: number;
}): PollingCoordinator {
  let disposed = false;
  let generation = 0;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let finishDelay: ((ready: boolean) => void) | null = null;

  function cancelActive(): void {
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    finishDelay?.(false);
    finishDelay = null;
    controller?.abort();
    controller = null;
  }

  async function waitForNext(runGeneration: number): Promise<boolean> {
    if (disposed || runGeneration !== generation) return false;
    return new Promise((resolve) => {
      finishDelay = resolve;
      timer = setTimeout(() => {
        timer = null;
        finishDelay = null;
        resolve(!disposed && runGeneration === generation);
      }, options.intervalMs);
    });
  }

  return {
    async poll(operation, isDone, onValue) {
      cancelActive();
      const runGeneration = generation;
      let consecutiveErrors = 0;
      for (let pollNumber = 0; pollNumber < options.maxPolls; pollNumber++) {
        if (!(await waitForNext(runGeneration))) return 'stopped';
        const requestController = new AbortController();
        controller = requestController;
        try {
          const value = await operation(requestController.signal);
          if (disposed || runGeneration !== generation) return 'stopped';
          controller = null;
          consecutiveErrors = 0;
          onValue(value);
          if (isDone(value)) return 'completed';
        } catch {
          if (disposed || runGeneration !== generation || requestController.signal.aborted) {
            return 'stopped';
          }
          controller = null;
          consecutiveErrors++;
          if (consecutiveErrors >= options.maxConsecutiveErrors) return 'exhausted';
        }
      }
      return 'exhausted';
    },
    dispose() {
      disposed = true;
      cancelActive();
    },
  };
}

export function nextFocusIndex(current: number, length: number, backwards: boolean): number {
  if (length <= 0) return -1;
  return (current + (backwards ? -1 : 1) + length) % length;
}

export function failPage<T>(state: PaginationState<T>, token: PageToken): void {
  if (token.generation !== state.generation) return;
  state.requested.delete(token.cursorKey);
  state.loading = false;
}

function normalizedWindowsPath(path: string): string {
  const normalized = path.replaceAll('/', '\\');
  return /^[A-Za-z]:\\?$/.test(normalized)
    ? `${normalized.slice(0, 2)}\\`
    : normalized.replace(/\\+$/, '');
}

export function directoryBreadcrumbs(path: string): { label: string; path: string }[] {
  const normalized = normalizedWindowsPath(path);
  const drive = normalized.slice(0, 2);
  const rest = normalized.slice(2).split('\\').filter(Boolean);
  const crumbs = [{ label: drive, path: `${drive}\\` }];
  let current = `${drive}\\`;
  for (const part of rest) {
    current = `${current}${current.endsWith('\\') ? '' : '\\'}${part}`;
    crumbs.push({ label: part, path: current });
  }
  return crumbs;
}

export function parentDirectoryPath(path: string): string | null {
  const normalized = normalizedWindowsPath(path);
  if (/^[A-Za-z]:\\$/.test(normalized)) return null;
  const separator = normalized.lastIndexOf('\\');
  if (separator <= 2) return `${normalized.slice(0, 2)}\\`;
  return normalized.slice(0, separator);
}

export function videoPatch(scanVideos: boolean): { scanVideos: boolean } {
  return { scanVideos };
}

export function updateItemById<T extends { id: number }>(
  items: T[],
  id: number,
  update: (item: T) => T,
): T[] {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return items;
  const next = [...items];
  const current = items[index];
  if (current) next[index] = update(current);
  return next;
}

export function scanSummary(counts: {
  imageFiles: number;
  videoFiles: number;
  errorCount: number;
}): string {
  return `${String(counts.imageFiles)} 张图片 · ${String(counts.videoFiles)} 个视频 · ${String(
    counts.errorCount,
  )} 个错误`;
}
