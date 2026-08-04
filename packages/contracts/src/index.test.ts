import { describe, it, expect } from 'vitest';
import * as contracts from '@albumvault/contracts';
import { API_VERSION, DeletionResultSchema, ERROR_CODES } from '@albumvault/contracts';
import { FormatRegistry } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import {
  BrowseLibrarySchema,
  CreateScanJobSchema,
  ImageSchema,
  LibraryInputSchema,
  LibraryListSchema,
  LibraryPatchSchema,
  LibrarySchema,
  MediaItemSchema,
  MediaPageSchema,
  MediaParamsSchema,
  ScanErrorListSchema,
  ScanJobSchema,
  ThumbnailQuerySchema,
} from '@albumvault/contracts';

describe('contracts', () => {
  FormatRegistry.Set('date-time', (value) => !Number.isNaN(Date.parse(value)));

  it('should export API version', () => {
    expect(API_VERSION).toBe('v1');
  });

  it('should export stable error codes', () => {
    expect(ERROR_CODES.VALIDATION_ERROR).toBe('VALIDATION_ERROR');
    expect(ERROR_CODES.TRASH_UNAVAILABLE).toBe('TRASH_UNAVAILABLE');
    expect(ERROR_CODES.INTERNAL_ERROR).toBe('INTERNAL_ERROR');
  });

  it('validates deletion results without accepting server paths', () => {
    const result = {
      resourceId: 7,
      status: 'trashed',
      alreadyTrashed: false,
      trashedAt: new Date().toISOString(),
    };
    expect(Value.Check(DeletionResultSchema, result)).toBe(true);
    expect(
      Value.Check(DeletionResultSchema, { ...result, normalizedPath: '/media/private.jpg' }),
    ).toBe(false);
  });

  it('accepts omitted optional library defaults but requires roots and type', () => {
    expect(LibraryInputSchema.properties.scanVideos.default).toBe(false);
    expect(
      Value.Check(LibraryInputSchema, {
        name: 'Photos',
        type: 'album',
        roots: ['C:/photos'],
      }),
    ).toBe(true);
    expect(
      Value.Check(LibraryInputSchema, {
        name: 'Mixed media',
        type: 'album',
        roots: ['C:/media'],
        scanVideos: true,
      }),
    ).toBe(true);
    expect(Value.Check(LibraryPatchSchema, { scanVideos: false })).toBe(true);
    expect(Value.Check(LibraryPatchSchema, { scanVideos: 0 })).toBe(false);
    expect(Value.Check(LibraryInputSchema, { name: 'Photos', path: 'C:/photos' })).toBe(false);
  });

  it('defines browse library media counts and cover metadata', () => {
    const item = {
      id: 1,
      name: 'Mixed media',
      imageCount: 8,
      videoCount: 2,
      mediaCount: 10,
      coverMediaId: 42,
      coverMediaType: 'image',
    };

    expect(Value.Check(BrowseLibrarySchema, item)).toBe(true);
    expect(Value.Decode(BrowseLibrarySchema, item)).toEqual(item);
    expect(
      Value.Check(BrowseLibrarySchema, {
        ...item,
        coverMediaId: null,
        coverMediaType: null,
      }),
    ).toBe(true);
    expect(Value.Check(BrowseLibrarySchema, { ...item, mediaCount: undefined })).toBe(false);
    expect(Value.Check(BrowseLibrarySchema, { ...item, coverMediaType: 'audio' })).toBe(false);
  });

  it('defines complete library and wrapped list responses', () => {
    const item = {
      id: 1,
      name: 'Photos',
      type: 'album',
      roots: ['c:/photos'],
      recursive: true,
      excludePatterns: [],
      enabled: true,
      scanVideos: false,
      trashCapability: 'available',
      trashUnavailableReason: null,
      createdAt: '2026-07-14T00:00:00.000Z',
      updatedAt: '2026-07-14T00:00:00.000Z',
    };
    expect(Value.Check(LibrarySchema, item)).toBe(true);
    expect(Value.Check(LibraryListSchema, { items: [item] })).toBe(true);
    expect(Value.Check(LibrarySchema, { ...item, recursive: 1 })).toBe(false);
  });

  it('defines unified media items and pages for videos', () => {
    const video = {
      id: 9,
      albumId: 3,
      filename: 'clip.mp4',
      mediaType: 'video',
      width: 1920,
      height: 1080,
      durationMs: 12_345,
      format: 'mp4',
      status: 'active',
      sortKey: 'clip.mp4',
      isFavorite: false,
      canTrash: false,
      trashUnavailableReason: '当前媒体库暂时无法使用系统回收站。',
    };

    expect(Value.Check(MediaItemSchema, video)).toBe(true);
    expect(Value.Check(MediaPageSchema, { items: [video], nextCursor: null })).toBe(true);
    expect(Value.Check(MediaItemSchema, { ...video, mediaType: 'audio' })).toBe(false);
    expect(Value.Check(MediaItemSchema, { ...video, canTrash: undefined })).toBe(false);
    expect(Value.Check(MediaItemSchema, { ...video, trashUnavailableReason: undefined })).toBe(
      false,
    );
    expect(Value.Check(MediaParamsSchema, { id: 9 })).toBe(true);
    expect(Value.Check(MediaParamsSchema, { id: 0 })).toBe(false);
  });

  it.each([
    { payload: [1, null] },
    { payload: [1, {}] },
    { payload: [1, []] },
    { payload: ['1'] },
    { payload: [1.5] },
    { payload: [true] },
  ])('rejects cursor payload $payload instead of coercing it', ({ payload }) => {
    const cursor = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    expect(() => contracts.decodeCursor(cursor)).toThrow();
  });

  it('keeps legacy image DTOs compatible without unified media fields', () => {
    const image = {
      id: 7,
      albumId: 3,
      filename: 'photo.jpg',
      width: 1600,
      height: 1200,
      format: 'jpeg',
      status: 'active',
      sortKey: 'photo.jpg',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
    };

    expect(Value.Check(ImageSchema, image)).toBe(true);
    expect(Value.Check(ImageSchema, { ...image, mediaType: 'image', durationMs: null })).toBe(
      false,
    );
  });

  it('defines contract-aligned scan requests, progress, and errors', () => {
    expect(Value.Check(CreateScanJobSchema, { libraryId: 1 })).toBe(true);
    expect(Value.Check(CreateScanJobSchema, { libraryIds: [1] })).toBe(false);

    const job = {
      id: 1,
      libraryId: 1,
      status: 'running',
      totalFiles: 10,
      scannedFiles: 4,
      imageFiles: 3,
      videoFiles: 1,
      errorCount: 1,
      startedAt: '2026-07-17T00:00:00.000Z',
      completedAt: null,
      createdAt: '2026-07-17T00:00:00.000Z',
    };
    expect(Value.Check(ScanJobSchema, job)).toBe(true);
    expect(Value.Check(ScanJobSchema, { ...job, totalFiles: '10' })).toBe(false);
    expect(
      Value.Check(ScanErrorListSchema, {
        items: [
          {
            id: 1,
            scanJobId: 1,
            filePath: 'c:/photos/album/image.jpg',
            errorCode: 'EACCES',
            errorMessage: 'Permission denied',
            createdAt: '2026-07-17T00:00:00.000Z',
          },
        ],
      }),
    ).toBe(true);
  });

  it('limits thumbnail requests to supported cache variants', () => {
    expect(Value.Check(ThumbnailQuerySchema, {})).toBe(true);
    expect(Value.Check(ThumbnailQuerySchema, { width: 960, format: 'webp' })).toBe(true);
    expect(Value.Check(ThumbnailQuerySchema, { width: 961 })).toBe(false);
    expect(Value.Check(ThumbnailQuerySchema, { format: 'avif' })).toBe(false);
  });

  it('defines hierarchical folder and local directory picker contracts', () => {
    expect(ERROR_CODES.LOCAL_ACCESS_REQUIRED).toBe('LOCAL_ACCESS_REQUIRED');
    expect(ERROR_CODES.FOLDER_NOT_LEAF).toBe('FOLDER_NOT_LEAF');
    expect(contracts).toHaveProperty('FolderSchema');
    expect(contracts).toHaveProperty('DirectoryEntrySchema');

    const folderSchema = contracts.FolderSchema;
    const directoryEntrySchema = contracts.DirectoryEntrySchema;
    const folder = {
      id: 12,
      libraryId: 1,
      libraryRootId: 3,
      parentId: 8,
      name: '1',
      depth: 3,
      directImageCount: 86,
      directVideoCount: 2,
      directMediaCount: 88,
      imageCount: 86,
      videoCount: 2,
      mediaCount: 88,
      childFolderCount: 0,
      coverImageId: 42,
      coverMediaId: 42,
      coverMediaType: 'image',
      status: 'active',
      updatedAt: '2026-07-18T00:00:00.000Z',
    };
    expect(Value.Check(folderSchema, folder)).toBe(true);
    expect(Value.Check(folderSchema, { ...folder, normalizedPath: 'c:/private/1' })).toBe(false);
    expect(Value.Check(folderSchema, { ...folder, canTrash: true })).toBe(false);
    expect(
      Value.Check(contracts.FolderDetailSchema, {
        ...folder,
        breadcrumb: [{ id: 12, name: '1' }],
        canTrash: true,
      }),
    ).toBe(true);
    expect(
      Value.Check(contracts.FolderDetailSchema, {
        ...folder,
        breadcrumb: [{ id: 12, name: '1' }],
        canTrash: false,
        trashReason: 'private mount path',
      }),
    ).toBe(false);
    expect(Value.Check(directoryEntrySchema, { name: 'Photos', path: 'c:/photos' })).toBe(true);
  });

  it('defines a stable unavailable-video-preview error code', () => {
    expect(ERROR_CODES.PREVIEW_UNAVAILABLE).toBe('PREVIEW_UNAVAILABLE');
    expect(
      Value.Check(contracts.ErrorSchema, {
        code: 'PREVIEW_UNAVAILABLE',
        message: 'Video preview is temporarily unavailable',
        requestId: 'request-1',
      }),
    ).toBe(true);
  });
});
