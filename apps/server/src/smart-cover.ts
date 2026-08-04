import { and, asc, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { album, appSetting, image, imageFaceAnalysis } from '@albumvault/db/schema';
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FACE_MODEL_VERSION = 'yunet-2023mar-v1';
export const SMART_COVER_STRATEGY_VERSION = 'bottom-up-incremental-v1';
const INPUT_SIZE = 640;
const SCORE_THRESHOLD = 0.9;
const NMS_THRESHOLD = 0.3;
const COVER_ASPECT = 16 / 10;

export interface Point {
  x: number;
  y: number;
}
export interface FaceDetection {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  landmarks: Point[];
}
export interface CropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface FaceDetector {
  detect(sourcePath: string): Promise<FaceDetection[]>;
}

interface CandidateImage {
  id: number;
  albumId: number;
  normalizedPath: string;
  sourcePath: string | null;
  size: number;
  mtime: number;
  sortKey: string;
}
interface FolderRow {
  id: number;
  libraryId: number;
  parentId: number | null;
  depth: number;
  sortKey: string;
  coverImageId: number | null;
  smartCoverImageId: number | null;
  smartCoverCropJson: string | null;
  smartCoverFingerprint: string | null;
}

interface FolderCoverState {
  imageId: number | null;
  cropJson: string | null;
  fingerprint: string;
}

export interface SmartCoverFolderProgress {
  folderId: number;
  analyzedImages: number;
  reusedAnalyses: number;
  inherited: boolean;
  skipped: boolean;
}

export interface SmartCoverResult {
  buffer: Buffer;
  contentType: string;
  etag: string;
  lastModified: string;
}

export interface SmartCoverService {
  refreshAll(): void;
  refreshLibrary(libraryId: number): void;
  cancel(): void;
  getProgress(): SmartCoverProgress;
  getCover(folderId: number, width: number, height: number): Promise<SmartCoverResult | null>;
  getLibraryCover(libraryId: number, width: number, height: number): Promise<SmartCoverResult | null>;
}

export interface SmartCoverProgress {
  status: 'idle' | 'running';
  processedFolders: number;
  totalFolders: number;
  currentLibraryId: number | null;
  analyzedImages: number;
  reusedAnalyses: number;
  inheritedFolders: number;
  skippedFolders: number;
}

export function createSmartCoverService(
  db: AlbumVaultDatabase,
  detector: FaceDetector = createYunetFaceDetector(),
): SmartCoverService {
  const queuedLibraries = new Set<number>();
  const renderedCovers = new Map<string, Buffer>();
  let running = false;
  let progress: SmartCoverProgress = {
    status: 'idle',
    processedFolders: 0,
    totalFolders: 0,
    currentLibraryId: null,
    analyzedImages: 0,
    reusedAnalyses: 0,
    inheritedFolders: 0,
    skippedFolders: 0,
  };

  const activeFolderCount = (libraryId: number): number =>
    db
      .select({ value: count() })
      .from(album)
      .where(and(eq(album.libraryId, libraryId), eq(album.status, 'active')))
      .get()?.value ?? 0;

  const schedule = (libraryIds: number[]): void => {
    if (!isEnabled(db)) return;
    const additions = libraryIds.filter(
      (libraryId) =>
        libraryId > 0 && progress.currentLibraryId !== libraryId && !queuedLibraries.has(libraryId),
    );
    if (additions.length === 0) return;
    if (!running && queuedLibraries.size === 0) {
      progress = {
        status: 'running',
        processedFolders: 0,
        totalFolders: 0,
        currentLibraryId: null,
        analyzedImages: 0,
        reusedAnalyses: 0,
        inheritedFolders: 0,
        skippedFolders: 0,
      };
    }
    for (const libraryId of additions) {
      queuedLibraries.add(libraryId);
      progress.totalFolders += activeFolderCount(libraryId);
    }
    progress.status = 'running';
    void drain();
  };

  const drain = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      while (isEnabled(db) && queuedLibraries.size > 0) {
        const libraryId = queuedLibraries.values().next().value!;
        queuedLibraries.delete(libraryId);
        progress.currentLibraryId = libraryId;
        await refreshLibraryNow(db, detector, libraryId, (folderProgress) => {
          progress.processedFolders = Math.min(
            progress.totalFolders,
            progress.processedFolders + 1,
          );
          progress.analyzedImages += folderProgress.analyzedImages;
          progress.reusedAnalyses += folderProgress.reusedAnalyses;
          if (folderProgress.inherited) progress.inheritedFolders += 1;
          if (folderProgress.skipped) progress.skippedFolders += 1;
        });
      }
    } finally {
      running = false;
      progress = {
        ...progress,
        status: 'idle',
        processedFolders: isEnabled(db) ? progress.totalFolders : 0,
        totalFolders: isEnabled(db) ? progress.totalFolders : 0,
        currentLibraryId: null,
      };
    }
  };

  const enqueue = (libraryId: number): void => {
    schedule([libraryId]);
  };

  const service: SmartCoverService = {
    refreshAll() {
      if (!isEnabled(db)) return;
      const ids = db
        .selectDistinct({ id: album.libraryId })
        .from(album)
        .where(eq(album.status, 'active'))
        .all();
      schedule(ids.map((item) => item.id));
    },
    refreshLibrary: enqueue,
    cancel() {
      queuedLibraries.clear();
      progress = {
        status: 'idle',
        processedFolders: 0,
        totalFolders: 0,
        currentLibraryId: null,
        analyzedImages: 0,
        reusedAnalyses: 0,
        inheritedFolders: 0,
        skippedFolders: 0,
      };
    },
    getProgress() {
      return { ...progress };
    },
    async getCover(folderId, width, height) {
      if (!isEnabled(db)) return null;
      const folder = db
        .select()
        .from(album)
        .where(and(eq(album.id, folderId), eq(album.status, 'active')))
        .get();
      if (!folder?.smartCoverImageId || !folder.smartCoverCropJson) {
        enqueue(folder?.libraryId ?? -1);
        return null;
      }
      const source = db
        .select()
        .from(image)
        .where(and(eq(image.id, folder.smartCoverImageId), eq(image.status, 'active')))
        .get();
      if (source?.mediaType !== 'image') return null;
      const crop = JSON.parse(folder.smartCoverCropJson) as CropRect;
      const etagInput = [
        source.id,
        source.size,
        source.mtime,
        folder.smartCoverCropJson,
        width,
        height,
      ].join(':');
      const etag = '"' + createHash('sha1').update(etagInput).digest('hex') + '"';
      const cached = renderedCovers.get(etag);
      if (cached) {
        return {
          buffer: cached,
          contentType: 'image/webp',
          etag,
          lastModified: new Date(source.mtime).toUTCString(),
        };
      }
      const metadata = await sharp(source.sourcePath ?? source.normalizedPath).metadata();
      const orientedWidth = swapsOrientation(metadata.orientation)
        ? metadata.height
        : metadata.width;
      const orientedHeight = swapsOrientation(metadata.orientation)
        ? metadata.width
        : metadata.height;
      if (!orientedWidth || !orientedHeight) return null;
      const pixelCrop = normalizedToPixels(crop, orientedWidth, orientedHeight);
      let buffer = renderedCovers.get(etag);
      if (!buffer) {
        buffer = await sharp(source.sourcePath ?? source.normalizedPath)
          .rotate()
          .extract(pixelCrop)
          .resize(width, height, { fit: 'cover' })
          .webp({ quality: 85 })
          .toBuffer();
        renderedCovers.set(etag, buffer);
        if (renderedCovers.size > 128) renderedCovers.delete(renderedCovers.keys().next().value!);
      }
      return {
        buffer,
        contentType: 'image/webp',
        etag,
        lastModified: new Date(source.mtime).toUTCString(),
      };
    },
    async getLibraryCover(libraryId, width, height) {
      if (!isEnabled(db)) return null;
      const folder = db
        .select({ id: album.id })
        .from(album)
        .where(
          and(
            eq(album.libraryId, libraryId),
            eq(album.status, 'active'),
            isNull(album.parentId),
            isNotNull(album.smartCoverImageId),
          ),
        )
        .orderBy(asc(album.sortKey), asc(album.id))
        .get();
      if (!folder) {
        enqueue(libraryId);
        return null;
      }
      return service.getCover(folder.id, width, height);
    },
  };
  return service;
}

