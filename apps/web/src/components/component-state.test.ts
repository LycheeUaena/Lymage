import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { chineseError, formatApiError } from '../api.js';
import {
  adjacentIndex,
  appendPage,
  beginPage,
  browserMode,
  createPaginationState,
  createPollingCoordinator,
  createRetryCoordinator,
  directoryBreadcrumbs,
  folderMediaSummary,
  formatDuration,
  folderReloadIsCurrent,
  indexAfterRemoval,
  legacyRootTarget,
  mediaCleanupMode,
  mediaSurfaceVisible,
  nextFocusIndex,
  singleChildFolderTarget,
  routeLoadIsCurrent,
  parentDirectoryPath,
  resetPagination,
  scanSummary,
  shouldShowSidebar,
  singleFlight,
  updateItemById,
  viewerNavigationIsCurrent,
  videoPatch,
} from './component-state.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('browser navigation state', () => {
  it('distinguishes landing, library, and folder routes', () => {
    expect(browserMode({})).toBe('landing');
    expect(browserMode({ libraryId: '1' })).toBe('library');
    expect(browserMode({ libraryId: '1', folderId: '2' })).toBe('folder');
  });

  it('keeps the sibling sidebar on direct-media folders', () => {
    expect(shouldShowSidebar({ directMediaCount: 20, siblingCount: 1 })).toBe(true);
    expect(shouldShowSidebar({ directMediaCount: 0, siblingCount: 2 })).toBe(true);
    expect(shouldShowSidebar({ directMediaCount: 0, siblingCount: 1 })).toBe(false);
  });

  it('redirects legacy root routes to the virtual library entry', () => {
    expect(legacyRootTarget('3')).toBe('/browse/3');
    expect(legacyRootTarget(['4', 'ignored'])).toBe('/browse/4');
    expect(legacyRootTarget(undefined)).toBe('/browse');
    expect(legacyRootTarget([])).toBe('/browse');
    expect(legacyRootTarget('')).toBe('/browse');
  });

  it('allows only the latest route load to update shared state', () => {
    expect(routeLoadIsCurrent(2, 2)).toBe(true);
    expect(routeLoadIsCurrent(1, 2)).toBe(false);
  });

  it('enters a sole child folder only when the current folder has no direct media', () => {
    expect(singleChildFolderTarget([{ id: 8 }], null)).toBe(8);
    expect(singleChildFolderTarget([{ id: 8 }], 0)).toBe(8);
    expect(singleChildFolderTarget([{ id: 8 }], 1)).toBeNull();
    expect(singleChildFolderTarget([], 0)).toBeNull();
    expect(singleChildFolderTarget([{ id: 8 }, { id: 9 }], 0)).toBeNull();
  });

  it('refreshes summaries after scan completion and exposes a return-to-roots control', () => {
    const managePage = readFileSync(new URL('../pages/ManagePage.vue', import.meta.url), 'utf8');
    const directoryPicker = readFileSync(new URL('./DirectoryPicker.vue', import.meta.url), 'utf8');
    const browsePage = readFileSync(new URL('../pages/BrowsePage.vue', import.meta.url), 'utf8');
    expect(managePage).toMatch(/if \(outcome === 'completed'\) \{\s*await loadLibraries\(\);/);
    expect(directoryPicker).toContain('class="parent-button"');
    expect(directoryPicker).toContain('@click="parentPath ? load(parentPath) : load()"');
    expect(directoryPicker).toContain('&#x4E0A;&#x4E00;&#x5C42;');
    expect(browsePage).toContain('skipAutoEntry=1');
    expect(browsePage).toContain("const skipAutoEntry = route.query.skipAutoEntry === '1';");
    expect(browsePage).toContain('if (!skipAutoEntry && targetFolderId !== null)');
  });

  it('accepts folder detail refreshes only for the unchanged route generation', () => {
    const current = {
      startedGeneration: 4,
      currentGeneration: 4,
      requestedFolderId: 8,
      routeFolderId: 8,
      currentFolderId: 8,
    };
    expect(folderReloadIsCurrent(current)).toBe(true);
    expect(folderReloadIsCurrent({ ...current, currentGeneration: 5 })).toBe(false);
    expect(folderReloadIsCurrent({ ...current, routeFolderId: 9 })).toBe(false);
    expect(folderReloadIsCurrent({ ...current, currentFolderId: 9 })).toBe(false);
  });

  it('summarizes all media types for folder deletion confirmation', () => {
    expect(folderMediaSummary({ mediaCount: 5, imageCount: 3, videoCount: 2 })).toBe(
      '共 5 个媒体（3 张图片 · 2 个视频）',
    );
    expect(folderMediaSummary({ mediaCount: 2, imageCount: 0, videoCount: 2 })).toBe(
      '共 2 个媒体（0 张图片 · 2 个视频）',
    );
  });
});

