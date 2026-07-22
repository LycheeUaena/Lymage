import { and, asc, eq, or } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import {
  album,
  image,
  library,
  libraryImage,
  libraryRoot,
  scanError,
  scanJob,
} from '@albumvault/db/schema';
import { readdir, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join, parse, relative } from 'node:path';
import { minimatch } from 'minimatch';
import { ERROR_CODES, type ScanError, type ScanJob } from '@albumvault/contracts';
import { isPathUnderRoot, normalizePath } from './path.js';
import {
  classifyMediaFile,
  createSortKey,
  shouldSkipPath,
  type DiscoveredMediaType,
} from './sort.js';
import { calculateFolderAggregate, type FolderAggregate } from './folder-aggregate.js';
import type { CacheInvalidator } from './cache-invalidation.js';

const DEFAULT_BATCH_SIZE = 250;
const MAX_UNSTABLE_DIRECTORY_READS = 8;
const REQUIRED_STABLE_DIRECTORY_READS = 2;

export type DirectoryReader = (directory: string) => Promise<Dirent[]>;

const defaultDirectoryReader: DirectoryReader = (directory) =>
  readdir(directory, { withFileTypes: true });

export async function readStableDirectoryEntries(
  directory: string,
  read: DirectoryReader = defaultDirectoryReader,
): Promise<Dirent[]> {
  const first = await read(directory);
  const entriesByName = new Map(first.map((entry) => [entry.name, entry]));
  const cloudDrivePath = /^\/\/clouddrive(?:\/|$)/i.test(directory.replace(/\\/g, '/'));
  if (!cloudDrivePath && entriesByName.size === first.length) return first;

  let stableReads = 0;
  for (
    let attempt = 1;
    attempt < MAX_UNSTABLE_DIRECTORY_READS && stableReads < REQUIRED_STABLE_DIRECTORY_READS;
    attempt += 1
  ) {
    const before = entriesByName.size;
    for (const entry of await read(directory)) entriesByName.set(entry.name, entry);
    stableReads = entriesByName.size === before ? stableReads + 1 : 0;
  }
  return [...entriesByName.values()];
}

export interface ScanService {
  createScanJob(libraryId: number): Promise<ScanJob>;
  getScanJob(id: number): Promise<ScanJob>;
  listScanJobs(): Promise<ScanJob[]>;
  listScanErrors(id: number): Promise<ScanError[]>;
}

export interface ScanServiceOptions {
  concurrencyPerDisk?: number;
  batchSize?: number;
  diskKey?: (root: string) => Promise<string>;
  logger?: { error(context: unknown, message: string): void };
  cacheInvalidator?: CacheInvalidator;
  onCompleted?: (libraryId: number) => void;
}

/** Mark jobs left active by a previous process as interrupted before serving requests. */
export function recoverInterruptedScanJobs(db: AlbumVaultDatabase): number {
  const activeJobs = db
    .select({ id: scanJob.id, errorCount: scanJob.errorCount })
    .from(scanJob)
    .where(or(eq(scanJob.status, 'queued'), eq(scanJob.status, 'running')))
    .all();
  if (activeJobs.length === 0) return 0;

  const completedAt = new Date().toISOString();
  db.transaction((tx) => {
    for (const job of activeJobs) {
      tx.insert(scanError)
        .values({
          scanJobId: job.id,
          filePath: null,
          errorCode: 'SCAN_INTERRUPTED',
          errorMessage: 'Scan was interrupted when the server stopped and was not resumed.',
          createdAt: completedAt,
        })
        .run();
      tx.update(scanJob)
        .set({ status: 'failed', errorCount: job.errorCount + 1, completedAt })
        .where(eq(scanJob.id, job.id))
        .run();
    }
  });
  return activeJobs.length;
}

interface ScanFailure {
  filePath: string | null;
  errorCode: string;
  errorMessage: string;
}