function isEnabled(db: AlbumVaultDatabase): boolean {
  return Boolean(
    db.select().from(appSetting).where(eq(appSetting.id, 1)).get()?.smartFolderCoversEnabled,
  );
}

export async function refreshLibraryNow(
  db: AlbumVaultDatabase,
  detector: FaceDetector,
  libraryId: number,
  onFolderProcessed?: (progress: SmartCoverFolderProgress) => void,
): Promise<void> {
  const folders = db
    .select({
      id: album.id,
      libraryId: album.libraryId,
      parentId: album.parentId,
      depth: album.depth,
      sortKey: album.sortKey,
      coverImageId: album.coverImageId,
      smartCoverImageId: album.smartCoverImageId,
      smartCoverCropJson: album.smartCoverCropJson,
      smartCoverFingerprint: album.smartCoverFingerprint,
    })
    .from(album)
    .where(and(eq(album.libraryId, libraryId), eq(album.status, 'active')))
    .orderBy(asc(album.sortKey), asc(album.id))
    .all();
  if (folders.length === 0) return;
  const folderIds = folders.map((item) => item.id);
  const images = db
    .select({
      id: image.id,
      albumId: image.albumId,
      normalizedPath: image.normalizedPath,
      sourcePath: image.sourcePath,
      size: image.size,
      mtime: image.mtime,
      sortKey: image.sortKey,
    })
    .from(image)
    .where(
      and(
        inArray(image.albumId, folderIds),
        eq(image.status, 'active'),
        eq(image.mediaType, 'image'),
      ),
    )
    .orderBy(asc(image.sortKey), asc(image.normalizedPath), asc(image.id))
    .all();
  const byFolder = new Map<number, CandidateImage[]>();
  for (const item of images)
    byFolder.set(item.albumId, [...(byFolder.get(item.albumId) ?? []), item]);
  const children = new Map<number | null, FolderRow[]>();
  for (const folder of folders)
    children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder]);

  const resultByFolder = new Map<number, FolderCoverState>();
  const deepestFirst = [...folders].sort(
    (left, right) => right.depth - left.depth || right.id - left.id,
  );

  for (const folder of deepestFirst) {
    if (!isEnabled(db)) return;
    const directCandidates = byFolder.get(folder.id) ?? [];
    const childStates = (children.get(folder.id) ?? []).map((child) => {
      const state = resultByFolder.get(child.id);
      if (!state) throw new Error(`Smart cover for child folder ${String(child.id)} is unavailable`);
      return { folder: child, state };
    });
    const fingerprint = createFolderFingerprint(folder.coverImageId, directCandidates, childStates);
    if (folder.smartCoverFingerprint === fingerprint) {
      resultByFolder.set(folder.id, {
        imageId: folder.smartCoverImageId,
        cropJson: folder.smartCoverCropJson,
        fingerprint,
      });
      onFolderProcessed?.({
        folderId: folder.id,
        analyzedImages: 0,
        reusedAnalyses: 0,
        inherited: false,
        skipped: true,
      });
      continue;
    }

    let analyzedImages = 0;
    let reusedAnalyses = 0;
    let inherited = false;
    let selected: { imageId: number; crop: CropRect } | null = null;
    if (directCandidates.length > 0) {
      const coverCandidate = directCandidates.find((candidate) => candidate.id === folder.coverImageId);
      const orderedCandidates = coverCandidate
        ? [coverCandidate, ...directCandidates.filter((candidate) => candidate.id !== coverCandidate.id)]
        : directCandidates;
      for (const candidate of orderedCandidates) {
        const analysis = await getFaces(db, detector, candidate);
        if (analysis.reused) reusedAnalyses += 1;
        else analyzedImages += 1;
        const complete = analysis.faces.filter(isCompleteFace);
        if (complete.length === 0) continue;
        const sourceAspect = await readOrientedAspect(
          candidate.sourcePath ?? candidate.normalizedPath,
        );
        selected = { imageId: candidate.id, crop: chooseCrop(complete, sourceAspect) };
        break;
      }
    }
    if (!selected) {
      const inheritedState = childStates.find(
        ({ state }) => state.imageId !== null && state.cropJson !== null,
      )?.state;
      if (inheritedState?.imageId && inheritedState.cropJson) {
        selected = {
          imageId: inheritedState.imageId,
          crop: JSON.parse(inheritedState.cropJson) as CropRect,
        };
        inherited = true;
      }
    }
    const cropJson = selected ? JSON.stringify(selected.crop) : null;
    db.update(album)
      .set({
        smartCoverImageId: selected?.imageId ?? null,
        smartCoverCropJson: cropJson,
        smartCoverFingerprint: fingerprint,
        smartCoverUpdatedAt: new Date().toISOString(),
      })
      .where(eq(album.id, folder.id))
      .run();
    resultByFolder.set(folder.id, {
      imageId: selected?.imageId ?? null,
      cropJson,
      fingerprint,
    });
    onFolderProcessed?.({
      folderId: folder.id,
      analyzedImages,
      reusedAnalyses,
      inherited,
      skipped: false,
    });
  }
}