describe('image preview selection', () => {
  it('moves only within the loaded image boundaries', () => {
    expect(adjacentIndex(1, 3, 'next')).toBe(2);
    expect(adjacentIndex(2, 3, 'next')).toBeNull();
    expect(adjacentIndex(1, 3, 'previous')).toBe(0);
    expect(adjacentIndex(0, 3, 'previous')).toBeNull();
  });

  it('selects the nearest remaining image after deletion', () => {
    expect(indexAfterRemoval(1, 3)).toBe(1);
    expect(indexAfterRemoval(2, 3)).toBe(1);
    expect(indexAfterRemoval(0, 1)).toBeNull();
  });
});

describe('mixed media presentation', () => {
  it('uses a single masonry column on mobile', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    const mobileStyles = /@media \(max-width: 720px\) \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    expect(mobileStyles).toMatch(/\.justified-row\s+figure\s*\{[\s\S]*?width:\s*100%\s*!important/);
  });

  it('keeps the media surface mounted before its first page arrives', () => {
    expect(mediaSurfaceVisible()).toBe(true);
  });

  it('pauses fallible transitions but releases media only on terminal close', () => {
    expect(mediaCleanupMode('adjacent')).toBe('pause');
    expect(mediaCleanupMode('delete')).toBe('pause');
    expect(mediaCleanupMode('close')).toBe('release');
    expect(mediaCleanupMode('unmount')).toBe('release');
  });

  it('formats unknown, minute, and hour video durations', () => {
    expect(formatDuration(null)).toBe('视频');
    expect(formatDuration(65_000)).toBe('01:05');
    expect(formatDuration(3_661_000)).toBe('01:01:01');
  });

  it('navigates across mixed image and video items', () => {
    const items = [
      { id: 1, mediaType: 'image' as const },
      { id: 2, mediaType: 'video' as const },
    ];
    expect(adjacentIndex(0, items.length, 'next')).toBe(1);
  });

  it('schedules one bounded metadata retry and applies its successful result', async () => {
    vi.useFakeTimers();
    let requests = 0;
    const applied: number[] = [];
    const coordinator = createRetryCoordinator<number, { generation: number }, number>({
      maxAttempts: 2,
      retryDelayMs: 100,
    });

    coordinator.run(
      9,
      { generation: 3 },
      () => {
        requests++;
        return requests === 1
          ? Promise.reject(new Error('temporary failure'))
          : Promise.resolve(42);
      },
      (context) => context.generation === 3,
      (value) => applied.push(value),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(1);
    expect(applied).toEqual([]);
    await vi.advanceTimersByTimeAsync(99);
    expect(requests).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toBe(2);
    expect(applied).toEqual([42]);
  });

  it('cancels stale retry timers and caps repeated failures', async () => {
    vi.useFakeTimers();
    let staleRequests = 0;
    const stale = createRetryCoordinator<number, { generation: number }, number>({
      maxAttempts: 2,
      retryDelayMs: 100,
    });
    stale.run(
      9,
      { generation: 1 },
      () => {
        staleRequests++;
        return Promise.reject(new Error('temporary failure'));
      },
      () => true,
      () => undefined,
    );
    await vi.advanceTimersByTimeAsync(0);
    stale.cancelAll();
    await vi.advanceTimersByTimeAsync(500);
    expect(staleRequests).toBe(1);

    let boundedRequests = 0;
    const bounded = createRetryCoordinator<number, undefined, number>({
      maxAttempts: 2,
      retryDelayMs: 100,
    });
    bounded.run(
      10,
      undefined,
      () => {
        boundedRequests++;
        return Promise.reject(new Error('persistent failure'));
      },
      () => true,
      () => undefined,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(boundedRequests).toBe(2);
  });

  it('keeps awaited adjacent navigation scoped to the same viewer context', () => {
    const captured = { folderId: 4, selectedMediaId: 9, generation: 2 };
    expect(
      viewerNavigationIsCurrent(captured, {
        folderId: 4,
        selectedMediaId: 9,
        generation: 2,
      }),
    ).toBe(true);
    expect(
      viewerNavigationIsCurrent(captured, {
        folderId: 5,
        selectedMediaId: 9,
        generation: 3,
      }),
    ).toBe(false);
    expect(
      viewerNavigationIsCurrent(captured, {
        folderId: 4,
        selectedMediaId: null,
        generation: 2,
      }),
    ).toBe(false);
    expect(
      viewerNavigationIsCurrent(captured, {
        folderId: 4,
        selectedMediaId: 10,
        generation: 2,
      }),
    ).toBe(false);
  });

  it('wraps Tab focus within the viewer controls', () => {
    expect(nextFocusIndex(0, 4, true)).toBe(3);
    expect(nextFocusIndex(3, 4, false)).toBe(0);
    expect(nextFocusIndex(1, 4, false)).toBe(2);
    expect(nextFocusIndex(1, 4, true)).toBe(0);
  });
});

describe('single-flight async loading', () => {
  it('shares an active page request and allows a new request after it settles', async () => {
    let calls = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = singleFlight(async () => {
      calls++;
      await gate;
    });

    const first = run();
    const second = run();
    expect(second).toBe(first);
    expect(calls).toBe(1);
    release?.();
    await first;
    await run();
    expect(calls).toBe(2);
  });
});

describe('Chinese API errors', () => {
  it('maps stable server codes and includes a request ID for unknown errors', () => {
    expect(chineseError('LOCAL_ACCESS_REQUIRED')).toContain('运行 Lymage 的电脑');
    expect(chineseError('FOLDER_NOT_LEAF')).toContain('子文件夹');
    expect(formatApiError({ code: 'UNKNOWN', requestId: 'req-7' }, 500)).toContain('req-7');
  });
});

describe('directory picker state', () => {
  it('builds Windows breadcrumbs and parent paths', () => {
    expect(directoryBreadcrumbs('C:\\图片\\套图')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: '图片', path: 'C:\\图片' },
      { label: '套图', path: 'C:\\图片\\套图' },
    ]);
    expect(parentDirectoryPath('C:\\图片\\套图')).toBe('C:\\图片');
    expect(parentDirectoryPath('C:\\')).toBeNull();
  });
});