interface DiscoveredFolder {
  libraryRootId: number | null;
  name: string;
  sourcePath: string;
  normalizedPath: string;
  parentNormalizedPath: string | null;
  depth: number;
  sortKey: string;
}

interface IndexedMedia {
  folderPath: string;
  sourcePath: string;
  filename: string;
  normalizedPath: string;
  mediaType: DiscoveredMediaType;
  size: number;
  mtime: number;
  sortKey: string;
}

class Semaphore {
  private active = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.waiters.shift()?.();
    };
  }
}

export class DiskScheduler {
  private readonly semaphores = new Map<string, Semaphore>();

  constructor(private readonly concurrencyPerDisk: number) {}

  async acquire(keys: string[]): Promise<() => void> {
    const releases: (() => void)[] = [];
    for (const key of [...new Set(keys)].sort()) {
      let semaphore = this.semaphores.get(key);
      if (!semaphore) {
        semaphore = new Semaphore(this.concurrencyPerDisk);
        this.semaphores.set(key, semaphore);
      }
      releases.push(await semaphore.acquire());
    }
    return () => {
      for (const release of releases.reverse()) release();
    };
  }
}

export function createScanService(
  db: AlbumVaultDatabase,
  options: ScanServiceOptions = {},
): ScanService {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const scheduler = new DiskScheduler(options.concurrencyPerDisk ?? 2);
  const getDiskKey = options.diskKey ?? defaultDiskKey;

  return {
    createScanJob(libraryId) {
      return deferred(() => {
        const configuredLibrary = db
          .select({ id: library.id })
          .from(library)
          .where(eq(library.id, libraryId))
          .get();
        if (!configuredLibrary) throw new ScanLibraryNotFoundError(libraryId);

        const activeJob = db
          .select({ id: scanJob.id })
          .from(scanJob)
          .where(
            and(
              eq(scanJob.libraryId, libraryId),
              or(eq(scanJob.status, 'queued'), eq(scanJob.status, 'running')),
            ),
          )
          .get();
        if (activeJob) {
          const existing = db.select().from(scanJob).where(eq(scanJob.id, activeJob.id)).get();
          if (existing) return existing;
        }

        const created = db
          .insert(scanJob)
          .values({ libraryId, status: 'queued', createdAt: new Date().toISOString() })
          .returning()
          .get();

        void runScan(
          db,
          created.id,
          libraryId,
          batchSize,
          scheduler,
          getDiskKey,
          options.cacheInvalidator,
          options.onCompleted,
        ).catch((error: unknown) => {
          options.logger?.error({ error, scanJobId: created.id }, 'Unhandled scan failure');
        });
        return created;
      });
    },

    getScanJob(id) {
      return deferred(() => {
        const found = db.select().from(scanJob).where(eq(scanJob.id, id)).get();
        if (!found) throw new ScanJobNotFoundError(id);
        return found;
      });
    },

    listScanJobs() {
      return deferred(() =>
        db.select().from(scanJob).orderBy(asc(scanJob.createdAt), asc(scanJob.id)).all(),
      );
    },

    listScanErrors(id) {
      return deferred(() => {
        const found = db.select({ id: scanJob.id }).from(scanJob).where(eq(scanJob.id, id)).get();
        if (!found) throw new ScanJobNotFoundError(id);
        return db
          .select()
          .from(scanError)
          .where(eq(scanError.scanJobId, id))
          .orderBy(scanError.id)
          .all();
      });
    },
  };
}

function deferred<T>(operation: () => T): Promise<T> {
  return Promise.resolve().then(operation);
}