function createFolderFingerprint(
  preferredCoverImageId: number | null,
  directCandidates: CandidateImage[],
  childStates: { folder: FolderRow; state: FolderCoverState }[],
): string {
  return createHash('sha1')
    .update(
      JSON.stringify({
        version: SMART_COVER_STRATEGY_VERSION,
        preferredCoverImageId,
        direct: directCandidates.map(({ id, size, mtime }) => [id, size, mtime]),
        children: childStates.map(({ folder, state }) => [
          folder.id,
          state.fingerprint,
          state.imageId,
          state.cropJson,
        ]),
      }),
    )
    .digest('hex');
}

async function getFaces(
  db: AlbumVaultDatabase,
  detector: FaceDetector,
  candidate: CandidateImage,
): Promise<{ faces: FaceDetection[]; reused: boolean }> {
  const cached = db
    .select()
    .from(imageFaceAnalysis)
    .where(eq(imageFaceAnalysis.imageId, candidate.id))
    .get();
  if (
    cached &&
    cached.status !== 'error' &&
    cached.sourceSize === candidate.size &&
    cached.sourceMtime === candidate.mtime &&
    cached.modelVersion === FACE_MODEL_VERSION
  ) {
    return { faces: JSON.parse(cached.facesJson) as FaceDetection[], reused: true };
  }
  let faces: FaceDetection[] = [];
  let status: 'analyzed' | 'no_face' | 'error';
  try {
    faces = await detector.detect(candidate.sourcePath ?? candidate.normalizedPath);
    status = faces.length > 0 ? 'analyzed' : 'no_face';
  } catch {
    status = 'error';
  }
  db.insert(imageFaceAnalysis)
    .values({
      imageId: candidate.id,
      sourceSize: candidate.size,
      sourceMtime: candidate.mtime,
      modelVersion: FACE_MODEL_VERSION,
      status,
      facesJson: JSON.stringify(faces),
      analyzedAt: new Date().toISOString(),
    })
    .onConflictDoUpdate({
      target: imageFaceAnalysis.imageId,
      set: {
        sourceSize: candidate.size,
        sourceMtime: candidate.mtime,
        modelVersion: FACE_MODEL_VERSION,
        status,
        facesJson: JSON.stringify(faces),
        analyzedAt: new Date().toISOString(),
      },
    })
    .run();
  return { faces, reused: false };
}