describe('media library management state', () => {
  it('wires scan polling disposal into the management page lifecycle', () => {
    const source = readFileSync(new URL('../pages/ManagePage.vue', import.meta.url), 'utf8');
    expect(source).toContain('createPollingCoordinator');
    expect(source).toMatch(/onUnmounted\(\(\) => \{\s*scanPolling\.dispose\(\)/);
    expect(source).toMatch(/apiRequest<ScanJob\[]>\('\/scan-jobs', \{ signal \}\)/);
  });

  it('builds the video scan setting patch', () => {
    expect(videoPatch(true)).toEqual({ scanVideos: true });
    expect(videoPatch(false)).toEqual({ scanVideos: false });
  });

  it('formats separate image, video, and error scan counts', () => {
    expect(scanSummary({ imageFiles: 4, videoFiles: 2, errorCount: 1 })).toBe(
      '4 张图片 · 2 个视频 · 1 个错误',
    );
  });

  it('reconciles a detached response against the current library list by ID', () => {
    const detached = { id: 1, name: '旧列表', scanVideos: false };
    const current = [
      { id: 1, name: '刷新后的列表', scanVideos: false },
      { id: 2, name: '其他媒体库', scanVideos: false },
    ];

    const updated = updateItemById(current, detached.id, (item) => ({
      ...item,
      scanVideos: true,
    }));

    expect(updated).not.toBe(current);
    expect(updated[0]).toEqual({ id: 1, name: '刷新后的列表', scanVideos: true });
    expect(updated[1]).toBe(current[1]);
    expect(detached.scanVideos).toBe(false);
  });

  it('keeps the current list reference when the target ID no longer exists', () => {
    const current = [{ id: 2, scanVideos: false }];
    expect(updateItemById(current, 1, (item) => ({ ...item, scanVideos: true }))).toBe(current);
  });

  it('stops polling and aborts the active request when disposed', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const signals: AbortSignal[] = [];
    const coordinator = createPollingCoordinator({
      intervalMs: 10,
      maxPolls: 10,
      maxConsecutiveErrors: 2,
    });
    const polling = coordinator.poll(
      (signal) => {
        calls++;
        signals.push(signal);
        return new Promise<number[]>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve([]);
            },
            { once: true },
          );
        });
      },
      () => false,
      () => undefined,
    );

    await vi.advanceTimersByTimeAsync(10);
    coordinator.dispose();

    await expect(polling).resolves.toBe('stopped');
    expect(calls).toBe(1);
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toBe(1);
  });

  it('stops after the poll limit when the requested scan never appears', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const coordinator = createPollingCoordinator({
      intervalMs: 10,
      maxPolls: 3,
      maxConsecutiveErrors: 2,
    });
    const polling = coordinator.poll(
      () => {
        calls++;
        return Promise.resolve([{ id: 99, status: 'running' }]);
      },
      (jobs) => jobs.some((job) => job.id === 1 && job.status === 'completed'),
      () => undefined,
    );

    await vi.advanceTimersByTimeAsync(30);

    await expect(polling).resolves.toBe('exhausted');
    expect(calls).toBe(3);
  });

  it('stops after the consecutive polling error limit', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const coordinator = createPollingCoordinator({
      intervalMs: 10,
      maxPolls: 10,
      maxConsecutiveErrors: 2,
    });
    const polling = coordinator.poll(
      () => {
        calls++;
        return Promise.reject(new Error('offline'));
      },
      () => false,
      () => undefined,
    );

    await vi.advanceTimersByTimeAsync(20);

    await expect(polling).resolves.toBe('exhausted');
    expect(calls).toBe(2);
  });
});