async function runScan(
  db: AlbumVaultDatabase,
  jobId: number,
  libraryId: number,
  batchSize: number,
  scheduler: DiskScheduler,
  getDiskKey: (root: string) => Promise<string>,
  cacheInvalidator?: CacheInvalidator,
  onCompleted?: (libraryId: number) => void,
): Promise<void> {
  let releaseDisks: (() => void) | undefined;
  try {
    const configuredLibrary = db.select().from(library).where(eq(library.id, libraryId)).get();
    if (!configuredLibrary) throw new Error('Library not found');
    if (!configuredLibrary.enabled) throw new Error('Library is disabled');

    const configuredRoots = db
      .select({ id: libraryRoot.id, path: libraryRoot.normalizedPath })
      .from(libraryRoot)
      .where(eq(libraryRoot.libraryId, libraryId))
      .all();
    const roots =
      configuredRoots.length > 0 ? configuredRoots : [{ id: null, path: configuredLibrary.path }];

    releaseDisks = await scheduler.acquire(
      await Promise.all(roots.map((root) => getDiskKey(root.path))),
    );
    db.update(scanJob)
      .set({ status: 'running', startedAt: new Date().toISOString() })
      .where(eq(scanJob.id, jobId))
      .run();

    const discoveryFailures: ScanFailure[] = [];
    const discoveredFolders: DiscoveredFolder[] = [];
    const discoveredMedia: IndexedMedia[] = [];
    const excludePatterns = parseExcludePatterns(configuredLibrary.excludePatterns);
    let discoveredImageFiles = 0;
    let discoveredVideoFiles = 0;
    let lastReportedFiles = 0;
    const reportDiscoveredMedia = (mediaType: DiscoveredMediaType): void => {
      if (mediaType === 'image') discoveredImageFiles += 1;
      else discoveredVideoFiles += 1;

      const totalFiles = discoveredImageFiles + discoveredVideoFiles;
      if (totalFiles - lastReportedFiles < batchSize) return;
      db.update(scanJob)
        .set({
          totalFiles,
          imageFiles: discoveredImageFiles,
          videoFiles: discoveredVideoFiles,
        })
        .where(eq(scanJob.id, jobId))
        .run();
      lastReportedFiles = totalFiles;
    };
    let discoveredRootCount = 0;
    for (const root of roots) {
      try {
        await discoverRoot(
          root.path,
          root.id,
          excludePatterns,
          discoveryFailures,
          discoveredFolders,
          discoveredMedia,
          Boolean(configuredLibrary.scanVideos),
          reportDiscoveredMedia,
        );
        discoveredRootCount += 1;
      } catch (error: unknown) {
        discoveryFailures.push(
          toScanFailure(normalizePath(root.path), error, 'DIRECTORY_NOT_ACCESSIBLE'),
        );
      }
    }

    if (discoveredRootCount === 0) {
      insertFailures(db, jobId, discoveryFailures, batchSize);
      db.update(scanJob)
        .set({
          status: 'failed',
          errorCount: discoveryFailures.length,
          completedAt: new Date().toISOString(),
        })
        .where(eq(scanJob.id, jobId))
        .run();
      return;
    }

    const totalFiles = discoveredMedia.length;
    const imageFiles = discoveredMedia.filter((item) => item.mediaType === 'image').length;
    const videoFiles = totalFiles - imageFiles;
    let scannedFiles = 0;
    let errorCount = discoveryFailures.length;
    db.update(scanJob)
      .set({ totalFiles, imageFiles, videoFiles, errorCount })
      .where(eq(scanJob.id, jobId))
      .run();
    insertFailures(db, jobId, discoveryFailures, batchSize);

    const albumByPath = upsertAlbums(db, libraryId, discoveredFolders, batchSize);
    const existingImagesByPath = loadExistingImages(db, albumByPath);
    const discoveredMediaPaths = new Set<string>();

    for (const mediaItems of chunks(discoveredMedia, batchSize)) {
      const successful: IndexedMedia[] = [];
      const failures: ScanFailure[] = [];
      for (const item of mediaItems) {
        const normalizedPath = item.normalizedPath;
        discoveredMediaPaths.add(normalizedPath);
        try {
          const fileStat = await stat(item.sourcePath);
          successful.push({
            ...item,
            normalizedPath,
            size: fileStat.size,
            mtime: Math.floor(fileStat.mtimeMs),
          });
        } catch (error: unknown) {
          failures.push(toScanFailure(normalizedPath, error));
        }
      }

      upsertImages(db, libraryId, successful, albumByPath, existingImagesByPath);
      markErroredImages(db, failures);
      insertFailures(db, jobId, failures, batchSize);
      scannedFiles += successful.length;
      errorCount += failures.length;
      db.update(scanJob).set({ scannedFiles, errorCount }).where(eq(scanJob.id, jobId)).run();
    }

    const unreadableDirectories = discoveryFailures.flatMap((failure) =>
      failure.filePath ? [failure.filePath] : [],
    );
    synchronizeMissingImages(db, libraryId, discoveredMediaPaths, unreadableDirectories, batchSize);
    synchronizeAlbums(
      db,
      libraryId,
      new Set(discoveredFolders.map((item) => item.normalizedPath)),
      unreadableDirectories,
    );

    db.update(scanJob)
      .set({
        status: 'completed',
        totalFiles,
        scannedFiles,
        imageFiles,
        videoFiles,
        errorCount,
        completedAt: new Date().toISOString(),
      })
      .where(eq(scanJob.id, jobId))
      .run();
    cacheInvalidator?.invalidateLibrary(libraryId);
    onCompleted?.(libraryId);
  } catch (error: unknown) {
    const failure = toScanFailure(null, error, 'SCAN_FAILED');
    try {
      insertFailures(db, jobId, [failure], batchSize);
      const current = db.select().from(scanJob).where(eq(scanJob.id, jobId)).get();
      db.update(scanJob)
        .set({
          status: 'failed',
          errorCount: (current?.errorCount ?? 0) + 1,
          completedAt: new Date().toISOString(),
        })
        .where(eq(scanJob.id, jobId))
        .run();
    } catch {
      // The original failure remains authoritative when persistence is unavailable.
    }
  } finally {
    releaseDisks?.();
  }
}