export function isCompleteFace(face: FaceDetection): boolean {
  if (
    face.score < SCORE_THRESHOLD ||
    face.width < 0.04 ||
    face.height < 0.04 ||
    face.landmarks.length !== 5
  )
    return false;
  const margin = Math.min(face.width, face.height) * 0.06;
  if (
    face.x < margin ||
    face.y < margin ||
    face.x + face.width > 1 - margin ||
    face.y + face.height > 1 - margin
  )
    return false;
  if (
    !face.landmarks.every(
      (point) =>
        point.x >= face.x &&
        point.x <= face.x + face.width &&
        point.y >= face.y &&
        point.y <= face.y + face.height,
    )
  )
    return false;
  const [rightEye, leftEye, nose, rightMouth, leftMouth] = face.landmarks;
  if (!rightEye || !leftEye || !nose || !rightMouth || !leftMouth) return false;
  const eyeDx = Math.abs(leftEye.x - rightEye.x);
  if (eyeDx < face.width * 0.18 || Math.abs(leftEye.y - rightEye.y) / eyeDx > Math.tan(Math.PI / 9))
    return false;
  const eyeMin = Math.min(rightEye.x, leftEye.x) - eyeDx * 0.3;
  const eyeMax = Math.max(rightEye.x, leftEye.x) + eyeDx * 0.3;
  return (
    nose.x >= eyeMin &&
    nose.x <= eyeMax &&
    nose.y > Math.max(rightEye.y, leftEye.y) &&
    rightMouth.y > nose.y &&
    leftMouth.y > nose.y
  );
}