describe('media viewer interaction layers', () => {
  it('keeps the normal viewer toolbar above the original image layer', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    const toolbarRule = source.match(/\.viewer-tools\s*\{([^}]*)\}/)?.[1] ?? '';
    const imageRule =
      source.match(/\.viewer-media-area \.viewer-original\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(toolbarRule).toMatch(/z-index:\s*5/);
    expect(toolbarRule).toMatch(/pointer-events:\s*auto/);
    expect(imageRule).toMatch(/z-index:\s*1/);
  });

  it('uses an explicit top-left back button and never closes from backdrop clicks', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    expect(source).not.toContain('@click.self="closeViewerFromBackdrop"');
    expect(source).not.toContain("'zoom-in'");
    expect(source).toContain('class="viewer-close"');
    expect(source).toContain('<path d="m15 18-6-6 6-6" />');
    const closeRule = source.match(/\.viewer-close\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(closeRule).toMatch(/left:\s*18px/);
    expect(closeRule).not.toMatch(/right:/);
    const fullscreenRule = source.match(/\.fullscreen-header\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(fullscreenRule).toMatch(/left:\s*18px/);
    expect(fullscreenRule).toMatch(/justify-content:\s*flex-start/);
  });

  it('animates the clicked thumbnail into the viewer and keeps it behind the original', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    expect(source).toContain('@click="handleCardClick(entry.media.id, $event)"');
    expect(source).toContain('class="viewer-entry-image"');
    expect(source).toContain("thumbnail?.currentSrc || thumbnail?.src");
    expect(source).toContain('cubic-bezier(0.22, 1, 0.36, 1)');
    expect(source).toContain("v-if=\"selectedMedia.mediaType === 'image'\"");
    expect(source).toContain("viewerLoading && selectedMedia.mediaType === 'video'");
    const previewRule =
      source.match(/\.viewer-media-area \.viewer-preview\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(previewRule).toMatch(/opacity:\s*1/);
    expect(previewRule).not.toMatch(/blur\(/);
  });

  it('waits for the active image element before crossfading without pixel drift', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    expect(source).toContain('!readyOriginalIds.value.has(id)');
    expect(source).toContain('v-for="media in retainedViewerImages"');
    expect(source).toContain('retained.slice(-5)');
    expect(source).toContain("'fade-in': fadingOriginalIds.has(media.id)");
    expect(source).toContain(": 'none'");
    const imageRule =
      source.match(/\.viewer-media-area \.viewer-original\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(imageRule).toMatch(/position:\s*absolute/);
    expect(imageRule).toMatch(/inset:\s*0/);
  });

  it('moves secondary viewer actions into an expandable more menu', () => {
    const source = readFileSync(new URL('./MediaMasonry.vue', import.meta.url), 'utf8');
    expect(source).toContain('aria-label="更多操作"');
    expect(source).toContain('class="viewer-more-menu" role="menu"');
    expect(source).toContain('role="menuitem"');
    expect(source).toContain('打开所在文件夹');
  });
});

describe('Lymage branding', () => {
  it('uses a text wordmark without the legacy logo tile', () => {
    const app = readFileSync(new URL('../App.vue', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(app).toContain('class="wordmark"');
    expect(app).toContain('Lymage');
    expect(app).not.toContain('class="brand-mark');
    expect(app).not.toContain('>AV<');
    expect(html).toContain('<title>Lymage</title>');
  });

  it('keeps a restrained wordmark and an iOS-style toggle in the footer', () => {
    const app = readFileSync(new URL('../App.vue', import.meta.url), 'utf8');
    expect(app).toContain('<strong class="wordmark">Lymage</strong>');
    expect(app).not.toContain('class="brand-meta"');
    expect(app).not.toContain('LOCAL<br />ARCHIVE');
    expect(app).toContain('class="nav-hint"');
    expect(app).toContain('class="sidebar-footer-row"');
    expect(app).toContain('<rect x="4" y="5" width="16" height="14" rx="3" />');
    expect(app).toContain('<path d="M9.25 5v14" />');
    expect(app).not.toContain("sidebarVisuallyCollapsed ? 'm13 9 3 3-3 3'");
    const toggleRule = app.match(/\.sidebar-toggle\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(toggleRule).toMatch(/border-color:\s*transparent/);
    expect(toggleRule).toMatch(/background:\s*transparent/);
    expect(toggleRule).not.toMatch(/position:\s*absolute/);
  });

  it('centers the management page and compacts its active footer link when collapsed', () => {
    const app = readFileSync(new URL('../App.vue', import.meta.url), 'utf8');
    const managePage = readFileSync(new URL('../pages/ManagePage.vue', import.meta.url), 'utf8');
    expect(managePage).toMatch(/\.manage-page\s*\{[^}]*width:\s*100%[^}]*margin-inline:\s*auto/s);
    expect(app).toMatch(
      /\.app-sidebar\.collapsed \.sidebar-footer-row \.nav-item\s*\{[^}]*width:\s*34px[^}]*min-height:\s*34px/s,
    );
    expect(app).toMatch(
      /\.app-sidebar\.collapsed \.sidebar-footer-row \.nav-item\.router-link-active::before\s*\{[^}]*display:\s*none/s,
    );
  });
});

describe('cursor pagination state', () => {
  it('deduplicates cursors, resets on navigation, and ignores stale responses', () => {
    const state = createPaginationState<number>();
    const first = beginPage(state, null);
    expect(first).not.toBeNull();
    if (!first) throw new Error('Expected first page token');
    expect(beginPage(state, null)).toBeNull();
    expect(appendPage(state, first, [1, 2], 'next')).toBe(true);
    expect(state.items).toEqual([1, 2]);

    resetPagination(state);
    expect(appendPage(state, first, [3], null)).toBe(false);
    expect(state.items).toEqual([]);
    const second = beginPage(state, null);
    if (!second) throw new Error('Expected second page token');
    expect(appendPage(state, second, [4], null)).toBe(true);
    expect(state.items).toEqual([4]);
    expect(state.nextCursor).toBeNull();
  });

  it('deduplicates overlapping page items by key', () => {
    const state = createPaginationState<{ id: number }>((item) => item.id);
    const first = beginPage(state, null);
    if (!first) throw new Error('Expected first page token');
    appendPage(state, first, [{ id: 1 }, { id: 2 }], 'next');
    const second = beginPage(state, 'next');
    if (!second) throw new Error('Expected second page token');
    appendPage(state, second, [{ id: 2 }, { id: 3 }], null);
    expect(state.items).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });
});