async function discoverRoot(
  root: string,
  libraryRootId: number | null,
  excludePatterns: string[],
  failures: ScanFailure[],
  folders: DiscoveredFolder[],
  media: IndexedMedia[],
  scanVideos: boolean,
  onMediaDiscovered: (mediaType: DiscoveredMediaType) => void,
): Promise<void> {
  const entries = await readStableDirectoryEntries(root);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || shouldSkipPath(entry.name)) continue;
    const path = join(root, entry.name);
    if (isExcluded(relative(root, path), excludePatterns)) continue;
    await collectFolder(
      path,
      root,
      libraryRootId,
      null,
      1,
      excludePatterns,
      failures,
      folders,
      media,
      scanVideos,
      onMediaDiscovered,
    );
  }
}

async function collectFolder(
  directory: string,
  root: string,
  libraryRootId: number | null,
  parentNormalizedPath: string | null,
  depth: number,
  excludePatterns: string[],
  failures: ScanFailure[],
  folders: DiscoveredFolder[],
  media: IndexedMedia[],
  scanVideos: boolean,
  onMediaDiscovered: (mediaType: DiscoveredMediaType) => void,
): Promise<void> {
  const normalizedDirectory = normalizePath(directory);
  const name = parse(directory).base;
  folders.push({
    libraryRootId,
    name,
    sourcePath: directory,
    normalizedPath: normalizedDirectory,
    parentNormalizedPath,
    depth,
    sortKey: createSortKey(name),
  });

  let entries;
  try {
    entries = await readStableDirectoryEntries(directory);
  } catch (error: unknown) {
    failures.push(toScanFailure(normalizedDirectory, error, 'DIRECTORY_NOT_ACCESSIBLE'));
    return;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink() || shouldSkipPath(entry.name)) continue;
    const fullPath = join(directory, entry.name);
    if (isExcluded(relative(root, fullPath), excludePatterns)) continue;
    if (entry.isDirectory()) {
      await collectFolder(
        fullPath,
        root,
        libraryRootId,
        normalizedDirectory,
        depth + 1,
        excludePatterns,
        failures,
        folders,
        media,
        scanVideos,
        onMediaDiscovered,
      );
    } else if (entry.isFile()) {
      const mediaType = classifyMediaFile(entry.name, scanVideos);
      if (!mediaType) continue;
      media.push({
        folderPath: normalizedDirectory,
        sourcePath: fullPath,
        filename: entry.name,
        normalizedPath: normalizePath(fullPath),
        mediaType,
        size: 0,
        mtime: 0,
        sortKey: createSortKey(entry.name),
      });
      onMediaDiscovered(mediaType);
    }
  }
}