/**
 * Return the largest possible 16:10 crop. Only the source's long dimension is
 * trimmed; face detection merely positions that fixed-size crop window.
 */
export function chooseCrop(faces: FaceDetection[], sourceAspect: number = COVER_ASPECT): CropRect {
  const safeAspect =
    Number.isFinite(sourceAspect) && sourceAspect > 0 ? sourceAspect : COVER_ASPECT;
  if (safeAspect > COVER_ASPECT) {
    const width = COVER_ASPECT / safeAspect;
    return { left: chooseAxisStart(faces, 'x', width), top: 0, width, height: 1 };
  }
  if (safeAspect < COVER_ASPECT) {
    const height = safeAspect / COVER_ASPECT;
    return { left: 0, top: chooseAxisStart(faces, 'y', height), width: 1, height };
  }
  return { left: 0, top: 0, width: 1, height: 1 };
}

function chooseAxisStart(faces: FaceDetection[], axis: 'x' | 'y', windowSize: number): number {
  const maxStart = 1 - windowSize;
  const vertical = axis === 'y';
  const anchor = vertical ? 0.42 : 0.5;
  const startOf = (face: FaceDetection): number => (vertical ? face.y : face.x);
  const sizeOf = (face: FaceDetection): number => (vertical ? face.height : face.width);
  const centerOf = (face: FaceDetection): number => startOf(face) + sizeOf(face) / 2;
  const totalScore = Math.max(
    0.0001,
    faces.reduce((sum, face) => sum + face.score, 0),
  );
  const preferredStart = clampAxisStart(
    faces.reduce((sum, face) => sum + centerOf(face) * face.score, 0) / totalScore -
      windowSize * anchor,
    maxStart,
  );
  const positions = new Set<number>([0, maxStart, preferredStart]);
  for (const face of faces) {
    const padding = Math.min(0.02, sizeOf(face) * 0.08);
    positions.add(clampAxisStart(centerOf(face) - windowSize * anchor, maxStart));
    positions.add(clampAxisStart(startOf(face) - padding, maxStart));
    positions.add(clampAxisStart(startOf(face) + sizeOf(face) + padding - windowSize, maxStart));
  }

  let bestStart = preferredStart;
  let bestCount = -1;
  let bestScore = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const start of positions) {
    const end = start + windowSize;
    const included = faces.filter(
      (face) => startOf(face) >= start - 1e-8 && startOf(face) + sizeOf(face) <= end + 1e-8,
    );
    const score = included.reduce((sum, face) => sum + face.score, 0);
    const distance = Math.abs(start - preferredStart);
    if (
      included.length > bestCount ||
      (included.length === bestCount && score > bestScore + 1e-8) ||
      (included.length === bestCount &&
        Math.abs(score - bestScore) <= 1e-8 &&
        distance < bestDistance)
    ) {
      bestStart = start;
      bestCount = included.length;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return bestStart;
}

function clampAxisStart(start: number, maxStart: number): number {
  return Math.max(0, Math.min(maxStart, start));
}

async function readOrientedAspect(sourcePath: string): Promise<number> {
  try {
    const metadata = await sharp(sourcePath).metadata();
    const width = swapsOrientation(metadata.orientation) ? metadata.height : metadata.width;
    const height = swapsOrientation(metadata.orientation) ? metadata.width : metadata.height;
    return width && height ? width / height : COVER_ASPECT;
  } catch {
    return COVER_ASPECT;
  }
}
function normalizedToPixels(
  rect: CropRect,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } {
  const left = Math.max(0, Math.min(width - 1, Math.round(rect.left * width)));
  const top = Math.max(0, Math.min(height - 1, Math.round(rect.top * height)));
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.round(rect.width * width))),
    height: Math.max(1, Math.min(height - top, Math.round(rect.height * height))),
  };
}
function swapsOrientation(orientation?: number): boolean {
  return orientation !== undefined && orientation >= 5 && orientation <= 8;
}

export function createYunetFaceDetector(
  modelPath = process.env.ALBUMVAULT_FACE_MODEL ??
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'models',
      'face_detection_yunet_2023mar.onnx',
    ),
): FaceDetector {
  let sessionPromise: Promise<ort.InferenceSession> | undefined;
  return {
    async detect(sourcePath) {
      sessionPromise ??= ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
      const metadata = await sharp(sourcePath).metadata();
      const sourceWidth = swapsOrientation(metadata.orientation) ? metadata.height : metadata.width;
      const sourceHeight = swapsOrientation(metadata.orientation)
        ? metadata.width
        : metadata.height;
      if (!sourceWidth || !sourceHeight) return [];
      const scale = Math.min(INPUT_SIZE / sourceWidth, INPUT_SIZE / sourceHeight);
      const scaledWidth = Math.max(1, Math.round(sourceWidth * scale));
      const scaledHeight = Math.max(1, Math.round(sourceHeight * scale));
      const { data } = await sharp(sourcePath)
        .rotate()
        .resize(scaledWidth, scaledHeight, { fit: 'fill' })
        .removeAlpha()
        .extend({
          right: INPUT_SIZE - scaledWidth,
          bottom: INPUT_SIZE - scaledHeight,
          background: { r: 0, g: 0, b: 0 },
        })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const plane = INPUT_SIZE * INPUT_SIZE;
      const input = new Float32Array(plane * 3);
      for (let i = 0; i < plane; i++) {
        input[i] = data[i * 3 + 2]!;
        input[plane + i] = data[i * 3 + 1]!;
        input[plane * 2 + i] = data[i * 3]!;
      }
      const output = await (
        await sessionPromise
      ).run({ input: new ort.Tensor('float32', input, [1, 3, INPUT_SIZE, INPUT_SIZE]) });
      return decodeYunet(output, scaledWidth, scaledHeight);
    },
  };
}

function decodeYunet(
  output: ort.InferenceSession.OnnxValueMapType,
  scaledWidth: number,
  scaledHeight: number,
): FaceDetection[] {
  const candidates: FaceDetection[] = [];
  for (const stride of [8, 16, 32]) {
    const cols = INPUT_SIZE / stride;
    const rows = INPUT_SIZE / stride;
    const suffix = String(stride);
    const cls = output[`cls_${suffix}`]!.data as Float32Array;
    const obj = output[`obj_${suffix}`]!.data as Float32Array;
    const bbox = output[`bbox_${suffix}`]!.data as Float32Array;
    const kps = output[`kps_${suffix}`]!.data as Float32Array;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const index = r * cols + c;
        const score = Math.sqrt(
          Math.max(0, Math.min(1, cls[index]!)) * Math.max(0, Math.min(1, obj[index]!)),
        );
        if (score < SCORE_THRESHOLD) continue;
        const cx = (c + bbox[index * 4]!) * stride;
        const cy = (r + bbox[index * 4 + 1]!) * stride;
        const width = Math.exp(bbox[index * 4 + 2]!) * stride;
        const height = Math.exp(bbox[index * 4 + 3]!) * stride;
        const x = cx - width / 2;
        const y = cy - height / 2;
        if (x >= scaledWidth || y >= scaledHeight) continue;
        const landmarks = Array.from({ length: 5 }, (_, n) => ({
          x: ((kps[index * 10 + n * 2]! + c) * stride) / scaledWidth,
          y: ((kps[index * 10 + n * 2 + 1]! + r) * stride) / scaledHeight,
        }));
        candidates.push({
          x: x / scaledWidth,
          y: y / scaledHeight,
          width: width / scaledWidth,
          height: height / scaledHeight,
          score,
          landmarks,
        });
      }
  }
  return nonMaximumSuppression(candidates, NMS_THRESHOLD);
}
function nonMaximumSuppression(faces: FaceDetection[], threshold: number): FaceDetection[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: FaceDetection[] = [];
  for (const face of sorted)
    if (kept.every((other) => intersectionOverUnion(face, other) <= threshold)) kept.push(face);
  return kept;
}
function intersectionOverUnion(a: FaceDetection, b: FaceDetection): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const intersection = width * height;
  return intersection / (a.width * a.height + b.width * b.height - intersection);
}