function upsertAlbums(
  db: AlbumVaultDatabase,
  libraryId: number,
  discovered: DiscoveredFolder[],
  batchSize: number,
): Map<string, number> {
  const existing = db.select().from(album).where(eq(album.libraryId, libraryId)).all();
  const existingByPath = new Map(existing.map((item) => [item.normalizedPath, item]));

  for (const items of chunks(
    [...discovered].sort((left, right) => left.depth - right.depth),
    batchSize,
  )) {
    db.transaction((tx) => {
      for (const item of items) {
        const found = existingByPath.get(item.normalizedPath);
        const parentId = item.parentNormalizedPath
          ? (existingByPath.get(item.parentNormalizedPath)?.id ?? null)
          : null;
        if (found) {
          if (
            found.name !== item.name ||
            found.sortKey !== item.sortKey ||
            found.libraryRootId !== item.libraryRootId ||
            found.parentId !== parentId ||
            found.depth !== item.depth ||
            found.status !== 'active'
          ) {
            tx.update(album)
              .set({
                name: item.name,
                sortKey: item.sortKey,
                libraryRootId: item.libraryRootId,
                parentId,
                depth: item.depth,
                status: 'active',
                updatedAt: new Date().toISOString(),
              })
              .where(eq(album.id, found.id))
              .run();
          }
        } else {
          const inserted = tx
            .insert(album)
            .values({
              libraryId,
              libraryRootId: item.libraryRootId,
              parentId,
              name: item.name,
              normalizedPath: item.normalizedPath,
              sortKey: item.sortKey,
              depth: item.depth,
              status: 'active',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            })
            .returning()
            .get();
          existingByPath.set(item.normalizedPath, inserted);
        }
      }
    });
  }

  return new Map([...existingByPath].map(([path, item]) => [path, item.id]));
}

function upsertImages(
  db: AlbumVaultDatabase,
  libraryId: number,
  items: IndexedMedia[],
  albumByPath: Map<string, number>,
  existingByPath: Map<string, typeof image.$inferSelect>,
): void {
  if (items.length === 0) return;

  db.transaction((tx) => {
    for (const item of items) {
      const albumId = albumByPath.get(item.folderPath);
      if (!albumId) continue;
      const found = existingByPath.get(item.normalizedPath);
      let imageId: number;
      if (!found) {
        const inserted = tx
          .insert(image)
          .values({
            albumId,
            filename: item.filename,
            normalizedPath: item.normalizedPath,
            sourcePath: item.sourcePath,
            size: item.size,
            mtime: item.mtime,
            mediaType: item.mediaType,
            durationMs: null,
            sortKey: item.sortKey,
            status: 'active',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          })
          .returning()
          .get();
        existingByPath.set(item.normalizedPath, inserted);
        imageId = inserted.id;
      } else {
        imageId = found.id;
        const sourceChanged = found.size !== item.size || found.mtime !== item.mtime;
        const typeChanged = found.mediaType !== item.mediaType;
        const nextDurationMs =
          item.mediaType === 'image'
            ? null
            : sourceChanged || typeChanged
              ? null
              : found.durationMs;
        if (
          sourceChanged ||
          typeChanged ||
          found.durationMs !== nextDurationMs ||
          found.status !== 'active' ||
          found.albumId !== albumId ||
          found.filename !== item.filename ||
          found.sourcePath !== item.sourcePath ||
          found.sortKey !== item.sortKey
        ) {
          tx.update(image)
            .set({
              albumId,
              filename: item.filename,
              sourcePath: item.sourcePath,
              size: item.size,
              mtime: item.mtime,
              mediaType: item.mediaType,
              durationMs: nextDurationMs,
              sortKey: item.sortKey,
              status: 'active',
              width: sourceChanged ? null : found.width,
              height: sourceChanged ? null : found.height,
              format: sourceChanged ? null : found.format,
              updatedAt: new Date().toISOString(),
            })
            .where(eq(image.id, found.id))
            .run();
        }
      }

      tx.insert(libraryImage)
        .values({ libraryId, imageId, normalizedPath: item.normalizedPath })
        .onConflictDoUpdate({
          target: libraryImage.normalizedPath,
          set: { libraryId, imageId },
        })
        .run();
    }
  });
}

function loadExistingImages(
  db: AlbumVaultDatabase,
  albumByPath: Map<string, number>,
): Map<string, typeof image.$inferSelect> {
  const albumIds = new Set(albumByPath.values());
  return new Map(
    db
      .select()
      .from(image)
      .all()
      .filter((item) => albumIds.has(item.albumId))
      .map((item) => [item.normalizedPath, item]),
  );
}

function markErroredImages(db: AlbumVaultDatabase, failures: ScanFailure[]): void {
  if (failures.length === 0) return;
  db.transaction((tx) => {
    for (const failure of failures) {
      if (!failure.filePath) continue;
      tx.update(image)
        .set({ status: 'error', updatedAt: new Date().toISOString() })
        .where(eq(image.normalizedPath, failure.filePath))
        .run();
    }
  });
}

function synchronizeMissingImages(
  db: AlbumVaultDatabase,
  libraryId: number,
  discoveredMediaPaths: Set<string>,
  protectedDirectories: string[],
  batchSize: number,
): void {
  const missing = db
    .select({ id: image.id, status: image.status, normalizedPath: image.normalizedPath })
    .from(image)
    .innerJoin(album, eq(image.albumId, album.id))
    .where(eq(album.libraryId, libraryId))
    .all()
    .filter(
      (item) =>
        item.status !== 'trashed' &&
        !discoveredMediaPaths.has(item.normalizedPath) &&
        !protectedDirectories.some((directory) => isPathUnderRoot(item.normalizedPath, directory)),
    );

  for (const items of chunks(missing, batchSize)) {
    db.transaction((tx) => {
      for (const item of items) {
        tx.update(image)
          .set({ status: 'missing', updatedAt: new Date().toISOString() })
          .where(eq(image.id, item.id))
          .run();
      }
    });
  }
}

function synchronizeAlbums(
  db: AlbumVaultDatabase,
  libraryId: number,
  discoveredAlbumPaths: Set<string>,
  protectedDirectories: string[],
): void {
  db.transaction((tx) => {
    const folders = tx
      .select()
      .from(album)
      .where(eq(album.libraryId, libraryId))
      .orderBy(asc(album.sortKey), asc(album.normalizedPath), asc(album.id))
      .all();
    const statusById = new Map<number, (typeof album.$inferSelect)['status']>();
    for (const item of folders) {
      const protectedByFailure = protectedDirectories.some((directory) =>
        isPathUnderRoot(item.normalizedPath, directory),
      );
      const nextStatus = discoveredAlbumPaths.has(item.normalizedPath)
        ? 'active'
        : protectedByFailure
          ? item.status
          : 'missing';
      statusById.set(item.id, nextStatus);
    }

    const orderedMedia = tx
      .select({
        albumId: image.albumId,
        id: image.id,
        mediaType: image.mediaType,
        normalizedPath: image.normalizedPath,
      })
      .from(image)
      .innerJoin(album, eq(image.albumId, album.id))
      .where(and(eq(album.libraryId, libraryId), eq(image.status, 'active')))
      .orderBy(asc(image.sortKey), asc(image.normalizedPath), asc(image.id))
      .all();
    const mediaByAlbumId = new Map<number, typeof orderedMedia>();
    for (const item of orderedMedia) {
      const items = mediaByAlbumId.get(item.albumId) ?? [];
      items.push(item);
      mediaByAlbumId.set(item.albumId, items);
    }

    const childrenByParentId = new Map<number, (typeof folders)[number][]>();
    for (const item of folders) {
      if (item.parentId === null || statusById.get(item.id) !== 'active') continue;
      const children = childrenByParentId.get(item.parentId) ?? [];
      children.push(item);
      childrenByParentId.set(item.parentId, children);
    }

    const aggregateById = new Map<number, FolderAggregate>();
    const deepestFirst = [...folders].sort(
      (left, right) => right.depth - left.depth || right.id - left.id,
    );
    for (const item of deepestFirst) {
      const nextStatus = statusById.get(item.id) ?? item.status;
      const orderedVisibleChildren = (childrenByParentId.get(item.id) ?? []).map((child) => {
        const aggregate = aggregateById.get(child.id);
        if (!aggregate) throw new Error(`Folder ${String(child.id)} aggregate is unavailable`);
        return aggregate;
      });
      const aggregate = calculateFolderAggregate(
        nextStatus === 'active',
        mediaByAlbumId.get(item.id) ?? [],
        orderedVisibleChildren,
      );
      aggregateById.set(item.id, aggregate);
    }

    for (const item of folders) {
      const nextStatus = statusById.get(item.id) ?? item.status;
      const aggregate = aggregateById.get(item.id);
      if (!aggregate) throw new Error(`Folder ${String(item.id)} aggregate is unavailable`);
      const { coverMediaId, ...counts } = aggregate;
      if (
        item.status !== nextStatus ||
        Object.entries(counts).some(([key, value]) => item[key as keyof typeof item] !== value) ||
        item.coverImageId !== coverMediaId
      ) {
        tx.update(album)
          .set({
            status: nextStatus,
            ...counts,
            coverImageId: coverMediaId,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(album.id, item.id))
          .run();
      }
    }
  });
}

function insertFailures(
  db: AlbumVaultDatabase,
  jobId: number,
  failures: ScanFailure[],
  batchSize: number,
): void {
  for (const items of chunks(failures, batchSize)) {
    if (items.length === 0) continue;
    db.insert(scanError)
      .values(
        items.map((failure) => ({
          scanJobId: jobId,
          ...failure,
          createdAt: new Date().toISOString(),
        })),
      )
      .run();
  }
}

function parseExcludePatterns(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

function isExcluded(relativePath: string, patterns: string[]): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  return patterns.some((pattern) => minimatch(normalized, pattern, { dot: true, nocase: true }));
}

function toScanFailure(
  filePath: string | null,
  error: unknown,
  fallbackCode = 'FILE_NOT_ACCESSIBLE',
): ScanFailure {
  const fileError = error as NodeJS.ErrnoException;
  return {
    filePath,
    errorCode: fileError.code ?? fallbackCode,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

async function defaultDiskKey(root: string): Promise<string> {
  try {
    return `device:${String((await stat(root)).dev)}`;
  } catch {
    return `root:${parse(root).root.toLowerCase()}`;
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

class ScanServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ScanServiceError';
  }
}

export class ScanLibraryNotFoundError extends ScanServiceError {
  constructor(id: number) {
    super(`Library ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'ScanLibraryNotFoundError';
  }
}

export class ScanJobNotFoundError extends ScanServiceError {
  constructor(id: number) {
    super(`Scan job ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'ScanJobNotFoundError';
  }
}

export class ScanAlreadyRunningError extends ScanServiceError {
  constructor(libraryId: number) {
    super(`Library ${String(libraryId)} already has an active scan`, ERROR_CODES.CONFLICT, 409);
    this.name = 'ScanAlreadyRunningError';
  }
}
